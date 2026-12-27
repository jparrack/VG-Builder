'use strict';
// Build Watch: reading programs, logs and test runs, against made-up ones.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { decode, BuildWatch, testKey, label, findWork, usual, logTimes, buildProgress, parseResults, queueRows, buildError, sayError, readBuild, buildReasons, buildExcerpt, verdict, checkLine, readChecks, reasons, excerpt } = require('../src/buildwatch');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vgb-bw-'));
const root = path.join(tmp, 'My Game');
const w = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); };
const uproject = `"${root.replace(/\\/g, '/')}/MyGame.uproject"`;
const names = { operatest: ['Opening Night', 'The whole mission'], lifetest: ['Street life', 'People'] };

// Names
assert.equal(testKey(`UnrealEditor.exe ${uproject} /Map?Mission=Opera?MissionCheckpoint=3 -game -operatest -operaresume`), 'operatest|Opera|cp3');
assert.equal(testKey(`UnrealEditor.exe ${uproject} /Map?Home=1?Mission=Hill -game -lifetest`), 'lifetest|Hill|home');
assert.equal(testKey(`UnrealEditor.exe ${uproject} -game`), null);
assert.equal(label('operatest|Opera|cp3', names).title, 'Opening Night, from checkpoint 3');
assert.equal(label('operatest|Opera|blown', names).title, 'Opening Night, when it goes wrong');
assert.equal(label('lifetest|NightWork', names).title, 'Street life, in Night Work');
assert.equal(label('lifetest', names).title, 'Street life, in free roam');
assert.equal(label('racetest').title, 'Race test', 'a test without a name still gets one');

// What is running
const ubt = 'dotnet.exe "E:\\UE\\UnrealBuildTool.dll" MyGameEditor Win64 Development';
const game = { id: 2, name: 'UnrealEditor.exe', start: 5, cmd: `UnrealEditor.exe ${uproject} /Map?Mission=Opera -game -operatest` };
const build = { id: 1, name: 'dotnet.exe', start: 5, cmd: `${ubt} "-Project=${root}\\MyGame.uproject"` };
assert.equal(findWork([build], root).kind, 'build', 'either kind of slash');
assert.equal(findWork([{ ...build, cmd: `${build.cmd} -Mode=ValidatePlatforms` }, game], root, names).title, 'Opening Night', 'a question to the build tool is no build');
assert.equal(findWork([game], path.join(tmp, 'My')), null, "another project's game");
assert.equal(findWork([{ ...game, cmd: `UnrealEditor.exe ${uproject}` }], root).title, 'Unreal Editor is open');
assert.equal(findWork([{ ...game, cmd: `UnrealEditor.exe ${uproject} -game` }], root).title, 'The game is running');
assert.equal(findWork([{ ...game, cmd: `UnrealEditor-Cmd.exe ${uproject} -run=pythonscript -script=C:/x/import_hat.py` }], root).what, 'Running import_hat');
assert.equal(findWork([], root), null);

// Times
assert.equal(usual({ build: [900, 10, 20, 30, 40, 50] }, 'build'), 30, 'the middle one of the last five');
assert.equal(usual({ 'lifetest|A': [100], 'lifetest|A|cp2': [9] }, 'lifetest|B'), 100, 'the same test elsewhere, but not a short one');
assert.equal(usual({}, 'build'), 0);
w(path.join(tmp, 'g.log'), '\ufeffLog file open\n[2026.12.25-17.39.23:222][  0]Log: a\n[2026.12.25-17.40.55:051][ 86]Log: b\n');
assert.deepEqual(logTimes(path.join(tmp, 'g.log')), { start: Date.UTC(2026, 11, 25, 17, 39, 23), seconds: 92 });
assert.deepEqual(logTimes(path.join(tmp, 'none.log')), { start: null, seconds: 0 });
assert.deepEqual(buildProgress('[1/4] Compile [x64] A.cpp\n[2/4] Link [x64] B.lib\n'), { step: 2, of: 4, file: 'B.lib' });
assert.equal(buildProgress('nothing yet'), null);

