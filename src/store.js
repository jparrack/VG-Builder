'use strict';
// Persistence. App-level config (project list, tool library) lives in the
// user data folder. Per-project metadata lives inside the project folder at
// .vgbuilder/project.json so it travels with the project (and can be committed).
//
// Shared storage: the user can instead keep project data in a shared folder
// (a network share, Dropbox, OneDrive…) at <dir>/VG Builder/projects/<id>/.
// The project's .vgbuilder folder then holds a mirror, which is also where
// edits go while the shared folder can't be reached. Every edit re-reads the
// shared copy first, so edits from several PCs add up instead of overwriting
// each other. Offline edits are uploaded when the folder is back; if the
// shared copy changed meanwhile, the offline version is kept beside it as a
// "conflict" copy rather than lost.

const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const META_DIR = '.vgbuilder';
const META_FILE = 'project.json';
const SCHEMA = 1;
const MAX_ACTIVITY = 2000;
const MAX_REFS = 1000; // asset references kept per Activity entry
const MERGE_MS = 2 * 60e3; // successive edits to one asset by one person merge

const ASSET_FIELDS = ['tags', 'status', 'assignee', 'origin', 'author', 'license', 'sourceUrl', 'attribution', 'notes', 'toolIds', 'custom'];
const TOOL_FIELDS = ['name', 'category', 'version', 'license', 'cost', 'url', 'usedFor', 'notes', 'source'];
const EXTERNAL_FIELDS = ['name', 'category', ...ASSET_FIELDS];

const SHARED_DIR = 'VG Builder';
// "I'm working on this" claims. Each PC and user writes only its own file
// (claims/<PC>-<user>.json), so claims never collide on a share or in Git.
const CLAIMS_DIR = 'claims';
const MAX_CLAIM_MIN = 7 * 24 * 60; // a claim lasts at most a week
const MAX_CLAIMS = 2000; // per person
const ONLINE_TTL = 10000; // ms between reachability checks of the shared folder
const uid = () => crypto.randomUUID();
const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');
const pcName = () => (os.hostname() || 'PC').replace(/[^\w.-]+/g, '_');
const defaultUserName = () => osUserName() || pcName();
const osUserName = () => {
  try {
    return os.userInfo().username || '';
  } catch {
    return '';
  }
};
const fileStamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
};
const withTimeout = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out')), ms))]);
const metaPath = (root) => path.join(root, META_DIR, META_FILE);
// Per-project data files in .vgbuilder (and in the shared folder).
const DOC_KINDS = ['project', 'gdd', 'story', 'achievements'];
const DOC_FILES = { gdd: 'gdd.json', story: 'story.json', achievements: 'achievements.json' }; // project: META_FILE
const DOC_LABELS = { gdd: 'The design doc', story: 'The story', achievements: 'The achievements list' };
// gdd.conflict-<PC>-<YYYY-MM-DD_HH-MM-SS>.json
const CONFLICT_RE = /^(project|gdd|story|achievements)\.conflict-(.+)-(\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2})\.json$/;
const CONFLICT_LABELS = { project: 'Project data', gdd: 'The design doc', story: 'The story', achievements: 'The achievements list' };
const queueKey = (id, kind) => (kind === 'project' ? id : `${id}:${kind}`);
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

async function readText(file) {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

function parseJson(text, file) {
  try {
    // Some editors (and PowerShell) start UTF-8 files with a byte order mark.
    return JSON.parse(String(text).replace(/^\uFEFF/, ''));
  } catch {
    throw new Error(`${file} is not valid JSON. Fix or remove it and try again.`);
  }
}

async function readJson(file, fallback) {
  const text = await readText(file);
  return text == null ? fallback : parseJson(text, file);
}

const toText = (data) => JSON.stringify(data, null, 2);

function writeJsonAtomic(file, data) {
  return writeTextAtomic(file, toText(data));
}

async function writeTextAtomic(file, text) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, text, 'utf8');
  // Windows can briefly hold the target open (indexer, antivirus): retry.
  for (let i = 0; ; i++) {
    try {
      await fsp.rename(tmp, file);
      return;
    } catch (e) {
      if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 50 * (i + 1)));
    }
  }
}

const str = (v, max = 2000) => (v == null ? '' : String(v).slice(0, max));
const strList = (v) => (Array.isArray(v) ? [...new Set(v.map((s) => str(s, 200).trim()).filter(Boolean))] : []);

// ---- custom fields
// A project defines its own asset fields; each asset keeps its values in
// `custom`, keyed by field id. Empty values ('', null, false) are not stored.
const FIELD_TYPES = ['text', 'choice', 'date', 'number', 'yesno'];
const FIELD_ID = /^[\w-]{1,40}$/;
const MAX_FIELDS = 50;

function cleanFieldDefs(list) {
  const seen = new Set();
  const out = [];
  for (const f of Array.isArray(list) ? list : []) {
    if (!f || typeof f !== 'object') continue;
    // typeof check: RegExp.test(undefined) would accept the word "undefined".
    let id = typeof f.id === 'string' && FIELD_ID.test(f.id) ? f.id : 'f' + uid().slice(0, 8);
    while (seen.has(id)) id = 'f' + uid().slice(0, 8);
    seen.add(id);
    const type = FIELD_TYPES.includes(f.type) ? f.type : 'text';
    out.push({ id, name: str(f.name, 80).trim() || 'Untitled field', type, options: type === 'choice' ? strList(f.options).slice(0, 100) : [] });
    if (out.length >= MAX_FIELDS) break;
  }
  return out;
}

function cleanCustomValue(v) {
  if (v === true) return true;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (v == null || v === false) return undefined;
  const t = str(v, 2000);
  return t === '' ? undefined : t;
}

function cleanCustom(v) {
  const out = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, val] of Object.entries(v).slice(0, 200)) {
    const c = cleanCustomValue(val);
    if (FIELD_ID.test(k) && c !== undefined) out[k] = c;
  }
  return out;
}

// Apply a partial update: an empty value removes that field's value.
function mergeCustom(cur, patch) {
  const out = cleanCustom(cur);
  for (const [k, v] of Object.entries(patch && typeof patch === 'object' ? patch : {})) {
    if (!FIELD_ID.test(k)) continue;
    const c = cleanCustomValue(v);
    if (c === undefined) delete out[k];
    else out[k] = c;
  }
  return out;
}

function cleanAssetFields(src) {
  const out = {};
  for (const k of ASSET_FIELDS) {
    if (!(k in src)) continue;
    if (k === 'tags' || k === 'toolIds') out[k] = strList(src[k]);
    else if (k === 'attribution') out[k] = !!src[k];
    else if (k === 'custom') out[k] = cleanCustom(src[k]);
    else if (k === 'assignee') out[k] = str(src[k], 60).trim();
    else out[k] = str(src[k]);
  }
  return out;
}

function isEmptyAsset(a) {
  return ASSET_FIELDS.every((k) => {
    const v = a[k];
    return v == null || v === '' || v === false || (Array.isArray(v) && v.length === 0) || (k === 'custom' && typeof v === 'object' && !Object.keys(v).length);
  });
}

function normalizeProject(m) {
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const arr = (v) => (Array.isArray(v) ? v : []);
  return {
    schema: SCHEMA,
    id: str(m.id) || uid(),
    name: str(m.name, 200) || 'Untitled project',
    engine: str(m.engine, 100),
    description: str(m.description),
    createdAt: str(m.createdAt) || new Date().toISOString(),
    lastScan: m.lastScan || null,
    tools: arr(m.tools),
    assets: obj(m.assets),
    external: arr(m.external),
    activity: arr(m.activity),
    fields: cleanFieldDefs(m.fields),
    // Markdown copy of the design doc inside the project folder (relative path), kept for everyone.
    gddCopy: typeof m.gddCopy === 'string' && m.gddCopy && !path.isAbsolute(m.gddCopy) && !m.gddCopy.split(/[\\/]/).includes('..') ? str(m.gddCopy, 500) : '',
  };
}

const THEMES = ['system', 'dark', 'light'];
const ZOOMS = [0.9, 1, 1.1, 1.25];
// Invalid values fall back to `base` (the current prefs, or the defaults).
function normalizePrefs(p, base = { theme: 'dark', zoom: 1, autoUpdate: true, userName: '' }) { // the app was dark-only before themes existed
  const o = p && typeof p === 'object' ? p : {};
  return {
    theme: THEMES.includes(o.theme) ? o.theme : base.theme,
    zoom: ZOOMS.includes(o.zoom) ? o.zoom : base.zoom,
    autoUpdate: typeof o.autoUpdate === 'boolean' ? o.autoUpdate : base.autoUpdate !== false,
    // The name shown on this person's changes; empty means the Windows user name.
    userName: typeof o.userName === 'string' ? o.userName.trim().slice(0, 60) : base.userName || '',
    // Claude (through the MCP server) may change projects, not only read them.
    claudeWrite: typeof o.claudeWrite === 'boolean' ? o.claudeWrite : base.claudeWrite !== false,
    // "Edit with VG Builder" in Explorer's right-click menu (installed copies).
    explorerMenu: typeof o.explorerMenu === 'boolean' ? o.explorerMenu : base.explorerMenu !== false,
  };
}

