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

// ---- a scene's one list of dialogues and quests
{
  const old = cleanStory({ outline: [{ id: 's', level: 2, graph: 'q' }, { id: 't', level: 2, graph: 'deleted' }], graphs: [{ id: 'q', kind: 'quest' }, { id: 'g', scene: 's' }] });
  assert.deepEqual(old.outline.map((b) => [b.graphs, b.graph]), [[['q', 'g'], 'q'], [[], '']], 'the old single link and the one built from the script become one list');
  assert.deepEqual(cleanStory(old).outline, old.outline, 'the same after saving again');
  old.outline[0].graphs = [];
  old.graphs[1].scene = '';
  assert.deepEqual([cleanStory(old).outline[0].graphs, cleanStory(old).outline[0].graph], [[], ''], 'taking them out sticks');
}

// ---- a dialogue that follows its scene
{
  let ids = 0;
  const id = () => 'n' + ++ids;
  const C = (t) => L('character', t);
  const D = (t) => L('dialogue', t);
  const x = cleanStory({
    entries: [{ id: 'mira', type: 'character', name: 'Mira Vale' }],
    outline: [{ id: 's', level: 2, title: 'Docks', script: [L('heading', 'INT. DOCK'), C('MIRA VALE (V.O.)'), L('paren', 'low'), D('One.'), D('Two.'), C('GUARD'), D('Three.')] }],
  });
  const sc = x.outline[0];
  const g = S.buildLinkedGraph(x, sc, 'Docks', id);
  // The words along the plain path from the start.
  const path = () => { const o = []; let n = g.nodes.find((y) => y.type === 'start'); for (let i = 0; n && i < 50; i++) { if (n.type !== 'start') o.push(n.type === 'line' ? n.text : n.type); const e = g.edges.find((y) => y.from === n.id); n = e && g.nodes.find((y) => y.id === e.to); } return o.join(' '); };
  const box = (t) => g.nodes.find((n) => n.text === t);
  const link = (a, b, label = '') => g.edges.push({ id: id(), from: a.id, to: b.id, label, cond: '' });
  const sync = () => S.syncGraph(x, g, id);
  assert.deepEqual(sc.graphs, [g.id]);
  assert.equal(path(), 'One. Two. Three. end');
  assert.deepEqual([box('One.').speaker, box('One.').who, box('Three.').speaker, box('Three.').who], ['mira', '', '', 'Guard']);
  assert.equal(sync(), false, 'nothing to do twice');

  // Edited, added and removed lines; the boxes stay the same boxes.
  const two = box('Two.').id;
  sc.script[4].text = 'Two, changed.';
  sc.script.splice(5, 0, D('Two and a half.'));
  assert.equal(sync(), true);
  assert.equal(path(), 'One. Two, changed. Two and a half. Three. end');
  assert.equal(box('Two, changed.').id, two);
  sc.script.splice(3, 1);
  sync();
  assert.equal(path(), 'Two, changed. Two and a half. Three. end');
  assert.equal(new Set(g.nodes.map((n) => n.x + ',' + n.y)).size, g.nodes.length, 'no box on top of another');

  // A choice made by hand survives edits, and new lines go before it.
  const choice = { id: 'c', type: 'choice', speaker: '', who: '', text: '', x: 900, y: 600 };
  g.nodes.push(choice);
  const end = g.nodes.find((n) => n.type === 'end');
  g.edges = g.edges.filter((e) => e.from !== two);
  link(box('Two, changed.'), choice);
  link(choice, box('Two and a half.'), 'Ask');
  link(choice, end, 'Leave');
  const at = { x: box('Two, changed.').x, y: box('Two, changed.').y };
  sc.script[3].text = 'Two again.';
  sc.script.splice(4, 0, D('Well?'));
  sync();
  assert.deepEqual(g.edges.filter((e) => e.from === 'c').map((e) => e.label), ['Ask', 'Leave']);
  assert.deepEqual(g.edges.filter((e) => e.to === 'c').map((e) => e.from), [box('Well?').id]);
  assert.deepEqual({ x: box('Two again.').x, y: box('Two again.').y }, at, 'nothing moves once it is arranged by hand');

  // Removing the first line of an option keeps the option.
  sc.script.splice(sc.script.findIndex((l) => l.text === 'Two and a half.'), 1);
  sync();
  assert.equal(g.edges.find((e) => e.label === 'Ask').to, box('Three.').id);

  // A line with branches stays when it leaves the script, and comes back with undo.
  link(box('Well?'), end, 'Interrupt');
  const well = box('Well?').id;
  const was = sc.script.splice(4, 1);
  sync();
  assert.deepEqual([box('Well?').gone, box('Well?').src], [true, undefined]);
  assert.equal(cleanStory(x).graphs[0].nodes.find((n) => n.id === well).gone, true, 'saved');
  assert.equal(sync(), false);
  sc.script.splice(4, 0, ...was);
  sync();
  assert.deepEqual([box('Well?').id, box('Well?').gone, box('Well?').src, g.edges.filter((e) => e.from === well).length], [well, undefined, true, 2]);

  // Someone new in the bible is matched; saving keeps the link; deleting the scene ends it.
  x.entries.push({ id: 'gd', type: 'character', name: 'Guard', summary: '' });
  sync();
  assert.deepEqual([box('Three.').speaker, box('Three.').who], ['gd', '']);
  const y = cleanStory(x);
  assert.equal(S.syncGraph(y, y.graphs[0], id), false, 'the same after saving and loading');
  assert.equal(S.linkedGraph(y, y.outline[0]), y.graphs[0]);
  const edges = g.edges.map((e) => [e.from, e.to]).flat();
  assert.ok(edges.every((e) => g.nodes.some((n) => n.id === e)), 'every arrow has both ends');
  sc.script = [];
  sync();
  assert.ok(!g.nodes.some((n) => n.src));
  x.outline = [];
  assert.equal(sync(), true);
  assert.ok(!g.scene && !g.nodes.some((n) => n.src || n.gone));

  // A quest already chosen for the scene stays, and a long scene is quick.
  const long = { entries: [], graphs: [{ id: 'q', name: 'Quest', kind: 'quest', nodes: [], edges: [] }], outline: [{ id: 's', level: 2, graphs: ['q'], script: [C('A'), ...Array.from({ length: 1400 }, (_, i) => D('Line ' + i))] }] };
  const lg = S.buildLinkedGraph(long, long.outline[0], '', id);
  assert.deepEqual(long.outline[0].graphs, ['q', lg.id]);
  long.outline[0].script.reverse();
  long.outline[0].script.unshift(C('B'));
  const t = Date.now();
  S.syncGraph(long, lg, id);
  assert.ok(Date.now() - t < 5000, 'took ' + (Date.now() - t) + ' ms');
  assert.equal(lg.nodes.filter((n) => n.src).length, 1400);
}

console.log('script: ok');
