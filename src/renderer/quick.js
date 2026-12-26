'use strict';
/* global window, document */
// "Edit with VG Builder": one design doc on its own, opened from Explorer's
// right-click menu on a project folder, a gdd.json or a Markdown note. It
// saves back to that file as you type. If the file is updated somewhere else
// (the main window, another PC, another app), saving stops and you choose
// which version to keep.
const api = window.vg;

// Names the undo helpers in common.js expect.
// gdd = { info, doc, sel, mode, dirty, ver, saving, savedAt, timer, history, conflict }
const state = { gdd: { info: null, doc: null, sel: null, mode: 'edit', dirty: false, ver: 0, saving: false, savedAt: null, timer: null, history: new Map(), conflict: null } };
const g = state.gdd;

// --------------------------------------------------------------- saving
function gddChanged() {
  if (g.conflict && !g.dirty) setTimeout(drawBanner); // its wording mentions unsaved changes
  g.dirty = true;
  g.ver++;
  updateStatus();
  clearTimeout(g.timer);
  if (!g.conflict) g.timer = setTimeout(() => flush(), 800);
}

// Save now. force: the user chose to keep their version over a newer one.
async function flush(force) {
  clearTimeout(g.timer);
  if (!g.doc || g.saving || (!g.dirty && !force) || (g.conflict && !force)) return;
  const ver = g.ver;
  g.saving = true;
  updateStatus();
  let r;
  try {
    r = await api.quick.save(g.doc, { force: !!force });
  } catch (e) {
    g.saving = false;
    updateStatus();
    toast(`Couldn't save: ${e.message}`, true, 8000);
    g.timer = setTimeout(() => flush(), 10e3); // try again later (e.g. the drive came back)
    return;
  }
  g.saving = false;
  if (r.changed) {
    g.conflict = { hash: r.hash };
    drawBanner();
  } else {
    g.conflict = null;
    g.savedAt = r.savedAt;
    if (g.ver === ver) g.dirty = false;
    else g.timer = setTimeout(() => flush(), 800); // typed while saving
    drawBanner();
  }
  updateStatus();
}

// Has the file been updated somewhere else?
async function checkForUpdate() {
  if (!g.info || g.saving || g.conflict || document.visibilityState !== 'visible') return;
  const r = await api.quick.check().catch(() => null);
  if (!r || !r.changed || g.saving || g.conflict) return;
  clearTimeout(g.timer);
  g.conflict = { hash: r.hash };
  drawBanner();
  updateStatus();
}
setInterval(checkForUpdate, 5e3);
window.addEventListener('focus', () => setTimeout(checkForUpdate, 300));
api.quick.onCheck(() => checkForUpdate());

async function load(fn, message) {
  const info = await guard(fn);
  if (!info) return;
  clearTimeout(g.timer);
  g.info = info;
  g.doc = info.doc;
  g.dirty = false;
  g.conflict = null;
  g.history.clear();
  g.savedAt = null;
  g.sel = g.doc && g.doc.sections.some((s) => s.id === g.sel) ? g.sel : g.doc && g.doc.sections[0] ? g.doc.sections[0].id : null;
  document.title = `${info.name}: design doc`;
  render();
  if (message) toast(message);
}

// ---------------------------------------------------------------- banner
function drawBanner() {
  const box = $('#quick-banner');
  if (box) box.replaceChildren(...[banner()].filter(Boolean));
}
function banner() {
  if (!g.conflict) return null;
  const where = g.info.project ? 'in VG Builder or on another PC' : 'by another app or PC';
  return h('div', { class: 'gdd-remote', role: 'alert' },
    h('div', { style: 'flex:1' },
      h('strong', null, 'This file has been updated.'), ' ',
      g.dirty
        ? `A newer version was saved ${where} while you were editing. Your changes here aren't saved yet.`
        : `A newer version was saved ${where}.`),
    h('button', { class: 'btn small primary', title: 'Show the newer version. Your unsaved changes here are discarded.', onclick: () => load(() => api.quick.open(), 'Showing the newer version.') }, 'Use newer version'),
    h('button', { class: 'btn small', title: 'Save the version in this window over the newer one.', onclick: async () => {
      await flush(true);
      if (!g.conflict) toast('Kept your version.');
    } }, 'Keep my version'));
}

