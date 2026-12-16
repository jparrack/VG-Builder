'use strict';
// GOLEM (GodotHub) integration against a fake GOLEM data folder.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readGolem, findProject, engineForTag, splitTag, folderList } = require('../src/golem');
const { detectInstalled, parseReg } = require('../src/installed');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vgb-golem-'));
  const dataDir = path.join(tmp, 'Ryko.GodotHub');
  const appDir = path.join(tmp, 'GodotHub');
  const w = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };
  const engines = path.join(tmp, 'Engines');
  const godot43 = path.join(engines, 'Godot_v4.3-stable_win64.exe');
  const godot44mono = path.join(engines, 'mono', 'Godot_v4.4-stable_mono_win64.exe');
  w(godot43, '');
  w(godot44mono, '');
  w(path.join(appDir, 'godothub.exe'), '');
  w(path.join(appDir, 'launcher.json'), { current: '1.6.7' });
  w(path.join(dataDir, 'godot-versions.json'), [
    { tag: '4.3-stable', version: '4.3', executable_path: godot43, is_mono: false, custom_name: null },
    { tag: '4.4-stable-mono', version: '4.4', executable_path: godot44mono, is_mono: true, custom_name: 'C# build' },
    { tag: 'broken', version: 'x' }, // no executable: ignored
  ]);
  const projA = path.join(tmp, 'Projects', 'Sky Raiders');
  const projB = path.join(tmp, 'Projects', 'Star Courier');
  fs.mkdirSync(projA, { recursive: true });
  fs.mkdirSync(projB, { recursive: true });
  w(path.join(dataDir, 'workspaces.json'), { workspaces: [{ id: 'ws1', name: 'Default' }, { id: 'ws2', name: 'Jam' }], active_id: 'ws1' });
  w(path.join(dataDir, 'workspaces', 'ws1', 'projects.json'), { schema_version: 1, projects: [
    { id: 'a', name: 'Sky Raiders', path: projA, godot_version: '4.3-stable' },
    { id: 'gone', name: 'Old Thing', path: path.join(tmp, 'Projects', 'deleted') },
  ] });
  w(path.join(dataDir, 'workspaces', 'ws1', 'settings.json'), { version_scan_dirs: `${engines}; D:\\Other`, project_scan_dirs: path.join(tmp, 'Projects'), download_dir: '' });
  w(path.join(dataDir, 'workspaces', 'ws2', 'projects.json'), { schema_version: 1, projects: [{ id: 'b', name: 'Star Courier', path: projB, godot_version: '4.4-stable-mono' }] });
  w(path.join(dataDir, 'workspaces', 'ws3', 'projects.json'), '{ not json'); // half-written: ignored
  const paths = { dataDir, appDir };

  const g = await readGolem(paths);
  assert.equal(g.found, true);
  assert.equal(g.exe, path.join(appDir, 'godothub.exe'));
  assert.equal(g.appVersion, '1.6.7');
  assert.deepEqual(g.engines.map((e) => [e.version, e.mono, e.name]), [['4.3-stable', false, ''], ['4.4-stable', true, 'C# build']]);
  assert.deepEqual(g.projects.map((p) => [p.name, p.godotVersion, p.workspace, p.missing]).sort(), [
    ['Old Thing', '', 'Default', true],
    ['Sky Raiders', '4.3-stable', 'Default', false],
    ['Star Courier', '4.4-stable-mono', 'Jam', false],
  ]);
  assert.deepEqual(g.versionScanDirs, [engines, 'D:\\Other']);
  assert.deepEqual(g.projectScanDirs, [path.join(tmp, 'Projects')]);

  // Lookups
  assert.equal(findProject(g, projA + '\\').name, 'Sky Raiders', 'path match ignores trailing slash');
  assert.equal(findProject(g, projA.toUpperCase()).name, 'Sky Raiders', 'and case');
  assert.equal(findProject(g, path.join(tmp, 'elsewhere')), null);
  assert.equal(engineForTag(g, '4.4-stable-mono').exe, godot44mono);
  assert.equal(engineForTag(g, '9.9-stable'), null);
  assert.deepEqual(splitTag('4.3-stable-mono'), { version: '4.3-stable', mono: true });
  assert.deepEqual(splitTag('4.3-stable', false), { version: '4.3-stable', mono: false });
  assert.deepEqual(folderList('A\nB; C|'), ['A', 'B', 'C']);

  // Not installed
  const none = await readGolem({ dataDir: path.join(tmp, 'nope'), appDir: path.join(tmp, 'nope2') });
  assert.equal(none.found, false);
  assert.deepEqual([none.engines.length, none.projects.length], [0, 0]);

  // Installed engines page: GOLEM's engines appear, found via GOLEM
  const empty = path.join(tmp, 'empty');
  const items = await detectInstalled({
    regQuery: async () => parseReg(''), golemPaths: paths,
    home: empty, appData: empty, localAppData: empty, programData: empty, programFiles: empty, programFilesX86: empty, desktop: empty, downloads: empty, documents: empty,
  });
  const godot = items.filter((i) => i.name === 'Godot Engine');
  assert.ok(godot.find((i) => i.version === '4.3-stable' && i.exe === godot43 && i.sources.includes('GOLEM')), 'GOLEM engine listed');
  assert.ok(godot.find((i) => i.version === '4.4-stable-mono' && /\.NET/.test(i.detail) && i.sources.includes('GOLEM') && i.sources.includes('Search folder')), '.NET build kept apart and noted');
  assert.ok(godot.find((i) => i.sources.includes('Search folder')), "GOLEM's engine scan folder is searched too");

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('golem test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
