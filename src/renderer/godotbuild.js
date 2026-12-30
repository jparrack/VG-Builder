'use strict';
// Build Watch in Godot projects: the game's exported builds, newest first.
// For the chosen one: what is in it, what changed since the build before it,
// whether saves on this PC still work with it, and what the game's logs say.
// src/godotbuild.js and src/savecheck.js do the reading. While the page is
// open it looks for new builds and newer saves every few seconds.
// Loaded before app.js; uses its globals only when called.

const GB_LOOK_MS = 5000;
const GB_SETTLED_MS = 4000; // a build younger than this may still be being written
const GB_TABS = [['inside', 'What\'s inside'], ['changes', 'Changes'], ['saves', 'Save check'], ['logs', 'Game logs']];

const isGodotProject = () => /godot/i.test((state.meta && state.meta.engine) || '');
/** Unreal projects watch builds being made; Godot ones look into the finished builds. */
const hasBuildWatch = () => isUnrealProject() || isGodotProject() || !!(state.scan && state.scan.files.some((f) => f.ext === '.pck'));

const gbNow = () => { const b = state.gb; return b && b.list ? b.list.builds.find((x) => x.key === b.sel) || null : null; };
const gbShowing = (b) => state.gb === b && state.pid === b.pid && state.page === 'project' && state.view === 'builds' && !!$('#gb');

/** Fetch something once, and draw when it is there. Kept under a name that changes when the build or save does. */
function gbGet(name, fetch) {
  const b = state.gb;
  if (!b.data.has(name)) {
    b.data.set(name, { loading: true });
    if (b.data.size > 60) b.data.delete(b.data.keys().next().value);
    fetch().then((value) => ({ value }), (e) => ({ error: e.message })).then((r) => {
      b.data.set(name, r);
      if (gbShowing(b)) gbDraw();
    });
  }
  return b.data.get(name);
}
const gbWait = (r, words) => (r.error ? h('div', { class: 'empty' }, h('p', null, r.error)) : h('div', { class: 'empty' }, h('p', { role: 'status' }, words)));

// ---- shared bits
const GB_MARK = { ok: ['pass', '✓', 'Fine'], info: ['info', 'i', 'Good to know'], warn: ['warn', '!', 'Worth checking'], bad: ['block', '✕', 'Problem'] };
/** One check: a mark, the words, a button, and a list that opens. */
function gbCheck({ level, text, note, items, more, action }) {
  const [cls, mark, word] = GB_MARK[level];
  const b = state.gb;
  const id = `${b.tab}|${text}`;
  return h('div', { class: `check-row gb-check ${cls}` },
    h('span', { class: 'check-mark', title: word, 'aria-label': word, role: 'img' }, mark),
    h('div', { class: 'check-text' }, text, note ? h('div', { class: 'muted gb-note' }, note) : null, gbItems(id, items, more)),
    action ? h('button', { class: 'btn small', 'data-gb': id, onclick: action.run }, action.label) : null);
}
function gbItems(id, items, more = 0, label = '') {
  if (!items || !items.length) return null;
  const b = state.gb;
  const total = items.length + more;
  return h('details', { class: 'gb-items', open: b.open.has(id), ontoggle: (e) => { if (e.currentTarget.open) b.open.add(id); else b.open.delete(id); } },
    h('summary', null, label || (total === 1 ? 'Show it' : `Show all ${total.toLocaleString()}`)),
    h('ul', null, items.map((x) => h('li', null, x)), more ? h('li', { class: 'muted' }, `and ${more.toLocaleString()} more`) : null));
}

// ---- what's inside
const gbFile = (p) => p.split('/').pop();
/** Is this sound's source already recorded, as a file of the project or as an external asset? */
function gbRecorded(audio) {
  const name = gbFile(audio.path);
  if (state.meta.external.some((x) => (x.notes || '').includes(name) || x.name === name)) return true;
  const file = gbProjectFile(audio);
  return !!(file && (state.meta.assets[file.rel] || {}).origin);
}
function gbProjectFile(audio) {
  const files = (state.scan && state.scan.files) || [];
  return files.find((f) => f.rel === audio.path) || files.find((f) => f.name === gbFile(audio.path)) || null;
}