// What changed between two versions of an asset, field by field. Notes text
// isn't copied into the log, only that it changed.
function diffAsset(prev, next) {
  const out = [];
  // '', false, [] and a missing value all mean "not set".
  const norm = (v) => (v == null || v === '' || v === false || (Array.isArray(v) && !v.length) ? null : v);
  const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
  for (const k of ASSET_FIELDS) {
    if (k === 'custom') {
      const a = (prev && prev.custom) || {};
      const b = (next && next.custom) || {};
      for (const cid of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (!same(a[cid], b[cid])) out.push({ f: `custom.${cid}`, from: norm(a[cid]), to: norm(b[cid]) });
      }
    } else if (!same(prev && prev[k], next && next[k])) {
      out.push(k === 'notes' ? { f: 'notes' } : { f: k, from: norm(prev && prev[k]), to: norm(next && next[k]) });
    }
  }
  return out;
}

function normalizeStorage(s) {
  const o = s && typeof s === 'object' ? s : {};
  const dir = str(o.dir, 1000);
  return { mode: o.mode === 'shared' && dir ? 'shared' : 'local', dir };
}
function normalizeBackup(b) {
  const o = b && typeof b === 'object' ? b : {};
  return { enabled: !!o.enabled && !!o.dir, dir: str(o.dir, 1000), keep: Number.isInteger(o.keep) && o.keep >= 1 && o.keep <= 1000 ? o.keep : 50 };
}

// Events: 'change' (user data was written), 'notice' (message for the user),
// 'status' (shared folder went online/offline).
class Store extends EventEmitter {
  constructor(userDir) {
    super();
    this.configFile = path.join(userDir, 'config.json');
    this.stateFile = path.join(userDir, 'sync-state.json');
    this.config = null;
    this.state = null; // { synced: {key: hash}, pending: {key: true}, lastBackupAt, lastBackupError }
    this.cache = new Map();
    this.cacheSig = new Map(); // id -> shared project.json signature the cache was read at
    this.gddBase = new Map(); // id -> hash of the design doc as last loaded/saved here
    this.storyBase = new Map(); // the same for the Story Builder
    this.achievementsBase = new Map(); // and for achievements
    this.queues = new Map();
    this.onlineCheck = null;
  }

  async init() {
    const c = await readJson(this.configFile, {});
    this.config = {
      projects: Array.isArray(c.projects) ? c.projects : [],
      toolLibrary: Array.isArray(c.toolLibrary) ? c.toolLibrary : [],
      installed: c.installed && Array.isArray(c.installed.items) ? c.installed : null,
      installedManual: Array.isArray(c.installedManual) ? c.installedManual : [],
      installedSearchDirs: Array.isArray(c.installedSearchDirs) ? c.installedSearchDirs : [],
      prefs: normalizePrefs(c.prefs),
      storage: normalizeStorage(c.storage),
      backup: normalizeBackup(c.backup),
    };
    const st = await readJson(this.stateFile, {}).catch(() => ({}));
    this.state = {
      synced: st.synced && typeof st.synced === 'object' ? st.synced : {},
      pending: st.pending && typeof st.pending === 'object' ? st.pending : {},
      lastBackupAt: st.lastBackupAt || null,
      lastBackupError: st.lastBackupError || null,
    };
  }

  saveState() {
    return this.enqueue('__state', () => writeJsonAtomic(this.stateFile, this.state));
  }

  // ------------------------------------------------------ storage location
  isShared() {
    return this.config.storage.mode === 'shared';
  }
  sharedBase(dir = this.config.storage.dir) {
    return path.join(dir, SHARED_DIR);
  }
  localFile(id, kind) {
    return path.join(this.rootOf(id), META_DIR, DOC_FILES[kind] || META_FILE);
  }
  sharedFile(id, kind) {
    return path.join(this.sharedBase(), 'projects', id, DOC_FILES[kind] || META_FILE);
  }

  // Is the shared folder reachable? Cached briefly; a network share that is
  // down can take a long time to fail, hence the timeout.
  async isOnline(force) {
    if (!this.isShared()) return true;
    const now = Date.now();
    if (!force && this.onlineCheck && now - this.onlineCheck.at < ONLINE_TTL) return this.onlineCheck.ok;
    let ok;
    try {
      const st = await withTimeout(fsp.stat(this.sharedBase()), 5000);
      ok = st.isDirectory();
    } catch {
      ok = false;
    }
    this.setOnline(ok);
    return ok;
  }
  setOnline(ok) {
    const was = this.onlineCheck ? this.onlineCheck.ok : null;
    this.onlineCheck = { at: Date.now(), ok };
    if (was !== ok) this.emit('status');
  }

  setSynced(key, text) {
    const hash = text == null ? undefined : sha1(text);
    if (this.state.synced[key] === hash && !this.state.pending[key]) return;
    if (hash) this.state.synced[key] = hash;
    else delete this.state.synced[key];
    delete this.state.pending[key];
    this.saveState();
  }

  async keepConflictCopy(sharedPath, text, what, message) {
    const copy = sharedPath.replace(/\.json$/, `.conflict-${pcName()}-${fileStamp()}.json`);
    await writeTextAtomic(copy, text);
    this.emit('notice', message ? message(copy) : `${what} was changed on another PC while this PC's copy also changed. The shared version was kept; this PC's version is saved as ${copy}`);
    return copy;
  }

  // Current text of a project's data file ('project' or 'gdd'), or null.
  // In shared mode this also uploads offline edits and refreshes the mirror.
  async readDoc(id, kind) {
    const local = this.localFile(id, kind);
    if (!this.isShared() || !(await this.isOnline())) return readText(local);
    const key = `${id}/${kind}`;
    const remotePath = this.sharedFile(id, kind);
    let remote;
    try {
      remote = await readText(remotePath);
    } catch {
      this.setOnline(false);
      return readText(local);
    }
    if (this.state.pending[key] || remote == null) {
      const mine = await readText(local);
      if (remote == null || sha1(remote) === this.state.synced[key]) {
        // Nobody else changed it: ours is the newest.
        if (mine != null) await writeTextAtomic(remotePath, mine);
        this.setSynced(key, mine);
        return mine;
      }
      if (mine != null && mine !== remote) await this.keepConflictCopy(remotePath, mine, DOC_LABELS[kind] || 'Project data');
    }
    if (this.state.synced[key] !== sha1(remote) || this.state.pending[key]) {
      await writeTextAtomic(local, remote).catch(() => {}); // the mirror is best-effort
      this.setSynced(key, remote);
    }
    return remote;
  }

  // Write a project's data file. In shared mode it goes to the shared folder
  // and the mirror, or only the mirror (marked pending) while offline.
  async writeDoc(id, kind, text) {
    const local = this.localFile(id, kind);
    if (!this.isShared()) {
      await writeTextAtomic(local, text);
      this.emit('change');
      return;
    }
    const key = `${id}/${kind}`;
    await writeTextAtomic(local, text);
    if (await this.isOnline()) {
      try {
        await writeTextAtomic(this.sharedFile(id, kind), text);
        this.setSynced(key, text);
        this.emit('change');
        return;
      } catch {
        this.setOnline(false);
      }
    }
    this.state.pending[key] = true;
    this.saveState();
    this.emit('change');
  }

  async sharedSig(id) {
    try {
      const st = await fsp.stat(this.sharedFile(id, 'project'));
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return null;
    }
  }

  // Shared mode housekeeping, run periodically: upload offline edits, merge the
  // tool library, and report open projects whose shared data changed.
  async poll() {
    if (!this.isShared() || !(await this.isOnline(true))) return [];
    for (const key of Object.keys(this.state.pending)) {
      const [id, kind] = key.split('/');
      if (!this.config.projects.some((p) => p.id === id)) {
        delete this.state.pending[key];
        continue;
      }
      await this.enqueue(queueKey(id, kind), () => this.readDoc(id, kind)).catch(() => {});
    }
    await this.syncLibrary().catch(() => {});
    const changed = [];
    for (const id of this.cache.keys()) {
      if (this.cacheSig.get(id) !== (await this.sharedSig(id))) {
        this.cache.delete(id);
        changed.push(id);
      }
    }
    return changed;
  }

  storageStatus() {
    const shared = this.isShared();
    return {
      storage: { ...this.config.storage },
      backup: { ...this.config.backup },
      online: shared ? (this.onlineCheck ? this.onlineCheck.ok : null) : true,
      pending: shared ? Object.keys(this.state.pending).length : 0,
      lastBackupAt: this.state.lastBackupAt,
      lastBackupError: this.state.lastBackupError,
      pc: pcName(),
    };
  }