// A run of tests
const results = parseResults('== a exit 0 | pass 3 fail 0 | done\n== b exit 124 | pass 10 fail 0 | done\n== c exit 0 | pass 5 fail 2 | done\nXX: FAIL: this\n== d exit 0\n');
const items = [['a', 'operatest'], ['b', 'garetest'], ['c', 'lifetest'], ['d', 'sidetest'], ['e', 'operatest|Opera'], ['f', 'operatest|Opera']].map(([id, key]) => ({ id, key })).concat({ id: 'b2', key: 'garetest', replaces: 'b' });
const rows = queueRows({ items }, results, { key: 'operatest|Opera', start: 7 }, names);
assert.deepEqual(rows.map((r) => r.state), ['pass', 'again', 'fail', 'fail', 'now', 'wait', 'wait'], 'a result without any check is no pass');
assert.equal(rows[1].late, true);
assert.equal(rows[4].start, 7);
assert.match(rows[6].title, /, again$/);

// A game closed by its script (exit -1): its log says whether the test was done
{
  const r = parseResults('== m exit -1 | pass 0 fail 0 | (closed by the runner)\n== x exit -1073741819 | pass 2 fail 0\n');
  assert.deepEqual([r.m.code, r.x.code], [-1, -1073741819], 'negative exit codes are read');
  const c = (o) => ({ crash: '', fails: [], passes: 0, lastPass: '', done: false, ...o });
  assert.equal(verdict(r.m, c({ done: true })), 'none', 'closed after a test that checks nothing was done');
  assert.equal(verdict(r.m, c({ done: true, passes: 2 })), 'pass');
  assert.equal(verdict(r.m, c({ done: true, passes: 2, fails: ['the door'] })), 'fail');
  assert.equal(verdict(r.m, c({ passes: 2 })), 'fail', 'closed before it was done');
  assert.equal(verdict(r.x, c({ done: true, passes: 2 })), 'fail', 'a crash code is no such closing');
  assert.deepEqual(reasons(r.m, c({})), ['The game was closed before its test said that it was done']);
}
// Why a test failed
assert.deepEqual(results.c.said, [], 'only a test\'s own check lines count');
const stamp = (s) => `[2026.12.25-20.38.${s}:012][  6]`;
assert.deepEqual(checkLine(`${stamp('01')}LogTemp: Display: OperaTest: FAIL  the briefing hangs a uniform`), { ok: false, what: 'the briefing hangs a uniform' });
assert.deepEqual(checkLine('LogTemp: Display: SideTest: FAIL: The Delivery begins\r'), { ok: false, what: 'The Delivery begins' });
assert.deepEqual(checkLine('LogTemp: Display: BarPeopleTest: they sit down: FAILED'), { ok: false, what: 'they sit down' });
assert.deepEqual(checkLine('LogTemp: Display: BarPeopleTest: they sit down: ok'), { ok: true, what: 'they sit down' });
assert.equal(checkLine('LogTemp: Display: OperaTest: done, 1 failed'), null, 'the closing line is no check');
const failLog = [`${stamp('01')}LogTemp: Display: OperaTest: PASS  it begins`, `${stamp('02')}LogSlate: Display: loading a font`, `${stamp('03')}LogTemp: Display: OperaTest: FAIL  the uniform is there`, `${stamp('04')}LogTemp: Display: OperaTest: FAIL  the uniform is there`, `${stamp('05')}LogTemp: Display: OperaTest: FAIL  he puts it on`, `${stamp('06')}LogTemp: Display: OperaTest: done, 2 failed`].join('\r\n');
const fc = readChecks(failLog);
assert.deepEqual([fc.fails, fc.passes, fc.lastPass, fc.done, fc.at], [['the uniform is there', 'he puts it on'], 1, 'it begins', true, 2]);
assert.deepEqual(reasons({ code: 0, pass: 1, fail: 3, said: [] }, fc), ['the uniform is there', 'he puts it on']);
const ex = excerpt(failLog, fc.at);
assert.equal(ex[1].text, `${new Date(Date.UTC(2026, 11, 25, 20, 38, 3)).toTimeString().slice(0, 8)}  OperaTest: FAIL  the uniform is there`);
assert.ok(ex[1].bad && !ex[0].bad && !ex.some((l) => /font/.test(l.text)), 'the engine\'s chatter is left out');
const crash = readChecks(`${stamp('01')}LogTemp: Display: ATest: PASS  a\n${stamp('02')}LogWindows: Error: Fatal error: [File:D:\\build\\D3D12Util.cpp] [Line: 815] \n${stamp('02')}LogWindows: Error: Out of video memory\n${stamp('02')}LogWindows: Error: [Callstack] 0x1 X.dll!UnknownFunction []`);
assert.deepEqual(reasons({ code: 3, pass: 1, fail: 0, said: [] }, crash), ['The game crashed: Out of video memory (D3D12Util.cpp, line 815)']);
assert.equal(readChecks('LogWindows: Error: Assertion failed: Index >= 0 [File:E:\\G\\Array.h] [Line: 7] \n').crash, 'Assertion failed: Index >= 0 (Array.h, line 7)');
const calm = readChecks(`${stamp('01')}LogTemp: Display: ATest: PASS  the door opens`);
assert.deepEqual(reasons({ code: 124, pass: 1, fail: 0, said: [] }, calm), ['Stopped at its time limit. The last check that passed: the door opens']);
assert.deepEqual(reasons({ code: 0, pass: 0, fail: 0, said: [] }, readChecks('')), ['It finished without making a single check']);
assert.deepEqual(parseResults('== a exit 0 | pass 1 fail 1 | x\nATest: FAIL  the door\n-- b: 2 readings\nBTest: FAIL  not of a\n').a.said, ['the door']);
assert.match(reasons({ code: 0, pass: 1, fail: 1, said: ['the door'] }, null).join(' | '), /^the door \| Its log is gone/);
assert.equal(findWork([{ ...game, cmd: `${game.cmd} "-abslog=C:\\my logs\\x.log"` }], root).log, 'C:\\my logs\\x.log');
assert.equal(findWork([{ ...game, cmd: `${game.cmd} -abslog=C:/logs/x.log -unattended` }], root).log, 'C:/logs/x.log');

