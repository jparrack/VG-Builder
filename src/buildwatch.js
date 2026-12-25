'use strict';
// Build Watch: what is being built or tested in an Unreal project, and how
// long it has left. It only watches: it finds the build or the game among the
// running programs and times it against earlier runs. It never starts or stops
// anything.
//
// Read from the project, all optional:
//   Tools/BuildWatch/tests.json    names of the tests: { "<flag>": ["Name", "What it checks"] },
//                                  where <flag> is the game's command-line switch (-<flag>)
//   Saved/BuildWatch/queue.json    tests that run one after another, written by whatever starts them:
//                                  { title, results: <file with a line "== <id> exit 0 | pass 3 fail 0" per finished test>,
//                                    logs: <folder with u_<id>/<id>.log>, items: [{ id, key, replaces?: <id of a run this one repeats> }] }
//   Saved/BuildWatch/history.json  times kept by the stand-alone Build Watch window
// Written: Saved/BuildWatch/history-app.json, the times seen here.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const LOOK_MS = 2500; // between two looks at the running programs
const IDLE_MS = 15000; // stop looking when nobody has asked for this long
const KEEP = 12; // times kept for each thing

const BUILD_LOG = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'UnrealBuildTool', 'Log.txt');

// ---------------------------------------------------------------- reading
function readPart(file, { head = 0, tail = 0 } = {}) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    const from = tail ? Math.max(0, size - tail) : 0;
    const buf = Buffer.alloc(head ? Math.min(head, size) : size - from);
    const n = fs.readSync(fd, buf, 0, buf.length, from);
    return buf.toString('utf8', 0, n).replace(/^\uFEFF/, '');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
function readJson(file) {
  try { return JSON.parse(readPart(file)); } catch { return null; }
}

// ---------------------------------------------------------------- names
/** A test's key: its flag, then the mission, checkpoint and variant it was started with. */
function testKey(cmd) {
  const flag = /\s-([a-z]+test)\b/.exec(cmd);
  if (!flag) return null;
  const key = [flag[1]];
  const mission = /[?]Mission=(\w+)/.exec(cmd);
  if (mission) key.push(mission[1]);
  if (/[?]Home=1/.test(cmd)) key.push('home');
  const cp = /MissionCheckpoint=(\d+)/.exec(cmd);
  if (cp) key.push(`cp${cp[1]}`);
  if (/\s-\w+blown\b/.test(cmd)) key.push('blown');
  return key.join('|');
}
const spaced = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
function label(key, names = {}) {
  const [flag, ...rest] = key.split('|');
  const known = Array.isArray(names[flag]) ? names[flag] : [spaced(flag.replace(/test$/, '')).replace(/^./, (c) => c.toUpperCase()) + ' test', ''];
  let [title, what] = known;
  const cp = rest.map((r) => /^cp(\d+)$/.exec(r)).find(Boolean);
  const mission = rest.find((r) => !/^(home|blown|cp\d+)$/.test(r));
  if (cp) { title += `, from checkpoint ${cp[1]}`; what = 'Carrying on from a saved checkpoint'; }
  else if (rest.includes('blown')) { title += ', when it goes wrong'; what = 'What happens when the alarm is raised too early'; }
  else if (/^(companion|life|side|wheel|pistol|guard|stealth)test$/.test(flag)) title += rest.includes('home') ? ', from home' : mission ? `, in ${spaced(mission)}` : ', in free roam';
  return { title, what: what || '' };
}

