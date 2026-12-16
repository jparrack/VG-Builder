'use strict';
// Obsidian import: conversion, splitting and vault ordering, without Electron.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { convertBody, splitFrontmatter, splitIntoSections, importFiles, importFolder, newStats } = require('../src/obsidian');

(async () => {
  // --- inline conversions
  const st = newStats();
  const out = convertBody([
    'See [[Combat]] and [[Combat#Parry|parrying]], or [[Enemies#Drones]] and [[#Scope]].',
    '![[hero_idle.png]] and ![[Lore note]] and ![alt text](art/ship.png) and ![web](https://x.io/a.png)',
    '> [!tip]+ Keep it short',
    '> Players skim.',
    'A ==key idea== here. %%hidden note%% visible',
    '%%',
    'a multi-line',
    'comment',
    '%%',
    '`[[not a link]]` stays',
    '```gdscript',
    'var x = "[[also not]] ==no=="',
    '```',
  ].join('\n'), st);
  assert.match(out, /See Combat and parrying, or Enemies › Drones and Scope\./);
  assert.match(out, /\*\(image: hero_idle\.png\)\* and \*\(embedded note: Lore note\)\* and \*\(image: alt text\)\* and !\[web\]\(https:\/\/x\.io\/a\.png\)/);
  assert.match(out, /^> \*\*Tip: Keep it short\*\*$/m);
  assert.match(out, /A \*\*key idea\*\* here\.  visible/);
  assert.doesNotMatch(out, /hidden note|multi-line|comment/);
  assert.match(out, /`\[\[not a link\]\]` stays/, 'inline code untouched');
  assert.match(out, /var x = "\[\[also not\]\] ==no=="/, 'code block untouched');
  assert.deepEqual([st.images, st.embeds, st.callouts, st.comments], [2, 1, 1, 2]);

  // --- properties
  const fm = splitFrontmatter('---\ntitle: "Sky Raiders GDD"\ntags: [gdd]\n---\n# Hello\nBody');
  assert.equal(fm.props.title, 'Sky Raiders GDD');
  assert.equal(fm.body, '# Hello\nBody');
  assert.equal(splitFrontmatter('No props here').body, 'No props here');

  // --- one note split at its headings; a lone H1 becomes the title
  let s = splitIntoSections('# Sky Raiders\nIntro line.\n\n## Pitch\nFast.\n### Hook\nBoss rush.\n\n## Core loop\nShoot, dodge.', 'file');
  assert.equal(s.title, 'Sky Raiders');
  assert.deepEqual(s.sections.map((x) => x.title), ['Introduction', 'Pitch', 'Core loop']);
  assert.equal(s.sections[1].body, 'Fast.\n## Hook\nBoss rush.', 'sub-headings move up one level');
  s = splitIntoSections('Just text, no headings.', 'Notes');
  assert.deepEqual(s.sections, [{ title: 'Notes', body: 'Just text, no headings.' }]);
  s = splitIntoSections('```\n# not a heading\n```\n## Real\nx', 'f');
  assert.deepEqual(s.sections.map((x) => x.title), ['Introduction', 'Real'], 'headings inside code are ignored');

  // --- a vault: index note orders the sections; .obsidian is skipped
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vgb-obs-'));
  const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, rel), text); };
  w('GDD.md', '# Sky Raiders: Game Design\nWhat this game is about, in short.\n\n- [[Pitch]]\n- [[Systems/Combat]]\n- [[Art direction]]\n');
  w('Pitch.md', '---\ntitle: The pitch\n---\nA vertical shooter. ![[cover.png]]');
  w('Systems/Combat.md', '# Combat\nParry with [[Systems/Shield|the shield]].');
  w('Art direction.md', 'Bright, chunky pixels.');
  w('Zz Extra.md', 'Leftover note.');
  w('Empty.md', '');
  w('.obsidian/workspace.md', 'should be skipped');
  const vault = await importFolder(tmp);
  assert.equal(vault.title, 'Sky Raiders: Game Design');
  assert.deepEqual(vault.sections.map((x) => x.title), ['Overview', 'The pitch', 'Combat', 'Art direction', 'Zz Extra']);
  assert.equal(vault.sections[0].body, 'What this game is about, in short.');
  assert.equal(vault.sections[2].body, 'Parry with the shield.');
  assert.ok(vault.warnings.some((x) => /1 image is shown as a placeholder/.test(x)));
  assert.equal(vault.notes, 6, 'six notes read (.obsidian skipped)');

  // --- an index note with any name is found by its links
  const v2 = fs.mkdtempSync(path.join(os.tmpdir(), 'vgb-obs2-'));
  fs.writeFileSync(path.join(v2, 'Sky Raiders GDD.md'), 'Intro.\n- [[B note]]\n- [[A note]]');
  fs.writeFileSync(path.join(v2, 'A note.md'), 'a');
  fs.writeFileSync(path.join(v2, 'B note.md'), 'b, see [[A note]]');
  const v2r = await importFolder(v2);
  assert.deepEqual(v2r.sections.map((x) => x.title), ['Overview', 'B note', 'A note'], 'ordered by the index note found by its links');
  fs.rmSync(v2, { recursive: true, force: true });

  // --- a single file
  const one = await importFiles([path.join(tmp, 'Pitch.md')]);
  assert.equal(one.title, 'The pitch');
  assert.equal(one.sections.length, 1);

  // --- limits
  fs.writeFileSync(path.join(tmp, 'Huge.md'), 'x'.repeat(2 * 1024 * 1024 + 1));
  await assert.rejects(importFiles([path.join(tmp, 'Huge.md')]), /larger than 2 MB/);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'vgb-obs-empty-'));
  await assert.rejects(importFolder(empty), /No Markdown/);

  fs.rmSync(tmp, { recursive: true, force: true });
  fs.rmSync(empty, { recursive: true, force: true });
  console.log('obsidian import test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
