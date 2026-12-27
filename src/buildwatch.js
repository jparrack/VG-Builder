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
// A failed build is explained from UnrealBuildTool's own logs (%LOCALAPPDATA%/UnrealBuildTool), so it also
// works for a build that ran while nobody was looking.
// Written: Saved/BuildWatch/history-app.json, the times seen here.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const LOOK_MS = 2500; // between two looks at the running programs
const IDLE_MS = 15000; // stop looking when nobody has asked for this long
const QUIET_MS = 20000; // a game that has gone, and whose log is this old, has ended
const KEEP = 12; // times kept for each thing
const CLOSED = -1; // the exit code of a game that its script closed, as some tests never close it themselves
const LOG_MAX = 4 * 1024 * 1024; // read at most this much of a game's log, from the end

const BUILD_LOG = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'UnrealBuildTool', 'Log.txt');

// ---------------------------------------------------------------- reading
/** Text in UTF-8 or UTF-16. Windows PowerShell 5 writes UTF-16 with ">>" and Out-File, so a
 *  script's results file may be either. from: where in the file the bytes start. */
function decode(buf, from = 0) {
  const atStart = from === 0;
  if (atStart && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (atStart && buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  // No mark (or the middle of a file): mostly zero bytes in every other place means UTF-16LE.
  // A read from the middle may start halfway through a character: then the zeros are in the even places.
  const sample = buf.subarray(0, 4000);
  const zeros = [0, 0];
  for (let i = 0; i < sample.length; i++) if (sample[i] === 0) zeros[i % 2]++;
  if (sample.length >= 8 && Math.max(...zeros) > sample.length / 4) return buf.subarray(zeros[0] > zeros[1] ? 1 : 0).toString('utf16le');
  return buf.toString('utf8').replace(/^\uFEFF/, '');
}
function readPart(file, { head = 0, tail = 0 } = {}) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    const from = tail ? Math.max(0, size - tail) : 0;
    const buf = Buffer.alloc(head ? Math.min(head, size) : size - from);
    const n = fs.readSync(fd, buf, 0, buf.length, from);
    return decode(buf.subarray(0, n), from);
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

// ---------------------------------------------------------------- why a test failed
/** A log line without its time stamp and category: { text, cat, level }. */
function logLine(line) {
  const m = /^(?:\[[\d.:-]+\]\[\s*\d+\])?(?:(\w+): )?(?:(Display|Warning|Error|Fatal|Log): )?(.*)$/.exec(line.trimEnd());
  return { cat: m[1] || '', level: m[2] || '', text: m[3].trim() };
}
/** One check of a test: "XTest: PASS  what", "XTest: FAIL: what" or "XTest: what: ok / FAILED". */
function checkLine(line) {
  const m = /\b\w*Test: (?:(PASS|FAIL)(?:ED)?\b[:\s]+(.+)|(.+): (ok|FAILED))\s*$/.exec(line);
  if (!m) return null;
  return m[1] ? { ok: m[1] === 'PASS', what: m[2].trim() } : { ok: m[4] === 'ok', what: m[3].trim() };
}
/** What a game's log says about its test. at: the number of the line where it first went wrong, or -1. */
function readChecks(text) {
  const out = { fails: [], passes: 0, lastPass: '', done: false, crash: '', at: -1 };
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const c = checkLine(line);
    if (c && c.ok) { out.passes++; out.lastPass = c.what; return; }
    if (c) { if (!out.fails.includes(c.what)) out.fails.push(c.what); if (out.at < 0) out.at = i; return; }
    if (/\b\w*Test: done\b/.test(line)) out.done = true;
    if (out.crash) return;
    const bad = /(Assertion failed: .+?)(?: \[File:(.*?)\] \[Line: (\d+)\].*)?$|Fatal error: \[File:(.*?)\] \[Line: (\d+)\]/.exec(line.trimEnd());
    if (!bad) return;
    // A fatal error says what happened on the next line with any words.
    const said = bad[1] || lines.slice(i + 1, i + 6).map((l) => logLine(l).text).find((t) => t && !/^(Unhandled Exception|\[Callstack\]|===|Windows GetLastError)/.test(t)) || 'a fatal error';
    const file = bad[2] || bad[4];
    out.crash = said + (file ? ` (${file.split(/[\\/]/).pop()}, line ${bad[3] || bad[5]})` : '');
    if (out.at < 0) out.at = i;
  });
  return out;
}
/** In words, why a test didn't pass. r: { code, pass, fail, said } from the results, if any. c: from readChecks, or null without a log. */
function reasons(r, c) {
  const why = [];
  if (c && c.crash) why.push(`The game crashed: ${c.crash}`);
  why.push(...(c && c.fails.length ? c.fails : (r && r.said) || []));
  if (r && r.code === 124) {
    const last = c && c.lastPass ? `. The last check that passed: ${c.lastPass}` : c ? ', before any check was made' : '';
    why.push(`Stopped at its time limit${last}`);
  }
  if (!why.length && r) {
    if (r.fail) why.push(`${r.fail} check${r.fail === 1 ? '' : 's'} failed`);
    else if (r.code === CLOSED) why.push(`The game was closed before its test said that it was done${c && c.lastPass ? `. The last check that passed: ${c.lastPass}` : ''}`);
    else if (r.code) why.push(`The game closed with error code ${r.code}`);
    else if (!r.pass) why.push('It finished without making a single check');
  }
  if (!why.length && c && !c.done) why.push(`The game closed before the test was finished${c.lastPass ? `. The last check that passed: ${c.lastPass}` : ', before any check was made'}`);
  if (!c) why.push('Its log is gone, so there is no more to show');
  return why;
}
/** The game's own words around the place where it went wrong, without the engine's chatter. */
function excerpt(text, at) {
  const lines = text.split('\n');
  const end = at < 0 ? lines.length : at + 1;
  const own = (l) => { const p = logLine(l); return p.text && (p.cat === 'LogTemp' || /^(Error|Fatal|Warning)$/.test(p.level)) && !/^\[Callstack\].*UnknownFunction/.test(p.text); };
  // Logs are in universal time; show this PC's.
  const clock = (l) => { const m = /^\[(\d{4})\.(\d\d)\.(\d\d)-(\d\d)\.(\d\d)\.(\d\d)/.exec(l); return m ? `${new Date(Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6])).toTimeString().slice(0, 8)}  ` : ''; };
  const show = (l, i) => ({ text: clock(l) + logLine(l).text.slice(0, 400), bad: i === at || (checkLine(l) || { ok: true }).ok === false });
  const pick = (from, to) => { const out = []; for (let i = from; i < to; i++) if (own(lines[i])) out.push(show(lines[i], i)); return out; };
  return at < 0 ? pick(0, end).slice(-15) : [...pick(Math.max(0, at - 2000), end).slice(-13), ...pick(end, Math.min(lines.length, end + 500)).slice(0, 6)];
}
/** A test's state from its result and its log; either may be missing. The log knows better: a script may
 *  count the checks wrongly, or fail to write its results at all. 'none': it finished, but checks nothing. */
function verdict(r, c) {
  if (c && (c.crash || c.fails.length)) return 'fail';
  if (r && (r.fail || (r.code && !(r.code === CLOSED && c && c.done)))) return 'fail'; // closed after its test was done: the log decides
  if (c && c.passes && (c.done || r)) return 'pass';
  if (c && c.done) return 'none';
  return r && r.pass > 0 && r.fail === 0 ? 'pass' : 'fail';
}
const logArg = (cmd) => { const m = /"-abslog=([^"]+)"|-abslog=(?:"([^"]+)"|([^\s"]+))/i.exec(cmd); return m ? m[1] || m[2] || m[3] : ''; };

// ---------------------------------------------------------------- why a build failed
const baseName = (p) => p.trim().split(/[\\/]/).pop();
/** What usually causes an error, by its code. */
const HINTS = [
  [/^(C2065|C3861|C2653)$/, 'Often a typo, or a missing #include.'],
  [/^(C2143|C4430|C2146)$/, 'Often a missing semicolon, or a type that isn\'t known here. Look just above this line too.'],
  [/^C445[6-9]$/, 'Another variable already has this name. Rename this one.'],
  [/^C1083$/, 'The path may be wrong, or its module missing from Build.cs.'],
  [/^(LNK2019|LNK2001)$/, 'It\'s declared but not written anywhere, or its module is missing from Build.cs.'],
  [/^(LNK1104|LNK1168)$/, 'Is the editor or the game still open? Close it and build again.'],
  [/^(C1060|C1076|C3859|LNK1102)$/, 'The PC ran out of memory. Close other programs and build again.'],
];
const LIVE_CODING = /Unable to build while Live Coding is active/i;
/** One line of a build log as an error { file, line, col, code, text }, or null. */
function buildError(line) {
  const l = line.trimEnd();
  let m = /^\s*(.+?)\((\d+)(?:[,-](\d+))?[^)]*\)\s*:\s*(?:fatal )?error(?: ([A-Z]+\d+))?\s*:\s*(.+)$/i.exec(l); // compiler, C# rules, header tool
  if (m) return { file: m[1], line: +m[2], col: +(m[3] || 0), code: m[4] || '', text: m[5] };
  m = /^\s*([A-Za-z]:[^:]+|[^:\s][^:]*):(\d+):(\d+): (?:fatal )?error: (.+)$/.exec(l); // clang
  if (m) return { file: m[1], line: +m[2], col: +m[3], code: '', text: m[4] };
  m = /^\s*(?:(.+?)\s*:\s*)?(?:fatal |command line )?error ([A-Z]{1,4}\d{3,5})\s*:\s*(.+)$/i.exec(l); // linker and others
  if (m) return { file: m[1] && !/^(LINK|cl|c1xx|c1)$/i.test(m[1].trim()) ? m[1] : '', line: 0, col: 0, code: m[2], text: m[3] };
  if (LIVE_CODING.test(l)) return { file: '', line: 0, col: 0, code: '', text: 'Live Coding is on in the editor, so nothing else can build', hint: 'Close the editor and the game, or press Ctrl+Alt+F11 in the editor to build there.' };
  m = /^\s*(?:Unhandled exception: )?(?:\w+\.)*\w*Exception: (.+)$/.exec(l) || /^\s*ERROR: (.+)$/i.exec(l); // the build tool itself
  return m ? { file: '', line: 0, col: 0, code: '', text: m[1] } : null;
}
/** The compiler's words, a little easier to read. */
function sayError(e) {
  const text = e.text
    .replace(/ \[[^\]]+\.csproj[^\]]*\]$/, '')
    .replace(/ \(\?[^)\s]*\)/g, '') // the linker's coded names
    .replace(/\b(?:public|private|protected): |\b__cdecl |\b(?:virtual|static) (?=[\w: ]+\()/g, '')
    .replace(/^('[^']+'): (?=[a-z])/, '$1 ')
    .replace(/^('[^']+') undeclared identifier$/, '$1 isn\'t declared')
    .trim();
  const where = e.file ? `${baseName(e.file).replace(/\.obj$/i, '')}${e.line ? `, line ${e.line}` : ''}: ` : '';
  const hint = e.hint || (HINTS.find(([rx]) => rx.test(e.code)) || [])[1] || '';
  return { text: where + text, hint };
}
/** What UnrealBuildTool's log says: { ok, stopped, errors, files, seconds, progress }. ok is null until it has ended. */
function readBuild(log) {
  const lines = log.split(/\r?\n/);
  const result = (/^Result: (.+)$/m.exec(log) || [])[1] || '';
  const all = [];
  const seen = new Set();
  lines.forEach((l, i) => {
    const e = buildError(l);
    if (!e) return;
    const id = `${norm(e.file)}|${e.line}|${e.code}|${e.text}`; // a header's error comes back in every file that includes it
    if (seen.has(id)) return;
    seen.add(id);
    all.push({ ...e, at: i });
  });
  // Errors in made-up files and "2 unresolved externals" only follow from the others.
  const follows = (e) => /[\\/]Intermediate[\\/]|\.gen\.cpp$/i.test(e.file) || e.code === 'LNK1120';
  const errors = [...all.filter((e) => !follows(e)), ...all.filter(follows)];
  return {
    ok: result ? /^Succeeded/.test(result) : null, result, errors,
    files: new Set(errors.map((e) => norm(e.file)).filter(Boolean)).size,
    seconds: +(/Total execution time: ([\d.]+) seconds/.exec(log) || [])[1] || 0,
    progress: buildProgress(log),
  };
}
/** In words, why a build failed: [{ text, hint }]. */
function buildReasons(b) {
  if (b.ok) return [];
  if (b.errors.length) {
    const told = new Set(); // each tip once
    return b.errors.slice(0, 50).map(sayError).map((w) => (w.hint && told.has(w.hint) ? { ...w, hint: '' } : (told.add(w.hint), w)));
  }
  if (b.ok === null) return [{ text: 'It was stopped before it finished', hint: '' }];
  if (/ConflictingInstance/.test(b.result)) return [{ text: 'Another build was already running', hint: 'Wait for it to finish, then build again.' }];
  return [{ text: `It ended with "${b.result.replace(/^Failed \((.+)\)$/, '$1')}", without saying which error`, hint: 'The log may say more.' }];
}
/** The errors as the log has them, each with the line of code it's about. Paths inside root are shortened. */
function buildExcerpt(log, b, root = '') {
  const inside = norm(root).replace(/\/+$/, '') + '/';
  const short = (l) => (root && norm(l).startsWith(inside) ? l.slice(inside.length) : l);
  const lines = log.split(/\r?\n/);
  const out = [];
  for (const e of b.errors.slice(0, 12)) {
    if (out.length) out.push({ text: '', bad: false });
    out.push({ text: short(lines[e.at].trim()).slice(0, 600), bad: true });
    const more = [];
    for (let i = e.at + 1; i < lines.length && more.length < 5; i++) {
      if (!lines[i].trim() || /^\[\d+\/\d+\]|^Result:|^Trace |^Timeline|^\s+at \w+[.<]/.test(lines[i]) || /\): warning /.test(lines[i]) || buildError(lines[i])) break;
      more.push(lines[i]);
    }
    // The code and its ^ mark: without the indent, and only the part around the mark when it's long.
    const c = more.findIndex((l) => /^\s*\^[~\s]*$/.test(l));
    if (c > 0) {
      const spaces = (l) => l.replace(/\t/g, '    ');
      const [code, mark] = [spaces(more[c - 1]), spaces(more[c])];
      const from = Math.max(Math.min(code.search(/\S/), mark.indexOf('^')), mark.indexOf('^') - 70);
      more[c - 1] = '    ' + (from > code.search(/\S/) ? '…' : ' ') + code.slice(from, from + 140) + (code.length > from + 140 ? '…' : '');
      more[c] = '     ' + mark.slice(from);
    }
    out.push(...more.map((l) => ({ text: short(l).slice(0, 600), bad: false })));
  }
  if (out.length) return out;
  const end = lines.findIndex((l) => /^(Timeline|Result):/.test(l));
  return lines.slice(0, end < 0 ? lines.length : end).filter((l) => l.trim()).slice(-15).map((text) => ({ text: text.slice(0, 600), bad: false }));
}
const buildLogArg = (cmd) => { const m = /"-log=([^"]+)"|-log=(?:"([^"]+)"|([^\s"]+))/i.exec(cmd); return m ? m[1] || m[2] || m[3] : ''; };

// ---------------------------------------------------------------- what is running
const norm = (s) => String(s).replace(/\\/g, '/').toLowerCase();
/** The one thing that is running for the project now. procs: [{ id, name, start (ms), cmd }] */
function findWork(procs, root, names = {}) {
  const inside = norm(root).replace(/\/+$/, '') + '/';
  const mine = procs.filter((p) => p.cmd && norm(p.cmd).includes(inside));
  const work = (p, kind, key, title, what) => ({ id: p.id, start: p.start, kind, key, title, what, log: logArg(p.cmd) });
  // With a -Mode, UnrealBuildTool only answers a question, as it does whenever the engine starts: that is no build.
  const build = mine.find((p) => /UnrealBuildTool/i.test(p.cmd) && !/-Mode=/i.test(p.cmd));
  if (build) return { ...work(build, 'build', 'build', 'Building the game', 'Turning the latest code into the game'), log: buildLogArg(build.cmd) };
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
/** Lines "== <id> exit <code> | pass <n> fail <n>", one for each finished test; failed checks may follow it. */
function parseResults(text) {
  const done = {};
  let r = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*== (\S+) exit (-?\d+)(?:.*?pass (\d+) fail (\d+))?/.exec(line);
    if (m) r = done[m[1]] = { code: +m[2], pass: +(m[3] || 0), fail: m[4] === undefined ? null : +m[4], said: [] };
    else if (/^(==|--)/.test(line)) r = null;
    else if (r) { const c = checkLine(line); if (c && !c.ok) r.said.push(c.what); }
  }
  return done;
}
/** checks(id, r): what the test's log says, or null. running: log file (as norm() has it) -> when that game started. */
function queueRows(queue, results, now, names, checks = () => null, running = new Map(), logFor = () => '') {
  const repeated = new Set(queue.items.map((i) => i.replaces).filter(Boolean));
  let live = false;
  return queue.items.map((i) => {
    const row = { id: i.id, key: i.key, title: label(i.key, names).title + (i.replaces ? ', again' : ''), state: 'wait', seconds: 0, start: null, late: false };
    const r = results[i.id];
    const mine = running.get(logFor(i.id)); // its own game is running, perhaps next to another one
    const c = mine === undefined ? checks(i.id, r) : null;
    if (mine !== undefined) { row.state = 'now'; row.start = mine; }
    else if (r || c) {
      if (c) { row.start = c.start; row.seconds = c.seconds; }
      row.state = verdict(r, c);
      row.late = row.state === 'fail' && !!r && r.code === 124 && !r.fail && !(c && (c.crash || c.fails.length)); // stopped at its time limit
      if (row.state === 'fail') { row.why = reasons(r, c); if (repeated.has(i.id)) row.state = 'again'; }
    } else if (now && !live && now.key === i.key && !(now.log && running.size && queue.items.some((q) => running.has(logFor(q.id)) && norm(now.log) === logFor(q.id)))) {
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
    this.projects = new Map(); // root -> { last, lastSeen, finished }
    this.error = '';
    this.logs = new Map(); // log file -> { sig, checks }, so a log is read once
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
        const b = this.readBuildLog(was.log || this.buildLog, was.start - 2000);
        const at = b && b.progress;
        if (b && b.ok && at) { this.addTime(root, 'build', seconds); this.addTime(root, 'buildstep', seconds / at.of); }
        p.finished = { title: 'Build', ok: b ? !!b.ok : null, seconds };
      } else if (was.kind !== 'open') {
        const row = this.queue(root, null).rows.find((r) => r.key === was.key && r.state !== 'wait');
        // Its own log knows best; a row in the list may be about an earlier run.
        const c = was.kind === 'test' ? this.checks(was.log) : null;
        const ok = c && (c.crash || c.fails.length) ? false : c && c.done && c.passes ? true : row ? row.state === 'pass' : null;
        if (ok !== false) this.addTime(root, was.key, seconds);
        const why = ok === false ? (c && (c.crash || c.fails.length) ? reasons(null, c) : (row && row.why) || []) : [];
        p.finished = { title: was.title, ok, seconds, why, log: c ? was.log : '' };
      }
    }
    p.last = now;
    p.lastSeen = Date.now();
  }
  /** What a log says, or null when it isn't there. Only .log files are ever read or opened. */
  checks(file) {
    if (!file || !/\.log$/i.test(file)) return null;
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    const sig = `${st.mtimeMs}|${st.size}`;
    const had = this.logs.get(file);
    if (had && had.sig === sig) return had.checks;
    if (this.logs.size > 300) this.logs.clear();
    const checks = { ...readChecks(readPart(file, { tail: LOG_MAX })), ...logTimes(file), written: st.mtimeMs };
    this.logs.set(file, { sig, checks });
    return checks;
  }
  /** The log of a finished test. Unreal renames the last run's log to "<id>-backup-<time>.log" when it starts
   *  again, so the newest one may be about a later run than the results: take the last one written before them. */
  logOf(q, id, r) {
    if (!q.logs || /[\\/]/.test(id)) return '';
    const dir = path.join(q.logs, `u_${id}`);
    try {
      if (!r) { // no result written: the newest log, if it is from this run
        const file = path.join(dir, `${id}.log`);
        return fs.statSync(file).mtimeMs >= q.since ? file : '';
      }
      const until = fs.statSync(q.results).mtimeMs + 5000;
      const all = fs.readdirSync(dir).filter((f) => f === `${id}.log` || (f.startsWith(`${id}-backup-`) && f.endsWith('.log')))
        .map((f) => ({ file: path.join(dir, f), at: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.at - a.at);
      return (all.find((l) => l.at <= until) || { file: '' }).file;
    } catch { return ''; }
  }
  /** A build log, read once; null when it isn't there or was last written before `since`. */
  readBuildLog(file, since = 0) {
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    if (st.mtimeMs < since) return null;
    const sig = `${st.mtimeMs}|${st.size}`;
    const had = this.logs.get(file);
    if (had && had.sig === sig) return had.build;
    const text = readPart(file, { tail: LOG_MAX });
    const build = { ...readBuild(text), file, ended: st.mtimeMs, cmd: norm((/^Command line: (.+)$/m.exec(text) || [])[1] || '') };
    this.logs.set(file, { sig, build });
    return build;
  }
  /** The project's newest build, from the logs UnrealBuildTool keeps (Log.txt and about ten Log-backup-….txt). */
  lastBuild(root) {
    const dir = path.dirname(this.buildLog);
    const inside = norm(root).replace(/\/+$/, '') + '/';
    let files;
    try {
      files = fs.readdirSync(dir).filter((f) => f === path.basename(this.buildLog) || /^Log-backup-.*\.txt$/i.test(f))
        .map((f) => ({ f: path.join(dir, f), at: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.at - a.at);
    } catch { return null; }
    for (const { f } of files) {
      const b = this.readBuildLog(f);
      if (b && b.cmd.includes(inside) && !/-mode=/.test(b.cmd)) return b;
    }
    return null;
  }
  /** The last build, if it failed: what the page shows about it. */
  failedBuild(root) {
    const b = this.lastBuild(root);
    if (!b || b.ok || (b.ok === null && Date.now() - b.ended < QUIET_MS)) return null;
    const n = b.errors.length;
    return { stopped: b.ok === null && !n, ended: b.ended, seconds: b.seconds, errors: n, files: b.files, why: buildReasons(b) };
  }
  /** The log behind a row (its id) or behind the last finished test (''), with the lines where it went wrong. */
  details(root, id) {
    if (id === ':build') {
      const b = this.lastBuild(root);
      return b ? { file: b.file, lines: buildExcerpt(readPart(b.file, { tail: LOG_MAX }), b, root) } : { file: '', lines: [] };
    }
    const p = this.projects.get(root);
    const q = this.readQueue(root);
    const file = id ? (q && Array.isArray(q.items) && q.items.some((i) => i.id === id) ? this.logOf(q, id, this.results(q)[id]) : '') : (p && p.finished && p.finished.log) || '';
    const c = this.checks(file);
    return c ? { file, lines: excerpt(readPart(file, { tail: LOG_MAX }), c.at) } : { file: '', lines: [] };
  }
  /** queue.json, with its results and logs paths made absolute (relative ones are from its folder). */
  readQueue(root) {
    const file = path.join(this.dir(root), 'queue.json');
    const q = readJson(file);
    if (!q || typeof q !== 'object') return null;
    try { q.since = fs.statSync(file).mtimeMs; } catch { return null; }
    for (const k of ['results', 'logs']) if (typeof q[k] === 'string' && q[k] && !path.isAbsolute(q[k])) q[k] = path.resolve(this.dir(root), q[k]);
    return q;
  }
  results(q) { return q.results ? parseResults(readPart(q.results)) : {}; }
  queue(root, now) {
    const q = this.readQueue(root);
    if (!q || !Array.isArray(q.items)) return { rows: [] };
    const running = new Map();
    for (const g of this.procs || []) { const log = g.cmd && logArg(g.cmd); if (log) running.set(norm(log), g.start); }
    const logFor = (id) => (q.logs ? norm(path.join(q.logs, `u_${id}`, `${id}.log`)) : '');
    const checks = (id, r) => {
      const c = this.checks(this.logOf(q, id, r));
      // Without a result: over when the test says so, or when its log has gone quiet.
      return !c || r || c.done || Date.now() - c.written > QUIET_MS ? c : null;
    };
    const rows = queueRows(q, this.results(q), now, this.names(root), checks, running, logFor);
    const over = !rows.some((r) => r.state === 'wait' || r.state === 'now');
    if (over && Date.now() - q.since > 12 * 3600e3) return { rows: [] }; // yesterday's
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
    if (!this.projects.has(root)) { this.projects.set(root, { last: null, lastSeen: 0, finished: null }); if (this.procs) this.follow(root); }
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
      failed: now && now.kind === 'build' ? null : this.failedBuild(root),
    };
  }
}

module.exports = { decode, BuildWatch, testKey, label, findWork, usual, logTimes, buildProgress, parseResults, queueRows, buildError, sayError, readBuild, buildReasons, buildExcerpt, verdict, checkLine, readChecks, reasons, excerpt };
