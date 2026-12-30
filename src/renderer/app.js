'use strict';
/* global window, document */
const api = window.vg;

// ------------------------------------------------------------------ constants
const CATEGORIES = {
  // short: one-word name for the list view's Type column
  model: { label: '3D Models', short: '3D model', badge: '3D', color: '#7c6cff' },
  texture: { label: 'Images & Textures', short: 'Image', badge: 'IMG', color: '#3fa7d6' },
  material: { label: 'Materials', short: 'Material', badge: 'MAT', color: '#c86fd6' },
  audio: { label: 'Audio', short: 'Audio', badge: 'SFX', color: '#e6a23c' },
  video: { label: 'Video', short: 'Video', badge: 'VID', color: '#e5534b' },
  animation: { label: 'Animation', short: 'Animation', badge: 'ANI', color: '#f07fa0' },
  level: { label: 'Levels & Scenes', short: 'Level', badge: 'LVL', color: '#3fbf7f' },
  engine: { label: 'Engine assets', short: 'Engine', badge: 'ENG', color: '#5bc0be' },
  code: { label: 'Code & Config', short: 'Code', badge: 'SRC', color: '#9aa5b1' },
  font: { label: 'Fonts', short: 'Font', badge: 'FNT', color: '#d6c26f' },
  doc: { label: 'Documents', short: 'Doc', badge: 'DOC', color: '#8d949e' },
  other: { label: 'Other', short: 'Other', badge: '?', color: '#6b7280' },
};
const STATUSES = {
  '': { label: 'No status', color: '#4b5563' },
  wip: { label: 'Work in progress', color: '#e6a23c' },
  review: { label: 'Needs review', color: '#4f9dff' },
  approved: { label: 'Approved', color: '#3fbf7f' },
  final: { label: 'Final', color: '#2dd4bf' },
  placeholder: { label: 'Placeholder', color: '#a78bfa' },
  deprecated: { label: 'Deprecated', color: '#e5534b' },
};
const ORIGINS = {
  '': 'Unspecified',
  original: 'Original (made by us)',
  purchased: 'Purchased / marketplace',
  free: 'Free / open license',
  licensed: 'Licensed / contracted',
  commissioned: 'Commissioned',
  generated: 'AI / procedurally generated',
};
// One-word origins for the list view (full text on hover).
const ORIGIN_SHORT = { original: 'Original', purchased: 'Purchased', free: 'Free', licensed: 'Licensed', commissioned: 'Commissioned', generated: 'Generated' };
const THIRD_PARTY = new Set(['purchased', 'free', 'licensed', 'commissioned', 'generated']);
const TOOL_CATEGORIES = ['Engine', '3D / DCC', 'Texturing', '2D / Art', 'Animation', 'Audio', 'Audio middleware', 'Level design', 'IDE', 'Language', 'Version control', 'Plugin', 'Library', 'Service', 'Other'];
const LICENSE_SUGGESTIONS = ['Commercial', 'Subscription', 'Free', 'Open source (MIT)', 'Open source (GPL)', 'Open source (Apache 2.0)', 'CC0', 'CC BY 4.0', 'CC BY-SA 4.0', 'Royalty-free', 'Marketplace standard license', 'Personal / educational'];
const ENGINES = ['', 'Unreal Engine', 'Unity', 'Godot', 'GameMaker', 'Defold', 'Bevy', 'LÖVE', 'Custom engine', 'Other'];
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico', '.avif']);
const AUDIO_EXTS = new Set(['.wav', '.mp3', '.ogg', '.flac', '.m4a', '.opus']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.ogv', '.mov']);
const PAGE = 300;

// ---------------------------------------------------------------------- state
const emptyFilters = () => ({ q: '', cat: '', status: '', origin: '', tag: '', only: '', who: '' });
const state = {
  projects: [],
  pid: null,
  meta: null,
  scan: null,
  scanning: false,
  view: 'overview',
  filters: emptyFilters(),
  layout: 'grid',
  limit: PAGE,
  selected: new Set(),
  anchor: null,
  toolSel: null,
  library: [],
  page: 'project', // 'project' | 'installed'
  installed: null, // { at, items } cached scan of this PC
  installedScanning: false,
  installedQ: '',
  appInfo: null,
  prefs: null, // { theme: 'system'|'dark'|'light', zoom }
  storage: null, // storage + backup status from the main process
  undo: [], // batch edits that can be undone: { pid, snap, label }
  claims: [], // everyone's "working on this" claims on the open project
  claimOk: new Set(), // claims the user chose to edit past, this session
};

// -------------------------------------------------------------------- helpers
const fmtSize = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
const fmtDate = (t) => (t ? new Date(t).toLocaleString() : '');
const assetUrl = (rel) => `vgasset://p/${encodeURIComponent(state.pid)}/${rel.split('/').map(encodeURIComponent).join('/')}`;
const projectColor = (id) => `hsl(${[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % 360} 60% 55%)`;

// "Saved C:\…\file.md" with a way to find the file.
function savedToast(p) {
  toast(`Saved ${p.split(/[\\/]/).pop()}`, false, 8000, { label: 'Show in folder', onClick: () => guard(() => api.shell.revealSaved(p)) });
}
// Show a problem next to the field it concerns. Returns false, so a dialog
// action can `return fieldError(...)` to stay open. Cleared on the next edit.
function fieldError(el, msg) {
  const host = el.closest('label.field') || el.parentElement;
  let err = host.querySelector(':scope > .field-error');
  if (!err) {
    err = h('div', { class: 'field-error', role: 'alert' });
    host.append(err);
  }
  err.textContent = msg;
  el.classList.add('invalid');
  el.setAttribute('aria-invalid', 'true');
  if (typeof el.focus === 'function') el.focus();
  el.addEventListener('input', () => {
    err.remove();
    el.classList.remove('invalid');
    el.removeAttribute('aria-invalid');
  }, { once: true });
  return false;
}

function field(label, input) {
  if (input.dataset && !input.dataset.fk) input.dataset.fk = label;
  return h('label', { class: 'field' }, h('span', null, label), input);
}
function select(options, value, attrs = {}) {
  const entries = Array.isArray(options) ? options.map((o) => [o, o || '—']) : Object.entries(options).map(([k, v]) => [k, typeof v === 'string' ? v : v.label]);
  return h('select', { ...attrs, value }, entries.map(([k, v]) => h('option', { value: k }, v)));
}
function datalist(id, values) {
  return h('datalist', { id }, values.map((v) => h('option', { value: v })));
}

// ---------------------------------------------------------------- data access
const itemMetaOf = (item) => (item.kind === 'external' ? item.ext_ : state.meta.assets[item.rel] || {});

function buildItems() {
  if (!state.meta) return [];
  const items = [];
  for (const f of (state.scan && state.scan.files) || []) items.push({ key: 'f:' + f.rel, kind: 'file', ...f });
  for (const m of (state.scan && state.scan.missing) || []) items.push({ key: 'f:' + m.rel, kind: 'missing', ...m });
  for (const x of state.meta.external) items.push({ key: 'x:' + x.id, kind: 'external', name: x.name, rel: '', ext: '', category: x.category || 'other', ext_: x });
  return items;
}

function hasIssue(item) {
  const m = itemMetaOf(item);
  return item.kind === 'missing' || (THIRD_PARTY.has(m.origin) && !m.license) || (m.attribution && !m.author);
}

// ---- art first
// Art leads the asset list; code, config and docs sort last and are hidden
// unless asked for. Choices are remembered on this PC.
const ART_ORDER = ['texture', 'model', 'material', 'animation', 'audio', 'video', 'level', 'font', 'engine', 'other', 'code', 'doc'];
const NON_ART = new Set(['code', 'doc']);
const ASSET_SORTS = { art: 'Art first', folder: 'Folder', name: 'Name', recent: 'Recently changed' };
const uiPref = (key, fallback) => {
  try { const v = localStorage.getItem('vgb.' + key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; }
};
const setUiPref = (key, value) => { try { localStorage.setItem('vgb.' + key, JSON.stringify(value)); } catch { /* ignore */ } };
state.assetSort = ASSET_SORTS[uiPref('assetSort', 'art')] ? uiPref('assetSort', 'art') : 'art';
state.moreFilters = uiPref('moreFilters', false) === true;
state.showNonArt = uiPref('showNonArt', false) === true;

// Code/docs are hidden only in the plain view: any search or filter shows them.
function nonArtHidden() {
  const f = state.filters;
  // Any search or filter shows them, so a filtered count is never short.
  return !state.showNonArt && !f.q.trim() && !f.cat && !f.only && !f.status && !f.origin && !f.tag && !f.who;
}

function sortAssets(items) {
  const rank = (c) => { const i = ART_ORDER.indexOf(c); return i < 0 ? ART_ORDER.length : i; };
  const by = {
    art: (a, b) => rank(a.category) - rank(b.category) || (a.rel || a.name).localeCompare(b.rel || b.name),
    folder: (a, b) => (a.rel || '~' + a.name).localeCompare(b.rel || '~' + b.name),
    name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }),
    recent: (a, b) => (b.mtime || 0) - (a.mtime || 0) || a.name.localeCompare(b.name),
  }[state.assetSort] || (() => 0);
  return items.sort(by);
}

// Source files Chromium can't draw (.aseprite, .kra, .psd, .blend…) borrow the
// thumbnail of the image exported from them: same name (sky_bg.kra -> sky_bg.png),
// or a name that starts with it (hero.aseprite -> hero_idle.png).
let exportIndex = { scan: null, byStem: new Map() };
const stemOf = (rel) => rel.split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();
function previewSourceFor(item) {
  if (item.kind !== 'file' || IMAGE_EXTS.has(item.ext) || !['texture', 'model', 'material', 'animation'].includes(item.category)) return null;
  if (exportIndex.scan !== state.scan) {
    exportIndex = { scan: state.scan, byStem: new Map() };
    for (const f of (state.scan && state.scan.files) || []) {
      if (!IMAGE_EXTS.has(f.ext)) continue;
      const s = stemOf(f.rel);
      if (!exportIndex.byStem.has(s)) exportIndex.byStem.set(s, []);
      exportIndex.byStem.get(s).push(f.rel);
    }
  }
  const stem = stemOf(item.rel);
  if (stem.length < 2) return null;
  let candidates = exportIndex.byStem.get(stem) || [];
  if (!candidates.length) {
    for (const [s, rels] of exportIndex.byStem) if (/^[-_. ]/.test(s.slice(stem.length)) && s.startsWith(stem)) candidates = candidates.concat(rels);
  }
  if (!candidates.length) return null;
  // Prefer the export closest to the source in the folder tree, then the shortest name.
  const shared = (a, b) => { const x = a.split('/'); const y = b.split('/'); let n = 0; while (n < x.length && x[n] === y[n]) n++; return n; };
  return candidates.slice().sort((a, b) => shared(b, item.rel) - shared(a, item.rel) || a.length - b.length || a.localeCompare(b))[0];
}

function filteredItems() {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  const hideNonArt = nonArtHidden();
  return sortAssets(buildItems().filter((it) => {
    if (hideNonArt && NON_ART.has(it.category)) return false;
    const m = itemMetaOf(it);
    if (f.cat && it.category !== f.cat) return false;
    if (f.status && (m.status || '') !== (f.status === '-' ? '' : f.status)) return false;
    if (f.origin === 'thirdparty' ? !THIRD_PARTY.has(m.origin) : f.origin && (m.origin || '') !== (f.origin === '-' ? '' : f.origin)) return false;
    if (f.tag && !(m.tags || []).includes(f.tag)) return false;
    if (f.who && !matchesWho(it, m, f.who)) return false;
    if (f.only === 'tracked' && !Object.keys(m).length) return false;
    if (f.only === 'external' && it.kind !== 'external') return false;
    if (f.only === 'missing' && it.kind !== 'missing') return false;
    if (f.only === 'issues' && !hasIssue(it)) return false;
    if (f.only === 'unlicensed' && !(it.kind !== 'missing' && THIRD_PARTY.has(m.origin) && !m.license)) return false;
    if (f.only === 'noauthor' && !(it.kind !== 'missing' && m.attribution && !m.author)) return false;
    if (f.only === 'unfinished' && !(it.kind !== 'missing' && (m.status === 'wip' || m.status === 'review'))) return false;
    if (f.only === 'nosource' && !(it.kind !== 'missing' && THIRD_PARTY.has(m.origin) && !m.sourceUrl)) return false;
    if (q) {
      const hay = [it.name, it.rel, m.author, m.assignee, m.notes, m.license, ...(m.tags || []), ...fieldDefs().map((f) => fmtCustom(f, (m.custom || {})[f.id]))].join(' ').toLowerCase();
      if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  }));
}

function allTags() {
  const s = new Set();
  for (const a of Object.values(state.meta.assets)) (a.tags || []).forEach((t) => s.add(t));
  for (const x of state.meta.external) (x.tags || []).forEach((t) => s.add(t));
  return [...s].sort((a, b) => a.localeCompare(b));
}

function toolUsage(toolId) {
  let n = 0;
  for (const a of Object.values(state.meta.assets)) if ((a.toolIds || []).includes(toolId)) n++;
  for (const x of state.meta.external) if ((x.toolIds || []).includes(toolId)) n++;
  return n;
}

// ------------------------------------------------------------------ team
// "Assigned to" is an asset field; claims ("I'm working on this") come from
// each person's own claims file, refreshed every 30 seconds.
const myName = () => ((state.prefs && state.prefs.userName) || (state.appInfo && state.appInfo.defaultUserName) || '').trim();
const sameName = (a, b) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
const isMine = (m) => sameName(m.assignee, myName());
const DONE_STATUSES = new Set(['approved', 'final', 'deprecated']);

function people() {
  const names = new Map();
  const add = (n) => { if (n && n.trim() && !names.has(n.trim().toLowerCase())) names.set(n.trim().toLowerCase(), n.trim()); };
  add(myName());
  for (const a of Object.values(state.meta.assets)) add(a.assignee);
  for (const x of state.meta.external) add(x.assignee);
  for (const c of state.claims) add(c.by);
  for (const a of state.meta.activity.slice(0, 500)) add(a.by);
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

const liveClaims = () => state.claims.filter((c) => Date.parse(c.until) > Date.now());
const claimsOn = (key) => liveClaims().filter((c) => c.ref === key);
const othersClaimsOn = (key) => claimsOn(key).filter((c) => !c.mine);

function matchesWho(it, m, who) {
  if (who === 'me') return isMine(m);
  if (who === '-') return !m.assignee;
  if (who === 'claimed') return claimsOn(it.key).length > 0;
  if (who === 'myclaims') return claimsOn(it.key).some((c) => c.mine);
  return who.startsWith('p:') && sameName(m.assignee, who.slice(2));
}

// "15:40", "tomorrow 15:40" or a date and time.
function fmtWhen(iso) {
  const d = new Date(iso);
  const t = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date())) / 864e5);
  if (diff === 0) return t;
  if (diff === 1) return `tomorrow ${t}`;
  if (diff === -1) return `yesterday ${t}`;
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${t}`;
}
// Someone else's claim, as a sentence. The same name on another PC says so.
function claimText(c) {
  const who = sameName(c.by, myName()) ? `You (on ${c.pc || 'another PC'})` : c.by;
  return `${who} ${who.startsWith('You') ? 'are' : 'is'} working on this, until ${fmtWhen(c.until)}. Started ${fmtWhen(c.since)}.`;
}

async function refreshClaims() {
  const id = state.pid;
  if (!id) return;
  const list = await api.claims.list(id).catch(() => null);
  if (!list || state.pid !== id) return;
  setClaims(list);
}
function setClaims(list) {
  const sig = (l) => JSON.stringify(l.map((c) => [c.ref, c.by, c.until, c.mine]).sort());
  if (sig(list) === sig(state.claims)) return;
  state.claims = list;
  redrawForClaims();
}
// Don't redraw under someone typing: a redraw would drop what they typed.
function redrawForClaims() {
  clearTimeout(redrawForClaims.t);
  if (isTyping() || $('.modal-backdrop')) {
    redrawForClaims.t = setTimeout(redrawForClaims, 2000);
    return;
  }
  render();
}
setInterval(() => { if (document.visibilityState === 'visible') refreshClaims(); }, 30e3);

const CLAIM_LENGTHS = { 60: '1 hour', 240: '4 hours', 1440: '1 day', 4320: '3 days', 10080: '1 week' };
state.claimFor = CLAIM_LENGTHS[uiPref('claimFor', 240)] ? uiPref('claimFor', 240) : 240;

async function claimItems(items, minutes) {
  const refs = items.filter((it) => it.kind !== 'missing').map((it) => it.key);
  if (!refs.length) return;
  if (minutes > 0) {
    const others = [...new Set(refs.flatMap((k) => othersClaimsOn(k).map((c) => c.by)))];
    if (others.length && !(await confirmBox('Someone is already working on this',
      `${others.join(', ')} ${others.length === 1 ? 'is' : 'are'} already working on ${refs.length === 1 ? 'this asset' : 'some of these assets'}. Mark ${refs.length === 1 ? 'it' : 'them'} as yours too?`, 'Mark as mine too'))) return;
  }
  const list = await guard(() => api.claims.set(state.pid, refs, minutes));
  if (!list) return;
  state.claims = list;
  render();
  const what = refs.length === 1 ? (items[0].name || 'the asset') : `${refs.length} assets`;
  toast(minutes > 0 ? `You're working on ${what} until ${fmtWhen(new Date(Date.now() + minutes * 60e3).toISOString())}.` : `Stopped working on ${what}.`);
}

// Before editing assets someone else is working on, ask once per claim.
async function okToEdit(items) {
  const hits = items.flatMap((it) => othersClaimsOn(it.key).map((c) => ({ it, c, key: `${c.ref}|${c.by}|${c.since}` }))).filter((x) => !state.claimOk.has(x.key));
  if (!hits.length) return true;
  const names = [...new Set(hits.map((x) => x.c.by))];
  const text = items.length === 1
    ? `${claimText(hits[0].c)} Your change may clash with theirs. Edit anyway?`
    : `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} working on ${new Set(hits.map((x) => x.it.key)).size} of these assets. Your change may clash with theirs. Edit anyway?`;
  if (!(await confirmBox('Someone is working on this', text, 'Edit anyway'))) return false;
  for (const x of hits) state.claimOk.add(x.key);
  return true;
}

// A custom field that does the built-in "Assigned to"'s job, made before it
// existed. Offered for a one-click move.
const assigneeLikeField = () => fieldDefs().find((f) => ['text', 'choice'].includes(f.type) && /^(assigned( to)?|assignee|owner)$/i.test(f.name.trim()));
function adoptBanner() {
  const f = assigneeLikeField();
  if (!f) return null;
  const n = [...Object.values(state.meta.assets), ...state.meta.external].filter((a) => a.custom && a.custom[f.id] !== undefined).length;
  return h('div', { class: 'engine-banner' },
    h('span', { style: 'flex:1' }, `Your custom field "${f.name}" does the same job as the built-in "Assigned to", which My work and the filters use.`),
    h('button', { class: 'btn primary', onclick: async () => {
      if (!(await confirmBox('Move into "Assigned to"', `Copy "${f.name}" on ${n} asset${n === 1 ? '' : 's'} into the built-in "Assigned to", then remove the custom field? Assets that already have a built-in assignee keep it.`, 'Move'))) return;
      if (await applyMeta(api.fields.adoptAssignee(state.pid, f.id))) toast(`Moved "${f.name}" into "Assigned to".`);
    } }, `Move into "Assigned to"`));
}

function avatar(name, extra = '') {
  if (!name) return null;
  const initials = name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const hue = [...name.toLowerCase()].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 360;
  return h('span', { class: 'avatar' + (sameName(name, myName()) ? ' me' : '') + extra, title: `Assigned to ${name}`, style: `--hue:${hue}` }, initials);
}

async function refreshProjects() {
  state.projects = await api.projects.list();
}

async function openProject(id) {
  // Refresh the sidebar's issue counts (the project we're leaving may have changed).
  refreshProjects().then(renderSidebar).catch(() => {});
  flushGdd();
  flushStory();
  flushAchievements();
  state.gdd = null;
  state.story = null;
  state.ach = null;
  state.page = 'project';
  if (state.pid !== id) state.undo = [];
  state.pid = id;
  loadStory(id); // in the background: the asset pane's "In the story" and Insert… use it
  loadAchievements(id);
  loadGdd(); // in the background: My work lists sections assigned to you
  state.meta = null;
  state.scan = null;
  state.selected.clear();
  state.toolSel = null;
  state.limit = PAGE;
  state.filters = emptyFilters();
  state.claims = [];
  render();
  const meta = await guard(() => api.projects.get(id));
  if (!meta || state.pid !== id) return render();
  state.meta = meta;
  render();
  refreshClaims();
  await rescan();
}

async function rescan(quiet) {
  if (!state.pid || state.scanning) return;
  const id = state.pid;
  state.scanning = true;
  if (!quiet) render();
  const scan = await guard(() => api.assets.scan(id));
  state.scanning = false;
  if (state.pid !== id) return;
  if (scan) {
    state.scan = scan;
    state.meta = await api.projects.get(id);
    if (scan.truncated) toast(`Only the first ${scan.limit} files were indexed.`, true);
  }
  // drop selections that vanished
  const keys = new Set(buildItems().map((i) => i.key));
  for (const k of [...state.selected]) if (!keys.has(k)) state.selected.delete(k);
  render();
}

async function applyMeta(promise) {
  const meta = await guard(() => promise);
  if (meta) {
    state.meta = meta;
    render();
  }
  return meta;
}

// note: how a batch edit is described in Activity ("Set status to … on 12
// assets"). A batch logs one entry covering every item, files and external.
async function updateItems(items, patch, note) {
  if (!(await okToEdit(items))) {
    renderDetail(); // put the controls back to the stored values
    return null;
  }
  const files = items.filter((i) => i.kind !== 'external').map((i) => i.rel);
  const ext = items.filter((i) => i.kind === 'external');
  const batch = items.length > 1;
  return applyMeta((async () => {
    let meta;
    for (const it of ext) {
      const cur = it.ext_;
      const next = { ...cur, ...patch };
      if (patch.addTags) next.tags = [...new Set([...(cur.tags || []), ...patch.addTags])];
      if (patch.removeTags) next.tags = (cur.tags || []).filter((t) => !patch.removeTags.includes(t));
      if (patch.addToolIds) next.toolIds = [...new Set([...(cur.toolIds || []), ...patch.addToolIds])];
      if (patch.custom) next.custom = mergeCustomClient(cur.custom, patch.custom);
      delete next.addTags; delete next.removeTags; delete next.addToolIds;
      meta = await api.external.upsert(state.pid, next, { quiet: batch });
    }
    if (files.length || batch) meta = await api.assets.update(state.pid, files, patch, batch ? { note, extraRefs: ext.map((it) => `x:${it.ext_.id}`) } : {});
    return meta;
  })());
}

// ---------------------------------------------------------- custom fields
// Project-defined asset fields (Project settings > Custom fields). Values
// live in each asset's `custom`, keyed by field id; '' clears a value.
const FIELD_TYPE_LABELS = { text: 'Text', choice: 'Choice', date: 'Date', number: 'Number', yesno: 'Yes / No' };
const fieldDefs = () => (state.meta && state.meta.fields) || [];

function fmtCustom(def, v) {
  if (v == null || v === '') return '';
  if (def.type === 'yesno') return v ? 'Yes' : '';
  if (def.type === 'date') {
    const d = new Date(`${v}T00:00`);
    return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString();
  }
  return String(v);
}

function mergeCustomClient(cur, patch) {
  const out = { ...(cur || {}) };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v == null || v === '' || v === false) delete out[k];
    else out[k] = v;
  }
  return out;
}

// Values already used for a text field, offered as suggestions.
function usedValues(fid) {
  const set = new Set();
  for (const a of Object.values(state.meta.assets)) if (a.custom && typeof a.custom[fid] === 'string') set.add(a.custom[fid]);
  for (const x of state.meta.external) if (x.custom && typeof x.custom[fid] === 'string') set.add(x.custom[fid]);
  return [...set].sort((a, b) => a.localeCompare(b)).slice(0, 200);
}

// One asset's control for a field. onSet('') clears the value.
function customControl(def, value, onSet) {
  const fk = `cf-${def.id}`;
  if (def.type === 'choice') {
    const opts = [...def.options];
    if (value && !opts.includes(value)) opts.push(value); // keep a value whose option was renamed
    return select({ '': '—', ...Object.fromEntries(opts.map((o) => [o, o])) }, value || '', { 'data-fk': fk, onchange: (e) => onSet(e.target.value) });
  }
  if (def.type === 'yesno') return h('label', { class: 'check', style: 'margin:0' }, h('input', { type: 'checkbox', 'data-fk': fk, checked: !!value, onchange: (e) => onSet(e.target.checked ? true : '') }), 'Yes');
  if (def.type === 'date') return h('input', { type: 'date', 'data-fk': fk, value: value || '', onchange: (e) => onSet(e.target.value) });
  if (def.type === 'number') return h('input', { type: 'number', 'data-fk': fk, value: value ?? '', onchange: (e) => onSet(e.target.value === '' ? '' : Number(e.target.value)) });
  const list = `dl-cf-${def.id}`;
  return h('div', null, h('input', { type: 'text', 'data-fk': fk, list, value: value || '', onchange: (e) => onSet(e.target.value.trim()) }), datalist(list, usedValues(def.id)));
}

