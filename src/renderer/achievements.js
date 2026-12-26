'use strict';
/* global window, document */
// Achievements tab: write the game's achievements (trophies), with platform
// fields, progress and unlock rules, story links, status and checks.
// Saved in .vgbuilder/achievements.json (shared folder and backups like the
// design doc). Loaded before app.js; uses its globals only when called.

const ACH_TYPES = {
  story: 'Story', progression: 'Progression', collection: 'Collection', skill: 'Skill', exploration: 'Exploration', misc: 'Other',
};
const ACH_STATUS = { idea: 'Idea', designed: 'Designed', implemented: 'Implemented', tested: 'Tested' };
const ACH_GRADES = { '': 'None', bronze: 'Bronze', silver: 'Silver', gold: 'Gold', platinum: 'Platinum' };
const API_NAME_RE = /^[A-Za-z0-9_]+$/;

// state.ach = { pid, loading, data, dirty, saving, savedAt, timer, remote, dismissedHash, sel, filter: {type, status, q} }
function achOf(pid) {
  return state.ach && state.ach.pid === pid ? state.ach : null;
}
async function loadAchievements(pid = state.pid) {
  const a = { pid, loading: true, data: null, dirty: false, saving: false, savedAt: null, timer: null, remote: null, dismissedHash: null, sel: null, filter: { type: '', status: '', q: '' } };
  state.ach = a;
  const data = await guard(() => api.achievements.get(pid));
  if (state.ach !== a) return a;
  a.loading = false;
  a.data = data || { items: [] };
  a.savedAt = data ? data.updatedAt : null;
  if (state.pid === pid && (state.view === 'achievements' || state.view === 'story')) renderMain();
  return a;
}

function achChanged() {
  const a = state.ach;
  if (!a || !a.data) return;
  if (a.remote && !a.dirty) setTimeout(drawAchBanner);
  a.dirty = true;
  updateAchStatus();
  clearTimeout(a.timer);
  if (!a.remote) a.timer = setTimeout(flushAchievements, 800);
}
function flushAchievements(opts = {}) {
  const a = state.ach;
  if (!a || !a.dirty || !a.data) return;
  clearTimeout(a.timer);
  a.dirty = false;
  a.saving = true;
  updateAchStatus();
  const { pid, data } = a;
  return guard(() => api.achievements.save(pid, data, { force: !!opts.force })).then((saved) => {
    a.saving = false;
    if (saved && saved.conflict) {
      a.data = { items: saved.items };
      a.savedAt = saved.updatedAt;
      a.remote = null;
      if (state.ach === a && state.view === 'achievements' && state.pid === pid) renderMain();
      return;
    }
    if (saved) a.savedAt = saved.updatedAt;
    else a.dirty = true;
    updateAchStatus();
  });
}

async function achCheckRemote(opts = {}) {
  const a = state.ach;
  if (!a || !a.data || a.loading || a.saving || a.remote || (!opts.anyView && state.view !== 'achievements') || state.page !== 'project' || a.pid !== state.pid) return;
  if (document.visibilityState !== 'visible') return;
  const r = await api.achievements.check(a.pid).catch(() => null);
  if (!r || !r.changed || state.ach !== a || a.saving) return;
  const typing = $('.ach') && $('.ach').contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (!a.dirty && !typing) return achReload('The achievements were updated somewhere else.');
  if (r.hash === a.dismissedHash) return;
  clearTimeout(a.timer);
  a.remote = { hash: r.hash };
  drawAchBanner();
  updateAchStatus();
}
async function achReload(message) {
  const a = state.ach;
  const data = await guard(() => api.achievements.get(a.pid));
  if (!data || state.ach !== a) return;
  clearTimeout(a.timer);
  a.data = data;
  a.dirty = false;
  a.remote = null;
  a.savedAt = data.updatedAt;
  if (state.view === 'achievements' && state.pid === a.pid) renderMain();
  if (message) toast(message);
}
function drawAchBanner() {
  const box = $('#ach-remote');
  if (box) box.replaceChildren(...[achBanner()].filter(Boolean));
}
function achBanner() {
  const a = state.ach;
  if (!a || !a.remote) return null;
  return h('div', { class: 'gdd-remote story-remote', role: 'alert' },
    h('div', { style: 'flex:1' }, h('strong', null, 'This file has been updated.'), ' ',
      a.dirty ? 'A newer version of the achievements was saved (on another PC or by Claude) while you were editing. Your changes here aren\'t saved yet.' : 'A newer version of the achievements was saved on another PC or by Claude.'),
    h('button', { class: 'btn small primary', title: 'Show the newer version. Your unsaved changes here are discarded.', onclick: () => achReload('Showing the newer version.') }, 'Use newer version'),
    h('button', { class: 'btn small', title: 'Save the version in this window over the newer one.', onclick: () => {
      a.remote = null;
      a.dirty = true;
      drawAchBanner();
      flushAchievements({ force: true });
      toast('Kept your version.');
    } }, 'Keep my version'));
}
setInterval(achCheckRemote, 15e3);
window.addEventListener('focus', () => setTimeout(achCheckRemote, 300));
window.addEventListener('beforeunload', () => flushAchievements());