// Why a build failed
{
  const say = (l) => { const e = buildError(l); return e && sayError(e).text; };
  assert.equal(say("E:\\G\\Source\\A.cpp(314,9): error C2039: 'Collect': is not a member of 'UWorld'\r"), "A.cpp, line 314: 'Collect' is not a member of 'UWorld'");
  assert.equal(say("E:\\G (x86)\\A.cpp(4): error C2065: 'Woman': undeclared identifier"), "A.cpp, line 4: 'Woman' isn't declared");
  assert.equal(say("E:\\G\\A.cpp(6,1): fatal error C1083: Cannot open include file: 'X.h': No such file or directory"), "A.cpp, line 6: Cannot open include file: 'X.h': No such file or directory");
  assert.equal(say("E:\\G\\Hero.h(20): Error: Unable to find 'class', 'delegate', 'enum', or 'struct' with name 'FThing'"), "Hero.h, line 20: Unable to find 'class', 'delegate', 'enum', or 'struct' with name 'FThing'", 'the header tool');
  assert.equal(say("E:\\G\\G.Build.cs(9,3): error CS0103: The name 'Foo' does not exist in the current context [E:\\G\\Intermediate\\GModuleRules.csproj]"), "G.Build.cs, line 9: The name 'Foo' does not exist in the current context");
  assert.equal(say('Hero.cpp.obj : error LNK2019: unresolved external symbol "public: void __cdecl AHero::Jump(int)" (?Jump@AHero@@QEAAXH@Z) referenced in function "public: virtual void __cdecl AHero::Tick(float)" (?Tick@AHero@@UEAAXM@Z)'), 'Hero.cpp: unresolved external symbol "void AHero::Jump(int)" referenced in function "void AHero::Tick(float)"');
  assert.equal(say("LINK : fatal error LNK1104: cannot open file 'UnrealEditor-G.dll'"), "cannot open file 'UnrealEditor-G.dll'");
  assert.equal(say("C:\\G\\A.cpp:12:5: error: use of undeclared identifier 'x'"), "A.cpp, line 12: use of undeclared identifier 'x'");
  assert.match(sayError(buildError('Unable to build while Live Coding is active. Exit the editor and game, or press Ctrl+Alt+F11')).hint, /Close the editor/);
  for (const l of ['[8/16] Compile [x64] Error.cpp', "E:\\G\\A.cpp(1,2): warning C4996: 'X': old, see error C1234 docs", 'Total execution time: 1 seconds', '  0 error(s)', 'WriteFileIfChanged() wrote 0 changed files', 'Log file: C:\\x\\Log.txt', '   at UnrealBuildTool.X(Int32 a)']) assert.equal(buildError(l), null, l);

  const cmd = (r, more = '') => `Log started at 12/27/2026 20:01:19 (2026-12-27T20:01:19Z)\r\nCommand line: "E:\\UE\\UnrealBuildTool.dll" GEditor Win64 Development -Project="${r}\\MyGame.uproject"${more}\r\n`;
  const long = '\t\t' + 'a'.repeat(100) + 'BAD' + 'b'.repeat(200);
  const failed = cmd(root) + ['[1/9] Compile [x64] A.cpp', 'E:\\G\\Intermediate\\Inc\\A.gen.cpp(1,1): error C2511: made up', "E:\\G\\H.h(3,1): error C4430: missing type specifier", "E:\\G\\A.cpp(7,103): error C4459: declaration of 'Goal' hides global declaration", long, '\t\t' + ' '.repeat(100) + '^', 'E:\\G\\Other.h(2,2): note: see declaration', '[2/9] Compile [x64] B.cpp', "E:\\G\\H.h(3,1): error C4430: missing type specifier", "E:\\G\\B.cpp(9,1): error C4459: declaration of 'Post' hides global declaration", '', 'Timeline:', '', 'Result: Failed (OtherCompilationError)', 'Total execution time: 749.60 seconds'].join('\r\n');
  const b = readBuild(failed);
  assert.deepEqual([b.ok, b.errors.length, b.files, b.seconds], [false, 4, 4, 749.6], 'the same error from a header counts once');
  assert.deepEqual(b.errors.map((e) => e.file.split('\\').pop()), ['H.h', 'A.cpp', 'B.cpp', 'A.gen.cpp'], 'errors in made-up files come last');
  assert.deepEqual(buildReasons(b).map((w) => !!w.hint), [true, true, false, false], 'each tip once');
  const x = buildExcerpt(failed, b).map((l) => l.text);
  const i = x.findIndex((l) => l.includes('BAD'));
  assert.ok(x[i].length < 160 && x[i + 1].indexOf('^') === x[i].indexOf('BAD'), 'long code is cut around the mark, which still points at it');
  assert.match(x[i + 2], /note: see declaration/);
  assert.match(buildExcerpt(failed, b, 'e:/g')[0].text, /^H\.h\(3,1\): error/, 'paths inside the project are shortened');
  assert.deepEqual(buildReasons(readBuild('Result: Succeeded')), []);
  assert.match(buildReasons(readBuild('[1/9] Compile A.cpp'))[0].text, /stopped before it finished/);
  assert.match(buildReasons(readBuild('Result: Failed (ConflictingInstance)'))[0].text, /already running/);
  assert.match(buildReasons(readBuild('Result: Failed (Odd)'))[0].text, /"Odd"/);
  assert.match(buildReasons(readBuild('BuildException: GEditor modifies the values\nResult: Failed (OtherCompilationError)'))[0].text, /^GEditor modifies/);

  // The newest build of this project, whichever log it is in by now.
  const dir = path.join(tmp, 'ubt');
  const put = (name, text, ago) => { const f = path.join(dir, name); w(f, text); const at = Date.now() / 1000 - ago; fs.utimesSync(f, at, at); };
  const bb = new BuildWatch({ buildLog: path.join(dir, 'Log.txt') });
  assert.equal(bb.failedBuild(root), null, 'no logs yet');
  put('Log.txt', cmd(path.join(tmp, 'Another')) + 'Result: Succeeded', 60);
  put('Log-backup-2026.12.27-20.00.00.txt', cmd(root, ' -Mode=QueryTargets') + 'Result: Succeeded', 100);
  put('Log-backup-2026.12.27-19.00.00.txt', failed, 200);
  put('Log-backup-2026.12.27-18.00.00.txt', cmd(root) + 'Result: Succeeded', 300);
  const fb = bb.failedBuild(root);
  assert.deepEqual([fb.errors, fb.files, fb.stopped], [4, 4, false]);
  assert.ok(bb.details(root, ':build').file.includes('19.00') && bb.details(root, ':build').lines.some((l) => l.bad));
  put('Log.txt', cmd(root) + '[1/9] Compile [x64] A.cpp', 1);
  assert.equal(bb.failedBuild(root), null, 'one that may still be running is no failure');
  put('Log.txt', cmd(root) + '[1/9] Compile [x64] A.cpp', 90);
  assert.equal(bb.failedBuild(root).stopped, true);
  put('Log.txt', cmd(root) + 'Result: Succeeded', 30);
  assert.equal(bb.failedBuild(root), null, 'gone once a build works');
}

