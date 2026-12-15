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
const MAX_ACTIVITY = 500;

const ASSET_FIELDS = ['tags', 'status', 'origin', 'author', 'license', 'sourceUrl', 'attribution', 'notes', 'toolIds'];
const TOOL_FIELDS = ['name', 'category', 'version', 'license', 'cost', 'url', 'usedFor', 'notes', 'source'];
const EXTERNAL_FIELDS = ['name', 'category', ...ASSET_FIELDS];

const SHARED_DIR = 'VG Builder';
const ONLINE_TTL = 10000; // ms between reachability checks of the shared folder
const uid = () => crypto.randomUUID();
const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex');
const pcName = () => (os.hostname() || 'PC').replace(/[^\w.-]+/g, '_');
const fileStamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
};
const withTimeout = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out')), ms))]);
const metaPath = (root) => path.join(root, META_DIR, META_FILE);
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
    return JSON.parse(text);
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

function cleanAssetFields(src) {
  const out = {};
  for (const k of ASSET_FIELDS) {
    if (!(k in src)) continue;
    if (k === 'tags' || k === 'toolIds') out[k] = strList(src[k]);
    else if (k === 'attribution') out[k] = !!src[k];
    else out[k] = str(src[k]);
  }
  return out;
}

function isEmptyAsset(a) {
  return ASSET_FIELDS.every((k) => {
    const v = a[k];
    return v == null || v === '' || v === false || (Array.isArray(v) && v.length === 0);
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
  };
}

const THEMES = ['system', 'dark', 'light'];
const ZOOMS = [0.9, 1, 1.1, 1.25];
// Invalid values fall back to `base` (the current prefs, or the defaults).
function normalizePrefs(p, base = { theme: 'dark', zoom: 1, autoUpdate: true }) { // the app was dark-only before themes existed
  const o = p && typeof p === 'object' ? p : {};
  return {
    theme: THEMES.includes(o.theme) ? o.theme : base.theme,
    zoom: ZOOMS.includes(o.zoom) ? o.zoom : base.zoom,
    autoUpdate: typeof o.autoUpdate === 'boolean' ? o.autoUpdate : base.autoUpdate !== false,
  };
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
    return path.join(this.rootOf(id), META_DIR, kind === 'gdd' ? 'gdd.json' : META_FILE);
  }
  sharedFile(id, kind) {
    return path.join(this.sharedBase(), 'projects', id, kind === 'gdd' ? 'gdd.json' : META_FILE);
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

  async keepConflictCopy(sharedPath, text, what) {
    const copy = sharedPath.replace(/\.json$/, `.conflict-${pcName()}-${fileStamp()}.json`);
    await writeTextAtomic(copy, text);
    this.emit('notice', `${what} was changed on another PC while this PC's copy also changed. The shared version was kept; this PC's version is saved as ${copy}`);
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
      if (mine != null && mine !== remote) await this.keepConflictCopy(remotePath, mine, kind === 'gdd' ? 'The design doc' : 'Project data');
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
      await this.enqueue(kind === 'gdd' ? id + ':gdd' : id, () => this.readDoc(id, kind)).catch(() => {});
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
        for (const kind of ['project', 'gdd']) {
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
                await this.keepConflictCopy(remotePath, mine, kind === 'gdd' ? 'The design doc' : 'Project data');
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
          for (const kind of ['project', 'gdd']) {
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
  async replaceProjectData(id, projectText, gddText, note) {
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

  log(meta, text) {
    meta.activity.unshift({ at: new Date().toISOString(), text: str(text, 500) });
    if (meta.activity.length > MAX_ACTIVITY) meta.activity.length = MAX_ACTIVITY;
  }

  // linkId: in shared mode, attach this folder to a project already in the
  // shared folder (e.g. one set up on another PC).
  async addProject({ root, name, engine, description, linkId }) {
    root = path.resolve(str(root));
    const st = await fsp.stat(root).catch(() => null);
    if (!st || !st.isDirectory()) throw new Error('Choose an existing folder.');
    if (this.config.projects.some((p) => samePath(p.root, root))) throw new Error('That folder is already a project.');
    const existing = await readJson(metaPath(root), null);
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

  async removeProject(id) {
    this.config.projects = this.config.projects.filter((p) => p.id !== id);
    this.cache.delete(id);
    for (const kind of ['project', 'gdd']) {
      delete this.state.pending[`${id}/${kind}`];
      delete this.state.synced[`${id}/${kind}`];
    }
    await Promise.all([this.saveConfig(), this.saveState()]);
  }

  updateProjectInfo(id, patch) {
    return this.mutate(id, (m) => {
      for (const k of ['name', 'engine', 'description']) if (k in patch) m[k] = str(patch[k], k === 'description' ? 2000 : 200);
      if (!m.name.trim()) m.name = 'Untitled project';
      this.log(m, 'Project details updated');
    });
  }

  updateAssets(id, rels, patch) {
    return this.mutate(id, (m) => {
      const base = cleanAssetFields(patch);
      for (const rel of strList(rels)) {
        const next = { ...(m.assets[rel] || {}), ...base };
        if (patch.addTags) next.tags = strList([...(next.tags || []), ...strList(patch.addTags)]);
        if (patch.removeTags) next.tags = (next.tags || []).filter((t) => !patch.removeTags.includes(t));
        if (patch.addToolIds) next.toolIds = strList([...(next.toolIds || []), ...strList(patch.addToolIds)]);
        if (isEmptyAsset(next)) delete m.assets[rel];
        else m.assets[rel] = next;
      }
      if (rels.length > 1) this.log(m, `Batch-edited ${rels.length} assets`);
    });
  }

  // Undo a batch edit: put back the listed fields of each asset as they were
  // in the snapshot taken before it. Other fields (notes, later edits to
  // fields the batch didn't touch) are left alone.
  // snap: { fields: [...], assets: { rel: meta | null }, external: { id: meta } }
  restoreAssets(id, snap, note) {
    const fields = strList(snap && snap.fields).filter((f) => ASSET_FIELDS.includes(f));
    if (!fields.length) throw new Error('Nothing to undo.');
    const put = (target, prev) => {
      const p = cleanAssetFields(prev && typeof prev === 'object' ? prev : {});
      for (const f of fields) {
        if (f in p) target[f] = p[f];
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
      this.log(m, str(note, 500) || 'Undid a batch edit');
    });
  }

  forgetAssets(id, rels) {
    return this.mutate(id, (m) => {
      for (const rel of strList(rels)) delete m.assets[rel];
      this.log(m, `Forgot metadata for ${rels.length} missing file(s)`);
    });
  }

  relinkAsset(id, from, to) {
    return this.mutate(id, (m) => {
      if (!m.assets[from]) throw new Error('Nothing to relink.');
      m.assets[to] = { ...m.assets[from], ...(m.assets[to] || {}) };
      delete m.assets[from];
      this.log(m, `Relinked metadata: ${from} → ${to}`);
    });
  }

  upsertExternal(id, item) {
    return this.mutate(id, (m) => {
      const clean = { ...cleanAssetFields(item), name: str(item.name, 300).trim() || 'Unnamed asset', category: str(item.category, 50) || 'other' };
      const i = m.external.findIndex((x) => x.id === item.id);
      if (i >= 0) m.external[i] = { ...m.external[i], ...clean };
      else {
        m.external.push({ id: uid(), createdAt: new Date().toISOString(), ...clean });
        this.log(m, `Added external asset "${clean.name}"`);
      }
    });
  }

  removeExternal(id, extId) {
    return this.mutate(id, (m) => {
      const x = m.external.find((x) => x.id === extId);
      m.external = m.external.filter((x) => x.id !== extId);
      if (x) this.log(m, `Removed external asset "${x.name}"`);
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

  // Returns the saved doc. In shared mode, if someone else saved the doc since
  // this PC loaded it, ours is kept as a conflict copy and the shared version
  // is returned with `conflict` set, so the editor can show it.
  async saveGdd(id, doc) {
    const clean = cleanGdd(doc, true);
    return this.enqueue(id + ':gdd', async () => {
      if (this.isShared() && this.gddBase.has(id) && (await this.isOnline())) {
        const current = await this.readDoc(id, 'gdd');
        if (current != null && sha1(current) !== this.gddBase.get(id)) {
          const copy = await this.keepConflictCopy(this.sharedFile(id, 'gdd'), toText(clean), 'The design doc');
          this.gddBase.set(id, sha1(current));
          return { ...cleanGdd(parseJson(current, 'gdd.json'), false), conflict: copy };
        }
      }
      const text = toText(clean);
      await this.writeDoc(id, 'gdd', text);
      this.gddBase.set(id, sha1(text));
      return clean;
    });
  }

  async recordScan(id, count) {
    const meta = await this.getProject(id);
    const prev = meta.lastScan && meta.lastScan.count;
    if (prev === count) return meta;
    return this.mutate(id, (m) => {
      if (prev != null) {
        const d = count - prev;
        this.log(m, `Scan: ${count} files (${d >= 0 ? '+' : ''}${d})`);
      } else this.log(m, `First scan: ${count} files`);
      m.lastScan = { count, at: new Date().toISOString() };
    });
  }
}

function cleanGdd(doc, stampNow) {
  return {
    title: str(doc && doc.title, 300),
    updatedAt: stampNow ? new Date().toISOString() : str(doc && doc.updatedAt),
    sections: (doc && Array.isArray(doc.sections) ? doc.sections : []).slice(0, 500).map((s) => ({ id: str(s.id) || uid(), title: str(s.title, 300), body: str(s.body, 500000) })),
  };
}

module.exports = { Store, META_DIR, SHARED_DIR, samePath, THEMES, ZOOMS, readText, readJson, writeTextAtomic, writeJsonAtomic, fileStamp, pcName, withTimeout };