// ------------------------------------------------------------- helpers
const achTitle = (x) => x.title || 'Untitled achievement';
// ACH_FIRST_DELIVERY from "First delivery!"
const apiNameFor = (title) => 'ACH_' + (String(title).normalize('NFKD').replace(/[^\w\s]/g, '').trim().replace(/\s+/g, '_').toUpperCase().slice(0, 60) || 'NEW');

// What's wrong with each achievement, and with the list as a whole.
function achProblems(items) {
  const names = new Map();
  for (const x of items) if (x.apiName) names.set(x.apiName.toUpperCase(), (names.get(x.apiName.toUpperCase()) || 0) + 1);
  const per = new Map(items.map((x) => {
    const p = [];
    if (!x.title.trim()) p.push('No title');
    if (!x.description.trim()) p.push('No description');
    if (!x.apiName) p.push('No API name');
    else if (!API_NAME_RE.test(x.apiName)) p.push('API name: use letters, numbers and _ only');
    else if (names.get(x.apiName.toUpperCase()) > 1) p.push('Same API name as another achievement');
    if (!x.icon) p.push('No unlocked icon');
    else if (!assetByRel(x.icon)) p.push('Unlocked icon file not found');
    if (x.iconLocked && !assetByRel(x.iconLocked)) p.push('Locked icon file not found');
    if (x.target > 0 && !x.stat.trim()) p.push('Progress target without a stat');
    if (!x.unlock.trim()) p.push('No unlock condition');
    return [x.id, p];
  }));
  const list = [];
  const platinum = items.filter((x) => x.grade === 'platinum').length;
  if (platinum > 1) list.push(`${platinum} platinum trophies: a game has at most one`);
  return { per, list };
}

function achSummary(items) {
  const points = items.reduce((n, x) => n + x.points, 0);
  const grades = Object.keys(ACH_GRADES).filter(Boolean).map((g) => [g, items.filter((x) => x.grade === g).length]).filter(([, n]) => n);
  return { points, grades };
}