// The batch panel's control: choices offer "leave unchanged" and "clear";
// typed values apply on Enter or when leaving the field.
function customBatchControl(def, onSet) {
  const LEAVE = '__leave';
  if (def.type === 'choice' || def.type === 'yesno') {
    const opts = def.type === 'yesno' ? { yes: 'Yes', '': 'No (clear)' } : { ...Object.fromEntries(def.options.map((o) => [o, o])), '': '— clear —' };
    return select({ [LEAVE]: '— leave unchanged —', ...opts }, LEAVE, { onchange: (e) => e.target.value !== LEAVE && onSet(e.target.value === 'yes' ? true : e.target.value) });
  }
  const type = def.type === 'date' ? 'date' : def.type === 'number' ? 'number' : 'text';
  const list = type === 'text' ? `dl-cfb-${def.id}` : null;
  return h('div', null,
    h('input', { type, list, placeholder: type === 'text' ? 'Type a value, then press Enter or Tab' : '', onchange: (e) => {
      const v = e.target.value.trim();
      if (v) onSet(type === 'number' ? Number(v) : v);
    } }),
    list ? datalist(list, usedValues(def.id)) : null);
}

function fieldsPanel() {
  const defs = fieldDefs();
  const saveDefs = (next) => applyMeta(api.fields.set(state.pid, next));
  const countUsing = (fid) => [...Object.values(state.meta.assets), ...state.meta.external].filter((a) => a.custom && a.custom[fid] !== undefined).length;
  const move = (i, d) => {
    const next = defs.slice();
    [next[i], next[i + d]] = [next[i + d], next[i]];
    saveDefs(next);
  };
  return h('div', { class: 'panel' },
    adoptBanner(),
    h('div', { class: 'row', style: 'margin-bottom:6px' },
      h('h3', { style: 'margin:0' }, 'Custom fields'),
      h('div', { style: 'flex:none' }, h('button', { class: 'btn small', onclick: () => fieldDialog() }, '+ Add field'))),
    h('p', { class: 'muted', style: 'margin-top:0' }, 'Your own fields on every asset, such as "Due date", "Platform" or "Rights expire". They appear in the asset details, batch edits, list view, search and the assets CSV.'),
    defs.length ? defs.map((f, i) => h('div', { class: 'field-def' },
      h('span', { class: 'field-def-name' }, f.name),
      h('span', { class: 'muted' }, FIELD_TYPE_LABELS[f.type] + (f.type === 'choice' && f.options.length ? `: ${f.options.join(', ')}` : '')),
      h('span', { class: 'muted nowrap' }, `${countUsing(f.id)} set`),
      h('span', { class: 'field-def-tools' },
        h('button', { class: 'btn small icon', title: 'Move up', disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
        h('button', { class: 'btn small icon', title: 'Move down', disabled: i === defs.length - 1, onclick: () => move(i, 1) }, '↓'),
        h('button', { class: 'btn small', onclick: () => fieldDialog(f) }, 'Edit'),
        h('button', { class: 'btn small danger', onclick: async () => {
          const n = countUsing(f.id);
          if (!(await confirmBox('Remove field', `Remove the field "${f.name}"${n ? ` and its values on ${n} asset${n === 1 ? '' : 's'}` : ''}? This can't be undone.`, 'Remove'))) return;
          if (await saveDefs(defs.filter((x) => x.id !== f.id))) toast(`Removed "${f.name}"`);
        } }, 'Remove'))))
      : h('div', { class: 'muted' }, 'No custom fields yet.'));
}

async function fieldDialog(existing) {
  const e = existing || {};
  const inUse = existing ? [...Object.values(state.meta.assets), ...state.meta.external].some((a) => a.custom && a.custom[e.id] !== undefined) : false;
  const name = h('input', { type: 'text', value: e.name || '', placeholder: 'e.g. Assigned to, Due date, Platform' });
  const type = select(FIELD_TYPE_LABELS, e.type || 'text', { disabled: inUse, onchange: () => { optsRow.style.display = type.value === 'choice' ? '' : 'none'; } });
  const opts = h('textarea', { placeholder: 'One option per line, e.g.\nPC\nSwitch\nMobile', value: (e.options || []).join('\n') });
  const optsRow = field('Options', opts);
  optsRow.style.display = (e.type || 'text') === 'choice' ? '' : 'none';
  const body = h('div', null,
    field('Name', name),
    field('Type', type),
    inUse ? h('p', { class: 'muted', style: 'margin:-6px 0 10px;font-size:12px' }, 'The type can\'t change once assets have values for this field.') : null,
    optsRow);
  const r = await modal({ title: existing ? `Edit "${e.name}"` : 'Add a custom field', body, actions: [
    { label: 'Cancel', value: null },
    { label: existing ? 'Save' : 'Add field', primary: true, onClick: () => {
      const n = name.value.trim();
      if (!n) return fieldError(name, 'Enter a name for the field.');
      if (fieldDefs().some((f) => f.id !== e.id && f.name.toLowerCase() === n.toLowerCase())) return fieldError(name, 'There is already a field with this name.');
      const options = opts.value.split('\n').map((o) => o.trim()).filter(Boolean);
      if (type.value === 'choice' && !options.length) return fieldError(opts, 'Enter at least one option.');
      return { id: e.id, name: n, type: type.value, options };
    } }] });
  if (!r) return;
  const next = existing ? fieldDefs().map((f) => (f.id === e.id ? r : f)) : [...fieldDefs(), r];
  if (await applyMeta(api.fields.set(state.pid, next))) toast(existing ? `Saved "${r.name}"` : `Added "${r.name}". Set it in an asset's details or for several at once.`);
}

// ------------------------------------------------------------- activity
// Activity entries: { at, by?, text, assets?: refs, changes?: [{ f, from, to }] }.
const CHANGE_NAMES = { status: 'Status', assignee: 'Assigned to', origin: 'Origin', author: 'Author', license: 'License', sourceUrl: 'Source URL', attribution: 'Attribution', notes: 'Notes', tags: 'Tags', toolIds: 'Made with', name: 'Name', category: 'Type' };

function fmtChange(c) {
  if (c.f === 'notes') return 'edited the notes';
  const toolName = (tid) => (state.meta.tools.find((t) => t.id === tid) || { name: 'a removed tool' }).name;
  if (c.f === 'tags' || c.f === 'toolIds') {
    const a = c.from || [];
    const b = c.to || [];
    const name = c.f === 'tags' ? (t) => `#${t}` : toolName;
    const parts = [...b.filter((x) => !a.includes(x)).map((x) => `+${name(x)}`), ...a.filter((x) => !b.includes(x)).map((x) => `−${name(x)}`)];
    return `${CHANGE_NAMES[c.f]}: ${parts.join(', ')}`;
  }
  if (c.f === 'assignee') return c.from == null ? `Assigned to ${c.to}` : c.to == null ? `Unassigned (was ${c.from})` : `Reassigned: ${c.from} → ${c.to}`;
  let label = CHANGE_NAMES[c.f];
  let fmt = (v) => `"${v}"`;
  if (c.f === 'status') fmt = (v) => (STATUSES[v] || { label: v }).label;
  else if (c.f === 'origin') fmt = (v) => ORIGINS[v] || v;
  else if (c.f === 'category') fmt = (v) => (CATEGORIES[v] || { label: v }).label;
  else if (c.f === 'attribution') fmt = (v) => (v ? 'required' : 'not required');
  else if (c.f.startsWith('custom.')) {
    const def = fieldDefs().find((f) => f.id === c.f.slice(7));
    label = def ? def.name : 'A removed field';
    fmt = (v) => (def ? (def.type === 'text' ? `"${fmtCustom(def, v)}"` : fmtCustom(def, v)) : String(v));
  }
  if (c.f === 'attribution') return `Attribution ${fmt(c.to)}`;
  if (c.from == null) return `${label} set to ${fmt(c.to)}`;
  if (c.to == null) return `${label} cleared`;
  return `${label}: ${fmt(c.from)} → ${fmt(c.to)}`;
}

// "Today 17:35", "Yesterday 09:02", "14 Dec 21:05", "14 Dec 2025": short enough
// for a narrow column; the full date and time are on hover.
function fmtWhen(t) {
  if (!t) return '';
  const d = new Date(t);
  const now = new Date();
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 864e5);
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Yesterday ${time}`;
  const date = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
  return d.getFullYear() === now.getFullYear() ? `${date} ${time}` : date;
}

// opts.compact: one line per entry (the Overview): who, what, then when.
function activityRow(a, opts = {}) {
  if (opts.compact) {
    const who = a.by ? a.by : a.sys ? 'VG Builder' : null;
    const full = (who ? who + ' ' : '') + a.text + (a.changes ? `: ${a.changes.map(fmtChange).join('; ')}` : '');
    return h('div', { class: 'activity-line' },
      h('span', { class: 'activity-what', title: full },
        who ? h('span', { class: 'activity-who' + (a.by ? '' : ' muted') }, who) : null,
        who ? ' ' : '', a.text,
        a.changes ? h('span', { class: 'muted' }, `: ${a.changes.map(fmtChange).join('; ')}`) : null),
      h('time', { title: fmtDate(a.at) }, fmtWhen(a.at)));
  }
  return h('div', { class: 'activity-item' },
    h('div', { class: 'activity-meta' },
      a.by ? h('span', { class: 'activity-who' }, a.by)
        : a.sys ? h('span', { class: 'activity-who muted' }, 'VG Builder')
          : h('span', { class: 'activity-who muted', title: 'Who made this change wasn\'t recorded: it happened before VG Builder kept names.' }, '—'),
      h('time', { title: fmtDate(a.at) }, fmtWhen(a.at))),
    h('span', { class: 'activity-what' }, opts.short && a.changes ? '' : a.text,
      a.changes ? h('span', { class: opts.short ? '' : 'muted' }, `${opts.short ? '' : ': '}${a.changes.map(fmtChange).join('; ')}`) : null,
      a.more ? h('span', { class: 'muted' }, ` (and ${a.more} more not listed)`) : null));
}

// The entries about one asset, newest first.
function historyOf(key) {
  return state.meta.activity.filter((a) => a.assets && a.assets.includes(key));
}

// ------------------------------------------------------------ batch undo
// Each batch edit keeps a copy of the fields it changes, so it can be put
// back from the notice's Undo button or with Ctrl+Z. Per project, last 20.
const UNDO_LIMIT = 20;
const PATCH_FIELDS = { status: 'status', assignee: 'assignee', origin: 'origin', author: 'author', license: 'license', addTags: 'tags', removeTags: 'tags', addToolIds: 'toolIds' };

function describeBatch(patch, n) {
  const what = `${n.toLocaleString()} asset${n === 1 ? '' : 's'}`;
  if ('status' in patch) return patch.status ? `Set status to ${(STATUSES[patch.status] || { label: patch.status }).label} on ${what}` : `Cleared the status of ${what}`;
  if ('assignee' in patch) return patch.assignee ? `Assigned ${what} to ${patch.assignee}` : `Unassigned ${what}`;
  if ('origin' in patch) return patch.origin ? `Set origin to ${ORIGINS[patch.origin] || patch.origin} on ${what}` : `Cleared the origin of ${what}`;
  if ('author' in patch) return `Set author to "${patch.author}" on ${what}`;
  if ('license' in patch) return `Set license to "${patch.license}" on ${what}`;
  if (patch.addTags) return `Added #${patch.addTags.join(' #')} to ${what}`;
  if (patch.removeTags) return `Removed #${patch.removeTags.join(' #')} from ${what}`;
  if (patch.custom) {
    const [cid, v] = Object.entries(patch.custom)[0];
    const def = fieldDefs().find((f) => f.id === cid) || { name: 'a field', type: 'text' };
    return v === '' || v == null ? `Cleared ${def.name} on ${what}` : `Set ${def.name} to "${fmtCustom(def, v)}" on ${what}`;
  }
  if (patch.addToolIds) {
    const names = patch.addToolIds.map((id) => (state.meta.tools.find((t) => t.id === id) || { name: 'a tool' }).name);
    return `Linked ${names.join(', ')} to ${what}`;
  }
  return `Edited ${what}`;
}

async function batchEdit(items, patch) {
  const fields = [...new Set([
    ...Object.keys(patch).map((k) => PATCH_FIELDS[k]).filter(Boolean),
    ...Object.keys(patch.custom || {}).map((cid) => `custom.${cid}`),
  ])];
  const snap = { fields, assets: {}, external: {} };
  for (const it of items) {
    const m = itemMetaOf(it);
    const copy = Object.keys(m).length ? JSON.parse(JSON.stringify(m)) : null;
    if (it.kind === 'external') snap.external[it.ext_.id] = copy;
    else snap.assets[it.rel] = copy;
  }
  const pid = state.pid;
  const label = describeBatch(patch, items.length);
  const meta = await updateItems(items, patch, label);
  if (!meta || !fields.length) return meta;
  const entry = { pid, snap, label };
  state.undo.push(entry);
  if (state.undo.length > UNDO_LIMIT) state.undo.shift();
  toast(`${label}.`, false, 10000, { label: 'Undo', onClick: () => undoBatch(entry) });
  return meta;
}

// entry: the edit a notice's Undo button belongs to. Undo goes newest first:
// putting back an older edit's values would overwrite a later edit to them.
async function undoBatch(entry) {
  const top = state.undo[state.undo.length - 1];
  if (entry && entry !== top) {
    const pending = state.undo.includes(entry);
    toast(pending ? 'Undo the later batch edits first: press Ctrl+Z.' : 'That edit was already undone.', true);
    return pending ? false : undefined; // keep the notice while its Undo can still apply
  }
  const u = state.undo.pop();
  if (!u) return toast('No batch edit to undo.');
  if (u.pid !== state.pid) return; // the stack is cleared on project switch
  const meta = await applyMeta(api.assets.restore(u.pid, u.snap, `Undid: ${u.label}`));
  if (meta) toast(`Undone: ${u.label}.`);
  else state.undo.push(u); // failed: keep it so it can be retried
}

// --------------------------------------------------------------------- render
function render() {
  renderSidebar();
  renderMain();
  renderDetail();
}

// Sidebar icons: lines on a 16 px grid, in the text's colour.
const NAV_ICONS = {
  overview: 'M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h4v4h-4z',
  mywork: 'M5.5 3.5h-2v10h9v-10h-2M5.5 2.5h5V5h-5zM5.6 9.3l1.8 1.8 3-3.4',
  activity: 'M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 0 0 0-11.5zM8 4.9v3.3l2.2 1.3',
  design: 'M3.5 2h6l3 3v9h-9zM9.5 2v3h3M5.7 8h4.6M5.7 10.8h4.6',
  story: 'M8 4C6.5 3 4.5 2.8 2 3v9.5c2.5-.2 4.5 0 6 1 1.5-1 3.5-1.2 6-1V3c-2.5-.2-4.5 0-6 1zM8 4v9.5',
  achievements: 'M5 2.5h6V7a3 3 0 0 1-6 0zM5 3.8H2.5c0 2.2 1 3.4 2.7 3.6M11 3.8h2.5c0 2.2-1 3.4-2.7 3.6M8 10v3.5M5.5 13.5h5',
  assets: 'M2.5 3h11v10h-11zM2.5 11l3.2-3.2 2.4 2.4L10 8.3l3.5 3.4M10.4 5.8h.01',
  tools: 'M13.3 4.6l-2.1 2.1-1.9-1.9 2.1-2.1a3.6 3.6 0 0 0-4.6 4.6l-4.2 4.2a1.35 1.35 0 0 0 1.9 1.9l4.2-4.2a3.6 3.6 0 0 0 4.6-4.6z',
  credits: 'M8 2.25a5.75 5.75 0 1 0 0 11.5 5.75 5.75 0 0 0 0-11.5zM9.9 6.6a2.4 2.4 0 1 0 0 2.8',
  builds: 'M1.5 8.5h3l2-5 3 9 2-4h3',
  installed: 'M2 3h12v8H2zM5.5 13.5h5M8 11v2.5',
};
function navIcon(k) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'nav-icon');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', NAV_ICONS[k]);
  svg.append(p);
  return svg;
}

// The project switcher, then the open project's pages, then this PC.
function renderSidebar() {
  const sb = $('#sidebar');
  const focus = sb.contains(document.activeElement) ? document.activeElement.dataset.nav : null;
  const proj = state.projects.find((p) => p.id === state.pid);
  const pages = proj && proj.available;
  const item = (k, label) => h('button', { class: 'nav-item' + (state.page === 'project' && state.view === k ? ' active' : ''), 'data-nav': k,
    'aria-current': state.page === 'project' && state.view === k ? 'page' : null, onclick: () => switchView(k) }, navIcon(k), h('span', { class: 'ellipsis' }, label), h('span', { class: 'nav-badge' }));
  sb.replaceChildren(
    h('div', { class: 'side-switch' }, state.projects.length
      ? h('button', { class: 'switcher', 'data-nav': 'switcher', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: proj ? proj.root : 'Choose a project', onclick: (e) => projectMenu(e.currentTarget) },
        h('span', { class: 'proj-dot', style: proj ? `background:${projectColor(proj.id)}` : null }),
        h('span', { class: 'switcher-text' },
          h('span', { class: 'switcher-name ellipsis' }, proj ? proj.name : 'Choose a project'),
          proj && proj.engine ? h('span', { class: 'muted ellipsis' }, proj.engine) : null),
        h('span', { class: 'chevron', 'aria-hidden': 'true' }))
      : h('button', { class: 'btn', style: 'width:100%', onclick: () => addProjectDialog() }, 'Add a project')),
    h('nav', { class: 'side-list', 'aria-label': 'Project pages' }, pages ? VIEW_GROUPS.map(([title, group]) => h('div', { class: 'side-section', role: 'group', 'aria-label': title },
      group.filter(([k]) => k !== 'builds' || hasBuildWatch()).map(([k, label]) => item(k, label)))) : null),
    h('div', { class: 'side-section side-pc' },
      h('button', { class: 'nav-item' + (state.page === 'installed' ? ' active' : ''), 'data-nav': 'installed', 'aria-current': state.page === 'installed' ? 'page' : null, title: 'Engines and tools installed on this PC', onclick: () => { state.page = 'installed'; render(); } },
        navIcon('installed'), h('span', { class: 'ellipsis' }, 'Installed engines & tools'),
        h('span', { class: 'sub' }, state.installedScanning ? '…' : state.installed ? state.installed.items.length : ''))),
    h('div', { class: 'side-foot' },
      h('img', { class: 'logo', src: '../assets/logo.svg', alt: '' }),
      h('span', { class: 'muted', style: 'flex:1' }, state.appInfo
        ? `v${state.appInfo.version}` + (state.appInfo.installed ? '' : state.appInfo.portable ? ' · portable' : ' · dev')
        : ''),
      updateBadge(),
      storageBadge()),
  );
  updateNavBadges();
  if (closePopup && closePopup.anchor.dataset.nav === 'switcher') { // its menu is open
    closePopup.anchor = sb.querySelector('.switcher') || closePopup.anchor;
    closePopup.anchor.setAttribute('aria-expanded', 'true');
  }
  if (focus) { const el = sb.querySelector(`[data-nav="${focus}"]`); if (el) el.focus({ preventScroll: true }); }
}

// Issues beside Overview, and your open work beside My work. Edits redraw
// only the page, so this is also called from there.
function updateNavBadges() {
  const proj = state.projects.find((p) => p.id === state.pid);
  const set = (k, el) => { const box = $(`#sidebar [data-nav="${k}"] .nav-badge`); if (box) box.replaceChildren(...[el].filter(Boolean)); };
  set('overview', proj && issueBadge(proj));
  const n = state.meta ? myOpenWork().length + mySections().length : 0;
  set('mywork', n ? h('span', { class: 'tab-count', title: `${plural(n, 'open item')} assigned to you` }, n) : null);
}

function projectMenu(anchor) {
  popupMenu(anchor, [
    ...state.projects.map((p) => ({ label: p.name, on: p.id === state.pid, off: false, title: p.available ? p.root : `${p.root}\n${p.error || 'Unavailable'}`,
      before: h('span', { class: 'proj-dot', style: `background:${projectColor(p.id)}` }),
      after: p.available ? [p.engine ? h('span', { class: 'muted' }, p.engine.split(' ')[0]) : null, issueBadge(p)] : [h('span', { class: 'muted' }, 'Not found')],
      run: () => openProject(p.id) })),
    null,
    { label: 'Add project…', run: () => addProjectDialog() },
    { label: 'Project settings', off: !state.meta, run: () => switchView('settings') },
  ], 'Projects');
}

// ------------------------------------------------------------------- updates
function updateProgressText(u) {
  if (!u.progress) return 'Installing…';
  const { received, total } = u.progress;
  return total ? `Downloading ${Math.min(100, Math.round((received / total) * 100))}%` : `Downloading ${fmtSize(received)}`;
}

function updateBadge() {
  const u = state.update;
  if (!u || !(u.available || u.installing)) return null;
  if (u.installing) return h('span', { class: 'pill ok', title: 'VG Builder restarts by itself when the update is installed.' }, updateProgressText(u));
  return h('button', { class: 'pill ok', style: 'cursor:pointer;background:none', title: `Version ${u.latest.version} is available (you have ${u.current})`, onclick: updateDialog }, `Update to ${u.latest.version}`);
}