// The whole view, and a time kept when a test ends
(async () => {
  const bw = new BuildWatch({ buildLog: path.join(tmp, 'Log.txt') });
  bw.start = () => {}; // no real looking
  w(path.join(root, 'Tools', 'BuildWatch', 'tests.json'), names);
  w(path.join(root, 'Saved', 'BuildWatch', 'history.json'), '\ufeff' + JSON.stringify({ 'operatest|Opera': [100], build: 60 }));
  w(path.join(tmp, 'results.txt'), '== a exit 0 | pass 3 fail 0\n');
  w(path.join(root, 'Saved', 'BuildWatch', 'queue.json'), { title: 'Nightly', results: path.join(tmp, 'results.txt'), logs: tmp, items: items.slice(0, 1).concat(items[4]) });
  w(path.join(root, 'Binaries', 'Win64', 'UnrealEditor-MyGame.dll'), '');
  w(path.join(root, 'Source', 'New.cpp'), '');
  fs.utimesSync(path.join(root, 'Binaries', 'Win64', 'UnrealEditor-MyGame.dll'), 1000, 1000);
  assert.equal(bw.get(root).ready, false, 'nothing is claimed before the first look');
  const start = Date.now() - 90000;
  bw.look(JSON.stringify([{ ...game, start }]));
  let v = bw.get(root);
  assert.equal(v.now.title, 'Opening Night');
  assert.equal(v.expected, 100);
  assert.deepEqual(v.rows.map((r) => r.state), ['pass', 'now']);
  bw.look('{ half a li'); // ignored
  assert.equal(bw.get(root).now.title, 'Opening Night');
  bw.look('[]');
  v = bw.get(root);
  assert.equal(v.now, null);
  assert.equal(v.changed, 1);
  assert.equal(v.build, 60);
  assert.equal(v.finished.title, 'Opening Night');
  const kept = JSON.parse(fs.readFileSync(path.join(root, 'Saved', 'BuildWatch', 'history-app.json'), 'utf8'));
  assert.ok(Math.abs(kept['operatest|Opera'][0] - 90) < 2);
  assert.match(fs.readFileSync(path.join(root, 'Saved', 'BuildWatch', 'history.json'), 'utf8'), /\[100\]/, "the window's own file is left alone");

  // A failed test in the list: the log of that run, not of a later one
  const logs = path.join(tmp, 'logs');
  w(path.join(logs, 'u_a', 'a.log'), `${stamp('01')}LogTemp: Display: OperaTest: PASS  a later run`);
  w(path.join(logs, 'u_a', 'a-backup-2026.12.25-20.39.31.log'), failLog);
  w(path.join(root, 'Saved', 'BuildWatch', 'queue.json'), { title: 'Nightly', results: path.join(tmp, 'results.txt'), logs, items: items.slice(0, 1) });
  w(path.join(tmp, 'results.txt'), '== a exit 0 | pass 1 fail 3\n');
  const s = Date.now() / 1000;
  fs.utimesSync(path.join(logs, 'u_a', 'a-backup-2026.12.25-20.39.31.log'), s - 100, s - 100);
  fs.utimesSync(path.join(tmp, 'results.txt'), s - 90, s - 90);
  v = bw.get(root);
  assert.deepEqual(v.rows[0].why, ['the uniform is there', 'he puts it on']);
  const det = bw.details(root, 'a');
  assert.match(det.file, /backup/);
  assert.ok(det.lines.some((l) => l.bad));
  assert.equal(bw.details(root, '..\\..\\x').file, '', 'only tests in the list');
  // A test run on its own: judged by its own log
  bw.look(JSON.stringify([{ ...game, start: Date.now() - 50000, cmd: `${game.cmd} -abslog=${path.join(logs, 'u_a', 'a-backup-2026.12.25-20.39.31.log')}` }]));
  bw.look('[]');
  v = bw.get(root);
  assert.deepEqual([v.finished.ok, v.finished.why[0]], [false, 'the uniform is there']);
  assert.ok(bw.details(root, '').lines.length);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'Saved', 'BuildWatch', 'history-app.json'), 'utf8'))['operatest|Opera'].length, 1, 'a failed run is not timed');

  // The script's results file is empty or wrong: the games' own logs still tick the tests, two at a time too.
  {
    const r3 = path.join(tmp, 'NoResults');
    const dir = path.join(tmp, 'nr');
    const T = (s) => `${stamp(s)}LogTemp: Display: `;
    const add = (id, text, age = 60) => { const f = path.join(dir, `u_${id}`, `${id}.log`); w(f, text); const at = Date.now() / 1000 - age; fs.utimesSync(f, at, at); return f; };
    const good = `${T('01')}ATest: PASS: it opens\n${T('09')}ATest: done, 0 failed\n`;
    const qf = path.join(r3, 'Saved', 'BuildWatch', 'queue.json');
    w(qf, { title: 'Run', results: path.join(tmp, 'empty.txt'), logs: dir, items: ['good', 'bad', 'measure', 'killed', 'fresh', 'one', 'two', 'stale', 'later'].map((id) => ({ id, key: `${id}test` })) });
    fs.utimesSync(qf, Date.now() / 1000 - 600, Date.now() / 1000 - 600);
    w(path.join(tmp, 'empty.txt'), '\r\n');
    add('good', good);
    add('bad', failLog);
    add('measure', `${T('01')}ATest: reading 4\n${T('02')}ATest: done\n`);
    add('killed', `${T('01')}ATest: PASS  it opens\n`);
    add('fresh', `${T('01')}ATest: PASS  it opens\n`, 2);
    const one = add('one', good, 1), two = add('two', '', 1);
    add('stale', good, 3600);
    const bw3 = new BuildWatch({ buildLog: path.join(tmp, 'Log.txt') });
    bw3.start = () => {};
    const g = (id, log, start) => ({ id, name: 'UnrealEditor.exe', start, cmd: `UnrealEditor.exe "${r3}/A.uproject" -game -onetest -abslog=${log.replace(/\\/g, '/')}` });
    bw3.look(JSON.stringify([g(11, one, 5), g(12, two, 6)]));
    const v3 = bw3.get(r3);
    assert.deepEqual(v3.rows.map((r) => `${r.id} ${r.state}`), ['good pass', 'bad fail', 'measure none', 'killed fail', 'fresh wait', 'one now', 'two now', 'stale wait', 'later wait']);
    assert.deepEqual([v3.rows[5].start, v3.rows[6].start], [5, 6]);
    assert.equal(v3.rows[0].seconds, 8);
    assert.match(v3.rows[3].why[0], /closed before the test was finished\. The last check that passed: it opens/);
    assert.ok(bw3.details(r3, 'bad').lines.some((l) => l.bad), 'details work without a result');
    w(path.join(tmp, 'empty.txt'), '== good exit 0 | pass 0 fail 0 | miscounted by the script\n');
    assert.equal(bw3.get(r3).rows[0].state, 'pass', 'the log corrects a wrong count');
    assert.equal(verdict({ code: 124, pass: 3, fail: 0 }, { crash: '', fails: [], passes: 3, done: true }), 'fail', 'stopped by its time limit is no pass');
  }

  // Results written by Windows PowerShell 5 (UTF-16), and queue.json paths relative to its folder.
  {
    const line = '== t1 exit 0 | pass 3 fail 0 | done\r\n== t2 exit 0 | pass 1 fail 1 | done\r\n';
    const le = Buffer.from(line, 'utf16le');
    assert.equal(decode(Buffer.concat([Buffer.from([0xff, 0xfe]), le])), line, 'UTF-16LE with its mark');
    assert.equal(decode(le), line, 'UTF-16LE without a mark');
    assert.equal(decode(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(le).swap16()])), line, 'UTF-16BE');
    assert.equal(decode(Buffer.from('\uFEFF' + line, 'utf8')), line, 'UTF-8 with its mark');
    assert.equal(decode(le.subarray(3), 3), line.slice(2), 'a UTF-16 tail read from an odd place');
    const r2 = path.join(tmp, 'Relative');
    const bwDir = path.join(r2, 'Saved', 'BuildWatch');
    fs.mkdirSync(bwDir, { recursive: true });
    fs.writeFileSync(path.join(bwDir, 'queue.json'), JSON.stringify({ title: 'Night run', results: 'results.txt', logs: 'logs', items: [{ id: 't1', key: 'operatest' }, { id: 't2', key: 'lifetest' }, { id: 't3', key: 'wheeltest' }] }));
    fs.writeFileSync(path.join(bwDir, 'results.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), le]));
    const w = new BuildWatch({ buildLog: path.join(tmp, 'none.txt') });
    w.projects.set(r2, { last: null, lastSeen: 0, finished: null, times: new Map() });
    assert.deepEqual(w.queue(r2, null).rows.map((r) => r.state), ['pass', 'fail', 'wait'], 'ticks from a UTF-16 results file at a relative path');
  }

  if (process.platform === 'win32') { // one real look at this PC
    const real = new BuildWatch();
    real.get(root);
    for (let i = 0; i < 80 && !real.procs; i++) await new Promise((r) => setTimeout(r, 250));
    assert.ok(Array.isArray(real.procs), 'the running programs can be read');
    const child = real.child;
    real.stop();
    await new Promise((r) => (child.exitCode !== null || child.signalCode ? r() : child.once('exit', r)));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('build watch test passed');
})().catch((e) => { console.error(e); process.exit(1); });
