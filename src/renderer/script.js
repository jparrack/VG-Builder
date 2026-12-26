'use strict';
/* global window, document, module */
// The Script part of the Story tab: each scene in the outline has a script
// page, kept with the scene in .vgbuilder/story.json as a list of lines:
//   scene.script = [{ t: 'heading' | 'action' | 'character' | 'paren' | 'dialogue' | 'transition', text }]
// Names are plain text, matched to the story bible without regard to case.
// The first half (format, no DOM) is also loaded by test/script.js.

// ----------------------------------------------------------------- format
const SCRIPT_TYPES = { heading: 'Heading', action: 'Action', character: 'Character', paren: 'Parenthetical', dialogue: 'Dialogue', transition: 'Transition' };
const HEADING_RE = /^(int\.?\/ext|ext\.?\/int|i\/e|int|ext|est)(\.\s*|\s+)/i;
const isCaps = (s) => /\p{Lu}/u.test(s) && s === s.toUpperCase();
const unwrapParen = (s) => { const m = /^\((.*)\)$/.exec(s.trim()); return m ? m[1].trim() : s.trim(); };
// "MIRA (V.O.)" and "Mira ^" are both Mira.
const speakerName = (text) => text.replace(/\^\s*$/, '').replace(/\s*\([^)]*\)?\s*$/, '').trim();
const sameScriptName = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

// "INT. Port Halcyon - NIGHT" -> { prefix: 'INT. ', place: 'Port Halcyon', time: 'NIGHT' }; time is null without a " - ".
function headingParts(text) {
  const m = HEADING_RE.exec(text);
  if (!m) return null;
  const rest = text.slice(m[0].length);
  const at = rest.lastIndexOf(' - ');
  return { prefix: m[0], place: at < 0 ? rest : rest.slice(0, at), time: at < 0 ? null : rest.slice(at + 3) };
}