// The release notes without what the dialog already says or does: the title,
// and how to install.
function notesForUpdate(md) {
  let skip = 0; // the level of the heading whose section is being left out
  let fenced = false;
  const kept = String(md || '').replace(/\r\n?/g, '\n').split('\n').filter((line, i) => {
    if (/^```/.test(line)) fenced = !fenced;
    const m = !fenced && /^(#{1,6})\s+(.*)$/.exec(line);
    if (m) {
      if (skip && m[1].length <= skip) skip = 0;
      if (!skip && /^install( or update|ing|ation)?\s*$/i.test(m[2])) skip = m[1].length;
      if (i === 0 && /^VG Builder v?\d/i.test(m[2])) return false;
    }
    return !skip;
  }).join('\n').trim();
  return kept || String(md || '').trim();
}

async function updateDialog() {
  const u = state.update;
  if (!u || !u.available) return;
  const l = u.latest;
  const why = !u.canInstall
    ? 'This copy runs from source (npm start), so it can\'t update itself. Pull the latest code instead, or download the zip.'
    : !l.asset ? `This release has no download for this PC (win-${u.arch}).`
      : !l.asset.sha256 ? 'This release has no SHA-256 checksum, so the app won\'t install it automatically. Download it from the release page.'
        : null;
  const notes = l.notes ? h('div', { class: 'update-notes md', tabindex: '0', role: 'region', 'aria-label': 'Release notes' }, renderMarkdown(notesForUpdate(l.notes))) : null;
  const r = await modal({
    title: `VG Builder ${l.version} is available`,
    wide: true,
    body: h('div', null,
      h('p', { style: 'margin-top:0' }, `You have ${u.current}.`, l.publishedAt ? ` Released ${new Date(l.publishedAt).toLocaleDateString()}.` : '', l.asset && l.asset.size ? ` Download size ${fmtSize(l.asset.size)}.` : ''),
      why ? h('p', { class: 'pill warn', style: 'display:block;white-space:normal;padding:6px 10px' }, why)
        : h('p', { class: 'muted' }, 'The update is downloaded, checked against its SHA-256 checksum, and installed. VG Builder closes and reopens by itself. Your projects, notes and settings are kept.'),
      notes),
    actions: [
      { label: 'Later', value: null },
      { label: 'View on GitHub', value: 'notes' },
      ...(u.installable ? [{ label: 'Update now', value: 'install', primary: true }] : []),
    ],
  });
  if (r === 'notes') guard(() => api.update.notes());
  if (r === 'install') {
    flushGdd();
    await guard(() => api.update.install());
  }
}

function updatesSection() {
  const u = state.update || {};
  const status = u.installing ? updateProgressText(u)
    : u.checking ? 'Checking…'
      : u.error ? u.error
        : u.available ? `Version ${u.latest.version} is available.`
          : u.lastCheck ? `Up to date (checked ${fmtDate(u.lastCheck)}).` : 'Not checked yet.';
  const prefs = state.prefs || {};
  const toggle = h('div', { class: 'segmented', role: 'group' }, [[true, 'On'], [false, 'Off']].map(([value, label]) =>
    h('button', { type: 'button', 'aria-pressed': String((prefs.autoUpdate !== false) === value), onclick: async () => {
      const saved = await guard(() => api.prefs.set({ autoUpdate: value }));
      if (saved) { state.prefs = saved; appSettingsDialog.redrawUpdates && appSettingsDialog.redrawUpdates(); }
    } }, label)));
  return h('div', null,
    h('div', { class: 'pref-group' }, 'Updates'),
    pref('Version', null, h('div', { class: 'row', style: 'gap:8px;align-items:center' },
      h('span', { class: 'muted', style: u.error ? 'flex:1;color:var(--warn)' : 'flex:1' }, `You have ${u.current || (state.appInfo && state.appInfo.version) || '?'}. ${status}`),
      u.available && !u.installing ? h('button', { class: 'btn small primary', style: 'flex:none', onclick: updateDialog }, 'Update…') : null,
      h('button', { class: 'btn small', style: 'flex:none', disabled: u.checking || u.installing, onclick: () => guard(() => api.update.check()) }, 'Check now'))),
    pref('Check automatically', 'Looks for a new release on GitHub at most once a day.', toggle));
}

// Issue count beside a project in the sidebar. The open project uses the live
// count (it knows about files that went missing since); others use the count
// worked out when the project list was loaded.
function issueBadge(p) {
  const live = p.id === state.pid && state.meta && state.scan;
  const n = live ? currentIssues().count : p.issues;
  if (!n) return null;
  return h('span', { class: 'issue-count', title: `${n} issue${n === 1 ? '' : 's'} to resolve` }, n);
}

// ---------------------------------------------------------------- shortcuts
const SHORTCUTS = [
  ['Anywhere', [
    ['Ctrl+F', 'Search assets'],
    ['F5', 'Rescan the project folder'],
    ['Esc', 'Clear the selection, or close a dialog'],
    ['Ctrl+,', 'App settings'],
    ['Alt / F10', 'Go to the menu bar'],
    ['?', 'Show this list'],
  ]],
  ['Assets', [
    ['Arrow keys', 'Move between assets and select (Home / End: first / last)'],
    ['Shift+arrows', 'Select a range'],
    ['Ctrl+arrows, Ctrl+Space', 'Move without selecting, then add or remove one'],
    ['Enter', 'Open the file in its usual app'],
    ['Ctrl+A', 'Select every asset that matches the filters'],
    ['Ctrl+Z', 'Undo the last change made to several assets at once'],
    ['Ctrl+click', 'Add or remove one asset from the selection'],
    ['Shift+click', 'Select a range of assets'],
    ['Double-click', 'Open the file in its usual app'],
    ['Drag the pane edge', 'Make the details pane wider or narrower (double-click the edge to reset)'],
  ]],
  ['Tools', [
    ['Up / Down', 'Move between tools'],
    ['Enter', 'Edit the tool'],
  ]],
  ['Design Doc', [
    ['Ctrl+S', 'Save now (it also saves by itself)'],
    ['Ctrl+Z / Ctrl+Y', 'Undo / redo in the current section'],
    ['Ctrl+] / Ctrl+[', 'Indent / outdent the selected lines'],
  ]],
  ['Script (Story)', [
    ['Enter', 'Start the next line; on an empty line, change what it is'],
    ['Tab / Shift+Tab', 'Change the kind of line'],
    ['Ctrl+1 to Ctrl+6', 'Heading, action, character, parenthetical, dialogue, transition'],
    ['Esc, then Tab', 'Leave the script'],
  ]],
  ['Dialogs', [
    ['Enter', 'Confirm, from a one-line text field'],
    ['Esc', 'Cancel'],
  ]],
];
function shortcutsDialog() {
  if ($('.modal-backdrop .shortcuts')) return;
  modal({
    title: 'Keyboard shortcuts',
    body: h('div', { class: 'shortcuts' }, SHORTCUTS.map(([group, rows]) => h('section', null,
      h('h3', null, group),
      h('dl', null, rows.map(([keys, what]) => [h('dt', null, keys.split(' / ').map((k, i) => [i ? ' / ' : null, h('kbd', null, k)])), h('dd', null, what)]))))),
    actions: [{ label: 'Close', value: null, primary: true }],
  });
}

function storageBadge() {
  const s = state.storage;
  if (!s) return null;
  const warn = (s.storage.mode === 'shared' && s.online === false) || (s.backup.enabled && s.lastBackupError);
  if (s.storage.mode !== 'shared' && !warn) return null;
  const text = s.storage.mode === 'shared' ? (s.online === false ? 'Offline' : s.pending ? 'Syncing' : 'Shared') : 'Backup failed';
  const title = s.storage.mode === 'shared' && s.online === false
    ? `Can't reach ${s.storage.dir}. Changes are saved on this PC${s.pending ? ` (${s.pending} waiting)` : ''} and upload when it's back.`
    : s.lastBackupError && s.backup.enabled ? `Last backup failed: ${s.lastBackupError}` : `Project data is kept in ${s.storage.dir}`;
  return h('button', { class: 'pill' + (warn ? ' warn' : ''), style: 'cursor:pointer;background:none', title, onclick: appSettingsDialog }, text);
}

// ---------------------------------------------------------------- app settings
// App-wide preferences, saved in %APPDATA%. Changes apply immediately.
function appSettingsDialog() {
  const prefs = { theme: 'dark', zoom: 1, ...(state.prefs || {}) };
  const segmented = (key, options) => {
    const group = h('div', { class: 'segmented', role: 'group' });
    for (const [value, label] of options) {
      group.append(h('button', { type: 'button', 'aria-pressed': String(prefs[key] === value), onclick: async (e) => {
        if (prefs[key] === value) return;
        const saved = await guard(() => api.prefs.set({ [key]: value }));
        if (!saved) return;
        state.prefs = saved;
        prefs[key] = saved[key];
        for (const b of group.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
      } }, label));
    }
    return group;
  };
  // Storage and backup sections redraw when their status changes.
  const dataBox = h('div');
  const drawData = () => dataBox.replaceChildren(storageSection(), backupSection());
  appSettingsDialog.redraw = drawData;
  drawData();
  const updatesBox = h('div');
  appSettingsDialog.redrawUpdates = () => updatesBox.replaceChildren(updatesSection());
  appSettingsDialog.redrawUpdates();
  modal({
    title: 'App settings',
    wide: true,
    body: h('div', null,
      h('div', { class: 'pref-group first' }, 'You'),
      pref('Your name', `Shown on the changes you make, so your team can see who did what. Each PC sets its own. Leave it empty to use your Windows name${state.appInfo && state.appInfo.defaultUserName ? ` (${state.appInfo.defaultUserName})` : ''}.`,
        h('input', { type: 'text', style: 'max-width:320px', value: (state.prefs && state.prefs.userName) || '', placeholder: (state.appInfo && state.appInfo.defaultUserName) || 'Your name', onchange: async (e) => {
          const saved = await guard(() => api.prefs.set({ userName: e.target.value }));
          if (saved) {
            state.prefs = saved;
            toast(saved.userName ? `Your changes will show as "${saved.userName}".` : `Your changes will show as "${state.appInfo.defaultUserName}", your Windows user name.`);
          }
        } })),
      h('div', { class: 'pref-group' }, 'Appearance'),
      pref('Theme', 'System follows the light or dark mode set in Windows.',
        segmented('theme', [['system', 'System'], ['dark', 'Dark'], ['light', 'Light']])),
      pref('Interface size', 'Scales text and controls across the whole app.',
        segmented('zoom', [[0.9, '90%'], [1, '100%'], [1.1, '110%'], [1.25, '125%']])),
      h('div', { class: 'pref-group' }, 'Windows'),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !state.prefs || state.prefs.explorerMenu !== false, onchange: async (e) => {
        const saved = await guard(() => api.prefs.set({ explorerMenu: e.target.checked }));
        if (saved) { state.prefs = saved; toast(saved.explorerMenu ? '"Edit with VG Builder" is back in Explorer\'s right-click menu.' : '"Edit with VG Builder" is no longer in Explorer\'s right-click menu.'); }
        else e.target.checked = !e.target.checked;
      } }), 'Show "Edit with VG Builder" when you right-click a folder, gdd.json or a Markdown note in Explorer'),
      h('p', { class: 'pref-hint' }, state.appInfo && state.appInfo.installed
        ? 'On Windows 11 it\'s under "Show more options". Updates keep your choice.'
        : 'This applies to the installed copy of VG Builder. Your choice is used when you install it.'),
      updatesBox,
      claudeSection(),
      dataBox),
    actions: [{ label: 'Done', value: null, primary: true }],
  }).then(() => { appSettingsDialog.redraw = null; appSettingsDialog.redrawUpdates = null; });
}

// ---- Claude: the MCP server, and how to connect Claude Code or the Claude app
function claudeSection() {
  const m = state.appInfo && state.appInfo.mcp;
  if (!m) return null;
  const q = (p) => `"${p}"`;
  const codeCmd = `claude mcp add vg-builder --scope user --env ELECTRON_RUN_AS_NODE=1 -- ${q(m.exe)} ${q(m.script)}`;
  const desktop = JSON.stringify({ mcpServers: { 'vg-builder': { command: m.exe, args: [m.script], env: { ELECTRON_RUN_AS_NODE: '1' } } } }, null, 2);
  const copyBox = (text, label) => h('div', { class: 'claude-cmd' },
    h('pre', { class: 'mono' }, text),
    h('button', { class: 'btn small', onclick: () => guard(() => api.copy(text)).then(() => toast(`${label} copied`)) }, 'Copy'));
  const write = h('input', { type: 'checkbox', checked: !state.prefs || state.prefs.claudeWrite !== false, onchange: async (e) => {
    const saved = await guard(() => api.prefs.set({ claudeWrite: e.target.checked }));
    if (saved) { state.prefs = saved; toast(saved.claudeWrite ? 'Claude can now change your projects.' : 'Claude can now only read your projects.'); }
  } });
  return [
    h('div', { class: 'pref-group' }, 'Claude'),
    h('p', { class: 'pref-hint', style: 'margin-top:0' }, 'Let Claude work with your projects from Claude Code or the Claude desktop app: read and edit the design doc, story and achievements, and look through and annotate assets. Claude can\'t delete anything. Its changes are listed in Activity as "Claude", and if you have a document open, you can keep your own version.'),
    h('label', { class: 'check' }, write, 'Let Claude change projects (when off, Claude can only read them)'),
    m.dev ? h('p', { class: 'pref-hint warn' }, 'This is a development copy of VG Builder: these commands point at its source folder.')
      : !m.installed ? h('p', { class: 'pref-hint warn' }, 'Install VG Builder first (run it and choose Install), so these paths stay the same after updates.') : null,
    pref('Claude Code', 'Run this once in a terminal. Claude Code then has VG Builder in every folder.', copyBox(codeCmd, 'Command')),
    pref('Claude desktop app', 'In the Claude app, open Settings > Developer > Edit Config, add this to claude_desktop_config.json (merge it into "mcpServers" if you have others), then restart Claude.', copyBox(desktop, 'Settings')),
    pref('Try asking', null, h('ul', { class: 'pref-hint claude-examples' },
      h('li', null, '"Review my design doc and point out gaps."'),
      h('li', null, '"Add three side quests to the outline, after Act 2."'),
      h('li', null, '"Which third-party assets are missing a license?"'),
      h('li', null, '"Write achievements for every scene marked done."'))),
  ];
}

const pref = (label, hint, ...control) => h('div', { class: 'pref' }, h('div', { class: 'pref-label' }, label), hint ? h('div', { class: 'pref-hint' }, hint) : null, ...control);

function storageLine() {
  const s = state.storage;
  if (!s || s.storage.mode !== 'shared') return null;
  if (s.online === false) return h('div', { class: 'pref-status warn' }, `Can't reach the shared folder. Changes are saved on this PC${s.pending ? ` (${s.pending} waiting)` : ''} and upload when it's back.`);
  if (s.pending) return h('div', { class: 'pref-status' }, `Uploading ${plural(s.pending, 'change')}…`);
  return h('div', { class: 'pref-status ok' }, 'Connected. Changes are saved to the shared folder.');
}

function storageSection() {
  const s = state.storage;
  if (!s) return h('div');
  const shared = s.storage.mode === 'shared';
  const choose = async (mode) => {
    if (mode === 'local' && !shared) return;
    let dir = s.storage.dir;
    if (mode === 'shared') {
      dir = await guard(() => api.storage.pick());
      if (!dir) return;
      const ok = await confirmBox('Use a shared folder', h('div', null,
        h('p', { style: 'margin-top:0' }, `Project notes, tags, licenses and design docs will be kept in:`),
        h('p', { class: 'mono' }, dir + '\\VG Builder'),
        h('p', null, 'Each project\'s data is copied there. Projects another PC already put there are used as they are, and this PC\'s copy is kept beside them if it differs. Each project folder\'s .vgbuilder keeps a local copy, used whenever the shared folder can\'t be reached. Nothing is deleted.'),
        h('p', { class: 'muted' }, 'Other PCs: choose the same folder in their App settings, then add each project\'s folder there.')), 'Use this folder');
      if (!ok) return;
    } else {
      const ok = await confirmBox('Keep data on this PC', 'Each project\'s .vgbuilder folder gets the latest copy from the shared folder, and from then on is the only copy. The shared folder is left as it is.', 'Switch to this PC');
      if (!ok) return;
    }
    const r = await guard(() => api.storage.set({ mode, dir }));
    if (!r) return;
    state.storage = r.status;
    const { uploaded, adopted, conflicts, skipped } = r.report;
    if (mode === 'shared') toast(`Shared folder in use: ${plural(uploaded, 'file')} uploaded, ${adopted} already there${conflicts ? `, ${plural(conflicts, 'conflict copy', 'conflict copies')} kept` : ''}.`);
    else toast('Project data is kept on this PC.');
    if (skipped.length) toast(`Skipped: ${skipped.join('; ')}`, true);
    await reloadAfterDataChange();
  };
  return h('div', null,
    h('div', { class: 'pref-group' }, 'Project data'),
    pref('Where notes and design docs are kept', shared
      ? 'In a shared folder (network share, Dropbox, OneDrive…). Several PCs can use the same folder.'
      : 'In each project folder (.vgbuilder). Choose a shared folder to use the same data on several PCs.',
    h('div', { class: 'segmented', role: 'group' },
      h('button', { type: 'button', 'aria-pressed': String(!shared), onclick: () => choose('local') }, 'This PC'),
      h('button', { type: 'button', 'aria-pressed': String(shared), onclick: () => choose('shared') }, 'Shared folder')),
    shared ? h('div', { class: 'pref-path' }, h('span', { class: 'mono ellipsis', title: s.storage.dir }, s.storage.dir),
      h('button', { class: 'btn small', onclick: () => choose('shared') }, 'Change…')) : null,
    storageLine()));
}

function backupSection() {
  const s = state.storage;
  if (!s) return h('div');
  const b = s.backup;
  const set = async (patch) => {
    const st = await guard(() => api.backup.set(patch));
    if (st) {
      state.storage = st;
      if (appSettingsDialog.redraw) appSettingsDialog.redraw();
    }
    return st;
  };
  const pickDir = async () => {
    const dir = await guard(() => api.storage.pick());
    if (dir && (await set({ dir, enabled: true }))) toast('Backups are on. The first one runs after your next change, or use "Back up now".');
  };
  const last = s.lastBackupError
    ? h('div', { class: 'pref-status warn' }, `Last backup failed: ${s.lastBackupError}`)
    : h('div', { class: 'pref-status' }, s.lastBackupAt ? `Last backup: ${fmtDate(s.lastBackupAt)}` : 'No backups yet.');
  return h('div', null,
    h('div', { class: 'pref-group' }, 'Backups'),
    pref('Backup folder', 'Dated snapshots of app settings, the tool library and every project\'s notes and design doc. Project files themselves (art, audio, code) aren\'t copied. Each PC gets its own subfolder.',
      h('div', { class: 'pref-path' },
        h('span', { class: 'mono ellipsis' + (b.dir ? '' : ' muted'), title: b.dir }, b.dir || 'No folder chosen'),
        h('button', { class: 'btn small', onclick: pickDir }, b.dir ? 'Change…' : 'Choose folder…')),
      b.dir ? h('label', { class: 'check', style: 'margin-top:10px' },
        h('input', { type: 'checkbox', checked: b.enabled, onchange: (e) => set({ enabled: e.target.checked }) }),
        `Back up automatically after changes (at most every 15 minutes, keeping the last ${b.keep})`) : null,
      b.dir ? last : null,
      b.dir ? h('div', { class: 'row', style: 'justify-content:flex-start;gap:6px;margin-top:8px' },
        h('button', { class: 'btn small', style: 'flex:none', onclick: async (e) => {
          e.currentTarget.disabled = true;
          const r = await guard(() => api.backup.now());
          if (r) {
            state.storage = r.status;
            toast('Backup saved.');
          } else state.storage = await api.storage.status();
          if (appSettingsDialog.redraw) appSettingsDialog.redraw();
        } }, 'Back up now'),
        h('button', { class: 'btn small', style: 'flex:none', onclick: restoreDialog }, 'Restore…'),
        h('button', { class: 'btn small', style: 'flex:none', onclick: () => guard(() => api.backup.open()) }, 'Open folder')) : null));
}

async function restoreDialog() {
  const list = await guard(() => api.backup.list());
  if (!list) return;
  if (!list.length) return toast('No backups in the backup folder yet.', true);
  const onPc = new Set(state.projects.map((p) => p.id));
  let snap = list[0];
  const roots = {}; // project id -> chosen folder, for projects not on this PC
  const detail = h('div');
  const appCb = h('input', { type: 'checkbox' });
  let checks = new Map();
  const drawDetail = () => {
    checks = new Map();
    const usable = snap.projects.filter((p) => !p.error);
    detail.replaceChildren(
      h('div', { class: 'muted', style: 'font-size:12px;margin:10px 0 6px' }, 'Restore:'),
      h('label', { class: 'check' }, appCb, 'App settings and tool library (merged with the current ones)'),
      ...(usable.length ? usable.map((p) => {
        const cb = h('input', { type: 'checkbox', checked: onPc.has(p.id) });
        checks.set(p.id, cb);
        const here = onPc.has(p.id);
        const folder = h('span', { class: 'mono ellipsis muted', style: 'font-size:11px' }, here ? '' : roots[p.id] || 'Not on this PC: choose its folder');
        return h('div', { class: 'restore-row' },
          h('label', { class: 'check', style: 'margin:0;flex:1;min-width:0' }, cb, h('span', null, p.name, h('span', { class: 'muted' }, ' · ' + ['notes', p.hasGdd ? 'design doc' : null, p.hasStory ? 'story' : null, p.hasAchievements ? 'achievements' : null].filter(Boolean).join(' + ')))),
          here ? null : [folder, h('button', { class: 'btn small', onclick: async () => {
            const d = await guard(() => api.pickFolder());
            if (d) { roots[p.id] = d; cb.checked = true; folder.textContent = d; }
          } }, 'Choose folder…')]);
      }) : [h('div', { class: 'muted' }, 'No project data in this backup.')]));
  };
  const picker = select(Object.fromEntries(list.map((b, i) => [i, `${fmtDate(b.createdAt)} · ${b.pc} · ${b.reason || ''} · ${plural(b.projects.length, 'project')}`])), '0',
    { size: Math.min(8, list.length + 1), style: 'height:auto', onchange: (e) => { snap = list[Number(e.target.value)]; drawDetail(); } });
  drawDetail();
  const body = h('div', null,
    h('p', { class: 'muted', style: 'margin-top:0' }, 'Pick a snapshot. Restoring replaces the chosen projects\' notes and design docs with the backed-up versions. A backup of the current state is taken first, so a restore can itself be undone.'),
    picker, detail);
  const r = await modal({ title: 'Restore from backup', wide: true, body, actions: [
    { label: 'Cancel', value: null },
    { label: 'Restore', primary: true, onClick: () => {
      const projects = [...checks].filter(([, cb]) => cb.checked).map(([id]) => ({ id, root: roots[id] }));
      if (!projects.length && !appCb.checked) return fieldError(detail, 'Tick what to restore.');
      const missing = projects.find((p) => !onPc.has(p.id) && !p.root);
      if (missing) return fieldError(detail, 'Choose a folder for each ticked project that is not on this PC.');
      return { app: appCb.checked, projects };
    } }] });
  if (!r) return;
  const report = await guard(() => api.backup.restore(snap.path, r));
  if (!report) return;
  const done = [report.app ? 'app settings' : null, ...report.projects].filter(Boolean);
  if (done.length) toast(`Restored ${done.join(', ')}.`);
  if (report.errors.length) toast(`Not restored: ${report.errors.join('; ')}`, true);
  state.prefs = await api.prefs.get();
  state.storage = await api.storage.status();
  if (appSettingsDialog.redraw) appSettingsDialog.redraw();
  await reloadAfterDataChange();
}

// Project data was replaced underneath us (storage switch, restore): reload.
async function reloadAfterDataChange() {
  flushGdd();
  state.gdd = null;
  await refreshProjects();
  state.library = await api.tools.library();
  if (state.pid && state.projects.some((p) => p.id === state.pid)) await openProject(state.pid);
  else if (state.projects[0]) await openProject(state.projects[0].id);
  else render();
}

// ------------------------------------------------------------ installed on PC
const DETECTABLE = new Set(['Engine', '3D / DCC', 'Texturing', '2D / Art', 'Animation', 'Audio', 'Audio middleware', 'Level design', 'IDE', 'Version control']);

function versionMatches(required, installed) {
  if (!required) return true;
  if (!installed) return false;
  const r = required.toLowerCase();
  const i = installed.toLowerCase();
  return i === r || i.startsWith(r + '.') || i.startsWith(r + '-');
}

// Is a project's tool present on this PC? null = can't tell.
function installStatus(tool) {
  if (!state.installed || !DETECTABLE.has(tool.category)) return null;
  const same = state.installed.items.filter((i) => i.name.toLowerCase() === tool.name.toLowerCase());
  if (!same.length) return { ok: false, text: 'not found on this PC' };
  if (!tool.version) return { ok: true, text: 'installed' };
  if (same.some((i) => versionMatches(tool.version, i.version))) return { ok: true, text: `${tool.version} installed` };
  const known = same.map((i) => i.version).filter(Boolean);
  if (!known.length) return { ok: true, text: 'installed (version unknown)' };
  return { ok: false, text: `${tool.version} not installed (have ${known.join(', ')})` };
}

async function scanInstalled() {
  if (state.installedScanning) return;
  state.installedScanning = true;
  render();
  const r = await guard(() => api.installed.scan());
  state.installedScanning = false;
  if (r) state.installed = r;
  render();
}

function viewInstalledPage() {
  const inst = state.installed;
  const scanned = inst && (inst.at || inst.items.length);
  const q = state.installedQ.trim().toLowerCase();
  const items = inst ? inst.items.filter((i) => !q || [i.name, i.version, i.category, i.path, i.exe, i.detail, i.notes].join(' ').toLowerCase().includes(q)) : [];
  const project = state.pid && state.meta;
  const inProject = (i) => project && state.meta.tools.some((t) => t.name.toLowerCase() === i.name.toLowerCase() && (t.version || '') === (i.version || ''));
  const addToProject = async (i) => {
    const lib = state.library.find((x) => x.name.toLowerCase() === i.name.toLowerCase()) || {};
    const meta = await applyMeta(api.tools.upsert(state.pid, [{ name: i.name, category: i.category, version: i.version, url: lib.url || '', license: lib.license || '', source: 'detected', notes: `Installed on this PC${i.path ? ' at ' + i.path : ''}` }]));
    if (meta) {
      state.library = await api.tools.library();
      toast(`Added ${i.name} ${i.version} to ${state.meta.name}`);
    }
  };
  const groups = {};
  for (const i of items) (groups[i.category] = groups[i.category] || []).push(i);

  const top = h('div', { class: 'page-head' },
    h('h1', null, 'Installed engines & tools'),
    h('div', { class: 'spacer' }),
    inst && inst.at ? h('span', { class: 'muted page-status' }, `Scanned ${fmtDate(inst.at)}`) : null,
    scanned ? h('input', { type: 'search', id: 'inst-search', placeholder: 'Filter…', 'aria-label': 'Filter', style: 'flex:0 1 180px;min-width:90px', value: state.installedQ, oninput: (e) => {
      state.installedQ = e.target.value;
      renderMain();
      const s = $('#inst-search');
      s.focus();
      s.setSelectionRange(s.value.length, s.value.length);
    } }) : null,
    h('button', { class: 'btn', onclick: () => manualToolDialog() }, '+ Add manually'),
    !scanned ? null : h('button', { class: 'btn primary', disabled: state.installedScanning, onclick: scanInstalled }, state.installedScanning ? 'Scanning…' : 'Scan this PC'));

  const searchDirs = (inst && inst.searchDirs) || [];
  const searchPanel = h('div', { class: 'panel' },
    h('div', { class: 'row', style: 'margin-bottom:6px' },
      h('h3', { style: 'margin:0' }, 'Extra folders to search'),
      h('div', { style: 'flex:none' }, h('button', { class: 'btn small', onclick: addSearchFolder }, '+ Add folder'))),
    h('div', { class: 'muted', style: 'font-size:12px;margin-bottom:6px' }, 'Every scan also looks three levels deep in these folders. Useful when you keep engines somewhere custom, e.g. D:\\Engines\\Godot with one folder per version.'),
    searchDirs.length
      ? searchDirs.map((d) => h('div', { class: 'issue', style: 'cursor:default' }, h('span', { class: 'mono ellipsis', style: 'flex:1' }, d),
        h('button', { class: 'btn small danger', onclick: async () => {
          const v = await guard(() => api.installed.removeSearchDir(d));
          if (v) { state.installed = v; render(); }
        } }, 'Remove')))
      : h('div', { class: 'muted', style: 'font-size:12px' }, 'None yet.'));

  const row = (i) => h('tr', null,
    h('td', null, h('strong', null, i.name), i.manual ? h('span', { class: 'pill', style: 'margin-left:6px' }, 'manual') : null,
      i.detail && i.detail !== i.name ? h('div', { class: 'muted', style: 'font-size:11px' }, i.detail) : null,
      i.notes ? h('div', { class: 'muted', style: 'font-size:11px' }, i.notes) : null),
    h('td', { class: 'mono' }, i.version || '—'),
    h('td', { class: 'muted' }, (i.sources || [i.source]).join(', ')),
    h('td', { class: 'muted ellipsis', style: 'max-width:340px', title: i.exe || i.path || '' }, i.exe || i.path || ''),
    h('td', { style: 'text-align:right;white-space:nowrap' },
      i.exe || i.path ? h('button', { class: 'btn small', onclick: () => guard(() => api.installed.reveal(i.exe || i.path)) }, 'Show') : null, ' ',
      i.manual ? [h('button', { class: 'btn small', onclick: () => manualToolDialog(i) }, 'Edit'), ' ',
        h('button', { class: 'btn small danger', onclick: async () => {
          if (!(await confirmBox('Remove tool', `Remove "${i.name}${i.version ? ' ' + i.version : ''}" from this PC's list? Nothing is deleted from disk.`, 'Remove'))) return;
          const v = await guard(() => api.installed.removeManual(i.id));
          if (v) { state.installed = v; render(); }
        } }, 'Remove'), ' '] : null,
      project ? (inProject(i) ? h('span', { class: 'pill ok' }, 'in project') : h('button', { class: 'btn small', onclick: () => addToProject(i) }, '+ Project')) : null));

  const content = h('div', { class: 'content' },
    h('p', { class: 'muted', style: 'margin-top:0' },
      'Looks in installed programs, the Epic Games Launcher, Unity Hub, GOLEM (GodotHub), Steam libraries and common folders for portable engines (e.g. Godot). Missing something? Use "Add manually" to point at its program or folder. Nothing is changed or uploaded.',
      project ? ` "+ Project" puts a tool into ${state.meta.name}.` : ''),
    !scanned ? h('div', { class: 'empty' }, state.installedScanning ? 'Scanning this PC…' : h('button', { class: 'btn primary', onclick: scanInstalled }, 'Scan this PC'))
      : !items.length ? h('div', { class: 'empty' }, q ? 'Nothing matches the filter.' : 'No game engines or known tools found. Use "Add manually" for anything in a custom location.')
      : Object.entries(groups).map(([cat, list]) => h('div', { class: 'panel' },
        h('h3', null, `${cat} (${list.length})`),
        h('table', { class: 'list installed-table' },
          h('colgroup', null, ['name', 'version', 'via', 'location', 'actions'].map((c) => h('col', { class: `col-${c}` }))),
          h('thead', null, h('tr', null, ['Name', 'Version', 'Found via', 'Location', ''].map((c) => h('th', null, c)))),
          h('tbody', null, list.map(row))))),
    searchPanel);
  return [top, content];
}

