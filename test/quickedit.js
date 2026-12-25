'use strict';
// "Edit with VG Builder": opening a folder / gdd.json / Markdown note on its
// own, saving back losslessly, noticing updates made elsewhere, and the
// Explorer right-click entries.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const q = require('../src/quickedit');
const shellMenu = require('../src/shellmenu');
const { MARK } = require('../src/gddcopy');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vgb-quick-'));
  const write = (rel, text) => {
    const p = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
    return p;
  };
  const read = (p) => fs.readFileSync(p, 'utf8');

  // ---- targets
  fs.mkdirSync(path.join(tmp, 'Sky Raiders'));
  let t = await q.resolveTarget(path.join(tmp, 'Sky Raiders'));
  assert.deepEqual([t.kind, t.name, t.file], ['json', 'Sky Raiders', path.join(tmp, 'Sky Raiders', '.vgbuilder', 'gdd.json')]);
  const gddJson = write('Star Courier/.vgbuilder/gdd.json', JSON.stringify({ title: 'Star Courier', sections: [{ id: 'a', title: 'Pitch', body: 'Deliver.' }] }));
  t = await q.resolveTarget(gddJson);
  assert.deepEqual([t.kind, t.name, t.folder], ['json', 'Star Courier', path.join(tmp, 'Star Courier')], 'gdd.json in .vgbuilder is named after its project');
  await assert.rejects(q.resolveTarget(path.join(tmp, 'nope')), /doesn't exist/);
  await assert.rejects(q.resolveTarget(write('art.png', 'x')), /Choose a project folder/);

  // ---- a folder with no design doc: opens empty, the first save creates it
  t = await q.resolveTarget(path.join(tmp, 'Sky Raiders'));
  let o = await q.openDoc(t);
  assert.equal(o.doc, null);
  let r = await q.saveDoc(t, { title: 'Sky Raiders', sections: [{ id: 's1', title: 'Pitch', body: 'A shmup.' }] }, o.meta, o.baseHash);
  assert.equal(r.changed, false);
  const saved = JSON.parse(read(t.file));
  assert.equal(saved.sections[0].body, 'A shmup.');
  assert.ok(saved.updatedAt, 'stamped');

  // ---- updated elsewhere: nothing written until the user chooses
  o = await q.openDoc(t);
  fs.writeFileSync(t.file, JSON.stringify({ title: 'Sky Raiders', sections: [{ id: 's1', title: 'Pitch', body: 'Edited in the app.' }] }, null, 2));
  assert.equal((await q.checkDoc(t, o.baseHash)).changed, true);
  const mine = { title: 'Sky Raiders', sections: [{ id: 's1', title: 'Pitch', body: 'Mine.' }] };
  r = await q.saveDoc(t, mine, o.meta, o.baseHash);
  assert.equal(r.changed, true);
  assert.match(read(t.file), /Edited in the app/, 'the newer version is untouched');
  // "Use newer version": reopen
  o = await q.openDoc(t);
  assert.equal(o.doc.sections[0].body, 'Edited in the app.');
  assert.equal((await q.checkDoc(t, o.baseHash)).changed, false);
  // "Keep my version": force
  fs.writeFileSync(t.file, JSON.stringify({ title: 'x', sections: [] }));
  r = await q.saveDoc(t, mine, o.meta, o.baseHash, { force: true });
  assert.equal(r.changed, false);
  assert.equal(JSON.parse(read(t.file)).sections[0].body, 'Mine.');
  assert.equal((await q.checkDoc(t, r.hash)).changed, false, 'the new hash matches what was written');

  // A file that isn't a design doc
  const notGdd = write('other/.vgbuilder/gdd.json', '{"name": 1}');
  await assert.rejects(q.openDoc(await q.resolveTarget(notGdd)), /isn't a VG Builder design doc/);
  write('bad/.vgbuilder/gdd.json', '{oops');
  await assert.rejects(q.openDoc(await q.resolveTarget(path.join(tmp, 'bad'))), /isn't valid JSON/);

  // ---- Markdown: an unchanged note is written back byte for byte
  const note = [
    '---',
    'tags: [gdd]',
    'aliases: ["Sky GDD"]',
    '---',
    '',
    '# Sky Raiders',
    '',
    'Intro text before any section, with a [[Link]] and ==highlight==.',
    '',
    '## Pitch',
    '',
    'A fast shmup.',
    '',
    '### Hooks',
    '',
    '- Dash',
    '- [ ] Boss',
    '',
    '## Tech',
    '',
    '```gdscript',
    '# not a heading',
    'func _ready(): pass',
    '```',
    '',
    '> [!note] Callout stays as written',
    '',
  ].join('\n');
  const mdFile = write('vault/Sky Raiders GDD.md', note);
  t = await q.resolveTarget(mdFile);
  assert.deepEqual([t.kind, t.name], ['md', 'Sky Raiders GDD']);
  o = await q.openDoc(t);
  assert.equal(o.doc.title, 'Sky Raiders');
  assert.deepEqual(o.doc.sections.map((s) => [s.title, !!s.noHeading]), [['', true], ['Pitch', false], ['Tech', false]]);
  assert.match(o.doc.sections[1].body, /### Hooks/, 'sub-headings stay inside their section');
  assert.match(o.doc.sections[2].body, /# not a heading/, 'a # line in code is not a heading');
  assert.equal(q.serializeMarkdownDoc(o.doc, o.meta), note, 'lossless round trip');
  assert.equal(o.projectDoc, null);

  // Editing one section changes only that section
  o.doc.sections[1].body = o.doc.sections[1].body.replace('A fast shmup.', 'A very fast shmup.');
  r = await q.saveDoc(t, o.doc, o.meta, o.baseHash);
  assert.equal(read(mdFile), note.replace('A fast shmup.', 'A very fast shmup.'));
  // Giving the intro a title turns it into a section heading; new sections use the note's level
  o = await q.openDoc(t);
  o.doc.sections[0].title = 'Intro';
  o.doc.sections.push({ id: 'n', title: 'Scope', body: '- [ ] Demo' });
  await q.saveDoc(t, o.doc, o.meta, o.baseHash);
  const after = read(mdFile);
  assert.match(after, /# Sky Raiders\n\n## Intro\n\nIntro text/);
  assert.ok(after.endsWith('## Scope\n\n- [ ] Demo\n'));
  assert.ok(after.startsWith('---\ntags: [gdd]'), 'properties kept');

  // A note without a "# Title" line keeps having none; its top headings may be ###
  const plain = 'Some notes.\n\n### Combat\n\nHit things.\n\n#### Combos\n\nA, B.\n\n### Movement\n\nRun.\n';
  const plainFile = write('vault/Design notes.md', plain);
  t = await q.resolveTarget(plainFile);
  o = await q.openDoc(t);
  assert.deepEqual([o.meta.titleLine, o.meta.level, o.doc.title], [false, 3, 'Design notes']);
  assert.equal(q.serializeMarkdownDoc(o.doc, o.meta), plain);
  o.doc.sections.push({ id: 'z', title: 'Audio', body: 'Loud.' });
  await q.saveDoc(t, o.doc, o.meta, o.baseHash);
  assert.equal(read(plainFile), plain + '\n### Audio\n\nLoud.\n');
  // Windows line endings and a byte order mark are read fine
  const crlf = write('vault/crlf.md', '\uFEFF# T\r\n\r\n## A\r\n\r\nx\r\n');
  o = await q.openDoc(await q.resolveTarget(crlf));
  assert.deepEqual(o.doc.sections.map((s) => [s.title, s.body]), [['A', 'x']]);

  // Markdown updated elsewhere: same protection as JSON
  t = await q.resolveTarget(plainFile);
  o = await q.openDoc(t);
  fs.appendFileSync(plainFile, '\nAdded in Obsidian.\n');
  r = await q.saveDoc(t, o.doc, o.meta, o.baseHash);
  assert.equal(r.changed, true);
  assert.match(read(plainFile), /Added in Obsidian/);

  // ---- VG Builder's own Markdown copy points back at the project's design doc
  const copy = write('Star Courier/docs/GDD.md', `${MARK}\n\n# Star Courier\n\n## Pitch\n\nDeliver.\n`);
  o = await q.openDoc(await q.resolveTarget(copy));
  assert.equal(o.projectDoc, path.join(tmp, 'Star Courier', '.vgbuilder', 'gdd.json'));
  assert.ok(q.serializeMarkdownDoc(o.doc, o.meta).startsWith(MARK), 'the marker line is kept');

  // ---- another store (the app's, for shared-folder projects) can do the reading and writing
  let stored = JSON.stringify({ title: 'S', sections: [{ id: 'x', title: 'A', body: 'one' }] });
  const io = { read: async () => stored, write: async (text) => { stored = text; } };
  t = await q.resolveTarget(gddJson);
  o = await q.openDoc(t, io);
  assert.equal(o.doc.sections[0].body, 'one');
  o.doc.sections[0].body = 'two';
  r = await q.saveDoc(t, o.doc, o.meta, o.baseHash, { io });
  assert.equal(JSON.parse(stored).sections[0].body, 'two');
  assert.match(read(gddJson), /Deliver/, 'the file itself was not touched');

  fs.rmSync(tmp, { recursive: true, force: true });

  // ---- Explorer entries
  const exe = 'C:\\Users\\Someone\\AppData\\Local\\Programs\\VG Builder\\VG Builder.exe';
  const list = shellMenu.entries(exe);
  assert.deepEqual(list.map((e) => e.key.split('\\shell\\')[0]), ['Directory', 'Directory\\Background', 'SystemFileAssociations\\.json', 'SystemFileAssociations\\.md', 'SystemFileAssociations\\.markdown']);
  assert.equal(list[0].command, `"${exe}" --gdd "%1"`);
  assert.equal(list[1].command, `"${exe}" --gdd "%V"`);
  assert.equal(list[2].appliesTo, 'System.FileName:="gdd.json"');
  assert.equal(list[0].icon, '"C:\\Users\\Someone\\AppData\\Local\\Programs\\VG Builder\\resources\\app\\src\\assets\\icon.ico"');
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'src', 'assets', 'icon.ico')), 'the icon ships with the app');
  if (process.platform === 'win32') {
    // Written under a throwaway key, read back, removed.
    const root = 'HKCU\\Software\\VGBuilderTest\\Classes';
    try {
      await shellMenu.register(exe, root);
      const out = execFileSync('reg', ['query', `${root}\\Directory\\shell\\${shellMenu.VERB}`, '/s'], { encoding: 'utf8' });
      assert.match(out, /Edit design doc with VG Builder/);
      assert.ok(out.includes(`"${exe}" --gdd "%1"`), 'command stored with its quotes intact: ' + out);
      const json = execFileSync('reg', ['query', `${root}\\SystemFileAssociations\\.json\\shell\\${shellMenu.VERB}`, '/v', 'AppliesTo'], { encoding: 'utf8' });
      assert.ok(json.includes('System.FileName:="gdd.json"'), json);
      await shellMenu.unregister(root);
      assert.throws(() => execFileSync('reg', ['query', `${root}\\Directory\\shell\\${shellMenu.VERB}`], { stdio: 'ignore' }), 'removed');
    } finally {
      try { execFileSync('reg', ['delete', 'HKCU\\Software\\VGBuilderTest', '/f'], { stdio: 'ignore' }); } catch { /* already gone */ }
    }
  }

  console.log('quickedit: all checks passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
