'use strict';
// The design doc's always-up-to-date Markdown copy.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gddToMarkdown, syncCopy, isForeignFile, hash, MARK } = require('../src/gddcopy');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vgb-copy-'));
  const file = path.join(tmp, 'docs', 'GDD.md'); // folder doesn't exist yet
  const doc1 = { title: 'Sky Raiders', sections: [{ title: 'Pitch', body: 'A shmup.\n\n\n' }, { title: '', body: '' }] };

  // Markdown shape
  const md = gddToMarkdown(doc1);
  assert.ok(md.startsWith(MARK + '\n\n# Sky Raiders\n\n## Pitch\n\nA shmup.\n\n## Untitled section'));
  assert.ok(md.endsWith('\n') && !md.endsWith('\n\n'), 'ends with one newline');

  // First write creates the folder and file
  let r = await syncCopy(file, doc1, '');
  assert.deepEqual([r.state, r.written], ['ok', true]);
  assert.equal(fs.readFileSync(file, 'utf8'), md);
  let last = r.hash;

  // Nothing changed: no write
  r = await syncCopy(file, doc1, last);
  assert.deepEqual([r.state, r.written], ['ok', false]);

  // The doc changed: rewritten
  const doc2 = { ...doc1, sections: [{ title: 'Pitch', body: 'A fast shmup.' }] };
  r = await syncCopy(file, doc2, last);
  assert.deepEqual([r.state, r.written], ['ok', true]);
  assert.match(fs.readFileSync(file, 'utf8'), /A fast shmup\./);
  last = r.hash;

  // Someone edited the file: paused, their edit kept
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + '\nMy own note.\n');
  const doc3 = { ...doc1, sections: [{ title: 'Pitch', body: 'Changed again.' }] };
  r = await syncCopy(file, doc3, last);
  assert.deepEqual([r.state, r.written], ['edited', false]);
  assert.match(fs.readFileSync(file, 'utf8'), /My own note\./);

  // Overwrite (force)
  r = await syncCopy(file, doc3, last, { force: true });
  assert.deepEqual([r.state, r.written], ['ok', true]);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /My own note/);

  // A teammate's copy (has the mark, this PC never wrote it): taken over
  const team = path.join(tmp, 'team.md');
  fs.writeFileSync(team, gddToMarkdown({ title: 'Old', sections: [] }));
  r = await syncCopy(team, doc2, '');
  assert.deepEqual([r.state, r.written], ['ok', true]);

  // Someone else's file without the mark: not taken over silently
  const foreign = path.join(tmp, 'notes.md');
  fs.writeFileSync(foreign, '# My Obsidian note\nKeep me.');
  assert.equal(await isForeignFile(foreign), true);
  assert.equal(await isForeignFile(team), false);
  assert.equal(await isForeignFile(path.join(tmp, 'missing.md')), false);
  r = await syncCopy(foreign, doc2, '');
  assert.equal(r.state, 'edited');
  assert.match(fs.readFileSync(foreign, 'utf8'), /Keep me/);

  // A file identical to the new text counts as up to date even with an unknown fingerprint
  r = await syncCopy(team, doc2, 'something-else');
  assert.deepEqual([r.state, r.written, r.hash], ['ok', false, hash(gddToMarkdown(doc2))]);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('design doc copy test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
