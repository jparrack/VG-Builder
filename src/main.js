'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, Menu, clipboard, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;
const { pathToFileURL } = require('node:url');
const { Store, defaultUserName, META_DIR, samePath } = require('./store');
const { scanProject, detectTools, categorize } = require('./scanner');
const { detectInstalled, inspectPath, sortItems, versionMatches, KNOWN_NAMES, KNOWN_CATEGORIES } = require('./installed');

// Issues for the sidebar, counted like the project Overview's "Issues to
// resolve": asset problems (file missing, third-party without license,
// attribution without author), tools without a license, and project engines
// that aren't installed on this PC. Only tracked files are checked on disk.
const THIRD_PARTY = new Set(['purchased', 'free', 'licensed', 'commissioned', 'generated']);
const savedFiles = new Set();

// ------------------------------------------------- project engine check
// The project's engine and version, read from its own files (.uproject,
// project.godot, ProjectVersion.txt...), compared with what's installed, plus
// how to open the project in it. The program to start always comes from the
// installed list, never from the page.
const ENGINE_PROJECT_FILE = { 'Unreal Engine': /^[^/]+\.uproject$/i, 'Godot Engine': /^project\.godot$/i, Unity: null, GameMaker: /^[^/]+\.yyp$/i, Defold: /^game\.project$/i };
const firstExisting = (list) => list.find((p) => p && fs.existsSync(p)) || null;
function findGodotExe(dir) {
  try {
    return fs.readdirSync(dir).filter((n) => /^godot.*\.exe$/i.test(n) && !/_console\.exe$/i.test(n)).map((n) => path.join(dir, n))[0] || null;
  } catch { return null; }
}
async function projectEngine(id) {
  const root = store.rootOf(id);
  const scan = scanCache.get(id) || (await doScan(id));
  const engines = (await detectTools(root, scan.files)).filter((t) => t.category === 'Engine');
  const eng = engines.find((t) => ENGINE_PROJECT_FILE[t.name] !== undefined) || engines[0];
  if (!eng) return null;
  const re = ENGINE_PROJECT_FILE[eng.name];
  const projFile = re ? scan.files.find((f) => re.test(f.rel)) : null;
  const projPath = projFile ? path.join(root, projFile.rel) : null;
  const same = installedView().items.filter((i) => i.name.toLowerCase() === eng.name.toLowerCase());
  // A Godot project that GOLEM knows opens with the version GOLEM assigned to it.
  const isGodot = eng.name === 'Godot Engine';
  const golem = isGodot ? await golemLib.readGolem().catch(() => null) : null;
  const gp = golemLib.findProject(golem, root);
  const golemEngine = gp && gp.godotVersion ? golemLib.engineForTag(golem, gp.godotVersion) : null;
  const version = gp && gp.godotVersion ? golemLib.splitTag(gp.godotVersion).version : eng.version;
  const sameExe = (i) => i.exe && golemEngine && i.exe.toLowerCase() === golemEngine.exe.toLowerCase();
  const match = golemEngine ? (same.find(sameExe) || { name: eng.name, version: golemEngine.version, exe: golemEngine.exe, path: path.dirname(golemEngine.exe) })
    : version ? same.find((i) => versionMatches(version, i.version)) : same[0];
  let launch = null;
  if (match) {
    const p = match.path || '';
    if (eng.name === 'Unreal Engine') {
      const exe = firstExisting([match.exe, p && path.join(p, 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe'), p && path.join(p, 'Engine', 'Binaries', 'Win64', 'UE4Editor.exe')]);
      if (exe && projPath) launch = { exe, args: [projPath] };
      else if (projPath) launch = { open: projPath };
    } else if (eng.name === 'Unity') {
      const exe = firstExisting([match.exe, p && path.join(p, 'Editor', 'Unity.exe'), p && path.join(p, 'Unity.exe')]);
      if (exe) launch = { exe, args: ['-projectPath', root] };
    } else if (eng.name === 'Godot Engine') {
      const exe = firstExisting([match.exe]) || (p && findGodotExe(p));
      if (exe) launch = { exe, args: ['--editor', '--path', root] };
    } else if (projPath) launch = { open: projPath };
  }
  return {
    launch,
    info: {
      name: eng.name,
      version: version || '',
      // GOLEM: found on this PC; can open the project; already lists it; the version it assigned.
      golem: isGodot && golem && golem.found ? { canOpen: !!golem.exe, inGolem: !!gp, assigned: gp ? gp.godotVersion : '' } : null,
      from: eng.evidence || '',
      installed: !!match,
      installedVersion: match ? match.version || '' : '',
      otherVersions: same.filter((i) => i !== match).map((i) => i.version).filter(Boolean),
      canLaunch: !!launch,
    },
  };
}

function projectIssueCount(id, meta) {
  const root = store.rootOf(id);
  const bad = (a) => (THIRD_PARTY.has(a.origin) && !a.license) || (a.attribution && !a.author);
  let n = 0;
  for (const [rel, a] of Object.entries(meta.assets || {})) {
    let missing = false;
    try { missing = !fs.existsSync(resolveInside(root, rel)); } catch { missing = true; }
    if (missing || bad(a)) n++;
  }
  for (const x of meta.external || []) if (bad(x)) n++;
  const tools = meta.tools || [];
  n += tools.filter((t) => !t.license).length;
  const installed = installedView().items;
  for (const t of tools.filter((t) => t.category === 'Engine')) {
    const same = installed.filter((i) => i.name.toLowerCase() === t.name.toLowerCase());
    if (!same.length) n++;
    else if (t.version && same.some((i) => i.version) && !same.some((i) => versionMatches(t.version, i.version))) n++;
  }
  return n;
}

// Detected tools plus the ones the user added by hand. A manual entry wins
// over a detected one with the same name and version.
function installedView() {
  const c = store.config;
  const manual = c.installedManual.map((m) => ({ ...m, manual: true, source: 'Added manually', sources: ['Added manually'] }));
  const key = (i) => `${i.name}|${i.version}`.toLowerCase();
  const manualKeys = new Set(manual.map(key));
  const detected = ((c.installed && c.installed.items) || []).filter((i) => !manualKeys.has(key(i)));
  return {
    at: c.installed ? c.installed.at : null,
    items: sortItems([...manual, ...detected]),
    searchDirs: c.installedSearchDirs,
    knownNames: KNOWN_NAMES,
    knownCategories: KNOWN_CATEGORIES,
  };
}
const installer = require('./installer');
const backup = require('./backup');
const { Updater } = require('./updater');
const obsidian = require('./obsidian');
const golemLib = require('./golem');
const gddCopy = require('./gddcopy');
const { BuildWatch } = require('./buildwatch');
const buildWatch = new BuildWatch();
const godotBuild = require('./godotbuild');
const saveCheck = require('./savecheck');

// ------------------------------------------------- exported Godot builds
// Build Watch in Godot projects. The page names builds and saves by a key from
// the last list, so it can only ask about files that were found or picked here.
const buildLists = new Map(); // project id -> builds, newest first
const buildInfo = new Map(); // "file|size|time" -> what inspectBuild found; the last few
const knownSaves = new Map(); // project id -> Map key -> save
async function listBuilds(id) {
  const dirs = (projEntry(id) || {}).buildDirs || [];
  const list = await godotBuild.findBuilds([store.rootOf(id), ...dirs]);
  buildLists.set(id, list);
  return {
    dirs: dirs.map((dir) => ({ dir, missing: !fs.existsSync(dir) })),
    builds: list.map((b) => {
      const prev = godotBuild.previousOf(list, b.file);
      return { key: godotBuild.digest(b.file), stamp: `${b.size}|${b.at}`, name: b.name, file: b.file, version: b.version, size: b.size, at: b.at, previous: prev ? godotBuild.digest(prev) : null };
    }),
  };
}
async function knownBuild(id, key) {
  if (!buildLists.has(id)) await listBuilds(id);
  const b = buildLists.get(id).find((x) => godotBuild.digest(x.file) === key);
  if (!b) throw new Error('That build is gone.');
  return b;
}
async function inspected(id, key) {
  const b = await knownBuild(id, key);
  const st = await fsp.stat(b.file).catch(() => null);
  if (!st) throw new Error('That build is gone.');
  const k = `${b.file}|${st.size}|${st.mtimeMs}`;
  if (!buildInfo.has(k)) {
    const work = godotBuild.inspectBuild(b.file, { appData: app.getPath('appData') });
    buildInfo.set(k, work);
    work.catch(() => buildInfo.delete(k));
    if (buildInfo.size > 6) buildInfo.delete(buildInfo.keys().next().value);
  }
  return buildInfo.get(k);
}
function rememberSaves(id, list) {
  if (!knownSaves.has(id)) knownSaves.set(id, new Map());
  return list.map((s) => {
    const key = godotBuild.digest(s.file);
    knownSaves.get(id).set(key, s);
    return { key, name: s.name, file: s.file, size: s.size, at: s.at, backup: !!s.backup };
  });
}
function knownSave(id, key) {
  const s = knownSaves.has(id) && knownSaves.get(id).get(key);
  if (!s) throw new Error('That save is gone.');
  return s;
}

// ---------------------------------------------- design doc Markdown copy
// Inside the project folder the path is kept with the project (relative, so
// teammates' copies of VG Builder keep it updated too); outside it, the path is
// specific to this PC and kept in the app config. The doc used is the one last
// loaded or saved here, so the copy never re-reads the doc behind the editor's back.
const copyStatus = new Map(); // id -> { abs, display, scope, state, at, message }
const copyChoice = new Map(); // id -> path picked in the dialog, waiting for "Use this file"
const lastDoc = new Map();    // id -> the design doc as last loaded or saved here
const projEntry = (id) => store.config.projects.find((p) => p.id === id);
async function copyTarget(id) {
  const meta = await store.getProject(id);
  const root = store.rootOf(id);
  const e = projEntry(id) || {};
  if (meta.gddCopy) return { abs: resolveInside(root, meta.gddCopy), display: meta.gddCopy, scope: 'project' };
  if (e.gddCopy) return { abs: e.gddCopy, display: e.gddCopy, scope: 'pc' };
  return null;
}
async function syncGddCopy(id, doc, opts = {}) {
  const t = await copyTarget(id).catch(() => null);
  if (!t) {
    copyStatus.delete(id);
    send('gdd-copy-status', id, null);
    return null;
  }
  const e = projEntry(id);
  const prev = copyStatus.get(id);
  let status;
  try {
    if (!doc) status = { ...t, state: 'waiting' };
    else {
      const r = await gddCopy.syncCopy(t.abs, doc, (e && e.gddCopyHash) || '', opts);
      const at = r.written ? new Date().toISOString() : (prev && prev.at) || (e && e.gddCopyAt) || null;
      if (e && (r.hash !== e.gddCopyHash || (r.written && e.gddCopyAt !== at))) {
        e.gddCopyHash = r.hash;
        e.gddCopyAt = at; // last write, kept across restarts
        await store.saveConfig();
      }
      status = { ...t, state: r.state, at };
    }
  } catch (err) {
    status = { ...t, state: 'error', message: err.message };
  }
  copyStatus.set(id, status);
  send('gdd-copy-status', id, status);
  return status;
}
let updater;

const send = (channel, ...args) => win && !win.isDestroyed() && win.webContents.send(channel, ...args);
const sendStatus = () => send('storage-status', store.storageStatus());

// ------------------------------------------------------------ auto backup
// After a change, back up once things have been quiet for a couple of
// minutes, at most every 15 minutes, and at the latest 30 minutes after the
// first unsaved change. A failed backup (e.g. share offline) retries later.
const QUIET = 2 * 60e3;
const MIN_GAP = 15 * 60e3;
const MAX_WAIT = 30 * 60e3;
const RETRY = 10 * 60e3;
const auto = { timer: null, firstDirtyAt: 0, running: false };

function scheduleBackup(delay) {
  const b = store.config.backup;
  if (!b.enabled || !b.dir) return;
  const now = Date.now();
  if (!auto.firstDirtyAt) auto.firstDirtyAt = now;
  if (delay == null) {
    const last = store.state.lastBackupAt ? Date.parse(store.state.lastBackupAt) : 0;
    delay = Math.min(Math.max(QUIET, last + MIN_GAP - now), auto.firstDirtyAt + MAX_WAIT - now);
  }
  clearTimeout(auto.timer);
  auto.timer = setTimeout(runBackup, Math.max(1000, delay));
}

async function runBackup(reason = 'automatic') {
  if (auto.running) return null;
  auto.running = true;
  clearTimeout(auto.timer);
  const dirtySince = auto.firstDirtyAt;
  auto.firstDirtyAt = 0;
  try {
    const r = await backup.createBackup(store, { reason, appVersion: app.getVersion() });
    store.state.lastBackupAt = r.manifest.createdAt;
    store.state.lastBackupError = null;
    return r;
  } catch (e) {
    store.state.lastBackupError = e.message;
    if (reason === 'automatic') {
      auto.firstDirtyAt = dirtySince || Date.now();
      scheduleBackup(RETRY);
    }
    throw e;
  } finally {
    auto.running = false;
    await store.saveState();
    sendStatus();
  }
}

// Shared storage: upload offline edits and pick up other PCs' changes.
async function pollShared() {
  if (!store || !store.isShared()) return;
  const changed = await store.poll().catch(() => []);
  for (const id of changed) send('project-changed', id);
  sendStatus();
}

// Thumbnails and media previews are served through a private scheme that only
// exposes files inside registered project folders.
protocol.registerSchemesAsPrivileged([
  { scheme: 'vgasset', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);
const PREVIEW_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico', '.avif', '.wav', '.mp3', '.ogg', '.flac', '.m4a', '.opus', '.mp4', '.webm', '.ogv', '.mov']);

let store;
let win;
const watchers = new Map();
const scanCache = new Map(); // projectId -> last scan result

function resolveInside(root, rel) {
  const full = path.resolve(root, String(rel));
  const base = path.resolve(root);
  if (full !== base && !full.toLowerCase().startsWith(base.toLowerCase() + path.sep)) throw new Error('Path is outside the project.');
  return full;
}

function registerAssetProtocol() {
  protocol.handle('vgasset', async (request) => {
    try {
      const url = new URL(request.url);
      const [id, ...segs] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      const full = resolveInside(store.rootOf(id), segs.join('/'));
      if (!PREVIEW_EXTS.has(path.extname(full).toLowerCase())) return new Response('Unsupported', { status: 415 });
      return net.fetch(pathToFileURL(full).toString(), { headers: request.headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function watchProject(id) {
  if (watchers.has(id)) return;
  let root;
  try {
    root = store.rootOf(id);
  } catch {
    return;
  }
  let timer = null;
  try {
    const w = fs.watch(root, { recursive: true }, (_evt, file) => {
      if (file && String(file).replace(/\\/g, '/').startsWith(META_DIR + '/')) return;
      clearTimeout(timer);
      timer = setTimeout(() => win && !win.isDestroyed() && win.webContents.send('project-changed', id), 800);
    });
    w.on('error', () => unwatch(id));
    watchers.set(id, w);
  } catch {
    /* watching is best-effort */
  }
}
function unwatch(id) {
  const w = watchers.get(id);
  if (w) w.close();
  watchers.delete(id);
}

async function doScan(id) {
  const meta = await store.getProject(id);
  const root = store.rootOf(id);
  const result = await scanProject(root);
  const present = new Set(result.files.map((f) => f.rel));
  const missing = Object.keys(meta.assets)
    .filter((rel) => !present.has(rel))
    .map((rel) => {
      const ext = path.extname(rel).toLowerCase();
      return { rel, name: path.posix.basename(rel), ext, category: categorize(ext) };
    });
  // Only report missing files when we actually saw the whole tree.
  const out = { ...result, missing: result.truncated ? [] : missing };
  scanCache.set(id, out);
  await store.recordScan(id, result.files.length);
  watchProject(id);
  return out;
}

const handlers = {
  'projects:list': async () => {
    const list = await store.listProjects();
    for (const p of list) {
      if (!p.available) continue;
      try { p.issues = projectIssueCount(p.id, await store.getProject(p.id)); } catch { /* leave it out */ }
    }
    return list;
  },
  'projects:get': (id) => store.getProject(id),
  'projects:add': async (info) => {
    const id = await store.addProject(info);
    unwatch(id); // a moved project re-added: watch its new folder
    scanCache.delete(id);
    return id;
  },
  'projects:findMoved': (id) => store.findMovedFolder(id),
  'conflicts:list': (id) => store.listConflicts(id),
  'conflicts:compare': (id, name) => store.compareConflict(id, name),
  'conflicts:restore': (id, name) => store.restoreConflict(id, name),
  'conflicts:delete': (id, name) => store.deleteConflict(id, name),
  'conflicts:reveal': async (id, name) => shell.showItemInFolder((await store.conflictFile(id, name)).file),
  'projects:checkFolder': (id, root) => store.folderMatch(id, String(root || '')),
  'projects:relocate': async (id, root, opts) => {
    unwatch(id);
    scanCache.delete(id);
    return store.relocateProject(id, root, opts || {});
  },
  'projects:update': (id, patch) => store.updateProjectInfo(id, patch),
  'projects:remove': (id) => {
    unwatch(id);
    scanCache.delete(id);
    return store.removeProject(id);
  },
  'projects:root': (id) => store.rootOf(id),
  'assets:scan': (id) => doScan(id),
  'gdd:get': async (id) => {
    const doc = await store.getGdd(id);
    lastDoc.set(id, doc);
    syncGddCopy(id, doc).catch(() => {}); // bring the copy up to date (e.g. after another PC saved)
    return doc;
  },
  'gdd:save': async (id, doc, opts) => {
    const saved = await store.saveGdd(id, doc, { force: !!(opts && opts.force) });
    lastDoc.set(id, saved);
    syncGddCopy(id, saved).catch(() => {});
    // An "Edit with VG Builder" window on the same doc checks for the change now.
    for (const q of quickWins.values()) if (q.pid === id && !q.win.isDestroyed()) q.win.webContents.send('quick-check');
    return saved;
  },
  'gddCopy:status': async (id) => {
    if (copyStatus.has(id)) return copyStatus.get(id);
    const t = await copyTarget(id).catch(() => null);
    return t ? { ...t, at: (projEntry(id) || {}).gddCopyAt || null } : null; // not synced yet this session
  },
  // Pick the file with the save dialog. The path is only used after the page confirms.
  'gddCopy:choose': async (id) => {
    const root = store.rootOf(id);
    const t = await copyTarget(id).catch(() => null);
    const meta = await store.getProject(id);
    // VGB_TEST_SAVEPATH (dev self-checks only) stands in for the save dialog.
    const r = process.env.VGB_TEST_SAVEPATH ? { canceled: false, filePath: process.env.VGB_TEST_SAVEPATH } : await dialog.showSaveDialog(win, {
      title: 'Keep a Markdown copy of the design doc in…',
      defaultPath: t ? t.abs : path.join(root, `${meta.name.replace(/[<>:"/\\|?*]+/g, '_')} GDD.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }],
      properties: ['showOverwriteConfirmation'],
    });
    if (r.canceled || !r.filePath) return null;
    copyChoice.set(id, r.filePath);
    const rel = path.relative(root, r.filePath);
    return { path: r.filePath, foreign: await gddCopy.isForeignFile(r.filePath), inProject: !!rel && !rel.startsWith('..') && !path.isAbsolute(rel) };
  },
  'gddCopy:set': async (id) => {
    const p = copyChoice.get(id);
    if (!p) throw new Error('Choose the file again.');
    copyChoice.delete(id);
    const root = store.rootOf(id);
    const rel = path.relative(root, p);
    const e = projEntry(id);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      await store.setGddCopyPath(id, rel.split(path.sep).join('/'));
      if (e) e.gddCopy = '';
    } else {
      if ((await store.getProject(id)).gddCopy) await store.setGddCopyPath(id, '');
      if (e) e.gddCopy = p;
    }
    if (e) { e.gddCopyHash = ''; e.gddCopyAt = ''; }
    await store.saveConfig();
    const doc = lastDoc.has(id) ? lastDoc.get(id) : await store.getGdd(id);
    return syncGddCopy(id, doc, { force: true });
  },
  'gddCopy:stop': async (id) => {
    if ((await store.getProject(id)).gddCopy) await store.setGddCopyPath(id, '');
    const e = projEntry(id);
    if (e) { e.gddCopy = ''; e.gddCopyHash = ''; e.gddCopyAt = ''; }
    await store.saveConfig();
    copyStatus.delete(id);
    return null; // the file itself is left where it is
  },
  'gddCopy:overwrite': async (id) => {
    const doc = lastDoc.has(id) ? lastDoc.get(id) : await store.getGdd(id);
    return syncGddCopy(id, doc, { force: true });
  },
  'gddCopy:reveal': async (id) => {
    const t = await copyTarget(id);
    if (!t) throw new Error('No Markdown copy is set up.');
    if (fs.existsSync(t.abs)) shell.showItemInFolder(t.abs);
    else throw new Error("The file doesn't exist yet: it's written when the design doc is saved.");
  },
  'gdd:check': (id) => store.checkGdd(id),
  'story:get': (id) => store.getStory(id),
  'story:save': (id, data, opts) => store.saveStory(id, data, { force: !!(opts && opts.force) }),
  'story:check': (id) => store.checkStory(id),
  'achievements:get': (id) => store.getData(id, 'achievements'),
  'achievements:save': (id, data, opts) => store.saveData(id, 'achievements', data, { force: !!(opts && opts.force) }),
  'achievements:check': (id) => store.checkData(id, 'achievements'),
  // Import Obsidian notes: the picker and the reading both happen here, so the
  // page never hands the main process an arbitrary path.
  'gdd:import': async (kind) => {
    const folder = kind === 'folder';
    // VGB_TEST_IMPORT (dev self-checks only) stands in for the picker.
    const r = process.env.VGB_TEST_IMPORT ? { canceled: false, filePaths: process.env.VGB_TEST_IMPORT.split('|') } : await dialog.showOpenDialog(win, folder
      ? { title: 'Choose an Obsidian vault or a folder of notes', properties: ['openDirectory'] }
      : { title: 'Choose one or more Obsidian notes', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Markdown notes', extensions: ['md'] }] });
    if (r.canceled || !r.filePaths.length) return null;
    const result = folder ? await obsidian.importFolder(r.filePaths[0]) : await obsidian.importFiles(r.filePaths);
    return { ...result, source: folder ? r.filePaths[0] : r.filePaths.length === 1 ? r.filePaths[0] : `${r.filePaths.length} notes` };
  },
  'assets:update': (id, rels, patch, opts) => store.updateAssets(id, rels, patch || {}, opts || {}),
  'assets:forget': (id, rels) => store.forgetAssets(id, rels),
  'assets:restore': (id, snap, note) => store.restoreAssets(id, snap || {}, note),
  'fields:set': (id, defs) => store.setFields(id, defs),
  'fields:adoptAssignee': (id, fieldId) => store.adoptAssigneeField(id, fieldId),
  'claims:list': (id) => store.listClaims(id),
  'claims:set': (id, refs, minutes) => store.setClaims(id, refs, minutes),
  'assets:relink': (id, from, to) => store.relinkAsset(id, from, to),
  'external:upsert': (id, item, opts) => store.upsertExternal(id, item || {}, opts || {}),
  'external:add': (id, items) => store.addExternals(id, (Array.isArray(items) ? items : []).slice(0, 1000)),
  'external:remove': (id, extId) => store.removeExternal(id, extId),
  'tools:upsert': (id, tools) => store.upsertTools(id, Array.isArray(tools) ? tools : [tools]),
  'tools:remove': (id, toolId) => store.removeTool(id, toolId),
  'tools:library': () => store.config.toolLibrary,
  'tools:detect': async (id) => {
    const scan = scanCache.get(id) || (await doScan(id));
    const meta = await store.getProject(id);
    const known = new Set(meta.tools.map((t) => t.name.toLowerCase()));
    const found = await detectTools(store.rootOf(id), scan.files);
    return found.map((t) => ({ ...t, alreadyTracked: known.has(t.name.toLowerCase()) }));
  },
  'shell:open': async (id, rel) => {
    const err = await shell.openPath(resolveInside(store.rootOf(id), rel));
    if (err) throw new Error(err);
  },
  'shell:reveal': (id, rel) => shell.showItemInFolder(resolveInside(store.rootOf(id), rel || '.')),
  'shell:url': (url) => {
    const u = new URL(String(url));
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Only web links can be opened.');
    return shell.openExternal(u.toString());
  },
  'dialog:folder': async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  },
  'export:save': async (defaultName, content) => {
    const ext = path.extname(defaultName).slice(1) || 'txt';
    const r = await dialog.showSaveDialog(win, { defaultPath: defaultName, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (r.canceled || !r.filePath) return null;
    await fsp.writeFile(r.filePath, String(content), 'utf8');
    savedFiles.add(r.filePath);
    return r.filePath;
  },
  // "Show in folder" on a save notice: only for files this app saved.
  'shell:revealSaved': (p) => {
    if (!savedFiles.has(p)) throw new Error('Unknown file.');
    if (!fs.existsSync(p)) throw new Error('That file no longer exists.');
    shell.showItemInFolder(p);
  },
  // Dropped items: is it a folder? (Files dropped on the window are not projects.)
  'path:isDir': async (p) => {
    const st = await fsp.stat(String(p)).catch(() => null);
    return !!(st && st.isDirectory());
  },
  'projects:engine': (id) => projectEngine(id).then((e) => e && e.info),
  'buildwatch:get': (id) => buildWatch.get(store.rootOf(id)),
  'buildwatch:details': (id, test) => buildWatch.details(store.rootOf(id), String(test || '')),
  'buildwatch:openLog': async (id, test, reveal) => {
    const { file } = buildWatch.details(store.rootOf(id), String(test || ''));
    if (!file) throw new Error('That log is gone.');
    if (reveal) return shell.showItemInFolder(file);
    const err = await shell.openPath(file);
    if (err) throw new Error(err);
  },
  'builds:list': (id) => listBuilds(id),
  'builds:addDir': async (id) => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose the folder your builds are in', properties: ['openDirectory'] });
    const e = projEntry(id);
    if (r.canceled || !r.filePaths[0] || !e) return null;
    const dir = r.filePaths[0];
    if (!(e.buildDirs || []).some((d) => samePath(d, dir))) {
      e.buildDirs = [...(e.buildDirs || []), dir];
      await store.saveConfig();
    }
    return listBuilds(id);
  },
  'builds:removeDir': async (id, dir) => {
    const e = projEntry(id);
    if (e && e.buildDirs) {
      e.buildDirs = e.buildDirs.filter((d) => d !== dir);
      await store.saveConfig();
    }
    return listBuilds(id);
  },
  'builds:inspect': async (id, key) => {
    const { sources, ...info } = await inspected(id, key);
    return info;
  },
  'builds:compare': async (id, from, to) => {
    const c = godotBuild.compareBuilds(await inspected(id, from), await inspected(id, to));
    // The page shows the first few hundred of each.
    for (const k of ['added', 'removed', 'changed', 'moved']) c[k] = { count: c[k].length, items: c[k].slice(0, 300) };
    return c;
  },
  'builds:reveal': async (id, key) => shell.showItemInFolder((await knownBuild(id, key)).file),
  'builds:saves': async (id, key) => {
    const { userDir } = await inspected(id, key);
    return { dir: userDir, saves: rememberSaves(id, await saveCheck.findSaves(userDir)) };
  },
  'builds:pickSave': async (id) => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose a save file', properties: ['openFile'], filters: [{ name: 'All files', extensions: ['*'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const file = r.filePaths[0];
    const st = await fsp.stat(file);
    return rememberSaves(id, [{ file, name: path.basename(file), size: st.size, at: st.mtimeMs }])[0];
  },
  'builds:checkSave': async (id, key, save) => {
    const s = knownSave(id, save);
    return saveCheck.checkSave(s.file, await inspected(id, key));
  },
  'builds:revealSave': (id, save) => shell.showItemInFolder(knownSave(id, save).file),
  'builds:logs': async (id, key) => {
    const { userDir } = await inspected(id, key);
    return userDir ? saveCheck.readLogs(userDir) : { files: [], groups: [] };
  },
  'builds:openLogs': async (id, key) => {
    const { userDir } = await inspected(id, key);
    const err = userDir ? await shell.openPath(path.join(userDir, 'logs')) : 'This game has no logs on this PC.';
    if (err) throw new Error(err);
  },
  // Open the project in GOLEM (GodotHub) with its documented CLI: `godothub open <path>`.
  // A project GOLEM doesn't list yet is added (--add), which GOLEM itself does.
  'projects:openInGolem': async (id) => {
    const golem = await golemLib.readGolem();
    if (!golem.exe) throw new Error("GOLEM isn't installed on this PC.");
    const root = store.rootOf(id);
    const args = ['open', root, ...(golemLib.findProject(golem, root) ? [] : ['--add'])];
    await new Promise((resolve, reject) => {
      const child = require('node:child_process').spawn(golem.exe, args, { detached: true, stdio: 'ignore', cwd: path.dirname(golem.exe) });
      child.once('spawn', () => { child.unref(); resolve(); });
      child.once('error', (err) => reject(new Error(`Couldn't start GOLEM: ${err.message}`)));
    });
  },
  // GOLEM's projects that aren't VG Builder projects yet (for "Add project").
  'golem:projects': async () => {
    const golem = await golemLib.readGolem();
    const have = new Set(store.config.projects.map((p) => path.resolve(p.root).toLowerCase()));
    return golem.projects.filter((p) => !p.missing && !have.has(path.resolve(p.path).toLowerCase()))
      .map((p) => ({ name: p.name, path: p.path, godotVersion: p.godotVersion, workspace: p.workspace }));
  },
  'projects:launchEngine': async (id) => {
    const e = await projectEngine(id);
    if (!e || !e.launch) throw new Error('No installed engine to open this project with.');
    if (e.launch.open) {
      const err = await shell.openPath(e.launch.open);
      if (err) throw new Error(err);
    } else {
      // Wait until it has started (or failed): an unhandled 'error' would crash the app.
      await new Promise((resolve, reject) => {
        const child = require('node:child_process').spawn(e.launch.exe, e.launch.args, { detached: true, stdio: 'ignore', cwd: store.rootOf(id) });
        child.once('spawn', () => { child.unref(); resolve(); });
        child.once('error', (err) => reject(new Error(`Couldn't start ${path.basename(e.launch.exe)}: ${err.message}`)));
      });
    }
    return e.info;
  },
  'clipboard:write': (text) => clipboard.writeText(String(text)),
  'installed:get': () => installedView(),
  'installed:scan': async () => {
    store.config.installed = { at: new Date().toISOString(), items: await detectInstalled({ extraRoots: store.config.installedSearchDirs }) };
    await store.saveConfig();
    return installedView();
  },
  // Only locations listed on the page can be opened.
  'installed:reveal': (p) => {
    const item = installedView().items.find((i) => (i.exe && i.exe === p) || (i.path && i.path === p));
    if (!item) throw new Error('Unknown location.');
    if (!fs.existsSync(p)) throw new Error('That location no longer exists.');
    if (item.exe === p) return shell.showItemInFolder(p);
    return shell.openPath(p);
  },
  'installed:pick': async (kind) => {
    const r = await dialog.showOpenDialog(win, kind === 'folder'
      ? { title: 'Choose the tool\'s folder', properties: ['openDirectory'] }
      : { title: 'Choose the tool\'s program', properties: ['openFile'], filters: [{ name: 'Programs', extensions: ['exe'] }, { name: 'All files', extensions: ['*'] }] });
    return r.canceled ? null : r.filePaths[0];
  },
  'installed:inspect': (p) => inspectPath(p),
  'installed:saveManual': async (entry) => {
    const s = (v, n = 300) => (v == null ? '' : String(v).slice(0, n).trim());
    const clean = { name: s(entry.name), category: s(entry.category, 50) || 'Other', version: s(entry.version, 60), path: s(entry.path, 1000), exe: s(entry.exe, 1000), notes: s(entry.notes, 1000) };
    if (!clean.name) throw new Error('Give the tool a name.');
    for (const k of ['path', 'exe']) if (clean[k] && !path.isAbsolute(clean[k])) throw new Error('Use a full path, e.g. D:\\Engines\\Godot.');
    const list = store.config.installedManual;
    const i = list.findIndex((m) => m.id === entry.id);
    if (i >= 0) list[i] = { ...list[i], ...clean };
    else list.push({ id: require('node:crypto').randomUUID(), addedAt: new Date().toISOString(), ...clean });
    await store.saveConfig();
    return installedView();
  },
  'installed:removeManual': async (id) => {
    store.config.installedManual = store.config.installedManual.filter((m) => m.id !== id);
    await store.saveConfig();
    return installedView();
  },
  'installed:addSearchDir': async (dir) => {
    dir = path.resolve(String(dir));
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('Choose an existing folder.');
    const dirs = store.config.installedSearchDirs;
    if (!dirs.some((d) => d.toLowerCase() === dir.toLowerCase())) dirs.push(dir);
    await store.saveConfig();
    return installedView();
  },
  'installed:removeSearchDir': async (dir) => {
    store.config.installedSearchDirs = store.config.installedSearchDirs.filter((d) => d !== dir);
    await store.saveConfig();
    return installedView();
  },
  'storage:status': () => store.storageStatus(),
  'storage:pick': async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  },
  'storage:set': async (opts) => {
    const report = await store.setStorage(opts || {});
    return { report, status: store.storageStatus() };
  },
  'storage:sharedProjects': () => store.sharedProjects(),
  'backup:set': async (patch) => {
    await store.setBackup(patch || {});
    if (!store.config.backup.enabled) clearTimeout(auto.timer);
    return store.storageStatus();
  },
  'backup:now': async () => {
    const r = await runBackup('manual');
    return { path: r.path, status: store.storageStatus() };
  },
  'backup:list': () => backup.listBackups(store.config.backup.dir),
  'backup:restore': async (snapPath, opts) => {
    clearTimeout(auto.timer);
    const report = await backup.restoreBackup(store, snapPath, opts || {}, { appVersion: app.getVersion() });
    store.state.lastBackupAt = new Date().toISOString(); // the safety backup
    await store.saveState();
    return report;
  },
  'backup:open': async () => {
    const dir = path.join(store.config.backup.dir, backup.BACKUP_DIR);
    if (!fs.existsSync(dir)) throw new Error('No backups yet.');
    const err = await shell.openPath(dir);
    if (err) throw new Error(err);
  },
  'prefs:get': () => store.config.prefs,
  'prefs:set': async (patch) => {
    const prefs = await store.setPrefs(patch);
    applyPrefs();
    if (patch && patch.autoUpdate === true) updater.maybeCheck();
    // Add or remove Explorer's "Edit with VG Builder" entries straight away.
    if (patch && typeof patch.explorerMenu === 'boolean' && installer.isInstalledCopy()) {
      const shellMenu = require('./shellmenu');
      if (prefs.explorerMenu) await shellMenu.register(installer.installedExe());
      else await shellMenu.unregister();
    }
    return prefs;
  },
  'update:status': () => updater.status(),
  'update:check': () => updater.check(),
  'update:install': () => updater.install(),
  'update:notes': () => {
    const st = updater.status();
    return shell.openExternal((st.latest && st.latest.notesUrl) || st.releasesPage);
  },
  'app:info': () => ({ defaultUserName: defaultUserName(), version: app.getVersion(), portable: installer.isPortableBuild(), installed: installer.isInstalledCopy(), installDir: installer.installDir(), startProject: takePendingProject(), mcp: mcpCommand() }),
};

// Work still running (e.g. a save sent as a window closes) is waited for before quitting.
const inflight = new Set();
function track(p) {
  inflight.add(p);
  p.finally(() => inflight.delete(p)).catch(() => {});
  return p;
}

for (const [channel, fn] of Object.entries(handlers)) {
  ipcMain.handle(channel, (_e, ...args) => track((async () => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  })()));
}

// Theme goes through nativeTheme so the title bar, native menus and the
// page's prefers-color-scheme all follow it. Zoom scales the whole interface.
const windowBg = () => (nativeTheme.shouldUseDarkColors ? '#14161a' : '#f6f7f9');
function applyPrefs() {
  const { theme, zoom } = store.config.prefs;
  nativeTheme.themeSource = theme;
  for (const w of BrowserWindow.getAllWindows()) {
    w.setBackgroundColor(windowBg());
    w.webContents.setZoomFactor(zoom);
  }
}

// The page's process died (crash, out of memory, or blocked by Windows).
// Reload once; if it dies again within a minute, explain and let the user
// reload or quit.
let rendererFailures = [];
async function onRendererGone(details) {
  if (!win || win.isDestroyed() || details.reason === 'clean-exit') return;
  console.log(`[renderer gone] ${details.reason} (exit code ${details.exitCode})`);
  const now = Date.now();
  rendererFailures = rendererFailures.filter((t) => now - t < 60e3).concat(now);
  if (!win.isVisible()) win.show();
  if (rendererFailures.length === 1) return win.webContents.reload();
  const r = await dialog.showMessageBox(win, {
    type: 'error',
    title: 'VG Builder',
    message: 'VG Builder\'s window stopped working.',
    detail: `Reason: ${details.reason}. Your projects and notes are safe: they're saved as you go.\n\nIf this keeps happening right after installing or updating, Windows Smart App Control or antivirus may have blocked one of VG Builder's files. Wait a minute and reload, or restart VG Builder.`,
    buttons: ['Reload', 'Quit'],
    defaultId: 0,
    cancelId: 1,
  });
  if (r.response === 0 && !win.isDestroyed()) win.webContents.reload();
  else app.quit();
}

// Title bar and taskbar. (The exe's own icon stays Electron's: see scripts/build-icons.js.)
const APP_ICON = path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: windowBg(),
    title: 'VG Builder',
    icon: APP_ICON,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.on('render-process-gone', (_e, details) => onRendererGone(details));
  prepareWindow(win);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// ------------------------------------------------------------ Claude (MCP)
// Claude starts src/mcp.js with this app's own executable running as Node.
// While the app is open, the tools run here, through a private pipe.
const mcpTools = require('./mcp-tools');
const mcpBridge = require('./mcp-bridge');
function mcpCommand() {
  // Prefer the installed copy, whose path doesn't change between updates.
  const installedExe = path.join(installer.installDir(), 'VG Builder.exe');
  const useInstalled = app.isPackaged && fs.existsSync(installedExe);
  const exe = useInstalled ? installedExe : process.execPath;
  const script = useInstalled ? path.join(installer.installDir(), 'resources', 'app', 'src', 'mcp.js') : path.join(__dirname, 'mcp.js');
  return { exe, script, installed: useInstalled, dev: !app.isPackaged };
}
function startMcpBridge() {
  const backend = {
    store,
    scan: async (id) => scanCache.get(id) || doScan(id),
    changed: (kind, id) => {
      if (kind === 'project') return send('project-changed', id);
      if (kind === 'gdd') {
        send('gdd-external', id);
        for (const q of quickWins.values()) if (q.pid === id && !q.win.isDestroyed()) q.win.webContents.send('quick-check');
        return;
      }
      send('data-external', kind, id);
    },
  };
  mcpBridge.startServer(app.getPath('userData'), async (name, args) => {
    if (name !== 'tool') throw new Error('Unknown request.');
    return mcpTools.callTool(backend, String(args.name), args.args || {});
  });
}

// Shared by the main window and the design doc windows.
let snapshotTaken = false;
function prepareWindow(w) {
  w.once('ready-to-show', () => w.show());
  // Never leave an invisible window: if the page hasn't shown in time (its
  // process can fail to start, e.g. when Windows blocks one of Electron's
  // files), show the window anyway so the user can see what happened.
  setTimeout(() => !w.isDestroyed() && !w.isVisible() && w.show(), 10e3);
  w.webContents.on('did-finish-load', applyPrefs);
  // Dev self-check: VGB_SNAPSHOT=out.png captures the first window and quits;
  // renderer errors are echoed to stdout.
  w.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') console.log(`[renderer ${e.level}] ${e.message}`);
  });
  if (process.env.VGB_SNAPSHOT && !snapshotTaken) {
    snapshotTaken = true;
    w.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        if (process.env.VGB_SNAPSHOT_JS) await w.webContents.executeJavaScript(process.env.VGB_SNAPSHOT_JS).catch((e) => console.log('[snapshot js]', e.message));
        setTimeout(async () => {
          const img = await w.webContents.capturePage();
          fs.writeFileSync(process.env.VGB_SNAPSHOT, img.toPNG());
          app.quit();
        }, 1500);
      }, 2500);
    });
  }
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
}

function showWindow(w) {
  if (w.webContents.isCrashed()) w.webContents.reload();
  if (!w.isVisible()) w.show();
  if (w.isMinimized()) w.restore();
  w.focus();
}

// The main window, opened on a project if given.
let pendingProject = null;
function takePendingProject() {
  const id = pendingProject;
  pendingProject = null;
  return id;
}
function openMainWindow(pid) {
  if (win && !win.isDestroyed()) {
    if (pid) send('open-project', pid);
    return showWindow(win);
  }
  pendingProject = pid || null;
  createWindow();
}

// ------------------------------------------- "Edit with VG Builder" windows
// Explorer's right-click entry runs VG Builder with --gdd <path> (a project
// folder, a design doc .json or a Markdown note). Each opens its own small
// editor window. The page never names a file: it only edits the one it was
// opened on. A project's own design doc is read and saved through the store,
// so a shared-folder project saves to the shared copy like the main window.
const quickedit = require('./quickedit');
const quickWins = new Map(); // webContents id -> { win, target, pid, meta, baseHash, projectDoc }

function projectForFile(file) {
  return store.config.projects.find((p) => {
    try {
      return samePath(store.localFile(p.id, 'gdd'), file);
    } catch {
      return false;
    }
  }) || null;
}
// Inside the store's queue for the doc, so reads and writes don't interleave.
const inQueue = (q, fn) => (q.pid ? store.enqueue(q.pid + ':gdd', fn) : fn());
const ioOf = (q) => (q.pid ? { read: () => store.readDoc(q.pid, 'gdd'), write: (text) => store.writeDoc(q.pid, 'gdd', text) } : quickedit.fileIO(q.target.file));

async function bindTarget(q, p) {
  q.target = await quickedit.resolveTarget(p);
  const proj = projectForFile(q.target.file);
  q.pid = proj ? proj.id : null;
}

const argAfter = (argv, flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
};

async function openQuick(p, cwd) {
  const q = {};
  try {
    await bindTarget(q, path.resolve(cwd || process.cwd(), String(p).replace(/^"|"$/g, '')));
  } catch (e) {
    dialog.showErrorBox("VG Builder can't edit this", e.message);
    return null;
  }
  for (const o of quickWins.values()) {
    if (!o.win.isDestroyed() && samePath(o.target.file, q.target.file)) {
      showWindow(o.win);
      return o.win;
    }
  }
  const w = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 720,
    minHeight: 460,
    backgroundColor: windowBg(),
    title: `${q.target.name}: design doc`,
    icon: APP_ICON,
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  q.win = w;
  const wcId = w.webContents.id;
  quickWins.set(wcId, q);
  w.on('closed', () => quickWins.delete(wcId));
  w.webContents.on('render-process-gone', (_e, d) => d.reason !== 'clean-exit' && !w.isDestroyed() && w.webContents.reload());
  prepareWindow(w);
  // The page blocks closing while it holds edits it couldn't save.
  w.webContents.on('will-prevent-unload', (e) => {
    const r = dialog.showMessageBoxSync(w, {
      type: 'warning',
      title: 'VG Builder',
      message: 'Close without saving your changes?',
      detail: 'This file was updated somewhere else, so your latest changes haven\'t been saved. Choose a version in the window to save them.',
      buttons: ['Close without saving', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
    });
    if (r === 0) e.preventDefault();
  });
  w.loadFile(path.join(__dirname, 'renderer', 'quick.html'));
  return w;
}

// Names to suggest for "Assigned to": this PC's user, asset assignees, people in Activity.
function peopleOf(meta, doc) {
  const names = new Map();
  const add = (n) => { if (n && String(n).trim()) names.set(String(n).trim().toLowerCase(), String(n).trim()); };
  add(store.userName());
  if (meta) {
    for (const a of Object.values(meta.assets || {})) add(a.assignee);
    for (const x of meta.external || []) add(x.assignee);
    for (const a of (meta.activity || []).slice(0, 500)) add(a.by);
  }
  for (const s of (doc && doc.sections) || []) add(s.assignee);
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

const quickHandlers = {
  'quick:open': async (q) => {
    const r = await inQueue(q, () => quickedit.openDoc(q.target, ioOf(q)));
    q.meta = r.meta;
    q.baseHash = r.baseHash;
    q.projectDoc = r.projectDoc;
    const project = q.pid ? await store.getProject(q.pid).catch(() => null) : null;
    q.win.setTitle(`${q.target.name}: design doc`);
    return {
      doc: r.doc,
      kind: q.target.kind,
      name: q.target.name,
      file: q.target.file,
      folder: q.target.folder,
      titleLine: q.target.kind !== 'md' || !!r.meta.titleLine,
      project: q.pid ? { id: q.pid, name: (project && project.name) || q.target.name, shared: store.isShared() } : null,
      me: store.userName(),
      people: peopleOf(project, r.doc),
      isCopy: !!r.projectDoc,
    };
  },
  'quick:check': async (q) => {
    if (q.baseHash === undefined) return { changed: false };
    const r = await inQueue(q, () => quickedit.checkDoc(q.target, q.baseHash, ioOf(q)));
    return { changed: r.changed, hash: r.hash };
  },
  'quick:save': async (q, doc, opts) => {
    if (!doc || !Array.isArray(doc.sections)) throw new Error('Nothing to save.');
    const r = await inQueue(q, () => quickedit.saveDoc(q.target, doc, q.meta, q.baseHash, { force: !!(opts && opts.force), io: ioOf(q) }));
    if (r.changed) return { changed: true, hash: r.hash };
    q.baseHash = r.hash;
    if (q.pid) {
      // The main window shows "This file has been updated"; the Markdown copy follows.
      send('gdd-external', q.pid);
      const saved = { ...doc, updatedAt: r.savedAt };
      lastDoc.set(q.pid, saved);
      syncGddCopy(q.pid, saved).catch(() => {});
    }
    return { savedAt: r.savedAt };
  },
  // A Markdown copy made by VG Builder: edit the design doc it was made from.
  'quick:useProjectDoc': async (q) => {
    if (!q.projectDoc) throw new Error('This note isn\'t a copy of a design doc.');
    await bindTarget(q, path.dirname(path.dirname(q.projectDoc)));
    q.projectDoc = null;
    return quickHandlers['quick:open'](q);
  },
  'quick:openInApp': (q) => openMainWindow(q.pid),
  'quick:reveal': (q) => {
    if (fs.existsSync(q.target.file)) shell.showItemInFolder(q.target.file);
    else shell.openPath(q.target.folder);
  },
};
for (const [channel, fn] of Object.entries(quickHandlers)) {
  ipcMain.handle(channel, (e, ...args) => track((async () => {
    const q = quickWins.get(e.sender.id);
    if (!q) return { ok: false, error: 'This window isn\'t a design doc editor.' };
    try {
      return { ok: true, value: await fn(q, ...args) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  })()));
}

if (process.env.VGB_USER_DATA) app.setPath('userData', path.resolve(process.env.VGB_USER_DATA));
if (process.platform === 'win32') app.setAppUserModelId(installer.AUMID);

// Let saves finish (at most 5 s) before quitting, so no file is left half written.
let quitWaited = false;
app.on('will-quit', (e) => {
  buildWatch.stop();
  if (quitWaited || !inflight.size) return;
  e.preventDefault();
  quitWaited = true;
  Promise.race([Promise.allSettled([...inflight]), new Promise((r) => setTimeout(r, 5000))]).then(() => app.quit());
});

app.on('window-all-closed', () => {
  for (const id of [...watchers.keys()]) unwatch(id);
  app.quit();
});

app.whenReady().then(async () => {
  // Install / update / uninstall prompts come before the single-instance check,
  // so running a newer build offers an update even while the old one is open.
  if (!(await installer.handleStartup())) return app.quit();
  if (!app.requestSingleInstanceLock()) return app.quit();
  app.on('second-instance', (_e, argv, cwd) => {
    if (!store) return; // still starting
    // "Edit with VG Builder" in Explorer: open that design doc in its own window.
    const gdd = argAfter(argv, '--gdd');
    if (gdd) return openQuick(gdd, cwd);
    // Opening VG Builder again also repairs a window that never loaded.
    openMainWindow();
  });
  store = new Store(app.getPath('userData'));
  await store.init();
  store.on('change', () => scheduleBackup());
  store.on('notice', (text) => send('storage-notice', text));
  store.on('status', sendStatus);
  setInterval(pollShared, 30e3);
  registerAssetProtocol();
  if (!process.argv.includes('--devtools')) Menu.setApplicationMenu(null);
  applyPrefs(); // before the window exists, so it opens in the right theme
  nativeTheme.on('updated', () => win && !win.isDestroyed() && win.setBackgroundColor(windowBg()));
  updater = new Updater({ userDir: app.getPath('userData'), canInstall: installer.isPortableBuild() });
  await updater.load();
  updater.on('status', (s) => send('update-status', s));
  if (!process.env.VGB_SNAPSHOT || process.env.VGB_MCP_BRIDGE) startMcpBridge();
  const gdd = argAfter(process.argv, '--gdd');
  if (gdd) {
    if (!(await openQuick(gdd))) return app.quit();
  } else createWindow();
  // Check for a new release shortly after start-up, then every few hours
  // (the updater itself checks GitHub at most once a day).
  const autoCheck = () => store.config.prefs.autoUpdate && !process.env.VGB_SNAPSHOT && updater.maybeCheck();
  setTimeout(autoCheck, 8e3);
  setInterval(autoCheck, 6 * 60 * 60 * 1000);
});