async function gbCreditsDialog(list) {
  const rows = list.map((a) => ({ a, on: h('input', { type: 'checkbox', checked: true, 'aria-label': `Add ${gbFile(a.path)}` }), title: h('input', { type: 'text', value: a.source.title, 'aria-label': 'Title' }), author: h('input', { type: 'text', value: a.source.author, placeholder: 'Artist', 'aria-label': 'Artist' }) }));
  const lic = h('input', { type: 'text', list: 'dl-gb-lic', placeholder: 'Leave empty until you\'ve checked' });
  const find = (r) => (r.a.source.url ? r.a.source.url : r.a.source.site === 'Pixabay' ? `https://pixabay.com/music/search/${encodeURIComponent(r.title.value)}/` : null);
  const body = h('div', null,
    h('p', { class: 'muted', style: 'margin-top:0' }, 'The titles and artists are guessed from the file names, so check them before you release. Anything without a license stays on the Release check until you fill it in.'),
    h('table', { class: 'list gb-credits' }, h('thead', null, h('tr', null, ['', 'Title', 'Artist', 'From', ''].map((c) => h('th', null, c)))),
      h('tbody', null, rows.map((r) => h('tr', { title: r.a.path }, h('td', null, r.on), h('td', null, r.title), h('td', null, r.author), h('td', { class: 'nowrap' }, r.a.source.site),
        h('td', null, find(r) ? h('button', { type: 'button', class: 'linklike', onclick: () => guard(() => api.shell.url(find(r))) }, 'Find') : null))))),
    field('License for all of these', lic), datalist('dl-gb-lic', ['Pixabay Content License', ...LICENSE_SUGGESTIONS]));
  const picked = await modal({ title: `Add ${plural(list.length, 'sound')} to the credits`, wide: true, body, actions: [
    { label: 'Cancel', value: null },
    { label: 'Add to credits', primary: true, onClick: () => rows.filter((r) => r.on.checked) }] });
  if (!picked || !picked.length) return;
  const info = (r) => ({ origin: 'free', author: r.author.value.trim(), license: lic.value.trim(), sourceUrl: r.a.source.url || '' });
  const note = (r) => `File: ${gbFile(r.a.path)}${r.a.source.id ? `. ${r.a.source.site} number ${r.a.source.id}` : ''}`;
  const ours = picked.map((r) => [r, gbProjectFile(r.a)]);
  const outside = ours.filter(([, f]) => !f).map(([r]) => ({ name: r.title.value.trim() || gbFile(r.a.path), category: 'audio', notes: note(r), ...info(r) }));
  const pid = state.pid;
  const meta = await applyMeta((async () => {
    let m = null;
    for (const [r, f] of ours) if (f) m = await api.assets.update(pid, [f.rel], info(r));
    return outside.length ? api.external.add(pid, outside) : m;
  })());
  if (meta) toast(`Added ${plural(picked.length, 'sound')} to the credits`, false, 0, { label: 'Show credits', onClick: () => switchView('credits') });
}