// Story links: entries, outline blocks and dialogue/quest graphs, by id.
function storyRef(sd, id) {
  if (!sd) return null;
  const e = sd.entries.find((x) => x.id === id);
  if (e) return { label: `${STORY_TYPES[e.type].one}: ${entryName(e)}`, open: () => { state.view = 'story'; openEntry(e.id); } };
  const i = sd.outline.findIndex((b) => b.id === id);
  if (i >= 0) {
    const b = sd.outline[i];
    const n = outlineNumbers(sd.outline)[i];
    return { label: `${outlineLabel(b, n)}: ${blockTitle(b)}`, open: () => { state.story.sub = 'outline'; state.story.sel.outline = b.id; state.view = 'story'; render(); } };
  }
  const g = sd.graphs.find((x) => x.id === id);
  if (g) return { label: `${g.kind === 'quest' ? 'Quest' : 'Dialogue'}: ${g.name || 'Untitled'}`, open: () => { state.story.sub = 'dialogue'; state.story.sel.graph = g.id; state.view = 'story'; render(); } };
  return null;
}
function pickStoryRefs(current) {
  const sd = storyOf(state.pid) && storyOf(state.pid).data;
  if (!sd) return Promise.resolve(null);
  const chosen = new Set(current);
  const nums = outlineNumbers(sd.outline);
  const groups = [
    ['Quests and dialogue', sd.graphs.map((g) => [g.id, `${g.kind === 'quest' ? 'Quest' : 'Dialogue'}: ${g.name || 'Untitled'}`])],
    ['Outline', sd.outline.map((b, i) => [b.id, `${'\u00a0\u00a0'.repeat(b.level)}${outlineLabel(b, nums[i])}: ${blockTitle(b)}`])],
    ['Story bible', sd.entries.slice().sort((x, y) => entryName(x).localeCompare(entryName(y))).map((e) => [e.id, `${entryName(e)} (${STORY_TYPES[e.type].one})`])],
  ].filter(([, rows]) => rows.length);
  const body = groups.length
    ? h('div', { class: 'story-pick-list' }, groups.map(([label, rows]) => [h('div', { class: 'story-group', style: 'padding-left:10px' }, label),
      rows.map(([id, text]) => h('label', { class: 'story-pick-row' }, h('input', { type: 'checkbox', checked: chosen.has(id), onchange: (e) => { if (e.target.checked) chosen.add(id); else chosen.delete(id); } }), h('span', { class: 'ellipsis' }, text)))]))
    : h('p', { class: 'muted' }, 'The Story tab is empty. Add quests, scenes or characters there first.');
  return modal({ title: 'Link to the story', body, actions: [{ label: 'Cancel', value: null }, { label: 'Done', primary: true, onClick: () => [...chosen] }] });
}
// Achievements linked to a story item (for the Story tab).
function achievementsFor(storyId) {
  const a = achOf(state.pid);
  return a && a.data ? a.data.items.filter((x) => x.story.includes(storyId)) : [];
}
function openAchievement(id) {
  flushStory();
  const a = achOf(state.pid);
  if (a) { a.sel = id; a.filter = { type: '', status: '', q: '' }; }
  state.view = 'achievements';
  render();
}

function iconPicker(x, key, label) {
  const rel = x[key];
  const item = rel && assetByRel(rel);
  return h('div', { class: 'ach-icon-pick' },
    h('span', { class: 'story-label' }, label),
    h('button', { class: 'ach-icon-slot' + (key === 'iconLocked' ? ' locked' : ''), title: rel || 'Choose an image from the project', onclick: async () => {
      const r = await pickAssets(rel ? [rel] : [], { single: true, title: label, images: true });
      if (r) { x[key] = r[0] || ''; achChanged(); renderMain(); }
    } }, item ? thumbFor(item) : rel ? h('span', { class: 'muted' }, 'Not found') : h('span', { class: 'muted' }, 'Choose…')),
    rel ? h('button', { class: 'linklike', onclick: () => { x[key] = ''; achChanged(); renderMain(); } }, 'Remove') : null);
}

