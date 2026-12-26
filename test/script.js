'use strict';
// The script format: Fountain out and in, and the story bible links.
const assert = require('node:assert/strict');
const S = require('../src/renderer/script');
const { cleanStory } = require('../src/store');

const L = (t, text) => ({ t, text });
const scene = [
  L('heading', 'int. Port Halcyon - night'),
  L('action', 'Rain on the docks.'),
  L('action', 'EXT. is written on the crate.'),
  L('action', '...and a light goes out.'),
  L('character', 'Mira Vale (V.O.)'),
  L('paren', 'quietly'),
  L('dialogue', 'You came.'),
  L('dialogue', 'I THOUGHT YOU WERE GONE.'),
  L('character', '千代'),
  L('dialogue', 'はい'),
  L('character', 'KIT'),
  L('action', 'Kit says nothing.'),
  L('transition', 'fade to black.'),
  L('transition', 'cut to:'),
  L('heading', 'The dream'),
];
const text = S.scriptToFountain(scene);
assert.match(text, /^INT\. PORT HALCYON - NIGHT\n\nRain on the docks\.\n\n!EXT\. is/);
assert.match(text, /\n\nMIRA VALE \(V\.O\.\)\n\(quietly\)\nYou came\.\nI THOUGHT YOU WERE GONE\.\n\n@千代\nはい\n\n@KIT\n\nKit says nothing\.\n\n> FADE TO BLACK\.\n\nCUT TO:\n\n\.THE DREAM$/);

// Back in: the same lines (names and headings in capitals).
const caps = new Set(['heading', 'character', 'transition']);
assert.deepEqual(S.fountainToScript(text), scene.map((l) => L(l.t, caps.has(l.t) ? l.text.toUpperCase() : l.text)));
assert.equal(S.scriptToFountain([L('action', ' '), L('character', '')]), '', 'empty lines are left out');
assert.deepEqual(S.fountainToScript('Just a line.\r\nAnd another.'), [L('action', 'Just a line.'), L('action', 'And another.')]);

// Saved and loaded: the script stays with its scene, and is cleaned.
const d = cleanStory({
  entries: [{ id: 'm', type: 'character', name: 'Mira Vale' }, { id: 'p', type: 'location', name: 'Port Halcyon' }],
  outline: [{ id: 'a', level: 0, title: 'Setup' }, { id: 's', level: 2, title: 'Docks', script: [...scene, { t: 'bogus', text: 'two\nrows' }] }, { id: 'e', level: 2, title: 'Empty' }],
});
assert.deepEqual(d.outline[1].script[scene.length], L('action', 'two rows'));
assert.deepEqual(d.outline[2].script, []);

// A character's lines, and a new name for them.
assert.deepEqual(S.scriptLinesOf(d, d.entries[0]).map((x) => x.text), ['You came.', 'I THOUGHT YOU WERE GONE.']);
d.entries[0].name = 'Mira Stone';
assert.equal(S.renameInScripts(d, d.entries[0], 'mira vale'), 1);
assert.equal(d.outline[1].script[4].text, 'Mira Stone (V.O.)');
d.entries[1].name = 'Port Calder';
assert.equal(S.renameInScripts(d, d.entries[1], 'Port Halcyon'), 1);
assert.equal(d.outline[1].script[0].text, 'int. Port Calder - night');
d.entries.push({ id: 'm2', type: 'character', name: 'Mira Stone' });
d.entries[0].name = 'Mira';
assert.equal(S.renameInScripts(d, d.entries[0], 'Mira Stone'), 0, 'a name two characters share is left alone');

// The whole script, in play order.
const doc = S.scriptDocument('Sky Raiders', d, ['Act 1: Setup', 'Scene 1.1: Docks', 'Scene 1.2: Empty']);
assert.match(doc, /^Title: Sky Raiders\nDraft date: .+\n\n# Act 1: Setup\n\n### Scene 1\.1: Docks\n\nINT\. PORT CALDER - NIGHT\n/);
assert.ok(!doc.includes('Empty'), 'unwritten scenes are left out');
d.outline[1].script = [L('action', 'No heading.')];
assert.match(S.scriptDocument('X', d, ['a', 'b', 'c']), /### b\n\n\.DOCKS\n\nNo heading\./);

console.log('script: ok');