  async setBackup(patch) {
    const next = { ...this.config.backup, ...(patch || {}) };
    if (next.dir) next.dir = path.resolve(str(next.dir, 1000));
    if (patch && patch.dir) {
      const st = await withTimeout(fsp.stat(next.dir), 8000).catch(() => null);
      if (!st || !st.isDirectory()) throw new Error(`Can't reach ${next.dir}. Check the folder exists and is connected.`);
    }
    this.config.backup = normalizeBackup(next);
    await this.saveConfig();
    return this.config.backup;
  }

  // Projects in the shared folder that aren't on this PC's list.
  async sharedProjects() {
    if (!this.isShared() || !(await this.isOnline())) return [];
    const dir = path.join(this.sharedBase(), 'projects');
    const ids = await fsp.readdir(dir).catch(() => []);
    const out = [];
    for (const id of ids) {
      if (this.config.projects.some((p) => p.id === id)) continue;
      const m = await readJson(path.join(dir, id, META_FILE), null).catch(() => null);
      if (m) out.push({ id, name: str(m.name, 200) || id, engine: str(m.engine, 100) });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  // Switch between this PC and a shared folder. Nothing is deleted: switching
  // to shared uploads each project (or adopts the shared copy if one exists,
  // keeping a conflict copy of this PC's version when they differ); switching
  // back to local refreshes each project's .vgbuilder mirror first.
  async setStorage({ mode, dir }) {
    const report = { uploaded: 0, adopted: 0, conflicts: 0, skipped: [] };
    if (mode === 'shared') {
      dir = path.resolve(str(dir, 1000));
      const st = await withTimeout(fsp.stat(dir), 8000).catch(() => null);
      if (!st || !st.isDirectory()) throw new Error(`Can't reach ${dir}. Check the folder exists and is connected.`);
      const base = this.sharedBase(dir);
      try {
        await fsp.mkdir(path.join(base, 'projects'), { recursive: true });
        const probe = path.join(base, `.write-test-${process.pid}`);
        await fsp.writeFile(probe, 'ok');
        await fsp.unlink(probe);
      } catch (e) {
        throw new Error(`Can't write to ${dir}: ${e.message}`);
      }
      await this.flushQueues();
      this.config.storage = { mode: 'shared', dir };
      this.state.synced = {};
      this.state.pending = {};
      this.setOnline(true);
      for (const p of this.config.projects) {
        for (const kind of DOC_KINDS) {
          try {
            const mine = await readText(this.localFile(p.id, kind));
            const remotePath = this.sharedFile(p.id, kind);
            const remote = await readText(remotePath);
            if (remote == null) {
              if (mine == null) continue;
              await writeTextAtomic(remotePath, mine);
              this.setSynced(`${p.id}/${kind}`, mine);
              report.uploaded++;
            } else {
              if (mine != null && mine !== remote) {
                await this.keepConflictCopy(remotePath, mine, DOC_LABELS[kind] || 'Project data');
                report.conflicts++;
              }
              await writeTextAtomic(this.localFile(p.id, kind), remote);
              this.setSynced(`${p.id}/${kind}`, remote);
              report.adopted++;
            }
          } catch (e) {
            report.skipped.push(`${p.root}: ${e.message}`);
          }
        }
      }
      await this.syncLibrary().catch(() => {});
    } else {
      if (this.isShared() && (await this.isOnline(true))) {
        for (const p of this.config.projects) {
          for (const kind of DOC_KINDS) {
            await this.readDoc(p.id, kind).catch((e) => report.skipped.push(`${p.root}: ${e.message}`));
          }
        }
      } else if (this.isShared()) {
        report.skipped.push('The shared folder could not be reached, so each project keeps the copy last saved on this PC.');
      }
      await this.flushQueues();
      this.config.storage = { mode: 'local', dir: this.config.storage.dir };
      this.state.synced = {};
      this.state.pending = {};
      this.onlineCheck = null;
    }
    this.cache.clear();
    this.cacheSig.clear();
    this.gddBase.clear();
    this.storyBase.clear();
    this.achievementsBase.clear();
    await Promise.all([this.saveConfig(), this.saveState()]);
    this.emit('status');
    return report;
  }

  async flushQueues() {
    await Promise.all([...this.queues.values()].map((q) => q.catch(() => {})));
  }

  // Merge this PC's tool library with the shared one (union by name).
  async syncLibrary(entry) {
    if (!this.isShared()) return;
    await this.enqueue('__lib', async () => {
      const file = path.join(this.sharedBase(), 'library.json');
      const remote = await readJson(file, []).catch(() => []);
      const byName = new Map();
      for (const t of [...(Array.isArray(remote) ? remote : []), ...this.config.toolLibrary, ...(entry ? [entry] : [])]) {
        if (!t || !t.name) continue;
        const k = String(t.name).toLowerCase();
        const cur = byName.get(k) || {};
        byName.set(k, { name: t.name, category: t.category || cur.category || '', url: t.url || cur.url || '', license: t.license || cur.license || '' });
      }
      const merged = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
      const changedRemote = toText(merged) !== toText(remote);
      this.config.toolLibrary = merged;
      if (changedRemote) await writeJsonAtomic(file, merged);
    });
  }

  // Replace a project's data wholesale (restore from backup).
  async replaceProjectData(id, projectText, gddText, note, storyText, achievementsText) {
    await this.enqueue(id, async () => {
      const meta = normalizeProject(parseJson(projectText, 'project.json'));
      meta.id = id;
      this.log(meta, note);
      await this.writeDoc(id, 'project', toText(meta));
      this.cache.set(id, meta);
      this.cacheSig.set(id, await this.sharedSig(id));
    });
    if (gddText != null) {
      parseJson(gddText, 'gdd.json');
      await this.enqueue(id + ':gdd', () => this.writeDoc(id, 'gdd', gddText));
      this.gddBase.set(id, sha1(gddText));
    }
    if (storyText != null) {
      parseJson(storyText, 'story.json');
      await this.enqueue(id + ':story', () => this.writeDoc(id, 'story', storyText));
      this.storyBase.set(id, sha1(storyText));
    }
    if (achievementsText != null) {
      parseJson(achievementsText, 'achievements.json');
      await this.enqueue(id + ':achievements', () => this.writeDoc(id, 'achievements', achievementsText));
      this.achievementsBase.set(id, sha1(achievementsText));
    }
  }

  // App-wide preferences (theme, interface size). Invalid values in the patch
  // are ignored, keeping the current setting.
  async setPrefs(patch) {
    this.config.prefs = normalizePrefs(patch, this.config.prefs);
    await this.saveConfig();
    return this.config.prefs;
  }

  // Serialize writes per key so concurrent edits never interleave.
  enqueue(key, fn) {
    const next = (this.queues.get(key) || Promise.resolve()).catch(() => {}).then(fn);
    this.queues.set(key, next);
    return next;
  }

  saveConfig() {
    const p = this.enqueue('__config', () => writeJsonAtomic(this.configFile, this.config));
    p.then(() => this.emit('change'), () => {});
    return p;
  }

  rootOf(id) {
    const p = this.config.projects.find((p) => p.id === id);
    if (!p) throw new Error('Unknown project.');
    return p.root;
  }

  async listProjects() {
    return Promise.all(
      this.config.projects.map(async (p) => {
        try {
          const m = await this.getProject(p.id);
          return { id: p.id, root: p.root, name: m.name, engine: m.engine, available: true };
        } catch (e) {
          return { id: p.id, root: p.root, name: path.basename(p.root), engine: '', available: false, error: e.message };
        }
      })
    );
  }

  async getProject(id) {
    // A folder moved or a drive unplugged while the app runs: don't serve the cache.
    if (this.cache.has(id) && !fs.existsSync(this.rootOf(id))) {
      this.cache.delete(id);
      throw new Error(`Folder not found: ${this.rootOf(id)}`);
    }
    const shared = this.isShared() && (await this.isOnline());
    if (this.cache.has(id) && (!shared || this.cacheSig.get(id) === (await this.sharedSig(id)))) return this.cache.get(id);
    return this.loadProject(id);
  }

  // Read a project fresh from its storage location into the cache.
  async loadProject(id, seed) {
    const root = this.rootOf(id);
    if (!fs.existsSync(root)) throw new Error(`Folder not found: ${root}`);
    const text = await this.readDoc(id, 'project');
    const meta = normalizeProject(text != null ? parseJson(text, metaPath(root)) : seed || { id, name: path.basename(root) });
    meta.id = id; // the config is the source of truth for identity
    this.cache.set(id, meta);
    if (this.isShared()) this.cacheSig.set(id, await this.sharedSig(id));
    return meta;
  }

  async writeProject(id, meta) {
    await this.writeDoc(id, 'project', toText(meta));
    if (this.isShared()) this.cacheSig.set(id, await this.sharedSig(id));
  }

  saveProject(id) {
    return this.enqueue(id, () => this.writeProject(id, this.cache.get(id)));
  }

  // Apply fn to the project's data and save it. In shared mode the data is
  // re-read first, so changes made on other PCs are kept.
  mutate(id, fn, seed) {
    return this.enqueue(id, async () => {
      const meta = this.isShared() || !this.cache.has(id) ? await this.loadProject(id, seed) : this.cache.get(id);
      fn(meta);
      await this.writeProject(id, meta);
      return meta;
    });
  }

  // Who this PC's changes are shown as.
  userName() {
    return this.config.prefs.userName || defaultUserName();
  }

  // Record a change in the project's Activity. extra.assets: refs ('f:<rel>'
  // or 'x:<id>') the entry is about; extra.changes: field-level changes for
  // one asset; extra.system: done by the app itself (no person).
  log(meta, text, extra = {}) {
    const now = new Date();
    const entry = { at: now.toISOString(), text: str(text, 500) };
    if (extra.system) entry.sys = true; // done by the app itself
    else entry.by = extra.by ? str(extra.by, 60) : this.userName();
    if (extra.assets && extra.assets.length) {
      entry.assets = strList(extra.assets).slice(0, MAX_REFS);
      if (extra.assets.length > MAX_REFS) entry.more = extra.assets.length - MAX_REFS;
    }
    if (extra.changes && extra.changes.length) entry.changes = extra.changes;
    // Merge successive edits to the same single asset by the same person.
    const top = meta.activity[0];
    if (entry.changes && entry.assets && entry.assets.length === 1 && top && top.changes && top.by === entry.by
      && top.assets && top.assets.length === 1 && top.assets[0] === entry.assets[0] && now - Date.parse(top.at) < MERGE_MS) {
      const merged = top.changes.map((c) => ({ ...c }));
      for (const c of entry.changes) {
        const old = merged.find((x) => x.f === c.f);
        if (!old) merged.push(c);
        else if ('to' in c) old.to = c.to;
      }
      const kept = merged.filter((c) => c.f === 'notes' || JSON.stringify(c.from ?? null) !== JSON.stringify(c.to ?? null));
      meta.activity.shift();
      if (!kept.length) return; // changed back: nothing left to record
      entry.changes = kept;
    }
    meta.activity.unshift(entry);
    if (meta.activity.length > MAX_ACTIVITY) meta.activity.length = MAX_ACTIVITY;
  }

  // ------------------------------------------------------------- claims
  // This PC's claims file lives in the project's local .vgbuilder folder and,
  // in shared mode, is copied to the shared folder for others to see.
  // Which PC this is, in claims. Tests set pcLabel to act as several PCs.
  pcId() {
    return this.pcLabel || pcName();
  }
  claimFileName() {
    return `${this.pcId()}-${(osUserName() || 'user').replace(/[^\w.-]+/g, '_')}.json`;
  }
  claimsDir(id, shared) {
    return shared ? path.join(this.sharedBase(), 'projects', id, CLAIMS_DIR) : path.join(this.rootOf(id), META_DIR, CLAIMS_DIR);
  }

  async readMyClaims(id) {
    const data = await readJson(path.join(this.claimsDir(id, false), this.claimFileName()), null).catch(() => null);
    const now = Date.now();
    const claims = {};
    const src = data && data.claims && typeof data.claims === 'object' ? data.claims : {};
    for (const [ref, c] of Object.entries(src)) {
      if (c && Date.parse(c.until) > now) claims[str(ref, 1000)] = { since: str(c.since, 40), until: str(c.until, 40) };
    }
    return claims;
  }

  // Claim refs ('f:<rel>' / 'x:<id>') for `minutes` from now, or release them
  // (minutes 0). A renewed claim keeps its original start time.
  setClaims(id, refs, minutes) {
    return this.enqueue(id + ':claims', async () => {
      const mins = Math.min(Math.max(Number(minutes) || 0, 0), MAX_CLAIM_MIN);
      const now = Date.now();
      const claims = await this.readMyClaims(id);
      for (const ref of strList(refs).slice(0, MAX_CLAIMS)) {
        if (mins > 0) claims[ref] = { since: claims[ref] ? claims[ref].since : new Date(now).toISOString(), until: new Date(now + mins * 60e3).toISOString() };
        else delete claims[ref];
      }
      const keys = Object.keys(claims);
      if (keys.length > MAX_CLAIMS) for (const k of keys.slice(0, keys.length - MAX_CLAIMS)) delete claims[k];
      const text = toText({ by: this.userName(), pc: this.pcId(), updated: new Date(now).toISOString(), claims });
      await writeTextAtomic(path.join(this.claimsDir(id, false), this.claimFileName()), text);
      if (this.isShared() && (await this.isOnline())) {
        await writeTextAtomic(path.join(this.claimsDir(id, true), this.claimFileName()), text).catch(() => this.setOnline(false));
      }
      return this.listClaims(id);
    });
  }

  // Everyone's current claims on a project: [{ ref, by, pc, since, until, mine }].
  // Offline in shared mode, only this PC's own claims are known.
  async listClaims(id) {
    const shared = this.isShared() && (await this.isOnline());
    const mineName = this.claimFileName();
    if (shared) {
      // Upload this PC's claims if the shared copy is behind (e.g. after being offline).
      const local = await readText(path.join(this.claimsDir(id, false), mineName)).catch(() => null);
      const remotePath = path.join(this.claimsDir(id, true), mineName);
      if (local != null && local !== (await readText(remotePath).catch(() => null))) await writeTextAtomic(remotePath, local).catch(() => {});
    }
    const dir = this.claimsDir(id, shared);
    let names;
    try {
      names = await withTimeout(fsp.readdir(dir), 5000);
    } catch {
      return [];
    }
    const now = Date.now();
    const out = [];
    for (const name of names.filter((n) => /^[\w.-]+\.json$/.test(n) && !n.includes('.conflict-'))) {
      const data = await readJson(path.join(dir, name), null).catch(() => null);
      if (!data || !data.claims || typeof data.claims !== 'object') continue;
      const mine = name === mineName;
      const by = mine ? this.userName() : str(data.by, 60) || str(data.pc, 60) || name.replace(/\.json$/, '');
      for (const [ref, c] of Object.entries(data.claims)) {
        if (c && Date.parse(c.until) > now) out.push({ ref: str(ref, 1000), by, pc: str(data.pc, 60), since: str(c.since, 40), until: str(c.until, 40), mine });
      }
    }
    return out;
  }

  // linkId: in shared mode, attach this folder to a project already in the
  // shared folder (e.g. one set up on another PC).
  async addProject({ root, name, engine, description, linkId }) {
    root = path.resolve(str(root));
    const st = await fsp.stat(root).catch(() => null);
    if (!st || !st.isDirectory()) throw new Error('Choose an existing folder.');
    if (this.config.projects.some((p) => samePath(p.root, root))) throw new Error('That folder is already a project.');
    const existing = await readJson(metaPath(root), null);
    // The folder of a project already on the list, moved: relink it rather
    // than adding a copy with a new id.
    if (!linkId && existing && existing.id) {
      const moved = this.config.projects.find((p) => p.id === existing.id && !fs.existsSync(p.root));
      if (moved) return this.relocateProject(moved.id, root);
    }
    let id;
    let note;
    let seed;
    if (linkId) {
      id = str(linkId, 100);
      if (!this.isShared() || !/^[\w-]+$/.test(id) || !fs.existsSync(path.join(this.sharedBase(), 'projects', id, META_FILE))) throw new Error('That shared project was not found.');
      if (this.config.projects.some((p) => p.id === id)) throw new Error('That shared project is already on this PC.');
      // Keep any unrelated data this folder already had.
      if (existing && existing.id !== id) await fsp.copyFile(metaPath(root), path.join(root, META_DIR, `project.before-link-${fileStamp()}.json`));
      note = `Linked to shared project on ${pcName()}`;
    } else {
      const meta = normalizeProject(existing || { name: name || path.basename(root), engine, description });
      id = meta.id;
      // A copied project folder carries its old id: give it a fresh one.
      if (this.config.projects.some((p) => p.id === id)) id = meta.id = uid();
      seed = meta;
      note = existing ? 'Project linked from existing metadata' : 'Project created';
      // Shared mode: the shared copy wins. Keep this folder's version if it differs.
      if (existing && this.isShared() && (await this.isOnline())) {
        const remote = await readText(path.join(this.sharedBase(), 'projects', id, META_FILE)).catch(() => null);
        if (remote != null && remote !== (await readText(metaPath(root)))) {
          await fsp.copyFile(metaPath(root), path.join(root, META_DIR, `project.before-link-${fileStamp()}.json`));
        }
      }
    }
    this.config.projects.push({ id, root });
    this.cache.delete(id);
    // A fresh id means the folder's own project.json belongs to another
    // project: start this one from the seed rather than reading that file.
    if (seed && existing && seed.id !== existing.id) {
      await this.enqueue(id, async () => {
        this.log(seed, note);
        this.cache.set(id, seed);
        await this.writeProject(id, seed);
      });
    } else {
      await this.mutate(id, (m) => this.log(m, note), seed);
    }
    await this.saveConfig();
    return id;
  }

  // ---- Conflict copies: kept when two places changed the same file. They
  // sit beside the file, in the shared folder or in .vgbuilder.
  async conflictDirs(id) {
    const dirs = [path.join(this.rootOf(id), META_DIR)];
    if (this.isShared() && (await this.isOnline())) dirs.unshift(path.dirname(this.sharedFile(id, 'project')));
    return dirs;
  }

  async listConflicts(id) {
    const out = [];
    const seen = new Set();
    for (const dir of await this.conflictDirs(id)) {
      const names = await withTimeout(fsp.readdir(dir), 5000).catch(() => []);
      for (const name of names) {
        const m = CONFLICT_RE.exec(name);
        if (!m || seen.has(name)) continue;
        seen.add(name);
        const file = path.join(dir, name);
        const st = await fsp.stat(file).catch(() => null);
        if (!st) continue;
        out.push({ name, file, kind: m[1] === 'project' ? 'project' : m[1], pc: m[2], at: st.mtime.toISOString(), size: st.size });
      }
    }
    return out.sort((a, b) => b.at.localeCompare(a.at));
  }

  // A conflict copy by name, checked to be one of this project's.
  async conflictFile(id, name) {
    const m = CONFLICT_RE.exec(str(name, 300));
    if (!m || path.basename(name) !== name) throw new Error('Not a conflict copy.');
    for (const dir of await this.conflictDirs(id)) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) return { file, kind: m[1] };
    }
    throw new Error('That conflict copy is no longer there.');
  }

