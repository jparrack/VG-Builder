'use strict';
// Build Watch: reading programs, logs and test runs, against made-up ones.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { BuildWatch, testKey, label, findWork, usual, logTimes, buildProgress, parseResults, queueRows } = require('../src/buildwatch');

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
