'use strict';
/* global window, document */
// Shared by the main window (app.js) and the "Edit with VG Builder" window
// (quick.js). Classic scripts: these are globals for the page's own script.
// The undo helpers use the page's `state.gdd` and `gddChanged()`.

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  if (value !== undefined) el.value = value;
  return el;
}
const $ = (s, el = document) => el.querySelector(s);
// Typing somewhere: a redraw now would get in the way.
const isTyping = (el = document.activeElement) => !!el && (/INPUT|TEXTAREA|SELECT/.test(el.tagName) || el.isContentEditable);
// "1 file", "3 files", "1,200 files".
const plural = (n, one, many = one + 's') => `${Number(n).toLocaleString()} ${n === 1 ? one : many}`;

// action: optional { label, onClick } shown as a button in the notice. The
// notice closes after the action, unless onClick returns false.
function toast(msg, isError, ms, action) {
  const t = h('div', { class: 'toast' + (isError ? ' error' : '') }, h('span', null, msg),
    action ? h('button', { class: 'linklike toast-action', onclick: async () => { if ((await action.onClick()) !== false) t.remove(); } }, action.label) : null);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), ms || (action ? 8000 : isError ? 6000 : 2500));
}

async function guard(fn) {
  try {
    return await fn();
  } catch (e) {
    toast(e.message || String(e), true);
    return undefined;
  }
}

function modal({ title, body, actions, wide }) {
  return new Promise((resolve) => {
    const root = $('#modal-root');
    const close = (v) => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
      resolve(v);
    };
    const onKey = (e) => {
      if (root.lastElementChild !== backdrop) return;
      if (e.key === 'Escape') close(null);
      // Enter in a one-line field submits, unless the field opts out.
      else if (e.key === 'Enter' && !e.shiftKey && primary && e.target.matches('input[type=text], input[type=url], input[type=search]') && !e.target.dataset.noEnter) {
        e.preventDefault();
        primary.click();
      }
    };
    let primary = null;
    let busy = false;
    const footer = h('footer', null, (actions || [{ label: 'Close', value: null }]).map((a) => {
      const btn = h('button', { class: 'btn' + (a.primary ? ' primary' : '') + (a.danger ? ' danger' : ''), onclick: async () => {
        if (busy) return;
        if (a.onClick) {
          busy = true;
          const r = await a.onClick();
          busy = false;
          if (r === false) return;
          close(r === undefined ? a.value : r);
        } else close(a.value);
      } }, a.label);
      if (a.primary) primary = btn;
      return btn;
    }));
    // A click outside closes the dialog, unless it holds typed input that
    // would be lost: then only Cancel or Escape close it.
    const hasTyping = () => !!backdrop.querySelector('input:not([type=checkbox]):not([type=radio]), textarea');
    const backdrop = h('div', { class: 'modal-backdrop', onmousedown: (e) => e.target === backdrop && !hasTyping() && close(null) },
      h('div', { class: 'modal' + (wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('header', null, title), h('div', { class: 'body' }, body), footer));
    root.append(backdrop);
    document.addEventListener('keydown', onKey);
    const first = backdrop.querySelector('input, select, textarea');
    if (first) first.focus();
  });
}

const confirmBox = (title, text, label = 'Confirm') =>
  modal({ title, body: typeof text === 'string' ? h('p', null, text) : text, actions: [{ label: 'Cancel', value: false }, { label, value: true, primary: true, danger: true }] });

const GDD_TEMPLATES = {
  full: {
    label: 'Full GDD',
    desc: 'Every section a typical game design document has. Delete what you don\'t need.',
    sections: [
      ['Overview', '**Working title:** \n**Genre:** \n**Platforms:** \n**Target audience:** \n**Elevator pitch:** One or two sentences that sell the game.\n\n**Unique selling points**\n- \n- \n- '],
      ['Core gameplay loop', 'What does the player do second-to-second, minute-to-minute and session-to-session?\n\n1. \n2. \n3. '],
      ['Mechanics', '### Movement\n\n### Combat / interaction\n\n### Systems\n'],
      ['Controls', '| Action | Keyboard & mouse | Gamepad |\n|---|---|---|\n| Move | WASD | Left stick |\n| Jump | Space | A |'],
      ['Story & setting', '**Premise:** \n\n**Setting:** \n\n**Tone:** '],
      ['Characters', '### Player character\n\n### Allies\n\n### Enemies\n'],
      ['World & levels', 'List the levels / areas, their goal, and how difficulty ramps.\n\n| Level | Goal | New mechanic | Notes |\n|---|---|---|---|\n|  |  |  |  |'],
      ['Art direction', '**Style:** \n**Palette:** \n**References:** \n'],
      ['Audio', '**Music:** \n**Sound effects:** \n**Voice:** '],
      ['UI / UX', '- Main menu\n- HUD\n- Pause menu\n- Settings'],
      ['Progression & economy', 'How does the player grow? What do they earn and spend?'],
      ['Monetization', 'Premium / free-to-play / DLC…'],
      ['Technical', '__TOOLS__'],
      ['Scope & milestones', '- [ ] Prototype\n- [ ] Vertical slice\n- [ ] Alpha\n- [ ] Beta\n- [ ] Release'],
      ['Risks & open questions', '- '],
    ],
  },
  onepage: {
    label: 'One-page GDD',
    desc: 'A short pitch-sized document for jams and prototypes.',
    sections: [
      ['Pitch', '**Title:** \n**Genre:** \n**Platform:** \n\nOne paragraph describing the game.'],
      ['Core loop', '1. \n2. \n3. '],
      ['Key features', '- \n- \n- '],
      ['Look & feel', '**Art:** \n**Audio:** '],
      ['Scope', '__TOOLS__\n\n- [ ] Playable prototype\n- [ ] Polished build'],
    ],
  },
  blank: { label: 'Blank', desc: 'Start from a single empty section.', sections: [['Overview', '']] },
};

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));