  // What a version of a file holds, to compare a copy with the current one.
  static summarize(kind, text) {
    let d;
    try { d = JSON.parse(text); } catch { return { ok: false, lines: ['This file could not be read.'] }; }
    const n = (x) => (Array.isArray(x) ? x.length : x && typeof x === 'object' ? Object.keys(x).length : 0);
    if (kind === 'project') {
      const last = Array.isArray(d.activity) && d.activity[0];
      return { ok: true, lines: [`${n(d.assets)} assets with details`, `${n(d.external)} external assets`, `${n(d.tools)} tools`,
        last ? `Last change: ${str(last.text, 200)}${last.by ? ` (${str(last.by, 60)})` : ''}` : 'No activity'] };
    }
    if (kind === 'gdd') {
      const secs = Array.isArray(d.sections) ? d.sections : [];
      const words = secs.reduce((t, x) => t + String(x.body || '').split(/\s+/).filter(Boolean).length, 0);
      return { ok: true, lines: [`${secs.length} sections, ${words.toLocaleString()} words`], sections: secs.map((x) => ({ title: str(x.title, 200) || 'Untitled section', body: String(x.body || '') })) };
    }
    if (kind === 'story') return { ok: true, lines: [`${n(d.entries)} story bible entries`, `${n(d.outline)} outline items`, `${n(d.timeline)} timeline events`, `${n(d.graphs)} dialogue and quest graphs`] };
    return { ok: true, lines: [`${n(d.items || d.achievements)} achievements`] };
  }