function gbInside(build) {
  const r = gbGet(`inside|${build.key}|${build.stamp}`, () => api.builds.inspect(state.pid, build.key));
  if (!r.value) return gbWait(r, 'Reading the build…');
  const v = r.value;
  const found = v.audio.filter((a) => a.source);
  const todo = found.filter((a) => !gbRecorded(a));
  const sites = [...new Set(found.map((a) => a.source.site))].join(' and ');
  const tools = new Set(state.meta.tools.map((t) => t.name.toLowerCase().replace(/[^a-z0-9]/g, '')));
  const addons = v.addons.filter((a) => !tools.has(a.toLowerCase().replace(/[^a-z0-9]/g, '')));
  const checks = [
    todo.length ? { level: 'warn', text: `${plural(todo.length, 'sound looks', 'sounds look')} downloaded from ${sites}, with no source recorded`, note: 'Going by the file names.', items: todo.map((a) => a.path), action: { label: 'Add to credits…', run: () => gbCreditsDialog(todo) } }
      : found.length ? { level: 'ok', text: `The source of ${found.length === 1 ? 'the downloaded sound' : `all ${found.length} downloaded sounds`} is recorded` } : null,
    addons.length ? { level: 'warn', text: `${plural(addons.length, 'addon isn\'t', 'addons aren\'t')} on the Tools page: ${addons.join(', ')}`, note: 'Add it there to keep track of its license.', action: { label: 'Add to Tools', run: async () => {
      if (await applyMeta(api.tools.upsert(state.pid, addons.map((name) => ({ name, category: 'Plugin', source: 'detected', notes: `Found in the build ${build.name}` }))))) { state.library = await api.tools.library(); toast(`Added ${plural(addons.length, 'tool')}. Fill in the license on the Tools page.`); }
    } } } : v.addons.length ? { level: 'ok', text: `${v.addons.length === 1 ? 'Its addon is' : `All ${v.addons.length} addons are`} on the Tools page` } : null,
    v.credits.length ? { level: 'ok', text: 'It has credits or license files', items: v.credits } : { level: 'warn', text: 'No file is named like credits or a license', note: 'Fine if the game shows its credits in a menu.' },
    v.tests.length ? { level: 'warn', text: `${plural(v.tests.length, 'file is', 'files are')} named like test or placeholder content`, note: 'Some may be in use. The save check tells you which ones a save needs.', items: v.tests } : { level: 'ok', text: 'Nothing is named like test or placeholder content' },
    v.encrypted ? { level: 'info', text: `${plural(v.encrypted, 'file is', 'files are')} encrypted, so not everything could be read` } : null,
  ].filter(Boolean);
  const max = Math.max(1, ...v.types.map((t) => t.size));
  const share = (n) => { const p = (n / Math.max(1, v.types.reduce((a, t) => a + t.size, 0))) * 100; return p < 1 ? '<1%' : `${Math.round(p)}%`; };
  return [
    h('dl', { class: 'gb-facts' }, [
      ['Game', v.name || build.name], v.version || build.version ? ['Version', v.version || build.version] : null, ['Made with', `Godot ${v.engine}`],
      ['Size', fmtSize(v.size) + (v.exeSize ? ` and a ${fmtSize(v.exeSize)} program` : '')], ['Files', v.count.toLocaleString()],
      v.addons.length ? ['Addons', v.addons.join(', ')] : null, v.mainScene ? ['Starts with', v.mainScene] : null,
    ].filter(Boolean).map(([k, x]) => h('div', null, h('dt', null, k), h('dd', null, x)))),
    h('section', { class: 'panel' }, h('h3', null, 'Before you share it'), checks.map(gbCheck)),
    h('section', { class: 'panel' }, h('h3', null, 'What takes up the space'),
      v.types.map((t) => { const c = CATEGORIES[t.name] || CATEGORIES.other; return h('div', { class: 'bar-row gb-bar', title: plural(t.count, 'file') }, h('span', null, c.label), h('div', { class: 'bar' }, h('div', { style: `width:${(t.size / max) * 100}%;background:${c.color}` })), h('span', null, fmtSize(t.size)), h('span', null, share(t.size))); }),
      gbItems('biggest', v.biggest.map((f) => `${fmtSize(f.size)}  ${f.path}`), 0, `The ${v.biggest.length} biggest files`))];
}

// ---- changes
const gbSigned = (n) => (n < 0 ? `−${fmtSize(-n)}` : `+${fmtSize(n)}`);
function gbChanges(build) {
  const b = state.gb;
  const others = b.list.builds.filter((x) => x.key !== build.key);
  if (!others.length) return h('div', { class: 'empty' }, h('h2', null, 'Nothing to compare with yet'), h('p', null, 'This is the only build found. When there\'s another one, this shows what was added, removed and changed.'));
  if (!others.some((x) => x.key === b.other)) b.other = build.previous || others[0].key;
  const other = others.find((x) => x.key === b.other);
  const pick = select(Object.fromEntries(others.map((x) => [x.key, `${x.name} (${fmtWhen(x.at)})`])), other.key, { 'data-gb': 'other', 'aria-label': 'Compare with', onchange: (e) => { b.other = e.target.value; gbDraw(); } });
  const head = h('div', { class: 'gb-line' }, h('span', { class: 'muted' }, 'Since'), pick);
  const r = gbGet(`changes|${other.key}|${other.stamp}|${build.key}|${build.stamp}`, () => api.builds.compare(state.pid, other.key, build.key));
  if (!r.value) return [head, gbWait(r, 'Comparing the builds…')];
  const c = r.value;
  const part = (k, title, line) => (c[k].count ? h('section', { class: 'panel' }, h('h3', null, `${title} (${c[k].count.toLocaleString()})`),
    h('ul', { class: 'gb-files' }, c[k].items.slice(0, 12).map(line)), gbItems(`more-${k}`, c[k].items.slice(12).map((x) => `${x.from ? `${x.from} → ` : ''}${x.path}`), c[k].count - c[k].items.length)) : null);
  const row = (x, size) => h('li', null, h('span', { class: 'gb-path' }, x.from ? [h('span', { class: 'muted' }, `${x.from} → `), x.path] : x.path), h('span', { class: 'gb-size' }, size));
  const nothing = !['added', 'removed', 'changed', 'moved'].some((k) => c[k].count);
  return [head,
    h('p', { class: 'gb-sum' }, h('strong', null, nothing ? 'The contents are the same' : [['added', 'added'], ['removed', 'removed'], ['changed', 'changed'], ['moved', 'moved or renamed']].filter(([k]) => c[k].count).map(([k, w]) => `${c[k].count.toLocaleString()} ${w}`).join(', ')),
      h('span', { class: 'muted' }, ` · ${c.sizeAfter === c.sizeBefore ? `still ${fmtSize(c.sizeAfter)}` : `${fmtSize(c.sizeBefore)} → ${fmtSize(c.sizeAfter)} (${gbSigned(c.sizeAfter - c.sizeBefore)})`}${c.engineBefore !== c.engineAfter ? ` · Godot ${c.engineBefore} → ${c.engineAfter}` : ''}`)),
    part('removed', 'Removed', (x) => row(x, fmtSize(x.size))), part('moved', 'Moved or renamed', (x) => row(x, '')), part('added', 'Added', (x) => row(x, fmtSize(x.size))), part('changed', 'Changed', (x) => row(x, x.by ? gbSigned(x.by) : 'same size')),
    c.removed.count || c.moved.count ? h('p', { class: 'muted' }, 'Removed or renamed files can break older saves. ', h('button', { class: 'linklike', onclick: () => { b.tab = 'saves'; gbDraw(); } }, 'Check a save')) : null];
}