// ---------------------------------------------------------------- what is running
const norm = (s) => String(s).replace(/\\/g, '/').toLowerCase();
/** The one thing that is running for the project now. procs: [{ id, name, start (ms), cmd }] */
function findWork(procs, root, names = {}) {
  const inside = norm(root).replace(/\/+$/, '') + '/';
  const mine = procs.filter((p) => p.cmd && norm(p.cmd).includes(inside));
  const work = (p, kind, key, title, what) => ({ id: p.id, start: p.start, kind, key, title, what });
  // With a -Mode, UnrealBuildTool only answers a question, as it does whenever the engine starts: that is no build.
  const build = mine.find((p) => /UnrealBuildTool/i.test(p.cmd) && !/-Mode=/i.test(p.cmd));
  if (build) return work(build, 'build', 'build', 'Building the game', 'Turning the latest code into the game');
  const engine = mine.filter((p) => /^UnrealEditor/i.test(p.name) && /\.uproject/i.test(p.cmd));
  for (const p of engine) {
    const key = testKey(p.cmd);
    if (key) { const l = label(key, names); return work(p, 'test', key, l.title, l.what); }
  }
  const tool = engine.find((p) => /-run=\w+/i.test(p.cmd));
  if (tool) {
    const script = (/([\w-]+)\.py/i.exec(tool.cmd) || [])[1] || (/-run=(\w+)/i.exec(tool.cmd) || [])[1];
    return work(tool, 'tool', `asset|${script}`, 'Making game assets', `Running ${script}`);
  }
  if (engine[0]) {
    const game = /\s-game\b/i.test(engine[0].cmd);
    return work(engine[0], 'open', 'open', game ? 'The game is running' : 'Unreal Editor is open', 'No build can start until it is closed');
  }
  return null;
}

// ---------------------------------------------------------------- times
const middle = (list) => { const v = [...list].sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : 0; };
const short = (key) => key.split('|').some((p) => /^(cp\d+|blown)$/.test(p));
/** How long a thing usually takes, in seconds; 0 when it isn't known. */
function usual(history, key) {
  const own = (history[key] || []).slice(-5);
  if (own.length) return middle(own);
  const flag = key.split('|')[0];
  if (!/test$/.test(flag)) return 0;
  // Never run in just this form: the same test elsewhere, if it is as long.
  return middle(Object.keys(history).filter((k) => k.split('|')[0] === flag && short(k) === short(key) && history[k].length).map((k) => history[k].at(-1)));
}
/** Start (ms) and length (s) of a game's run, from the first and last time stamps in its log, which are in universal time. */
function logTimes(file) {
  const rx = /\[(\d{4})\.(\d\d)\.(\d\d)-(\d\d)\.(\d\d)\.(\d\d):\d+\]/g;
  const at = (m) => Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]);
  const first = [...readPart(file, { head: 60000 }).matchAll(rx)][0];
  const last = [...readPart(file, { tail: 20000 }).matchAll(rx)].at(-1);
  return first && last ? { start: at(first), seconds: (at(last) - at(first)) / 1000 } : { start: null, seconds: 0 };
}
/** How far a build has got: { step, of, file } from UnrealBuildTool's log. */
function buildProgress(log) {
  const m = [...log.matchAll(/\[(\d+)\/(\d+)\] \w+(?: \[[^\]]*\])? (\S+)/g)].at(-1);
  return m ? { step: +m[1], of: +m[2], file: m[3] } : null;
}

// ---------------------------------------------------------------- a run of tests
/** Lines "== <id> exit <code> | pass <n> fail <n>", one for each finished test. */
function parseResults(text) {
  const done = {};
  for (const m of text.matchAll(/^== (\S+) exit (\d+)(?:.*?pass (\d+) fail (\d+))?/gm)) done[m[1]] = { code: +m[2], pass: +(m[3] || 0), fail: m[4] === undefined ? null : +m[4] };
  return done;
}
function queueRows(queue, results, now, names, times = () => ({ start: null, seconds: 0 })) {
  const repeated = new Set(queue.items.map((i) => i.replaces).filter(Boolean));
  let live = false;
  return queue.items.map((i) => {
    const row = { id: i.id, key: i.key, title: label(i.key, names).title + (i.replaces ? ', again' : ''), state: 'wait', seconds: 0, start: null, late: false };
    const r = results[i.id];
    if (r) {
      Object.assign(row, times(i.id));
      const good = r.code === 0 && r.fail === 0 && r.pass > 0;
      row.late = r.code === 124 && r.fail === 0; // stopped at its time limit
      row.state = good ? 'pass' : repeated.has(i.id) ? 'again' : 'fail';
    } else if (now && !live && now.key === i.key) {
      row.state = 'now';
      row.start = now.start;
      live = true;
    }
    return row;
  });
}