  async compareConflict(id, name) {
    const { file, kind } = await this.conflictFile(id, name);
    const copy = await readText(file);
    const current = await this.enqueue(queueKey(id, kind), () => this.readDoc(id, kind));
    const a = Store.summarize(kind, copy);
    const b = current == null ? { ok: false, lines: ['There is no current version.'] } : Store.summarize(kind, current);
    let changed = null;
    if (kind === 'gdd' && a.sections && b.sections) {
      const cur = new Map(b.sections.map((x) => [x.title, x.body]));
      const mine = new Set(a.sections.map((x) => x.title));
      changed = [
        ...a.sections.filter((x) => !cur.has(x.title)).map((x) => `Only in the copy: ${x.title}`),
        ...b.sections.filter((x) => !mine.has(x.title)).map((x) => `Only in the current version: ${x.title}`),
        ...a.sections.filter((x) => cur.has(x.title) && cur.get(x.title) !== x.body).map((x) => `Different text: ${x.title}`),
      ];
    }
    return { kind, label: CONFLICT_LABELS[kind], copy: a.lines, current: b.lines, changed, same: current === copy };
  }

  // Make a conflict copy the current version. The current version is kept
  // as a new conflict copy first, so this can be undone the same way.
  async restoreConflict(id, name) {
    const { file, kind } = await this.conflictFile(id, name);
    const text = await readText(file);
    try { JSON.parse(text); } catch { throw new Error('That copy could not be read, so it was not restored.'); }
    await this.enqueue(queueKey(id, kind), async () => {
      const current = await this.readDoc(id, kind);
      if (current != null && current !== text) {
        const target = this.isShared() && (await this.isOnline()) ? this.sharedFile(id, kind) : this.localFile(id, kind);
        await writeTextAtomic(target.replace(/\.json$/, `.conflict-${pcName()}-${fileStamp()}.json`), current);
      }
      await this.writeDoc(id, kind, text);
      if (kind === 'project') this.cache.delete(id);
      else if (kind === 'gdd') this.gddBase.set(id, sha1(text));
      else this.dataBase(kind).set(id, sha1(text));
    });
    await fsp.unlink(file).catch(() => {});
    if (kind !== 'project') await this.mutate(id, (m) => this.log(m, `Restored ${CONFLICT_LABELS[kind].toLowerCase()} from a conflict copy made on ${CONFLICT_RE.exec(name)[2]}`)).catch(() => {});
    else await this.mutate(id, (m) => this.log(m, `Restored project data from a conflict copy made on ${CONFLICT_RE.exec(name)[2]}`)).catch(() => {});
    return kind;
  }

  async deleteConflict(id, name) {
    const { file } = await this.conflictFile(id, name);
    await fsp.unlink(file);
  }

  // What a folder is to project `id`: 'same' (holds this project's data),
  // 'other' (another project's data), 'none' (no VG Builder data), or
  // 'missing' (not an existing folder).
  async folderMatch(id, root) {
    const st = await fsp.stat(root).catch(() => null);
    if (!st || !st.isDirectory()) return { match: 'missing' };
    const meta = await readJson(metaPath(root), null);
    if (!meta || typeof meta !== 'object') return { match: 'none' };
    return meta.id === id ? { match: 'same' } : { match: 'other', name: str(meta.name, 200) || path.basename(root) };
  }

  // A project whose folder has moved: look for folders holding this project's
  // data. Tried: the same path on other drive letters (E:\Games\X ->
  // G:\Games\X), then a folder of the same name at the top of each drive or
  // one level down (G:\Projects\X), beside or under the old parent, and in
  // Documents and Desktop. Returns every match (the user picks if several).
  async findMovedFolder(id) {
    const old = path.resolve(this.rootOf(id));
    if (fs.existsSync(old)) return [];
    const name = path.basename(old);
    const cands = new Set();
    const m = /^([a-z]):(\\.*)$/i.exec(old);
    const drives = [];
    for (let c = 67; c <= 90; c++) drives.push(String.fromCharCode(c) + ':\\'); // C: to Z:
    if (m) for (const d of drives) if (d[0].toLowerCase() !== m[1].toLowerCase()) cands.add(d.slice(0, 2) + m[2]);
    const subdirs = async (dir) => {
      const ents = await withTimeout(fsp.readdir(dir, { withFileTypes: true }), 2000).catch(() => []);
      return ents.filter((e) => e.isDirectory() && !/^(\$|System Volume Information$|Windows$|Program Files|ProgramData$|Recovery$|AppData$)/i.test(e.name)).map((e) => path.join(dir, e.name));
    };
    const near = async (dir) => {
      cands.add(path.join(dir, name));
      for (const sub of (await subdirs(dir)).slice(0, 200)) cands.add(path.join(sub, name));
    };
    const roots = drives.filter((d) => fs.existsSync(d));
    const home = os.homedir();
    await Promise.all([
      ...roots.map((d) => near(d)),
      near(path.dirname(old)),
      near(path.dirname(path.dirname(old))),
      ...['Documents', 'Desktop'].map((f) => near(path.join(home, f))),
    ]);
    cands.delete(old);
    const hits = [];
    const list = [...cands];
    for (let i = 0; i < list.length; i += 16) { // a few at a time: some drives may be slow
      const batch = await Promise.all(list.slice(i, i + 16).map((c) => withTimeout(this.folderMatch(id, c), 2000).then((r) => (r.match === 'same' ? c : null), () => null)));
      hits.push(...batch.filter(Boolean));
    }
    const taken = new Set(this.config.projects.filter((p) => p.id !== id).map((p) => path.resolve(p.root).toLowerCase()));
    return [...new Set(hits.map((h) => path.resolve(h)))].filter((h) => !taken.has(h.toLowerCase()));
  }

