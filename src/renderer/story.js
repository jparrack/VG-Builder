'use strict';
/* global window, document */
// Story Builder: the Story page. Four parts, saved together in
// .vgbuilder/story.json (shared folder and backups like the design doc):
//   Bible     characters, locations, factions, items, lore; linked assets and entries
//   Outline   acts > chapters > scenes. A scene has notes (status, cast, assets,
//             its dialogues and quests) and a script page (script.js)
//   Timeline  world history in world order, or in the order the player learns it
//   Dialogue  branching dialogue and quest graphs, play-through, JSON export
// Loaded before app.js; uses its globals (state, api, h, render…) only when called.

const STORY_TYPES = {
  character: { label: 'Characters', one: 'Character', color: '#7c6cff' },
  location: { label: 'Locations', one: 'Location', color: '#3fbf7f' },
  faction: { label: 'Factions', one: 'Faction', color: '#e6a23c' },
  item: { label: 'Items', one: 'Item', color: '#3fa7d6' },
  lore: { label: 'Lore', one: 'Lore', color: '#c86fd6' },
};
const STORY_PARTS = { bible: 'Story bible', outline: 'Outline & script', timeline: 'Timeline', dialogue: 'Dialogue & quests' };
const LEVELS = ['Act', 'Chapter', 'Scene'];
const SCENE_STATUS = { idea: 'Idea', draft: 'Draft', done: 'Done' };
const NODE_LABELS = {
  dialogue: { start: 'Start', line: 'Line', choice: 'Choice', check: 'Check', set: 'Set', end: 'End' },
  quest: { start: 'Start', line: 'Objective', choice: 'Player choice', check: 'Check', set: 'Reward / effect', end: 'Complete' },
};
const NODE_HELP = {
  start: 'Where it begins.',
  line: 'Someone says something (dialogue) or the player has a goal (quest).',
  choice: 'The player picks one option. Each arrow out of it is an option: name it in the arrow\'s Label.',
  check: 'Branch on a condition. Put the condition on each arrow, such as has_key, or else.',
  set: 'Change the game state, such as met_mira = true or give 50 gold.',
  end: 'The conversation or quest ends here.',
};
const NODE_W = 220;
const nodeW = (n) => (n.type === 'start' || n.type === 'end' ? 130 : NODE_W);
// "else" reads as "Otherwise"; anything else as "if …".
const condText = (c, cap) => (/^\s*(else|otherwise)\s*$/i.test(c) ? (cap ? 'Otherwise' : 'otherwise') : `${cap ? 'If' : 'if'} ${c}`);

// ------------------------------------------------------------------ state
// state.story = { pid, loading, data, dirty, saving, savedAt, timer, remote, dismissedHash, sel: {...} }
function storyOf(pid) {
  return state.story && state.story.pid === pid ? state.story : null;
}

async function loadStory(pid = state.pid) {
  const st = { pid, loading: true, data: null, dirty: false, saving: false, savedAt: null, timer: null, remote: null, dismissedHash: null, sel: { bible: null, outline: null, timeline: null, graph: null, node: null, edge: null }, typeFilter: '', search: '', order: 'world' };
  state.story = st;
  const data = await guard(() => api.story.get(pid));
  if (state.story !== st) return st;
  st.loading = false;
  st.data = data || { entries: [], outline: [], timeline: [], graphs: [] };
  st.savedAt = data ? data.updatedAt : null;
  if (state.view === 'story' && state.pid === pid) renderMain();
  if (state.view === 'assets' && state.pid === pid) renderDetail();
  return st;
}
// The story for the open project, loading it if needed (for Insert… and the asset pane).
async function storyData(pid = state.pid) {
  const st = storyOf(pid);
  if (st && !st.loading) return st.data;
  return (await loadStory(pid)).data;
}

function storyChanged() {
  const st = state.story;
  if (!st || !st.data) return;
  if (st.remote && !st.dirty) setTimeout(drawStoryBanner);
  st.dirty = true;
  updateStoryStatus();
  clearTimeout(st.timer);
  if (!st.remote) st.timer = setTimeout(flushStory, 800);
}

// force: keep this window's version over a newer one.
function flushStory(opts = {}) {
  const st = state.story;
  if (!st || !st.dirty || !st.data) return;
  clearTimeout(st.timer);
  st.dirty = false;
  st.saving = true;
  updateStoryStatus();
  const { pid, data } = st;
  return guard(() => api.story.save(pid, data, { force: !!opts.force })).then((saved) => {
    st.saving = false;
    if (saved && saved.conflict) {
      st.data = { entries: saved.entries, outline: saved.outline, timeline: saved.timeline, graphs: saved.graphs };
      st.savedAt = saved.updatedAt;
      st.remote = null;
      if (state.story === st && state.view === 'story' && state.pid === pid) renderMain();
      return;
    }
    if (saved) st.savedAt = saved.updatedAt;
    else st.dirty = true;
    updateStoryStatus();
  });
}