// ---------------------------------------------------------------- the watcher
// One PowerShell stays open while someone looks, since starting one for every look is slow. It ends with this app.
const LOOK_SCRIPT = `
$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8
while (Get-Process -Id ${process.pid}) {
  $p = @(Get-CimInstance Win32_Process -Filter "Name like 'UnrealEditor%' or Name='dotnet.exe' or Name='UnrealBuildTool.exe'" | ForEach-Object { @{ id=$_.ProcessId; name=$_.Name; start=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(); cmd=$_.CommandLine } })
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject $p)); Start-Sleep -Milliseconds ${LOOK_MS}
}`;

class BuildWatch {
  constructor({ buildLog = BUILD_LOG } = {}) {
    this.buildLog = buildLog;
    this.procs = null;
    this.seenAt = 0;
    this.projects = new Map(); // root -> { last, lastSeen, finished, times }
    this.error = '';
  }

  start() {
    this.askedAt = Date.now();
    if (this.child) return;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(LOOK_SCRIPT, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    this.child = child;
    let text = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      text += d;
      const lines = text.split(/\r?\n/);
      text = lines.pop();
      for (const l of lines) this.look(l);
      if (Date.now() - this.askedAt > IDLE_MS) this.stop();
    });
    const ended = (why) => { if (this.child === child) { this.child = null; this.procs = null; this.error = why; } };
    child.on('error', (e) => ended(`Couldn't look at the running programs: ${e.message}`));
    child.on('exit', () => ended(''));
  }
  look(line) {
    try {
      this.procs = [].concat(JSON.parse(line));
      this.seenAt = Date.now();
      this.error = '';
      for (const root of this.projects.keys()) this.follow(root);
    } catch { /* half a line: the next look is a moment away */ }
  }
  stop() {
    const c = this.child;
    this.child = null;
    this.procs = null;
    for (const p of this.projects.values()) p.last = null; // what ends unseen isn't timed
    if (c) c.kill();
  }

  dir(root) { return path.join(root, 'Saved', 'BuildWatch'); }
  names(root) { return readJson(path.join(root, 'Tools', 'BuildWatch', 'tests.json')) || {}; }
  history(root) {
    const all = {};
    for (const f of ['history.json', 'history-app.json']) {
      for (const [k, v] of Object.entries(readJson(path.join(this.dir(root), f)) || {})) all[k] = (all[k] || []).concat(v).filter((n) => Number.isFinite(n));
    }
    return all;
  }
  addTime(root, key, seconds) {
    if (!(seconds >= 3)) return;
    const file = path.join(this.dir(root), 'history-app.json');
    const own = readJson(file) || {};
    own[key] = [].concat(own[key] || [], Math.round(seconds * 10) / 10).slice(-KEEP);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(own, null, 1));
      fs.renameSync(`${file}.tmp`, file);
    } catch { /* the times are only a help */ }
  }

  /** Notices what has just ended, and keeps how long it took. */
  follow(root) {
    const p = this.projects.get(root);
    const now = findWork(this.procs, root, this.names(root));
    const was = p.last;
    if (was && (!now || now.id !== was.id) && !this.procs.some((q) => q.id === was.id)) {
      const seconds = (p.lastSeen - was.start) / 1000;
      if (was.kind === 'build') {
        const log = readPart(this.buildLog, { tail: 40000 });
        const ok = /Result: Succeeded/.test(log);
        const at = buildProgress(log);
        if (ok && at) { this.addTime(root, 'build', seconds); this.addTime(root, 'buildstep', seconds / at.of); }
        p.finished = { title: 'Build', ok, seconds };
      } else if (was.kind !== 'open') {
        const row = this.queue(root, null).rows.find((r) => r.key === was.key && r.state !== 'wait');
        if (!row || row.state === 'pass') this.addTime(root, was.key, seconds);
        p.finished = { title: was.title, ok: row ? row.state === 'pass' : null, seconds };
      }
    }
    p.last = now;
    p.lastSeen = Date.now();
  }
  queue(root, now) {
    const file = path.join(this.dir(root), 'queue.json');
    const q = readJson(file);
    if (!q || !Array.isArray(q.items)) return { rows: [] };
    const p = this.projects.get(root);
    const results = q.results ? parseResults(readPart(q.results)) : {};
    const times = (id) => {
      const k = `${q.results}|${id}`;
      if (!p.times.has(k)) p.times.set(k, q.logs ? logTimes(path.join(q.logs, `u_${id}`, `${id}.log`)) : { start: null, seconds: 0 });
      return p.times.get(k);
    };
    const rows = queueRows(q, results, now, this.names(root), times);
    const over = !rows.some((r) => r.state === 'wait' || r.state === 'now');
    if (over && Date.now() - fs.statSync(file).mtimeMs > 12 * 3600e3) return { rows: [] }; // yesterday's
    return { title: q.title || 'Tests', rows };
  }
  expected(now, history) {
    const known = usual(history, now.key);
    if (now.kind !== 'build') return known;
    let at = null;
    try { if (fs.statSync(this.buildLog).mtimeMs >= now.start - 2000) at = buildProgress(readPart(this.buildLog, { tail: 40000 })); } catch { /* no log yet */ }
    if (!at) return known;
    now.what = `Step ${at.step} of ${at.of} finished: ${at.file}`;
    const each = usual(history, 'buildstep');
    if (!each) return known;
    const sofar = (Date.now() - now.start) / 1000;
    return sofar + Math.max(3, (at.of - at.step) * (0.5 * each + (0.5 * sofar) / at.step));
  }
  /** Code files saved since the game was last built, or null when that can't be told. */
  changed(root) {
    const bin = path.join(root, 'Binaries', 'Win64');
    let built = 0;
    try { for (const f of fs.readdirSync(bin)) if (/^UnrealEditor-.*\.dll$/i.test(f)) built = Math.max(built, fs.statSync(path.join(bin, f)).mtimeMs); } catch { return null; }
    if (!built) return null;
    let n = 0;
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.(cpp|h)$/i.test(e.name) && fs.statSync(f).mtimeMs > built) n++; } };
    try { walk(path.join(root, 'Source')); } catch { return null; }
    return n;
  }

  /** Everything the page shows. Times are in ms since 1970 (start) and seconds (the rest). */
  get(root) {
    if (process.platform !== 'win32') return { ready: true, error: 'Build Watch works on Windows only.', now: null, rows: [] };
    if (!this.projects.has(root)) { this.projects.set(root, { last: null, lastSeen: 0, finished: null, times: new Map() }); if (this.procs) this.follow(root); }
    this.start();
    if (!this.procs) return { ready: !!this.error, error: this.error, now: null, rows: [] };
    const p = this.projects.get(root);
    const history = this.history(root);
    const now = p.last && { ...p.last };
    const q = this.queue(root, now);
    return {
      ready: true, error: this.error, now, expected: now ? this.expected(now, history) : 0,
      title: q.title, rows: q.rows.map((r) => ({ ...r, usual: usual(history, r.key) })),
      build: usual(history, 'build'), changed: now ? null : this.changed(root), finished: p.finished,
    };
  }
}

module.exports = { BuildWatch, testKey, label, findWork, usual, logTimes, buildProgress, parseResults, queueRows };