async function addSearchFolder() {
  const dir = await guard(() => api.installed.pick('folder'));
  if (!dir) return;
  const v = await guard(() => api.installed.addSearchDir(dir));
  if (!v) return;
  state.installed = v;
  toast('Folder added. Scanning…');
  await scanInstalled();
}

// Add (or edit) a tool installed somewhere detection doesn't look.
async function manualToolDialog(existing) {
  const e = existing || {};
  const known = (state.installed && state.installed.knownNames) || [];
  const knownCats = (state.installed && state.installed.knownCategories) || {};
  let found = []; // candidates from inspecting the chosen path
  const name = h('input', { type: 'text', list: 'dl-known-tools', value: e.name || '', placeholder: 'e.g. Godot Engine', oninput: () => {
    const c = knownCats[name.value];
    if (c) cat.value = c;
  } });
  const cat = select(['Engine', 'Launcher', ...TOOL_CATEGORIES.filter((c) => c !== 'Engine')], e.category || 'Engine');
  const ver = h('input', { type: 'text', value: e.version || '', placeholder: 'e.g. 4.3-stable' });
  const loc = h('input', { type: 'text', 'data-no-enter': '1', value: e.exe || e.path || '', placeholder: 'D:\\Engines\\Godot\\Godot_v4.3-stable_win64.exe', onchange: () => {
    const p = loc.value.trim().replace(/^"|"$/g, '');
    if (p) inspect(p, !/\.exe$/i.test(p));
  } });
  const notes = h('input', { type: 'text', value: e.notes || '', placeholder: 'Optional, e.g. "custom build with C# support"' });
  const watch = h('input', { type: 'checkbox' });
  const watchRow = h('label', { class: 'check', style: 'display:none' }, watch, 'Also search this folder on every scan, so new versions put there are found automatically');
  const status = h('div', { class: 'muted', style: 'font-size:12px;min-height:18px;margin:-4px 0 10px' });
  const picks = h('div');

  const applyCandidate = (c) => {
    if (c.name) name.value = c.name;
    if (c.category) cat.value = c.category;
    ver.value = c.version || '';
    loc.value = c.exe || c.path || loc.value;
  };
  async function inspect(p, isFolder) {
    loc.value = p;
    watchRow.style.display = isFolder ? '' : 'none';
    status.textContent = 'Looking…';
    picks.replaceChildren();
    const r = await guard(() => api.installed.inspect(p));
    found = (r || []).filter((c) => c.name);
    if (!found.length) {
      status.textContent = isFolder ? 'No known tool found in that folder. Fill in the details below.' : 'Not a program this app recognises. Fill in the name and version below.';
      if (r && r[0]) applyCandidate(r[0]);
      return;
    }
    if (found.length === 1) {
      applyCandidate(found[0]);
      status.textContent = `Recognised: ${found[0].name}${found[0].version ? ' ' + found[0].version : ''}. Check the details below.`;
      return;
    }
    status.textContent = `Found ${found.length} tools in that folder. Tick the ones to add:`;
    picks.replaceChildren(h('div', { class: 'tool-checks', style: 'margin-bottom:10px' }, found.map((c, idx) => {
      c._cb = h('input', { type: 'checkbox', checked: true });
      return h('label', { class: 'check', title: c.exe || c.path }, c._cb, `${c.name} ${c.version || ''}`.trim(), h('span', { class: 'muted ellipsis', style: 'font-size:11px' }, c.detail || ''));
    })));
  }

  const body = h('div', null,
    h('p', { class: 'muted', style: 'margin-top:0' }, 'Point at the tool\'s program (.exe) or the folder it lives in. Godot, Unreal, Unity, Blender and other known tools are recognised, with their version where possible.'),
    field('Location', loc),
    h('div', { class: 'row', style: 'margin:-4px 0 10px' },
      h('button', { class: 'btn small', onclick: async () => { const p = await guard(() => api.installed.pick('file')); if (p) inspect(p, false); } }, 'Choose program…'),
      h('button', { class: 'btn small', onclick: async () => { const p = await guard(() => api.installed.pick('folder')); if (p) inspect(p, true); } }, 'Choose folder…'),
      h('div', { style: 'flex:2' })),
    status, picks, watchRow,
    field('Name', name), datalist('dl-known-tools', known),
    h('div', { class: 'row' }, field('Category', cat), field('Version', ver)),
    field('Notes', notes));

  const r = await modal({ title: existing ? `Edit ${e.name}` : 'Add a tool manually', body, actions: [
    { label: 'Cancel', value: null },
    { label: existing ? 'Save' : 'Add', primary: true, onClick: () => {
      const multi = found.length > 1 ? found.filter((c) => c._cb.checked) : null;
      if (multi && !multi.length) return fieldError(picks.firstElementChild, 'Tick at least one tool to add.');
      if (!multi && !name.value.trim()) return fieldError(name, 'Enter the tool\'s name.');
      const p = loc.value.trim().replace(/^"|"$/g, '');
      const isExe = /\.exe$/i.test(p);
      const entries = multi
        ? multi.map((c) => ({ name: c.name, category: c.category, version: c.version, path: c.path, exe: c.exe, notes: notes.value }))
        : [{ id: e.id, name: name.value, category: cat.value, version: ver.value, path: isExe ? p.replace(/[\\/][^\\/]+$/, '') : p, exe: isExe ? p : '', notes: notes.value }];
      return { entries, watchDir: watch.checked && watchRow.style.display !== 'none' ? p : null };
    } }] });
  if (!r) return;
  let view;
  for (const entry of r.entries) view = (await guard(() => api.installed.saveManual(entry))) || view;
  if (r.watchDir) view = (await guard(() => api.installed.addSearchDir(r.watchDir))) || view;
  if (view) {
    state.installed = view;
    render();
    toast(existing ? 'Saved' : `Added ${plural(r.entries.length, 'tool')}`);
  }
}

// Tabs in groups by job: where things stand, planning the game, making it,
// shipping it. Project settings is a button in the header.
// The sidebar splits the groups with a line; their names are for screen readers.
const VIEW_GROUPS = [
  ['Project', [['overview', 'Overview'], ['mywork', 'My work'], ['activity', 'Activity']]],
  ['Plan', [['design', 'Design Doc'], ['story', 'Story'], ['achievements', 'Achievements']]],
  ['Build', [['assets', 'Assets'], ['tools', 'Tools'], ['credits', 'Credits & Licenses'], ['builds', 'Build Watch']]],
];
const VIEWS = [...VIEW_GROUPS.flatMap(([, group]) => group), ['settings', 'Project settings']];
function switchView(k) {
  flushGdd(); flushStory(); flushAchievements();
  state.page = 'project';
  state.view = k;
  render();
}

// What each page can do, on the right of its header. Empty pages offer
// their first step in the page instead.
const pageActions = {
  story: () => storyActions(),
  design: () => designActions(),
  achievements: () => achActions(),
  builds: () => (isUnrealProject() ? null : h('button', { class: 'btn', title: 'Also look for builds in a folder outside this project', onclick: () => gbAddDir() }, 'Add builds folder…')),
  credits: () => exportButton(creditsExports),
  assets: () => (buildItems().length ? h('button', { class: 'btn', title: 'Track something that isn\'t a file in this folder, such as a marketplace pack or licensed music', onclick: () => externalDialog() }, '+ External asset') : null),
  tools: () => (state.meta.tools.length ? [
    h('button', { class: 'btn', title: 'Find tools from the project\'s files, such as project.godot, .uproject and .blend files', onclick: detectDialog }, 'Detect tools'),
    h('button', { class: 'btn primary', onclick: () => toolDialog() }, '+ Add tool')] : null),
};

function renderMain() {
  const main = $('#main');
  if (state.page === 'installed') {
    main.dataset.view = 'installed';
    main.replaceChildren(...viewInstalledPage());
    return;
  }
  if (!state.pid) {
    main.replaceChildren(welcome());
    return;
  }
  const proj = state.projects.find((p) => p.id === state.pid);
  if (!state.meta) {
    main.replaceChildren(proj && !proj.available ? unavailableScreen(proj) : h('div', { class: 'empty' }, 'Loading…'));
    return;
  }
  if (state.view === 'builds' && !hasBuildWatch() && state.scan) { state.view = 'overview'; renderSidebar(); }
  // One row per page: its name, its sections and its actions.
  const head = h('div', { class: 'page-head' },
    h('h1', null, Object.fromEntries(VIEWS)[state.view]),
    state.view === 'story' ? storyTabs() : state.view === 'design' ? designTabs() : null,
    h('div', { class: 'spacer' }),
    state.scanning ? h('span', { class: 'muted', role: 'status' }, 'Scanning…') : null,
    pageActions[state.view] ? pageActions[state.view]() : null);
  const content = h('div', { class: 'content' + (['design', 'story', 'achievements'].includes(state.view) ? ' content-gdd' : '') });
  const view = { overview: viewOverview, mywork: viewMyWork, design: viewDesign, story: viewStory, achievements: viewAchievements, assets: viewAssets, tools: viewTools, builds: isUnrealProject() ? viewBuildWatch : viewGodotBuilds, credits: viewCredits, activity: viewActivity, settings: viewSettings }[state.view];
  content.append(...[].concat(view()).filter((n) => n != null && n !== false)); // append(null) would print "null"
  const prevScroll = main.querySelector('.content') && state.view === main.dataset.view ? main.querySelector('.content').scrollTop : 0;
  main.dataset.view = state.view;
  main.replaceChildren(head, state.view === 'assets' && (state.scanning || buildItems().length) ? assetToolbar() : '', content);
  content.scrollTop = prevScroll;
  updateNavBadges();
}

function welcome() {
  return h('div', { class: 'welcome' },
    h('h1', null, 'Track every asset and tool in your game'),
    h('p', { class: 'muted' }, 'Point VG Builder at a game project folder. It indexes your files without moving or uploading them, and keeps its notes in a small .vgbuilder folder inside the project.'),
    h('ul', null,
      h('li', null, 'Browse assets with previews, tags, status and notes'),
      h('li', null, 'Record where each third-party asset came from and its license'),
      h('li', null, 'Detect the engines, DCC apps, plugins and libraries the project uses'),
      h('li', null, 'Link assets to the tools that made them'),
      h('li', null, 'Export a credits / license list for your release')),
    h('button', { class: 'btn primary', onclick: addProjectDialog }, 'Add a project folder'));
}

// ------------------------------------------------------------------- overview
// The open project's issues, as the Overview's "Issues to resolve" counts them.
function currentIssues() {
  const issues = buildItems().filter(hasIssue);
  const toolIssues = state.meta.tools.filter((t) => !t.license);
  const missingEngines = state.meta.tools.filter((t) => t.category === 'Engine' && installStatus(t) && !installStatus(t).ok);
  return { issues, toolIssues, missingEngines, count: issues.length + toolIssues.length + missingEngines.length };
}

// ---- the project's engine: installed? open the project in it
// state.engine = { pid, sig, info }. Re-checked when the installed list changes.
function engineBanner() {
  if (!state.pid || !state.scan) return null;
  const sig = `${(state.installed && state.installed.at) || ''}:${(state.installed && state.installed.items.length) || 0}`;
  const e = state.engine;
  if (!e || e.pid !== state.pid || e.sig !== sig) {
    const pid = state.pid;
    state.engine = { pid, sig, info: e && e.pid === pid ? e.info : null };
    api.projects.engine(pid).then((info) => {
      if (!state.engine || state.engine.pid !== pid) return;
      state.engine.info = info;
      if (state.view === 'overview' && state.page === 'project' && state.pid === pid) renderMain();
    }).catch(() => {});
  }
  const i = state.engine.info;
  if (!i) return null;
  const v = i.version ? ` ${i.version}` : '';
  const short = i.name.replace(/ Engine$/, '');
  // GOLEM (GodotHub): say where the version comes from, and offer to open the project there.
  const g = i.golem;
  const fromGolem = g && g.assigned ? ', set in GOLEM' : '';
  const golemBtn = g && g.canOpen ? h('button', { class: 'btn', title: g.inGolem ? 'Open this project in GOLEM' : 'Add this project to GOLEM and open it there', onclick: async () => {
    if ((await guard(() => api.projects.openInGolem(state.pid))) !== undefined) toast(g.inGolem ? `Opening ${state.meta.name} in GOLEM…` : `Adding ${state.meta.name} to GOLEM…`);
  } }, 'Open in GOLEM') : null;
  if (i.installed) {
    return h('div', { class: 'engine-banner' },
      h('span', { style: 'flex:1' }, `This project uses ${i.name}${v}${fromGolem}`, i.installedVersion && i.installedVersion !== i.version ? ` (installed: ${i.installedVersion})` : '', '.'),
      golemBtn,
      i.canLaunch
        ? h('button', { class: 'btn primary', onclick: async () => {
          if (await guard(() => api.projects.launchEngine(state.pid))) toast(`Opening ${state.meta.name} in ${short}…`);
        } }, `Open in ${short}${i.installedVersion ? ' ' + i.installedVersion : ''}`)
        : h('span', { class: 'muted' }, `VG Builder can't find the ${short} program to open it with.`));
  }
  return h('div', { class: 'engine-banner warn' },
    h('span', { style: 'flex:1' }, `This project uses ${i.name}${v}${fromGolem}, which isn't installed on this PC.`, i.otherVersions.length ? ` Installed: ${i.otherVersions.join(', ')}.` : '', g && g.canOpen ? ' GOLEM can download it.' : ''),
    golemBtn,
    h('button', { class: 'btn', onclick: () => { state.page = 'installed'; render(); } }, 'Installed engines & tools'));
}

function viewOverview() {
  const items = buildItems();
  const files = items.filter((i) => i.kind === 'file');
  const tracked = items.filter((i) => Object.keys(itemMetaOf(i)).length);
  const third = items.filter((i) => THIRD_PARTY.has(itemMetaOf(i).origin));
  const { issues, toolIssues, missingEngines, count: issueCount } = currentIssues();
  const totalSize = files.reduce((a, f) => a + f.size, 0);
  const goAssets = (filters) => {
    state.view = 'assets';
    Object.assign(state.filters, emptyFilters(), filters);
    render();
  };
  const card = (num, lbl, onclick, alert) => h('div', { class: 'card' + (alert ? ' alert' : ''), style: onclick ? 'cursor:pointer' : '', onclick }, h('div', { class: 'num' }, num), h('div', { class: 'lbl' }, lbl));

  const byCat = {};
  for (const f of files) byCat[f.category] = (byCat[f.category] || 0) + 1;
  const catMax = Math.max(1, ...Object.values(byCat));
  const byStatus = {};
  for (const i of tracked) {
    const s = itemMetaOf(i).status || '';
    byStatus[s] = (byStatus[s] || 0) + 1;
  }
  const stMax = Math.max(1, ...Object.values(byStatus));
  // Only asset issues: the filtered asset list shows exactly these. Mixed
  // kinds: point at the Issues panel here, which lists all of them.
  const showIssues = () => {
    if (!toolIssues.length && !missingEngines.length) return goAssets({ only: 'issues' });
    const panel = $('#issues-panel');
    if (!panel) return;
    panel.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    panel.classList.remove('flash');
    void panel.offsetWidth; // restart the highlight
    panel.classList.add('flash');
  };

  return [
    engineBanner(),
    state.meta.description ? h('p', { class: 'muted', style: 'margin-top:0' }, state.meta.description) : null,
    h('div', { class: 'cards stats' },
      card(files.length.toLocaleString(), `Files, ${fmtSize(totalSize)}`, () => goAssets({})),
      card(tracked.length.toLocaleString(), 'Assets with metadata', () => goAssets({ only: 'tracked' })),
      card(third.length.toLocaleString(), 'Third-party assets', () => goAssets({ origin: 'thirdparty' })),
      card(state.meta.tools.length, 'Tools tracked', () => { state.view = 'tools'; render(); }),
      card(issueCount, 'Issues to resolve', issueCount ? showIssues : null, issueCount > 0)),
    h('div', { class: 'two-col' },
      h('div', null,
        h('div', { class: 'panel' }, h('h3', null, 'Files by type'),
          Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([c, n]) =>
            h('div', { class: 'bar-row', style: 'cursor:pointer', onclick: () => goAssets({ cat: c }) },
              h('span', null, CATEGORIES[c].label), h('div', { class: 'bar' }, h('div', { style: `width:${(n / catMax) * 100}%;background:${CATEGORIES[c].color}` })), h('span', { class: 'muted' }, n))),
          files.length ? null : h('div', { class: 'muted' }, state.scanning ? 'Scanning…' : 'No files found.')),
        h('div', { class: 'panel' }, h('h3', null, 'Status of tracked assets'),
          Object.entries(byStatus).sort((a, b) => b[1] - a[1]).map(([s, n]) =>
            h('div', { class: 'bar-row', style: 'cursor:pointer', onclick: () => goAssets({ status: s || '-' }) },
              h('span', null, STATUSES[s] ? STATUSES[s].label : s), h('div', { class: 'bar' }, h('div', { style: `width:${(n / stMax) * 100}%;background:${s ? (STATUSES[s] || STATUSES['']).color : 'var(--hover-line)'}` })), h('span', { class: 'muted' }, n))),
          tracked.length ? null : h('div', { class: 'muted' }, 'Select assets on the Assets page to set their status, tags and source.'))),
      h('div', null,
        h('div', { class: 'panel', id: 'issues-panel' }, h('h3', null, 'Issues'),
          issues.slice(0, 12).map((i) => {
            const m = itemMetaOf(i);
            const why = i.kind === 'missing' ? 'File missing' : THIRD_PARTY.has(m.origin) && !m.license ? 'Third-party, no license recorded' : 'Attribution required, no author';
            return h('div', { class: 'issue', onclick: () => { goAssets({ only: 'issues' }); select1(i.key); } },
              h('span', { class: 'pill ' + (i.kind === 'missing' ? 'bad' : 'warn') }, why), h('span', { class: 'ellipsis' }, i.rel || i.name));
          }),
          missingEngines.map((t) => h('div', { class: 'issue', onclick: () => { state.page = 'installed'; render(); } },
            h('span', { class: 'pill warn' }, 'Engine not on this PC'), h('span', null, `${t.name} ${installStatus(t).text}`))),
          toolIssues.slice(0, 6).map((t) => h('div', { class: 'issue', onclick: () => { state.view = 'tools'; state.toolSel = t.id; render(); } },
            h('span', { class: 'pill warn' }, 'Tool has no license recorded'), h('span', null, t.name))),
          issues.length > 12 ? h('button', { class: 'linklike', style: 'margin-top:8px', onclick: () => goAssets({ only: 'issues' }) }, `Show all ${issues.length} asset issues`) : null,
          issues.length + toolIssues.length + missingEngines.length ? null : h('div', { class: 'muted' }, 'Nothing to fix.')),
        h('div', { class: 'panel' }, h('h3', null, 'Recent activity'),
          state.meta.activity.slice(0, 10).map((a) => activityRow(a, { compact: true })),
          state.meta.activity.length > 10 ? h('button', { class: 'linklike', style: 'margin-top:8px', onclick: () => switchView('activity') }, 'Show all activity') : null))),
  ];
}

// --------------------------------------------------------------------- assets
function assetToolbar() {
  const f = state.filters;
  const set = (k) => (e) => {
    f[k] = e.target.value;
    state.limit = PAGE;
    renderMain();
  };
  const search = h('input', { type: 'search', id: 'search', placeholder: 'Search name, path, tag, author…', value: f.q, oninput: (e) => {
    f.q = e.target.value;
    state.limit = PAGE;
    clearTimeout(assetToolbar.t);
    assetToolbar.t = setTimeout(() => {
      renderMain();
      const s = $('#search');
      s.focus();
      s.setSelectionRange(s.value.length, s.value.length);
    }, 150);
  } });
  // Active filters are outlined, and one button clears them all.
  const on = (v) => (v ? 'filter-on' : null);
  const active = [f.q.trim(), f.cat, f.status, f.origin, f.tag, f.only, f.who].filter(Boolean).length;
  const who = { '': 'Any assignee', me: 'Assigned to me', myclaims: 'I\'m working on', claimed: 'Being worked on', '-': 'Unassigned',
    ...Object.fromEntries(people().filter((n) => !sameName(n, myName())).map((n) => ['p:' + n, `Assigned to ${n}`])) };
  if (f.who && !who[f.who]) who[f.who] = f.who.startsWith('p:') ? `Assigned to ${f.who.slice(2)}` : f.who;
  if (f.q.trim()) search.classList.add('filter-on');
  // Type and status are used most; the rest sit behind "More filters", which
  // stays open while any of them is in use so an active filter is never hidden.
  const moreActive = [f.origin, f.tag, f.who, f.only].filter(Boolean).length;
  const showMore = state.moreFilters || moreActive > 0;
  const clear = active ? h('button', { class: 'btn', title: 'Show all assets again', onclick: () => {
    Object.assign(f, emptyFilters());
    state.limit = PAGE;
    renderMain();
  } }, `Clear filters (${active})`) : null;
  return h('div', { class: 'topbar toolbar' },
    h('div', { class: 'tb-group tb-filters' },
      search,
      select({ '': 'All types', ...Object.fromEntries(Object.entries(CATEGORIES).map(([k, v]) => [k, v.label])) }, f.cat, { onchange: set('cat'), class: on(f.cat), 'aria-label': 'Type' }),
      select({ '': 'Any status', '-': 'No status', ...Object.fromEntries(Object.entries(STATUSES).filter(([k]) => k).map(([k, v]) => [k, v.label])) }, f.status, { onchange: set('status'), class: on(f.status), 'aria-label': 'Status' }),
      h('button', { class: 'btn' + (showMore ? ' current' : ''), 'aria-expanded': String(showMore), title: 'Origin, tag, assignee and more', onclick: () => {
        if (moreActive) return toast('These filters are in use. Clear them to hide the row.');
        state.moreFilters = !state.moreFilters;
        setUiPref('moreFilters', state.moreFilters);
        renderMain();
      } }, moreActive ? `More filters (${moreActive})` : 'More filters'),
      clear),
    h('div', { class: 'tb-group tb-view' },
      h('label', { class: 'row', style: 'flex:none;gap:6px' }, h('span', { class: 'muted' }, 'Sort'),
        select(ASSET_SORTS, state.assetSort, { 'aria-label': 'Sort assets', onchange: (e) => {
          state.assetSort = e.target.value;
          setUiPref('assetSort', state.assetSort);
          renderMain();
        } })),
      h('div', { class: 'segmented', role: 'group', 'aria-label': 'Layout' }, [['grid', 'Grid'], ['list', 'List']].map(([v, label]) =>
        h('button', { type: 'button', 'aria-pressed': String(state.layout === v), onclick: () => { if (state.layout !== v) { state.layout = v; renderMain(); } } }, label)))),
    showMore ? h('div', { class: 'tb-group tb-more' },
      select({ '': 'Any origin', thirdparty: 'All third-party', '-': 'Unspecified', ...Object.fromEntries(Object.entries(ORIGINS).filter(([k]) => k)) }, f.origin, { onchange: set('origin'), class: on(f.origin), 'aria-label': 'Origin' }),
      select({ '': 'Any tag', ...Object.fromEntries(allTags().map((t) => [t, '#' + t])) }, f.tag, { onchange: set('tag'), class: on(f.tag), 'aria-label': 'Tag' }),
      select(who, f.who, { onchange: set('who'), class: on(f.who), 'aria-label': 'Assigned to' }),
      select({ '': 'All items', tracked: 'With metadata', external: 'External only', missing: 'Missing files', issues: 'Has issues', unlicensed: 'Third-party, no license', noauthor: 'Needs an author for credits', unfinished: 'WIP or in review', nosource: 'Third-party, no source link' }, f.only, { onchange: set('only'), class: on(f.only), 'aria-label': 'Show' })) : null);
}

function thumbFor(item, big) {
  const cat = CATEGORIES[item.category] || CATEGORIES.other;
  if (item.kind === 'file' && IMAGE_EXTS.has(item.ext)) {
    return h('img', { src: assetUrl(item.rel), loading: 'lazy', alt: '', draggable: 'false', onerror: (e) => e.target.replaceWith(badge(cat, item)) });
  }
  if (big && item.kind === 'file' && AUDIO_EXTS.has(item.ext)) return h('audio', { controls: true, preload: 'none', src: assetUrl(item.rel) });
  if (big && item.kind === 'file' && VIDEO_EXTS.has(item.ext)) return h('video', { controls: true, preload: 'metadata', src: assetUrl(item.rel) });
  const exported = previewSourceFor(item);
  if (exported) {
    const name = exported.split('/').pop();
    // The type label stays visible, so it's clear this tile is the source file.
    return h('div', { class: 'thumb-from', title: `Preview from ${exported}` },
      h('img', { src: assetUrl(exported), loading: 'lazy', alt: '', draggable: 'false', onerror: (e) => e.target.closest('.thumb-from').replaceWith(badge(cat, item)) }),
      h('div', { class: 'thumb-via' }, badge(cat, item), h('span', { class: 'ellipsis' }, `from ${name}`)));
  }
  return badge(cat, item);
}
// Short names for extensions longer than six letters, as people say them.
const EXT_LABELS = {
  aseprite: 'ASE', afphoto: 'APHOTO', afdesign: 'ADSGN', 'tiled-project': 'TILED', 'code-workspace': 'VSCODE',
  shadergraph: 'SHADER', gdshader: 'SHADER', controller: 'ANIMCTL', uproject: 'UPROJ', vcxproj: 'VCXPROJ', material: 'MAT',
};
function extLabel(ext) {
  const e = ext.replace(/^\./, '');
  if (EXT_LABELS[e.toLowerCase()]) return EXT_LABELS[e.toLowerCase()];
  return e.length <= 6 ? e.toUpperCase() : `${e.slice(0, 5).toUpperCase()}…`; // the ellipsis shows it's shortened
}