// ---------------------------------------------------------------- status
function statusText() {
  if (!g.doc) return '';
  const words = g.doc.sections.reduce((n, s) => n + (s.body.match(/\S+/g) || []).length, 0);
  const saved = g.saving ? 'Saving…' : g.conflict ? 'Not saved: choose a version above' : g.dirty ? 'Unsaved changes' : g.savedAt ? `Saved ${new Date(g.savedAt).toLocaleTimeString()}` : 'No changes yet';
  const n = g.doc.sections.length;
  return `${words.toLocaleString()} word${words === 1 ? '' : 's'} · ${n} section${n === 1 ? '' : 's'} · ${saved}`;
}
function updateStatus() {
  const el = $('#gdd-status');
  if (el) el.textContent = statusText();
}

// ---------------------------------------------------------------- render
const SECTION_HINT = 'Text before the first heading';

function header() {
  const i = g.info;
  const where = i.project
    ? `Design doc of the project ${i.project.name}${i.project.shared ? ', kept in the shared folder' : ''}`
    : i.kind === 'md' ? 'Markdown note' : 'Design doc';
  return h('header', { class: 'quick-head' },
    h('div', { class: 'quick-id' },
      h('div', { class: 'quick-where' }, where),
      h('div', { class: 'quick-path ellipsis', title: i.file }, i.file)),
    h('button', { class: 'btn small', onclick: () => guard(() => api.quick.reveal()) }, 'Show in folder'),
    i.project ? h('button', { class: 'btn small', onclick: () => guard(() => api.quick.openInApp()) }, 'Open project in VG Builder') : null);
}

function copyNotice() {
  if (!g.info.isCopy) return null;
  return h('div', { class: 'quick-note' },
    h('span', { style: 'flex:1' }, 'This note is VG Builder\'s Markdown copy of a design doc. Changes made here aren\'t copied back, and the copy stops updating once it\'s edited.'),
    h('button', { class: 'btn small primary', onclick: () => load(() => api.quick.useProjectDoc()) }, 'Edit the design doc instead'));
}

function startPicker() {
  const i = g.info;
  return h('div', { style: 'max-width:760px;margin:30px auto;padding:0 24px' },
    h('h2', { style: 'margin-top:0' }, `Start a design doc for ${i.name}`),
    h('p', { class: 'muted' }, i.project
      ? 'This project doesn\'t have a design doc yet. Pick a starting point. It\'s saved as you type and shows up in VG Builder\'s Design Doc page.'
      : `There's no design doc in this folder yet. Pick a starting point. It's saved as you type, in ${i.file}.`),
    h('div', { class: 'cards' }, Object.entries(GDD_TEMPLATES).map(([k, t]) =>
      h('button', { class: 'card quick-card', onclick: () => {
        g.doc = {
          title: `${i.name}: Game Design Document`,
          sections: t.sections.map(([title, body]) => ({ id: newId(), title, body: body.replace('__TOOLS__', '**Tools**\n- ') })),
        };
        g.sel = g.doc.sections[0].id;
        gddChanged();
        render();
      } }, h('div', { style: 'font-weight:600;margin-bottom:4px' }, t.label), h('div', { class: 'lbl' }, t.desc), h('div', { class: 'lbl', style: 'margin-top:6px' }, `${t.sections.length} section${t.sections.length === 1 ? '' : 's'}`)))));
}

function render() {
  const root = $('#quick');
  if (!g.info) return;
  if (!g.doc) return root.replaceChildren(header(), h('div', { class: 'quick-body scroll' }, startPicker()));
  root.replaceChildren(header(), copyNotice() || '', h('div', { class: 'quick-body' }, editorView()));
}