// Fountain (fountain.io): plain text that screenwriting apps open. Lines that
// it would read as something else get its forcing mark (. @ ! >).
function scriptToFountain(script) {
  const lines = script.map((l) => ({ t: l.t, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text);
  let out = '';
  let speech = false; // under a character name
  lines.forEach((l, i) => {
    const next = lines[i + 1];
    if (speech && (l.t === 'paren' || l.t === 'dialogue')) {
      out += '\n' + (l.t === 'paren' ? `(${unwrapParen(l.text)})` : l.text);
      return;
    }
    let s = l.text;
    speech = l.t === 'character';
    if (l.t === 'heading') {
      s = s.replace(/^\.+/, '').toUpperCase();
      if (!HEADING_RE.test(s)) s = '.' + s;
    } else if (l.t === 'character') {
      s = s.replace(/^@/, '').toUpperCase();
      const spoken = next && (next.t === 'dialogue' || next.t === 'paren');
      if (!spoken || !/[A-Z]/.test(s) || /^[.!>#=~(]/.test(s) || /TO:$/.test(s) || HEADING_RE.test(s)) s = '@' + s;
    } else if (l.t === 'transition') {
      s = s.replace(/^>\s*/, '').toUpperCase();
      if (!/TO:$/.test(s)) s = '> ' + s;
    } else {
      if (l.t === 'paren') s = `(${unwrapParen(s)})`;
      if (/^[.@>#=!~]/.test(s) || HEADING_RE.test(s) || (isCaps(s) && /TO:$/.test(s))) s = '!' + s;
    }
    out += (out ? '\n\n' : '') + s;
  });
  return out;
}

// For pasted text. Anything it doesn't recognise is action.
function fountainToScript(text) {
  const rows = String(text).replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').split('\n').map((r) => r.trim());
  const out = [];
  let speech = false;
  rows.forEach((r, i) => {
    if (!r) { speech = false; return; }
    const before = !rows[i - 1];
    const after = !rows[i + 1];
    const add = (t, s) => { if (s.trim()) out.push({ t, text: s.trim() }); };
    if (speech) return /^\(.*\)$/.test(r) ? add('paren', unwrapParen(r)) : add('dialogue', r);
    if (/^={3,}$/.test(r)) return; // page break
    if (/^\.[^.]/.test(r)) return add('heading', r.slice(1));
    if (r[0] === '!') return add('action', r.slice(1));
    if (r[0] === '@') { speech = true; return add('character', r.slice(1)); }
    if (r[0] === '>' && !r.endsWith('<')) return add('transition', r.slice(1));
    if (before && HEADING_RE.test(r)) return add('heading', r);
    if (before && after && isCaps(r) && /TO:$/.test(r)) return add('transition', r);
    if (before && !after && isCaps(speakerName(r))) { speech = true; return add('character', r); }
    add('action', r);
  });
  return out;
}

const hasScript = (b) => !!(b.script && b.script.some((l) => l.text.trim()));
const scriptWords = (b) => (b.script || []).reduce((n, l) => n + (l.text.match(/\S+/g) || []).length, 0);

// Everything a character says: [{ scene, text }] in story order.
function scriptLinesOf(d, entry) {
  const out = [];
  if (!entry.name.trim()) return out;
  for (const b of d.outline) {
    if (b.level !== 2) continue;
    let on = false;
    for (const l of b.script || []) {
      if (l.t === 'character') on = sameScriptName(speakerName(l.text), entry.name);
      else if (l.t === 'dialogue') { if (on && l.text.trim()) out.push({ scene: b, text: l.text.trim() }); }
      else if (l.t !== 'paren') on = false;
    }
  }
  return out;
}

// A character or location got a new name in the bible: scripts follow.
function renameInScripts(d, entry, from) {
  const to = entry.name.trim();
  if (!from.trim() || !to || from.trim() === to || !['character', 'location'].includes(entry.type)) return 0;
  if (d.entries.some((e) => e !== entry && e.type === entry.type && sameScriptName(e.name, from))) return 0; // someone else's name too
  let n = 0;
  for (const b of d.outline) {
    for (const l of b.script || []) {
      if (entry.type === 'character' && l.t === 'character') {
        const name = speakerName(l.text);
        if (sameScriptName(name, from)) { l.text = to + l.text.trimStart().slice(name.length); n++; }
      } else if (entry.type === 'location' && l.t === 'heading') {
        const p = headingParts(l.text);
        if (p && sameScriptName(p.place, from)) { l.text = p.prefix + to + (p.time == null ? '' : ` - ${p.time}`); n++; }
      }
    }
  }
  return n;
}

// The whole script. labels: a heading per outline block ("Act 1: Setup").
function scriptDocument(title, d, labels) {
  const parts = [`Title: ${title.replace(/\s+/g, ' ')}\nDraft date: ${new Date().toLocaleDateString()}`];
  d.outline.forEach((b, i) => {
    if (b.level === 2 && !hasScript(b)) return;
    parts.push(`${'#'.repeat(b.level + 1)} ${labels[i]}`);
    if (b.level !== 2) return;
    const first = b.script.find((l) => l.text.trim());
    // A scene needs a scene heading for other apps to list it.
    const head = first.t === 'heading' ? [] : [{ t: 'heading', text: b.title || labels[i] }];
    parts.push(scriptToFountain([...head, ...b.script]));
  });
  return parts.join('\n\n') + '\n';
}

// ---- a dialogue built from a scene's script
// graph.scene names the scene. Boxes with src are its spoken lines, kept in
// script order in graph.nodes: the script owns their words, the graph owns
// the arrows and every other box. A line that leaves the script takes its box
// with it, unless that would lose a branch: then the box stays, marked gone.
const LINKED_MAX = 1500; // boxes; a graph holds up to 2000
const tidyName = (s) => (s === s.toLowerCase() || s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s-])(\p{Ll})/gu, (_m, a, c) => a + c.toUpperCase()) : s);

// [{ i: line, speaker: entry id or '', who: name if not in the bible, text }]
function spokenLines(d, b) {
  const res = [];
  let who = '';
  (b.script || []).forEach((l, i) => {
    const text = l.text.trim();
    if (l.t === 'character') who = speakerName(l.text);
    else if (l.t === 'dialogue') {
      if (!text) return;
      const e = who && d.entries.find((x) => x.type === 'character' && sameScriptName(x.name, who));
      res.push({ i, speaker: e ? e.id : '', who: who && !e ? tidyName(who).slice(0, 200) : '', text });
    } else if (l.t !== 'paren' && text) who = '';
  });
  return res;
}
const linkedGraph = (d, b) => d.graphs.find((g) => g.scene === b.id) || null;

// Which box is which line, after an edit: [[box index or -1, line index or -1]] in order.
function matchLines(old, now) {
  const sameWho = (a, b) => a.speaker === b.speaker && (a.who || '') === b.who;
  const same = (a, b) => a.text === b.text && sameWho(a, b);
  let head = 0;
  while (head < old.length && head < now.length && same(old[head], now[head])) head++;
  let tail = 0;
  while (tail < old.length - head && tail < now.length - head && same(old[old.length - 1 - tail], now[now.length - 1 - tail])) tail++;
  const n = old.length - head - tail;
  const m = now.length - head - tail;
  const cost = (a, b) => {
    if (same(a, b)) return 0;
    const [x, y] = [a.text, b.text];
    const min = Math.min(x.length, y.length);
    let p = 0;
    while (p < min && x[p] === y[p]) p++;
    let q = 0;
    while (q < min - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++;
    return 1.2 * (1 - (p + q) / Math.max(x.length, y.length, 1)) + (sameWho(a, b) ? 0.3 : 0.8);
  };
  // Cheapest way from the old lines to the new: change (cost), remove (1) or add (1).
  const w = m + 1;
  const best = new Float64Array((n + 1) * w);
  const step = new Uint8Array((n + 1) * w); // 0 change, 1 remove, 2 add
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      if (!i && !j) continue;
      const opts = [
        i && j ? best[(i - 1) * w + j - 1] + cost(old[head + i - 1], now[head + j - 1]) : Infinity,
        i ? best[(i - 1) * w + j] + 1 : Infinity,
        j ? best[i * w + j - 1] + 1 : Infinity,
      ];
      const k = opts.indexOf(Math.min(...opts));
      best[i * w + j] = opts[k];
      step[i * w + j] = k;
    }
  }
  const mid = [];
  for (let i = n, j = m; i || j;) {
    const k = step[i * w + j];
    mid.push([k === 2 ? -1 : head + --i, k === 1 ? -1 : head + --j]);
  }
  const pairs = [];
  for (let i = 0; i < head; i++) pairs.push([i, i]);
  pairs.push(...mid.reverse());
  for (let i = tail; i > 0; i--) pairs.push([old.length - i, now.length - i]);
  return pairs;
}

// Rows of five. Boxes keep to this until something is moved or added by hand.
const linkedSpot = (i) => ({ x: 80 + (i % 5) * 280, y: 80 + Math.floor(i / 5) * 190 });
const linkedOrder = (g) => [...g.nodes.filter((n) => n.type === 'start'), ...g.nodes.filter((n) => n.src), ...g.nodes.filter((n) => n.type === 'end')];
function placeInRows(g) { linkedOrder(g).forEach((n, i) => Object.assign(n, linkedSpot(i))); }
function isInRows(g) {
  const all = linkedOrder(g);
  return all.length === g.nodes.length && all.every((n, i) => n.x === linkedSpot(i).x && n.y === linkedSpot(i).y);
}

function unlinkGraph(g) {
  g.scene = '';
  for (const n of g.nodes) { delete n.src; delete n.gone; }
}

// Bring a linked graph up to date with its script. Returns whether it changed.
function syncGraph(d, g, makeId) {
  if (!g.scene) return false;
  const scene = d.outline.find((b) => b.id === g.scene);
  if (!scene) { unlinkGraph(g); return true; } // the scene was deleted
  const now = spokenLines(d, scene).slice(0, LINKED_MAX);
  const old = g.nodes.filter((n) => n.src);
  const pairs = matchLines(old, now);
  const same = (n, l) => n.text === l.text && n.speaker === l.speaker && (n.who || '') === l.who;
  if (pairs.every(([a, b]) => a >= 0 && b >= 0 && same(old[a], now[b]))) return false;
  const rows = isInRows(g);
  const outs = (n) => g.edges.filter((e) => e.from === n.id);
  const ins = (n) => g.edges.filter((e) => e.to === n.id);

  const kept = new Map(); // line -> box
  for (const [a, b] of pairs) {
    if (a < 0) continue;
    const n = old[a];
    if (b >= 0) { Object.assign(n, { text: now[b].text, speaker: now[b].speaker, who: now[b].who }); kept.set(b, n); continue; }
    const [out, more] = outs(n);
    // Join what came before to what comes after, unless that loses a branch.
    if (more || (out && (out.label || out.cond || ins(n).some((e) => e.from === out.to)))) { delete n.src; n.gone = true; continue; }
    for (const e of ins(n)) {
      if (out && !(g.edges.some((x) => x !== e && x.from === e.from && x.to === out.to) && !e.label && !e.cond)) e.to = out.to;
      else g.edges = g.edges.filter((x) => x !== e);
    }
    g.edges = g.edges.filter((e) => e !== out);
    g.nodes = g.nodes.filter((x) => x !== n);
  }

  let prev = g.nodes.find((n) => n.type === 'start') || null;
  const order = [];
  now.forEach((l, i) => {
    let n = kept.get(i);
    if (!n && (n = g.nodes.find((x) => x.gone && same(x, l)))) { delete n.gone; n.src = true; } // it's back: undo, or moved
    if (!n) {
      n = { id: makeId(), type: 'line', speaker: l.speaker, who: l.who, text: l.text, x: 0, y: 0, src: true };
      // Straight after the line before it: whatever followed that now follows this.
      if (prev) {
        for (const e of outs(prev)) e.from = n.id;
        g.edges.push({ id: makeId(), from: prev.id, to: n.id, label: '', cond: '' });
      }
      let [x, y] = prev ? [prev.x + 40, prev.y + 130] : [80, 80];
      while (g.nodes.some((o) => Math.abs(o.x - x) < 230 && Math.abs(o.y - y) < 100)) y += 110;
      Object.assign(n, { x, y });
      g.nodes.push(n);
    }
    order.push(n);
    prev = n;
  });
  const inOrder = new Set(order);
  g.nodes = [...g.nodes.filter((n) => n.type === 'start'), ...order, ...g.nodes.filter((n) => n.type !== 'start' && !inOrder.has(n))];
  if (rows) placeInRows(g);
  return true;
}

function buildLinkedGraph(d, b, name, makeId) {
  const [start, end] = ['start', 'end'].map((type) => ({ id: makeId(), type, speaker: '', who: '', text: '', x: 0, y: 0 }));
  const g = { id: makeId(), name, kind: 'dialogue', scene: b.id, nodes: [start, end], edges: [{ id: makeId(), from: start.id, to: end.id, label: '', cond: '' }] };
  placeInRows(g);
  d.graphs.push(g);
  if (!d.graphs.some((x) => x.id === b.graph)) b.graph = g.id; // a quest or dialogue chosen for the scene stays
  syncGraph(d, g, makeId);
  return g;
}

if (typeof module !== 'undefined') module.exports = { spokenLines, linkedGraph, syncGraph, buildLinkedGraph, unlinkGraph, scriptToFountain, fountainToScript, scriptLinesOf, renameInScripts, scriptDocument, headingParts, speakerName };

// ------------------------------------------------------------------- view
/* global $, h, state, api, guard, plural, toast, newId, savedToast, renderMain, storyPanes, storyEmpty, storyChanged, flushStory, storyInput, outlineNumbers, outlineLabel, blockTitle, blockEnd, SCENE_STATUS */
const SCRIPT_NEXT = { heading: 'action', action: 'action', character: 'dialogue', paren: 'dialogue', dialogue: 'character', transition: 'action' };
const SCRIPT_TAB = ['action', 'character', 'paren', 'dialogue', 'transition', 'heading'];
const SCRIPT_HINT = { heading: 'INT. PLACE - DAY', action: 'What the player sees and hears', character: 'Character', paren: 'how they say it', dialogue: 'What they say', transition: 'CUT TO:' };
const SCRIPT_TIMES = ['DAY', 'NIGHT', 'DAWN', 'DUSK', 'MORNING', 'EVENING', 'CONTINUOUS', 'LATER'];
const SCRIPT_CUTS = ['CUT TO:', 'SMASH CUT TO:', 'MATCH CUT TO:', 'DISSOLVE TO:', 'FADE IN:', 'FADE OUT.', 'FADE TO BLACK.'];

const scriptMeta = (b) => (hasScript(b) ? plural(scriptWords(b), 'word') : 'Not written');

const scriptProgress = (d) => {
  const scenes = d.outline.filter((b) => b.level === 2);
  return `${scenes.filter(hasScript).length} of ${plural(scenes.length, 'scene')} written`;
};

function viewScript(st, d) {
  const o = d.outline;
  const nums = outlineNumbers(o);
  const scenes = o.filter((b) => b.level === 2);
  // The scene chosen in the outline, or the first one from there on.
  const from = Math.max(0, o.findIndex((b) => b.id === st.sel.outline));
  const sel = o.slice(from).find((b) => b.level === 2) || scenes[0] || null;
  if (sel) st.sel.outline = sel.id;
  const open = (b) => { st.sel.outline = b.id; st.scriptRead = false; renderMain(); };
  const add = () => {
    const b = { id: newId(), level: 2, title: '', summary: '', status: 'draft', entries: [], assets: [], graph: '', script: [] };
    o.splice(sel ? blockEnd(o, o.indexOf(sel)) : o.length, 0, b);
    storyChanged();
    open(b);
    setTimeout(() => { const n = $('#script-title'); if (n) n.focus(); });
  };
  const written = scenes.filter(hasScript).length;
  const list = [
    h('div', { class: 'story-outline-head' },
      h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' },
        h('button', { class: 'btn small primary', style: 'flex:none', title: 'Add a scene after this one', onclick: add }, '+ Scene'),
        h('button', { class: 'btn small' + (st.scriptRead ? ' current' : ''), style: 'flex:none', 'data-written': '', hidden: !written, 'aria-pressed': String(!!st.scriptRead), title: 'The whole script in play order', onclick: () => { st.scriptRead = !st.scriptRead; renderMain(); } }, 'Read all')),
      scenes.length ? h('div', { class: 'muted', style: 'font-size:12px', id: 'script-written' }, scriptProgress(d)) : null),
    h('div', { class: 'story-items story-rows' }, o.map((b, i) => (b.level < 2
      ? h('div', { class: `script-group lvl-${b.level}` }, `${outlineLabel(b, nums[i])}: ${blockTitle(b)}`)
      : h('button', { class: 'story-item' + (b === sel && !st.scriptRead ? ' active' : ''), 'data-bid': b.id, onclick: () => open(b) },
        h('span', { class: 'story-row-num' }, nums[i]),
        h('span', { class: 'ellipsis story-item-name' }, blockTitle(b)),
        h('span', { class: 'muted story-item-meta' }, scriptMeta(b)))))),
  ];
  if (!sel) {
    return storyEmpty('Write your script',
      'Write scenes and cutscenes line by line: what happens, who speaks, and what they say. Each scene in your outline gets its own page, and names come from the story bible.',
      ['Write the first scene', add]);
  }
  if (st.scriptRead && written) return storyPanes(list, scriptReader(d, nums, open));
  st.scriptRead = false;
  return storyPanes(list, scriptScene(st, d, sel, nums[o.indexOf(sel)]));
}

const scriptLineEl = (l) => h('div', { class: `sl t-${l.t}` + (l.text ? '' : ' blank'), 'data-t': l.t, 'data-hint': SCRIPT_HINT[l.t] }, l.text || h('br'));

function scriptReader(d, nums, open) {
  return h('div', { class: 'script-page script-reader' }, d.outline.map((b, i) => {
    const label = `${outlineLabel(b, nums[i])}: ${blockTitle(b)}`;
    if (b.level < 2) return h(b.level ? 'h3' : 'h2', null, label);
    return h('section', null,
      h('button', { class: 'linklike', title: 'Edit this scene', onclick: () => open(b) }, label),
      hasScript(b) ? b.script.filter((l) => l.text.trim()).map(scriptLineEl) : h('p', { class: 'muted' }, 'Not written yet.'));
  }));
}

function scriptScene(st, d, b, num) {
  const row = () => $(`.story-item[data-bid="${CSS.escape(b.id)}"]`);
  const count = h('span', { class: 'muted', style: 'font-size:12px' });
  const linked = linkedGraph(d, b);
  const openDialogue = (g) => { st.sub = 'dialogue'; st.sel.graph = g.id; st.sel.node = null; st.sel.edge = null; renderMain(); };
  const dialogueBtn = linked
    ? h('button', { class: 'btn small', title: 'This scene\'s dialogue. It follows the script as you write.', onclick: () => openDialogue(linked) }, 'Open dialogue')
    : h('button', { class: 'btn small', title: 'Make a dialogue from this scene\'s spoken lines, to add player choices to. It then follows the script as you write.', onclick: () => {
      const n = spokenLines(d, b).length;
      if (n > LINKED_MAX) return toast(`This scene has ${n.toLocaleString()} spoken lines, and a dialogue holds ${LINKED_MAX.toLocaleString()}. Split the scene first.`, true);
      const g = buildLinkedGraph(d, b, blockTitle(b), newId);
      storyChanged();
      openDialogue(g);
    } }, 'Build dialogue');
  const editor = scriptEditor(st, d, b, () => {
    count.textContent = hasScript(b) ? `${scriptMeta(b)}, ${plural(b.script.filter((l) => l.t === 'dialogue' && l.text.trim()).length, 'line')} of dialogue` : '';
    const m = row() && $('.story-item-meta', row());
    if (m) m.textContent = scriptMeta(b);
    if ($('#script-written')) $('#script-written').textContent = scriptProgress(d);
    const any = d.outline.some((x) => x.level === 2 && hasScript(x));
    document.querySelectorAll('[data-written]').forEach((x) => { x.hidden = !any; });
    if (!linked) dialogueBtn.hidden = !spokenLines(d, b).length;
  });
  return h('div', { class: 'story-form' },
    h('div', { class: 'row story-form-head' },
      h('span', { class: 'story-type-pill' }, outlineLabel(b, num)),
      count,
      h('div', { style: 'flex:1' }),
      dialogueBtn,
      h('button', { class: 'btn small', onclick: () => { st.sub = 'outline'; renderMain(); } }, 'Scene notes')),
    storyInput(b, 'title', { id: 'script-title', class: 'story-title-input', placeholder: 'Scene title', 'aria-label': 'Scene title' }, () => {
      const el = row() && $('.story-item-name', row());
      if (el) el.textContent = blockTitle(b);
    }),
    h('div', { class: 'seg story-status-seg', role: 'radiogroup', 'aria-label': 'Status' }, Object.entries(SCENE_STATUS).map(([k, label]) =>
      h('button', { class: 'btn small' + (b.status === k ? ' current' : ''), role: 'radio', 'aria-checked': String(b.status === k), onclick: () => { b.status = k; storyChanged(); renderMain(); } }, label))),
    b.summary.trim() ? h('details', { class: 'script-summary' }, h('summary', null, 'What happens'), h('div', { class: 'muted' }, b.summary.trim())) : null,
    editor);
}

// ----------------------------------------------------------------- editor
// One editable box with a <div class="sl"> per line. Typing inside a line is
// left to the browser; anything that adds, joins or retypes lines changes
// `lines` and redraws. So undo is kept here too, per scene.
const scriptHistory = new WeakMap(); // scene -> { undo, redo, last, kind }; a reload makes new scenes, so it starts over

function scriptEditor(st, d, b, onChange) {
  const copy = (ls) => ls.map((l) => ({ t: l.t, text: l.text }));
  let lines = hasScript(b) ? copy(b.script) : [{ t: 'heading', text: '' }];
  let menu = null; // { items: [{ text, label, add, then }], at }
  let leaving = false; // Esc was pressed: let Tab leave the editor
  if (!scriptHistory.has(b)) scriptHistory.set(b, { undo: [], redo: [], last: 0, kind: '' });
  const hist = scriptHistory.get(b);

  const root = h('div', { class: 'script-page script-edit', contenteditable: 'plaintext-only', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Script', 'aria-autocomplete': 'list', spellcheck: 'true' });
  const pop = h('div', { class: 'script-menu', id: 'script-menu', role: 'listbox', 'aria-label': 'Suggestions', hidden: true });
  const typeBtns = Object.entries(SCRIPT_TYPES).map(([t, label], i) => h('button', { class: 'btn small', 'data-t': t, title: `${label} (Ctrl+${i + 1})`, onmousedown: (e) => e.preventDefault(), onclick: () => { focusBack(); setType(t); } }, label));

  // ---- caret: { a: { i: line, o: offset }, b: {…} }, a before b
  const lineOf = (node) => { while (node && node.parentNode !== root) node = node.parentNode; return node; };
  const place = (node, off) => {
    const kids = [...root.childNodes];
    if (!kids.length) return { i: 0, o: 0 };
    if (node === root) return off < kids.length ? { i: off, o: 0 } : { i: kids.length - 1, o: kids[kids.length - 1].textContent.length };
    const el = lineOf(node);
    const r = document.createRange();
    r.setStart(el, 0);
    r.setEnd(node, off);
    return { i: kids.indexOf(el), o: r.toString().length };
  };
  const getSel = () => {
    const s = window.getSelection();
    if (!s.rangeCount || !root.contains(s.anchorNode) || !root.contains(s.focusNode)) return null;
    const r = s.getRangeAt(0);
    return { a: place(r.startContainer, r.startOffset), b: place(r.endContainer, r.endOffset) };
  };
  const setSel = (sel) => {
    const pt = (p) => {
      const el = root.children[Math.min(p.i, root.children.length - 1)];
      const t = el.firstChild;
      return t && t.nodeType === 3 ? [t, Math.min(p.o, t.length)] : [el, 0];
    };
    window.getSelection().setBaseAndExtent(...pt(sel.a), ...pt(sel.b));
  };
  const at = (i, o) => ({ a: { i, o }, b: { i, o } });
  const focusBack = () => {
    if (document.activeElement === root) return;
    const last = st.scriptAt && st.scriptAt.id === b.id ? st.scriptAt.sel : at(lines.length - 1, lines[lines.length - 1].text.length);
    root.focus();
    setSel(last);
  };

  // ---- drawing and saving
  const draw = (sel) => {
    root.replaceChildren(...lines.map(scriptLineEl));
    if (!sel) return;
    setSel(sel);
    const el = root.children[Math.min(sel.b.i, root.children.length - 1)];
    el.scrollIntoView({ block: 'nearest' });
  };
  const mark = () => {
    const sel = getSel();
    if (!sel) return;
    st.scriptAt = { id: b.id, sel, focused: true };
    if (onLine !== sel.b.i) { if (onLine != null) syncDialogue(); onLine = sel.b.i; }
    [...root.children].forEach((el, i) => el.classList.toggle('cur', i === sel.b.i));
    const t = lines[sel.b.i] && lines[sel.b.i].t;
    for (const x of typeBtns) { x.classList.toggle('current', x.dataset.t === t); x.setAttribute('aria-pressed', String(x.dataset.t === t)); }
  };
  // The scene's dialogue follows a line once you've left it, not letter by letter.
  let onLine = null;
  const syncDialogue = () => {
    const g = st.data === d && !st.remote && linkedGraph(d, b);
    if (g && syncGraph(d, g, newId)) storyChanged();
  };
  const commit = () => {
    b.script = lines.some((l) => l.text.trim()) ? copy(lines) : [];
    storyChanged();
    onChange();
    mark();
  };
  const change = (sel) => { draw(sel); commit(); suggest(); };

  // ---- undo: a step per burst of typing, and per change of lines
  const snap = () => ({ lines: copy(lines), sel: getSel() || at(0, 0) });
  const record = (kind) => {
    const now = Date.now();
    if (!kind || kind !== hist.kind || now - hist.last > 1000) {
      hist.undo.push(snap());
      if (hist.undo.length > 300) hist.undo.shift();
      hist.redo.length = 0;
    }
    hist.last = now;
    hist.kind = kind || '';
  };
  const undoRedo = (redo) => {
    const s = (redo ? hist.redo : hist.undo).pop();
    if (!s) return;
    (redo ? hist.undo : hist.redo).push(snap());
    hist.kind = '';
    lines = copy(s.lines);
    draw(s.sel);
    commit();
    hideMenu();
  };

  // ---- changes to lines. Each returns or takes places in `lines`.
  // Cut a..b out of the lines, joining what's left.
  const cut = ({ a, b: z }) => {
    const first = lines[a.i];
    const last = lines[z.i];
    const text = first.text.slice(0, a.o) + last.text.slice(z.o);
    // Nothing left of the first line: what follows keeps its own type.
    const t = a.i !== z.i && !a.o && last.text.slice(z.o) ? last.t : first.t;
    lines.splice(a.i, z.i - a.i + 1, { t, text });
    return a;
  };
  const isRange = (s) => s.a.i !== s.b.i || s.a.o !== s.b.o;

  function enter(sel) {
    record();
    const p = isRange(sel) ? cut(sel) : sel.a;
    const l = lines[p.i];
    linkNames(l);
    if (!l.text.trim()) { // Enter on an empty line: something else comes here
      l.text = '';
      l.t = l.t === 'action' ? 'character' : 'action';
      return change(at(p.i, 0));
    }
    if (p.o === 0) {
      lines.splice(p.i, 0, { t: l.t, text: '' });
      return change(at(p.i + 1, 0));
    }
    const rest = l.text.slice(p.o).trimStart();
    l.text = l.text.slice(0, p.o);
    if (l.t === 'heading' && !rest) l.text = l.text.replace(/\s+-?\s*$/, '');
    const split = rest && ['action', 'dialogue'].includes(l.t);
    lines.splice(p.i + 1, 0, { t: split ? l.t : SCRIPT_NEXT[l.t], text: rest });
    change(at(p.i + 1, 0));
  }
  function setType(t) {
    const sel = getSel();
    if (!sel) return;
    record();
    for (let i = sel.a.i; i <= sel.b.i; i++) lines[i].t = t;
    change(sel);
  }
  function insert(sel, text) {
    const p = isRange(sel) ? cut(sel) : sel.a;
    const l = lines[p.i];
    l.text = l.text.slice(0, p.o) + text + l.text.slice(p.o);
    change(at(p.i, p.o + text.length));
  }
  function paste(sel, text) {
    if (!text) return;
    record();
    if (!/[\r\n]/.test(text.trim())) return insert(sel, text.trim() ? text.replace(/[\r\n]+/g, '').replace(/[\t\u00a0]/g, ' ') : ' ');
    const add = fountainToScript(text);
    const p = isRange(sel) ? cut(sel) : sel.a;
    const l = lines[p.i];
    const before = l.text.slice(0, p.o);
    const after = l.text.slice(p.o);
    const put = [...(before ? [{ t: l.t, text: before }] : []), ...add];
    const end = put.length - 1;
    lines.splice(p.i, 1, ...put, ...(after ? [{ t: l.t, text: after }] : []));
    change(at(p.i + end, put[end].text.length));
    hideMenu();
  }
  // Backspace at the start of a line, or Delete at the end of one.
  function join(i) {
    if (i < 0 || i + 1 >= lines.length) return;
    record();
    const [x, y] = [lines[i], lines[i + 1]];
    const o = x.text.length;
    lines.splice(i, 2, { t: x.text || !y.text ? x.t : y.t, text: x.text + y.text });
    change(at(i, o));
  }

  // ---- the story bible
  const entriesOf = (type) => d.entries.filter((e) => e.type === type && e.name.trim());
  function linkEntry(e) {
    if (e && !b.entries.includes(e.id)) b.entries.push(e.id);
  }
  // A name that's in the bible also goes in the scene's "Who and where".
  function linkNames(l) {
    const p = l.t === 'heading' ? headingParts(l.text) : null;
    const [type, name] = l.t === 'character' ? ['character', speakerName(l.text)] : p ? ['location', p.place.replace(/\s+-\s*$/, '')] : [];
    if (name) linkEntry(entriesOf(type).find((e) => sameScriptName(e.name, name)));
  }
  function addEntry(type, typed) {
    // Typed in one case ("mira vale"): give it capitals. Otherwise keep it.
    const name = tidyName(typed).slice(0, 200);
    const e = { id: newId(), type, name, summary: '', body: '', tags: [], assets: [], links: [] };
    d.entries.push(e);
    linkEntry(e);
    toast(`Added ${name} to the story bible.`);
    return name;
  }

  // ---- suggestions
  function hideMenu() {
    menu = null;
    pop.hidden = true;
    root.removeAttribute('aria-activedescendant');
  }
  // Names starting with q (or with a word that does), then "Add … to the story bible".
  function nameItems(type, q, names, wrap) {
    const word = q.toLowerCase();
    const hits = names.filter((n) => !sameScriptName(n, q) && (!word || n.toLowerCase().startsWith(word) || n.toLowerCase().split(/\s+/).some((w) => w.startsWith(word))));
    const items = hits.slice(0, 8).map((n) => ({ label: n, text: wrap(n) }));
    const known = names.some((n) => sameScriptName(n, q));
    if (q && !entriesOf(type).some((e) => sameScriptName(e.name, q))) items.push({ label: `Add “${q}” to the story bible`, add: () => wrap(addEntry(type, q)) });
    return { items, at: word && hits.length && !known ? 0 : -1 };
  }
  const wordItems = (words, q, wrap) => {
    const hits = words.filter((w) => w.toLowerCase().startsWith(q.toLowerCase()) && !sameScriptName(w, q));
    return { items: hits.map((w) => ({ label: w, text: wrap(w), then: true })), at: q && hits.length ? 0 : -1 };
  };
  function suggest() {
    const sel = getSel();
    const l = sel && lines[sel.a.i];
    if (!l || isRange(sel) || sel.a.o !== l.text.length) return hideMenu();
    let m = null;
    if (l.t === 'character' && !l.text.includes('(')) {
      const here = new Set(b.entries);
      const bible = entriesOf('character').sort((x, y) => Number(here.has(y.id)) - Number(here.has(x.id)) || x.name.localeCompare(y.name)).map((e) => e.name.trim());
      const names = [...bible];
      for (const x of d.outline) {
        for (const c of x.script || []) {
          const n = c.t === 'character' && speakerName(c.text);
          if (n && x !== b && !names.some((y) => sameScriptName(y, n))) names.push(n);
        }
      }
      lines.forEach((c) => { const n = c !== l && c.t === 'character' && speakerName(c.text); if (n && !names.some((y) => sameScriptName(y, n))) names.push(n); });
      m = nameItems('character', l.text.trim(), names, (n) => n);
      m.items.forEach((x) => { x.then = true; });
    } else if (l.t === 'heading') {
      const p = headingParts(l.text);
      if (!p) {
        const heads = ['INT.', 'EXT.', 'INT./EXT.'];
        m = wordItems(heads, l.text, (w) => w + ' ');
        m.items.forEach((x) => { x.then = false; });
      } else if (p.time == null) m = nameItems('location', p.place.trim(), entriesOf('location').map((e) => e.name.trim()).sort((x, y) => x.localeCompare(y)), (n) => `${p.prefix}${n} - `);
      else m = wordItems(SCRIPT_TIMES, p.time, (w) => `${p.prefix}${p.place} - ${w}`);
    } else if (l.t === 'transition') m = wordItems(SCRIPT_CUTS, l.text, (w) => w);
    if (!m || !m.items.length) return hideMenu();
    menu = m;
    drawMenu(sel.a.i);
  }
  function drawMenu(i) {
    pop.replaceChildren(...menu.items.map((x, n) => h('div', { class: 'script-menu-item' + (n === menu.at ? ' active' : ''), id: `script-opt-${n}`, role: 'option', 'aria-selected': String(n === menu.at),
      onmousedown: (e) => { e.preventDefault(); menu.at = n; accept(true); } }, x.label)));
    pop.hidden = false;
    if (menu.at >= 0) root.setAttribute('aria-activedescendant', `script-opt-${menu.at}`);
    else root.removeAttribute('aria-activedescendant');
    const el = root.children[i];
    const pad = parseFloat(getComputedStyle(el).paddingLeft) || 0;
    pop.style.left = `${Math.min(el.offsetLeft + pad, Math.max(0, root.offsetWidth - pop.offsetWidth - 8))}px`;
    pop.style.top = `${root.offsetTop + el.offsetTop + el.offsetHeight + 2}px`;
    const active = pop.children[Math.max(0, menu.at)];
    if (active) active.scrollIntoView({ block: 'nearest' });
  }
  // onward: also go to the next line when the line is complete (Enter, click).
  function accept(onward) {
    const x = menu.items[menu.at];
    const { i } = getSel().a;
    record();
    lines[i].text = x.add ? x.add() : x.text;
    linkNames(lines[i]);
    const sel = at(i, lines[i].text.length);
    change(sel);
    if (onward && x.then) enter(sel);
  }

  // ---- events
  root.addEventListener('beforeinput', (e) => {
    const sel = getSel();
    const ty = e.inputType;
    if (!sel) return;
    if (ty === 'historyUndo' || ty === 'historyRedo') { e.preventDefault(); return undoRedo(ty === 'historyRedo'); }
    if (/^format/.test(ty) || ty === 'deleteByDrag' || ty === 'insertFromDrop') return e.preventDefault();
    if (ty === 'insertParagraph' || ty === 'insertLineBreak') { e.preventDefault(); return enter(sel); }
    if (ty === 'insertFromPaste') { e.preventDefault(); return paste(sel, (e.dataTransfer && e.dataTransfer.getData('text/plain')) || e.data || ''); }
    const across = sel.a.i !== sel.b.i;
    if (/^delete/.test(ty)) {
      if (across) { e.preventDefault(); record(); return change(((p) => at(p.i, p.o))(cut(sel))); }
      if (!isRange(sel) && /Backward$/.test(ty) && !sel.a.o) { e.preventDefault(); return join(sel.a.i - 1); }
      if (!isRange(sel) && /Forward$/.test(ty) && sel.a.o >= lines[sel.a.i].text.length) { e.preventDefault(); return join(sel.a.i); }
      return record('delete');
    }
    if (across && ty === 'insertText') { e.preventDefault(); record(); return insert(sel, e.data || ''); }
    record('insert');
  });
  root.addEventListener('input', (e) => {
    if (e.isComposing) return;
    typed();
  });
  root.addEventListener('compositionend', () => setTimeout(typed));
  function typed() {
    const sel = getSel() || at(0, 0);
    let redraw = !root.childNodes.length;
    lines = [...root.childNodes].map((el) => {
      const ok = el.nodeType === 1 && el.classList.contains('sl') && [...el.childNodes].every((n) => n.nodeType === 3 || n.nodeName === 'BR');
      if (!ok) redraw = true;
      return { t: (el.dataset && el.dataset.t) || 'action', text: el.textContent.replace(/[\u00a0\n]/g, ' ') };
    });
    if (!lines.length) lines = [{ t: 'heading', text: '' }];
    const l = lines[sel.a.i];
    // Typed as you'd write it: "int. " starts a heading, "(" a parenthetical.
    if (l.t === 'action' && /^(int|ext|est|int\.?\/ext|i\/e)\.\s$/i.test(l.text)) { l.t = 'heading'; redraw = true; }
    if (l.t === 'dialogue' && l.text === '(') { l.t = 'paren'; l.text = ''; sel.a = sel.b = { i: sel.a.i, o: 0 }; redraw = true; }
    // The brackets are drawn around it, so typed ones aren't needed.
    if (l.t === 'paren' && l.text.endsWith(')') && !l.text.includes('(')) { l.text = l.text.slice(0, -1); sel.a = sel.b = { i: sel.a.i, o: Math.min(sel.a.o, l.text.length) }; redraw = true; }
    if (redraw) draw(sel);
    else root.children[sel.a.i].classList.toggle('blank', !l.text);
    commit();
    suggest();
  }

  root.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    if ((e.ctrlKey && (k === 's' || k === ',')) || e.key === 'F5') return; // the app's own
    e.stopPropagation(); // "?" and Esc mean something else outside a text box
    if (e.isComposing) return;
    const wasLeaving = leaving;
    if (e.key !== 'Shift') leaving = false;
    if (e.ctrlKey && !e.altKey) {
      if (k === 'z' || k === 'y') { e.preventDefault(); return undoRedo(k === 'y' || e.shiftKey); }
      const t = Object.keys(SCRIPT_TYPES)[Number(e.key) - 1];
      if (t) { e.preventDefault(); setType(t); }
      return;
    }
    if (menu) {
      const n = menu.items.length;
      if (e.key === 'ArrowDown' || (e.key === 'ArrowUp' && menu.at >= 0)) {
        e.preventDefault();
        menu.at = e.key === 'ArrowDown' ? (menu.at + 1) % n : menu.at - 1;
        return drawMenu(getSel().a.i);
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && menu.at >= 0 && !e.shiftKey) { e.preventDefault(); return accept(e.key === 'Enter'); }
      if (e.key === 'Escape') return hideMenu();
    }
    if (e.key === 'Escape') { leaving = true; return; }
    if (e.key === 'Tab' && !wasLeaving) {
      e.preventDefault();
      const sel = getSel();
      if (!sel) return;
      const n = SCRIPT_TAB.length;
      setType(SCRIPT_TAB[(SCRIPT_TAB.indexOf(lines[sel.a.i].t) + (e.shiftKey ? n - 1 : 1)) % n]);
    }
  });
  // Several lines are copied as Fountain, so pasting them keeps their types.
  const onCopy = (e) => {
    const sel = getSel();
    if (!sel || sel.a.i === sel.b.i) return;
    e.preventDefault();
    const part = copy(lines.slice(sel.a.i, sel.b.i + 1));
    part[part.length - 1].text = part[part.length - 1].text.slice(0, sel.b.o);
    part[0].text = part[0].text.slice(sel.a.o);
    e.clipboardData.setData('text/plain', scriptToFountain(part));
    if (e.type === 'cut') { record(); const p = cut(sel); change(at(p.i, p.o)); }
  };
  root.addEventListener('copy', onCopy);
  root.addEventListener('cut', onCopy);
  root.addEventListener('dragstart', (e) => e.preventDefault());
  root.addEventListener('mousedown', hideMenu);
  root.addEventListener('mouseup', () => setTimeout(mark));
  root.addEventListener('keyup', (e) => { if (/^(Arrow|Home|End|Page)/.test(e.key)) { mark(); if (menu && menu.at < 0 && e.key !== 'ArrowDown') hideMenu(); } });
  root.addEventListener('focus', () => setTimeout(() => { mark(); if (!menu && lines.length === 1 && !lines[0].text) suggest(); }));
  root.addEventListener('blur', () => {
    hideMenu();
    syncDialogue();
    setTimeout(() => { if (root.isConnected && st.scriptAt && document.activeElement !== root) st.scriptAt.focused = false; });
  });

  draw();
  onChange();
  // Redrawn while typing here (a rescan finished, say): carry on where it was.
  const was = st.scriptAt;
  if (was && was.focused && was.id === b.id) queueMicrotask(() => { if (root.isConnected) { root.focus({ preventScroll: true }); setSel(was.sel); mark(); suggest(); } });

  return h('div', { class: 'script' },
    h('div', { class: 'row script-types', role: 'toolbar', 'aria-label': 'Line type' }, typeBtns),
    h('div', { class: 'script-wrap' }, root, pop),
    h('div', { class: 'muted story-hint' }, 'Enter starts the next line and Tab changes what kind of line it is. Esc, then Tab, leaves the script.'));
}