// -------------------------------------------------------------------- view
function viewAchievements() {
  const a = achOf(state.pid);
  if (!a) { loadAchievements(); return h('div', { class: 'empty' }, 'Loading…'); }
  if (a.loading) return h('div', { class: 'empty' }, 'Loading…');
  if (!storyOf(state.pid)) loadStory(state.pid); // for story links
  const items = a.data.items;
  const f = a.filter;
  const q = f.q.toLowerCase();
  const shown = items.filter((x) => (!f.type || x.type === f.type) && (!f.status || x.status === f.status) && (!q || `${x.title} ${x.description} ${x.apiName}`.toLowerCase().includes(q)));
  const problems = achProblems(items);
  const sel = items.find((x) => x.id === a.sel) || shown[0] || null;
  if (sel) a.sel = sel.id;
  const add = () => {
    const x = { id: newId(), apiName: '', title: '', description: '', hidden: false, hiddenDescription: '', type: f.type || 'misc', status: 'idea', points: 0, grade: '', icon: '', iconLocked: '', stat: '', target: 0, unlock: '', missable: false, missableNote: '', story: [], notes: '' };
    items.splice(sel ? items.indexOf(sel) + 1 : items.length, 0, x);
    a.sel = x.id;
    a.filter = { type: f.type, status: '', q: '' };
    achChanged();
    renderMain();
    setTimeout(() => { const t = $('#ach-title'); if (t) t.focus(); });
  };
  const sum = achSummary(items);
  const counts = Object.keys(ACH_STATUS).map((k) => [k, items.filter((x) => x.status === k).length]);
  const withProblems = items.filter((x) => problems.per.get(x.id).length).length;

  const head = h('div', { class: 'row story-nav ach-head' },
    h('button', { class: 'btn small' + (items.length ? ' primary' : ''), onclick: add }, '+ Achievement'), // while empty, the big button is the main action
    h('span', { class: 'muted' }, plural(items.length, 'achievement')),
    sum.points ? h('span', { class: 'muted', title: 'Xbox base games have up to 1,000 points' }, `${sum.points.toLocaleString()} points`) : null,
    sum.grades.length ? h('span', { class: 'muted' }, sum.grades.map(([g, n]) => `${n} ${ACH_GRADES[g].toLowerCase()}`).join(' · ')) : null,
    items.length ? h('div', { class: 'story-progress ach-progress', title: counts.map(([k, n]) => `${ACH_STATUS[k]}: ${n}`).join(', ') },
      counts.map(([k, n]) => (n ? h('span', { class: `seg-${k}`, style: `flex:${n}` }) : null))) : null,
    h('div', { style: 'flex:1' }),
    h('button', { class: 'btn small', disabled: !items.length, title: 'A spreadsheet with one row per achievement', onclick: () => achExport('csv') }, 'Export CSV'),
    h('button', { class: 'btn small', disabled: !items.length, title: 'For your engine or build scripts', onclick: () => achExport('json') }, 'Export JSON'));

  const list = h('div', { class: 'story-list' },
    h('div', { class: 'story-list-head' },
      h('input', { type: 'search', placeholder: 'Search achievements', value: f.q, 'aria-label': 'Search achievements', oninput: (e) => {
        f.q = e.target.value;
        const pos = e.target.selectionStart;
        renderMain();
        const s = $('.ach .story-list-head input[type=search]');
        if (s) { s.focus(); s.setSelectionRange(pos, pos); }
      } })),
    h('div', { class: 'story-list-head', style: 'padding-top:0' },
      h('select', { 'aria-label': 'Type', value: f.type, onchange: (e) => { f.type = e.target.value; renderMain(); } }, h('option', { value: '' }, 'All types'), Object.entries(ACH_TYPES).map(([k, v]) => h('option', { value: k }, v))),
      h('select', { 'aria-label': 'Status', value: f.status, onchange: (e) => { f.status = e.target.value; renderMain(); } }, h('option', { value: '' }, 'Any status'), Object.entries(ACH_STATUS).map(([k, v]) => h('option', { value: k }, v)))),
    withProblems || problems.list.length ? h('div', { class: 'graph-problems ach-problems' }, [
      withProblems ? `${plural(withProblems, 'achievement')} need${withProblems === 1 ? 's' : ''} attention (orange)` : null,
      ...problems.list]
      .filter(Boolean).join('. ') + '.') : null,
    h('div', { class: 'story-items' }, shown.length
      ? shown.map((x) => {
        const icon = x.icon && assetByRel(x.icon);
        const bad = problems.per.get(x.id).length;
        return h('button', { class: 'story-item ach-item' + (x === sel ? ' active' : ''), 'data-aid': x.id, onclick: () => { a.sel = x.id; renderMain(); } },
          h('span', { class: 'ach-thumb' }, icon ? thumbFor(icon) : null),
          h('span', { class: 'ach-item-text' },
            h('span', { class: 'ellipsis ach-item-title' }, achTitle(x), x.hidden ? h('span', { class: 'muted' }, ' · hidden') : null),
            h('span', { class: 'muted ellipsis ach-item-desc' }, x.description || ' ')),
          bad ? h('span', { class: 'pill warn', title: problems.per.get(x.id).join('\n') }, bad) : h('span', { class: `pill status-${x.status === 'tested' ? 'done' : x.status === 'idea' ? 'idea' : 'draft'}` }, ACH_STATUS[x.status]));
      })
      : h('div', { class: 'muted story-list-empty' }, items.length ? 'Nothing matches.' : 'No achievements yet.')));

  let editor;
  if (!items.length) {
    editor = h('div', { class: 'story-start' },
      h('h2', null, 'Achievements'),
      h('p', { class: 'muted' }, 'Write the achievements (or trophies) for your game: what the player sees, how each one unlocks, its icons and points. Link them to quests and scenes from the Story tab, track which are built and tested, and export the list as CSV or JSON.'),
      h('button', { class: 'btn primary', onclick: add }, 'Add the first achievement'));
  } else if (!sel) editor = h('div', { class: 'empty' }, 'Choose an achievement.');
  else editor = achEditor(a, sel, problems.per.get(sel.id));

  const ed = h('div', { class: 'story-editor' }, editor);
  return h('div', { class: 'story ach' },
    head,
    h('div', { id: 'ach-remote' }, achBanner()),
    h('div', { class: 'story-part' }, list, ed),
    h('div', { class: 'muted gdd-status story-status', id: 'ach-status' }, achStatusText()));
}