function badge(cat, item) {
  // Mixed toward the theme's own colours so the label reads in light and dark.
  return h('div', { class: 'type-badge', title: item.ext ? `${item.ext} file` : cat.label, style: `background:color-mix(in srgb, ${cat.color} 20%, var(--panel));color:color-mix(in srgb, ${cat.color} 72%, var(--text))` }, item.ext ? extLabel(item.ext) : cat.badge);
}

// ---------------------------------------------------- keyboard navigation
// One item in the grid/list is in the Tab order (the "focus item"); arrow
// keys move from there, like File Explorer.
function focusItem(key) {
  const el = key && document.querySelector(`#main [data-key="${CSS.escape(key)}"]`);
  if (!el) return;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest' });
}

function gridColumns(container) {
  const els = [...container.children];
  if (!els.length) return 1;
  const top = els[0].offsetTop;
  const n = els.findIndex((el) => el.offsetTop !== top);
  return n > 0 ? n : els.length;
}

function openItem(it) {
  if (it.kind === 'file') guard(() => api.shell.open(state.pid, it.rel));
  else if (it.kind === 'external') externalDialog(it.ext_);
}

// items: every asset that matches the filters, in display order.
function onAssetKey(e, items) {
  const cur = e.target.closest('[data-key]');
  if (!cur || e.altKey) return;
  const i = items.findIndex((x) => x.key === cur.dataset.key);
  if (i < 0) return;
  const grid = state.layout === 'grid';
  const cols = grid ? gridColumns(e.currentTarget) : 1;
  let j;
  switch (e.key) {
    case 'ArrowRight': if (!grid) return; j = i + 1; break;
    case 'ArrowLeft': if (!grid) return; j = i - 1; break;
    case 'ArrowDown': j = i + cols; break;
    case 'ArrowUp': j = i - cols; break;
    case 'Home': j = 0; break;
    case 'End': j = items.length - 1; break;
    case 'Enter':
      e.preventDefault();
      openItem(items[i]);
      return;
    case ' ':
      e.preventDefault();
      onItemClick({ ctrlKey: e.ctrlKey, shiftKey: e.shiftKey }, items, items[i]);
      return;
    default:
      return;
  }
  e.preventDefault();
  j = Math.max(0, Math.min(items.length - 1, j));
  const target = items[j];
  if (j >= state.limit) state.limit = j + PAGE; // walked off the end: load more
  state.focusKey = target.key;
  if (e.shiftKey && state.anchor) {
    const a = items.findIndex((x) => x.key === state.anchor);
    if (!e.ctrlKey) state.selected.clear();
    if (a >= 0) for (let k = Math.min(a, j); k <= Math.max(a, j); k++) state.selected.add(items[k].key);
  } else if (!e.ctrlKey) {
    state.selected = new Set([target.key]);
    state.anchor = target.key;
  }
  renderMain();
  renderDetail();
  focusItem(target.key);
}

function onItemClick(e, items, item) {
  state.focusKey = item.key;
  if (e.shiftKey && state.anchor) {
    const a = items.findIndex((i) => i.key === state.anchor);
    const b = items.findIndex((i) => i.key === item.key);
    if (a >= 0 && b >= 0) {
      if (!e.ctrlKey) state.selected.clear();
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) state.selected.add(items[i].key);
    }
  } else if (e.ctrlKey) {
    state.selected.has(item.key) ? state.selected.delete(item.key) : state.selected.add(item.key);
    state.anchor = item.key;
  } else {
    state.selected = new Set([item.key]);
    state.anchor = item.key;
  }
  renderMain();
  renderDetail();
  focusItem(item.key);
}
function select1(key) {
  state.selected = new Set([key]);
  state.anchor = key;
  render();
}

// Status as a word as well as a colour, so it reads without colour vision.
const STATUS_SHORT = { wip: 'WIP', review: 'Review', approved: 'Approved', final: 'Final', placeholder: 'Placeholder', deprecated: 'Deprecated' };
function statusTag(m) {
  if (!m.status) return null;
  const st = STATUSES[m.status] || STATUSES[''];
  return h('span', { class: 'status-tag', title: st.label }, h('span', { class: 'status-dot', style: `background:${st.color}` }), STATUS_SHORT[m.status] || st.label);
}

function viewAssets() {
  const items = filteredItems();
  const hiddenNonArt = nonArtHidden() ? buildItems().filter((it) => NON_ART.has(it.category)).length : 0;
  const toggleNonArt = (show) => h('button', { class: 'linklike', onclick: () => {
    state.showNonArt = show;
    setUiPref('showNonArt', show);
    state.limit = PAGE;
    renderMain();
  } }, show ? `Show ${hiddenNonArt} code & doc file${hiddenNonArt === 1 ? '' : 's'}` : 'Hide code & docs');
  if (!state.scanning && !buildItems().length) {
    return storyEmpty('No files here yet',
      'Art, audio, models and code in the project folder show up here by themselves. Add tags, status, sources and licenses to them as you go.',
      ['Open project folder', () => guard(() => api.shell.reveal(state.pid, '.'))],
      ['track something that isn\'t a file', () => externalDialog()]);
  }
  if (!items.length) {
    return h('div', { class: 'empty' }, state.scanning ? 'Scanning project…'
      : hiddenNonArt ? ['Only code and doc files here. ', toggleNonArt(true)]
        : 'No assets match the filters.');
  }
  const shown = items.slice(0, state.limit);
  const flags = (it) => {
    const m = itemMetaOf(it);
    const claims = claimsOn(it.key);
    const other = claims.find((c) => !c.mine);
    return [
      claims.length ? h('span', { class: 'pill claim' + (other ? ' other' : ''), title: claims.map((c) => (c.mine ? `You're working on this until ${fmtWhen(c.until)}.` : claimText(c))).join('\n') },
        other ? `${other.by}${claims.length > 1 ? ` +${claims.length - 1}` : ''} working` : 'You\'re working') : null,
      it.kind === 'missing' ? h('span', { class: 'pill bad' }, 'missing') : null,
      it.kind === 'external' ? h('span', { class: 'pill' }, 'external') : null,
      // Neutral: third-party isn't good or bad, only a missing license is a problem.
      THIRD_PARTY.has(m.origin) ? h('span', { class: 'pill' + (m.license ? '' : ' warn'), title: m.license ? `Third-party, ${m.license}` : 'Third-party, no license recorded' }, m.license ? '3rd-party' : 'no license') : null,
    ];
  };
  const statusDot = (m) => (m.status ? h('span', { class: 'status-dot', title: STATUSES[m.status] ? STATUSES[m.status].label : m.status, style: `background:${(STATUSES[m.status] || STATUSES['']).color}` }) : null);
  // The one item in the Tab order: the last one used, else the first shown.
  const tabKey = shown.some((it) => it.key === state.focusKey) ? state.focusKey : shown[0].key;
  const itemAttrs = (it, cls) => ({
    class: cls + (state.selected.has(it.key) ? ' selected' : ''),
    'data-key': it.key,
    tabindex: it.key === tabKey ? '0' : '-1',
    'aria-selected': String(state.selected.has(it.key)),
    onclick: (e) => onItemClick(e, items, it),
    ondblclick: () => openItem(it),
  });
  let body;
  if (state.layout === 'grid') {
    body = h('div', { class: 'grid', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': 'Assets', onkeydown: (e) => onAssetKey(e, items) }, shown.map((it) => {
      const m = itemMetaOf(it);
      return h('div', { ...itemAttrs(it, 'tile'), role: 'option', title: it.rel || it.name },
        h('div', { class: 'thumb' }, thumbFor(it)),
        h('div', { class: 'flags' }, flags(it)),
        m.assignee ? avatar(m.assignee, ' on-tile') : null,
        h('div', { class: 'label' }, h('div', { class: 'name' }, it.name),
          h('div', { class: 'meta' }, statusTag(m), h('span', { class: 'nowrap' }, it.kind === 'file' ? fmtSize(it.size) : (CATEGORIES[it.category] || CATEGORIES.other).short), (m.tags || []).length ? h('span', { class: 'ellipsis' }, (m.tags || []).map((t) => '#' + t).join(' ')) : null)));
    }));
  } else {
    body = h('table', { class: 'list asset-list' },
      h('thead', null, h('tr', null, ['Name', 'Folder', 'Type', 'Status', 'Assigned to', 'Origin', 'Tags', ...fieldDefs().map((f) => f.name), 'Size', 'Modified'].map((c) => h('th', null, c)))),
      h('tbody', { onkeydown: (e) => onAssetKey(e, items) }, shown.map((it) => {
        const m = itemMetaOf(it);
        const dir = it.rel.includes('/') ? it.rel.slice(0, it.rel.lastIndexOf('/')) : '';
        return h('tr', itemAttrs(it, 'clickable'),
          h('td', null, h('div', { class: 'name-cell' }, statusDot(m), h('span', null, it.name), flags(it))),
          h('td', { class: 'muted ellipsis', style: 'max-width:240px' }, dir),
          h('td', { class: 'nowrap', title: (CATEGORIES[it.category] || CATEGORIES.other).label }, (CATEGORIES[it.category] || CATEGORIES.other).short),
          h('td', { class: 'nowrap', title: m.status ? (STATUSES[m.status] || { label: m.status }).label : null }, m.status ? STATUS_SHORT[m.status] || (STATUSES[m.status] || { label: m.status }).label : ''),
          h('td', { class: 'nowrap' }, m.assignee || ''),
          h('td', { class: 'nowrap', title: m.origin ? ORIGINS[m.origin] : null }, m.origin ? ORIGIN_SHORT[m.origin] || ORIGINS[m.origin] : ''),
          h('td', null, (m.tags || []).map((t) => h('span', { class: 'chip' }, t))),
          fieldDefs().map((f) => h('td', { class: 'nowrap ellipsis', style: 'max-width:180px' }, fmtCustom(f, (m.custom || {})[f.id]))),
          h('td', { class: 'muted nowrap' }, it.kind === 'file' ? fmtSize(it.size) : ''),
          h('td', { class: 'muted nowrap' }, it.kind === 'file' ? new Date(it.mtime).toLocaleDateString() : ''));
      })));
  }
  return [
    h('div', { class: 'muted row', style: 'margin-bottom:10px;gap:12px;flex-wrap:wrap' },
      h('span', { style: 'flex:none' }, plural(items.length, 'item') + (state.selected.size ? `, ${state.selected.size} selected` : '')),
      h('span', { class: 'hint', style: 'flex:none' }, 'Ctrl/Shift-click or Shift+arrows to select several. Double-click or Enter opens.'),
      hiddenNonArt ? h('span', { style: 'flex:none' }, toggleNonArt(true))
        : state.showNonArt && !NON_ART.has(state.filters.cat) ? h('span', { style: 'flex:none' }, toggleNonArt(false)) : null),
    body,
    items.length > state.limit ? h('div', { style: 'text-align:center;margin:16px' }, h('button', { class: 'btn', onclick: () => { state.limit += PAGE * 2; renderMain(); } }, `Show more (${items.length - state.limit} remaining)`)) : null,
  ];
}

// ----------------------------------------------------------------- detail pane
function renderDetail() {
  const pane = $('#detail');
  const show = state.page === 'project' && state.pid && state.meta && ((state.view === 'assets' && state.selected.size) || (state.view === 'tools' && state.toolSel));
  pane.hidden = !show;
  if (!show) return pane.replaceChildren();
  if (state.view === 'tools') return pane.replaceChildren(toolDetail());
  const map = new Map(buildItems().map((i) => [i.key, i]));
  const items = [...state.selected].map((k) => map.get(k)).filter(Boolean);
  if (!items.length) {
    pane.hidden = true;
    return pane.replaceChildren();
  }
  // Keep focus and scroll across re-renders so Tab / Enter keep working.
  const fk = pane.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
  const sameItem = pane.dataset.key === [...state.selected].join('|');
  const scroll = pane.scrollTop;
  pane.dataset.key = [...state.selected].join('|');
  const next = items.length === 1 ? singleDetail(items[0]) : batchDetail(items);
  // Same asset redrawn after an edit: keep its preview element, so a playing
  // sound or video carries on (and images don't flicker). Moving it within
  // this task doesn't pause it; only staying detached would.
  const oldPreview = sameItem && items.length === 1 ? pane.querySelector('.detail-preview') : null;
  const newPreview = oldPreview && next.querySelector('.detail-preview');
  if (newPreview) newPreview.replaceWith(oldPreview);
  pane.replaceChildren(next);
  if (sameItem) {
    pane.scrollTop = scroll;
    const el = fk && pane.querySelector(`[data-fk="${CSS.escape(fk)}"]`);
    if (el) el.focus();
  }
}

function tagEditor(tags, onAdd, onRemove) {
  const input = h('input', { type: 'text', 'data-fk': 'tag-input', placeholder: 'Add tag and press Enter', list: 'dl-tags', onkeydown: (e) => {
    if (e.key === 'Enter' && e.target.value.trim()) {
      onAdd(e.target.value.trim().replace(/^#/, ''));
      e.target.value = '';
    }
  } });
  return h('div', null,
    h('div', null, tags.map((t) => h('span', { class: 'chip' }, '#' + t, onRemove ? h('button', { title: 'Remove', onclick: () => onRemove(t) }, '×') : null))),
    input, datalist('dl-tags', allTags()));
}

function toolChecks(selectedIds, onToggle) {
  if (!state.meta.tools.length) return h('div', { class: 'muted' }, 'No tools tracked yet. Add them on the Tools page.');
  return h('div', { class: 'tool-checks' }, state.meta.tools.slice().sort((a, b) => a.name.localeCompare(b.name)).map((t) =>
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: selectedIds.includes(t.id), onchange: (e) => onToggle(t.id, e.target.checked) }), t.name, t.version ? h('span', { class: 'muted' }, t.version) : null)));
}

function singleDetail(item) {
  const m = itemMetaOf(item);
  const save = (patch) => updateItems([item], patch);
  const txt = (key, label, opts = {}) => field(label, h(opts.area ? 'textarea' : 'input', { type: opts.type || 'text', value: m[key] || '', placeholder: opts.placeholder || '', onchange: (e) => save({ [key]: e.target.value }) }));
  const cat = CATEGORIES[item.category] || CATEGORIES.other;
  const isFile = item.kind === 'file';
  return h('div', { class: 'detail' },
    h('div', { class: 'detail-preview' }, thumbFor(item, true)),
    h('h2', null, item.name),
    item.rel ? h('div', { class: 'path' }, item.rel) : null,
    h('div', { class: 'actions' },
      isFile ? h('button', { class: 'btn small', onclick: () => guard(() => api.shell.open(state.pid, item.rel)) }, 'Open') : null,
      isFile ? h('button', { class: 'btn small', onclick: () => guard(() => api.shell.reveal(state.pid, item.rel)) }, 'Show in Explorer') : null,
      isFile ? h('button', { class: 'btn small', onclick: () => guard(() => api.copy(item.rel)).then(() => toast('Path copied')) }, 'Copy path') : null,
      m.sourceUrl ? h('button', { class: 'btn small', onclick: () => guard(() => api.shell.url(m.sourceUrl)) }, 'Open source link') : null,
      item.kind === 'external' ? h('button', { class: 'btn small', onclick: () => externalDialog(item.ext_) }, 'Rename / type') : null,
      item.kind === 'external' ? h('button', { class: 'btn small danger', onclick: async () => {
        if (await confirmBox('Remove external asset', `Remove "${item.name}" from this project?`, 'Remove')) {
          state.selected.clear();
          applyMeta(api.external.remove(state.pid, item.ext_.id));
        }
      } }, 'Remove') : null,
      item.kind === 'missing' ? h('button', { class: 'btn small', onclick: () => relinkDialog(item) }, 'Relink…') : null,
      item.kind === 'missing' ? h('button', { class: 'btn small danger', onclick: async () => {
        if (await confirmBox('Forget missing file', `Delete the notes stored for "${item.rel}"?`, 'Forget')) {
          state.selected.clear();
          applyMeta(api.assets.forget(state.pid, [item.rel]));
        }
      } }, 'Forget') : null),
    item.kind === 'missing' ? h('p', { class: 'pill bad', style: 'display:inline-block' }, 'This file no longer exists. Relink its notes to a moved/renamed file, or forget them.') : null,
    h('dl', { class: 'kv' },
      h('dt', null, 'Type'), h('dd', null, cat.label),
      isFile ? [h('dt', null, 'Size'), h('dd', null, fmtSize(item.size)), h('dt', null, 'Modified'), h('dd', null, fmtDate(item.mtime))] : null,
      item.kind === 'external' ? [h('dt', null, 'Added'), h('dd', null, fmtDate(item.ext_.createdAt))] : null),
    claimPanel([item]),
    field('Status', select(STATUSES, m.status || '', { onchange: (e) => save({ status: e.target.value }) })),
    field('Assigned to', assigneeControl(m.assignee || '', (v) => save({ assignee: v }))),
    field('Tags', tagEditor(m.tags || [], (t) => save({ addTags: [t] }), (t) => save({ removeTags: [t] }))),
    h('div', { class: 'section-h' }, 'Origin & license'),
    field('Origin', select(ORIGINS, m.origin || '', { onchange: (e) => save({ origin: e.target.value }) })),
    txt('author', 'Author / creator', { placeholder: 'Who made it' }),
    field('License', h('input', { type: 'text', list: 'dl-lic', value: m.license || '', placeholder: 'e.g. CC BY 4.0, Marketplace license', onchange: (e) => save({ license: e.target.value }) })),
    datalist('dl-lic', LICENSE_SUGGESTIONS),
    txt('sourceUrl', 'Source URL', { type: 'url', placeholder: 'https://' }),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!m.attribution, onchange: (e) => save({ attribution: e.target.checked }) }), 'Attribution required in credits'),
    h('div', { class: 'section-h' }, 'Made with'),
    toolChecks(m.toolIds || [], (tid, on) => save({ toolIds: on ? [...(m.toolIds || []), tid] : (m.toolIds || []).filter((x) => x !== tid) })),
    fieldDefs().length ? [h('div', { class: 'section-h' }, 'Custom fields'),
      fieldDefs().map((def) => field(def.name, customControl(def, (m.custom || {})[def.id], (v) => save({ custom: { [def.id]: v } }))))] : null,
    h('div', { class: 'section-h' }, 'Notes'),
    h('textarea', { 'data-fk': 'notes', value: m.notes || '', placeholder: 'Anything worth remembering about this asset', onchange: (e) => save({ notes: e.target.value }) }),
    storySection(item),
    historySection(item));
}

// Text box with the team's names, plus "Me" and (when set) "Unassign".
// value null: batch mode, nothing is shown as current.
function assigneeControl(value, onSet) {
  const batch = value == null;
  const input = h('input', { type: 'text', 'data-fk': 'assignee', list: 'dl-people', value: value || '',
    placeholder: batch ? 'Name, then Enter' : 'Nobody', onchange: (e) => {
      const v = e.target.value.trim();
      if (batch ? v : v !== value) onSet(v);
    } });
  return h('div', { class: 'row assignee-row' }, input,
    batch || !sameName(value, myName()) ? h('button', { class: 'btn small', title: `Assign to ${myName()}`, onclick: () => onSet(myName()) }, 'Me') : null,
    batch ? h('button', { class: 'btn small', onclick: () => onSet('') }, 'Unassign') : null,
    datalist('dl-people', people()));
}

// "I'm working on this": who is on these assets, and claim or release them.
function claimPanel(items) {
  const usable = items.filter((it) => it.kind !== 'missing');
  if (!usable.length) return null;
  const single = items.length === 1;
  const mine = usable.filter((it) => claimsOn(it.key).some((c) => c.mine));
  const others = usable.flatMap((it) => othersClaimsOn(it.key));
  const lengthPick = select(CLAIM_LENGTHS, String(state.claimFor), { 'aria-label': 'For how long', class: 'small', onchange: (e) => {
    state.claimFor = Number(e.target.value);
    setUiPref('claimFor', state.claimFor);
  } });
  const myUntil = single && mine.length ? claimsOn(usable[0].key).find((c) => c.mine).until : null;
  let note = null;
  if (others.length) {
    const names = [...new Set(others.map((c) => c.by))];
    note = h('div', { class: 'claim-note other' }, single ? claimText(others[0])
      : `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} working on ${new Set(others.map((c) => c.ref)).size} of these.`);
  }
  return h('div', { class: 'claim-panel' },
    note,
    mine.length ? h('div', { class: 'claim-note mine' }, single ? `You're working on this until ${fmtWhen(myUntil)}.` : `You're working on ${mine.length} of these.`) : null,
    h('div', { class: 'row' },
      mine.length === usable.length
        ? [h('button', { class: 'btn small', onclick: () => claimItems(usable, 0) }, single ? 'Done working on it' : 'Done working on these'),
          h('span', { class: 'claim-for' }, h('button', { class: 'btn small', onclick: () => claimItems(usable, state.claimFor) }, 'Extend'), h('span', { class: 'muted' }, 'for'), lengthPick)]
        : [h('span', { class: 'claim-for' }, h('button', { class: 'btn small', onclick: () => claimItems(usable, state.claimFor) }, single ? 'I\'m working on this' : 'I\'m working on these'),
          h('span', { class: 'muted' }, 'for'), lengthPick),
          mine.length ? h('button', { class: 'btn small', onclick: () => claimItems(mine, 0) }, 'Release mine') : null]));
}

// Where the Story Builder links this asset (characters, scenes…).
function storySection(item) {
  if (!item.rel) return null;
  const uses = storyUsesOf(item.rel);
  if (!uses.length) return null;
  return [h('div', { class: 'section-h' }, 'In the story'),
    uses.map((u) => h('button', { class: 'linklike', style: 'display:block;text-align:left', onclick: u.open }, u.label))];
}

// Who changed this asset and how, from the project's Activity.
function historySection(item) {
  const all = historyOf(item.key);
  const LIMIT = 10;
  const expanded = state.historyFor === item.key;
  const list = expanded ? all : all.slice(0, LIMIT);
  return [
    h('div', { class: 'section-h' }, 'History'),
    all.length
      ? h('div', { class: 'history' }, list.map((a) => h('div', { class: 'history-item' },
        h('div', { class: 'muted' }, `${fmtDate(a.at)}${a.by ? `, ${a.by}` : ''}`),
        h('div', null, a.changes ? a.changes.map(fmtChange).join('; ') : a.text))))
      : h('div', { class: 'muted' }, 'No changes recorded yet. Changes made from now on show here, with who made them.'),
    all.length > LIMIT ? h('button', { class: 'linklike', style: 'margin-top:6px', onclick: () => { state.historyFor = expanded ? null : item.key; renderDetail(); } }, expanded ? 'Show fewer' : `Show all ${all.length}`) : null,
  ];
}

function batchDetail(items) {
  const save = (patch) => batchEdit(items, patch);
  const files = items.filter((i) => i.kind === 'file').length;
  return h('div', { class: 'detail' },
    h('h2', null, `${items.length} items selected`),
    h('div', { class: 'path' }, `${plural(files, 'file')}, ${items.length - files} other. Changes apply to all of them.`),
    h('div', { class: 'actions' }, h('button', { class: 'btn small', onclick: () => { state.selected.clear(); render(); } }, 'Clear selection')),
    claimPanel(items),
    field('Set status', select({ '__': '— leave unchanged —', ...STATUSES }, '__', { onchange: (e) => e.target.value !== '__' && save({ status: e.target.value }) })),
    field('Assign to', assigneeControl(null, (v) => save({ assignee: v }))),
    field('Add tag', tagEditor([], (t) => save({ addTags: [t] }))),
    field('Remove tag', select({ '': '—', ...Object.fromEntries(allTags().map((t) => [t, '#' + t])) }, '', { onchange: (e) => e.target.value && save({ removeTags: [e.target.value] }) })),
    h('div', { class: 'section-h' }, 'Origin & license'),
    field('Set origin', select({ '__': '— leave unchanged —', ...ORIGINS }, '__', { onchange: (e) => e.target.value !== '__' && save({ origin: e.target.value }) })),
    // Applied when the value changes: on Enter or on leaving the field.
    field('Set author', h('input', { type: 'text', placeholder: 'Type a name, then press Enter or Tab', onchange: (e) => e.target.value.trim() && save({ author: e.target.value.trim() }) })),
    field('Set license', h('input', { type: 'text', list: 'dl-lic', placeholder: 'Type a license, then press Enter or Tab', onchange: (e) => e.target.value.trim() && save({ license: e.target.value.trim() }) })),
    datalist('dl-lic', LICENSE_SUGGESTIONS),
    h('div', { class: 'section-h' }, 'Add "made with" tool'),
    state.meta.tools.length
      ? select({ '': '— choose a tool —', ...Object.fromEntries(state.meta.tools.map((t) => [t.id, t.name])) }, '', { onchange: (e) => e.target.value && save({ addToolIds: [e.target.value] }) })
      : h('div', { class: 'muted' }, 'No tools tracked yet.'),
    fieldDefs().length ? [h('div', { class: 'section-h' }, 'Custom fields'),
      fieldDefs().map((def) => field(`Set ${def.name}`, customBatchControl(def, (v) => save({ custom: { [def.id]: v } }))))] : null);
}