// ---- per-section undo/redo
// The browser keeps one undo history for the whole page, and loses it when a
// text box is re-created (switching sections re-renders). So each section
// keeps its own history of snapshots, grouped into typing bursts.
function gddHist(sid) {
  const g = state.gdd;
  let hist = g.history.get(sid);
  if (!hist) g.history.set(sid, (hist = { undo: [], redo: [], last: 0, kind: '' }));
  return hist;
}
const gddSnap = (ta) => ({ value: ta.value, start: ta.selectionStart, end: ta.selectionEnd });

// Call before changing the text. Starts a new undo step unless this edit
// continues the current burst of typing (same kind, under a second apart).
function gddRecord(ta, kind) {
  const sid = ta.dataset.sid;
  if (!sid) return;
  const hist = gddHist(sid);
  const now = Date.now();
  if (kind === 'force' || kind !== hist.kind || now - hist.last > 1000) {
    const top = hist.undo[hist.undo.length - 1];
    if (!top || top.value !== ta.value) hist.undo.push(gddSnap(ta));
    if (hist.undo.length > 300) hist.undo.shift();
    hist.redo.length = 0;
  }
  hist.last = kind === 'force' ? 0 : now;
  hist.kind = kind === 'force' ? '' : kind;
}

function gddUndoRedo(ta, redo) {
  const hist = gddHist(ta.dataset.sid);
  const from = redo ? hist.redo : hist.undo;
  const to = redo ? hist.undo : hist.redo;
  let s = from.pop();
  while (s && s.value === ta.value) s = from.pop(); // skip no-op steps
  if (!s) return;
  to.push(gddSnap(ta));
  ta.value = s.value;
  ta.setSelectionRange(s.start, s.end);
  hist.last = 0;
  hist.kind = '';
  const sec = state.gdd.doc.sections.find((x) => x.id === ta.dataset.sid);
  if (sec) sec.body = ta.value;
  gddChanged();
}

// Indent (dir 1) or outdent (dir -1) every line touched by the selection.
function gddIndent(ta, dir) {
  gddRecord(ta, 'force');
  const v = ta.value;
  const s = ta.selectionStart;
  const e = ta.selectionEnd;
  const ls = v.lastIndexOf('\n', s - 1) + 1;
  let le = v.indexOf('\n', e > s && v[e - 1] === '\n' ? e - 1 : e);
  if (le < 0) le = v.length;
  let first = 0;
  let total = 0;
  const lines = v.slice(ls, le).split('\n').map((line, i) => {
    const n = dir > 0 ? -2 : line.startsWith('  ') ? 2 : /^[ \t]/.test(line) ? 1 : 0;
    if (i === 0) first = -n;
    total -= n;
    return dir > 0 ? '  ' + line : line.slice(n);
  });
  ta.value = v.slice(0, ls) + lines.join('\n') + v.slice(le);
  ta.setSelectionRange(Math.max(ls, s + first), Math.max(ls, e + (s === e ? first : total)));
  ta.dispatchEvent(new Event('input'));
}

function insertAtCursor(ta, text) {
  gddRecord(ta, 'force');
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  const before = ta.value.slice(0, start);
  const pad = before && !before.endsWith('\n') ? '\n' : '';
  ta.value = before + pad + text + ta.value.slice(end);
  const pos = start + pad.length + text.length;
  ta.setSelectionRange(pos, pos);
  ta.focus();
  ta.dispatchEvent(new Event('input'));
}