  // Point project `id` at a new folder (it was moved or the drive letter
  // changed). Asset metadata uses paths inside the folder, so it carries over.
  async relocateProject(id, root, { allowEmpty = false } = {}) {
    const p = this.config.projects.find((x) => x.id === id);
    if (!p) throw new Error('Unknown project.');
    root = path.resolve(str(root, 1000));
    if (samePath(p.root, root)) return id;
    const clash = this.config.projects.find((x) => x.id !== id && samePath(x.root, root));
    if (clash) throw new Error('That folder is already another project in VG Builder.');
    const r = await this.folderMatch(id, root);
    if (r.match === 'missing') throw new Error('Choose an existing folder.');
    if (r.match === 'other') throw new Error(`That folder holds a different project ("${r.name}"). Choose the folder this project moved to.`);
    if (r.match === 'none' && !allowEmpty) {
      const err = new Error('That folder has no VG Builder data for this project.');
      err.code = 'NO_DATA';
      throw err;
    }
    const from = p.root;
    // Shared mode keeps the data in the shared folder; locally it lives in the
    // old folder, so bring a copy along if the new one has none.
    if (r.match === 'none' && !this.isShared()) {
      const oldData = path.join(from, META_DIR);
      if (fs.existsSync(oldData)) await fsp.cp(oldData, path.join(root, META_DIR), { recursive: true, errorOnExist: false, force: false });
    }
    p.root = root;
    this.cache.delete(id);
    await this.saveConfig();
    await this.mutate(id, (m) => this.log(m, `Project folder moved: ${from} → ${root}`)).catch(() => {});
    return id;
  }

  async removeProject(id) {
    this.config.projects = this.config.projects.filter((p) => p.id !== id);
    this.cache.delete(id);
    for (const kind of DOC_KINDS) {
      delete this.state.pending[`${id}/${kind}`];
      delete this.state.synced[`${id}/${kind}`];
    }
    await Promise.all([this.saveConfig(), this.saveState()]);
  }

  // The design doc's Markdown copy inside the project ('' to stop). Paths outside the
  // project are per PC and kept in the app config instead (see main.js).
  setGddCopyPath(id, rel) {
    return this.mutate(id, (m) => {
      const was = m.gddCopy || '';
      m.gddCopy = rel ? str(rel, 500) : '';
      if (was !== m.gddCopy) this.log(m, m.gddCopy ? `Design doc copied to ${m.gddCopy} on every save` : 'Stopped the design doc Markdown copy');
    });
  }

  updateProjectInfo(id, patch) {
    return this.mutate(id, (m) => {
      for (const k of ['name', 'engine', 'description']) if (k in patch) m[k] = str(patch[k], k === 'description' ? 2000 : 200);
      if (!m.name.trim()) m.name = 'Untitled project';
      this.log(m, 'Project details updated');
    });
  }

  // opts.note: wording for a batch entry in Activity; opts.extraRefs: other
  // items (external assets) that are part of the same batch.
  updateAssets(id, rels, patch, opts = {}) {
    return this.mutate(id, (m) => {
      const base = cleanAssetFields(patch);
      delete base.custom; // merged per field below, not replaced
      const list = strList(rels);
      const refs = [...list.map((r) => `f:${r}`), ...strList(opts.extraRefs)];
      for (const rel of list) {
        const before = m.assets[rel] || {};
        const next = { ...before, ...base };
        if (patch.custom) {
          next.custom = mergeCustom(next.custom, patch.custom);
          if (!Object.keys(next.custom).length) delete next.custom;
        }
        if (patch.addTags) next.tags = strList([...(next.tags || []), ...strList(patch.addTags)]);
        if (patch.removeTags) next.tags = (next.tags || []).filter((t) => !patch.removeTags.includes(t));
        if (patch.addToolIds) next.toolIds = strList([...(next.toolIds || []), ...strList(patch.addToolIds)]);
        if (isEmptyAsset(next)) delete m.assets[rel];
        else m.assets[rel] = next;
        if (refs.length === 1) {
          const changes = diffAsset(before, m.assets[rel] || {});
          if (changes.length) this.log(m, `Edited ${path.posix.basename(rel)}`, { assets: refs, changes, by: opts.by });
        }
      }
      if (refs.length > 1) this.log(m, str(opts.note, 500) || `Batch-edited ${refs.length} assets`, { assets: refs, by: opts.by });
    });
  }

  // Move a custom field's values into the built-in "Assigned to" (teams made
  // their own before it existed), then remove the field. An asset that
  // already has a built-in assignee keeps it.
  adoptAssigneeField(id, fieldId) {
    return this.mutate(id, (m) => {
      const def = m.fields.find((f) => f.id === fieldId);
      if (!def || !['text', 'choice'].includes(def.type)) throw new Error('Only a text or choice field can be moved into "Assigned to".');
      let moved = 0;
      let kept = 0;
      const refs = [];
      const take = (t, ref) => {
        const v = t.custom ? t.custom[fieldId] : undefined;
        if (v === undefined) return;
        const name = str(v, 60).trim();
        if (name && !t.assignee) {
          t.assignee = name;
          moved++;
          refs.push(ref);
        } else if (name && t.assignee.toLowerCase() !== name.toLowerCase()) kept++;
        delete t.custom[fieldId];
        if (!Object.keys(t.custom).length) delete t.custom;
      };
      for (const [rel, a] of Object.entries(m.assets)) {
        take(a, `f:${rel}`);
        if (isEmptyAsset(a)) delete m.assets[rel];
      }
      for (const x of m.external) take(x, `x:${x.id}`);
      m.fields = m.fields.filter((f) => f.id !== fieldId);
      this.log(m, `Moved custom field "${def.name}" into the built-in Assigned to: ${moved} asset${moved === 1 ? '' : 's'}`
        + (kept ? `; ${kept} already had a different assignee, which was kept` : ''), { assets: refs });
    });
  }

  // Replace the project's custom field definitions. Values of fields that
  // were removed are deleted from every asset.
  setFields(id, defs) {
    return this.mutate(id, (m) => {
      const next = cleanFieldDefs(defs);
      const keep = new Set(next.map((f) => f.id));
      const removed = m.fields.filter((f) => !keep.has(f.id));
      // Drop values of removed fields, and any value no field owns.
      const prune = (target) => {
        if (!target.custom) return;
        for (const k of Object.keys(target.custom)) if (!keep.has(k)) delete target.custom[k];
        if (!Object.keys(target.custom).length) delete target.custom;
      };
      for (const [rel, a] of Object.entries(m.assets)) {
        prune(a);
        if (isEmptyAsset(a)) delete m.assets[rel];
      }
      for (const x of m.external) prune(x);
      const added = next.filter((f) => !m.fields.some((o) => o.id === f.id));
      m.fields = next;
      this.log(m, added.length === 1 && !removed.length ? `Added custom field "${added[0].name}"`
        : removed.length === 1 && !added.length ? `Removed custom field "${removed[0].name}"` : 'Custom fields updated');
    });
  }

  // Undo a batch edit: put back the listed fields of each asset as they were
  // in the snapshot taken before it. Other fields (notes, later edits to
  // fields the batch didn't touch) are left alone.
  // snap: { fields: [...], assets: { rel: meta | null }, external: { id: meta } }
  restoreAssets(id, snap, note) {
    // 'custom.<id>' restores one custom field, leaving the others alone.
    const fields = strList(snap && snap.fields).filter((f) => (ASSET_FIELDS.includes(f) && f !== 'custom') || /^custom\.[\w-]{1,40}$/.test(f));
    if (!fields.length) throw new Error('Nothing to undo.');
    const put = (target, prev) => {
      const p = cleanAssetFields(prev && typeof prev === 'object' ? prev : {});
      for (const f of fields) {
        if (f.startsWith('custom.')) {
          const cid = f.slice(7);
          const val = p.custom ? p.custom[cid] : undefined;
          target.custom = mergeCustom(target.custom, { [cid]: val === undefined ? null : val });
          if (!Object.keys(target.custom).length) delete target.custom;
        } else if (f in p) target[f] = p[f];
        else delete target[f];
      }
    };
    return this.mutate(id, (m) => {
      for (const [rel, prev] of Object.entries((snap && snap.assets) || {})) {
        const cur = { ...(m.assets[rel] || {}) };
        put(cur, prev);
        if (isEmptyAsset(cur)) delete m.assets[rel];
        else m.assets[rel] = cur;
      }
      for (const [xid, prev] of Object.entries((snap && snap.external) || {})) {
        const x = m.external.find((e) => e.id === xid);
        if (x) put(x, prev);
      }
      const refs = [...Object.keys((snap && snap.assets) || {}).map((r) => `f:${r}`), ...Object.keys((snap && snap.external) || {}).map((x) => `x:${x}`)];
      this.log(m, str(note, 500) || 'Undid a batch edit', { assets: refs });
    });
  }

