'use strict';
// Exercises store + scanner without Electron.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/store');
const { scanProject, detectTools } = require('../src/scanner');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vgb-'));
  const proj = path.join(tmp, 'MyGame');
  const w = (rel, body = 'x') => {
    fs.mkdirSync(path.dirname(path.join(proj, rel)), { recursive: true });
    fs.writeFileSync(path.join(proj, rel), body);
  };
  w('MyGame.uproject', JSON.stringify({ EngineAssociation: '5.4', Plugins: [{ Name: 'Niagara', Enabled: true }] }));
  w('Content/Props/barrel.blend');
  w('Content/Props/barrel.fbx');
  w('Art/Concepts/hero.psd');
  w('Art/Concepts/hero.png');
  w('Audio/theme.wav');
  w('Saved/Logs/skip.log'); // skipped folder
  w('Intermediate/x.obj');
  w('.gitattributes', '*.uasset filter=lfs diff=lfs merge=lfs -text');
  fs.mkdirSync(path.join(proj, '.git'));

  const scan = await scanProject(proj);
  const rels = scan.files.map((f) => f.rel);
  assert.ok(rels.includes('Content/Props/barrel.blend'));
  assert.ok(!rels.some((r) => r.startsWith('Saved/') || r.startsWith('Intermediate/')), 'cache folders skipped');
  assert.equal(scan.files.find((f) => f.rel === 'Audio/theme.wav').category, 'audio');

  const tools = await detectTools(proj, scan.files);
  const names = tools.map((t) => t.name);
  for (const n of ['Unreal Engine', 'Blender', 'Adobe Photoshop', 'Niagara', 'Git', 'Git LFS']) assert.ok(names.includes(n), `detects ${n}`);
  assert.equal(tools.find((t) => t.name === 'Unreal Engine').version, '5.4');

  const store = new Store(path.join(tmp, 'userdata'));
  await store.init();
  const id = await store.addProject({ root: proj, name: 'My Game', engine: 'Unreal Engine' });
  await assert.rejects(store.addProject({ root: proj }), /already/);

  await store.updateAssets(id, ['Art/Concepts/hero.png'], { status: 'wip', addTags: ['hero', 'concept'], origin: 'purchased', license: 'Royalty-free' });
  await store.updateAssets(id, ['Art/Concepts/hero.png', 'Audio/theme.wav'], { addTags: ['hero'] });
  let m = await store.getProject(id);
  assert.deepEqual(m.assets['Art/Concepts/hero.png'].tags, ['hero', 'concept']);
  assert.deepEqual(m.assets['Audio/theme.wav'].tags, ['hero']);

  await store.upsertTools(id, [{ name: 'Blender', category: '3D / DCC', version: '4.2' }]);
  m = await store.getProject(id);
  const blender = m.tools[0];
  await store.updateAssets(id, ['Content/Props/barrel.blend'], { toolIds: [blender.id] });
  await store.removeTool(id, blender.id);
  m = await store.getProject(id);
  assert.equal(m.assets['Content/Props/barrel.blend'], undefined, 'empty metadata pruned after tool removal');
  assert.equal(store.config.toolLibrary[0].name, 'Blender');

  await store.relinkAsset(id, 'Audio/theme.wav', 'Audio/theme_v2.wav');
  m = await store.getProject(id);
  assert.ok(m.assets['Audio/theme_v2.wav'] && !m.assets['Audio/theme.wav']);

  await store.upsertExternal(id, { name: 'Forest Pack', origin: 'purchased', category: 'model' });
  await store.saveProject(id);

  // Assigned to: an ordinary asset field, recorded in history and undoable.
  await store.updateAssets(id, ['Audio/theme_v2.wav'], { assignee: '  Sam  ' });
  m = await store.getProject(id);
  assert.equal(m.assets['Audio/theme_v2.wav'].assignee, 'Sam', 'names are trimmed');
  assert.equal(m.activity[0].changes.find((c) => c.f === 'assignee').to, 'Sam', 'assignment is in the history');
  await store.updateAssets(id, ['Audio/theme_v2.wav'], { assignee: '' });
  m = await store.getProject(id);
  assert.equal(m.assets['Audio/theme_v2.wav'].assignee, '', 'unassigned');

  // A custom "Owner" field made before the built-in one can be moved into it.
  await store.setFields(id, [{ name: 'Owner', type: 'text' }]);
  const ownerId = (await store.getProject(id)).fields[0].id;
  await store.updateAssets(id, ['Art/Concepts/hero.png'], { custom: { [ownerId]: 'Robin' } });
  await store.updateAssets(id, ['Audio/theme_v2.wav'], { assignee: 'Sam', custom: { [ownerId]: 'Kim' } });
  m = await store.adoptAssigneeField(id, ownerId);
  assert.equal(m.assets['Art/Concepts/hero.png'].assignee, 'Robin', 'value moved');
  assert.equal(m.assets['Audio/theme_v2.wav'].assignee, 'Sam', 'an existing assignee is kept');
  assert.deepEqual(m.fields, [], 'the custom field is gone');
  assert.ok(!JSON.stringify(m.assets).includes(ownerId), 'and so are its values');
  assert.match(m.activity[0].text, /1 asset; 1 already had a different assignee/);
  await store.updateAssets(id, ['Art/Concepts/hero.png', 'Audio/theme_v2.wav'], { assignee: '' });

  // Claims ("I'm working on this"): this PC's own file, renewable, expiring.
  assert.deepEqual(await store.listClaims(id), [], 'no claims yet');
  let claims = await store.setClaims(id, ['f:Audio/theme_v2.wav', 'x:none'], 60);
  assert.equal(claims.length, 2);
  assert.ok(claims.every((c) => c.mine && c.by === store.userName()), 'claims are mine, under my name');
  const firstSince = claims[0].since;
  const claimFile = path.join(proj, '.vgbuilder', 'claims', store.claimFileName());
  assert.ok(fs.existsSync(claimFile), 'claims live in their own file, not in project.json');
  assert.ok(!fs.readFileSync(path.join(proj, '.vgbuilder', 'project.json'), 'utf8').includes('claims'), 'project data untouched');
  await new Promise((r) => setTimeout(r, 5));
  claims = await store.setClaims(id, ['f:Audio/theme_v2.wav'], 240);
  const renewed = claims.find((c) => c.ref === 'f:Audio/theme_v2.wav');
  assert.equal(renewed.since, firstSince, 'renewing keeps the start time');
  assert.ok(Date.parse(renewed.until) - Date.now() > 3.9 * 3600e3, 'and moves the end');
  claims = await store.setClaims(id, ['x:none'], 0);
  assert.deepEqual(claims.map((c) => c.ref), ['f:Audio/theme_v2.wav'], 'released');
  claims = await store.setClaims(id, ['f:a.png'], 99999999);
  assert.ok(Date.parse(claims.find((c) => c.ref === 'f:a.png').until) - Date.now() <= 7 * 864e5 + 1000, 'capped at a week');
  // Expired claims drop out, and someone else's file shows up under their name.
  const other = { by: 'Alex', pc: 'PC-2', claims: {
    'f:Audio/theme_v2.wav': { since: new Date().toISOString(), until: new Date(Date.now() + 60e3).toISOString() },
    'f:old.png': { since: '2020-01-01T00:00:00Z', until: '2020-01-02T00:00:00Z' } } };
  fs.writeFileSync(path.join(path.dirname(claimFile), 'PC-2-alex.json'), JSON.stringify(other));
  fs.writeFileSync(path.join(path.dirname(claimFile), 'broken.json'), '{ not json');
  claims = await store.listClaims(id);
  assert.ok(claims.some((c) => c.by === 'Alex' && !c.mine && c.ref === 'f:Audio/theme_v2.wav'), 'other people\'s claims listed');
  assert.ok(!claims.some((c) => c.ref === 'f:old.png'), 'expired claims dropped');
  await store.setClaims(id, ['f:Audio/theme_v2.wav', 'f:a.png'], 0);
  fs.rmSync(path.dirname(claimFile), { recursive: true, force: true });

  // Undo of a batch edit restores only the fields the batch changed.
  m = await store.getProject(id);
  const ext = m.external[0];
  const snapOf = (meta, rels, fields) => ({
    fields,
    assets: Object.fromEntries(rels.map((r) => [r, meta.assets[r] ? JSON.parse(JSON.stringify(meta.assets[r])) : null])),
    external: { [ext.id]: JSON.parse(JSON.stringify(ext)) },
  });
  const batch = ['Art/Concepts/hero.png', 'Audio/theme_v2.wav', 'Content/Props/barrel.fbx'];
  const before = JSON.parse(JSON.stringify(m.assets));
  let snap = snapOf(m, batch, ['status']);
  await store.updateAssets(id, batch, { status: 'approved' });
  await store.upsertExternal(id, { ...ext, status: 'approved' });
  await store.updateAssets(id, ['Art/Concepts/hero.png'], { notes: 'written after the batch' }); // unrelated later edit
  m = await store.restoreAssets(id, snap, 'Undid: Set status');
  assert.equal(m.assets['Art/Concepts/hero.png'].status, before['Art/Concepts/hero.png'].status, 'status restored');
  assert.equal(m.assets['Art/Concepts/hero.png'].notes, 'written after the batch', 'later edit to another field kept');
  assert.equal(m.assets['Content/Props/barrel.fbx'], undefined, 'metadata created by the batch removed again');
  assert.equal(m.external[0].status, undefined, 'external asset restored');
  assert.equal(m.activity[0].text, 'Undid: Set status');
  snap = snapOf(m, batch, ['tags']);
  await store.updateAssets(id, batch, { removeTags: ['hero'] });
  m = await store.restoreAssets(id, snap, 'Undid: Removed #hero');
  assert.deepEqual(m.assets['Art/Concepts/hero.png'].tags, ['hero', 'concept'], 'tags back in their order');
  assert.deepEqual(m.assets['Audio/theme_v2.wav'].tags, ['hero']);
  assert.throws(() => store.restoreAssets(id, { fields: ['name'] }), /Nothing to undo/, 'only asset fields can be restored');

  // Custom fields: definitions, merged values, per-field undo, removal.
  m = await store.setFields(id, [
    { id: 'who', name: 'Assigned to', type: 'text' },
    { id: 'plat', name: 'Platform', type: 'choice', options: ['PC', 'Switch', '', 'PC'] },
    { name: '  ', type: 'bogus' },
  ]);
  assert.deepEqual(m.fields.map((f) => [f.name, f.type]), [['Assigned to', 'text'], ['Platform', 'choice'], ['Untitled field', 'text']], 'definitions cleaned');
  assert.deepEqual(m.fields[1].options, ['PC', 'Switch'], 'options de-duplicated, blanks dropped');
  assert.match(m.fields[2].id, /^f[0-9a-f]{8}$/, 'a field without an id gets a generated one, not "undefined"');
  const hero = 'Art/Concepts/hero.png';
  await store.updateAssets(id, [hero], { custom: { who: 'Sam', plat: 'PC', 'bad key!': 'x' } });
  m = await store.updateAssets(id, [hero, 'Audio/theme_v2.wav'], { custom: { plat: 'Switch' } });
  assert.deepEqual(m.assets[hero].custom, { who: 'Sam', plat: 'Switch' }, 'one field changed, the other kept, bad key dropped');
  snap = { fields: ['custom.plat'], assets: { [hero]: { custom: { who: 'Sam', plat: 'PC' } }, 'Audio/theme_v2.wav': { tags: ['hero'] } } };
  await store.updateAssets(id, [hero], { custom: { who: 'Alex' } }); // a later edit to another field
  m = await store.restoreAssets(id, snap, 'Undid: Set Platform');
  assert.deepEqual(m.assets[hero].custom, { who: 'Alex', plat: 'PC' }, 'undo restores only that field');
  assert.equal(m.assets['Audio/theme_v2.wav'].custom, undefined, 'value the batch added is removed');
  m = await store.updateAssets(id, [hero], { custom: { who: '' } });
  assert.deepEqual(m.assets[hero].custom, { plat: 'PC' }, 'empty value clears');
  await store.upsertExternal(id, { ...m.external[0], custom: { plat: 'PC' } });
  m = await store.setFields(id, m.fields.filter((f) => f.id !== 'plat'));
  assert.equal(m.assets[hero].custom, undefined, 'removing a field deletes its values');
  assert.equal(m.external[0].custom, undefined, '...on external assets too');
  assert.match(m.activity[0].text, /Removed custom field "Platform"/);

  // Activity records who changed what, and which assets it was about.
  await store.setPrefs({ userName: 'Sam' });
  m = await store.updateAssets(id, [hero], { status: 'review' });
  let e = m.activity[0];
  assert.equal(e.by, 'Sam');
  assert.deepEqual(e.assets, [`f:${hero}`]);
  assert.deepEqual(e.changes, [{ f: 'status', from: 'wip', to: 'review' }]);
  m = await store.updateAssets(id, [hero], { notes: 'secret draft text', author: 'R. Okafor' });
  e = m.activity[0];
  assert.deepEqual(e.changes.map((c) => c.f), ['status', 'author', 'notes'], 'quick edits to one asset merge into one entry');
  assert.ok(!JSON.stringify(e).includes('secret draft text'), 'notes text is not copied into the log');
  const n = m.activity.length;
  m = await store.updateAssets(id, [hero], { status: 'wip', author: '' });
  assert.deepEqual(m.activity[0].changes, [{ f: 'notes' }], 'changes reverted within the merge window drop out');
  assert.equal(m.activity.length, n);
  m = await store.updateAssets(id, [hero, 'Audio/theme_v2.wav'], { status: 'final' }, { note: 'Set status to Final on 3 assets', extraRefs: [`x:${m.external[0].id}`] });
  e = m.activity[0];
  assert.equal(e.text, 'Set status to Final on 3 assets');
  assert.equal(e.assets.length, 3);
  assert.equal(e.changes, undefined, 'batch entries describe the batch, not each asset');
  const extId = m.external[0].id;
  m = await store.upsertExternal(id, { ...m.external[0], status: 'final' }, { quiet: true });
  assert.equal(m.activity[0], e, 'a quiet external edit (part of a batch) adds no entry');
  m = await store.upsertExternal(id, { ...m.external[0], license: 'Royalty-free' });
  assert.deepEqual(m.activity[0].assets, [`x:${extId}`]);
  m = await store.recordScan(id, 99);
  assert.equal(m.activity[0].by, undefined, 'scans are the app, not a person');
  assert.equal(m.activity[0].sys, true);

  // Metadata persisted inside the project and re-linkable by a fresh store.
  const onDisk = JSON.parse(fs.readFileSync(path.join(proj, '.vgbuilder', 'project.json'), 'utf8'));
  assert.equal(onDisk.external[0].name, 'Forest Pack');
  const store2 = new Store(path.join(tmp, 'userdata2'));
  await store2.init();
  const id2 = await store2.addProject({ root: proj });
  assert.equal((await store2.getProject(id2)).name, 'My Game');

  // App preferences: defaults, validation, persistence.
  assert.deepEqual(store2.config.prefs, { theme: 'dark', zoom: 1, autoUpdate: true, userName: '', claudeWrite: true, explorerMenu: true });
  await store2.setPrefs({ theme: 'light', zoom: 1.25 });
  await store2.setPrefs({ theme: 'neon', zoom: 7 }); // invalid values are ignored
  assert.deepEqual(store2.config.prefs, { theme: 'light', zoom: 1.25, autoUpdate: true, userName: '', claudeWrite: true, explorerMenu: true });
  await store2.setPrefs({ zoom: 0.9 }); // a partial patch keeps the other settings
  assert.deepEqual(store2.config.prefs, { theme: 'light', zoom: 0.9, autoUpdate: true, userName: '', claudeWrite: true, explorerMenu: true });
  await store2.setPrefs({ autoUpdate: 'yes' }); // not a boolean: ignored
  assert.equal(store2.config.prefs.autoUpdate, true);
  await store2.setPrefs({ userName: `  ${'x'.repeat(80)}  ` }); // trimmed, capped at 60
  assert.equal(store2.config.prefs.userName.length, 60);
  await store2.setPrefs({ theme: 'system', zoom: 1.1, autoUpdate: false, userName: 'Sam', claudeWrite: true, explorerMenu: true });
  const store3 = new Store(path.join(tmp, 'userdata2'));
  await store3.init();
  assert.deepEqual(store3.config.prefs, { theme: 'system', zoom: 1.1, autoUpdate: false, userName: 'Sam', claudeWrite: true, explorerMenu: true });
  assert.equal(store3.userName(), 'Sam');

  // Moving a project folder: relink keeps the id, notes and history.
  {
    const mv = new Store(path.join(tmp, 'userdata-move'));
    await mv.init();
    const a = path.join(tmp, 'MoveA', 'Game');
    fs.mkdirSync(path.join(a, 'Art'), { recursive: true });
    fs.writeFileSync(path.join(a, 'Art', 'tree.png'), 'x');
    const mid = await mv.addProject({ root: a, name: 'Mover' });
    await mv.updateAssets(mid, ['Art/tree.png'], { status: 'final', addTags: ['forest'] });
    const b = path.join(tmp, 'MoveB', 'Game');
    fs.mkdirSync(path.dirname(b), { recursive: true });
    fs.renameSync(a, b); // the user moves the folder
    await assert.rejects(mv.getProject(mid), /not found/i);
    assert.equal((await mv.listProjects()).find((p) => p.id === mid).available, false);
    assert.deepEqual(await mv.findMovedFolder(mid), [path.resolve(b)]); // found beside the old parent folder
    assert.equal((await mv.folderMatch(mid, b)).match, 'same');
    await mv.relocateProject(mid, b);
    const moved = await mv.getProject(mid);
    assert.equal(mv.rootOf(mid), path.resolve(b));
    assert.equal(moved.assets['Art/tree.png'].status, 'final');
    assert.deepEqual(moved.assets['Art/tree.png'].tags, ['forest']);
    assert.ok(moved.activity.some((e) => /Project folder moved/.test(e.text)));
    // The setting survives a restart.
    const mv2 = new Store(path.join(tmp, 'userdata-move'));
    await mv2.init();
    assert.equal(mv2.rootOf(mid), path.resolve(b));
    // Re-adding a moved folder through "Add project" relinks the same entry.
    const c = path.join(tmp, 'MoveC', 'Game');
    fs.mkdirSync(path.dirname(c), { recursive: true });
    fs.renameSync(b, c);
    assert.equal(await mv2.addProject({ root: c }), mid);
    assert.equal(mv2.config.projects.length, 1);
    assert.equal((await mv2.getProject(mid)).assets['Art/tree.png'].status, 'final');
    // Refused: another project's folder, an empty folder without consent, a missing folder.
    const other = path.join(tmp, 'OtherGame');
    fs.mkdirSync(other);
    const oid = await mv2.addProject({ root: other, name: 'Other' });
    await assert.rejects(mv2.relocateProject(mid, other), /already another project/);
    await mv2.removeProject(oid);
    await assert.rejects(mv2.relocateProject(mid, other), /different project/);
    const empty = path.join(tmp, 'EmptyGame');
    fs.mkdirSync(empty);
    await assert.rejects(mv2.relocateProject(mid, empty), /no VG Builder data/);
    await assert.rejects(mv2.relocateProject(mid, path.join(tmp, 'nope')), /existing folder/);
    // Change folder while the old one is still there: its data is copied over.
    await mv2.relocateProject(mid, empty, { allowEmpty: true });
    assert.ok(fs.existsSync(path.join(empty, '.vgbuilder', 'project.json')));
    assert.equal((await mv2.getProject(mid)).assets['Art/tree.png'].status, 'final');
  }

  // Conflict copies: list, compare, restore (keeping the current one), delete.
  {
    const cs = new Store(path.join(tmp, 'userdata-conflicts'));
    await cs.init();
    const root = path.join(tmp, 'ConflictGame');
    fs.mkdirSync(root);
    const cid = await cs.addProject({ root, name: 'Conflicts' });
    await cs.getGdd(cid);
    await cs.saveGdd(cid, { title: 'Doc', sections: [{ title: 'Pitch', body: 'Current pitch' }, { title: 'Combat', body: 'Swords' }] });
    assert.deepEqual(await cs.listConflicts(cid), []);
    const name = 'gdd.conflict-OTHER-PC-2026-12-20_10-00-00.json';
    fs.writeFileSync(path.join(root, '.vgbuilder', name), JSON.stringify({ title: 'Doc', sections: [{ title: 'Pitch', body: 'Older pitch' }, { title: 'Story', body: 'Once' }] }));
    fs.writeFileSync(path.join(root, '.vgbuilder', 'notes.conflict-X-2026-12-20_10-00-00.json'), '{}'); // not a known file: ignored
    const list = await cs.listConflicts(cid);
    assert.equal(list.length, 1);
    assert.equal(list[0].kind, 'gdd');
    assert.equal(list[0].pc, 'OTHER-PC'); // PC names may contain dashes
    const cmp = await cs.compareConflict(cid, name);
    assert.equal(cmp.same, false);
    assert.ok(cmp.changed.includes('Only in the copy: Story'));
    assert.ok(cmp.changed.includes('Only in the current version: Combat'));
    assert.ok(cmp.changed.includes('Different text: Pitch'));
    await assert.rejects(cs.restoreConflict(cid, '../project.json'), /Not a conflict copy/);
    await assert.rejects(cs.compareConflict(cid, 'gdd.conflict-NOPE-2026-12-20_10-00-00.json'), /no longer there/);
    await cs.restoreConflict(cid, name);
    const now = await cs.getGdd(cid);
    assert.equal(now.sections[0].body, 'Older pitch');
    const after = await cs.listConflicts(cid);
    assert.equal(after.length, 1, 'the replaced version is kept as a new copy');
    assert.notEqual(after[0].name, name);
    assert.ok(fs.readFileSync(after[0].file, 'utf8').includes('Current pitch'));
    // Saving after a restore is not mistaken for a clash.
    const saved = await cs.saveGdd(cid, { ...now, sections: [...now.sections, { title: 'New', body: 'x' }] });
    assert.ok(!saved.conflict);
    assert.ok((await cs.getProject(cid)).activity.some((e) => /Restored the design doc from a conflict copy made on OTHER-PC/.test(e.text)));
    await cs.deleteConflict(cid, after[0].name);
    assert.deepEqual(await cs.listConflicts(cid), []);
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('smoke test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