// ---- saves
const GB_VERDICT = { ok: ['ready', 'This save works with this build, as far as can be checked'], warn: ['', 'This save should work, but has something odd in it'], bad: ['blocked', 'This save is damaged'], build: ['blocked', 'This save may not work with this build'], unknown: ['', 'This save can\'t be checked'] };
function gbSaves(build) {
  const b = state.gb;
  const r = gbGet(`saves|${build.key}|${build.stamp}|${b.savesAt}`, () => api.builds.saves(state.pid, build.key).then((v) => (b.saves = v)));
  const v = r.value || (r.loading && b.saves); // a new look at the folder: keep showing the last one
  if (!v) return gbWait(r, 'Looking for saves…');
  const saves = [...b.picked, ...v.saves.filter((s) => !b.picked.some((p) => p.key === s.key))];
  const choose = h('button', { class: 'btn small', 'data-gb': 'pick', onclick: async () => {
    const s = await guard(() => api.builds.pickSave(state.pid));
    if (!s || state.gb !== b) return;
    b.picked = [s, ...b.picked.filter((p) => p.key !== s.key)];
    b.save = s.key;
    gbDraw();
  } }, 'Choose a save…');
  if (!saves.length) return h('div', { class: 'empty' }, h('h2', null, 'No saves found on this PC'), h('p', null, v.dir ? ['Looked in ', h('span', { class: 'mono' }, v.dir), '.'] : 'This build doesn\'t say where the game keeps its saves.'), choose);
  const s = saves.find((x) => x.key === b.save) || saves[0];
  const pick = select(Object.fromEntries(saves.map((x) => [x.key, `${x.name} (${fmtWhen(x.at)})`])), s.key, { 'data-gb': 'save', 'aria-label': 'Save', onchange: (e) => { b.save = e.target.value; gbDraw(); } });
  const head = h('div', { class: 'gb-line' }, h('span', { class: 'muted' }, 'Check'), pick, choose);
  const c = gbGet(`check|${build.key}|${build.stamp}|${s.key}|${s.at}|${s.size}`, () => api.builds.checkSave(state.pid, build.key, s.key));
  if (!c.value) return [head, gbWait(c, 'Checking the save…')];
  const x = c.value;
  const [cls, title] = GB_VERDICT[x.verdict];
  const copy = () => {
    const text = [`# Save check: ${s.name}`, '', `With ${build.name}. Saved ${new Date(s.at).toLocaleString()}.`, '', `**${title}.**`, '', ...x.facts.map(([k, n]) => `- ${k}: ${n}`), x.facts.length ? '' : null,
      ...x.checks.flatMap((k) => [`- ${{ ok: '[x]', info: 'Note:', warn: '[ ] Check:', bad: '[ ] Fix:' }[k.level]} ${k.text}`, ...(k.level === 'ok' ? [] : (k.items || []).map((i) => `  - ${i}`))])].filter((l) => l !== null).join('\n');
    guard(() => api.copy(text)).then(() => toast('Save check copied as Markdown'));
  };
  return [head,
    h('section', { class: `panel release-check gb-verdict ${cls}` },
      h('div', { class: 'gb-line' }, h('h3', null, title), h('button', { class: 'btn small', 'data-gb': 'copy', onclick: copy }, 'Copy report'), h('button', { class: 'btn small', 'data-gb': 'reveal-save', onclick: () => guard(() => api.builds.revealSave(state.pid, s.key)) }, 'Show in folder')),
      x.checks.map(gbCheck)),
    x.facts.length ? h('section', { class: 'panel' }, h('h3', null, 'In this save'), h('dl', { class: 'gb-facts' }, x.facts.map(([k, n]) => h('div', null, h('dt', null, k), h('dd', null, n))))) : null,
    h('p', { class: 'muted' }, 'Saves are only read, never changed. To see if a save survives an update, choose the newer build on the left.')];
}