  forgetAssets(id, rels) {
    return this.mutate(id, (m) => {
      for (const rel of strList(rels)) delete m.assets[rel];
      this.log(m, `Forgot metadata for ${rels.length} missing file(s)`, { assets: strList(rels).map((r) => `f:${r}`) });
    });
  }

  relinkAsset(id, from, to) {
    return this.mutate(id, (m) => {
      if (!m.assets[from]) throw new Error('Nothing to relink.');
      m.assets[to] = { ...m.assets[from], ...(m.assets[to] || {}) };
      delete m.assets[from];
      this.log(m, `Relinked metadata: ${from} → ${to}`, { assets: [`f:${from}`, `f:${to}`] });
    });
  }

  // opts.quiet: part of a batch, which logs one entry for all items.
  upsertExternal(id, item, opts = {}) {
    return this.mutate(id, (m) => {
      const clean = { ...cleanAssetFields(item), name: str(item.name, 300).trim() || 'Unnamed asset', category: str(item.category, 50) || 'other' };
      const i = m.external.findIndex((x) => x.id === item.id);
      if (i >= 0) {
        const before = m.external[i];
        m.external[i] = { ...before, ...clean };
        const changes = diffAsset(before, m.external[i]);
        for (const k of ['name', 'category']) if (before[k] !== clean[k]) changes.unshift({ f: k, from: before[k] ?? null, to: clean[k] });
        if (changes.length && !opts.quiet) this.log(m, `Edited external asset "${clean.name}"`, { assets: [`x:${before.id}`], changes });
      } else {
        const x = { id: uid(), createdAt: new Date().toISOString(), ...clean };
        m.external.push(x);
        this.log(m, `Added external asset "${clean.name}"`, { assets: [`x:${x.id}`] });
      }
    });
  }

  /** Several at once, such as the music found in a build: one line in Activity. */
  addExternals(id, items) {
    return this.mutate(id, (m) => {
      const added = items.map((item) => ({ id: uid(), createdAt: new Date().toISOString(), ...cleanAssetFields(item), name: str(item.name, 300).trim() || 'Unnamed asset', category: str(item.category, 50) || 'other' }));
      if (!added.length) return;
      m.external.push(...added);
      this.log(m, added.length === 1 ? `Added external asset "${added[0].name}"` : `Added ${added.length} external assets`, { assets: added.map((x) => `x:${x.id}`) });
    });
  }

  removeExternal(id, extId) {
    return this.mutate(id, (m) => {
      const x = m.external.find((x) => x.id === extId);
      m.external = m.external.filter((x) => x.id !== extId);
      if (x) this.log(m, `Removed external asset "${x.name}"`, { assets: [`x:${x.id}`] });
    });
  }

  async upsertTools(id, tools) {
    const meta = await this.mutate(id, (m) => {
      for (const t of tools) {
        const clean = {};
        for (const k of TOOL_FIELDS) if (k in t) clean[k] = str(t[k], k === 'notes' ? 2000 : 300).trim();
        if (!clean.name && !t.id) continue;
        const i = m.tools.findIndex((x) => x.id === t.id);
        if (i >= 0) m.tools[i] = { ...m.tools[i], ...clean };
        else {
          m.tools.push({ id: uid(), addedAt: new Date().toISOString(), source: 'manual', ...clean });
          this.log(m, `Added tool "${clean.name}"${clean.version ? ' ' + clean.version : ''}`);
        }
        this.rememberTool(clean);
      }
    });
    await this.saveConfig();
    return meta;
  }

  removeTool(id, toolId) {
    return this.mutate(id, (m) => {
      const t = m.tools.find((x) => x.id === toolId);
      m.tools = m.tools.filter((x) => x.id !== toolId);
      for (const a of [...Object.values(m.assets), ...m.external]) {
        if (a.toolIds) a.toolIds = a.toolIds.filter((x) => x !== toolId);
      }
      for (const [rel, a] of Object.entries(m.assets)) if (isEmptyAsset(a)) delete m.assets[rel];
      if (t) this.log(m, `Removed tool "${t.name}"`);
    });
  }

  rememberTool(t) {
    if (!t.name) return;
    const lib = this.config.toolLibrary;
    const hit = lib.find((x) => x.name.toLowerCase() === t.name.toLowerCase());
    const entry = { name: t.name, category: t.category || '', url: t.url || '', license: t.license || '' };
    if (hit) for (const k of ['category', 'url', 'license']) hit[k] = entry[k] || hit[k];
    else lib.push(entry);
    lib.sort((a, b) => a.name.localeCompare(b.name));
    if (this.isShared()) this.syncLibrary(entry).catch(() => {});
  }

  // ------------------------------------------------ game design document
  // Kept in its own file so long documents don't bloat project.json.
  async getGdd(id) {
    const text = await this.enqueue(id + ':gdd', () => this.readDoc(id, 'gdd'));
    this.gddBase.set(id, text == null ? null : sha1(text));
    return text == null ? null : cleanGdd(parseJson(text, 'gdd.json'), false);
  }

  // Has the design doc changed (e.g. saved on another PC) since this PC last
  // loaded or saved it? Read-only: the editor decides whether to reload.
  async checkGdd(id) {
    if (!this.gddBase.has(id)) return { changed: false, hash: null };
    const text = await this.enqueue(id + ':gdd', () => this.readDoc(id, 'gdd'));
    const hash = text == null ? null : sha1(text);
    return { changed: hash !== this.gddBase.get(id), hash };
  }

  // Returns the saved doc. If the doc was saved elsewhere since this window
  // loaded it (another PC, or an "Edit with VG Builder" window), ours is kept
  // as a conflict copy and the newer version is returned with `conflict` set,
  // so the editor can show it. force: save ours anyway (the user chose it).
  async saveGdd(id, doc, { force = false } = {}) {
    const clean = cleanGdd(doc, true);
    return this.enqueue(id + ':gdd', async () => {
      const shared = this.isShared() && (await this.isOnline());
      if (!force && this.gddBase.has(id) && (shared || !this.isShared())) {
        const current = await this.readDoc(id, 'gdd');
        if (current != null && sha1(current) !== this.gddBase.get(id)) {
          // Read the newer version first: if it can't be read, nothing is marked as seen.
          const newer = cleanGdd(parseJson(current, 'gdd.json'), false);
          const copy = shared
            ? await this.keepConflictCopy(this.sharedFile(id, 'gdd'), toText(clean), 'The design doc')
            : await this.keepConflictCopy(this.localFile(id, 'gdd'), toText(clean), 'The design doc', (c) => `The design doc was saved somewhere else while you were editing it here. The newer version is shown; your version is saved as ${c}`);
          this.gddBase.set(id, sha1(current));
          return { ...newer, conflict: copy };
        }
      }
      const text = toText(clean);
      await this.writeDoc(id, 'gdd', text);
      this.gddBase.set(id, sha1(text));
      return clean;
    });
  }

  // ---- Story Builder (story.json) and achievements (achievements.json):
  // same rules as the design doc. A newer version saved elsewhere is kept and
  // returned with `conflict` (ours goes to a copy), unless force.
  async getData(id, kind) {
    const text = await this.enqueue(queueKey(id, kind), () => this.readDoc(id, kind));
    this.dataBase(kind).set(id, text == null ? null : sha1(text));
    return text == null ? null : DATA_CLEAN[kind](parseJson(text, DOC_FILES[kind]), false);
  }

  async checkData(id, kind) {
    if (!this.dataBase(kind).has(id)) return { changed: false, hash: null };
    const text = await this.enqueue(queueKey(id, kind), () => this.readDoc(id, kind));
    const hash = text == null ? null : sha1(text);
    return { changed: hash !== this.dataBase(kind).get(id), hash };
  }

  async saveData(id, kind, data, { force = false } = {}) {
    const clean = DATA_CLEAN[kind](data, true);
    const base = this.dataBase(kind);
    return this.enqueue(queueKey(id, kind), async () => {
      const shared = this.isShared() && (await this.isOnline());
      if (!force && base.has(id) && (shared || !this.isShared())) {
        const current = await this.readDoc(id, kind);
        if (current != null && sha1(current) !== base.get(id)) {
          const newer = DATA_CLEAN[kind](parseJson(current, DOC_FILES[kind]), false);
          const file = shared ? this.sharedFile(id, kind) : this.localFile(id, kind);
          const what = DOC_LABELS[kind];
          const copy = await this.keepConflictCopy(file, toText(clean), what, (c) => `${what} was saved somewhere else while you were editing here. The newer version is shown; your version is saved as ${c}`);
          base.set(id, sha1(current));
          return { ...newer, conflict: copy };
        }
      }
      const text = toText(clean);
      await this.writeDoc(id, kind, text);
      base.set(id, sha1(text));
      return clean;
    });
  }