// Minimal, safe Markdown -> DOM (no innerHTML). Headings, lists, checklists,
// tables, quotes, code blocks, rules, **bold**, *italic*, `code`, [links](url).
function renderMarkdown(src) {
  const out = h('div');
  const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  let para = [];
  const flushPara = () => {
    if (para.length) out.append(h('p', null, inlineMd(para.join('\n'))));
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (/^```/.test(line)) {
      flushPara();
      const code = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      i++;
      out.append(h('pre', null, h('code', null, code.join('\n'))));
      continue;
    }
    if (!line.trim()) { flushPara(); i++; continue; }
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) {
      flushPara();
      out.append(h('h' + Math.min(6, m[1].length + 2), null, inlineMd(m[2])));
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushPara(); out.append(h('hr')); i++; continue; }
    if (/^>\s?/.test(line)) {
      flushPara();
      const q = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ''));
      out.append(h('blockquote', null, renderMarkdown(q.join('\n'))));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushPara();
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const isSep = (r) => cells(r).every((c) => /^:?-{2,}:?$/.test(c));
      const head = rows.length > 1 && isSep(rows[1]) ? cells(rows[0]) : null;
      const bodyRows = (head ? rows.slice(2) : rows).filter((r) => !isSep(r));
      out.append(h('table', { class: 'md-table' },
        head ? h('thead', null, h('tr', null, head.map((c) => h('th', null, inlineMd(c))))) : null,
        h('tbody', null, bodyRows.map((r) => h('tr', null, cells(r).map((c) => h('td', null, inlineMd(c))))))));
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flushPara();
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const list = h(ordered ? 'ol' : 'ul');
      while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) {
        const raw = lines[i++];
        const num = (raw.match(/^\s*(\d+)[.)]/) || [])[1];
        const text = raw.replace(/^\s*([-*+]|\d+[.)])\s+/, '');
        const cb = text.match(/^\[( |x|X)\]\s*(.*)$/);
        // Template placeholders ("1. ", "- ", "- [ ] ") have no text yet: leave them out.
        if (!(cb ? cb[2] : text).trim()) continue;
        list.append(cb
          ? h('li', { class: 'md-check' }, h('input', { type: 'checkbox', checked: cb[1] !== ' ', disabled: true }), ' ', inlineMd(cb[2]))
          : h('li', { value: ordered && num ? num : null }, inlineMd(text)));
      }
      if (list.children.length) out.append(list);
      continue;
    }
    para.push(line);
    i++;
  }
  flushPara();
  return out;
}

function inlineMd(text) {
  const frag = document.createDocumentFragment();
  // Underscore emphasis only at word edges, so snake_case_names stay intact.
  const re = /(\*\*([^*]+)\*\*|(?<!\w)__([^_]+)__(?!\w)|\*([^*\s][^*]*)\*|(?<!\w)_([^_\s][^_]*)_(?!\w)|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\n)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) frag.append(text.slice(last, m.index));
    if (m[2] || m[3]) frag.append(h('strong', null, inlineMd(m[2] || m[3])));
    else if (m[4] || m[5]) frag.append(h('em', null, inlineMd(m[4] || m[5])));
    else if (m[6]) frag.append(h('code', null, m[6]));
    else if (m[7]) {
      const url = m[8];
      frag.append(/^https?:\/\//i.test(url)
        ? h('a', { href: '#', title: url, onclick: (e) => { e.preventDefault(); guard(() => api.shell.url(url)); } }, m[7])
        : m[7]);
    } else frag.append(h('br'));
    last = re.lastIndex;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}

// ---- design doc sections: who writes each one, its status and due date
const SECTION_STATUS = { draft: 'Draft', review: 'In review', done: 'Done' };
// names: people to suggest; me: this PC's user name (for "Me").
function sectionMetaRow(sec, onChange, names, me) {
  const set = (k, v) => {
    if (v) sec[k] = v; else delete sec[k];
    onChange();
  };
  const who = h('input', { type: 'text', class: 'gdd-assignee', list: 'dl-section-people', value: sec.assignee || '', placeholder: 'Nobody', 'aria-label': 'Assigned to', 'data-fk': 'sec-assignee',
    onchange: (e) => set('assignee', e.target.value.trim().slice(0, 60)) });
  return h('div', { class: 'row gdd-meta' },
    h('label', { class: 'gdd-meta-field' }, h('span', null, 'Assigned to'), who,
      me && (sec.assignee || '').toLowerCase() !== me.toLowerCase() ? h('button', { class: 'btn small', type: 'button', title: `Assign to ${me}`, onclick: () => set('assignee', me) }, 'Me') : null,
      h('datalist', { id: 'dl-section-people' }, (names || []).map((n) => h('option', { value: n })))),
    h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Section status' },
      [['', 'Not started'], ...Object.entries(SECTION_STATUS)].map(([k, label]) =>
        h('button', { class: 'btn small' + ((sec.status || '') === k ? ' current' : ''), type: 'button', role: 'radio', 'aria-checked': String((sec.status || '') === k), onclick: () => set('status', k) }, label))),
    h('label', { class: 'gdd-meta-field' }, h('span', null, 'Due'),
      h('input', { type: 'date', value: sec.due || '', 'aria-label': 'Due date', onchange: (e) => set('due', e.target.value) })));
}