function achStatusText() {
  const a = state.ach;
  if (!a || !a.data) return '';
  return a.saving ? 'Saving…' : a.remote ? 'Not saved: choose a version above' : a.dirty ? 'Unsaved changes' : a.savedAt ? `Saved ${new Date(a.savedAt).toLocaleTimeString()}` : '';
}
function updateAchStatus() {
  const el = $('#ach-status');
  if (el) el.textContent = achStatusText();
}

function achEditor(a, x, issues) {
  const items = a.data.items;
  const sd = storyOf(state.pid) && storyOf(state.pid).data;
  const relabel = () => {
    const el = $(`.ach-item[data-aid="${CSS.escape(x.id)}"]`);
    if (!el) return;
    el.querySelector('.ach-item-title').firstChild.textContent = achTitle(x);
    el.querySelector('.ach-item-desc').textContent = x.description || ' ';
  };
  // The API name follows the title until it's edited by hand.
  const autoApi = !x.apiName || x.apiName === apiNameFor(x.title);
  const apiInput = h('input', { type: 'text', class: 'ach-api', value: x.apiName, placeholder: 'ACH_FIRST_DELIVERY', spellcheck: 'false', 'aria-label': 'API name', oninput: (e) => { x.apiName = e.target.value.trim(); achChanged(); } });
  const move = (d) => {
    const i = items.indexOf(x);
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    [items[i], items[j]] = [items[j], items[i]];
    achChanged();
    renderMain();
  };
  const preview = h('div', { class: 'ach-preview' },
    h('div', { class: 'ach-preview-card' },
      h('div', { class: 'ach-preview-icon' }, x.icon && assetByRel(x.icon) ? thumbFor(assetByRel(x.icon)) : null),
      h('div', null, h('div', { class: 'ach-preview-title' }, achTitle(x)), h('div', { class: 'ach-preview-desc' }, x.description || 'Description'),
        x.target > 0 ? h('div', { class: 'ach-preview-bar' }, h('span', { style: 'width:35%' })) : null)),
    x.hidden ? h('div', { class: 'ach-preview-card locked' },
      h('div', { class: 'ach-preview-icon' }, x.iconLocked && assetByRel(x.iconLocked) ? thumbFor(assetByRel(x.iconLocked)) : h('span', null, '?')),
      h('div', null, h('div', { class: 'ach-preview-title' }, 'Hidden achievement'), h('div', { class: 'ach-preview-desc' }, x.hiddenDescription || 'Keep playing to unlock this.'))) : null,
    h('div', { class: 'muted', style: 'font-size:11px' }, x.hidden ? 'Unlocked, and as players see it before unlocking.' : 'As players see it.'));

  return h('div', { class: 'story-form ach-form' },
    h('div', { class: 'row story-form-head' },
      h('span', { class: 'story-type-pill' }, ACH_TYPES[x.type]),
      h('div', { style: 'flex:1' }),
      h('button', { class: 'btn small icon', title: 'Move up', 'aria-label': 'Move up', onclick: () => move(-1) }, '↑'),
      h('button', { class: 'btn small icon', title: 'Move down', 'aria-label': 'Move down', onclick: () => move(1) }, '↓'),
      h('button', { class: 'btn small danger', onclick: async () => {
        if (!(await confirmBox('Delete achievement', `Delete "${achTitle(x)}"?`, 'Delete'))) return;
        const i = items.indexOf(x);
        items.splice(i, 1);
        a.sel = (items[i] || items[i - 1] || {}).id || null;
        achChanged();
        renderMain();
      } }, 'Delete')),
    issues.length ? h('div', { class: 'ach-issues', role: 'status' }, h('strong', null, 'To fix: '), issues.join(' · ')) : null,
    h('div', { class: 'ach-top' },
      h('div', { class: 'ach-icons' }, iconPicker(x, 'icon', 'Unlocked icon'), iconPicker(x, 'iconLocked', 'Locked icon')),
      h('div', { class: 'ach-main' },
        storyInput(x, 'title', { id: 'ach-title', class: 'story-title-input', placeholder: 'Achievement title', 'aria-label': 'Title' }, (v) => {
          if (autoApi) { x.apiName = apiNameFor(v); apiInput.value = x.apiName; }
          relabel();
        }),
        storyInput(x, 'description', { class: 'story-summary', placeholder: 'What players read: "Deliver your first parcel."', 'aria-label': 'Description' }, relabel),
        h('div', { class: 'seg story-status-seg', role: 'radiogroup', 'aria-label': 'Status' }, Object.entries(ACH_STATUS).map(([k, label]) =>
          h('button', { class: 'btn small' + (x.status === k ? ' primary' : ''), role: 'radio', 'aria-checked': String(x.status === k), onclick: () => { x.status = k; achChanged(); renderMain(); } }, label)))),
      preview),
    h('div', { class: 'story-cols' },
      h('label', { class: 'field' }, h('span', null, 'API name'), apiInput, h('div', { class: 'muted', style: 'font-size:11px;margin-top:3px' }, 'The ID your code and the store use. Letters, numbers and _.')),
      h('label', { class: 'field' }, h('span', null, 'Type'), h('select', { value: x.type, onchange: (e) => { x.type = e.target.value; achChanged(); renderMain(); } }, Object.entries(ACH_TYPES).map(([k, v]) => h('option', { value: k }, v)))),
      h('div', { class: 'row', style: 'gap:10px;align-items:flex-start' },
        h('label', { class: 'field' }, h('span', null, 'Points'), h('input', { type: 'number', min: '0', max: '1000', step: '5', value: String(x.points), oninput: (e) => { x.points = Math.max(0, Math.min(1000, Math.round(Number(e.target.value) || 0))); achChanged(); } })),
        h('label', { class: 'field' }, h('span', null, 'Trophy grade'), h('select', { value: x.grade, onchange: (e) => { x.grade = e.target.value; achChanged(); renderMain(); } }, Object.entries(ACH_GRADES).map(([k, v]) => h('option', { value: k }, v)))))),
    h('div', { class: 'section-h' }, 'How it unlocks'),
    h('label', { class: 'field' }, h('span', null, 'Unlock condition'), storyInput(x, 'unlock', { multiline: true, class: 'ach-unlock', placeholder: 'Exactly when it unlocks, for whoever builds it: "Deliver a parcel to any NPC for the first time. Unlocks on the delivery confirmation screen."' })),
    h('div', { class: 'story-cols' },
      h('label', { class: 'field' }, h('span', null, 'Progress stat (optional)'), h('input', { type: 'text', value: x.stat, placeholder: 'drones_destroyed', spellcheck: 'false', oninput: (e) => { x.stat = e.target.value; achChanged(); } })),
      h('label', { class: 'field' }, h('span', null, 'Target'), h('input', { type: 'number', min: '0', value: x.target ? String(x.target) : '', placeholder: 'e.g. 100', oninput: (e) => { x.target = Math.max(0, Math.round(Number(e.target.value) || 0)); achChanged(); } }),
        h('div', { class: 'muted', style: 'font-size:11px;margin-top:3px' }, 'Shows players a progress bar, like 35 / 100.'))),
    h('div', { class: 'story-cols' },
      h('div', { class: 'field' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: x.hidden, onchange: (e) => { x.hidden = e.target.checked; achChanged(); renderMain(); } }), 'Hidden until unlocked'),
        x.hidden ? storyInput(x, 'hiddenDescription', { placeholder: 'Shown before unlocking (optional): "Keep playing to unlock this."', 'aria-label': 'Hidden description' }) : null),
      h('div', { class: 'field' },
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: x.missable, onchange: (e) => { x.missable = e.target.checked; achChanged(); renderMain(); } }), 'Missable'),
        x.missable ? storyInput(x, 'missableNote', { placeholder: 'When it can no longer be earned: "Only before leaving the Drift in Act 2."', 'aria-label': 'When it becomes missable' }) : null)),
    h('div', { class: 'section-h' }, 'In the story'),
    h('div', { class: 'field' },
      x.story.length ? h('div', { style: 'margin-bottom:6px' }, x.story.map((id) => {
        const r = storyRef(sd, id);
        return r ? h('div', { class: 'row', style: 'gap:6px' }, h('button', { class: 'linklike', style: 'flex:none', onclick: r.open }, r.label),
          h('button', { class: 'btn icon small', style: 'flex:none', title: 'Unlink', 'aria-label': `Unlink ${r.label}`, onclick: () => { x.story = x.story.filter((s) => s !== id); achChanged(); renderMain(); } }, '×')) : null;
      })) : null,
      h('button', { class: 'btn small', disabled: !sd, onclick: async () => {
        const r = await pickStoryRefs(x.story);
        if (r) { x.story = r; achChanged(); renderMain(); }
      } }, x.story.length ? 'Change…' : 'Link a quest, scene or character…')),
    h('label', { class: 'field' }, h('span', null, 'Notes'), storyInput(x, 'notes', { multiline: true, placeholder: 'Anything else: balancing, platform notes, ideas.' })));
}

