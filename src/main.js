'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, Menu, clipboard, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;
const { pathToFileURL } = require('node:url');
const { Store, defaultUserName, META_DIR } = require('./store');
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
  'projects:add': (info) => store.addProject(info),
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
  'gdd:save': async (id, doc) => {
    const saved = await store.saveGdd(id, doc);
    lastDoc.set(id, saved);
    syncGddCopy(id, saved).catch(() => {});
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
    return prefs;
  },
  'update:status': () => updater.status(),
  'update:check': () => updater.check(),
  'update:install': () => updater.install(),
  'update:notes': () => {
    const st = updater.status();
    return shell.openExternal((st.latest && st.latest.notesUrl) || st.releasesPage);
  },
  'app:info': () => ({ defaultUserName: defaultUserName(), version: app.getVersion(), portable: installer.isPortableBuild(), installed: installer.isInstalledCopy(), installDir: installer.installDir() }),
};

for (const [channel, fn] of Object.entries(handlers)) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  });
}

// Theme goes through nativeTheme so the title bar, native menus and the
// page's prefers-color-scheme all follow it. Zoom scales the whole interface.
const windowBg = () => (nativeTheme.shouldUseDarkColors ? '#14161a' : '#f6f7f9');
function applyPrefs() {
  const { theme, zoom } = store.config.prefs;
  nativeTheme.themeSource = theme;
  if (win && !win.isDestroyed()) {
    win.setBackgroundColor(windowBg());
    win.webContents.setZoomFactor(zoom);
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

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: windowBg(),
    title: 'VG Builder',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  // Never leave an invisible window: if the page hasn't shown in time (its
  // process can fail to start, e.g. when Windows blocks one of Electron's
  // files), show the window anyway so the user can see what happened.
  setTimeout(() => win && !win.isDestroyed() && !win.isVisible() && win.show(), 10e3);
  win.webContents.on('render-process-gone', (_e, details) => onRendererGone(details));
  win.webContents.on('did-finish-load', applyPrefs);
  // Dev self-check: VGB_SNAPSHOT=out.png captures the window and quits;
  // renderer errors are echoed to stdout.
  win.webContents.on('console-message', (e) => {
    if (e.level === 'error' || e.level === 'warning') console.log(`[renderer ${e.level}] ${e.message}`);
  });
  if (process.env.VGB_SNAPSHOT) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        if (process.env.VGB_SNAPSHOT_JS) await win.webContents.executeJavaScript(process.env.VGB_SNAPSHOT_JS).catch((e) => console.log('[snapshot js]', e.message));
        setTimeout(async () => {
          const img = await win.webContents.capturePage();
          fs.writeFileSync(process.env.VGB_SNAPSHOT, img.toPNG());
          app.quit();
        }, 1500);
      }, 2500);
    });
  }
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

if (process.env.VGB_USER_DATA) app.setPath('userData', path.resolve(process.env.VGB_USER_DATA));
if (process.platform === 'win32') app.setAppUserModelId(installer.AUMID);

app.on('window-all-closed', () => {
  for (const id of [...watchers.keys()]) unwatch(id);
  app.quit();
});

app.whenReady().then(async () => {
  // Install / update / uninstall prompts come before the single-instance check,
  // so running a newer build offers an update even while the old one is open.
  if (!(await installer.handleStartup())) return app.quit();
  if (!app.requestSingleInstanceLock()) return app.quit();
  app.on('second-instance', () => {
    if (win && !win.isDestroyed()) {
      // Opening VG Builder again also repairs a window that never loaded.
      if (win.webContents.isCrashed()) win.webContents.reload();
      if (!win.isVisible()) win.show();
      if (win.isMinimized()) win.restore();
      win.focus();
    }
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
  createWindow();
  // Check for a new release shortly after start-up, then every few hours
  // (the updater itself checks GitHub at most once a day).
  const autoCheck = () => store.config.prefs.autoUpdate && !process.env.VGB_SNAPSHOT && updater.maybeCheck();
  setTimeout(autoCheck, 8e3);
  setInterval(autoCheck, 6 * 60 * 60 * 1000);
});
