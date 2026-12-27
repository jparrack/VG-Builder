'use strict';
// Build Watch tab (Unreal projects): what is being built or tested, how long
// it has left, and how the tests that run one after another are getting on.
// src/buildwatch.js does the watching, and only while this tab is open.
// Loaded before app.js; uses its globals only when called.

const bwClock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
function bwTime(s) {
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${String(s % 60).padStart(2, '0')} s` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
function bwAbout(s) {
  if (s < 50) return `about ${Math.max(5, Math.ceil(s / 5) * 5)} seconds`;
  const m = Math.max(1, Math.round(s / 60));
  return m === 1 ? 'about a minute' : `about ${m} minutes`;
}
const isUnrealProject = () => /unreal/i.test((state.meta && state.meta.engine) || '');

/** All the words on the page. The clocks move on between two looks. */
function bwTexts(v, at = Date.now()) {
  const t = { title: 'Nothing is running', what: '', clock: '', left: '', bar: null, unsure: false, head: '', all: '', last: '' };
  let left = 0;
  const n = v.now;
  if (n) {
    const s = (at - n.start) / 1000;
    Object.assign(t, { title: n.title, what: n.what, clock: `Started ${bwClock(n.start)}, running for ${bwTime(s)}` });
    if (n.kind !== 'open') {
      if (!v.expected) { t.left = 'No earlier run to go by'; t.unsure = true; t.bar = 0; }
      else if (s > v.expected * 1.05) { t.left = `Longer than usual (${bwTime(v.expected)})`; t.bar = 1; }
      else { left = Math.max(0, v.expected - s); t.left = `${bwAbout(left)} left`; t.bar = s / v.expected; }
    }
  } else {
    if (v.changed != null) t.what = v.changed ? `${v.changed} code file${v.changed === 1 ? '' : 's'} changed since the last build` : 'The game is up to date with the code';
    if (v.build) t.left = `A build usually takes ${bwAbout(v.build)}`;
  }
  if (v.rows.length) {
    const count = (s) => v.rows.filter((r) => r.state === s).length;
    const bad = count('fail'), good = count('pass'), none = count('none'), wait = v.rows.filter((r) => r.state === 'wait'), live = count('now') > 0;
    t.head = `${v.title}: ${good + bad + none} of ${v.rows.length - count('again')} done${bad ? `, ${bad} failed` : none ? ', none failed' : good ? ', all passed' : ''}`;
    const took = v.rows.map((r) => r.seconds).filter(Boolean).sort((a, b) => a - b);
    const guess = took.length ? took[Math.floor(took.length / 2)] : 120;
    const sum = left + wait.reduce((a, r) => a + (r.usual || guess), 0);
    const first = v.rows.map((r) => r.start).filter(Boolean).sort((a, b) => a - b)[0];
    t.all = [first ? `Started ${bwClock(first)}.` : '', live ? `All finished in ${bwAbout(sum)}, at ${bwClock(at + sum * 1000)}` : wait.length ? `${wait.length} still to run` : ''].filter(Boolean).join(' ');
  }
  const f = v.finished;
  if (f) t.last = `Last finished: ${f.title}, ${f.ok === false ? 'failed after' : 'took'} ${bwTime(f.seconds)}`;
  return t;
}

const BW_LOOK = {
  pass: ['✓', 'Passed'], none: ['–', 'Finished, but it checks nothing'], fail: ['✗', 'Failed'], again: ['↻', 'Run again below'], now: ['▶', 'Running'], wait: ['○', 'Waiting'],
};
function bwRow(r) {
  const [mark, word] = BW_LOOK[r.state];
  const time = r.state === 'again' ? (r.late ? 'out of time, run again' : 'failed, run again') : r.late ? 'ran out of time' : r.state === 'fail' ? 'failed' : r.state === 'none' ? `${bwTime(r.seconds)}, checks nothing` : r.seconds ? bwTime(r.seconds) : r.usual ? `usually ${bwTime(r.usual)}` : '';
  return h('li', { class: `bw-row ${r.state}`, 'data-test': r.id }, h('span', { class: 'bw-mark', title: word, 'aria-label': word }, mark), h('span', { class: 'bw-start', title: 'Time started' }, r.start ? bwClock(r.start) : ''), h('span', { class: 'bw-name' }, r.title), h('span', { class: 'bw-time' }, time), bwWhy(r.id, r.title, r.why));
}

/** Why a test or build failed, and on request the log lines about it. id '': the last finished test; ':build': the last build.
 *  why: words, or { text, hint }. */
function bwWhy(id, title, why) {
  if (!why || !why.length) return null;
  const b = state.bw;
  const open = b.open === id;
  const d = open ? b.details : null;
  const find = () => document.querySelector(`[data-why="${CSS.escape(id)}"]`);
  const redraw = (focus) => { b.drawn = b.drawnLast = b.drawnFailed = null; bwDraw(); if (focus && find()) find().focus(); };
  const toggle = async () => {
    b.open = open ? null : id;
    b.details = null;
    redraw(true);
    if (open) return;
    const got = await guard(() => api.buildwatch.details(b.pid, id));
    if (state.bw !== b || b.open !== id) return;
    b.details = got || { file: '', lines: [] };
    redraw(document.activeElement === find());
  };
  const build = id === ':build';
  const say = (w) => (typeof w === 'string' ? { text: w, hint: '' } : w);
  const few = build ? 3 : 1; // shown without opening the details
  const more = why.length - few;
  const copy = () => {
    const text = [`${title}: failed`, ...why.map((w) => `- ${say(w).text}`), ...(d.lines.length ? ['', ...d.lines.map((l) => (l.bad ? '> ' : '  ') + l.text)] : []), ...(d.file ? ['', d.file] : [])].join('\n');
    guard(() => api.copy(text)).then(() => toast('Copied'));
  };
  return h('div', { class: 'bw-why' },
    h('ul', null, (open ? why : why.slice(0, few)).map(say).map((w) => h('li', null, w.text, w.hint ? h('div', { class: 'muted bw-hint' }, w.hint) : null))),
    h('button', { class: 'linklike', 'data-why': id, 'aria-expanded': String(open), onclick: toggle }, open ? 'Hide details' : more > 0 ? `Show details and ${more} more` : 'Show details'),
    d ? h('div', { class: 'bw-log' },
      d.lines.length ? [h('p', { class: 'muted' }, build ? 'From the build log:' : 'From the game\'s log, around where it went wrong:'), h('pre', null, d.lines.map((l) => h('span', { class: l.bad ? 'bad' : '' }, l.text + '\n')))] : h('p', { class: 'muted' }, 'There are no log lines to show.'),
      h('div', { class: 'actions' },
        d.file ? h('button', { class: 'btn small', onclick: () => guard(() => api.buildwatch.openLog(b.pid, id)) }, 'Open log') : null,
        d.file ? h('button', { class: 'btn small', onclick: () => guard(() => api.buildwatch.openLog(b.pid, id, true)) }, 'Show in folder') : null,
        h('button', { class: 'btn small', onclick: copy }, 'Copy'))) : null);
}

function bwDraw() {
  const box = $('#bw');
  const b = state.bw;
  if (!box || !b || !b.data) return;
  const v = b.data;
  if (v.error || !v.ready) return box.replaceChildren(h('div', { class: 'empty' }, h('p', null, v.error || 'Looking at what is running…')));
  const t = bwTexts(v);
  const rows = JSON.stringify(v.rows);
  if (!$('#bw-now', box)) {
    // Wide windows: what's running now on the left (it stays in view), the run of tests on the right.
    box.replaceChildren(
      h('div', { class: 'bw-side' },
        h('section', { class: 'bw-now', id: 'bw-now' }, h('h2', { id: 'bw-title' }), h('p', { class: 'muted', id: 'bw-what' }),
          h('div', { class: 'bar bw-bar', id: 'bw-bar' }, h('div')), h('div', { class: 'bw-line' }, h('span', { class: 'muted', id: 'bw-clock' }), h('strong', { id: 'bw-left' }))),
        h('section', { class: 'bw-failed', id: 'bw-failed' }),
        h('p', { class: 'muted', id: 'bw-last' }), h('div', { class: 'bw-last-why', id: 'bw-last-why' })),
      h('section', { class: 'bw-main', id: 'bw-run' }, h('h3', { id: 'bw-head' }),
        h('div', { class: 'bw-strip', id: 'bw-strip', role: 'img' }), h('div', { class: 'bw-key', id: 'bw-key' }),
        h('p', { class: 'bw-all', id: 'bw-all' }), h('ul', { class: 'bw-list', id: 'bw-list' })));
    b.drawn = '';
    b.drawnFailed = null;
  }
  for (const k of ['title', 'what', 'clock', 'left', 'head', 'all', 'last']) { const el = $(`#bw-${k}`, box); if (el.textContent !== t[k]) el.textContent = t[k]; }
  $('#bw-bar', box).hidden = t.bar == null;
  $('#bw-bar', box).classList.toggle('unsure', t.unsure);
  $('#bw-bar > div', box).style.width = t.unsure ? '' : `${Math.min(100, (t.bar || 0) * 100)}%`;
  $('#bw-run', box).hidden = !v.rows.length;
  box.classList.toggle('has-run', v.rows.length > 0);
  if (b.drawn !== rows) {
    b.drawn = rows;
    $('#bw-list', box).replaceChildren(...v.rows.map(bwRow));
    // One block per test, in run order: the whole run at a glance. A block jumps to its row.
    const n = (st) => v.rows.filter((r) => r.state === st).length;
    $('#bw-key', box).replaceChildren(...[['pass', 'passed'], ['none', 'finished, no checks'], ['fail', 'failed'], ['again', 'to run again'], ['now', 'running'], ['wait', 'waiting']]
      .filter(([st]) => n(st)).map(([st, word]) => h('span', null, h('i', { class: `bw-seg ${st}`, 'aria-hidden': 'true' }), `${n(st)} ${word}`)));
    const strip = $('#bw-strip', box);
    strip.setAttribute('aria-label', t.head);
    strip.replaceChildren(...v.rows.map((r) => h('button', { type: 'button', class: `bw-seg ${r.state}`, title: `${r.title}: ${BW_LOOK[r.state][1]}`, tabindex: '-1', onclick: () => {
      const row = box.querySelector(`.bw-row[data-test="${CSS.escape(r.id)}"]`);
      if (row) { row.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash'); }
    } })));
  }
  // The last build, if it failed: it stays until a build works.
  const x = v.failed;
  const failed = JSON.stringify(x || null);
  if (b.drawnFailed !== failed) {
    b.drawnFailed = failed;
    const box2 = $('#bw-failed', box);
    box2.hidden = !x;
    box2.replaceChildren(...(x ? [
      h('h3', null, x.stopped ? 'The last build was stopped' : 'The last build failed'),
      h('p', { class: 'muted' }, [`${fmtWhen(x.ended)}${x.seconds ? `, after ${bwTime(x.seconds)}` : ''}`, x.errors ? `${plural(x.errors, 'error')}${x.files > 1 ? ` in ${x.files} files` : ''}` : ''].filter(Boolean).join(' · ')),
      bwWhy(':build', 'Build', x.why)] : []));
  }
  // The last finished test's reasons, unless the list above already gives them.
  const f = v.finished;
  const why = f && f.why && !v.rows.some((r) => r.why && r.why[0] === f.why[0]) ? f.why : [];
  const last = JSON.stringify([f && f.title, why]);
  if (b.drawnLast !== last) { b.drawnLast = last; $('#bw-last-why', box).replaceChildren(...[bwWhy('', f ? f.title : '', why)].filter(Boolean)); }
}

function viewBuildWatch() {
  const pid = state.pid;
  if (!state.bw || state.bw.pid !== pid) state.bw = { pid, data: null, drawn: '', drawnLast: null, open: null, details: null, timer: null, beat: 0, asking: false };
  const b = state.bw;
  clearInterval(b.timer);
  const showing = () => state.bw === b && state.pid === pid && state.page === 'project' && state.view === 'builds';
  const ask = async () => {
    if (b.asking) return;
    b.asking = true;
    try { b.data = await api.buildwatch.get(pid); } catch (e) { b.data = { error: e.message, rows: [] }; }
    b.asking = false;
    if (showing()) bwDraw();
  };
  b.timer = setInterval(() => {
    if (!showing()) return clearInterval(b.timer);
    if (b.beat++ % 2 === 0 || !b.data || !b.data.ready) ask(); else bwDraw();
  }, 1000);
  ask();
  setTimeout(bwDraw);
  return h('div', { class: 'bw', id: 'bw' }, h('div', { class: 'empty' }, h('p', null, 'Looking at what is running…')));
}