  // A change from outside the window that has the doc open (Claude, through
  // the MCP server): read, change and write in one step, without marking it
  // as seen here, so an open editor notices "This file has been updated".
  // fn(data) changes the clean data in place. note: logged in Activity as by.
  async modifyDoc(id, kind, fn, { by, note } = {}) {
    const clean = kind === 'gdd' ? (d, stamp) => cleanGdd(d, stamp) : DATA_CLEAN[kind];
    if (!clean) throw new Error('Unknown document.');
    const result = await this.enqueue(queueKey(id, kind), async () => {
      const text = await this.readDoc(id, kind);
      const data = text == null ? clean({}, false) : clean(parseJson(text, DOC_FILES[kind]), false);
      const out = fn(data);
      const next = clean(data, true);
      await this.writeDoc(id, kind, toText(next));
      return { data: next, out };
    });
    const text = typeof note === 'function' ? note() : note; // a function can name what fn changed
    if (text) await this.mutate(id, (m) => this.log(m, text, { by }));
    return result;
  }

  dataBase(kind) {
    return kind === 'story' ? this.storyBase : this.achievementsBase;
  }
  getStory(id) { return this.getData(id, 'story'); }
  checkStory(id) { return this.checkData(id, 'story'); }
  saveStory(id, data, opts) { return this.saveData(id, 'story', data, opts); }

  async recordScan(id, count) {
    const meta = await this.getProject(id);
    const prev = meta.lastScan && meta.lastScan.count;
    if (prev === count) return meta;
    return this.mutate(id, (m) => {
      if (prev != null) {
        const d = count - prev;
        this.log(m, `Scan: ${count} files (${d >= 0 ? '+' : ''}${d})`, { system: true });
      } else this.log(m, `First scan: ${count} files`, { system: true });
      m.lastScan = { count, at: new Date().toISOString() };
    });
  }
}

// ---- Story Builder data
const STORY_TYPES = ['character', 'location', 'faction', 'item', 'lore'];
const SCENE_STATUS = ['idea', 'draft', 'done'];
const SCRIPT_TYPES = ['heading', 'action', 'character', 'paren', 'dialogue', 'transition']; // src/renderer/script.js
const NODE_TYPES = ['start', 'line', 'choice', 'check', 'set', 'end'];
const ids = (a, max = 200) => (Array.isArray(a) ? [...new Set(a.map((x) => str(x, 100)).filter(Boolean))].slice(0, max) : []);
const rels = (a) => (Array.isArray(a) ? [...new Set(a.map((x) => str(x, 1000).replace(/\\/g, '/')).filter(Boolean))].slice(0, 200) : []);
const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);
const list = (a, max, fn) => (Array.isArray(a) ? a.filter((x) => x && typeof x === 'object').slice(0, max).map(fn) : []);

// A scene's dialogues and quests: scene.graphs. Before 0.14 a scene had one, scene.graph; it's still written
// (the first one), so an older version on another PC finds something there.
function linkScenes(d) {
  const known = new Set(d.graphs.map((g) => g.id));
  for (const b of d.outline) {
    const built = d.graphs.filter((g) => g.scene === b.id).map((g) => g.id); // made from its script: always in its list
    b.graphs = [...new Set([...b.graphs, ...built])].filter((id) => known.has(id));
    b.graph = b.graphs[0] || '';
  }
  return d;
}
function cleanStory(d, stampNow) {
  d = d && typeof d === 'object' ? d : {};
  return linkScenes({
    updatedAt: stampNow ? new Date().toISOString() : str(d.updatedAt),
    entries: list(d.entries, 2000, (e) => ({
      id: str(e.id, 100) || uid(),
      type: STORY_TYPES.includes(e.type) ? e.type : 'lore',
      name: str(e.name, 200),
      summary: str(e.summary, 1000),
      body: str(e.body, 200000),
      tags: ids(e.tags, 50),
      assets: rels(e.assets),
      links: ids(e.links),
    })),
    outline: list(d.outline, 3000, (b) => ({
      id: str(b.id, 100) || uid(),
      level: [0, 1, 2].includes(b.level) ? b.level : 2,
      title: str(b.title, 300),
      summary: str(b.summary, 100000),
      status: SCENE_STATUS.includes(b.status) ? b.status : 'idea',
      entries: ids(b.entries),
      assets: rels(b.assets),
      graphs: ids(Array.isArray(b.graphs) ? b.graphs : [b.graph]),
      script: list(b.script, 5000, (l) => ({ t: SCRIPT_TYPES.includes(l.t) ? l.t : 'action', text: str(l.text, 20000).replace(/\s*[\r\n]+\s*/g, ' ') })),
    })),
    timeline: list(d.timeline, 3000, (t) => ({
      id: str(t.id, 100) || uid(),
      when: str(t.when, 100),
      title: str(t.title, 300),
      body: str(t.body, 100000),
      entries: ids(t.entries),
      scene: str(t.scene, 100),
    })),
    graphs: list(d.graphs, 500, (g) => ({
      id: str(g.id, 100) || uid(),
      name: str(g.name, 200),
      kind: g.kind === 'quest' ? 'quest' : 'dialogue',
      scene: str(g.scene, 100), // built from this scene's script (see renderer/script.js)
      nodes: list(g.nodes, 2000, (n) => ({
        id: str(n.id, 100) || uid(),
        type: NODE_TYPES.includes(n.type) ? n.type : 'line',
        speaker: str(n.speaker, 100),
        who: str(n.who, 200), // a speaker who isn't in the bible
        text: str(n.text, 20000),
        x: num(n.x),
        y: num(n.y),
        ...(g.scene && n.src ? { src: true } : {}),
        ...(g.scene && n.gone ? { gone: true } : {}),
      })),
      edges: list(g.edges, 5000, (e) => ({ id: str(e.id, 100) || uid(), from: str(e.from, 100), to: str(e.to, 100), label: str(e.label, 2000), cond: str(e.cond, 1000) }))
        .filter((e) => e.from && e.to),
    })),
  });
}

// ---- Achievements data
const ACH_TYPES = ['story', 'progression', 'collection', 'skill', 'exploration', 'misc'];
const ACH_STATUS = ['idea', 'designed', 'implemented', 'tested'];
const ACH_GRADES = ['', 'bronze', 'silver', 'gold', 'platinum'];
function cleanAchievements(d, stampNow) {
  d = d && typeof d === 'object' ? d : {};
  return {
    updatedAt: stampNow ? new Date().toISOString() : str(d.updatedAt),
    items: list(d.items, 1000, (a) => ({
      id: str(a.id, 100) || uid(),
      apiName: str(a.apiName, 100),
      title: str(a.title, 200),
      description: str(a.description, 1000),
      hidden: !!a.hidden,
      hiddenDescription: str(a.hiddenDescription, 1000),
      type: ACH_TYPES.includes(a.type) ? a.type : 'misc',
      status: ACH_STATUS.includes(a.status) ? a.status : 'idea',
      points: Math.max(0, Math.min(1000, num(a.points))),
      grade: ACH_GRADES.includes(a.grade) ? a.grade : '',
      icon: str(a.icon, 1000).replace(/\\/g, '/'),
      iconLocked: str(a.iconLocked, 1000).replace(/\\/g, '/'),
      stat: str(a.stat, 200),
      target: Math.max(0, Math.min(1e9, num(a.target))),
      unlock: str(a.unlock, 20000),
      missable: !!a.missable,
      missableNote: str(a.missableNote, 2000),
      story: ids(a.story),
      notes: str(a.notes, 20000),
    })),
  };
}
const DATA_CLEAN = { story: (d, stamp) => cleanStory(d, stamp), achievements: (d, stamp) => cleanAchievements(d, stamp) };

const SECTION_STATUS = ['draft', 'review', 'done'];
function cleanGdd(doc, stampNow) {
  return {
    title: str(doc && doc.title, 300),
    updatedAt: stampNow ? new Date().toISOString() : str(doc && doc.updatedAt),
    sections: (doc && Array.isArray(doc.sections) ? doc.sections : []).slice(0, 500).map((s) => {
      const out = { id: str(s.id) || uid(), title: str(s.title, 300), body: str(s.body, 500000) };
      // Who writes it, how far along it is, and when it's due (all optional).
      const who = str(s.assignee, 60).trim();
      if (who) out.assignee = who;
      if (SECTION_STATUS.includes(s.status)) out.status = s.status;
      if (/^\d{4}-\d{2}-\d{2}$/.test(str(s.due))) out.due = s.due;
      return out;
    }),
  };
}

module.exports = { cleanStory, cleanAchievements, Store, defaultUserName, META_DIR, SHARED_DIR, samePath, THEMES, ZOOMS, readText, readJson, writeTextAtomic, writeJsonAtomic, fileStamp, pcName, withTimeout };
