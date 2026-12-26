'use strict';
// Shared-folder storage and backups, without Electron. Two Store instances
// stand in for two PCs pointed at the same shared folder.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store, SHARED_DIR } = require('../src/store');
const backup = require('../src/backup');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vgb-storage-'));
  const dir = (...p) => {
    const d = path.join(tmp, ...p);
    fs.mkdirSync(d, { recursive: true });
    return d;
  };
  const share = dir('share');
  const projA = dir('pcA', 'Game');
  const projB = dir('pcB', 'Game'); // the same game checked out on another PC
  fs.writeFileSync(path.join(projA, 'hero.png'), 'x');

  const pcA = new Store(dir('pcA', 'userdata'));
  const pcB = new Store(dir('pcB', 'userdata'));
  await pcA.init();
  await pcB.init();
  let changes = 0;
  pcA.on('change', () => changes++);
  const notices = [];
  pcA.on('notice', (t) => notices.push(t));
  pcB.on('notice', (t) => notices.push(t));

  // --- PC A starts locally, then moves its data to the share.
  const id = await pcA.addProject({ root: projA, name: 'Game' });
  await pcA.updateAssets(id, ['hero.png'], { addTags: ['local'] });
  await pcA.saveGdd(id, { title: 'GDD', sections: [{ id: 's1', title: 'Pitch', body: 'v1' }] });
  assert.ok(changes > 0, 'writes emit change events');
  let r = await pcA.setStorage({ mode: 'shared', dir: share });
  assert.equal(r.uploaded, 2, 'project.json and gdd.json uploaded');
  const sharedMeta = path.join(share, SHARED_DIR, 'projects', id, 'project.json');
  assert.ok(fs.existsSync(sharedMeta));
  assert.ok(pcA.storageStatus().online);

  // --- PC B joins the same share and links its checkout to the project.
  await pcB.setStorage({ mode: 'shared', dir: share });
  const listed = await pcB.sharedProjects();
  assert.deepEqual(listed.map((p) => p.id), [id]);
  await pcB.addProject({ root: projB, linkId: id });
  assert.deepEqual((await pcB.getProject(id)).assets['hero.png'].tags, ['local'], 'B sees A\'s data');
  assert.ok(fs.existsSync(path.join(projB, '.vgbuilder', 'project.json')), 'B gets a local mirror');

  // --- Edits from both PCs add up instead of overwriting each other.
  await pcA.setPrefs({ userName: 'Alex' });
  await pcB.setPrefs({ userName: 'Sam' });
  await pcA.getProject(id); // A has it cached
  await pcB.updateAssets(id, ['hero.png'], { status: 'wip' });
  await pcA.updateAssets(id, ['hero.png'], { addTags: ['fromA'] });
  let m = await pcB.getProject(id);
  assert.equal(m.assets['hero.png'].status, 'wip');
  assert.deepEqual(m.assets['hero.png'].tags, ['local', 'fromA'], 'B sees A\'s later edit (cache refreshed)');
  const names = m.activity.filter((e) => e.assets && e.assets.includes('f:hero.png') && e.by).map((e) => e.by);
  assert.deepEqual(names.slice(0, 2), ['Alex', 'Sam'], 'the shared log keeps who made each PC\'s edit');

  // --- Claims: each PC writes its own file in the share; everyone sees all.
  pcA.pcLabel = 'PC-A';
  pcB.pcLabel = 'PC-B';
  await pcA.setClaims(id, ['f:hero.png'], 60);
  let seenByB = await pcB.listClaims(id);
  assert.deepEqual(seenByB.map((c) => [c.by, c.mine]), [['Alex', false]], 'B sees A\'s claim under A\'s name');
  await pcB.setClaims(id, ['f:hero.png'], 30);
  const both = await pcA.listClaims(id);
  assert.deepEqual(both.map((c) => c.by).sort(), ['Alex', 'Sam'], 'two people can claim the same asset; nothing is overwritten');
  const claimFiles = fs.readdirSync(path.join(share, SHARED_DIR, 'projects', id, 'claims')).sort();
  assert.deepEqual(claimFiles.map((f) => f.split('-').slice(0, 2).join('-')), ['PC-A', 'PC-B'], 'one file per PC');

  // --- Shared tool library is merged across PCs.
  await pcA.upsertTools(id, [{ name: 'Blender', category: '3D / DCC', license: 'GPL' }]);
  await pcA.flushQueues();
  await pcB.poll();
  assert.ok(pcB.config.toolLibrary.some((t) => t.name === 'Blender'), 'library reaches PC B');

  // --- Offline: A keeps working on its mirror, uploads when the share is back.
  const base = path.join(share, SHARED_DIR);
  const offline = () => { fs.renameSync(base, base + '-away'); pcA.onlineCheck = null; pcB.onlineCheck = null; };
  const online = () => { fs.renameSync(base + '-away', base); pcA.onlineCheck = null; pcB.onlineCheck = null; };
  offline();
  await pcA.updateAssets(id, ['hero.png'], { notes: 'written offline' });
  assert.equal(pcA.storageStatus().online, false);
  assert.equal(pcA.storageStatus().pending, 1);
  online();
  await pcA.poll();
  assert.equal(pcA.storageStatus().pending, 0, 'pending edit uploaded');
  assert.equal((await pcB.getProject(id)).assets['hero.png'].notes, 'written offline');
  // A claim made offline reaches the share when it's back.
  offline();
  await pcA.setClaims(id, ['f:hero.png'], 0);
  assert.deepEqual((await pcA.listClaims(id)).map((c) => c.by), [], 'offline: only this PC\'s own claims are known');
  online();
  seenByB = await pcA.listClaims(id).then(() => pcB.listClaims(id));
  assert.deepEqual(seenByB.map((c) => c.by), ['Sam'], 'A\'s release reached the share');
  await pcB.setClaims(id, ['f:hero.png'], 0);

  // --- Conflict: A edits offline while B edits the shared copy.
  offline();
  await pcA.updateAssets(id, ['hero.png'], { author: 'A offline' });
  online();
  pcB.onlineCheck = null;
  await pcB.updateAssets(id, ['hero.png'], { license: 'B online' });
  await pcA.poll();
  m = await pcA.getProject(id);
  assert.equal(m.assets['hero.png'].license, 'B online', 'shared version wins');
  const copies = fs.readdirSync(path.dirname(sharedMeta)).filter((f) => f.startsWith('project.conflict-'));
  assert.equal(copies.length, 1, 'A\'s offline version kept as a conflict copy');
  assert.match(fs.readFileSync(path.join(path.dirname(sharedMeta), copies[0]), 'utf8'), /A offline/);
  assert.ok(notices.some((t) => /conflict/.test(t)), 'user is told');

  // --- Design doc: saving over someone else's newer save keeps both.
  const docA = await pcA.getGdd(id);
  const docB = await pcB.getGdd(id);
  assert.equal(docB.sections[0].body, 'v1');
  await pcB.saveGdd(id, { ...docB, sections: [{ id: 's1', title: 'Pitch', body: 'B edit' }] });
  const saved = await pcA.saveGdd(id, { ...docA, sections: [{ id: 's1', title: 'Pitch', body: 'A edit' }] });
  assert.ok(saved.conflict, 'conflict reported');
  assert.equal(saved.sections[0].body, 'B edit', 'editor gets the shared version');
  assert.match(fs.readFileSync(saved.conflict, 'utf8'), /A edit/);
  const again = await pcA.saveGdd(id, { ...saved, sections: [{ id: 's1', title: 'Pitch', body: 'A after reload' }] });
  assert.ok(!again.conflict, 'saving after taking the shared version works');

  // --- Design doc: the editor can see another PC's save before saving itself.
  assert.equal((await pcA.checkGdd(id)).changed, false, 'own save is not a change');
  const docB2 = await pcB.getGdd(id);
  assert.equal(docB2.sections[0].body, 'A after reload');
  assert.equal((await pcB.checkGdd(id)).changed, false, 'just loaded: unchanged');
  await pcA.saveGdd(id, { ...again, sections: [{ id: 's1', title: 'Pitch', body: 'A edit 2' }] });
  const seen = await pcB.checkGdd(id);
  assert.equal(seen.changed, true, 'B sees A\'s newer save');
  assert.equal((await pcB.checkGdd(id)).changed, true, 'checking does not mark it as loaded');
  await pcB.getGdd(id); // "Load newer version"
  assert.equal((await pcB.checkGdd(id)).changed, false, 'after reloading: unchanged');
  await pcA.saveGdd(id, { ...(await pcA.getGdd(id)), sections: [{ id: 's1', title: 'Pitch', body: 'A after reload' }] });

  // --- Story Builder data travels through the shared folder like the design doc.
  assert.equal(await pcA.getStory(id), null, 'no story yet');
  const story = { entries: [{ id: 'mira', type: 'character', name: 'Mira', assets: ['art\\mira.png'] }], outline: [{ id: 'sc1', level: 2, title: 'Docks', entries: ['mira', 'ghost'] }], timeline: [], graphs: [{ id: 'g1', name: 'Hello', nodes: [{ id: 'n1', type: 'start' }, { id: 'n2', type: 'line', speaker: 'mira', text: 'Hi' }], edges: [{ from: 'n1', to: 'n2' }, { from: 'n2' }] }] };
  const savedStory = await pcA.saveStory(id, story);
  assert.equal(savedStory.entries[0].assets[0], 'art/mira.png', 'paths use /');
  assert.equal(savedStory.graphs[0].edges.length, 1, 'an arrow without both ends is dropped');
  assert.ok(fs.existsSync(path.join(share, SHARED_DIR, 'projects', id, 'story.json')), 'written to the shared folder');
  const storyB = await pcB.getStory(id);
  assert.equal(storyB.entries[0].name, 'Mira', 'the other PC sees it');
  assert.equal((await pcB.checkStory(id)).changed, false);
  await pcA.saveStory(id, { ...savedStory, entries: [{ ...savedStory.entries[0], name: 'Mira Vale' }] });
  assert.equal((await pcB.checkStory(id)).changed, true, 'the other PC notices');
  const keptStory = await pcB.saveStory(id, { ...storyB, entries: [{ ...storyB.entries[0], summary: 'B edit' }] });
  assert.equal(keptStory.entries[0].name, 'Mira Vale', 'the newer version wins');
  assert.ok(keptStory.conflict && fs.existsSync(keptStory.conflict), 'the other version is kept as a copy');
  const forcedStory = await pcB.saveStory(id, { ...keptStory, entries: [{ ...keptStory.entries[0], summary: 'B forced' }] }, { force: true });
  assert.ok(!forcedStory.conflict);
  assert.equal((await pcA.getStory(id)).entries[0].summary, 'B forced', 'Keep my version wins');

  // --- Achievements: same rules, own file.
  const ach = await pcA.saveData(id, 'achievements', { items: [{ title: 'First delivery', apiName: 'ACH_FIRST', points: 5000, grade: 'diamond', icon: 'art\\ach.png', story: ['mira'], target: -3 }] });
  assert.deepEqual([ach.items[0].points, ach.items[0].grade, ach.items[0].icon, ach.items[0].target, ach.items[0].status], [1000, '', 'art/ach.png', 0, 'idea'], 'cleaned');
  assert.ok(fs.existsSync(path.join(share, SHARED_DIR, 'projects', id, 'achievements.json')));
  assert.equal((await pcB.getData(id, 'achievements')).items[0].apiName, 'ACH_FIRST');
  await pcA.saveData(id, 'achievements', { items: [{ ...ach.items[0], title: 'First parcel' }] });
  assert.equal((await pcB.checkData(id, 'achievements')).changed, true);
  assert.equal((await pcB.checkData(id, 'story')).changed, false, 'kinds are tracked separately');
  const keptAch = await pcB.saveData(id, 'achievements', { items: [] });
  assert.equal(keptAch.items[0].title, 'First parcel');
  assert.ok(keptAch.conflict);

  // --- Back to local: the project folder has the latest data.
  await pcA.setStorage({ mode: 'local' });
  const local = JSON.parse(fs.readFileSync(path.join(projA, '.vgbuilder', 'project.json'), 'utf8'));
  assert.equal(local.assets['hero.png'].license, 'B online');
  assert.equal(JSON.parse(fs.readFileSync(path.join(projA, '.vgbuilder', 'gdd.json'), 'utf8')).sections[0].body, 'A after reload');
  await pcA.updateAssets(id, ['hero.png'], { status: 'final' });
  assert.notEqual(JSON.parse(fs.readFileSync(sharedMeta, 'utf8')).assets['hero.png'].status, 'final', 'local mode no longer writes to the share');

  // --- Backups: create, list, prune, restore (with a safety backup first).
  const bdir = dir('backups');
  await assert.rejects(pcA.setBackup({ dir: path.join(tmp, 'nope') }), /Can't reach/);
  await pcA.setBackup({ dir: bdir, enabled: true, keep: 3 });
  const b1 = await backup.createBackup(pcA, { appVersion: 't' });
  assert.ok(fs.existsSync(path.join(b1.path, 'projects', id, 'gdd.json')));
  assert.ok(fs.existsSync(path.join(b1.path, 'projects', id, 'story.json')), 'the story is backed up');
  assert.ok(fs.existsSync(path.join(b1.path, 'projects', id, 'achievements.json')), 'achievements are backed up');
  assert.equal(JSON.parse(fs.readFileSync(path.join(b1.path, 'app.json'), 'utf8')).installed, undefined, 'PC scan cache not backed up');
  await pcA.updateAssets(id, ['hero.png'], { status: 'deprecated', notes: 'oops' });
  for (let i = 0; i < 3; i++) await backup.createBackup(pcA);
  let list = await backup.listBackups(bdir);
  assert.equal(list.length, 3, 'pruned to keep=3');
  await pcA.setBackup({ keep: 50 });
  // b1 was pruned; take a fresh "good" snapshot to restore from.
  await pcA.updateAssets(id, ['hero.png'], { status: 'final', notes: 'good' });
  const good = await backup.createBackup(pcA);
  await pcA.updateAssets(id, ['hero.png'], { status: 'deprecated', notes: 'broken' });
  const rep = await backup.restoreBackup(pcA, good.path, { app: true, projects: [{ id }] });
  assert.deepEqual(rep.errors, []);
  m = await pcA.getProject(id);
  assert.equal(m.assets['hero.png'].notes, 'good', 'project data restored');
  assert.match(m.activity[0].text, /Restored from the backup/);
  list = await backup.listBackups(bdir);
  assert.ok(list.some((b) => b.reason === 'before restore'), 'safety backup taken');
  await assert.rejects(backup.restoreBackup(pcA, path.join(tmp, 'evil'), { projects: [] }), /Not a backup/);

  // --- A synced folder (Dropbox): new folders can't be renamed, and new files are locked for a moment.
  const fsp = fs.promises;
  const real = { rename: fsp.rename, writeFile: fsp.writeFile };
  const busy = (p) => Object.assign(new Error(`EBUSY: resource busy or locked, '${p}'`), { code: 'EBUSY' });
  const inBackups = (p) => String(p).startsWith(bdir);
  const tried = new Set();
  let stuck = false;
  fsp.rename = async (a, b) => { if (inBackups(a)) throw busy(a); return real.rename(a, b); };
  fsp.writeFile = async (p, ...rest) => { if (inBackups(p) && (stuck || !tried.has(p))) { tried.add(p); throw busy(p); } return real.writeFile(p, ...rest); };
  const pcDir = path.dirname(good.path);
  const old = path.join(pcDir, '2026-01-01_10-00-00.partial');
  fs.mkdirSync(old);
  fs.utimesSync(old, 1000, 1000);
  try {
    const synced = await backup.createBackup(pcA);
    assert.ok(fs.existsSync(path.join(synced.path, 'manifest.json')) && fs.existsSync(path.join(synced.path, 'projects', id, 'story.json')), 'backed up in spite of the locks');
    assert.ok((await backup.listBackups(bdir)).some((b) => b.path === synced.path));
    assert.ok(!fs.existsSync(old), 'an old unfinished backup is tidied away');
    stuck = true;
    const before = fs.readdirSync(pcDir).length;
    await assert.rejects(backup.createBackup(pcA), /Another program, such as Dropbox/);
    assert.equal(fs.readdirSync(pcDir).length, before, 'nothing half-made is left behind');
  } finally {
    Object.assign(fsp, real);
  }
  fs.mkdirSync(path.join(pcDir, '2099-01-01_10-00-00'));
  assert.ok(!(await backup.listBackups(bdir)).some((b) => /2099/.test(b.path)), 'a backup without its manifest is not offered');
  fs.rmSync(path.join(pcDir, '2099-01-01_10-00-00'), { recursive: true });

  // --- Restore onto a fresh PC: the project is attached to a chosen folder.
  const pcC = new Store(dir('pcC', 'userdata'));
  await pcC.init();
  const projC = dir('pcC', 'Game');
  await pcC.setBackup({ dir: bdir });
  const r2 = await backup.restoreBackup(pcC, good.path, { app: true, projects: [{ id, root: projC }] });
  assert.deepEqual(r2.errors, []);
  assert.equal((await pcC.getProject(id)).assets['hero.png'].notes, 'good');
  assert.equal((await pcC.getGdd(id)).sections[0].body, 'A after reload');
  assert.equal((await pcC.getStory(id)).entries[0].summary, 'B forced', 'the story is restored');
  assert.equal((await pcC.getData(id, 'achievements')).items[0].title, 'First parcel', 'achievements are restored');
  assert.ok(pcC.config.toolLibrary.some((t) => t.name === 'Blender'), 'tool library restored');
  const r3 = await backup.restoreBackup(pcC, good.path, { projects: [{ id: 'nope' }] });
  assert.equal(r3.errors.length, 1);

  // --- Without a shared folder: the doc saved somewhere else (an "Edit with
  // VG Builder" window, another app) while this window had it open.
  const docC = await pcC.getGdd(id);
  const gddFile = path.join(projC, '.vgbuilder', 'gdd.json');
  fs.writeFileSync(gddFile, JSON.stringify({ ...docC, sections: [{ id: 's1', title: 'Pitch', body: 'From the quick editor' }] }, null, 2));
  assert.equal((await pcC.checkGdd(id)).changed, true, 'noticed without a shared folder');
  const noticesC = [];
  pcC.on('notice', (t) => noticesC.push(t));
  const kept = await pcC.saveGdd(id, { ...docC, sections: [{ id: 's1', title: 'Pitch', body: 'Main window' }] });
  assert.equal(kept.sections[0].body, 'From the quick editor', 'the newer version is kept and shown');
  assert.ok(kept.conflict && JSON.parse(fs.readFileSync(kept.conflict, 'utf8')).sections[0].body === 'Main window', 'ours is saved as a copy');
  assert.match(noticesC[0], /saved somewhere else/);
  // "Keep my version": save over the newer one
  fs.writeFileSync(gddFile, JSON.stringify({ ...docC, sections: [{ id: 's1', title: 'Pitch', body: 'Newer again' }] }, null, 2));
  const forced = await pcC.saveGdd(id, { ...docC, sections: [{ id: 's1', title: 'Pitch', body: 'Mine wins' }] }, { force: true });
  assert.ok(!forced.conflict);
  assert.equal((await pcC.getGdd(id)).sections[0].body, 'Mine wins');
  assert.equal((await pcC.checkGdd(id)).changed, false);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('storage test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