// ---------------------------------------------------------------- export
function achRows(items) {
  const sd = storyOf(state.pid) && storyOf(state.pid).data;
  return items.map((x) => ({
    apiName: x.apiName,
    title: x.title,
    description: x.description,
    hidden: x.hidden,
    hiddenDescription: x.hiddenDescription,
    type: x.type,
    status: x.status,
    points: x.points,
    grade: x.grade,
    progressStat: x.stat,
    progressTarget: x.target,
    icon: x.icon,
    iconLocked: x.iconLocked,
    unlockCondition: x.unlock,
    missable: x.missable,
    missableNote: x.missableNote,
    story: x.story.map((id) => storyRef(sd, id)).filter(Boolean).map((r) => r.label),
  }));
}
async function achExport(kind) {
  flushAchievements();
  const slug = state.meta.name.replace(/[^\w-]+/g, '_');
  const p = await guard(() => api.saveFile(`${slug}_achievements.${kind}`, achText(kind)));
  if (p) savedToast(p);
}
function achText(kind) {
  const rows = achRows(state.ach.data.items);
  let text;
  if (kind === 'json') text = JSON.stringify({ game: state.meta.name, achievements: rows }, null, 2);
  else {
    const cols = Object.keys(rows[0]);
    const cell = (v) => {
      const s = Array.isArray(v) ? v.join('; ') : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v ?? '');
      const safe = /^[=+@\t\r]|^-\S/.test(s) ? "'" + s : s; // not a spreadsheet formula
      return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    text = '\uFEFF' + [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';
  }
  return text;
}

// For the design doc's Insert… menu.
function achievementsMarkdown() {
  const a = achOf(state.pid);
  const items = a && a.data ? a.data.items : [];
  if (!items.length) return '- (no achievements yet)';
  return items.map((x) => `- **${achTitle(x)}**${x.hidden ? ' (hidden)' : ''}${x.points ? `, ${x.points} pts` : ''}${x.grade ? `, ${x.grade}` : ''}: ${x.description || ''}`.replace(/: $/, '')).join('\n');
}
