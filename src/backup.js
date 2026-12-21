'use strict';
// Backups: dated snapshots of VG Builder's own data (app settings, tool
// library, and each project's notes and design doc) in a folder the user
// picks, such as a network share or a Dropbox/OneDrive folder. Project files
// themselves (art, audio, code) are not copied.
//
// Layout: <dir>/VG Builder Backups/<PC name>/<YYYY-MM-DD_HH-MM-SS>/
//   manifest.json  what is in the snapshot
//   app.json       settings, project list, tool library (not the PC scan cache)
//   projects/<id>/project.json, gdd.json

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { readText, readJson, writeTextAtomic, writeJsonAtomic, fileStamp, pcName, withTimeout } = require('./store');

const BACKUP_DIR = 'VG Builder Backups';
const SNAPSHOT_RE = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(-\d+)?$/;

const backupRoot = (dir) => path.join(dir, BACKUP_DIR);

async function createBackup(store, { reason = 'manual', appVersion = '' } = {}) {
  const dir = store.config.backup.dir;
  if (!dir) throw new Error('Choose a backup folder first.');
  const st = await withTimeout(fsp.stat(dir), 8000).catch(() => null);
  if (!st || !st.isDirectory()) throw new Error(`Can't reach the backup folder ${dir}.`);
  const pcDir = path.join(backupRoot(dir), pcName());
  let name = fileStamp();
  for (let i = 2; fs.existsSync(path.join(pcDir, name)); i++) name = `${fileStamp()}-${i}`;
  const tmp = path.join(pcDir, name + '.partial');
  await fsp.mkdir(tmp, { recursive: true });

  const app = { ...store.config };
  delete app.installed; // the scan of this PC is rebuilt by "Scan this PC"
  await writeJsonAtomic(path.join(tmp, 'app.json'), app);

  const projects = [];
  for (const p of store.config.projects) {
    const entry = { id: p.id, root: p.root, name: path.basename(p.root), hasGdd: false, hasStory: false, hasAchievements: false };
    try {
      const project = await store.enqueue(p.id, () => store.readDoc(p.id, 'project'));
      const gdd = await store.enqueue(p.id + ':gdd', () => store.readDoc(p.id, 'gdd'));
      const story = await store.enqueue(p.id + ':story', () => store.readDoc(p.id, 'story'));
      const achievements = await store.enqueue(p.id + ':achievements', () => store.readDoc(p.id, 'achievements'));
      if (project == null) throw new Error('No VG Builder data yet');
      try {
        entry.name = JSON.parse(project).name || entry.name;
      } catch { /* keep folder name */ }
      await writeTextAtomic(path.join(tmp, 'projects', p.id, 'project.json'), project);
      if (gdd != null) {
        await writeTextAtomic(path.join(tmp, 'projects', p.id, 'gdd.json'), gdd);
        entry.hasGdd = true;
      }
      if (story != null) {
        await writeTextAtomic(path.join(tmp, 'projects', p.id, 'story.json'), story);
        entry.hasStory = true;
      }
      if (achievements != null) {
        await writeTextAtomic(path.join(tmp, 'projects', p.id, 'achievements.json'), achievements);
        entry.hasAchievements = true;
      }
    } catch (e) {
      entry.error = e.message;
    }
    projects.push(entry);
  }
  const manifest = { app: 'VG Builder', version: appVersion, pc: pcName(), createdAt: new Date().toISOString(), reason, projects };
  await writeJsonAtomic(path.join(tmp, 'manifest.json'), manifest);
  await fsp.rename(tmp, path.join(pcDir, name));
  await prune(pcDir, store.config.backup.keep);
  return { path: path.join(pcDir, name), manifest };
}

// Keep the newest `keep` snapshots of this PC; drop abandoned partial ones.
async function prune(pcDir, keep) {
  const names = await fsp.readdir(pcDir).catch(() => []);
  const done = names.filter((n) => SNAPSHOT_RE.test(n)).sort();
  for (const n of done.slice(0, Math.max(0, done.length - keep))) await fsp.rm(path.join(pcDir, n), { recursive: true, force: true });
  for (const n of names.filter((x) => x.endsWith('.partial'))) {
    const full = path.join(pcDir, n);
    const st = await fsp.stat(full).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 3600e3) await fsp.rm(full, { recursive: true, force: true });
  }
}