// ---- logs
function gbLogs(build) {
  const b = state.gb;
  const r = gbGet(`logs|${build.key}|${build.stamp}|${b.logsAt}`, () => api.builds.logs(state.pid, build.key));
  if (!r.value) return gbWait(r, 'Reading the logs…');
  const v = r.value;
  if (!v.files.length) return h('div', { class: 'empty' }, h('h2', null, 'No logs on this PC'), h('p', null, 'Godot keeps a log each time the game is played here.'));
  const sum = (k) => v.files.reduce((n, f) => n + (f[k] || 0), 0);
  return [
    h('div', { class: 'gb-line' }, h('strong', null, sum('errors') + sum('warnings') ? `${plural(sum('errors'), 'error')} and ${plural(sum('warnings'), 'warning')} in the last ${plural(v.files.length, 'log')}` : `No errors in the last ${plural(v.files.length, 'log')}`),
      h('button', { class: 'btn small', 'data-gb': 'logs-again', onclick: () => { b.logsAt = Date.now(); gbDraw(); } }, 'Read again'),
      h('button', { class: 'btn small', 'data-gb': 'logs-open', onclick: () => guard(() => api.builds.openLogs(state.pid, build.key)) }, 'Open folder')),
    v.groups.length ? h('section', { class: 'panel' }, h('h3', null, 'What went wrong'), h('p', { class: 'muted gb-note' }, 'The same message with other numbers counts as one. # stands for a number.'),
      v.groups.map((g) => gbCheck({ level: g.level, text: g.text, note: `${g.count.toLocaleString()} ${g.count === 1 ? 'time' : 'times'}${v.files.length > 1 ? `, in ${plural(g.logs, 'log')}` : ''}${g.text !== g.example ? `. For example: ${g.example}` : ''}` }))) : null,
    h('section', { class: 'panel' }, h('h3', null, 'Each time it was played'), h('table', { class: 'list' }, h('thead', null, h('tr', null, ['Last written', 'Errors', 'Warnings', 'Size'].map((t) => h('th', null, t)))),
      h('tbody', null, v.files.map((f) => h('tr', { title: f.name }, h('td', null, fmtWhen(f.at)), h('td', null, f.errors.toLocaleString()), h('td', null, f.warnings.toLocaleString()), h('td', null, fmtSize(f.size))))))),
    h('p', { class: 'muted' }, 'Logs don\'t say which version was played, so older ones may be from an earlier build.')];
}

// ---- the page
async function gbAddDir() {
  const b = state.gb;
  const v = await guard(() => api.builds.addDir(b.pid));
  if (v && state.gb === b) gbTake(v, true);
}
/** A new list of builds: choose the newest if none is chosen, or if the newest one was. */
function gbTake(v, quiet) {
  const b = state.gb;
  const old = b.list;
  const fresh = old ? v.builds.filter((x) => !old.builds.some((o) => o.key === x.key && o.stamp === x.stamp)) : [];
  if (!quiet && fresh.some((x) => Date.now() - x.at < GB_SETTLED_MS)) return; // still being written: at the next look
  if (JSON.stringify(old) === JSON.stringify(v)) return;
  const newest = !old || !old.builds.length || b.sel === old.builds[0].key;
  b.list = v;
  if (newest || !gbNow()) b.sel = v.builds.length ? v.builds[0].key : null;
  if (gbShowing(b)) gbDraw();
  if (!quiet && fresh.length && gbShowing(b)) toast(fresh.length === 1 ? `New build: ${fresh[0].name}` : `${fresh.length} new builds`);
}

