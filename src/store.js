'use strict';
// Persistence. App-level config (project list, tool library) lives in the
// user data folder. Per-project metadata lives inside the project folder at
// .vgbuilder/project.json so it travels with the project (and can be committed).

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');

const META_DIR = '.vgbuilder';
const META_FILE = 'project.json';
const SCHEMA = 1;
const MAX_ACTIVITY = 500;

const ASSET_FIELDS = ['tags', 'status', 'origin', 'author', 'license', 'sourceUrl', 'attribution', 'notes', 'toolIds'];
const TOOL_FIELDS = ['name', 'category', 'version', 'license', 'cost', 'url', 'usedFor', 'notes', 'source'];
const EXTERNAL_FIELDS = ['name', 'category', ...ASSET_FIELDS];

const uid = () => crypto.randomUUID();
const metaPath = (root) => path.join(root, META_DIR, META_FILE);
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

async function readJson(file, fallback) {
  let text;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON. Fix or remove it and try again.`);
  }
}

async function writeJsonAtomic(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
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
function normalizePrefs(p, base = { theme: 'dark', zoom: 1 }) { // the app was dark-only before themes existed
  const o = p && typeof p === 'object' ? p : {};
  return {
    theme: THEMES.includes(o.theme) ? o.theme : base.theme,
    zoom: ZOOMS.includes(o.zoom) ? o.zoom : base.zoom,
  };
}

class Store {
  constructor(userDir) {
    this.configFile = path.join(userDir, 'config.json');
    this.config = null;
    this.cache = new Map();
    this.queues = new Map();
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
    };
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
    return this.enqueue('__config', () => writeJsonAtomic(this.configFile, this.config));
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
    if (this.cache.has(id)) return this.cache.get(id);
    const root = this.rootOf(id);
    if (!fs.existsSync(root)) throw new Error(`Folder not found: ${root}`);
    const raw = await readJson(metaPath(root), null);
    const meta = normalizeProject(raw || { id, name: path.basename(root) });
    meta.id = id; // the config is the source of truth for identity
    this.cache.set(id, meta);
    return meta;
  }

  saveProject(id) {
    const root = this.rootOf(id);
    const meta = this.cache.get(id);
    return this.enqueue(id, () => writeJsonAtomic(metaPath(root), meta));
  }

  async mutate(id, fn) {
    const meta = await this.getProject(id);
    fn(meta);
    await this.saveProject(id);
    return meta;
  }

  log(meta, text) {
    meta.activity.unshift({ at: new Date().toISOString(), text: str(text, 500) });
    if (meta.activity.length > MAX_ACTIVITY) meta.activity.length = MAX_ACTIVITY;
  }

  async addProject({ root, name, engine, description }) {
    root = path.resolve(str(root));
    const st = await fsp.stat(root).catch(() => null);
    if (!st || !st.isDirectory()) throw new Error('Choose an existing folder.');
    if (this.config.projects.some((p) => samePath(p.root, root))) throw new Error('That folder is already a project.');
    const existing = await readJson(metaPath(root), null);
    const meta = normalizeProject(existing || { name: name || path.basename(root), engine, description });
    // A copied project folder carries its old id: give it a fresh one.
    if (this.config.projects.some((p) => p.id === meta.id)) meta.id = uid();
    this.log(meta, existing ? 'Project linked from existing metadata' : 'Project created');
    this.config.projects.push({ id: meta.id, root });
    this.cache.set(meta.id, meta);
    await Promise.all([this.saveConfig(), this.saveProject(meta.id)]);
    return meta.id;
  }

  async removeProject(id) {
    this.config.projects = this.config.projects.filter((p) => p.id !== id);
    this.cache.delete(id);
    await this.saveConfig();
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
  }

  // ------------------------------------------------ game design document
  // Kept in its own file so long documents don't bloat project.json.
  gddPath(id) {
    return path.join(this.rootOf(id), META_DIR, 'gdd.json');
  }

  async getGdd(id) {
    const doc = await readJson(this.gddPath(id), null);
    if (!doc) return null;
    return {
      title: str(doc.title, 300),
      updatedAt: str(doc.updatedAt),
      sections: (Array.isArray(doc.sections) ? doc.sections : []).map((s) => ({ id: str(s.id) || uid(), title: str(s.title, 300), body: str(s.body, 500000) })),
    };
  }

  async saveGdd(id, doc) {
    const clean = {
      title: str(doc && doc.title, 300),
      updatedAt: new Date().toISOString(),
      sections: (doc && Array.isArray(doc.sections) ? doc.sections : []).slice(0, 500).map((s) => ({ id: str(s.id) || uid(), title: str(s.title, 300), body: str(s.body, 500000) })),
    };
    const file = this.gddPath(id);
    await this.enqueue(id + ':gdd', () => writeJsonAtomic(file, clean));
    return clean;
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

module.exports = { Store, META_DIR, samePath, THEMES, ZOOMS };