async function externalDialog(existing) {
  const x = existing || {};
  const name = h('input', { type: 'text', value: x.name || '', placeholder: 'e.g. "Medieval Village Pack" or "Main theme (licensed)"' });
  const cat = select(Object.fromEntries(Object.entries(CATEGORIES).map(([k, v]) => [k, v.label])), x.category || 'model');
  const origin = select(ORIGINS, x.origin || (existing ? '' : 'purchased'));
  const author = h('input', { type: 'text', value: x.author || '' });
  const lic = h('input', { type: 'text', list: 'dl-lic2', value: x.license || '' });
  const url = h('input', { type: 'url', value: x.sourceUrl || '', placeholder: 'https://' });
  const body = h('div', null,
    h('p', { class: 'muted', style: 'margin-top:0' }, 'Track an asset that isn\'t a file in this folder: a marketplace pack, a cloud library item, music licensed separately, and so on.'),
    field('Name', name), h('div', { class: 'row' }, field('Type', cat), field('Origin', origin)),
    h('div', { class: 'row' }, field('Author', author), field('License', lic)), datalist('dl-lic2', LICENSE_SUGGESTIONS),
    field('Source URL', url));
  const r = await modal({ title: existing ? 'Edit external asset' : 'Add external asset', body, actions: [
    { label: 'Cancel', value: null },
    { label: existing ? 'Save' : 'Add', primary: true, onClick: () => {
      if (!name.value.trim()) return fieldError(name, 'Enter a name, such as the pack or track title.');
      return { ...x, name: name.value, category: cat.value, origin: origin.value, author: author.value, license: lic.value, sourceUrl: url.value };
    } }] });
  if (!r) return;
  const meta = await applyMeta(api.external.upsert(state.pid, r));
  if (meta && !existing) {
    const added = meta.external[meta.external.length - 1];
    select1('x:' + added.id);
  }
}

async function relinkDialog(item) {
  const candidates = state.scan.files.filter((f) => !state.meta.assets[f.rel] && (f.ext === item.ext || f.name === item.name))
    .sort((a, b) => (b.name === item.name) - (a.name === item.name));
  if (!candidates.length) return toast('No untracked file with the same type to relink to.', true);
  const sel = select(Object.fromEntries(candidates.map((f) => [f.rel, f.rel])), candidates[0].rel, { size: 10, style: 'height:auto' });
  const to = await modal({ title: `Relink "${item.name}"`, body: h('div', null, h('p', { class: 'muted' }, 'Move this item\'s notes, tags and license info to:'), sel),
    actions: [{ label: 'Cancel', value: null }, { label: 'Relink', primary: true, onClick: () => sel.value }] });
  if (!to) return;
  const meta = await applyMeta(api.assets.relink(state.pid, item.rel, to));
  if (meta) {
    state.scan.missing = state.scan.missing.filter((m) => m.rel !== item.rel);
    select1('f:' + to);
  }
}

// ---------------------------------------------------------------------- tools
function viewTools() {
  const tools = state.meta.tools.slice().sort((a, b) => (a.category || '').localeCompare(b.category || '') || a.name.localeCompare(b.name));
  if (!tools.length) {
    return storyEmpty('List what you make the game with',
      'The engines, apps, plugins, libraries and services behind the game, with their versions and licenses. Detecting looks at the project\'s files, such as project.godot, .uproject and .blend files.',
      ['Detect tools', () => detectDialog()],
      ['add one yourself', () => toolDialog()]);
  }
  return [h('table', { class: 'list' },
    h('thead', null, h('tr', null, ['Tool', 'Category', 'Version', 'License', 'Cost', 'Used for', 'Assets'].map((c) => h('th', null, c)))),
    h('tbody', { onkeydown: (e) => {
      const i = tools.findIndex((t) => t.id === e.target.dataset.key);
      if (i < 0) return;
      if (e.key === 'Enter') { e.preventDefault(); toolDialog(tools[i]); return; }
      const j = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: tools.length - 1 }[e.key];
      if (j == null) return;
      e.preventDefault();
      state.toolSel = tools[Math.max(0, Math.min(tools.length - 1, j))].id;
      render();
      focusItem(state.toolSel);
    } }, tools.map((t, idx) => h('tr', { class: 'clickable' + (state.toolSel === t.id ? ' selected' : ''), 'data-key': t.id, tabindex: (state.toolSel ? state.toolSel === t.id : idx === 0) ? '0' : '-1', onclick: () => { state.toolSel = t.id; render(); focusItem(t.id); }, ondblclick: () => toolDialog(t) },
      h('td', null, h('strong', null, t.name), t.source === 'detected' ? h('span', { class: 'pill', style: 'margin-left:6px' }, 'detected') : null,
        (() => {
          const s = installStatus(t);
          return s ? h('span', { class: 'pill ' + (s.ok ? 'ok' : 'warn'), style: 'margin-left:6px', title: 'Compared with the last "Installed engines & tools" scan of this PC' }, s.text) : null;
        })()),
      h('td', null, t.category || ''),
      h('td', { class: 'mono' }, t.version || ''),
      h('td', null, t.license || h('span', { class: 'pill warn' }, 'not set')),
      h('td', null, t.cost || ''),
      h('td', { class: 'ellipsis', style: 'max-width:260px' }, t.usedFor || ''),
      h('td', { class: 'muted' }, toolUsage(t.id) || '')))))];
}

function toolDetail() {
  const t = state.meta.tools.find((x) => x.id === state.toolSel);
  if (!t) return h('div');
  const linked = [
    ...Object.entries(state.meta.assets).filter(([, a]) => (a.toolIds || []).includes(t.id)).map(([rel]) => ({ key: 'f:' + rel, label: rel })),
    ...state.meta.external.filter((x) => (x.toolIds || []).includes(t.id)).map((x) => ({ key: 'x:' + x.id, label: x.name + ' (external)' })),
  ];
  return h('div', { class: 'detail' },
    h('h2', null, t.name),
    h('div', { class: 'path' }, [t.category, t.version].filter(Boolean).join(' · ')),
    h('div', { class: 'actions' },
      h('button', { class: 'btn small', onclick: () => toolDialog(t) }, 'Edit'),
      t.url ? h('button', { class: 'btn small', onclick: () => guard(() => api.shell.url(t.url)) }, 'Website') : null,
      h('button', { class: 'btn small danger', onclick: async () => {
        if (await confirmBox('Remove tool', `Remove "${t.name}" from this project? Links from assets to it are also removed.`, 'Remove')) {
          state.toolSel = null;
          applyMeta(api.tools.remove(state.pid, t.id));
        }
      } }, 'Remove'),
      h('button', { class: 'btn small', onclick: () => { state.toolSel = null; render(); } }, 'Close')),
    h('dl', { class: 'kv' },
      h('dt', null, 'License'), h('dd', null, t.license || '—'),
      h('dt', null, 'Cost'), h('dd', null, t.cost || '—'),
      h('dt', null, 'Used for'), h('dd', null, t.usedFor || '—'),
      h('dt', null, 'Added'), h('dd', null, fmtDate(t.addedAt)),
      h('dt', null, 'How added'), h('dd', null, t.source === 'detected' ? 'Auto-detected' : 'Added manually')),
    t.notes ? [h('div', { class: 'section-h' }, 'Notes'), h('p', { style: 'white-space:pre-wrap' }, t.notes)] : null,
    h('div', { class: 'section-h' }, `Assets made with ${t.name} (${linked.length})`),
    linked.length ? linked.slice(0, 200).map((l) => h('div', { class: 'issue', onclick: () => { state.view = 'assets'; state.filters = emptyFilters(); select1(l.key); } }, h('span', { class: 'ellipsis' }, l.label)))
      : h('div', { class: 'muted' }, 'Link assets to this tool from the asset details pane ("Made with").'));
}

async function toolDialog(existing) {
  const t = existing || {};
  const lib = state.library;
  const name = h('input', { type: 'text', list: 'dl-toollib', value: t.name || '', placeholder: 'e.g. Blender', oninput: (e) => {
    const hit = lib.find((x) => x.name.toLowerCase() === e.target.value.toLowerCase());
    if (hit && !existing) {
      if (hit.category) cat.value = hit.category;
      if (hit.url && !url.value) url.value = hit.url;
      if (hit.license && !lic.value) lic.value = hit.license;
    }
  } });
  const cat = select(TOOL_CATEGORIES, t.category || 'Other');
  const ver = h('input', { type: 'text', value: t.version || '', placeholder: 'e.g. 4.2 LTS' });
  const lic = h('input', { type: 'text', list: 'dl-lic3', value: t.license || '' });
  const cost = h('input', { type: 'text', value: t.cost || '', placeholder: 'e.g. Free, $20/mo, one-time $99' });
  const url = h('input', { type: 'url', value: t.url || '', placeholder: 'https://' });
  const usedFor = h('input', { type: 'text', value: t.usedFor || '', placeholder: 'e.g. character modeling, rigging' });
  const notes = h('textarea', { value: t.notes || '' });
  const body = h('div', null,
    field('Name', name), datalist('dl-toollib', lib.map((x) => x.name)),
    h('div', { class: 'row' }, field('Category', cat), field('Version', ver)),
    h('div', { class: 'row' }, field('License', lic), field('Cost', cost)), datalist('dl-lic3', LICENSE_SUGGESTIONS),
    field('Website', url), field('Used for', usedFor), field('Notes', notes));
  const r = await modal({ title: existing ? `Edit ${t.name}` : 'Add tool', body, actions: [
    { label: 'Cancel', value: null },
    { label: existing ? 'Save' : 'Add', primary: true, onClick: () => {
      if (!name.value.trim()) return fieldError(name, 'Enter the tool\'s name.');
      return { id: t.id, name: name.value, category: cat.value, version: ver.value, license: lic.value, cost: cost.value, url: url.value, usedFor: usedFor.value, notes: notes.value };
    } }] });
  if (!r) return;
  const meta = await applyMeta(api.tools.upsert(state.pid, r));
  if (meta) state.library = await api.tools.library();
}

// found: results already detected (e.g. right after adding a project).
async function detectDialog(found, intro) {
  if (!Array.isArray(found)) found = await guard(() => api.tools.detect(state.pid));
  if (!found) return;
  if (!found.length) return toast('No tools detected from the project files.');
  const checks = new Map();
  const body = h('table', { class: 'list' },
    h('thead', null, h('tr', null, ['', 'Tool', 'Category', 'Version', 'Evidence'].map((c) => h('th', null, c)))),
    h('tbody', null, found.map((t, i) => {
      const cb = h('input', { type: 'checkbox', checked: !t.alreadyTracked, disabled: t.alreadyTracked });
      checks.set(i, cb);
      return h('tr', null, h('td', null, cb), h('td', null, t.name, t.alreadyTracked ? h('span', { class: 'pill ok', style: 'margin-left:6px' }, 'tracked') : null), h('td', null, t.category), h('td', { class: 'mono' }, t.version), h('td', { class: 'muted', style: 'font-size:12px' }, t.evidence));
    })));
  const picked = await modal({ title: `Detected ${plural(found.length, 'tool')}`, wide: true, body: intro ? h('div', null, h('p', { class: 'muted', style: 'margin-top:0' }, intro), body) : body, actions: [
    { label: 'Cancel', value: null },
    { label: 'Add selected', primary: true, onClick: () => found.filter((t, i) => checks.get(i).checked && !t.alreadyTracked) }] });
  if (!picked || !picked.length) return;
  const lib = new Map(state.library.map((x) => [x.name.toLowerCase(), x]));
  const meta = await applyMeta(api.tools.upsert(state.pid, picked.map((t) => ({
    name: t.name, category: t.category, version: t.version, url: t.url, source: 'detected',
    license: (lib.get(t.name.toLowerCase()) || {}).license || '', notes: t.evidence ? `Detected from: ${t.evidence}` : '',
  }))));
  if (meta) {
    state.library = await api.tools.library();
    toast(`Added ${plural(picked.length, 'tool')}`);
    if (intro) {
      state.view = 'tools';
      render();
    }
  }
}

// -------------------------------------------------------------------- credits
function creditsData() {
  const items = buildItems().filter((i) => i.kind !== 'missing');
  const third = items.filter((i) => THIRD_PARTY.has(itemMetaOf(i).origin));
  return { third, tools: state.meta.tools.slice().sort((a, b) => a.name.localeCompare(b.name)) };
}

function creditsMarkdown() {
  const { third, tools } = creditsData();
  const lines = [`# Credits: ${state.meta.name}`, ''];
  if (tools.length) {
    lines.push('## Tools & software', '');
    const byCat = {};
    for (const t of tools) (byCat[t.category || 'Other'] = byCat[t.category || 'Other'] || []).push(t);
    for (const [c, list] of Object.entries(byCat).sort()) {
      lines.push(`### ${c}`);
      for (const t of list) lines.push(`- **${t.name}**${t.version ? ' ' + t.version : ''}${t.license ? `: ${t.license}` : ''}${t.url ? ` (${t.url})` : ''}`);
      lines.push('');
    }
  }
  if (third.length) {
    lines.push('## Third-party assets', '');
    for (const it of third.sort((a, b) => a.name.localeCompare(b.name))) {
      const m = itemMetaOf(it);
      const parts = [`**${it.name}**`];
      if (m.author) parts.push(`by ${m.author}`);
      let line = `- ${parts.join(' ')}`;
      if (m.license) line += `, licensed under ${m.license}`;
      if (m.sourceUrl) line += ` (${m.sourceUrl})`;
      if (m.attribution) line += ' [attribution required]';
      lines.push(line);
    }
    lines.push('');
  }
  if (!tools.length && !third.length) lines.push('_Nothing recorded yet._');
  return lines.join('\n');
}