function gbSide() {
  const b = state.gb;
  const { builds, dirs } = b.list;
  return h('div', { class: 'gb-side' },
    h('div', { class: 'gb-list', role: 'group', 'aria-label': 'Builds' }, builds.map((x) => h('button', { type: 'button', class: 'gb-build', 'data-gb': `build-${x.key}`, 'aria-pressed': String(x.key === b.sel), title: x.file, onclick: () => { b.sel = x.key; b.other = null; gbDraw(); } },
      h('span', { class: 'gb-name' }, x.name), h('span', { class: 'muted' }, `${fmtWhen(x.at)} · ${fmtSize(x.size)}`)))),
    dirs.length ? h('div', { class: 'gb-dirs' }, h('div', { class: 'muted' }, 'Also looking in'), dirs.map((d) => h('div', { class: 'gb-dir' }, h('span', { class: 'mono ellipsis', title: d.dir }, d.dir), d.missing ? h('span', { class: 'pill warn' }, 'Not found') : null,
      h('button', { class: 'linklike', 'aria-label': `Stop looking in ${d.dir}`, onclick: async () => { const v = await guard(() => api.builds.removeDir(b.pid, d.dir)); if (v && state.gb === b) gbTake(v, true); } }, 'Remove')))) : null);
}

function gbDraw() {
  const box = $('#gb');
  const b = state.gb;
  if (!box || !b) return;
  if (!b.list) return box.replaceChildren(h('div', { class: 'empty' }, h('p', { role: 'status' }, b.error || 'Looking for builds…')));
  const focus = box.contains(document.activeElement) ? document.activeElement.dataset.gb : null;
  const build = gbNow();
  if (!build) {
    box.replaceChildren(h('div', { class: 'empty' }, h('h2', null, 'No exported builds found'),
      h('p', null, 'Export the game from Godot into this project\'s folder, or choose the folder your builds are in. New ones show up here by themselves. Zips need to be extracted first.'),
      h('button', { class: 'btn primary', onclick: gbAddDir }, 'Choose builds folder…')), b.list.dirs.length ? gbSide() : '');
    return;
  }
  const view = { inside: gbInside, changes: gbChanges, saves: gbSaves, logs: gbLogs }[b.tab](build);
  box.replaceChildren(h('div', { class: 'gb' }, gbSide(), h('div', { class: 'gb-main' },
    h('div', { class: 'gb-line gb-tabs' }, h('div', { class: 'segmented', role: 'group', 'aria-label': 'About this build' }, GB_TABS.map(([k, label]) => h('button', { type: 'button', 'data-gb': `tab-${k}`, 'aria-pressed': String(b.tab === k), onclick: () => { b.tab = k; if (k === 'logs') b.logsAt = Date.now(); gbDraw(); } }, label))),
      h('button', { class: 'btn small', 'data-gb': 'reveal', onclick: () => guard(() => api.builds.reveal(b.pid, build.key)) }, 'Show build in folder')),
    view)));
  if (focus) { const el = box.querySelector(`[data-gb="${CSS.escape(focus)}"]`); if (el) el.focus({ preventScroll: true }); }
}

function viewGodotBuilds() {
  const pid = state.pid;
  if (!state.gb || state.gb.pid !== pid) state.gb = { pid, list: null, error: '', sel: null, tab: 'inside', other: null, save: null, saves: null, picked: [], savesAt: 0, logsAt: 0, data: new Map(), open: new Set(), timer: null, asking: false };
  const b = state.gb;
  clearInterval(b.timer);
  const look = async () => {
    if (b.asking) return;
    b.asking = true;
    try { gbTake(await api.builds.list(pid)); } catch (e) { b.error = e.message; if (gbShowing(b)) gbDraw(); }
    // A newer save, while the saves are showing
    const build = gbNow();
    if (build && b.tab === 'saves' && b.saves && gbShowing(b)) {
      const v = await api.builds.saves(pid, build.key).catch(() => null);
      if (v && JSON.stringify(v) !== JSON.stringify(b.saves)) { b.saves = v; b.savesAt = Date.now(); gbDraw(); }
    }
    b.asking = false;
  };
  b.timer = setInterval(() => (gbShowing(b) ? (isTyping() ? null : look()) : clearInterval(b.timer)), GB_LOOK_MS);
  look();
  setTimeout(gbDraw);
  return h('div', { id: 'gb' }, h('div', { class: 'empty' }, h('p', null, 'Looking for builds…')));
}