function editorView() {
  const doc = g.doc;
  const sec = doc.sections.find((s) => s.id === g.sel) || doc.sections[0];
  if (sec) g.sel = sec.id;
  const restructure = () => {
    gddChanged();
    render();
  };
  const move = (i, d) => {
    const j = i + d;
    if (j < 0 || j >= doc.sections.length) return;
    [doc.sections[i], doc.sections[j]] = [doc.sections[j], doc.sections[i]];
    restructure();
  };
  const addSection = () => {
    const s = { id: newId(), title: 'New section', body: '' };
    const at = sec ? doc.sections.indexOf(sec) + 1 : doc.sections.length;
    doc.sections.splice(at, 0, s);
    g.sel = s.id;
    g.mode = 'edit';
    restructure();
    setTimeout(() => { const t = $('#gdd-sec-title'); if (t) { t.focus(); t.select(); } });
  };
  // A note with no headings at all is one section: the whole note.
  const hint = doc.sections.length === 1 ? 'Note text' : SECTION_HINT;
  const label = (s) => s.title || (s.noHeading ? hint : 'Untitled section');

  const outline = h('div', { class: 'gdd-outline' },
    h('div', { class: 'side-title' }, 'Sections', h('button', { class: 'btn small icon', title: 'Add section after the current one', onclick: addSection }, '+')),
    doc.sections.map((s, i) => h('div', { class: 'gdd-sec' + (s.id === g.sel ? ' active' : ''), 'data-sid': s.id, onclick: () => {
      g.sel = s.id;
      if (g.mode === 'preview') {
        const el = $(`[data-preview-sid="${CSS.escape(s.id)}"]`);
        if (el) return el.scrollIntoView({ behavior: 'smooth' });
      }
      render();
    } },
      h('span', { class: 'gdd-sec-num' }, i + 1),
      h('span', { class: 'gdd-sec-title ellipsis' + (!s.title && s.noHeading ? ' muted' : '') }, label(s)),
      s.status ? h('span', { class: `gdd-sec-status st-${s.status}`, title: SECTION_STATUS[s.status] }, SECTION_STATUS[s.status]) : null,
      s.assignee ? h('span', { class: 'gdd-sec-who muted ellipsis', title: `Assigned to ${s.assignee}` }, s.assignee.split(/\s+/)[0]) : null,
      h('span', { class: 'gdd-sec-tools' },
        h('button', { class: 'btn icon small', title: 'Move up', onclick: (e) => { e.stopPropagation(); move(i, -1); } }, '↑'),
        h('button', { class: 'btn icon small', title: 'Move down', onclick: (e) => { e.stopPropagation(); move(i, 1); } }, '↓')))));

  // A Markdown note without a "# Title" line keeps having none: its name is the file name.
  const title = g.info.titleLine
    ? h('input', { type: 'text', class: 'gdd-doc-title', value: doc.title, placeholder: 'Document title', 'aria-label': 'Document title', oninput: (e) => { doc.title = e.target.value; gddChanged(); } })
    : h('div', { class: 'gdd-doc-title quick-static-title', title: 'The note\'s name is its file name' }, g.info.name);

  const toolbar = h('div', { class: 'row gdd-toolbar' },
    h('div', { class: 'seg' },
      h('button', { class: 'btn small' + (g.mode === 'edit' ? ' current' : ''), onclick: () => { g.mode = 'edit'; render(); } }, 'Write'),
      h('button', { class: 'btn small' + (g.mode === 'preview' ? ' current' : ''), onclick: () => { g.mode = 'preview'; render(); } }, 'Preview')),
    h('div', { style: 'flex:1' }),
    h('button', { class: 'btn small', title: 'Save now (Ctrl+S)', onclick: () => flush() }, 'Save'));

  let editor;
  if (g.mode === 'preview') {
    editor = h('div', { class: 'gdd-preview md' },
      doc.sections.map((s) => h('section', { 'data-preview-sid': s.id },
        s.title || !s.noHeading ? h('h2', { title: 'Click to edit', style: 'cursor:pointer', onclick: () => { g.sel = s.id; g.mode = 'edit'; render(); } }, s.title || 'Untitled section') : null,
        renderMarkdown(s.body))));
  } else if (!sec) {
    editor = h('div', { class: 'empty' }, h('button', { class: 'btn primary', onclick: addSection }, 'Add a section'));
  } else {
    const body = h('textarea', {
      class: 'gdd-body', spellcheck: 'true', 'data-sid': sec.id, value: sec.body,
      'aria-label': `Text of section ${label(sec)}`,
      placeholder: 'Write in plain text or Markdown: **bold**, *italic*, # headings, - lists, - [ ] checklists, | tables |\n\nCtrl+] / Ctrl+[ indent and outdent lines. Ctrl+Z / Ctrl+Y undo and redo. Ctrl+S saves now.',
      oninput: (e) => { sec.body = e.target.value; gddChanged(); },
      onbeforeinput: (e) => {
        if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
          e.preventDefault();
          return gddUndoRedo(e.target, e.inputType === 'historyRedo');
        }
        const kind = /^delete/.test(e.inputType) ? 'delete' : /Paste|Drop|Cut|insertParagraph|insertLineBreak|Replacement/.test(e.inputType) ? 'force' : 'insert';
        gddRecord(e.target, kind);
      },
      onkeydown: (e) => {
        if (!e.ctrlKey || e.altKey) return;
        const k = e.key.toLowerCase();
        if (k === 'z' && !e.shiftKey) { e.preventDefault(); gddUndoRedo(e.target, false); }
        else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); gddUndoRedo(e.target, true); }
        else if (e.key === ']' || e.code === 'BracketRight') { e.preventDefault(); gddIndent(e.target, 1); }
        else if (e.key === '[' || e.code === 'BracketLeft') { e.preventDefault(); gddIndent(e.target, -1); }
      },
    });
    editor = h('div', { class: 'gdd-edit' },
      h('div', { class: 'row', style: 'gap:6px;margin-bottom:8px' },
        h('input', { type: 'text', id: 'gdd-sec-title', class: 'gdd-sec-title-input', value: sec.title, placeholder: sec.noHeading ? `${hint} (type a title to give it a heading)` : 'Section title', 'aria-label': 'Section title', oninput: (e) => {
          sec.title = e.target.value;
          const el = $(`.gdd-sec[data-sid="${CSS.escape(sec.id)}"] .gdd-sec-title`);
          if (el) el.textContent = label(sec);
          gddChanged();
        } }),
        h('select', { style: 'flex:none;width:auto', value: '', 'aria-label': 'Insert', onchange: (e) => {
          const v = e.target.value;
          e.target.value = '';
          const snippets = { check: '- [ ] ', table: '| Column | Column |\n|---|---|\n|  |  |', heading: '### ', date: new Date().toLocaleDateString() };
          if (snippets[v] != null) insertAtCursor(body, snippets[v]);
        } },
          h('option', { value: '' }, 'Insert…'),
          h('option', { value: 'check' }, 'Checklist item'),
          h('option', { value: 'table' }, 'Table'),
          h('option', { value: 'heading' }, 'Sub-heading'),
          h('option', { value: 'date' }, 'Today\'s date')),
        h('button', { class: 'btn small danger', style: 'flex:none', onclick: async () => {
          if (!(await confirmBox('Delete section', `Delete the section "${label(sec)}" and its text?`, 'Delete'))) return;
          const i = doc.sections.indexOf(sec);
          doc.sections.splice(i, 1);
          g.history.delete(sec.id);
          g.sel = (doc.sections[i] || doc.sections[i - 1] || {}).id || null;
          restructure();
        } }, 'Delete section')),
      g.info.kind === 'json' ? sectionMetaRow(sec, () => { gddChanged(); render(); }, g.info.people, g.info.me) : null,
      body);
  }

  return h('div', { class: 'gdd' },
    outline,
    h('div', { class: 'gdd-main' },
      title, toolbar,
      h('div', { id: 'quick-banner' }, banner()),
      editor,
      h('div', { class: 'muted gdd-status', id: 'gdd-status' }, statusText())));
}

// ------------------------------------------------------------------ boot
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === 's') {
    e.preventDefault();
    flush();
  }
});

// Closing: save what's pending. With a version still to choose, the main
// process asks before discarding the unsaved changes.
window.addEventListener('beforeunload', (e) => {
  if (g.conflict && g.dirty) {
    e.preventDefault();
    e.returnValue = '';
    return;
  }
  if (g.dirty) flush();
});

load(() => api.quick.open());
