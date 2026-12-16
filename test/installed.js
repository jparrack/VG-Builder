'use strict';
// Installed-software detection against a fake PC (fake registry + folders).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { detectInstalled, versionMatches, classify, parseReg } = require('../src/installed');

const REG = {
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall': `
HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Unity 2022.3.10f1
    DisplayName    REG_SZ    Unity 2022.3.10f1
    DisplayVersion    REG_SZ    2022.3.10f1
    InstallLocation    REG_SZ    C:\\Program Files\\Unity\\Hub\\Editor\\2022.3.10f1

HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Blender
    DisplayName    REG_SZ    Blender
    DisplayVersion    REG_SZ    4.2.1
    DisplayIcon    REG_SZ    "C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe",0

HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\GitHubDesktop
    DisplayName    REG_SZ    GitHub Desktop

HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Notepad++
    DisplayName    REG_SZ    Notepad++ (64-bit x64)
    Empty    REG_SZ
`,
  'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall': `
HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Unity Hub
    DisplayName    REG_SZ    Unity Hub 3.8.0
    DisplayVersion    REG_SZ    3.8.0
`,
  'HKLM\\SOFTWARE\\EpicGames\\Unreal Engine': `
HKEY_LOCAL_MACHINE\\SOFTWARE\\EpicGames\\Unreal Engine

HKEY_LOCAL_MACHINE\\SOFTWARE\\EpicGames\\Unreal Engine\\5.4
    InstalledDirectory    REG_SZ    D:\\Epic\\UE_5.4
`,
};

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vgb-inst-'));
  const mk = (rel, body = '') => {
    const f = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
  };
  mk('ProgramData/Epic/UnrealEngineLauncher/LauncherInstalled.dat', JSON.stringify({ InstallationList: [
    { InstallLocation: 'D:\\Epic\\UE_5.4', AppName: 'UE_5.4', AppVersion: '5.4.4-35576357+++UE5+Release-5.4-Windows' },
    { InstallLocation: 'D:\\Epic\\Fortnite', AppName: 'Fortnite', AppVersion: '1' },
  ] }));
  mk('ProgramFiles/Unity/Hub/Editor/6000.0.23f1/Editor/Unity.exe');
  mk('ProgramFilesX86/Steam/steamapps/libraryfolders.vdf', '"libraryfolders"\n{\n"0"\n{\n"path"\t\t"' + path.join(tmp, 'ProgramFilesX86', 'Steam').replace(/\\/g, '\\\\') + '"\n}\n}');
  mk('ProgramFilesX86/Steam/steamapps/appmanifest_431730.acf', '"AppState"\n{\n"appid" "431730"\n"name"\t\t"Aseprite"\n"installdir"\t\t"Aseprite"\n}');
  mk('ProgramFilesX86/Steam/steamapps/appmanifest_570.acf', '"AppState"\n{\n"name"\t\t"Dota 2"\n"installdir"\t\t"dota 2 beta"\n}');
  mk('home/Downloads/Godot_v4.3-stable_win64/Godot_v4.3-stable_win64.exe');
  mk('home/Downloads/Godot_v4.3-stable_win64/Godot_v4.3-stable_win64_console.exe');
  mk('AppData/Godot/editor_settings-4.3.tres');
  mk('AppData/Godot/editor_settings-4.2.tres');

  const items = await detectInstalled({
    regQuery: async (key) => parseReg(REG[key] || ''),
    home: path.join(tmp, 'home'),
    appData: path.join(tmp, 'AppData'),
    localAppData: path.join(tmp, 'Local'),
    programData: path.join(tmp, 'ProgramData'),
    programFiles: path.join(tmp, 'ProgramFiles'),
    programFilesX86: path.join(tmp, 'ProgramFilesX86'),
    desktop: path.join(tmp, 'home', 'Desktop'),
    downloads: path.join(tmp, 'home', 'Downloads'),
    documents: path.join(tmp, 'home', 'Documents'),
  });
  const has = (name, version) => items.find((i) => i.name === name && i.version === version);
  const ue = has('Unreal Engine', '5.4.4');
  assert.ok(ue, 'Unreal from launcher');
  assert.ok(has('Unreal Engine', '5.4'), 'Unreal from registry');
  assert.ok(has('Unity', '2022.3.10f1'), 'Unity from registry');
  assert.ok(has('Unity', '6000.0.23f1'), 'Unity from Hub folder');
  assert.ok(has('Unity Hub', '3.8.0'), 'Unity Hub');
  assert.equal(has('Blender', '4.2.1').path, 'C:\\Program Files\\Blender Foundation\\Blender 4.2');
  assert.ok(items.find((i) => i.name === 'Aseprite' && i.sources.includes('Steam')), 'Steam app');
  const godot = has('Godot Engine', '4.3-stable');
  assert.ok(godot && godot.path.endsWith('Godot_v4.3-stable_win64'), 'portable Godot');
  assert.ok(has('Godot Engine', '4.2'), 'Godot from editor settings');
  assert.ok(!items.some((i) => /Dota|Fortnite|GitHub|Notepad/i.test(i.name)), 'no false positives');
  assert.equal(items.filter((i) => i.name === 'Godot Engine' && i.version === '4.3-stable').length, 1, 'console exe not duplicated');
  assert.equal(items[0].category, 'Engine', 'engines sort first');

  assert.ok(versionMatches('5.4', '5.4.4'));
  assert.ok(versionMatches('4.3', '4.3-stable'));
  assert.ok(!versionMatches('5.4', '5.40.1'));
  assert.ok(!versionMatches('2022.3.10f1', '2022.3.11f1'));
  assert.equal(classify('Git version 2.47.0').name, 'Git');
  assert.equal(classify('Git LFS version 3.5').name, 'Git LFS');
  assert.equal(classify('GitHub Desktop'), null);

  // ---- manual add: inspecting a path the user picked
  const { inspectPath } = require('../src/installed');
  mk('Engines/Godot/4.2/Godot_v4.2.2-stable_win64.exe');
  mk('Engines/Godot/4.4/Godot_v4.4-beta1_mono_win64/Godot_v4.4-beta1_mono_win64.exe');
  mk('Engines/Godot/4.4/Godot_v4.4-beta1_mono_win64/Godot_v4.4-beta1_mono_win64_console.exe');
  mk('Engines/UE_Custom/Engine/Build/Build.version', JSON.stringify({ MajorVersion: 5, MinorVersion: 6, PatchVersion: 1 }));
  mk('Engines/UE_Custom/Engine/Binaries/Win64/UnrealEditor.exe');
  mk('Engines/Unity/2021.3.45f1/Editor/Unity.exe');
  mk('Engines/Misc/mytool.exe');

  const godots = await inspectPath(path.join(tmp, 'Engines', 'Godot'));
  assert.deepEqual(godots.map((g) => g.version).sort(), ['4.2.2-stable', '4.4-beta1-mono'], 'all Godot versions in a folder');
  assert.ok(godots.every((g) => g.exe && g.source === 'Added manually'));
  const single = await inspectPath(path.join(tmp, 'Engines', 'Godot', '4.2', 'Godot_v4.2.2-stable_win64.exe'));
  assert.equal(single.length, 1);
  assert.equal(single[0].name, 'Godot Engine');
  const ueFolder = await inspectPath(path.join(tmp, 'Engines', 'UE_Custom'));
  assert.equal(ueFolder[0].version, '5.6.1', 'Unreal folder -> Build.version');
  const ueExe = await inspectPath(path.join(tmp, 'Engines', 'UE_Custom', 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe'));
  assert.equal(ueExe[0].version, '5.6.1', 'UnrealEditor.exe -> install root -> Build.version');
  assert.ok(ueExe[0].path.endsWith('UE_Custom'));
  const unity = await inspectPath(path.join(tmp, 'Engines', 'Unity', '2021.3.45f1'));
  assert.equal(unity[0].name, 'Unity');
  assert.equal(unity[0].version, '2021.3.45f1');
  mk('Engines/Misc/GodotHub-1.6.7-windows-x64-setup.exe');
  mk('Engines/Misc/Godot_Launcher.exe');
  assert.equal((await inspectPath(path.join(tmp, 'Engines', 'Misc', 'GodotHub-1.6.7-windows-x64-setup.exe')))[0].name, '', 'a Godot launcher installer is not the engine');
  assert.equal((await inspectPath(path.join(tmp, 'Engines', 'Misc', 'Godot_Launcher.exe')))[0].name, '');
  const unknown = await inspectPath(path.join(tmp, 'Engines', 'Misc', 'mytool.exe'));
  assert.equal(unknown[0].name, '', 'unknown exe: user fills in the name');
  await assert.rejects(inspectPath(path.join(tmp, 'nope')), /does not exist/);

  // ---- extra search folders are scanned
  const withExtra = await detectInstalled({
    regQuery: async () => [], home: path.join(tmp, 'empty'), appData: path.join(tmp, 'empty'), localAppData: path.join(tmp, 'empty'),
    programData: path.join(tmp, 'empty'), programFiles: path.join(tmp, 'empty'), programFilesX86: path.join(tmp, 'empty'),
    desktop: path.join(tmp, 'empty'), downloads: path.join(tmp, 'empty'), documents: path.join(tmp, 'empty'),
    extraRoots: [path.join(tmp, 'Engines')],
  });
  for (const [n, v] of [['Godot Engine', '4.2.2-stable'], ['Godot Engine', '4.4-beta1-mono'], ['Unreal Engine', '5.6.1'], ['Unity', '2021.3.45f1']]) {
    assert.ok(withExtra.find((i) => i.name === n && i.version === v && i.sources.includes('Search folder')), `search folder finds ${n} ${v}`);
  }

  // Real machine: must not throw.
  if (process.platform === 'win32') {
    const real = await detectInstalled();
    console.log(`real PC: ${real.length} item(s): ${real.map((i) => `${i.name} ${i.version}`.trim()).join(', ')}`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('installed-detection test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