const csvCell = (v) => {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // avoid formula injection in spreadsheets
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function assetsCsv() {
  const toolName = new Map(state.meta.tools.map((t) => [t.id, t.name]));
  const defs = fieldDefs();
  const rows = [['name', 'path', 'type', 'kind', 'status', 'assigned_to', 'origin', 'author', 'license', 'source_url', 'attribution_required', 'tags', 'made_with', 'notes', ...defs.map((f) => f.name)]];
  for (const it of buildItems()) {
    const m = itemMetaOf(it);
    if (!Object.keys(m).length && it.kind === 'file') continue;
    const custom = m.custom || {};
    rows.push([it.name, it.rel, it.category, it.kind, m.status || '', m.assignee || '', m.origin || '', m.author || '', m.license || '', m.sourceUrl || '', m.attribution ? 'yes' : '', (m.tags || []).join(';'), (m.toolIds || []).map((i) => toolName.get(i)).filter(Boolean).join(';'), m.notes || '',
      ...defs.map((f) => (f.type === 'yesno' ? (custom[f.id] ? 'yes' : '') : custom[f.id] ?? ''))]);
  }
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}
function toolsCsv() {
  const rows = [['name', 'category', 'version', 'license', 'cost', 'url', 'used_for', 'assets_linked', 'notes']];
  for (const t of state.meta.tools) rows.push([t.name, t.category, t.version, t.license, t.cost, t.url, t.usedFor, toolUsage(t.id), t.notes]);
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}

// ------------------------------------------------------------ release check
// "Can we ship?": blocking problems first, then things worth a look. Each
// row links to exactly the assets it counts.
function releaseChecks() {
  const items = buildItems();
  const present = items.filter((i) => i.kind !== 'missing');
  const count = (fn) => present.filter((i) => fn(itemMetaOf(i))).length;
  const n = (x, one, many) => `${x.toLocaleString()} ${x === 1 ? one : many}`;
  return [
    { level: 'block', count: count((m) => THIRD_PARTY.has(m.origin) && !m.license), filters: { only: 'unlicensed' },
      fail: (x) => `${n(x, 'third-party asset has', 'third-party assets have')} no license recorded`, pass: 'Every third-party asset has a license recorded' },
    { level: 'block', count: count((m) => m.attribution && !m.author), filters: { only: 'noauthor' },
      fail: (x) => `${n(x, 'asset needs', 'assets need')} attribution but ${x === 1 ? 'has' : 'have'} no author for the credits`, pass: 'Every asset that needs attribution has an author' },
    { level: 'block', count: items.filter((i) => i.kind === 'missing').length, filters: { only: 'missing' },
      fail: (x) => `${n(x, 'tracked file is', 'tracked files are')} missing from the project folder`, pass: 'No tracked files are missing' },
    { level: 'block', count: count((m) => m.status === 'placeholder'), filters: { status: 'placeholder' },
      fail: (x) => `${n(x, 'placeholder asset is', 'placeholder assets are')} still in the project`, pass: 'No placeholder assets' },
    { level: 'block', count: state.meta.tools.filter((t) => !t.license).length, tools: true,
      fail: (x) => `${n(x, 'tool has', 'tools have')} no license recorded`, pass: 'Every tool has a license recorded' },
    { level: 'warn', count: count((m) => m.status === 'wip' || m.status === 'review'), filters: { only: 'unfinished' },
      fail: (x) => `${n(x, 'asset is', 'assets are')} still in progress or waiting for review`, pass: 'No assets in progress or waiting for review' },
    { level: 'warn', count: count((m) => m.status === 'deprecated'), filters: { status: 'deprecated' },
      fail: (x) => `${n(x, 'deprecated asset is', 'deprecated assets are')} still in the project`, pass: 'No deprecated assets' },
    { level: 'warn', count: count((m) => THIRD_PARTY.has(m.origin) && !m.sourceUrl), filters: { only: 'nosource' },
      fail: (x) => `${n(x, 'third-party asset has', 'third-party assets have')} no source link, so ${x === 1 ? 'its' : 'their'} license is hard to re-check`, pass: 'Every third-party asset has a source link' },
  ];
}

function releaseReport(checks) {
  const blocking = checks.filter((c) => c.level === 'block' && c.count);
  const warns = checks.filter((c) => c.level === 'warn' && c.count);
  const lines = [`# Release check: ${state.meta.name}`, '', `Checked ${new Date().toLocaleString()}.`, ''];
  lines.push(blocking.length ? `**Not ready: ${blocking.length} to fix before release.**` : '**Ready to release.**', '');
  for (const c of checks) lines.push(`- ${c.count ? (c.level === 'block' ? '[ ] Fix:' : '[ ] Check:') : '[x]'} ${c.count ? c.fail(c.count) : c.pass}`);
  if (warns.length) lines.push('', `${plural(warns.length, 'item')} ${warns.length === 1 ? 'is' : 'are'} worth checking but ${warns.length === 1 ? 'doesn\'t' : 'don\'t'} block a release.`);
  return lines.join('\n');
}

function releaseCheckPanel() {
  const checks = releaseChecks();
  const blocking = checks.filter((c) => c.level === 'block' && c.count).length;
  const warns = checks.filter((c) => c.level === 'warn' && c.count).length;
  const show = (c) => {
    if (c.tools) {
      state.view = 'tools';
      state.toolSel = (state.meta.tools.find((t) => !t.license) || {}).id || null;
    } else {
      state.view = 'assets';
      Object.assign(state.filters, emptyFilters(), c.filters);
    }
    render();
  };
  const verdict = blocking
    ? `Not ready: ${blocking} ${blocking === 1 ? 'thing' : 'things'} to fix before release`
    : warns ? 'Ready to release, with a few things worth checking' : 'Ready to release';
  return h('div', { class: 'panel release-check' + (blocking ? ' blocked' : ' ready') },
    h('div', { class: 'row', style: 'margin-bottom:10px' },
      h('h3', { style: 'margin:0' }, verdict),
      h('div', { style: 'flex:none' }, h('button', { class: 'btn small', onclick: () => guard(() => api.copy(releaseReport(checks))).then(() => toast('Release check copied as Markdown')) }, 'Copy report'))),
    checks.map((c) => h('div', { class: 'check-row ' + (c.count ? c.level : 'pass') },
      h('span', { class: 'check-mark', 'aria-hidden': 'true' }, c.count ? (c.level === 'block' ? '✕' : '!') : '✓'),
      h('span', { class: 'check-text' }, c.count ? c.fail(c.count) : c.pass,
        c.count && c.level === 'warn' ? h('span', { class: 'muted' }, ' (doesn\'t block a release)') : null),
      c.count ? h('button', { class: 'linklike', onclick: () => show(c) }, 'Show') : null)));
}

state.creditsView = uiPref('creditsView', 'preview') === 'markdown' ? 'markdown' : 'preview';
function creditsExports() {
  const slug = state.meta.name.replace(/[^\w-]+/g, '_');
  const save = async (name, content) => {
    const p = await guard(() => api.saveFile(name, content));
    if (p) savedToast(p);
  };
  return [
    { label: 'Credits', hint: '.md', run: () => save(`CREDITS_${slug}.md`, creditsMarkdown()) },
    { label: 'Copy credits', run: () => guard(() => api.copy(creditsMarkdown())).then(() => toast('Copied')) },
    null,
    { label: 'Asset list', hint: '.csv', run: () => save(`${slug}_assets.csv`, assetsCsv()) },
    { label: 'Tool list', hint: '.csv', run: () => save(`${slug}_tools.csv`, toolsCsv()) },
  ];
}

function viewCredits() {
  const md = creditsMarkdown();
  return [
    releaseCheckPanel(),
    h('div', { class: 'credits-head' },
      h('div', { class: 'muted' }, 'Credits are generated from tools and from assets whose origin is a third-party option.'),
    h('div', { class: 'segmented', role: 'group', 'aria-label': 'Credits view' }, [['preview', 'Preview'], ['markdown', 'Markdown']].map(([v, label]) =>
      h('button', { type: 'button', 'aria-pressed': String(state.creditsView === v), onclick: () => {
        state.creditsView = v;
        setUiPref('creditsView', v);
        renderMain();
      } }, label)))),
    state.creditsView === 'markdown' ? h('pre', { class: 'credits' }, md) : h('div', { class: 'credits-preview md' }, renderMarkdown(md)),
  ];
}

// ------------------------------------------------------------ activity, settings
// ---------------------------------------------------------------- my work
// The first date field, preferring one called "Due" or "Deadline".
function dueField() {
  const dates = fieldDefs().filter((f) => f.type === 'date');
  return dates.find((f) => /due|deadline/i.test(f.name)) || dates[0] || null;
}
const myOpenWork = () => buildItems().filter((it) => { const m = itemMetaOf(it); return isMine(m) && !DONE_STATUSES.has(m.status); });
// Design doc sections assigned to me and not done (when the doc is loaded).
const mySections = () => (state.gdd && state.gdd.pid === state.pid && state.gdd.doc ? state.gdd.doc.sections.filter((s) => sameName(s.assignee, myName()) && s.status !== 'done') : []);

// Show one asset in the Assets tab, with a filter that keeps it in view.
function openInAssets(key, who) {
  state.view = 'assets';
  state.filters = emptyFilters();
  state.filters.who = who || '';
  const i = filteredItems().findIndex((it) => it.key === key);
  if (i < 0) state.filters = emptyFilters();
  state.limit = Math.max(PAGE, Math.ceil((filteredItems().findIndex((it) => it.key === key) + 1) / PAGE) * PAGE);
  state.focusKey = key;
  select1(key);
  const el = document.querySelector(`#main [data-key="${CSS.escape(key)}"]`);
  if (el) el.scrollIntoView({ block: 'nearest' });
}

// My work: design doc sections assigned to me.
function mySectionsPanel() {
  if (!state.gdd || state.gdd.pid !== state.pid) { loadGdd(); return null; }
  const g = state.gdd;
  if (g.loading || !g.doc) return null;
  const all = g.doc.sections.filter((s) => sameName(s.assignee, myName()));
  if (!all.length) return null;
  const today = new Date().toISOString().slice(0, 10);
  const open = all.filter((s) => s.status !== 'done').sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
  const row = (s) => h('div', { class: 'work-row', tabindex: '0', role: 'button', onclick: () => openSection(s.id), onkeydown: (e) => { if (e.key === 'Enter') openSection(s.id); } },
    h('span', { class: 'ellipsis' }, s.title || 'Untitled section'),
    s.status ? h('span', { class: `gdd-sec-status st-${s.status}` }, SECTION_STATUS[s.status]) : h('span', { class: 'muted' }, 'Not started'),
    h('span', { class: 'nowrap' + (s.due && s.due < today && s.status !== 'done' ? ' overdue' : ' muted') }, s.due ? `${s.due < today && s.status !== 'done' ? 'Overdue, ' : 'Due '}${new Date(s.due + 'T00:00').toLocaleDateString()}` : ''),
    h('span'));
  return h('div', { class: 'panel' }, h('h3', null, `Design doc sections (${open.length})`),
    open.length ? h('div', { class: 'work-list with-due' }, open.map(row)) : h('div', { class: 'muted' }, 'All your sections are done.'),
    all.length > open.length ? h('details', { class: 'work-done' }, h('summary', null, `Done (${all.length - open.length})`), h('div', { class: 'work-list with-due' }, all.filter((s) => s.status === 'done').map(row))) : null);
}
function openSection(id) {
  state.view = 'design';
  if (state.gdd) { state.gdd.sel = id; state.gdd.mode = 'edit'; }
  render();
}

function viewMyWork() {
  const me = myName();
  const items = buildItems();
  const byKey = new Map(items.map((it) => [it.key, it]));
  const due = dueField();
  const dueOf = (it) => (due ? (itemMetaOf(it).custom || {})[due.id] || '' : '');
  const today = new Date().toISOString().slice(0, 10);
  const mineAll = items.filter((it) => isMine(itemMetaOf(it)));
  const open = mineAll.filter((it) => !DONE_STATUSES.has(itemMetaOf(it).status))
    .sort((a, b) => (dueOf(a) || '9999').localeCompare(dueOf(b) || '9999') || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const done = mineAll.filter((it) => DONE_STATUSES.has(itemMetaOf(it).status));
  const claims = liveClaims();
  const myClaims = claims.filter((c) => c.mine && byKey.has(c.ref));
  const teamClaims = claims.filter((c) => !c.mine && byKey.has(c.ref)).sort((a, b) => a.by.localeCompare(b.by) || a.until.localeCompare(b.until));

  const workRow = (it, who) => {
    const m = itemMetaOf(it);
    const d = dueOf(it);
    const cl = claimsOn(it.key);
    return h('div', { class: 'work-row', tabindex: '0', role: 'button', title: it.rel || it.name,
      onclick: () => openInAssets(it.key, who), onkeydown: (e) => { if (e.key === 'Enter') openInAssets(it.key, who); } },
      h('span', { class: 'ellipsis' }, it.name),
      statusTag(m) || h('span', { class: 'muted' }, 'No status'),
      due ? h('span', { class: 'nowrap' + (d && d < today && !DONE_STATUSES.has(m.status) ? ' overdue' : ' muted') }, d ? `${d < today && !DONE_STATUSES.has(m.status) ? 'Overdue, ' : ''}${fmtCustom(due, d)}` : '') : null,
      cl.length ? h('span', { class: 'pill claim' + (cl.some((c) => !c.mine) ? ' other' : ''), title: cl.map((c) => (c.mine ? `You, until ${fmtWhen(c.until)}` : claimText(c))).join('\n') },
        cl.some((c) => !c.mine) ? `${cl.find((c) => !c.mine).by} working` : 'You\'re working') : h('span'));
  };
  const claimRow = (c, who) => {
    const it = byKey.get(c.ref);
    return h('div', { class: 'work-row claim-row' + (c.mine ? ' mine' : ''), tabindex: '0', role: 'button', title: it.rel || it.name,
      onclick: () => openInAssets(c.ref, who), onkeydown: (e) => { if (e.key === 'Enter') openInAssets(c.ref, who); } },
      c.mine ? null : h('span', { class: 'activity-who' }, c.by),
      h('span', { class: 'ellipsis' }, it.name),
      h('span', { class: 'muted nowrap' }, `until ${fmtWhen(c.until)}`),
      c.mine ? h('button', { class: 'btn small', onclick: (e) => { e.stopPropagation(); claimItems([it], 0); } }, 'Done') : null);
  };

  return [
    adoptBanner(),
    h('p', { class: 'muted', style: 'margin-top:0' }, `Design doc sections and assets assigned to ${me || 'you'}, and who on the team is working on what. `,
      h('button', { class: 'linklike', onclick: () => appSettingsDialog() }, 'Change your name')),
    h('div', { class: 'two-col' },
      h('div', null,
        mySectionsPanel(),
        h('div', { class: 'panel' }, h('h3', null, `Assets assigned to you (${open.length})`),
          open.length
            ? h('div', { class: 'work-list' + (due ? ' with-due' : '') }, open.map((it) => workRow(it, 'me')))
            : h('div', { class: 'muted' }, mineAll.length ? 'Everything assigned to you is approved or final.'
              : ['Nothing is assigned to you yet. On the Assets page, select assets and set "Assigned to", or click "Me". ',
                h('button', { class: 'linklike', onclick: () => { state.view = 'assets'; render(); } }, 'Go to Assets')]),
          !due && open.length ? h('div', { class: 'hint', style: 'margin-top:10px' }, 'Add a date field called "Due" in Project settings to sort this list by deadline.') : null,
          done.length ? h('details', { class: 'work-done' }, h('summary', null, `Approved or final (${done.length})`),
            h('div', { class: 'work-list' + (due ? ' with-due' : '') }, done.map((it) => workRow(it, 'me')))) : null)),
      h('div', null,
        h('div', { class: 'panel' }, h('h3', null, `You're working on (${myClaims.length})`),
          myClaims.length ? h('div', { class: 'work-list' }, myClaims.map((c) => claimRow(c, 'myclaims')))
            : h('div', { class: 'muted' }, 'Select an asset and click "I\'m working on this" to let the team know. It ends by itself after the time you pick.')),
        h('div', { class: 'panel' }, h('h3', null, 'Who\'s working on what'),
          teamClaims.length ? h('div', { class: 'work-list' }, teamClaims.map((c) => claimRow(c, 'claimed')))
            : h('div', { class: 'muted' }, state.storage && state.storage.storage.mode === 'shared' ? 'Nobody else is working on anything right now.'
              : 'Nobody else is working on anything. To see your team\'s work here, keep project data in a shared folder (App settings, Storage).')))),
  ];
}

function viewActivity() {
  if (!state.meta.activity.length) return h('div', { class: 'empty' }, 'No activity yet.');
  return h('div', null, state.meta.activity.map((a) => activityRow(a)));
}

function viewSettings() {
  const m = state.meta;
  const proj = state.projects.find((p) => p.id === state.pid);
  const name = h('input', { type: 'text', value: m.name });
  const engine = select(ENGINES.includes(m.engine) ? ENGINES : [...ENGINES, m.engine], m.engine);
  const desc = h('textarea', { value: m.description });
  const shared = state.storage && state.storage.storage.mode === 'shared';
  return h('div', { class: 'settings-cols' }, h('div', { class: 'settings-col' },
    h('div', { class: 'panel' },
      h('h3', null, 'Project details'),
      field('Name', name), field('Engine', engine), field('Description', desc),
      h('button', { class: 'btn primary', onclick: async () => {
        if (await applyMeta(api.projects.update(state.pid, { name: name.value, engine: engine.value, description: desc.value }))) {
          await refreshProjects();
          render();
          toast('Saved');
        }
      } }, 'Save')),
    fieldsPanel()),
  h('div', { class: 'settings-col' },
    conflictsPanel(),
    gddCopyPanel(),
    h('div', { class: 'panel' },
      h('h3', null, 'Storage'),
      h('dl', { class: 'kv' }, h('dt', null, 'Folder'), h('dd', { class: 'mono', style: 'word-break:break-all' }, proj ? proj.root : ''), h('dt', null, 'Project data'), h('dd', { class: 'mono' }, shared ? 'In the shared folder (App settings)' : '.vgbuilder/project.json')),
      h('div', { class: 'row', style: 'margin:8px 0' }, h('button', { class: 'btn', style: 'flex:none', title: 'Use after moving the project folder, or when its drive letter changes', onclick: () => chooseNewFolder(state.pid) }, 'Change folder…')),
      h('p', { class: 'muted' }, shared
        ? 'Notes, tags, licenses and tools are kept in the shared folder, so everyone using it sees the same data. Files themselves are never moved or changed.'
        : 'Notes, tags, licenses and tools are kept in the project folder, so they can be committed to version control and shared with the team. Files themselves are never moved or changed.')),
    h('div', { class: 'panel' },
      h('h3', null, 'Remove project'),
      h('p', { class: 'muted' }, 'Removes the project from this list. Files and the .vgbuilder folder stay on disk; add the folder again to restore everything.'),
      h('button', { class: 'btn danger', onclick: () => removeProject(state.pid) }, 'Remove from VG Builder'))));
}

// ---- conflict copies: kept when two places changed the same file
// state.conflicts[pid] = list from the main process (undefined = not loaded).
state.conflicts = {};
function loadConflicts(pid) {
  return api.conflicts.list(pid).then((list) => {
    state.conflicts[pid] = list;
    if (state.pid === pid && state.page === 'project' && state.view === 'settings') renderMain();
  }).catch(() => {});
}
function conflictsPanel() {
  const pid = state.pid;
  const list = state.conflicts[pid];
  if (list === undefined) loadConflicts(pid);
  if (!list || !list.length) {
    return h('div', { class: 'panel' }, h('h3', null, 'Conflict copies'),
      h('p', { class: 'muted', style: 'margin:0' }, list ? 'None. When a file is changed in two places at once, the version that lost is kept here.' : 'Checking…'));
  }
  return h('div', { class: 'panel conflicts' },
    h('h3', null, `Conflict copies (${list.length})`),
    h('p', { class: 'muted' }, 'A file was changed in two places at once, such as two PCs, or the app and an "Edit with VG Builder" window. The other version was kept here. Compare it with the current one, restore it, or delete it.'),
    list.map((c) => h('div', { class: 'conflict-row' },
      h('div', { class: 'conflict-what' },
        h('div', null, CONFLICT_LABELS[c.kind] || c.kind),
        h('div', { class: 'muted', title: c.name }, `From ${c.pc}, ${fmtWhen(c.at)}`)),
      h('button', { class: 'btn small', onclick: () => compareConflict(c) }, 'Compare…'),
      h('button', { class: 'btn small', title: 'Show in folder', onclick: () => guard(() => api.conflicts.reveal(pid, c.name)) }, 'Show'),
      h('button', { class: 'btn small danger', onclick: async () => {
        if (!(await confirmBox('Delete conflict copy', `Delete this copy of ${(CONFLICT_LABELS[c.kind] || '').toLowerCase()} from ${c.pc}? The current version isn't changed.`, 'Delete'))) return;
        if ((await guard(() => api.conflicts.delete(pid, c.name))) !== undefined) { toast('Conflict copy deleted'); loadConflicts(pid); }
      } }, 'Delete'))));
}
const CONFLICT_LABELS = { project: 'Project data (notes, tags, licenses)', gdd: 'The design doc', story: 'The story', achievements: 'The achievements list' };
async function compareConflict(c) {
  const pid = state.pid;
  const r = await guard(() => api.conflicts.compare(pid, c.name));
  if (!r) return;
  const col = (title, lines) => h('div', { class: 'compare-col' }, h('h4', null, title), h('ul', null, lines.map((l) => h('li', null, l))));
  const body = h('div', null,
    r.same ? h('p', null, 'This copy is the same as the current version, so you can delete it.') : null,
    h('div', { class: 'compare-cols' }, col(`This copy, from ${c.pc}`, r.copy), col('Current version', r.current)),
    r.changed && r.changed.length ? h('div', null, h('h4', null, 'Sections that differ'), h('ul', null, r.changed.slice(0, 30).map((l) => h('li', null, l))),
      r.changed.length > 30 ? h('p', { class: 'muted' }, `And ${r.changed.length - 30} more.`) : null) : null,
    h('p', { class: 'muted' }, 'Restoring makes this copy the current version. The current version is kept as a new conflict copy, so you can switch back.'));
  const go = await modal({ title: `Compare: ${CONFLICT_LABELS[c.kind] || c.kind}`, wide: true, body, actions: [
    { label: 'Close', value: null },
    { label: 'Restore this copy', primary: true, value: true }] });
  if (!go) return;
  if ((await guard(() => api.conflicts.restore(pid, c.name))) === undefined) return;
  toast(`Restored ${(CONFLICT_LABELS[c.kind] || 'the file').replace(/^The /, 'the ')} from ${c.pc}'s copy`);
  state.conflicts[pid] = undefined;
  await openProject(pid); // reloads the design doc, story and achievements too
  state.view = 'settings';
  render();
}

// ---- design doc: always-up-to-date Markdown copy
// state.gddCopy[pid] = status from the main process (undefined = not loaded yet).
state.gddCopy = {};
api.onGddCopyStatus((id, s) => {
  state.gddCopy[id] = s;
  updateGddStatus();
  if (state.pid === id && state.page === 'project' && state.view === 'settings') renderMain();
});

function gddCopyPanel() {
  const pid = state.pid;
  if (!(pid in state.gddCopy)) {
    state.gddCopy[pid] = null;
    api.gdd.copyStatus(pid).then((s) => {
      state.gddCopy[pid] = s;
      if (state.pid === pid && state.view === 'settings') renderMain();
    }).catch(() => {});
  }
  const c = state.gddCopy[pid];
  const choose = async () => {
    const r = await guard(() => api.gdd.copyChoose(pid));
    if (!r) return;
    if (r.foreign && !(await confirmBox('Replace this file?', `${r.path} already exists and wasn't made by VG Builder. Replace what's in it with the design doc?`, 'Replace'))) return;
    flushGdd();
    const st = await guard(() => api.gdd.copySet(pid));
    if (st === undefined) return;
    state.gddCopy[pid] = st;
    state.meta = await api.projects.get(pid);
    renderMain();
    toast(`The design doc is now copied to ${r.path.split(/[\\/]/).pop()} every time it's saved.`);
  };
  const where = c ? (c.scope === 'project'
    ? 'Inside the project folder, so this setting is kept with the project and teammates\' VG Builder keep the file updated too.'
    : 'Outside the project folder, so this setting applies on this PC only.') : '';
  return h('div', { class: 'panel' },
    h('h3', null, 'Design doc'),
    h('p', { class: 'muted', style: 'margin-top:0' }, 'Keep an always-up-to-date Markdown copy of the design doc in a file you choose, such as docs/GDD.md in the project or a note in your Obsidian vault. VG Builder rewrites it after every save. It works one way: changes made in that file aren\'t read back.'),
    c ? h('dl', { class: 'kv' },
      h('dt', null, 'File'), h('dd', { class: 'mono', title: c.abs }, c.display),
      h('dt', null, 'Updated'), h('dd', null, c.state === 'edited' ? `Paused${c.at ? ` (last written ${fmtDate(c.at)})` : ''}` : c.at ? fmtDate(c.at) : c.state === 'ok' ? 'Up to date' : 'Not yet: written on the next save')) : null,
    c ? h('p', { class: 'muted' }, where) : null,
    c && c.state === 'edited' ? h('div', { class: 'gdd-remote' },
      h('span', { style: 'flex:1' }, 'The file was changed outside VG Builder since it was last written, so updates are paused to keep those changes. Overwrite it with the design doc, or stop the copy.'),
      h('button', { class: 'btn small primary', onclick: async () => {
        const st = await guard(() => api.gdd.copyOverwrite(pid));
        if (st) { state.gddCopy[pid] = st; renderMain(); toast('Markdown copy updated.'); }
      } }, 'Overwrite')) : null,
    c && c.state === 'error' ? h('p', { class: 'pill bad', style: 'display:block;white-space:normal;padding:6px 10px' }, `Couldn't write the file: ${c.message}`) : null,
    h('div', { class: 'row', style: 'gap:8px;flex-wrap:wrap' },
      h('button', { class: 'btn', style: 'flex:none', onclick: choose }, c ? 'Change file…' : 'Choose file…'),
      c ? h('button', { class: 'btn', style: 'flex:none', onclick: () => guard(() => api.gdd.copyReveal(pid)) }, 'Show in folder') : null,
      c ? h('button', { class: 'btn danger', style: 'flex:none', onclick: async () => {
        if (!(await confirmBox('Stop the Markdown copy', `Stop updating ${c.display}? The file itself is left as it is.`, 'Stop'))) return;
        await guard(() => api.gdd.copyStop(pid));
        state.gddCopy[pid] = null;
        state.meta = await api.projects.get(pid);
        renderMain();
      } }, 'Stop copying') : null));
}

// A project whose folder can't be found: it may have moved (another drive,
// another folder) or its drive may just be disconnected.
function unavailableScreen(proj) {
  const found = h('div', { class: 'moved-found' });
  const choose = h('button', { class: 'btn primary', onclick: () => chooseNewFolder(proj.id) }, 'Choose new location…');
  const el = h('div', { class: 'empty moved' },
    h('h2', null, 'Project folder not found'),
    h('p', { class: 'mono' }, proj.root),
    h('p', { class: 'muted' }, 'If you moved or renamed the folder, or its drive letter changed, choose where it is now. Your notes, tags and history come with it. If the drive is just disconnected, reconnect it and click Try again.'),
    found,
    h('div', { class: 'moved-actions' },
      choose,
      h('button', { class: 'btn', onclick: async () => { await refreshProjects(); openProject(proj.id); } }, 'Try again'),
      h('button', { class: 'btn danger', onclick: () => removeProject(proj.id) }, 'Remove from list')));
  found.replaceChildren(h('p', { class: 'muted' }, 'Looking for it on your drives…'));
  api.projects.findMoved(proj.id).then((dirs) => {
    if (state.pid !== proj.id) return;
    if (!dirs || !dirs.length) return found.replaceChildren(h('p', { class: 'muted' }, 'It wasn\'t found nearby. Choose where it is now.'));
    choose.classList.remove('primary');
    found.replaceChildren(h('div', { class: 'panel' },
      dirs.length === 1
        ? h('p', null, 'Found it at ', h('span', { class: 'mono' }, dirs[0]), ', with this project\'s data.')
        : h('p', null, `Found ${dirs.length} folders with this project's data. Use the one you work in now:`),
      dirs.slice(0, 6).map((dir) => h('div', { class: 'moved-hit' },
        dirs.length > 1 ? h('span', { class: 'mono ellipsis' }, dir) : null,
        h('button', { class: 'btn' + (dirs.length === 1 ? ' primary' : ''), onclick: () => relocateProject(proj.id, dir) }, 'Use this folder')))));
  }).catch(() => found.replaceChildren());
  return el;
}

async function chooseNewFolder(id) {
  const dir = await guard(() => api.pickFolder());
  if (dir) await relocateProject(id, dir);
}

async function relocateProject(id, dir) {
  const check = await guard(() => api.projects.checkFolder(id, dir));
  if (!check) return;
  let allowEmpty = false;
  if (check.match === 'none') {
    const shared = state.storage && state.storage.storage.mode === 'shared';
    const msg = shared
      ? `${dir} has no VG Builder data of its own. This project's data is in the shared folder, so nothing is lost. Use this folder?`
      : `${dir} has no .vgbuilder folder, where this project's notes, tags and history are kept. If you moved the project without it, start fresh here, or restore from a backup in App settings. Use this folder anyway?`;
    if (!(await confirmBox('No project data in this folder', msg, 'Use this folder'))) return;
    allowEmpty = true;
  }
  const ok = await guard(() => api.projects.relocate(id, dir, { allowEmpty }));
  if (!ok) return;
  await refreshProjects();
  await openProject(id);
  toast(`Project folder is now ${dir}`);
}

async function removeProject(id) {
  const p = state.projects.find((x) => x.id === id);
  if (!(await confirmBox('Remove project', `Remove "${p ? p.name : 'project'}" from VG Builder? No files are deleted.`, 'Remove'))) return;
  await guard(() => api.projects.remove(id));
  await refreshProjects();
  state.pid = null;
  state.meta = null;
  state.view = 'overview';
  if (state.projects[0]) return openProject(state.projects[0].id);
  render();
}

async function addProjectDialog(preset) {
  let root = typeof preset === 'string' ? preset : '';
  const rootLabel = h('div', { class: 'mono ellipsis muted' }, root || 'No folder chosen');
  const name = h('input', { type: 'text', placeholder: 'Project name', value: root ? root.split(/[\\/]/).filter(Boolean).pop() : '' });
  const engine = select(ENGINES, '');
  const desc = h('textarea', { placeholder: 'Optional' });
  const shared = state.storage && state.storage.storage.mode === 'shared' ? (await guard(() => api.storage.sharedProjects())) || [] : [];
  const link = shared.length ? select({ '': 'No: a new project, or this folder\'s own data', ...Object.fromEntries(shared.map((p) => [p.id, p.name + (p.engine ? ` (${p.engine})` : '')])) }, '', { onchange: () => {
    for (const el of [name, engine, desc]) el.disabled = !!link.value;
  } }) : null;
  const pick = h('button', { class: 'btn', onclick: async () => {
    const p = await guard(() => api.pickFolder());
    if (!p) return;
    root = p;
    rootLabel.textContent = p;
    pick.dispatchEvent(new Event('input')); // clears a "choose the folder" error
    if (!name.value) name.value = p.split(/[\\/]/).filter(Boolean).pop();
  } }, 'Choose folder…');
  // Godot projects listed in GOLEM (GodotHub) that aren't VG Builder projects yet.
  const golemProjects = preset ? [] : (await api.projects.golemProjects().catch(() => [])) || [];
  const golemPicks = golemProjects.length ? h('div', { class: 'golem-picks' }, golemProjects.slice(0, 12).map((p) =>
    h('button', { type: 'button', class: 'btn small', title: p.path, onclick: (e) => {
      root = p.path;
      rootLabel.textContent = p.path;
      name.value = p.name;
      engine.value = 'Godot';
      pick.dispatchEvent(new Event('input'));
      for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
    } }, p.name, p.godotVersion ? h('span', { class: 'muted' }, ` ${p.godotVersion}`) : null))) : null;
  const body = h('div', null,
    field('Project folder', h('div', { class: 'row' }, h('div', { style: 'flex:3;min-width:0' }, rootLabel), h('div', { style: 'flex:none' }, pick))),
    golemPicks ? field('Or pick a project from GOLEM', golemPicks) : null,
    link ? field('Use a project from the shared folder?', link) : null,
    field('Name', name), field('Engine', engine), field('Description', desc),
    h('p', { class: 'muted' }, 'The engine and tools are detected automatically after the first scan. If the folder already contains VG Builder data, it is picked up.'));
  const r = await modal({ title: 'Add project', body, actions: [
    { label: 'Cancel', value: null },
    { label: 'Add project', primary: true, onClick: () => {
      if (!root) return fieldError(pick, 'Choose the project\'s folder.');
      return { root, name: name.value, engine: engine.value, description: desc.value, linkId: link && link.value ? link.value : undefined };
    } }] });
  if (!r) return;
  const id = await guard(() => api.projects.add(r));
  if (!id) return;
  await refreshProjects();
  state.view = 'overview';
  await openProject(id);
  // Offer tool detection for new projects.
  if (state.meta && !state.meta.tools.length && state.scan) {
    const found = await guard(() => api.tools.detect(id));
    if (found && found.length) {
      const engineHit = found.find((t) => t.category === 'Engine');
      if (engineHit && !state.meta.engine) {
        const known = ENGINES.find((e) => engineHit.name.toLowerCase().startsWith(e.toLowerCase().split(' ')[0]) && e);
        await applyMeta(api.projects.update(id, { engine: known || engineHit.name }));
        await refreshProjects();
        render();
      }
      await detectDialog(found, `VG Builder found these in ${state.meta.name}'s files. Untick anything that isn't used, then add the rest to the project's tools.`);
    }
  }
}

// ------------------------------------------------------- game design document
// state.gdd = { pid, loading, doc, sel, mode: 'edit'|'preview', dirty, savedAt, timer }
function toolsMarkdown() {
  const tools = state.meta.tools.slice().sort((a, b) => (a.category || '').localeCompare(b.category || '') || a.name.localeCompare(b.name));
  if (!tools.length) return '- (no tools tracked yet: add them on the Tools page)';
  return tools.map((t) => `- **${t.name}**${t.version ? ' ' + t.version : ''}${t.category ? ` (${t.category})` : ''}${t.usedFor ? `: ${t.usedFor}` : ''}`).join('\n');
}
function thirdPartyMarkdown() {
  const list = buildItems().filter((i) => i.kind !== 'missing' && THIRD_PARTY.has(itemMetaOf(i).origin));
  if (!list.length) return '- (no third-party assets recorded)';
  return list.map((i) => {
    const m = itemMetaOf(i);
    return `- ${i.name}${m.author ? ` by ${m.author}` : ''}${m.license ? ` (${m.license})` : ''}`;
  }).join('\n');
}

function gddFromTemplate(key) {
  const t = GDD_TEMPLATES[key];
  const engine = state.meta.engine ? `**Engine:** ${state.meta.engine}\n\n` : '';
  return {
    title: `${state.meta.name}: Game Design Document`,
    sections: t.sections.map(([title, body]) => ({ id: newId(), title, body: body.replace('__TOOLS__', `${engine}**Tools**\n${toolsMarkdown()}`) })),
  };
}

function gddMarkdown(doc) {
  const parts = [`# ${doc.title || 'Game Design Document'}`, ''];
  for (const s of doc.sections) parts.push(`## ${s.title || 'Untitled section'}`, '', s.body.trim(), '');
  return parts.join('\n');
}

async function loadGdd() {
  const pid = state.pid;
  // history: per-section undo/redo (Map sectionId -> {undo, redo, last, kind}).
  // remote: a newer version saved elsewhere that the user hasn't loaded yet.
  state.gdd = { pid, loading: true, doc: null, sel: null, mode: 'edit', dirty: false, savedAt: null, timer: null, history: new Map(), remote: null, dismissedHash: null };
  const doc = await guard(() => api.gdd.get(pid));
  if (!state.gdd || state.gdd.pid !== pid) return;
  state.gdd.loading = false;
  state.gdd.doc = doc || null;
  state.gdd.savedAt = doc ? doc.updatedAt : null;
  state.gdd.sel = doc && doc.sections[0] ? doc.sections[0].id : null;
  if (['design', 'mywork', 'overview'].includes(state.view)) renderMain(); // My work counts sections too
}

function gddSavedText() {
  const g = state.gdd;
  if (!g || !g.doc) return '';
  return g.saving ? 'Saving…' : g.remote ? 'Not saved: choose a version below' : g.dirty ? 'Unsaved changes' : g.savedAt ? `Saved ${new Date(g.savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
}
// Under the text: its length, and how the Markdown copy is doing.
function gddStatusText() {
  const g = state.gdd;
  if (!g || !g.doc) return '';
  const words = g.doc.sections.reduce((n, s) => n + (s.body.match(/\S+/g) || []).length, 0);
  const c = state.gddCopy[g.pid];
  const copy = !c ? ''
    : c.state === 'edited' ? ' · Markdown copy paused: the file was edited (see Project settings)'
      : c.state === 'error' ? ` · Markdown copy failed: ${c.message || 'see Project settings'}`
        : c.at ? ` · Copy: ${c.display.split(/[\\/]/).pop()} updated ${new Date(c.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ` · Copy: ${c.display.split(/[\\/]/).pop()}`;
  const tracked = g.doc.sections.filter((s) => s.status).length;
  const done = g.doc.sections.filter((s) => s.status === 'done').length;
  return `${words.toLocaleString()} words · ${g.doc.sections.length} sections${tracked ? ` (${done} done)` : ''}${copy}`;
}
function updateGddStatus() {
  const el = $('#gdd-status');
  if (el) el.textContent = gddStatusText();
  const saved = $('#gdd-saved');
  if (saved) saved.textContent = gddSavedText();
}

// Mark the document changed and save shortly after typing stops.
function gddChanged() {
  const g = state.gdd;
  if (g.remote && !g.dirty) setTimeout(gddDrawRemoteBanner); // its wording mentions unsaved changes
  g.dirty = true;
  updateGddStatus();
  clearTimeout(g.timer);
  // While "This file has been updated" waits for a choice, saving waits too.
  if (!g.remote) g.timer = setTimeout(flushGdd, 800);
}

// force: the user chose to keep their version over a newer one. Without it,
// saving over a newer version keeps that one and saves ours as a copy (e.g.
// switching tabs or closing while "This file has been updated" is showing).
function flushGdd(opts = {}) {
  const g = state.gdd;
  if (!g || !g.dirty || !g.doc) return;
  clearTimeout(g.timer);
  g.dirty = false;
  g.saving = true;
  updateGddStatus();
  const { pid, doc } = g;
  guard(() => api.gdd.save(pid, doc, { force: !!opts.force })).then((saved) => {
    g.saving = false;
    if (saved && saved.conflict) {
      // Someone else saved the doc meanwhile: show theirs (ours is kept as a copy).
      g.doc = { title: saved.title, sections: saved.sections };
      g.sel = g.doc.sections.some((s) => s.id === g.sel) ? g.sel : (g.doc.sections[0] || {}).id || null;
      g.savedAt = saved.updatedAt;
      g.history.clear();
      g.remote = null;
      if (state.gdd === g && state.view === 'design' && state.pid === pid) renderMain();
      return;
    }
    if (saved) g.savedAt = saved.updatedAt;
    else g.dirty = true; // keep it marked so the next change retries
    updateGddStatus();
  });
}

// ---- reload when another PC saves the doc (shared folder)
async function gddCheckRemote(opts = {}) {
  const g = state.gdd;
  if (!g || !g.doc || g.loading || g.saving || (!opts.anyView && state.view !== 'design') || state.page !== 'project' || g.pid !== state.pid) return;
  if (document.visibilityState !== 'visible') return;
  const r = await api.gdd.check(g.pid).catch(() => null);
  if (!r || !r.changed || state.gdd !== g || g.saving) return;
  const typing = $('.gdd-main') && $('.gdd-main').contains(document.activeElement);
  if (!g.dirty && !typing) return gddReload('The design doc was updated somewhere else.');
  if (r.hash === g.dismissedHash) return;
  clearTimeout(g.timer); // no autosave while the choice is waiting
  g.remote = { hash: r.hash };
  gddDrawRemoteBanner();
}

// ---- import from Obsidian
// Pick notes or a folder, see what will be imported, then add the sections
// after the existing ones or replace the doc. An Undo stays on the notice.
async function importObsidianDialog() {
  const g = state.gdd;
  if (!g) return;
  flushGdd();
  const kind = await modal({
    title: 'Import from Obsidian',
    body: h('div', null,
      h('p', { style: 'margin-top:0' }, 'Choose one note to split into sections at its headings, several notes to make one section each, or a vault (or a folder in it) to import every note.'),
      h('p', { class: 'muted' }, 'Links between notes become plain text, callouts become quotes, ==highlights== become bold, and %%comments%% and note properties are left out. Images and embedded notes become short placeholders, because the design doc stores text only. Your Obsidian files are only read, never changed.')),
    actions: [
      { label: 'Cancel', value: null },
      { label: 'Choose notes…', value: 'files' },
      { label: 'Choose a vault or folder…', value: 'folder', primary: true },
    ],
  });
  if (!kind) return;
  const r = await guard(() => api.gdd.importObsidian(kind));
  if (!r) return;
  if (!r.sections.length) return toast('Those notes have no text to import.', true);
  const hasDoc = !!(g.doc && g.doc.sections.length);
  const words = (t) => (t.match(/\S+/g) || []).length;
  const shown = r.sections.slice(0, 12);
  let mode = 'add';
  const modeBox = hasDoc ? h('div', { class: 'segmented', role: 'group', 'aria-label': 'Import into the design doc', style: 'margin:4px 0 12px' },
    [['add', 'Add after existing sections'], ['replace', 'Replace the design doc']].map(([v, label]) =>
      h('button', { type: 'button', 'aria-pressed': String(v === mode), onclick: (e) => {
        mode = v;
        for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
      } }, label))) : null;
  const ok = await modal({
    title: `Import ${r.sections.length} section${r.sections.length === 1 ? '' : 's'}`,
    wide: true,
    body: h('div', null,
      h('p', { style: 'margin-top:0' }, `From ${r.source}`, r.title ? `, titled "${r.title}"` : '', `: ${r.notes} note${r.notes === 1 ? '' : 's'} read.`),
      modeBox,
      h('ol', { class: 'import-list' }, shown.map((x) => h('li', null, h('span', null, x.title || 'Untitled section'), h('span', { class: 'muted' }, `${words(x.body)} words`)))),
      r.sections.length > shown.length ? h('p', { class: 'muted' }, `…and ${r.sections.length - shown.length} more.`) : null,
      r.warnings.length ? h('ul', { class: 'import-notes muted' }, r.warnings.map((w) => h('li', null, w))) : null),
    actions: [{ label: 'Cancel', value: false }, { label: 'Import', value: true, primary: true }],
  });
  if (!ok || state.gdd !== g) return;
  const before = g.doc ? JSON.parse(JSON.stringify(g.doc)) : null;
  const added = r.sections.map((x) => ({ id: newId(), title: x.title || 'Untitled section', body: x.body }));
  if (!hasDoc || mode === 'replace') {
    g.doc = { title: r.title || (g.doc && g.doc.title) || `${state.meta.name}: Game Design Document`, sections: added };
    g.history.clear();
  } else {
    g.doc.sections.push(...added);
    if (!g.doc.title && r.title) g.doc.title = r.title;
  }
  g.sel = added[0].id;
  g.mode = 'edit';
  gddChanged();
  renderMain();
  const msg = `Imported ${added.length} section${added.length === 1 ? '' : 's'} from Obsidian.`;
  if (!before) return toast(msg);
  toast(msg, false, 12000, { label: 'Undo', onClick: () => {
    if (state.gdd !== g) return;
    g.doc = before;
    g.sel = (before.sections[0] || {}).id || null;
    g.history.clear();
    gddChanged();
    if (state.view === 'design') renderMain();
    toast('Import undone.');
  } });
}

async function gddReload(message) {
  const g = state.gdd;
  const doc = await guard(() => api.gdd.get(g.pid));
  if (!doc || state.gdd !== g) return;
  clearTimeout(g.timer);
  g.doc = doc;
  g.dirty = false;
  g.savedAt = doc.updatedAt;
  g.history.clear();
  g.remote = null;
  g.sel = doc.sections.some((s) => s.id === g.sel) ? g.sel : (doc.sections[0] || {}).id || null;
  if (state.view === 'design' && state.pid === g.pid) renderMain();
  if (message) toast(message);
}

// Shown in place (no re-render) so the cursor stays where the user is typing.
function gddDrawRemoteBanner() {
  const box = $('#gdd-remote');
  if (box) box.replaceChildren(...[gddRemoteBanner()].filter(Boolean));
}
function gddRemoteBanner() {
  const g = state.gdd;
  if (!g || !g.remote) return null;
  const where = '(on another PC, by Claude, or in an "Edit with VG Builder" window)';
  return h('div', { class: 'gdd-remote', role: 'alert' },
    h('div', { style: 'flex:1' },
      h('strong', null, 'This file has been updated.'), ' ',
      g.dirty
        ? `A newer version of this design doc was saved ${where} while you were editing. Your changes here aren't saved yet.`
        : `A newer version of this design doc was saved ${where}.`),
    h('button', { class: 'btn small primary', title: 'Show the newer version. Your unsaved changes here are discarded.', onclick: () => gddReload('Showing the newer version.') }, 'Use newer version'),
    h('button', { class: 'btn small', title: 'Save the version in this window over the newer one.', onclick: () => {
      g.remote = null;
      g.dirty = true;
      gddDrawRemoteBanner();
      flushGdd({ force: true });
      toast('Kept your version.');
    } }, 'Keep my version'));
}

setInterval(gddCheckRemote, 15e3);
window.addEventListener('focus', () => setTimeout(gddCheckRemote, 300));

const openGdd = () => (state.gdd && state.gdd.pid === state.pid && !state.gdd.loading && state.gdd.doc ? state.gdd : null);
function designTabs() {
  const g = openGdd();
  if (!g) return null;
  const tab = (preview, label) => h('button', { class: 'tab' + ((g.mode === 'preview') === preview ? ' active' : ''), role: 'tab', 'aria-selected': String((g.mode === 'preview') === preview), onclick: () => {
    if (preview) flushGdd();
    g.mode = preview ? 'preview' : 'edit';
    renderMain();
  } }, label);
  return h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Design Doc' }, tab(false, 'Write'), tab(true, 'Preview'));
}
function designActions() {
  const g = openGdd();
  if (!g) return null;
  return [
    h('span', { class: 'muted page-status', id: 'gdd-saved', role: 'status' }, gddSavedText()),
    h('button', { class: 'btn', title: 'Import notes from Obsidian', onclick: () => importObsidianDialog() }, 'Import…'),
    exportButton(() => [
      { label: 'Design doc', hint: '.md', run: async () => {
        flushGdd();
        const p = await guard(() => api.saveFile(`${state.meta.name.replace(/[^\w-]+/g, '_')}_GDD.md`, gddMarkdown(g.doc)));
        if (p) savedToast(p);
      } },
      { label: 'Copy as Markdown', run: () => guard(() => api.copy(gddMarkdown(g.doc))).then(() => toast('Copied as Markdown')) },
    ]),
  ];
}

function viewDesign() {
  if (!state.gdd || state.gdd.pid !== state.pid) {
    loadGdd();
    return h('div', { class: 'empty' }, 'Loading…');
  }
  const g = state.gdd;
  if (g.loading) return h('div', { class: 'empty' }, 'Loading…');

  // No document yet: pick a template.
  if (!g.doc) {
    return h('div', { class: 'story-solo' }, h('div', { class: 'story-start wide' },
      h('h2', null, 'Start your design doc'),
      h('p', { class: 'muted' }, `Write down what ${state.meta.name} is: the pitch, mechanics, story, art direction and scope. It is saved inside the project folder (.vgbuilder/gdd.json) and can be exported as Markdown. Pick a starting point:`),
      h('div', { class: 'cards' }, Object.entries(GDD_TEMPLATES).map(([k, t]) =>
        h('button', { class: 'card quick-card', onclick: () => {
          g.doc = gddFromTemplate(k);
          g.sel = g.doc.sections[0].id;
          gddChanged();
          renderMain();
        } }, h('div', { style: 'font-weight:600;margin-bottom:4px' }, t.label), h('div', { class: 'lbl' }, t.desc), h('div', { class: 'lbl', style: 'margin-top:6px' }, plural(t.sections.length, 'section')))),
        h('button', { class: 'card quick-card', onclick: () => importObsidianDialog() },
          h('div', { style: 'font-weight:600;margin-bottom:4px' }, 'Import from Obsidian'),
          h('div', { class: 'lbl' }, 'Bring in a design doc you already wrote: one note, several notes, or a whole vault.'),
          h('div', { class: 'lbl', style: 'margin-top:6px' }, 'Markdown (.md)')))));
  }

  const doc = g.doc;
  const sec = doc.sections.find((s) => s.id === g.sel) || doc.sections[0];
  if (sec) g.sel = sec.id;
  const restructure = () => {
    gddChanged();
    renderMain();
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
  const outline = h('div', { class: 'gdd-outline' },
    h('div', { class: 'side-title' }, 'Sections', h('button', { class: 'btn small icon', title: 'Add section after the current one', onclick: addSection }, '+')),
    doc.sections.map((s, i) => h('div', { class: 'gdd-sec' + (s.id === g.sel ? ' active' : ''), 'data-sid': s.id, onclick: () => {
      flushGdd();
      g.sel = s.id;
      if (g.mode === 'preview') {
        const el = $(`[data-preview-sid="${CSS.escape(s.id)}"]`);
        if (el) return el.scrollIntoView({ behavior: 'smooth' });
      }
      renderMain();
    } },
      h('span', { class: 'gdd-sec-num' }, i + 1),
      h('span', { class: 'gdd-sec-title ellipsis' }, s.title || 'Untitled section'),
      s.status ? h('span', { class: `gdd-sec-status st-${s.status}`, title: SECTION_STATUS[s.status] }, SECTION_STATUS[s.status]) : null,
      s.assignee ? avatar(s.assignee) : null,
      h('span', { class: 'gdd-sec-tools' },
        h('button', { class: 'btn icon small', title: 'Move up', onclick: (e) => { e.stopPropagation(); move(i, -1); } }, '↑'),
        h('button', { class: 'btn icon small', title: 'Move down', onclick: (e) => { e.stopPropagation(); move(i, 1); } }, '↓')))));

  const titleInput = h('input', { type: 'text', class: 'gdd-doc-title', value: doc.title, placeholder: 'Document title', oninput: (e) => { doc.title = e.target.value; gddChanged(); } });
  let editor;
  if (g.mode === 'preview') {
    // The document title is already shown in the title field above.
    editor = h('div', { class: 'gdd-preview md' },
      doc.sections.map((s) => h('section', { 'data-preview-sid': s.id },
        h('h2', { title: 'Click to edit', style: 'cursor:pointer', onclick: () => { g.sel = s.id; g.mode = 'edit'; renderMain(); } }, s.title || 'Untitled section'),
        renderMarkdown(s.body))));
  } else if (!sec) {
    editor = h('div', { class: 'empty' }, h('button', { class: 'btn primary', onclick: addSection }, 'Add a section'));
  } else {
    const body = h('textarea', {
      class: 'gdd-body', spellcheck: 'true', 'data-sid': sec.id, value: sec.body,
      'aria-label': `Text of section ${sec.title || 'Untitled section'}`,
      placeholder: 'Write in plain text or Markdown: **bold**, *italic*, # headings, - lists, - [ ] checklists, | tables |\n\nCtrl+] / Ctrl+[ indent and outdent lines. Ctrl+Z / Ctrl+Y undo and redo.',
      oninput: (e) => { sec.body = e.target.value; gddChanged(); },
      onbeforeinput: (e) => {
        // Undo/Redo from the right-click menu.
        if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
          e.preventDefault();
          return gddUndoRedo(e.target, e.inputType === 'historyRedo');
        }
        const kind = /^delete/.test(e.inputType) ? 'delete' : /Paste|Drop|Cut|insertParagraph|insertLineBreak|Replacement/.test(e.inputType) ? 'force' : 'insert';
        gddRecord(e.target, kind);
      },
      // Tab is left alone so keyboard users can move on to the next control.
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
        h('input', { type: 'text', id: 'gdd-sec-title', class: 'gdd-sec-title-input', value: sec.title, placeholder: 'Section title', oninput: (e) => {
          sec.title = e.target.value;
          const label = $(`.gdd-sec[data-sid="${CSS.escape(sec.id)}"] .gdd-sec-title`);
          if (label) label.textContent = sec.title || 'Untitled section';
          gddChanged();
        } }),
        h('select', { style: 'flex:none;width:auto', value: '', onchange: (e) => {
          const v = e.target.value;
          e.target.value = '';
          const snippets = {
            tools: toolsMarkdown(),
            assets: thirdPartyMarkdown(),
            check: '- [ ] ',
            table: '| Column | Column |\n|---|---|\n|  |  |',
            heading: '### ',
            date: new Date().toLocaleDateString(),
          };
          if (v === 'achievements') {
            if (!achOf(state.pid) || !achOf(state.pid).data) return toast('The achievements are still loading. Try again in a moment.', true);
            return insertAtCursor(body, achievementsMarkdown());
          }
          if (v.startsWith('story-')) {
            const sd = storyOf(state.pid) && storyOf(state.pid).data;
            if (!sd) return toast('The story is still loading. Try again in a moment.', true);
            const md = { 'story-characters': () => storyEntriesMarkdown(sd, 'character'), 'story-locations': () => storyEntriesMarkdown(sd, 'location'), 'story-factions': () => storyEntriesMarkdown(sd, 'faction'), 'story-outline': () => storyOutlineMarkdown(sd), 'story-timeline': () => storyTimelineMarkdown(sd) }[v];
            if (md) insertAtCursor(body, md());
            return;
          }
          if (snippets[v] != null) insertAtCursor(body, snippets[v]);
        } },
          h('option', { value: '' }, 'Insert…'),
          h('option', { value: 'tools' }, 'Project tools list'),
          h('option', { value: 'assets' }, 'Third-party assets list'),
          h('option', { value: 'story-characters' }, 'Characters (Story)'),
          h('option', { value: 'story-locations' }, 'Locations (Story)'),
          h('option', { value: 'story-factions' }, 'Factions (Story)'),
          h('option', { value: 'story-outline' }, 'Plot outline (Story)'),
          h('option', { value: 'story-timeline' }, 'Timeline (Story)'),
          h('option', { value: 'achievements' }, 'Achievements list'),
          h('option', { value: 'check' }, 'Checklist item'),
          h('option', { value: 'table' }, 'Table'),
          h('option', { value: 'heading' }, 'Sub-heading'),
          h('option', { value: 'date' }, 'Today\'s date')),
        h('button', { class: 'btn small danger', style: 'flex:none', onclick: async () => {
          if (!(await confirmBox('Delete section', `Delete the section "${sec.title || 'Untitled section'}" and its text?`, 'Delete'))) return;
          const i = doc.sections.indexOf(sec);
          doc.sections.splice(i, 1);
          g.history.delete(sec.id);
          g.sel = (doc.sections[i] || doc.sections[i - 1] || {}).id || null;
          restructure();
        } }, 'Delete section')),
      sectionMetaRow(sec, () => { gddChanged(); renderMain(); }, people(), myName()),
      body);
  }

  return h('div', { class: 'gdd' },
    outline,
    h('div', { class: 'gdd-main' },
      titleInput,
      h('div', { id: 'gdd-remote' }, gddRemoteBanner()),
      editor,
      h('div', { class: 'muted gdd-status', id: 'gdd-status' }, gddStatusText())));
}

// Save the design doc if the window is closing mid-edit.
window.addEventListener('beforeunload', () => flushGdd());

// ---- drop a folder on the window to add it as a project
let dragDepth = 0;
const draggingFiles = (e) => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes('Files');
const endDrag = () => { dragDepth = 0; document.body.classList.remove('dropping'); };
document.addEventListener('dragenter', (e) => {
  if (!draggingFiles(e) || $('.modal-backdrop')) return;
  dragDepth++;
  document.body.classList.add('dropping');
});
document.addEventListener('dragleave', (e) => {
  if (!draggingFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) endDrag();
});
document.addEventListener('dragover', (e) => {
  if (!draggingFiles(e)) return;
  e.preventDefault(); // allow dropping (and never let the window navigate to the file)
  e.dataTransfer.dropEffect = $('.modal-backdrop') ? 'none' : 'copy';
});
document.addEventListener('drop', async (e) => {
  if (!draggingFiles(e)) return;
  e.preventDefault();
  endDrag();
  if ($('.modal-backdrop')) return;
  const file = e.dataTransfer.files[0];
  const p = file && api.pathForFile(file);
  if (!p) return;
  if (!(await api.isDir(p).catch(() => false))) return toast('Drop a folder to add it as a project, not a file.', true);
  const norm = (x) => x.replace(/[\\/]+$/, '').toLowerCase();
  const existing = state.projects.find((x) => norm(x.root) === norm(p));
  if (existing) {
    toast(`${existing.name} is already a project.`);
    return openProject(existing.id);
  }
  addProjectDialog(p);
});

// ---- resizable details pane
// Drag the handle on its left edge, or focus it and use the arrow keys
// (Shift for bigger steps, Home/End for narrowest/widest). Double-click or
// Enter resets it. The chosen width is remembered on this PC; a narrow window
// shrinks the pane but keeps the choice for when there's room again.
const DETAIL_DEFAULT = 348;
const DETAIL_MIN = 280;
const detailMax = () => Math.max(DETAIL_MIN, Math.min(760, window.innerWidth - 236 - 780)); // keep the tabs and asset list usable
let detailPreferred = Number(uiPref('detailWidth', DETAIL_DEFAULT)) || DETAIL_DEFAULT;
let detailWidth = DETAIL_DEFAULT;
function applyDetailWidth(w) {
  detailWidth = Math.round(Math.min(detailMax(), Math.max(DETAIL_MIN, w)));
  document.documentElement.style.setProperty('--detail-w', `${detailWidth}px`);
  const rz = $('#detail-resizer');
  if (rz) {
    rz.setAttribute('aria-valuenow', String(detailWidth));
    rz.setAttribute('aria-valuemin', String(DETAIL_MIN));
    rz.setAttribute('aria-valuemax', String(detailMax()));
  }
}
function chooseDetailWidth(w) {
  applyDetailWidth(w);
  detailPreferred = detailWidth;
  setUiPref('detailWidth', detailPreferred);
}
applyDetailWidth(detailPreferred);
window.addEventListener('resize', () => applyDetailWidth(detailPreferred));
(() => {
  const rz = $('#detail-resizer');
  if (!rz) return;
  rz.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { rz.setPointerCapture(e.pointerId); } catch { /* keeps working without capture */ }
    const startX = e.clientX;
    const startW = detailWidth;
    rz.classList.add('dragging');
    document.body.classList.add('resizing-detail');
    const move = (ev) => applyDetailWidth(startW + (startX - ev.clientX)); // handle is on the left: dragging left widens
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      rz.classList.remove('dragging');
      document.body.classList.remove('resizing-detail');
      chooseDetailWidth(detailWidth);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });
  rz.addEventListener('dblclick', () => chooseDetailWidth(DETAIL_DEFAULT));
  rz.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 64 : 16;
    const to = { ArrowLeft: detailWidth + step, ArrowRight: detailWidth - step, Home: DETAIL_MIN, End: detailMax(), Enter: DETAIL_DEFAULT }[e.key];
    if (to == null) return;
    e.preventDefault();
    e.stopPropagation();
    chooseDetailWidth(to);
  });
})();