// Every snapshot in the backup folder, from all PCs, newest first.
async function listBackups(dir) {
  if (!dir) return [];
  const root = backupRoot(dir);
  const out = [];
  for (const pc of await fsp.readdir(root).catch(() => [])) {
    for (const n of await fsp.readdir(path.join(root, pc)).catch(() => [])) {
      if (!SNAPSHOT_RE.test(n)) continue;
      const m = await readJson(path.join(root, pc, n, 'manifest.json'), null).catch(() => null);
      if (!m) continue;
      out.push({ path: path.join(root, pc, n), pc: m.pc || pc, createdAt: m.createdAt, reason: m.reason, version: m.version, projects: Array.isArray(m.projects) ? m.projects : [] });
    }
  }
  return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function snapshotPath(dir, p) {
  const root = path.resolve(backupRoot(dir));
  const full = path.resolve(String(p));
  if (!full.toLowerCase().startsWith(root.toLowerCase() + path.sep) || !SNAPSHOT_RE.test(path.basename(full))) throw new Error('Not a backup in the backup folder.');
  return full;
}

// opts: { app: bool, projects: [{ id, root? }] }. A project that isn't on this
// PC's list needs `root`, the folder to attach it to. A safety backup of the
// current state is taken first.
async function restoreBackup(store, snapPath, opts, { appVersion = '' } = {}) {
  const dir = store.config.backup.dir;
  const snap = snapshotPath(dir, snapPath);
  const manifest = await readJson(path.join(snap, 'manifest.json'), null);
  if (!manifest) throw new Error('That backup is incomplete.');
  const report = { safety: null, app: false, projects: [], errors: [] };
  report.safety = (await createBackup(store, { reason: 'before restore', appVersion })).path;
  const when = new Date(manifest.createdAt).toLocaleString();

  if (opts.app) {
    const app = await readJson(path.join(snap, 'app.json'), {});
    const c = store.config;
    const byName = new Map(c.toolLibrary.map((t) => [t.name.toLowerCase(), t]));
    for (const t of Array.isArray(app.toolLibrary) ? app.toolLibrary : []) if (t && t.name) byName.set(String(t.name).toLowerCase(), t);
    c.toolLibrary = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
    const manual = new Map(c.installedManual.map((m) => [m.id, m]));
    for (const m of Array.isArray(app.installedManual) ? app.installedManual : []) if (m && m.id) manual.set(m.id, m);
    c.installedManual = [...manual.values()];
    for (const d of Array.isArray(app.installedSearchDirs) ? app.installedSearchDirs : []) {
      if (!c.installedSearchDirs.some((x) => x.toLowerCase() === String(d).toLowerCase())) c.installedSearchDirs.push(d);
    }
    if (app.prefs) await store.setPrefs(app.prefs);
    await store.saveConfig();
    report.app = true;
  }

  for (const want of Array.isArray(opts.projects) ? opts.projects : []) {
    const info = manifest.projects.find((p) => p.id === want.id);
    try {
      if (!info || info.error) throw new Error('That project is not in this backup.');
      const projectText = await readText(path.join(snap, 'projects', info.id, 'project.json'));
      const gddText = info.hasGdd ? await readText(path.join(snap, 'projects', info.id, 'gdd.json')) : null;
      const storyText = info.hasStory ? await readText(path.join(snap, 'projects', info.id, 'story.json')) : null;
      const achievementsText = info.hasAchievements ? await readText(path.join(snap, 'projects', info.id, 'achievements.json')) : null;
      if (projectText == null) throw new Error('The backup is missing its data.');
      if (!store.config.projects.some((p) => p.id === info.id)) {
        if (!want.root) throw new Error('Choose the folder for this project.');
        const root = path.resolve(String(want.root));
        const st = await fsp.stat(root).catch(() => null);
        if (!st || !st.isDirectory()) throw new Error(`Folder not found: ${root}`);
        if (store.config.projects.some((p) => p.root.toLowerCase() === root.toLowerCase())) throw new Error('That folder is already another project.');
        store.config.projects.push({ id: info.id, root });
        await store.saveConfig();
      }
      await store.replaceProjectData(info.id, projectText, gddText, `Restored from the backup of ${when} (${manifest.pc})`, storyText, achievementsText);
      report.projects.push(info.name);
    } catch (e) {
      report.errors.push(`${(info && info.name) || want.id}: ${e.message}`);
    }
  }
  return report;
}

module.exports = { BACKUP_DIR, createBackup, listBackups, restoreBackup };
