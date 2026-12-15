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
  assert.deepEqual(store2.config.prefs, { theme: 'dark', zoom: 1, autoUpdate: true, userName: '' });
  await store2.setPrefs({ theme: 'light', zoom: 1.25 });
  await store2.setPrefs({ theme: 'neon', zoom: 7 }); // invalid values are ignored
  assert.deepEqual(store2.config.prefs, { theme: 'light', zoom: 1.25, autoUpdate: true, userName: '' });
  await store2.setPrefs({ zoom: 0.9 }); // a partial patch keeps the other settings
  assert.deepEqual(store2.config.prefs, { theme: 'light', zoom: 0.9, autoUpdate: true, userName: '' });
  await store2.setPrefs({ autoUpdate: 'yes' }); // not a boolean: ignored
  assert.equal(store2.config.prefs.autoUpdate, true);
  await store2.setPrefs({ userName: `  ${'x'.repeat(80)}  ` }); // trimmed, capped at 60
  assert.equal(store2.config.prefs.userName.length, 60);
  await store2.setPrefs({ theme: 'system', zoom: 1.1, autoUpdate: false, userName: 'Sam' });
  const store3 = new Store(path.join(tmp, 'userdata2'));
  await store3.init();
  assert.deepEqual(store3.config.prefs, { theme: 'system', zoom: 1.1, autoUpdate: false, userName: 'Sam' });
  assert.equal(store3.userName(), 'Sam');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('smoke test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