// ----------------------------------------------------------------------- boot
document.addEventListener('keydown', (e) => {
  if ($('.modal-backdrop')) return;
  if (e.ctrlKey && e.key.toLowerCase() === 's') {
    e.preventDefault();
    flushGdd();
    flushStory();
    flushAchievements();
  } else if (e.ctrlKey && e.key.toLowerCase() === 'f' && state.pid && !['design', 'story', 'achievements'].includes(state.view)) {
    e.preventDefault();
    if (state.view !== 'assets') { state.view = 'assets'; render(); }
    $('#search') && $('#search').focus();
  } else if (e.ctrlKey && e.key.toLowerCase() === 'a' && state.view === 'assets' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
    e.preventDefault();
    state.selected = new Set(filteredItems().map((i) => i.key)); // every match, loaded or not
    render();
  } else if (e.key === 'Escape' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
    state.selected.clear();
    state.toolSel = null;
    render();
  } else if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'z' && state.page === 'project' && !['design', 'story', 'achievements'].includes(state.view) && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
    // Text fields keep their own undo; elsewhere Ctrl+Z undoes the last batch edit.
    e.preventDefault();
    undoBatch();
  } else if (e.ctrlKey && e.key === ',') {
    e.preventDefault();
    appSettingsDialog();
  } else if (e.key === 'F5') {
    e.preventDefault();
    rescan();
  } else if (e.key === '?' && !e.ctrlKey && !e.altKey && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
    e.preventDefault();
    shortcutsDialog();
  }
});

// Files changed on disk: rescan, but not while the user is typing.
let pendingRescan = null;
function onDiskChange(id) {
  if (id !== state.pid) return;
  clearTimeout(pendingRescan);
  if (isTyping() || $('.modal-backdrop')) {
    pendingRescan = setTimeout(() => onDiskChange(id), 2000);
    return;
  }
  rescan(true);
}
api.onProjectChanged(onDiskChange);
// Saved in an "Edit with VG Builder" window: check now rather than at the next poll.
// Changed by Claude or an "Edit with VG Builder" window: with nothing unsaved
// here, show the new version; otherwise offer the choice.
api.onGddExternal((id) => {
  const g = state.gdd;
  if (!g || g.pid !== id || g.loading) return;
  if (!g.dirty && !g.saving) return gddReload(state.view === 'design' ? 'The design doc was updated.' : null);
  gddCheckRemote({ anyView: true });
});
api.onDataExternal((kind, id) => {
  const x = kind === 'story' ? state.story : kind === 'achievements' ? state.ach : null;
  if (!x || x.pid !== id || x.loading) return;
  const inView = state.view === kind;
  if (!x.dirty && !x.saving) return kind === 'story' ? storyReload(inView ? 'The story was updated.' : null) : achReload(inView ? 'The achievements were updated.' : null);
  if (kind === 'story') storyCheckRemote({ anyView: true }); else achCheckRemote({ anyView: true });
});
api.onOpenProject((id) => state.projects.some((p) => p.id === id) && openProject(id));
api.onStorageStatus((s) => {
  state.storage = s;
  renderSidebar();
  if (appSettingsDialog.redraw) appSettingsDialog.redraw();
});
api.onStorageNotice((text) => {
  if (state.pid) state.conflicts[state.pid] = undefined; // a new copy may be listed
  toast(text, true, 15000, /conflict/i.test(text) && state.pid ? { label: 'Review', onClick: () => { state.page = 'project'; switchView('settings'); } } : undefined);
});
api.onUpdateStatus((s) => {
  const wasAvailable = state.update && state.update.available;
  state.update = s;
  renderSidebar();
  if (appSettingsDialog.redrawUpdates) appSettingsDialog.redrawUpdates();
  if (s.available && !wasAvailable && !s.installing) toast(`VG Builder ${s.latest.version} is available. Click "Update" at the bottom left.`, false, 8000);
});

(async function boot() {
  await guard(async () => {
    await refreshProjects();
    state.library = await api.tools.library();
    state.installed = await api.installed.get();
    state.appInfo = await api.appInfo();
    state.prefs = await api.prefs.get();
    state.storage = await api.storage.status();
    state.update = await api.update.status();
  });
  // First run (or a new PC): find installed engines in the background.
  if (!state.installed || !state.installed.at) scanInstalled();
  // Opened from an "Edit with VG Builder" window: start on that project.
  const start = state.appInfo && state.appInfo.startProject;
  if (start && state.projects.some((p) => p.id === start)) return openProject(start);
  if (state.projects[0]) return openProject(state.projects[0].id);
  render();
})();