function storyStatusText() {
  const st = state.story;
  if (!st || !st.data) return '';
  return st.saving ? 'Saving…' : st.remote ? 'Not saved: choose a version below' : st.dirty ? 'Unsaved changes' : st.savedAt ? `Saved ${new Date(st.savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
}
function updateStoryStatus() {
  const el = $('#story-status');
  if (el) el.textContent = storyStatusText();
}

// ---- updated somewhere else (another PC with a shared folder, a restore…)
async function storyCheckRemote(opts = {}) {
  const st = state.story;
  if (!st || !st.data || st.loading || st.saving || st.remote || (!opts.anyView && state.view !== 'story') || state.page !== 'project' || st.pid !== state.pid) return;
  if (document.visibilityState !== 'visible') return;
  const r = await api.story.check(st.pid).catch(() => null);
  if (!r || !r.changed || state.story !== st || st.saving) return;
  const typing = $('.story') && $('.story').contains(document.activeElement) && isTyping();
  if (!st.dirty && !typing) return storyReload('The story was updated somewhere else.');
  if (r.hash === st.dismissedHash) return;
  clearTimeout(st.timer);
  st.remote = { hash: r.hash };
  drawStoryBanner();
  updateStoryStatus();
}
async function storyReload(message) {
  const st = state.story;
  const data = await guard(() => api.story.get(st.pid));
  if (!data || state.story !== st) return;
  clearTimeout(st.timer);
  st.data = data;
  st.dirty = false;
  st.remote = null;
  st.savedAt = data.updatedAt;
  if (state.view === 'story' && state.pid === st.pid) renderMain();
  if (message) toast(message);
}
function drawStoryBanner() {
  const box = $('#story-remote');
  if (box) box.replaceChildren(...[storyBanner()].filter(Boolean));
}
function storyBanner() {
  const st = state.story;
  if (!st || !st.remote) return null;
  return h('div', { class: 'gdd-remote story-remote', role: 'alert' },
    h('div', { style: 'flex:1' }, h('strong', null, 'This file has been updated.'), ' ',
      st.dirty ? 'A newer version of the story was saved (on another PC or by Claude) while you were editing. Your changes here aren\'t saved yet.' : 'A newer version of the story was saved on another PC or by Claude.'),
    h('button', { class: 'btn small primary', title: 'Show the newer version. Your unsaved changes here are discarded.', onclick: () => storyReload('Showing the newer version.') }, 'Use newer version'),
    h('button', { class: 'btn small', title: 'Save the version in this window over the newer one.', onclick: () => {
      st.remote = null;
      st.dirty = true;
      drawStoryBanner();
      flushStory({ force: true });
      toast('Kept your version.');
    } }, 'Keep my version'));
}
setInterval(storyCheckRemote, 15e3);
window.addEventListener('focus', () => setTimeout(storyCheckRemote, 300));
window.addEventListener('beforeunload', () => flushStory());

// ---------------------------------------------------------------- helpers
const entryById = (d, id) => d.entries.find((e) => e.id === id);
const entryName = (e) => e.name || `Unnamed ${STORY_TYPES[e.type].one.toLowerCase()}`;
const blockTitle = (b) => b.title || `Untitled ${LEVELS[b.level].toLowerCase()}`;

function entryChip(d, id, onRemove) {
  const e = entryById(d, id);
  if (!e) return null;
  return h('span', { class: 'chip story-chip', style: `--dot:${STORY_TYPES[e.type].color}` },
    h('button', { class: 'story-chip-name', title: `Open ${entryName(e)} in the story bible`, onclick: () => openEntry(e.id) }, entryName(e)),
    onRemove ? h('button', { title: 'Remove', 'aria-label': `Remove ${entryName(e)}`, onclick: onRemove }, '×') : null);
}
function openEntry(id) {
  const st = state.story;
  st.sub = 'bible';
  setUiPref('storyPart', 'bible');
  st.sel.bible = id;
  st.typeFilter = '';
  st.search = '';
  render();
}

// Numbers: acts "2", chapters "2.3", scenes "2.3.1", or "2.1" for a scene
// directly in an act (no chapter yet). Counted in order.
function outlineNumbers(outline) {
  let act = 0;
  let ch = 0;
  let sc = 0;
  let inChapter = false;
  return outline.map((b) => {
    if (b.level === 0) { act++; ch = 0; sc = 0; inChapter = false; return String(act || 1); }
    if (b.level === 1) { ch++; sc = 0; inChapter = true; return `${act || 1}.${ch}`; }
    sc++;
    return inChapter ? `${act || 1}.${ch}.${sc}` : `${act || 1}.${sc}`;
  });
}
const outlineLabel = (b, num) => (b.level === 0 ? `Act ${num}` : b.level === 1 ? `Chapter ${num}` : `Scene ${num}`);
// A block and everything nested under it.
function blockEnd(outline, i) {
  let j = i + 1;
  while (j < outline.length && outline[j].level > outline[i].level) j++;
  return j;
}

// A scene's dialogues and quests.
const sceneGraphs = (d, b) => (b.graphs || []).map((id) => d.graphs.find((g) => g.id === id)).filter(Boolean);
// The small line under a scene in the list: where and who, then what's written for it.
function sceneMeta(d, b) {
  const es = b.entries.map((id) => entryById(d, id)).filter(Boolean);
  const cast = es.filter((e) => e.type !== 'location');
  const names = [...es.filter((e) => e.type === 'location'), ...cast.slice(0, 4)].map(entryName).join(', ') + (cast.length > 4 ? ` +${cast.length - 4}` : '');
  const gs = sceneGraphs(d, b);
  const n = (k) => gs.filter((g) => g.kind === k).length;
  return [names, b.level === 2 ? scriptMeta(b) : '', n('dialogue') ? plural(n('dialogue'), 'dialogue') : '', n('quest') ? plural(n('quest'), 'quest') : ''].filter(Boolean).join(' · ');
}
// Show an act, chapter or scene; tab: 'notes' or 'script', or as it was.
function openScene(st, id, tab) {
  st.sub = 'outline';
  setUiPref('storyPart', 'outline');
  st.sel.outline = id;
  st.scriptRead = false;
  if (tab) st.sceneTab = tab;
  renderMain();
}
function openGraph(st, g) {
  st.sub = 'dialogue';
  setUiPref('storyPart', 'dialogue');
  Object.assign(st.sel, { graph: g.id, node: null, edge: null });
  renderMain();
}
const graphLabel = (g) => `${g.kind === 'quest' ? 'Quest' : 'Dialogue'}: ${g.name || 'Untitled'}`;

function assetByRel(rel) {
  return buildItems().find((i) => i.kind !== 'external' && i.rel === rel) || null;
}
function goToAsset(rel) {
  flushStory();
  state.view = 'assets';
  state.filters = emptyFilters();
  select1('f:' + rel);
}

// Linked assets: thumbnails, click to open in Assets.
function assetLinks(rels, onChange) {
  return h('div', null,
    h('div', { class: 'story-assets' }, rels.map((rel) => {
      const item = assetByRel(rel);
      return h('div', { class: 'story-asset' + (item ? '' : ' missing'), title: rel },
        h('button', { class: 'story-asset-open', onclick: () => item && goToAsset(rel), disabled: !item },
          h('div', { class: 'story-asset-thumb' }, item ? thumbFor(item) : h('span', { class: 'muted' }, '?')),
          h('div', { class: 'ellipsis' }, rel.split('/').pop()),
          item ? null : h('div', { class: 'muted', style: 'font-size:11px' }, 'Not found')),
        h('button', { class: 'btn icon small story-asset-x', title: 'Unlink', 'aria-label': `Unlink ${rel}`, onclick: () => onChange(rels.filter((r) => r !== rel)) }, '×'));
    })),
    h('button', { class: 'btn small', onclick: async () => {
      const picked = await pickAssets(rels);
      if (picked) onChange(picked);
    } }, rels.length ? 'Link more assets…' : 'Link assets…'));
}

// opts.single: pick one (returns [rel] or []); opts.title; opts.images: images first.
function pickAssets(current, opts = {}) {
  const chosen = new Set(current);
  const items = buildItems().filter((i) => i.kind === 'file' && (!opts.images || IMAGE_EXTS.has(i.ext)));
  if (!items.length) {
    toast(opts.images ? 'No images found in the project yet (PNG, JPG and similar).' : 'No assets found yet: scan the project first (File > Rescan project folder).', true);
    return Promise.resolve(null);
  }
  const listBox = h('div', { class: 'story-pick-list' });
  const count = h('span', { class: 'muted' });
  const draw = (q) => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = items.filter((i) => words.every((w) => i.rel.toLowerCase().includes(w)));
    hits.sort((a, b) => Number(chosen.has(b.rel)) - Number(chosen.has(a.rel)) || ART_ORDER.indexOf(a.category) - ART_ORDER.indexOf(b.category) || a.rel.localeCompare(b.rel));
    listBox.replaceChildren(...hits.slice(0, 200).map((i) => {
      const cb = h('input', { type: opts.single ? 'radio' : 'checkbox', name: opts.single ? 'pick-one' : null, checked: chosen.has(i.rel), onchange: (e) => {
        if (opts.single) chosen.clear();
        if (e.target.checked) chosen.add(i.rel); else chosen.delete(i.rel);
        count.textContent = opts.single ? (chosen.size ? [...chosen][0] : 'None chosen') : `${chosen.size} linked`;
      } });
      return h('label', { class: 'story-pick-row' }, cb, h('div', { class: 'story-pick-thumb' }, thumbFor(i)), h('div', { class: 'ellipsis' }, h('div', { class: 'ellipsis' }, i.name), h('div', { class: 'muted ellipsis', style: 'font-size:11px' }, i.rel)));
    }), hits.length > 200 ? h('div', { class: 'muted', style: 'padding:8px' }, `${hits.length - 200} more: type to narrow down.`) : '', hits.length ? '' : h('div', { class: 'muted', style: 'padding:8px' }, 'No matching assets.'));
  };
  const search = h('input', { type: 'search', placeholder: 'Search assets by name or folder', 'data-no-enter': '1', oninput: (e) => draw(e.target.value) });
  count.textContent = opts.single ? (chosen.size ? [...chosen][0] : 'None chosen') : `${chosen.size} linked`;
  draw('');
  return modal({ title: opts.title || 'Link assets', wide: true, body: h('div', null, search, listBox, count), actions: [{ label: 'Cancel', value: null }, { label: 'Done', primary: true, onClick: () => [...chosen] }] });
}

function pickEntries(current, { types, title } = {}) {
  const d = state.story.data;
  const chosen = new Set(current);
  const pool = d.entries.filter((e) => !types || types.includes(e.type));
  const listBox = h('div', { class: 'story-pick-list' });
  const draw = (q) => {
    const hits = pool.filter((e) => !q || entryName(e).toLowerCase().includes(q.toLowerCase()));
    listBox.replaceChildren(...hits.map((e) => h('label', { class: 'story-pick-row' },
      h('input', { type: 'checkbox', checked: chosen.has(e.id), onchange: (ev) => { if (ev.target.checked) chosen.add(e.id); else chosen.delete(e.id); } }),
      h('span', { class: 'story-dot', style: `--dot:${STORY_TYPES[e.type].color}` }),
      h('div', { class: 'ellipsis' }, entryName(e), h('span', { class: 'muted' }, ` · ${STORY_TYPES[e.type].one}`)))),
    hits.length ? '' : h('div', { class: 'muted', style: 'padding:8px' }, pool.length ? 'No matches.' : 'The story bible is empty: add characters, locations and more in the Story bible first.'));
  };
  draw('');
  return modal({ title: title || 'Link story bible entries', body: h('div', null, h('input', { type: 'search', placeholder: 'Search', 'data-no-enter': '1', oninput: (e) => draw(e.target.value) }), listBox), actions: [{ label: 'Cancel', value: null }, { label: 'Done', primary: true, onClick: () => [...chosen] }] });
}

function entryLinks(ids, onChange, opts) {
  const d = state.story.data;
  return h('div', null,
    h('div', { class: 'story-chips' }, ids.map((id) => entryChip(d, id, () => onChange(ids.filter((x) => x !== id))))),
    h('button', { class: 'btn small', onclick: async () => {
      const picked = await pickEntries(ids, opts);
      if (picked) onChange(picked);
    } }, ids.length ? 'Change…' : 'Add…'));
}

// A text field that saves as you type without redrawing (keeps the cursor).
function storyInput(obj, key, attrs = {}, after) {
  const tag = attrs.multiline ? 'textarea' : 'input';
  const a = { ...attrs };
  delete a.multiline;
  return h(tag, { type: tag === 'input' ? 'text' : null, ...a, value: obj[key], oninput: (e) => { obj[key] = e.target.value; storyChanged(); if (after) after(e.target.value); } });
}

// ------------------------------------------------------------------- view
// The page header's part: the sections, whether it's saved, and Export.
function storyTabs() {
  const st = storyOf(state.pid);
  if (!st || st.loading) return null;
  if (!st.sub) {
    const last = uiPref('storyPart', 'bible');
    if (last === 'script') st.sceneTab = 'script'; // its own part before 0.14
    st.sub = last === 'script' ? 'outline' : STORY_PARTS[last] ? last : 'bible';
  }
  const d = st.data;
  const count = { bible: d.entries.length, outline: d.outline.length, timeline: d.timeline.length, dialogue: d.graphs.length };
  return h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Story' }, Object.entries(STORY_PARTS).map(([k, label]) =>
    h('button', { class: 'tab' + (st.sub === k ? ' active' : ''), role: 'tab', 'aria-selected': String(st.sub === k), onclick: () => { st.sub = k; setUiPref('storyPart', k); renderMain(); } }, label,
      h('span', { class: 'story-nav-count' }, count[k] || ''))));
}
function storyActions() {
  const st = storyOf(state.pid);
  if (!st || st.loading) return null;
  const d = st.data;
  const any = d.entries.length || d.outline.length || d.timeline.length || d.graphs.length;
  return [
    h('span', { class: 'muted page-status', id: 'story-status', role: 'status' }, storyStatusText()),
    any ? exportButton(storyExports) : null,
  ];
}
function storyExports() {
  const st = state.story;
  const d = st.data;
  const slug = (s) => (s || 'untitled').replace(/[^\w-]+/g, '_');
  const save = async (name, text) => {
    flushStory();
    const p = await guard(() => api.saveFile(`${slug(state.meta.name)}_${name}`, text));
    if (p) savedToast(p);
  };
  const g = st.sub === 'dialogue' && d.graphs.find((x) => x.id === st.sel.graph);
  const nums = outlineNumbers(d.outline);
  return [
    ...(g ? [{ label: `This ${g.kind} for your engine`, hint: '.json', run: () => save(`${slug(g.name)}.json`, JSON.stringify(graphExport(d, g), null, 2)) }, null] : []),
    { label: 'Script for screenwriting apps', hint: '.fountain', off: !d.outline.some((b) => b.level === 2 && hasScript(b)),
      run: () => save('Script.fountain', scriptDocument(state.meta.name, d, d.outline.map((b, i) => `${outlineLabel(b, nums[i])}: ${blockTitle(b)}`))) },
    { label: 'Story bible, outline and timeline', hint: '.md', run: () => save('Story.md', storyMarkdown(d)) },
  ];
}

function viewStory() {
  let st = storyOf(state.pid);
  if (!st) {
    loadStory();
    return h('div', { class: 'empty' }, 'Loading…');
  }
  if (st.loading) return h('div', { class: 'empty' }, 'Loading…');
  const d = st.data;
  const part = { bible: viewBible, outline: viewOutline, timeline: viewTimeline, dialogue: viewDialogue }[st.sub](st, d);
  return h('div', { class: 'story' },
    h('div', { id: 'story-remote' }, storyBanner()),
    h('div', { class: 'story-part story-' + st.sub }, part));
}

// Nothing here yet: what this part is for, and one way to start.
const storyEmpty = (title, text, primary, ...others) => h('div', { class: 'story-solo' }, h('div', { class: 'story-start' },
  h('h2', null, title),
  h('p', { class: 'muted' }, text),
  h('button', { class: 'btn primary', onclick: primary[1] }, primary[0]),
  others.length ? h('div', { class: 'story-start-more muted' }, 'Or ', others.map(([label, fn], i) => [i ? (i === others.length - 1 ? ' or ' : ', ') : null, h('button', { class: 'linklike', onclick: fn }, label)])) : null));

// Two panes: a list on the left, the selected item's editor on the right.
function storyPanes(list, editor) {
  const st = state.story;
  const items = h('div', { class: 'story-list' }, list);
  const ed = h('div', { class: 'story-editor' }, editor);
  requestAnimationFrame(() => {
    const scroller = items.querySelector('.story-items');
    if (scroller) keepScroll(scroller, st.sub + ':list');
    keepScroll(ed, st.sub + ':editor:' + (st.sel[st.sub] || '') + (st.sub === 'outline' ? (st.scriptRead ? ':all' : ':' + (st.sceneTab || 'notes')) : ''));
  });
  return [items, ed];
}
// Redraws replace the panes: put each back where it was scrolled to.
function keepScroll(el, key) {
  const st = state.story;
  st.scroll = st.scroll || {};
  const at = st.scroll[key];
  if (at) { el.scrollLeft = at[0]; el.scrollTop = at[1]; }
  el.addEventListener('scroll', () => { st.scroll[key] = [el.scrollLeft, el.scrollTop]; }, { passive: true });
}
let redrawGraphEdges = null;

// ------------------------------------------------------------------ bible
function viewBible(st, d) {
  const filter = st.typeFilter;
  const q = st.search.toLowerCase();
  const shown = d.entries.filter((e) => (!filter || e.type === filter) && (!q || `${e.name} ${e.summary} ${e.tags.join(' ')}`.toLowerCase().includes(q)));
  const add = (type) => {
    const e = { id: newId(), type, name: '', summary: '', body: '', tags: [], assets: [], links: [] };
    d.entries.push(e);
    st.sel.bible = e.id;
    st.search = '';
    if (st.typeFilter && st.typeFilter !== type) st.typeFilter = type;
    storyChanged();
    renderMain();
    setTimeout(() => { const n = $('#story-entry-name'); if (n) n.focus(); });
  };
  const sel = entryById(d, st.sel.bible) || shown[0] || null;
  if (sel) st.sel.bible = sel.id;

  const list = [
    h('div', { class: 'story-list-head' },
      h('input', { type: 'search', placeholder: 'Search the bible', value: st.search, 'aria-label': 'Search the story bible', oninput: (e) => {
        st.search = e.target.value;
        const pos = e.target.selectionStart;
        renderMain();
        const s = $('.story-list-head input[type=search]');
        if (s) { s.focus(); s.setSelectionRange(pos, pos); }
      } }),
      h('select', { 'aria-label': 'Add an entry', value: '', onchange: (e) => { const t = e.target.value; e.target.value = ''; if (t) add(t); } },
        h('option', { value: '' }, '+ New…'),
        Object.entries(STORY_TYPES).map(([k, t]) => h('option', { value: k }, t.one)))),
    h('div', { class: 'story-filters' },
      h('button', { class: 'chip-btn' + (!filter ? ' active' : ''), onclick: () => { st.typeFilter = ''; renderMain(); } }, `All ${d.entries.length}`),
      Object.entries(STORY_TYPES).map(([k, t]) => {
        const n = d.entries.filter((e) => e.type === k).length;
        return h('button', { class: 'chip-btn' + (filter === k ? ' active' : ''), style: `--dot:${t.color}`, onclick: () => { st.typeFilter = filter === k ? '' : k; renderMain(); } }, h('span', { class: 'story-dot' }), `${t.label} ${n}`);
      })),
    h('div', { class: 'story-items', role: 'listbox', 'aria-label': 'Entries' }, shown.length
      ? Object.keys(STORY_TYPES).filter((k) => shown.some((e) => e.type === k)).map((k) => [
        filter ? null : h('div', { class: 'story-group' }, STORY_TYPES[k].label),
        shown.filter((e) => e.type === k).sort((a, b) => entryName(a).localeCompare(entryName(b))).map((e) =>
          h('button', { class: 'story-item' + (e.id === st.sel.bible ? ' active' : ''), role: 'option', 'aria-selected': String(e.id === st.sel.bible), 'data-eid': e.id, onclick: () => { st.sel.bible = e.id; renderMain(); } },
            h('span', { class: 'story-dot', style: `--dot:${STORY_TYPES[e.type].color}` }),
            h('span', { class: 'ellipsis story-item-name' }, entryName(e)),
            e.assets.length ? h('span', { class: 'muted story-item-meta', title: plural(e.assets.length, 'linked asset') }, e.assets.length) : null)),
      ])
      : h('div', { class: 'muted story-list-empty' }, d.entries.length ? 'Nothing matches.' : 'No entries yet.')),
  ];

  if (!d.entries.length) {
    return storyEmpty('Start your story bible',
      'Keep everyone and everything in your story in one place: who they are, how they connect, and the art, models and voice lines that bring them to life.',
      ['Add a character', () => add('character')],
      ['a location', () => add('location')], ['a faction', () => add('faction')], ['an item', () => add('item')], ['some lore', () => add('lore')]);
  }
  if (!sel) return storyPanes(list, h('div', { class: 'empty' }, 'Choose an entry.'));
  return storyPanes(list, entryEditor(st, d, sel));
}

function entryEditor(st, d, e) {
  const t = STORY_TYPES[e.type];
  const relabel = () => {
    const el = $(`.story-item[data-eid="${CSS.escape(e.id)}"] .story-item-name`);
    if (el) el.textContent = entryName(e);
  };
  // Where it shows up elsewhere in the story.
  const nums = outlineNumbers(d.outline);
  const scenes = d.outline.map((b, i) => [b, nums[i]]).filter(([b]) => b.entries.includes(e.id));
  const events = d.timeline.filter((x) => x.entries.includes(e.id));
  const graphs = d.graphs.filter((g) => g.nodes.some((n) => n.speaker === e.id));
  const backlinks = d.entries.filter((x) => x.id !== e.id && x.links.includes(e.id) && !e.links.includes(x.id));
  const achs = achievementsFor(e.id);
  const said = e.type === 'character' ? scriptLinesOf(d, e) : [];
  let oldName = e.name;
  return h('div', { class: 'story-form' },
    h('div', { class: 'row story-form-head' },
      h('span', { class: 'story-type-pill', style: `--dot:${t.color}` }, t.one),
      h('div', { style: 'flex:1' }),
      h('select', { style: 'flex:none;width:auto', 'aria-label': 'Type', value: e.type, onchange: (ev) => { e.type = ev.target.value; storyChanged(); renderMain(); } },
        Object.entries(STORY_TYPES).map(([k, x]) => h('option', { value: k }, x.one))),
      h('button', { class: 'btn small danger', style: 'flex:none', onclick: async () => {
        if (!(await confirmBox(`Delete ${t.one.toLowerCase()}`, `Delete "${entryName(e)}"? It's also removed from scenes, timeline events, dialogue speakers and other entries' links.`, 'Delete'))) return;
        d.entries = d.entries.filter((x) => x !== e);
        for (const x of d.entries) x.links = x.links.filter((id) => id !== e.id);
        for (const b of d.outline) b.entries = b.entries.filter((id) => id !== e.id);
        for (const x of d.timeline) x.entries = x.entries.filter((id) => id !== e.id);
        for (const g of d.graphs) for (const n of g.nodes) if (n.speaker === e.id) n.speaker = '';
        st.sel.bible = null;
        storyChanged();
        renderMain();
      } }, 'Delete')),
    storyInput(e, 'name', { id: 'story-entry-name', class: 'story-title-input', placeholder: `${t.one} name`, 'aria-label': 'Name', onchange: () => {
      const n = renameInScripts(d, e, oldName);
      oldName = e.name;
      if (n) { storyChanged(); toast(`Renamed in ${plural(n, 'script line')} too.`); }
    } }, relabel),
    storyInput(e, 'summary', { class: 'story-summary', placeholder: 'One line: who or what this is', 'aria-label': 'Summary' }),
    h('label', { class: 'field' }, h('span', null, 'Notes'),
      storyInput(e, 'body', { multiline: true, class: 'story-body', spellcheck: 'true', placeholder: e.type === 'character' ? 'Backstory, personality, goals, how they speak, look…' : e.type === 'location' ? 'What it looks and sounds like, who lives there, what happens here…' : 'Markdown works here: **bold**, lists, tables…' })),
    h('div', { class: 'story-cols' },
      h('div', { class: 'field' }, h('span', { class: 'story-label' }, 'Linked assets'), assetLinks(e.assets, (v) => { e.assets = v; storyChanged(); renderMain(); })),
      h('div', { class: 'field' }, h('span', { class: 'story-label' }, 'Related entries'), entryLinks(e.links, (v) => { e.links = v.filter((id) => id !== e.id); storyChanged(); renderMain(); }, { title: `Related to ${entryName(e)}` }),
        backlinks.length ? h('div', { class: 'muted', style: 'margin-top:6px;font-size:12px' }, 'Linked from: ', backlinks.map((x) => entryChip(d, x.id))) : null),
      h('div', { class: 'field' }, h('span', { class: 'story-label' }, 'Tags'), tagEditor(e.tags, (tag) => { if (!e.tags.includes(tag)) e.tags.push(tag); storyChanged(); renderMain(); }, (tag) => { e.tags = e.tags.filter((x) => x !== tag); storyChanged(); renderMain(); }))),
    scenes.length || events.length || graphs.length || achs.length
      ? h('div', { class: 'field story-appears' }, h('span', { class: 'story-label' }, 'Appears in'),
        achs.map((x) => h('button', { class: 'linklike', onclick: () => openAchievement(x.id) }, `Achievement: ${achTitle(x)}`)),
        scenes.map(([b, n]) => h('button', { class: 'linklike', onclick: () => openScene(st, b.id, 'notes') }, `${outlineLabel(b, n)}: ${blockTitle(b)}`)),
        events.map((x) => h('button', { class: 'linklike', onclick: () => { st.sub = 'timeline'; st.sel.timeline = x.id; renderMain(); } }, `Timeline: ${x.when ? x.when + ', ' : ''}${x.title || 'Untitled event'}`)),
        graphs.map((g) => h('button', { class: 'linklike', onclick: () => openGraph(st, g) }, graphLabel(g))))
      : null,
    said.length ? h('div', { class: 'field story-appears' }, h('span', { class: 'story-label' }, `Says in the script (${plural(said.length, 'line')})`),
      h('div', { class: 'script-said' }, said.map((x, i) => [
        !i || said[i - 1].scene !== x.scene ? h('button', { class: 'linklike', onclick: () => openScene(st, x.scene.id, 'script') }, `${outlineLabel(x.scene, nums[d.outline.indexOf(x.scene)])}: ${blockTitle(x.scene)}`) : null,
        h('div', null, x.text)]))) : null);
}

// ---------------------------------------------------------------- outline
function viewOutline(st, d) {
  const o = d.outline;
  const nums = outlineNumbers(o);
  const sel = o.find((b) => b.id === st.sel.outline) || o.find((b) => b.level === 2) || o[0] || null;
  if (sel) st.sel.outline = sel.id;
  const open = (b) => openScene(st, b.id);
  const block = (level, title = '') => ({ id: newId(), level, title, summary: '', status: 'idea', entries: [], assets: [], graphs: [], script: [] });
  const add = (level) => {
    const b = block(level);
    const i = sel ? o.indexOf(sel) : -1;
    // After the selected block and what's nested in it, if the new one isn't nested under it.
    const at = i < 0 ? o.length : level <= sel.level ? blockEnd(o, i) : i + 1;
    o.splice(at, 0, b);
    storyChanged();
    open(b);
    setTimeout(() => { const n = $('#story-block-title'); if (n) n.focus(); });
  };
  const scenes = o.filter((b) => b.level === 2);
  const written = scenes.some(hasScript);
  const counts = Object.keys(SCENE_STATUS).map((k) => [k, scenes.filter((b) => b.status === k).length]);

  // Drag a row (with what's nested under it) to move it.
  let dragFrom = null;
  const moveBlock = (from, to) => {
    const end = blockEnd(o, from);
    if (to > from && to < end) return;
    const block = o.splice(from, end - from);
    const at = to > from ? to - block.length : to;
    o.splice(at, 0, ...block);
    storyChanged();
    renderMain();
  };
  const rows = o.map((b, i) => {
    const meta = sceneMeta(d, b);
    return h('div', { class: `story-row lvl-${b.level}` + (sel === b && !st.scriptRead ? ' active' : ''), draggable: 'true', tabindex: '0', 'data-bid': b.id,
      onclick: () => open(b),
      onkeydown: (e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter') open(b);
        if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); shift(b, e.key === 'ArrowUp' ? -1 : 1); }
      },
      ondragstart: (e) => { dragFrom = i; e.dataTransfer.effectAllowed = 'move'; },
      ondragover: (e) => { if (dragFrom != null) { e.preventDefault(); e.currentTarget.classList.add('drop'); } },
      ondragleave: (e) => e.currentTarget.classList.remove('drop'),
      ondrop: (e) => { e.preventDefault(); if (dragFrom != null && dragFrom !== i) moveBlock(dragFrom, i); dragFrom = null; } },
      h('span', { class: 'story-row-num' }, b.level === 0 ? `Act ${nums[i]}` : b.level === 1 ? `Ch ${nums[i]}` : nums[i]),
      h('div', { class: 'story-row-main' },
        h('div', { class: 'story-row-line' },
          h('span', { class: 'story-row-title ellipsis' }, blockTitle(b)),
          b.level === 2 ? h('span', { class: `pill status-${b.status}` }, SCENE_STATUS[b.status]) : null),
        h('div', { class: 'muted story-row-meta ellipsis', hidden: !meta }, meta)));
  });
  // Up/down: past the neighbouring block at the same level.
  function shift(b, dir) {
    const i = o.indexOf(b);
    if (dir < 0) {
      let j = i - 1;
      while (j >= 0 && o[j].level > b.level) j--;
      if (j >= 0) moveBlock(i, j);
    } else {
      const end = blockEnd(o, i);
      if (end < o.length) moveBlock(i, blockEnd(o, end));
    }
    setTimeout(() => { const r = $(`.story-row[data-bid="${CSS.escape(b.id)}"]`); if (r) r.focus(); });
  }

  const head = h('div', { class: 'story-outline-head' },
    h('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap' },
      h('button', { class: 'btn small', style: 'flex:none', onclick: () => add(0) }, '+ Act'),
      h('button', { class: 'btn small', style: 'flex:none', onclick: () => add(1) }, '+ Chapter'),
      h('button', { class: 'btn small primary', style: 'flex:none', onclick: () => add(2) }, '+ Scene')),
    scenes.length ? h('div', { class: 'story-progress', title: counts.map(([k, n]) => `${SCENE_STATUS[k]}: ${n}`).join(', ') },
      counts.map(([k, n]) => (n ? h('span', { class: `seg-${k}`, style: `flex:${n}` }) : null))) : null,
    scenes.length ? h('div', { class: 'muted', style: 'font-size:12px' }, counts.filter(([, n]) => n).map(([k, n]) => `${n} ${SCENE_STATUS[k].toLowerCase()}`).join(' · '), ' · ', h('span', { id: 'script-written' }, scriptProgress(d)),
      h('div', { 'data-written': '', hidden: !written, style: 'margin-top:4px' }, h('button', { class: 'linklike', 'aria-pressed': String(!!st.scriptRead), title: 'The whole script in play order', onclick: () => { st.scriptRead = !st.scriptRead; renderMain(); } }, st.scriptRead ? 'Back to the scene' : 'Read the whole script'))) : null);

  const list = [head, h('div', { class: 'story-items story-rows' }, rows.length ? rows : h('div', { class: 'muted story-list-empty' }, 'No acts or scenes yet.'),
    rows.length ? h('div', { class: 'muted story-hint' }, 'Drag a row to move it, with everything inside it. Alt+↑/↓ also moves the focused row.') : null)];

  if (!o.length) {
    return storyEmpty('Outline your story',
      'Lay it out in the order the player experiences it: acts, chapters and scenes. Each scene has notes, for what happens, who\'s in it and what it needs, and a script, for what is said and done.',
      ['Start with three acts', () => {
        o.push(block(0, 'Setup'), block(2, 'Opening scene'), block(0, 'Confrontation'), block(0, 'Resolution'));
        storyChanged();
        open(o[1]);
      }],
      ['add a single scene', () => { st.sceneTab = 'notes'; add(2); }],
      ['start writing a script', () => { st.sceneTab = 'script'; add(2); }]);
  }
  if (st.scriptRead && written) return storyPanes(list, scriptReader(d, nums, (b) => openScene(st, b.id, 'script')));
  st.scriptRead = false;
  return storyPanes(list, blockEditor(st, d, sel, nums[o.indexOf(sel)], shift));
}

function blockEditor(st, d, b, num, shift) {
  const o = d.outline;
  const relabel = () => {
    const el = $(`.story-row[data-bid="${CSS.escape(b.id)}"] .story-row-title`);
    if (el) el.textContent = blockTitle(b);
  };
  const scene = b.level === 2;
  const script = scene && st.sceneTab === 'script';
  const events = d.timeline.filter((x) => x.scene === b.id);
  const achs = achievementsFor(b.id);
  return h('div', { class: 'story-form' },
    h('div', { class: 'row story-form-head' },
      h('span', { class: 'story-type-pill' }, outlineLabel(b, num)),
      h('div', { style: 'flex:1' }),
      h('button', { class: 'btn small icon', style: 'flex:none', title: 'Move up', 'aria-label': 'Move up', onclick: () => shift(b, -1) }, '↑'),
      h('button', { class: 'btn small icon', style: 'flex:none', title: 'Move down', 'aria-label': 'Move down', onclick: () => shift(b, 1) }, '↓'),
      h('select', { style: 'flex:none;width:auto', 'aria-label': 'Level', value: String(b.level), onchange: (e) => { b.level = Number(e.target.value); storyChanged(); renderMain(); } },
        LEVELS.map((l, i) => h('option', { value: String(i) }, l))),
      h('button', { class: 'btn small danger', style: 'flex:none', onclick: async () => {
        const i = o.indexOf(b);
        const end = blockEnd(o, i);
        const inner = end - i - 1;
        if (!(await confirmBox(`Delete ${LEVELS[b.level].toLowerCase()}`, inner ? `Delete "${blockTitle(b)}" and the ${inner === 1 ? 'chapter or scene' : `${inner} chapters and scenes`} inside it${o.slice(i, end).some(hasScript) ? ', with their scripts' : ''}?` : `Delete "${blockTitle(b)}"${hasScript(b) ? ' and its script' : ''}?`, 'Delete'))) return;
        const gone = new Set(o.splice(i, end - i).map((x) => x.id));
        for (const x of d.timeline) if (gone.has(x.scene)) x.scene = '';
        st.sel.outline = (o[i] || o[i - 1] || {}).id || null;
        storyChanged();
        renderMain();
      } }, 'Delete')),
    storyInput(b, 'title', { id: 'story-block-title', class: 'story-title-input', placeholder: `${LEVELS[b.level]} title`, 'aria-label': 'Title' }, relabel),
    scene ? h('div', { class: 'scene-bar' },
      h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Scene' }, [['notes', 'Notes'], ['script', 'Script']].map(([k, label]) =>
        h('button', { class: 'tab' + (script === (k === 'script') ? ' active' : ''), role: 'tab', 'aria-selected': String(script === (k === 'script')), 'data-scene-tab': k, onclick: () => { st.sceneTab = k; renderMain(); const t = $(`[data-scene-tab="${k}"]`); if (t) t.focus(); } }, label))),
      h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Status' }, Object.entries(SCENE_STATUS).map(([k, label]) =>
        h('button', { class: 'btn small' + (b.status === k ? ' current' : ''), role: 'radio', 'aria-checked': String(b.status === k), onclick: () => { b.status = k; storyChanged(); renderMain(); } }, label)))) : null,
    script ? scriptScene(st, d, b) : [h('label', { class: 'field' }, h('span', null, b.level === 2 ? 'What happens' : 'Summary'),
      storyInput(b, 'summary', { multiline: true, class: 'story-body', spellcheck: 'true', placeholder: b.level === 2 ? 'What the player sees and does, what changes by the end of the scene…' : 'What this part of the story is about.' })),
    h('div', { class: 'story-cols' },
      h('div', { class: 'field' }, h('span', { class: 'story-label' }, 'Who and where'), entryLinks(b.entries, (v) => { b.entries = v; storyChanged(); renderMain(); }, { title: `Characters, locations and more in ${blockTitle(b)}` })),
      h('div', { class: 'field' }, h('span', { class: 'story-label' }, 'Assets needed'), assetLinks(b.assets, (v) => { b.assets = v; storyChanged(); renderMain(); })),
      graphLinks(st, d, b),
      achs.length ? h('div', { class: 'field' }, h('span', { class: 'story-label' }, 'Achievements'),
        achs.map((x) => h('button', { class: 'linklike', style: 'display:block', onclick: () => openAchievement(x.id) }, achTitle(x)))) : null,
      events.length ? h('div', { class: 'field' }, h('span', { class: 'story-label' }, 'Reveals'),
        events.map((x) => h('button', { class: 'linklike', style: 'display:block', onclick: () => { st.sub = 'timeline'; st.sel.timeline = x.id; renderMain(); } }, `${x.when ? x.when + ': ' : ''}${x.title || 'Untitled event'}`))) : null)]);
}

// The one list of a scene's dialogues and quests: open, take out, or add one.
function graphLinks(st, d, b) {
  const has = sceneGraphs(d, b);
  const others = d.graphs.filter((g) => !has.includes(g));
  const drop = async (g) => {
    if (g.scene === b.id) {
      if (!(await confirmBox('Take out of this scene', `"${g.name || 'Untitled'}" follows this scene's script. It keeps all its boxes, but later changes to the script won't reach it.`, 'Take out'))) return;
      unlinkGraph(g);
    }
    b.graphs = b.graphs.filter((id) => id !== g.id);
    storyChanged();
    renderMain();
  };
  const add = (v) => {
    if (v === 'script') {
      const g = buildDialogue(d, b);
      if (g) openGraph(st, g);
      return;
    }
    const isNew = v === 'dialogue' || v === 'quest';
    const g = isNew ? newGraph(d, v, blockTitle(b)) : d.graphs.find((x) => 'id:' + x.id === v);
    if (!g) return;
    b.graphs = [...(b.graphs || []), g.id];
    storyChanged();
    if (isNew) openGraph(st, g); else renderMain();
  };
  const canBuild = !linkedGraph(d, b) && hasScript(b) && spokenLines(d, b).length;
  return h('div', { class: 'field' }, h('span', { class: 'story-label' }, 'Dialogue and quests'),
    has.map((g) => h('div', { class: 'scene-graph' },
      h('button', { class: 'linklike', title: 'Open', onclick: () => openGraph(st, g) }, graphLabel(g)),
      g.scene === b.id ? h('span', { class: 'muted' }, 'follows the script') : null,
      h('button', { class: 'btn icon small', title: 'Take out of this scene', 'aria-label': `Take ${graphLabel(g)} out of this scene`, onclick: () => drop(g) }, '×'))),
    h('select', { class: 'small', 'aria-label': 'Add a dialogue or quest', value: '', onchange: (e) => { const v = e.target.value; e.target.value = ''; if (v) add(v); } },
      h('option', { value: '' }, 'Add…'),
      canBuild ? h('option', { value: 'script' }, 'Dialogue from this scene\'s script') : null,
      h('option', { value: 'dialogue' }, 'New dialogue'),
      h('option', { value: 'quest' }, 'New quest'),
      others.length ? h('optgroup', { label: 'Already made' }, others.map((g) => h('option', { value: 'id:' + g.id }, graphLabel(g)))) : null));
}
// A dialogue from the scene's spoken lines, that follows its script.
function buildDialogue(d, b) {
  const n = spokenLines(d, b).length;
  if (n > LINKED_MAX) { toast(`This scene has ${n.toLocaleString()} spoken lines, and a dialogue holds ${LINKED_MAX.toLocaleString()}. Split the scene first.`, true); return null; }
  const g = buildLinkedGraph(d, b, blockTitle(b), newId);
  storyChanged();
  return g;
}

// --------------------------------------------------------------- timeline
function viewTimeline(st, d) {
  const t = d.timeline;
  const sel = t.find((x) => x.id === st.sel.timeline) || null;
  const nums = outlineNumbers(d.outline);
  const sceneIdx = new Map(d.outline.map((b, i) => [b.id, i]));
  const add = () => {
    const x = { id: newId(), when: '', title: '', body: '', entries: [], scene: '' };
    t.splice(sel ? t.indexOf(sel) + 1 : t.length, 0, x);
    st.sel.timeline = x.id;
    st.order = 'world';
    storyChanged();
    renderMain();
    setTimeout(() => { const n = $('#story-event-when'); if (n) n.focus(); });
  };
  const player = st.order === 'player';
  // Player order: by the scene that reveals each event; events no scene reveals come last.
  const shown = player
    ? t.filter((x) => sceneIdx.has(x.scene)).sort((a, b) => sceneIdx.get(a.scene) - sceneIdx.get(b.scene) || t.indexOf(a) - t.indexOf(b))
    : t;
  const hidden = player ? t.filter((x) => !sceneIdx.has(x.scene)) : [];
  let dragFrom = null;
  const card = (x) => {
    const i = t.indexOf(x);
    const scene = d.outline[sceneIdx.get(x.scene)];
    return h('div', { class: 'story-event' + (x === sel ? ' active' : ''), tabindex: '0', 'data-tid': x.id, draggable: player ? null : 'true',
      onclick: () => { st.sel.timeline = x.id; renderMain(); },
      onkeydown: (e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter') { st.sel.timeline = x.id; renderMain(); }
        if (!player && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); move(x, e.key === 'ArrowUp' ? -1 : 1); }
      },
      ondragstart: () => { dragFrom = i; },
      ondragover: (e) => { if (dragFrom != null) { e.preventDefault(); e.currentTarget.classList.add('drop'); } },
      ondragleave: (e) => e.currentTarget.classList.remove('drop'),
      ondrop: (e) => { e.preventDefault(); if (dragFrom != null && dragFrom !== i) { const [m] = t.splice(dragFrom, 1); t.splice(i, 0, m); storyChanged(); renderMain(); } dragFrom = null; } },
      h('div', { class: 'story-event-when' }, x.when || '—'),
      h('div', { class: 'story-event-body' },
        h('div', { class: 'story-event-title ellipsis' }, x.title || 'Untitled event'),
        x.entries.length ? h('div', { class: 'muted ellipsis', style: 'font-size:12px' }, x.entries.map((id) => entryById(d, id)).filter(Boolean).map(entryName).join(', ')) : null,
        h('div', { class: 'muted', style: 'font-size:12px' }, scene ? `Revealed in ${outlineLabel(scene, nums[sceneIdx.get(x.scene)]).toLowerCase()}: ${blockTitle(scene)}` : 'Not revealed in any scene yet')));
  };
  function move(x, dir) {
    const i = t.indexOf(x);
    const j = i + dir;
    if (j < 0 || j >= t.length) return;
    [t[i], t[j]] = [t[j], t[i]];
    storyChanged();
    renderMain();
    setTimeout(() => { const r = $(`.story-event[data-tid="${CSS.escape(x.id)}"]`); if (r) r.focus(); });
  }

  const list = [
    h('div', { class: 'story-outline-head' },
      h('div', { class: 'row', style: 'gap:6px' },
        h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Order' },
          h('button', { class: 'btn small' + (!player ? ' current' : ''), role: 'radio', 'aria-checked': String(!player), title: 'When things happen in the world', onclick: () => { st.order = 'world'; renderMain(); } }, 'World order'),
          h('button', { class: 'btn small' + (player ? ' current' : ''), role: 'radio', 'aria-checked': String(player), title: 'When the player finds out, by the scene that reveals each event', onclick: () => { st.order = 'player'; renderMain(); } }, 'Player order')),
        h('div', { style: 'flex:1' }),
        h('button', { class: 'btn small primary', style: 'flex:none', onclick: add }, '+ Event'))),
    h('div', { class: 'story-items story-timeline' }, shown.map(card),
      hidden.length ? [h('div', { class: 'story-group' }, 'Not revealed in any scene'), hidden.map(card)] : null,
      t.length ? h('div', { class: 'muted story-hint' }, player ? 'Player order follows the outline. Set "Revealed in" on an event to place it.' : 'Drag an event to move it in time. Alt+↑/↓ also moves the focused event.') : h('div', { class: 'muted story-list-empty' }, 'No events yet.')),
  ];
  if (!t.length) {
    return storyEmpty('Build your world\'s timeline',
      'The history of your world, in the order things happened: wars, births, betrayals. Link each event to the scene that reveals it, then switch to Player order to see what the player learns, and when.',
      ['Add the first event', add]);
  }
  if (!sel) return storyPanes(list, h('div', { class: 'empty' }, 'Choose an event.'));
  const relabel = () => {
    const c = $(`.story-event[data-tid="${CSS.escape(sel.id)}"]`);
    if (c) {
      c.querySelector('.story-event-when').textContent = sel.when || '—';
      c.querySelector('.story-event-title').textContent = sel.title || 'Untitled event';
    }
  };
  return storyPanes(list, h('div', { class: 'story-form' },
    h('div', { class: 'row story-form-head' },
      h('span', { class: 'story-type-pill' }, 'Event'),
      h('div', { style: 'flex:1' }),
      h('button', { class: 'btn small icon', style: 'flex:none', title: 'Earlier', 'aria-label': 'Earlier', onclick: () => move(sel, -1) }, '↑'),
      h('button', { class: 'btn small icon', style: 'flex:none', title: 'Later', 'aria-label': 'Later', onclick: () => move(sel, 1) }, '↓'),
      h('button', { class: 'btn small danger', style: 'flex:none', onclick: async () => {
        if (!(await confirmBox('Delete event', `Delete "${sel.title || 'Untitled event'}"?`, 'Delete'))) return;
        const i = t.indexOf(sel);
        t.splice(i, 1);
        st.sel.timeline = (t[i] || t[i - 1] || {}).id || null;
        storyChanged();
        renderMain();
      } }, 'Delete')),
    h('div', { class: 'row', style: 'gap:8px;align-items:flex-start' },
      h('label', { class: 'field', style: 'flex:0 0 180px' }, h('span', null, 'When'), storyInput(sel, 'when', { id: 'story-event-when', placeholder: 'Year 312, Long ago…' }, relabel)),
      h('label', { class: 'field' }, h('span', null, 'What happened'), storyInput(sel, 'title', { placeholder: 'The fall of the old capital' }, relabel))),
    h('label', { class: 'field' }, h('span', null, 'Details'), storyInput(sel, 'body', { multiline: true, class: 'story-body', spellcheck: 'true', placeholder: 'What happened, why, and what it changed.' })),
    h('div', { class: 'story-cols' },
      h('div', { class: 'field' }, h('span', { class: 'story-label' }, 'Who and where'), entryLinks(sel.entries, (v) => { sel.entries = v; storyChanged(); renderMain(); })),
      h('label', { class: 'field' }, h('span', { class: 'story-label' }, 'Revealed in'),
        h('select', { value: sceneIdx.has(sel.scene) ? sel.scene : '', onchange: (e) => { sel.scene = e.target.value; storyChanged(); renderMain(); } },
          h('option', { value: '' }, 'Not revealed yet'),
          d.outline.map((b, i) => h('option', { value: b.id }, `${'\u00a0\u00a0'.repeat(b.level)}${outlineLabel(b, nums[i])}: ${blockTitle(b)}`)))))));
}

// --------------------------------------------------------------- dialogue
function newGraph(d, kind, name) {
  const g = { id: newId(), name: name || '', kind, nodes: [{ id: newId(), type: 'start', speaker: '', text: '', x: 40, y: 120 }], edges: [] };
  d.graphs.push(g);
  return g;
}

const nodeSpeaker = (d, n) => { const e = n.speaker && entryById(d, n.speaker); return e ? entryName(e) : n.who || ''; };
// From a linked box to its line in the script.
function openScriptLine(st, d, g, n) {
  const b = d.outline.find((x) => x.id === g.scene);
  if (!b) return;
  const line = n && spokenLines(d, b)[g.nodes.filter((x) => x.src).indexOf(n)];
  if (line) { const p = { i: line.i, o: b.script[line.i].text.length }; st.scriptAt = { id: b.id, sel: { a: p, b: p }, focused: true }; }
  openScene(st, b.id, 'script');
}

function graphProblems(g) {
  const out = new Map(g.nodes.map((n) => [n.id, 0]));
  const inn = new Map(g.nodes.map((n) => [n.id, 0]));
  for (const e of g.edges) {
    if (out.has(e.from)) out.set(e.from, out.get(e.from) + 1);
    if (inn.has(e.to)) inn.set(e.to, inn.get(e.to) + 1);
  }
  const deadEnds = g.nodes.filter((n) => n.type !== 'end' && !out.get(n.id));
  const unreachable = g.nodes.filter((n) => n.type !== 'start' && !inn.get(n.id));
  const choicesWithoutLabels = g.nodes.filter((n) => n.type === 'choice' && g.edges.some((e) => e.from === n.id && !e.label));
  const gone = g.nodes.filter((n) => n.gone); // their line left the script
  return { deadEnds, unreachable, choicesWithoutLabels, gone };
}

function viewDialogue(st, d) {
  if (!st.remote && d.graphs.map((x) => syncGraph(d, x, newId)).some(Boolean)) storyChanged();
  const g = d.graphs.find((x) => x.id === st.sel.graph) || d.graphs[0] || null;
  if (g) st.sel.graph = g.id;
  const add = (kind) => {
    const n = newGraph(d, kind, '');
    st.sel.graph = n.id;
    st.sel.node = n.nodes[0].id;
    st.sel.edge = null;
    storyChanged();
    renderMain();
    setTimeout(() => { const t = $('#story-graph-name'); if (t) t.focus(); });
  };
  const list = [
    h('div', { class: 'story-outline-head' }, h('div', { class: 'row', style: 'gap:6px' },
      h('button', { class: 'btn small primary', style: 'flex:none', onclick: () => add('dialogue') }, '+ Dialogue'),
      h('button', { class: 'btn small', style: 'flex:none', onclick: () => add('quest') }, '+ Quest'))),
    h('div', { class: 'story-items' }, d.graphs.length
      ? ['dialogue', 'quest'].filter((k) => d.graphs.some((x) => x.kind === k)).map((k) => [
        h('div', { class: 'story-group' }, k === 'quest' ? 'Quests' : 'Dialogue'),
        d.graphs.filter((x) => x.kind === k).map((x) => {
          const p = graphProblems(x);
          const n = new Set([...p.deadEnds, ...p.unreachable, ...p.gone]).size;
          return h('button', { class: 'story-item' + (x === g ? ' active' : ''), 'data-gid': x.id, onclick: () => { st.sel.graph = x.id; st.sel.node = null; st.sel.edge = null; renderMain(); } },
            h('span', { class: 'ellipsis story-item-name' }, x.name || 'Untitled'),
            n ? h('span', { class: 'pill warn', title: `${plural(n, 'problem')}: see the graph` }, n) : h('span', { class: 'muted story-item-meta' }, x.nodes.length));
        })])
      : h('div', { class: 'muted story-list-empty' }, 'No dialogue or quests yet.')),
  ];
  if (!g) {
    return storyEmpty('Map out dialogue and quests',
      'Draw conversations and quests as boxes and arrows: lines, player choices, checks like "has the key", and effects like "met Mira". Play them through to test the flow, and export them as JSON for your engine.',
      ['New dialogue', () => add('dialogue')],
      ['start a quest', () => add('quest')]);
  }
  return [h('div', { class: 'story-list' }, list), graphEditor(st, d, g)];
}

function graphEditor(st, d, g) {
  const labels = NODE_LABELS[g.kind];
  const nodeById = (id) => g.nodes.find((n) => n.id === id);
  const problems = graphProblems(g);
  const problemIds = new Set([...problems.deadEnds, ...problems.unreachable, ...problems.gone].map((n) => n.id));

  const canvas = h('div', { class: 'graph-canvas', tabindex: '0', 'aria-label': 'Graph. Select a box or arrow to edit it; Delete removes it.' });
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'graph-edges');
  canvas.append(svg);

  const size = () => {
    const w = Math.max(1600, ...g.nodes.map((n) => n.x + nodeW(n) + 400));
    const hgt = Math.max(900, ...g.nodes.map((n) => n.y + 400));
    canvas.style.width = w + 'px';
    canvas.style.height = hgt + 'px';
    svg.setAttribute('width', w);
    svg.setAttribute('height', hgt);
  };
  const port = (n, side) => {
    const el = canvas.querySelector(`.graph-node[data-nid="${CSS.escape(n.id)}"]`);
    const hgt = el ? el.offsetHeight : 60;
    return side === 'out' ? [n.x + nodeW(n), n.y + hgt / 2] : [n.x, n.y + hgt / 2];
  };
  const curve = ([x1, y1], [x2, y2]) => {
    const dx = x2 < x1 ? 100 : Math.max(40, (x2 - x1) / 2); // back to an earlier box or the next row: no wide swing
    return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`;
  };
  const SVGNS = 'http://www.w3.org/2000/svg';
  let ghost = null;
  function drawEdges() {
    svg.replaceChildren();
    const defs = document.createElementNS(SVGNS, 'defs');
    defs.innerHTML = '<marker id="graph-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="graph-arrow-head"/></marker>';
    svg.append(defs);
    for (const e of g.edges) {
      const a = nodeById(e.from);
      const b = nodeById(e.to);
      if (!a || !b) continue;
      const p1 = port(a, 'out');
      const p2 = port(b, 'in');
      const path = document.createElementNS(SVGNS, 'path');
      path.setAttribute('d', curve(p1, p2));
      path.setAttribute('class', 'graph-edge' + (st.sel.edge === e.id ? ' active' : ''));
      path.setAttribute('marker-end', 'url(#graph-arrow)');
      const hit = document.createElementNS(SVGNS, 'path');
      hit.setAttribute('d', curve(p1, p2));
      hit.setAttribute('class', 'graph-edge-hit');
      hit.addEventListener('click', (ev) => { ev.stopPropagation(); st.sel.edge = e.id; st.sel.node = null; renderMain(); });
      svg.append(path, hit);
      const text = e.label || (e.cond ? condText(e.cond) : '');
      if (text) {
        const t = document.createElementNS(SVGNS, 'text');
        t.setAttribute('x', (p1[0] + p2[0]) / 2);
        t.setAttribute('y', (p1[1] + p2[1]) / 2 - 6);
        t.setAttribute('class', 'graph-edge-label');
        t.setAttribute('text-anchor', 'middle');
        t.textContent = text.length > 40 ? text.slice(0, 39) + '…' : text;
        t.addEventListener('click', (ev) => { ev.stopPropagation(); st.sel.edge = e.id; st.sel.node = null; renderMain(); });
        svg.append(t);
      }
    }
    redrawGraphEdges = drawEdges;
    if (ghost) {
      const path = document.createElementNS(SVGNS, 'path');
      path.setAttribute('d', curve(ghost.from, ghost.to));
      path.setAttribute('class', 'graph-edge ghost');
      svg.append(path);
    }
  }

  const nodeEls = g.nodes.map((n) => {
    const speaker = nodeSpeaker(d, n);
    const el = h('div', { class: `graph-node t-${n.type}` + (st.sel.node === n.id ? ' active' : '') + (problemIds.has(n.id) ? ' problem' : ''), 'data-nid': n.id, style: `left:${n.x}px;top:${n.y}px;width:${nodeW(n)}px`, tabindex: '-1' },
      h('div', { class: 'graph-node-head' }, h('span', null, labels[n.type]), speaker ? h('span', { class: 'graph-node-speaker ellipsis' }, speaker) : null),
      n.text || n.type !== 'start' ? h('div', { class: 'graph-node-text' }, n.text || h('span', { class: 'muted' }, n.type === 'end' ? '' : 'Empty')) : null,
      n.type !== 'end' ? h('div', { class: 'graph-port out', title: 'Drag to another box to connect' }) : null,
      n.type !== 'start' ? h('div', { class: 'graph-port in' }) : null);
    // Drag the box to move it; drag from its right-hand dot to connect.
    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      const fromPort = ev.target.classList.contains('graph-port') && ev.target.classList.contains('out');
      const rect = canvas.getBoundingClientRect();
      const start = { x: ev.clientX, y: ev.clientY, nx: n.x, ny: n.y };
      let moved = false;
      el.setPointerCapture(ev.pointerId);
      const onMove = (mv) => {
        if (Math.abs(mv.clientX - start.x) + Math.abs(mv.clientY - start.y) > 3) moved = true;
        if (fromPort) {
          ghost = { from: port(n, 'out'), to: [mv.clientX - rect.left, mv.clientY - rect.top] };
        } else {
          n.x = Math.max(0, Math.round((start.nx + mv.clientX - start.x) / 10) * 10);
          n.y = Math.max(0, Math.round((start.ny + mv.clientY - start.y) / 10) * 10);
          el.style.left = n.x + 'px';
          el.style.top = n.y + 'px';
        }
        drawEdges();
      };
      const onUp = (up) => {
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerup', onUp);
        if (fromPort) {
          ghost = null;
          const target = document.elementsFromPoint(up.clientX, up.clientY).map((x) => x.closest && x.closest('.graph-node')).find((x) => x && x !== el);
          const to = target && nodeById(target.dataset.nid);
          if (to && to.type !== 'start' && !g.edges.some((e) => e.from === n.id && e.to === to.id)) {
            const e = { id: newId(), from: n.id, to: to.id, label: '', cond: '' };
            g.edges.push(e);
            st.sel.edge = n.type === 'choice' || n.type === 'check' ? e.id : null;
            st.sel.node = st.sel.edge ? null : n.id;
            storyChanged();
            renderMain();
            if (st.sel.edge) setTimeout(() => { const f = $('#graph-edge-label'); if (f) f.focus(); });
            return;
          }
          drawEdges();
          return;
        }
        if (moved) {
          size();
          storyChanged();
        } else {
          st.sel.node = n.id;
          st.sel.edge = null;
          renderMain();
        }
      };
      el.addEventListener('pointermove', onMove);
      el.addEventListener('pointerup', onUp);
    });
    el.addEventListener('dblclick', () => { st.sel.node = n.id; st.sel.edge = null; renderMain(); setTimeout(() => { const f = $('#graph-node-text'); if (f) f.focus(); }); });
    return el;
  });
  canvas.append(...nodeEls);
  canvas.addEventListener('pointerdown', (ev) => {
    if (ev.target === canvas || ev.target === svg) {
      if (st.sel.node || st.sel.edge) { st.sel.node = null; st.sel.edge = null; renderMain(); }
    }
  });
  const removeSelected = () => {
    if (st.sel.edge) {
      g.edges = g.edges.filter((e) => e.id !== st.sel.edge);
      st.sel.edge = null;
    } else if (st.sel.node) {
      const n = nodeById(st.sel.node);
      if (!n || n.type === 'start') return;
      if (n.src) return toast('This line comes from the script. Delete it there, or unlink the dialogue first.');
      g.nodes = g.nodes.filter((x) => x !== n);
      g.edges = g.edges.filter((e) => e.from !== n.id && e.to !== n.id);
      st.sel.node = null;
    } else return;
    storyChanged();
    renderMain();
  };
  canvas.addEventListener('keydown', (ev) => {
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && ev.target === canvas) { ev.preventDefault(); removeSelected(); }
  });
  size();

  // New boxes go to the right of the selected one, or below the lowest.
  const addNode = (type) => {
    const from = nodeById(st.sel.node);
    const x = from ? from.x + nodeW(from) + 60 : 40 + (g.nodes.length % 4) * (NODE_W + 60);
    const y = from ? from.y + g.edges.filter((e) => e.from === from.id).length * 110 : Math.max(0, ...g.nodes.map((n) => n.y)) + 140;
    const n = { id: newId(), type, speaker: '', text: '', x: Math.round(x / 10) * 10, y: Math.round(y / 10) * 10 };
    g.nodes.push(n);
    if (from && from.type !== 'end') g.edges.push({ id: newId(), from: from.id, to: n.id, label: '', cond: '' });
    st.sel.node = n.id;
    st.sel.edge = null;
    storyChanged();
    renderMain();
    setTimeout(() => {
      const f = $('#graph-node-text');
      if (f) f.focus();
      const el = $(`.graph-node[data-nid="${CSS.escape(n.id)}"]`);
      if (el) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  };
  const toolbar = h('div', { class: 'row graph-toolbar' },
    storyInput(g, 'name', { id: 'story-graph-name', class: 'graph-name', placeholder: g.kind === 'quest' ? 'Quest name' : 'Conversation name', 'aria-label': 'Name' }, () => {
      const el = $(`.story-item[data-gid="${CSS.escape(g.id)}"] .story-item-name`);
      if (el) el.textContent = g.name || 'Untitled';
    }),
    h('span', { class: 'muted', style: 'flex:none' }, st.sel.node ? 'Add after the selected box:' : 'Add:'),
    ['line', 'choice', 'check', 'set', 'end'].map((t) => h('button', { class: 'btn small', style: 'flex:none', title: NODE_HELP[t], onclick: () => addNode(t) }, labels[t])),
    h('div', { style: 'flex:none;width:8px' }),
    h('button', { class: 'btn small primary', style: 'flex:none', onclick: () => playGraph(d, g) }, 'Play'),
    h('button', { class: 'btn small danger', style: 'flex:none', onclick: async () => {
      if (!(await confirmBox(`Delete ${g.kind}`, `Delete "${g.name || 'Untitled'}" and all its boxes and arrows?`, 'Delete'))) return;
      d.graphs = d.graphs.filter((x) => x !== g);
      for (const b of d.outline) b.graphs = (b.graphs || []).filter((id) => id !== g.id);
      st.sel.graph = null;
      storyChanged();
      renderMain();
    } }, 'Delete'));

  const notes = [];
  if (problems.gone.length) notes.push(problems.gone.length === 1 ? 'a box\'s line is no longer in the script, but it has branches (select it to keep or delete it)' : `${problems.gone.length} boxes' lines are no longer in the script, but they have branches (select one to keep or delete it)`);
  if (problems.deadEnds.length) notes.push(`${plural(problems.deadEnds.length, 'box', 'boxes')} lead${problems.deadEnds.length === 1 ? 's' : ''} nowhere (add an arrow or an ${labels.end} box)`);
  if (problems.unreachable.length) notes.push(`${plural(problems.unreachable.length, 'box', 'boxes')} can't be reached (no arrow in)`);
  if (problems.choicesWithoutLabels.length) notes.push('a choice has an option without a label');
  const problemBar = notes.length ? h('div', { class: 'graph-problems', role: 'status' }, 'Check: ', notes.join('; '), '. Boxes with a problem have an orange edge.') : null;

  const si = g.scene ? d.outline.findIndex((b) => b.id === g.scene) : -1;
  const nums = outlineNumbers(d.outline);
  const inScenes = d.outline.filter((b) => b.id !== g.scene && (b.graphs || []).includes(g.id));
  const usedBar = inScenes.length ? h('div', { class: 'graph-link' }, h('span', null, si < 0 ? 'In ' : 'Also in ', inScenes.map((b, i) => [i ? ', ' : null,
    h('button', { class: 'linklike', onclick: () => openScene(st, b.id, 'notes') }, `${outlineLabel(b, nums[d.outline.indexOf(b)])}: ${blockTitle(b)}`)]))) : null;
  const linkBar = si < 0 ? null : h('div', { class: 'graph-link' },
    h('span', { class: 'ellipsis' }, 'Follows the script of ', h('strong', null, `${outlineLabel(d.outline[si], nums[si])}: ${blockTitle(d.outline[si])}`)),
    h('button', { class: 'btn small', onclick: () => openScriptLine(st, d, g) }, 'Open script'),
    h('button', { class: 'btn small', title: 'Make this a normal dialogue that no longer follows the script', onclick: async () => {
      if (!(await confirmBox('Unlink from the script', 'This dialogue keeps all its boxes, and you can then edit every line here. Later changes to the script won\'t reach it.', 'Unlink'))) return;
      unlinkGraph(g);
      storyChanged();
      renderMain();
    } }, 'Unlink'));

  const inspector = graphInspector(st, d, g, removeSelected);
  const scroller = h('div', { class: 'graph-scroll' }, canvas);
  const wrap = h('div', { class: 'graph-wrap' }, scroller);
  // Arrows need the boxes' real heights, so draw them once laid out.
  requestAnimationFrame(() => {
    drawEdges();
    keepScroll(scroller, 'graph:' + g.id);
  });
  return h('div', { class: 'graph-main' }, toolbar, linkBar, usedBar, problemBar, h('div', { class: 'graph-body' }, wrap, inspector));
}

function graphInspector(st, d, g, removeSelected) {
  const labels = NODE_LABELS[g.kind];
  const n = g.nodes.find((x) => x.id === st.sel.node);
  const e = g.edges.find((x) => x.id === st.sel.edge);
  const redrawNode = () => {
    const el = $(`.graph-node[data-nid="${CSS.escape(n.id)}"] .graph-node-text`);
    if (el) el.textContent = n.text || '';
    if (redrawGraphEdges) redrawGraphEdges(); // the box may have grown
  };
  if (n) {
    const outs = g.edges.filter((x) => x.from === n.id);
    return h('div', { class: 'graph-inspector' },
      h('div', { class: 'row' }, h('strong', null, labels[n.type]), h('div', { style: 'flex:1' }),
        n.type !== 'start' && !n.src ? h('button', { class: 'btn small danger', style: 'flex:none', onclick: removeSelected }, 'Delete box') : null),
      h('p', { class: 'muted', style: 'font-size:12px;margin:4px 0 10px' }, NODE_HELP[n.type]),
      n.src ? h('div', { class: 'field' }, h('span', { class: 'story-label' }, nodeSpeaker(d, n) || 'No speaker'),
        h('div', { class: 'graph-src' }, n.text),
        n.who ? h('p', { class: 'muted', style: 'font-size:12px' }, `${n.who} isn't in the story bible yet.`) : null,
        h('button', { class: 'btn small', title: 'This line\'s words and speaker come from the script', onclick: () => openScriptLine(st, d, g, n) }, 'Edit in script')) : null,
      n.gone ? h('div', { class: 'field' }, h('p', { class: 'graph-gone' }, 'This line is no longer in the script. Its box stayed because it has branches.'),
        h('button', { class: 'btn small', onclick: () => { delete n.gone; storyChanged(); renderMain(); } }, 'Keep this box')) : null,
      n.type !== 'start' && !n.src ? h('label', { class: 'field' }, h('span', null, 'Type'),
        h('select', { value: n.type, onchange: (ev) => { n.type = ev.target.value; if (n.type === 'end') g.edges = g.edges.filter((x) => x.from !== n.id); storyChanged(); renderMain(); } },
          ['line', 'choice', 'check', 'set', 'end'].map((t) => h('option', { value: t }, labels[t])))) : null,
      n.type === 'line' && !n.src ? h('label', { class: 'field' }, h('span', null, g.kind === 'quest' ? 'Who or where' : 'Speaker'),
        h('select', { value: n.speaker && entryById(d, n.speaker) ? n.speaker : '', onchange: (ev) => { n.speaker = ev.target.value; n.who = ''; storyChanged(); renderMain(); } },
          h('option', { value: '' }, n.who || (g.kind === 'quest' ? '—' : 'Narrator / none')),
          d.entries.filter((x) => g.kind === 'quest' || x.type === 'character').sort((a, b) => entryName(a).localeCompare(entryName(b))).map((x) => h('option', { value: x.id }, entryName(x))))) : null,
      n.type === 'line' && !n.src && g.kind !== 'quest' && !d.entries.some((x) => x.type === 'character') ? h('p', { class: 'muted', style: 'font-size:12px;margin-top:-6px' }, 'Add characters in the Story bible to pick a speaker.') : null,
      n.src ? null : h('label', { class: 'field' }, h('span', null, { start: 'Note (optional)', line: g.kind === 'quest' ? 'Objective' : 'What they say', choice: 'Prompt (optional)', check: 'What\'s checked', set: 'What changes', end: 'Note (optional)' }[n.type]),
        storyInput(n, 'text', { multiline: true, id: 'graph-node-text', class: 'graph-text', spellcheck: 'true', placeholder: { line: g.kind === 'quest' ? 'Find the lighthouse keeper' : '"You came back. I didn\'t think you would."', check: 'Does the player have the key?', set: 'met_mira = true; give 50 gold' }[n.type] || '' }, redrawNode)),
      outs.length ? h('div', { class: 'field' }, h('span', { class: 'story-label' }, n.type === 'choice' ? 'Options' : 'Arrows out'),
        outs.map((x) => {
          const to = g.nodes.find((y) => y.id === x.to);
          return h('button', { class: 'linklike', style: 'display:block;text-align:left', onclick: () => { st.sel.edge = x.id; st.sel.node = null; renderMain(); } },
            `${x.label || (x.cond ? condText(x.cond) : n.type === 'choice' ? '(no label)' : 'Next')} → ${labels[to.type]}${to.text ? ': ' + to.text.slice(0, 40) : ''}`);
        })) : null,
      n.type !== 'end' ? h('p', { class: 'muted', style: 'font-size:12px' }, 'To connect, drag from the dot on the box\'s right edge to another box.') : null);
  }
  if (e) {
    const from = g.nodes.find((x) => x.id === e.from);
    const to = g.nodes.find((x) => x.id === e.to);
    const redrawEdge = () => redrawGraphEdges && redrawGraphEdges();
    return h('div', { class: 'graph-inspector' },
      h('div', { class: 'row' }, h('strong', null, 'Arrow'), h('div', { style: 'flex:1' }), h('button', { class: 'btn small danger', style: 'flex:none', onclick: removeSelected }, 'Delete arrow')),
      h('p', { class: 'muted', style: 'font-size:12px;margin:4px 0 10px' }, `From ${labels[from.type]} to ${labels[to.type]}.`),
      h('label', { class: 'field' }, h('span', null, from.type === 'choice' ? 'Option text (what the player picks)' : 'Label (optional)'),
        storyInput(e, 'label', { id: 'graph-edge-label', placeholder: from.type === 'choice' ? 'Ask about the lighthouse' : '' }, redrawEdge)),
      h('label', { class: 'field' }, h('span', null, 'Only if (optional)'),
        storyInput(e, 'cond', { placeholder: from.type === 'check' ? 'has_key, or else' : 'met_mira' }, redrawEdge)));
  }
  const p = graphProblems(g);
  const achs = achievementsFor(g.id);
  return h('div', { class: 'graph-inspector muted' },
    achs.length ? h('div', { class: 'field' }, h('span', { class: 'story-label' }, 'Achievements'), achs.map((x) => h('button', { class: 'linklike', style: 'display:block', onclick: () => openAchievement(x.id) }, achTitle(x)))) : null,
    h('p', null, 'Select a box or an arrow to edit it.'),
    h('ul', { class: 'graph-help' },
      h('li', null, 'Drag a box to move it.'),
      h('li', null, 'Drag from the dot on a box\'s right edge to another box to connect them.'),
      h('li', null, 'Delete removes the selected box or arrow.'),
      h('li', null, 'Play walks through it as the player would.')),
    h('p', null, `${plural(g.nodes.length, 'box', 'boxes')}, ${plural(g.edges.length, 'arrow')}.`, p.deadEnds.length + p.unreachable.length ? '' : ' No problems found.'));
}

// Walk through a graph as the player would.
function playGraph(d, g) {
  flushStory();
  const labels = NODE_LABELS[g.kind];
  const start = g.nodes.find((n) => n.type === 'start');
  const box = h('div', { class: 'play' });
  const trail = [];
  const show = (n, hops = 0) => {
    const outs = g.edges.filter((e) => e.from === n.id).map((e) => [e, g.nodes.find((x) => x.id === e.to)]).filter(([, t]) => t);
    const speaker = nodeSpeaker(d, n);
    // Start and Set boxes with one way out just pass through.
    if (hops < 50 && (n.type === 'start' || (n.type === 'set' && !n.text)) && outs.length === 1 && !outs[0][0].label && !outs[0][0].cond) return show(outs[0][1], hops + 1);
    box.replaceChildren(
      h('div', { class: 'play-log' }, trail.map((t) => h('div', { class: 'play-past' }, t))),
      h('div', { class: `play-now t-${n.type}` },
        n.type === 'line' ? [speaker ? h('div', { class: 'play-speaker' }, speaker) : null, h('div', { class: 'play-text' }, n.text || '…')]
          : n.type === 'set' ? h('div', { class: 'play-effect' }, '▸ ', n.text)
            : n.type === 'check' ? h('div', { class: 'play-effect' }, '? ', n.text || 'Check')
              : n.type === 'end' ? h('div', { class: 'play-end' }, labels.end, n.text ? `: ${n.text}` : '')
                : n.text ? h('div', { class: 'play-text' }, n.text) : null),
      h('div', { class: 'play-options' },
        outs.length ? outs.map(([e, t]) => h('button', { class: 'btn' + (n.type === 'choice' ? ' play-choice' : ''), onclick: () => {
          trail.push(`${speaker ? speaker + ': ' : ''}${n.text || labels[n.type]}${e.label ? `  → ${e.label}` : ''}`);
          show(t);
        } }, e.label || (e.cond ? condText(e.cond, true) : outs.length > 1 ? `Go to ${labels[t.type]}${t.text ? ': ' + t.text.slice(0, 30) : ''}` : 'Continue')))
          : [n.type === 'end' ? null : h('div', { class: 'muted' }, 'This box leads nowhere.'), h('button', { class: 'btn', onclick: () => { trail.length = 0; show(start); } }, 'Play again')]));
    const log = box.querySelector('.play-log');
    if (log) log.scrollTop = log.scrollHeight;
  };
  show(start);
  modal({ title: `Play: ${g.name || 'Untitled'}`, wide: true, body: box, actions: [{ label: 'Close', value: null }] });
}

// JSON for an engine: each box with its arrows out.
function graphExport(d, g) {
  const start = g.nodes.find((n) => n.type === 'start');
  return {
    name: g.name,
    kind: g.kind,
    start: start ? start.id : null,
    nodes: g.nodes.map((n) => {
      const sp = n.speaker && entryById(d, n.speaker);
      return {
        id: n.id,
        type: n.type,
        speaker: nodeSpeaker(d, n) || null,
        speakerId: sp ? sp.id : null,
        text: n.text,
        next: g.edges.filter((e) => e.from === n.id).map((e) => ({ to: e.to, label: e.label || null, condition: e.cond || null })),
      };
    }),
  };
}

// ------------------------------------------------------------- Markdown
function storyEntriesMarkdown(d, type) {
  const list = d.entries.filter((e) => e.type === type).sort((a, b) => entryName(a).localeCompare(entryName(b)));
  if (!list.length) return `- (no ${STORY_TYPES[type].label.toLowerCase()} in the story bible yet)`;
  return list.map((e) => `- **${entryName(e)}**${e.summary ? `: ${e.summary}` : ''}`).join('\n');
}
function storyOutlineMarkdown(d) {
  if (!d.outline.length) return '- (no outline yet)';
  const nums = outlineNumbers(d.outline);
  return d.outline.map((b, i) => {
    const head = b.level === 0 ? `**${outlineLabel(b, nums[i])}: ${blockTitle(b)}**` : `${'  '.repeat(b.level - 1)}- ${b.level === 2 ? `[${b.status === 'done' ? 'x' : ' '}] ` : ''}${nums[i]} ${blockTitle(b)}`;
    const sum = b.summary.trim().split('\n')[0];
    return head + (sum ? ` (${sum.length > 120 ? sum.slice(0, 119) + '…' : sum})` : '');
  }).join('\n');
}
function storyTimelineMarkdown(d) {
  if (!d.timeline.length) return '- (no timeline events yet)';
  return d.timeline.map((x) => `- ${x.when ? `**${x.when}**: ` : ''}${x.title || 'Untitled event'}`).join('\n');
}
function storyMarkdown(d) {
  const parts = [`# ${state.meta.name}: Story`, ''];
  for (const [k, t] of Object.entries(STORY_TYPES)) {
    const list = d.entries.filter((e) => e.type === k).sort((a, b) => entryName(a).localeCompare(entryName(b)));
    if (!list.length) continue;
    parts.push(`## ${t.label}`, '');
    for (const e of list) {
      parts.push(`### ${entryName(e)}`, '');
      if (e.summary) parts.push(`*${e.summary}*`, '');
      if (e.body.trim()) parts.push(e.body.trim(), '');
      const rel = e.links.map((id) => entryById(d, id)).filter(Boolean).map(entryName);
      if (rel.length) parts.push(`Related: ${rel.join(', ')}`, '');
      if (e.assets.length) parts.push(`Assets: ${e.assets.map((a) => '`' + a + '`').join(', ')}`, '');
    }
  }
  if (d.outline.length) {
    const nums = outlineNumbers(d.outline);
    parts.push('## Outline', '');
    d.outline.forEach((b, i) => {
      parts.push(`${'#'.repeat(b.level + 3)} ${outlineLabel(b, nums[i])}: ${blockTitle(b)}${b.level === 2 ? ` (${SCENE_STATUS[b.status]})` : ''}`, '');
      const who = b.entries.map((id) => entryById(d, id)).filter(Boolean).map(entryName);
      if (who.length) parts.push(`With: ${who.join(', ')}`, '');
      if (b.summary.trim()) parts.push(b.summary.trim(), '');
    });
  }
  if (d.timeline.length) {
    parts.push('## Timeline', '');
    for (const x of d.timeline) {
      parts.push(`- ${x.when ? `**${x.when}**: ` : ''}${x.title || 'Untitled event'}${x.body.trim() ? `. ${x.body.trim().replace(/\n+/g, ' ')}` : ''}`);
    }
    parts.push('');
  }
  if (d.graphs.length) {
    parts.push('## Dialogue and quests', '');
    for (const g of d.graphs) parts.push(`- ${g.name || 'Untitled'} (${g.kind}, ${plural(g.nodes.length, 'box', 'boxes')})`);
    parts.push('');
  }
  return parts.join('\n').replace(/\n{3,}/g, '\n\n');
}

// --------------------------------------------- assets: "In the story"
// For the asset details pane: where this asset is linked in the story.
function storyUsesOf(rel) {
  const st = storyOf(state.pid);
  if (!st || !st.data) return [];
  const d = st.data;
  const nums = outlineNumbers(d.outline);
  const ach = achOf(state.pid);
  return [
    ...(ach && ach.data ? ach.data.items.filter((x) => x.icon === rel || x.iconLocked === rel).map((x) => ({ label: `Achievement icon: ${achTitle(x)}`, open: () => openAchievement(x.id) })) : []),
    ...d.entries.filter((e) => e.assets.includes(rel)).map((e) => ({ label: `${STORY_TYPES[e.type].one}: ${entryName(e)}`, open: () => { state.view = 'story'; openEntry(e.id); } })),
    ...d.outline.map((b, i) => [b, i]).filter(([b]) => b.assets.includes(rel)).map(([b, i]) => ({ label: `${outlineLabel(b, nums[i])}: ${blockTitle(b)}`, open: () => { st.sub = 'outline'; st.sel.outline = b.id; state.view = 'story'; render(); } })),
  ];
}
