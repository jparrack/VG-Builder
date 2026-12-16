'use strict';
// Finds game engines and creative tools installed on this Windows PC.
// Read-only: queries the registry with reg.exe and reads launcher metadata files.

const { execFile } = require('node:child_process');
const fsp = require('node:fs').promises;
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const golemLib = require('./golem');

// [pattern on display name, canonical name, category]. Canonical names match
// the names project detection uses, so the two can be compared.
const RULES = [
  [/^Unity Hub\b/i, 'Unity Hub', 'Launcher'],
  [/^Unity(?: Editor)?\s*\(?(\d{4}\.\d+\.\d+\w*|\d+\.\d+\.\d+\w*)\)?/i, 'Unity', 'Engine'],
  [/^Unreal Engine\b/i, 'Unreal Engine', 'Engine'],
  [/^Epic Games Launcher\b/i, 'Epic Games Launcher', 'Launcher'],
  [/^Godot(?: Engine)?\b/i, 'Godot Engine', 'Engine'],
  [/^GameMaker\b/i, 'GameMaker', 'Engine'],
  [/^RPG Maker\b/i, 'RPG Maker', 'Engine'],
  [/^Construct\s*3?\b/i, 'Construct', 'Engine'],
  [/^Defold\b/i, 'Defold', 'Engine'],
  [/^(?:O3DE|Open 3D Engine)\b/i, 'O3DE', 'Engine'],
  [/^Cocos\b/i, 'Cocos Creator', 'Engine'],
  [/^Stride\b/i, 'Stride', 'Engine'],
  [/^Flax\b/i, 'Flax Engine', 'Engine'],
  [/^CRYENGINE\b/i, 'CRYENGINE', 'Engine'],
  [/^Blender\b/i, 'Blender', '3D / DCC'],
  [/^Autodesk Maya\b/i, 'Autodesk Maya', '3D / DCC'],
  [/^Autodesk 3ds Max\b/i, 'Autodesk 3ds Max', '3D / DCC'],
  [/^Houdini\b/i, 'Houdini', '3D / DCC'],
  [/^(?:Maxon )?ZBrush\b/i, 'ZBrush', '3D / DCC'],
  [/^(?:Maxon )?Cinema 4D\b/i, 'Cinema 4D', '3D / DCC'],
  [/^MagicaVoxel\b/i, 'MagicaVoxel', '3D / DCC'],
  [/^Marmoset Toolbag\b/i, 'Marmoset Toolbag', '3D / DCC'],
  [/^(?:Adobe )?Substance 3D Painter\b/i, 'Substance 3D Painter', 'Texturing'],
  [/^(?:Adobe )?Substance 3D Designer\b/i, 'Substance 3D Designer', 'Texturing'],
  [/^(?:Adobe )?Substance 3D Sampler\b/i, 'Substance 3D Sampler', 'Texturing'],
  [/^Adobe Photoshop\b/i, 'Adobe Photoshop', '2D / Art'],
  [/^Adobe Illustrator\b/i, 'Adobe Illustrator', '2D / Art'],
  [/^Krita\b/i, 'Krita', '2D / Art'],
  [/^GIMP\b/i, 'GIMP', '2D / Art'],
  [/^Inkscape\b/i, 'Inkscape', '2D / Art'],
  [/^Aseprite\b/i, 'Aseprite', '2D / Art'],
  [/^Affinity (?:Photo|Designer)\b/i, 'Affinity', '2D / Art'],
  [/^CLIP STUDIO\b/i, 'Clip Studio Paint', '2D / Art'],
  [/^Pyxel Edit\b/i, 'Pyxel Edit', '2D / Art'],
  [/^Spine\b/i, 'Spine', 'Animation'],
  [/^TexturePacker\b/i, 'TexturePacker', '2D / Art'],
  [/^Tiled\b/i, 'Tiled', 'Level design'],
  [/^LDtk\b/i, 'LDtk', 'Level design'],
  [/^Audacity\b/i, 'Audacity', 'Audio'],
  [/^FL Studio\b/i, 'FL Studio', 'Audio'],
  [/^REAPER\b/i, 'REAPER', 'Audio'],
  [/^Ableton Live\b/i, 'Ableton Live', 'Audio'],
  [/^(?:Steinberg )?Cubase\b/i, 'Cubase', 'Audio'],
  [/^FMOD Studio\b/i, 'FMOD Studio', 'Audio middleware'],
  [/^(?:Audiokinetic|Wwise)\b/i, 'Wwise', 'Audio middleware'],
  [/^Microsoft Visual Studio Code\b/i, 'Visual Studio Code', 'IDE'],
  [/^Visual Studio (?:Community|Professional|Enterprise|Build Tools)\b/i, 'Visual Studio', 'IDE'],
  [/^JetBrains Rider\b/i, 'JetBrains Rider', 'IDE'],
  [/^Git LFS\b|^Git Large File Storage/i, 'Git LFS', 'Version control'],
  [/^Git\b(?! LFS)/i, 'Git', 'Version control'],
  [/^(?:Helix |Perforce )?(?:P4V|Helix Visual Client|Helix Core|Perforce)\b/i, 'Perforce Helix Core', 'Version control'],
  [/^(?:Plastic SCM|Unity (?:DevOps )?Version Control)\b/i, 'Unity Version Control (Plastic SCM)', 'Version control'],
];

function classify(displayName) {
  for (const [re, name, category] of RULES) {
    const m = displayName.match(re);
    if (m) return { name, category, versionFromName: m[1] || '' };
  }
  return null;
}

const run = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : stdout));
  });

// Parse `reg query <key> /s` into [{ key, values: { name: value } }].
function parseReg(text) {
  const out = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) {
      cur = { key: line.trim(), values: {} };
      out.push(cur);
    } else if (cur) {
      const m = line.match(/^ {4}(.+?) {4}(REG_\w+)(?: {4}(.*))?$/);
      if (m) cur.values[m[1]] = (m[3] || '').trim();
    }
  }
  return out;
}
const regQuery = async (key, recursive = true) => parseReg(await run('reg', ['query', key, ...(recursive ? ['/s'] : [])]));

const readJson = async (file) => {
  try {
    return JSON.parse((await fsp.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
};
const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const listDirs = async (p) => {
  try {
    return (await fsp.readdir(p, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
};
const cleanPath = (p) => (p ? p.replace(/^"|"$/g, '').replace(/[\\/]+$/, '') : '');

async function fromUninstallRegistry(env) {
  const keys = [
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  ];
  const found = [];
  const entries = (await Promise.all(keys.map((k) => env.regQuery(k)))).flat();
  for (const e of entries) {
    const dn = e.values.DisplayName;
    if (!dn || e.values.SystemComponent === '0x1') continue;
    const c = classify(dn);
    if (!c) continue;
    let loc = cleanPath(e.values.InstallLocation);
    if (!loc && e.values.DisplayIcon) loc = path.dirname(cleanPath(e.values.DisplayIcon.split(',')[0]));
    found.push({ name: c.name, category: c.category, version: c.versionFromName || e.values.DisplayVersion || '', path: loc, source: 'Installed programs', detail: dn, publisher: e.values.Publisher || '' });
  }
  return found;
}

async function fromUnreal(env) {
  const found = [];
  const dat = await readJson(path.join(env.programData, 'Epic', 'UnrealEngineLauncher', 'LauncherInstalled.dat'));
  for (const i of (dat && Array.isArray(dat.InstallationList) ? dat.InstallationList : [])) {
    if (!/^UE_\d/.test(i.AppName || '')) continue;
    const version = String(i.AppVersion || '').split('-')[0] || i.AppName.slice(3);
    found.push({ name: 'Unreal Engine', category: 'Engine', version, path: i.InstallLocation || '', source: 'Epic Games Launcher', detail: i.AppName });
  }
  for (const e of await env.regQuery('HKLM\\SOFTWARE\\EpicGames\\Unreal Engine')) {
    const ver = e.key.split('\\').pop();
    if (/^\d+\.\d+/.test(ver) && e.values.InstalledDirectory) found.push({ name: 'Unreal Engine', category: 'Engine', version: ver, path: e.values.InstalledDirectory, source: 'Registry' });
  }
  for (const e of await env.regQuery('HKCU\\SOFTWARE\\Epic Games\\Unreal Engine\\Builds', false)) {
    for (const [id, dir] of Object.entries(e.values)) {
      if (dir) found.push({ name: 'Unreal Engine', category: 'Engine', version: '', path: dir, source: 'Source build', detail: id });
    }
  }
  return found;
}

async function fromUnityHub(env) {
  const found = [];
  const roots = [path.join(env.programFiles, 'Unity', 'Hub', 'Editor')];
  const secondary = await readJson(path.join(env.appData, 'UnityHub', 'secondaryInstallPath.json'));
  if (typeof secondary === 'string' && secondary) roots.push(secondary);
  for (const root of roots) {
    for (const ver of await listDirs(root)) {
      const dir = path.join(root, ver);
      if (fs.existsSync(path.join(dir, 'Editor', 'Unity.exe'))) found.push({ name: 'Unity', category: 'Engine', version: ver, path: dir, source: 'Unity Hub' });
    }
  }
  return found;
}

// Steam: library folders -> app manifests.
async function fromSteam(env) {
  const found = [];
  let steam = '';
  for (const e of await env.regQuery('HKCU\\SOFTWARE\\Valve\\Steam', false)) if (e.values.SteamPath) steam = e.values.SteamPath;
  if (!steam) steam = path.join(env.programFilesX86, 'Steam');
  const libs = new Set([path.resolve(steam)]);
  try {
    const vdf = await fsp.readFile(path.join(steam, 'steamapps', 'libraryfolders.vdf'), 'utf8');
    for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.add(path.resolve(m[1].replace(/\\\\/g, '\\')));
  } catch {
    /* no Steam */
  }
  for (const lib of libs) {
    const apps = path.join(lib, 'steamapps');
    let files = [];
    try {
      files = (await fsp.readdir(apps)).filter((f) => /^appmanifest_\d+\.acf$/.test(f));
    } catch {
      continue;
    }
    for (const f of files) {
      const t = await fsp.readFile(path.join(apps, f), 'utf8').catch(() => '');
      const name = (t.match(/"name"\s+"([^"]+)"/) || [])[1];
      const dir = (t.match(/"installdir"\s+"([^"]+)"/) || [])[1];
      const c = name && classify(name);
      if (c) found.push({ name: c.name, category: c.category, version: c.versionFromName, path: dir ? path.join(apps, 'common', dir) : '', source: 'Steam', detail: name });
    }
  }
  return found;
}

// Executables that identify a tool by file name. Used for portable installs
// (Godot, Defold, Aseprite builds… are usually loose executables), for extra
// search folders, and for tools the user points at by hand.
const PORTABLE = [
  [/^godot[_ ]?v?(\d+(?:\.\d+)*(?:-(?:stable|beta\d*|rc\d*|dev\d*|alpha\d*))?)?.*\.exe$/i, 'Godot Engine', 'Engine'],
  [/^(?:UnrealEditor|UE4Editor)\.exe$/i, 'Unreal Engine', 'Engine'],
  [/^Unity\.exe$/i, 'Unity', 'Engine'],
  [/^GameMaker(?:Studio)?\.exe$/i, 'GameMaker', 'Engine'],
  [/^defold\.exe$/i, 'Defold', 'Engine'],
  [/^blender\.exe$/i, 'Blender', '3D / DCC'],
  [/^aseprite\.exe$/i, 'Aseprite', '2D / Art'],
  [/^krita\.exe$/i, 'Krita', '2D / Art'],
  [/^gimp(?:-\d+(?:\.\d+)*)?\.exe$/i, 'GIMP', '2D / Art'],
  [/^inkscape\.exe$/i, 'Inkscape', '2D / Art'],
  [/^ldtk\.exe$/i, 'LDtk', 'Level design'],
  [/^tiled\.exe$/i, 'Tiled', 'Level design'],
  [/^magicavoxel\.exe$/i, 'MagicaVoxel', '3D / DCC'],
  [/^audacity\.exe$/i, 'Audacity', 'Audio'],
  [/^reaper\.exe$/i, 'REAPER', 'Audio'],
];
const VERSIONISH = /^\d+(?:\.\d+)+\w*$/;

// Turn one executable into a tool entry, or null if it isn't one we know.
function identifyExe(dir, file) {
  // Not the engine itself: console wrappers, installers, and Godot launchers/managers (e.g. GodotHub-1.6.7-setup.exe).
  if (/_console\.exe$/i.test(file) || /^(?:Uninstall|unins\d*)/i.test(file) || /(setup|install|updater)/i.test(file) || /^godot[\s_-]*(hub|launcher|manager|version)/i.test(file)) return null;
  for (const [re, name, category] of PORTABLE) {
    const m = file.match(re);
    if (!m) continue;
    const item = { name, category, version: (m[1] || '').replace(/^v/, ''), path: dir, exe: path.join(dir, file), detail: file };
    if (name === 'Unreal Engine' && /[\\/]Engine[\\/]Binaries[\\/]Win64$/i.test(dir)) item.path = path.resolve(dir, '..', '..', '..');
    if (name === 'Unity' && path.basename(dir).toLowerCase() === 'editor') {
      item.path = path.dirname(dir);
      if (VERSIONISH.test(path.basename(item.path))) item.version = path.basename(item.path);
    }
    if (name === 'Godot Engine' && item.version && /[_-]mono[_.-]/i.test(file)) item.version += '-mono';
    if (name === 'Blender' && !item.version) item.version = (path.basename(dir).match(/(\d+\.\d+(?:\.\d+)?)/) || [])[1] || '';
    return item;
  }
  return null;
}

// Find known executables under `dir`, `depth` folder levels deep.
async function findExecutables(dir, depth, seen = new Set()) {
  const found = [];
  // An Unreal install root: its editor exe is too deep to reach, so recognise the layout.
  if (fs.existsSync(path.join(dir, 'Engine', 'Build', 'Build.version'))) {
    const exe = path.join(dir, 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe');
    if (!seen.has(dir.toLowerCase())) {
      seen.add(dir.toLowerCase());
      seen.add(exe.toLowerCase());
      found.push({ name: 'Unreal Engine', category: 'Engine', version: '', path: dir, exe: fs.existsSync(exe) ? exe : '', detail: 'Unreal Engine install folder' });
    }
    return found;
  }
  let ents;
  try {
    ents = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const e of ents) {
    const full = path.join(dir, e.name);
    if (e.isFile() && /\.exe$/i.test(e.name)) {
      const item = identifyExe(dir, e.name);
      if (item && !seen.has(full.toLowerCase())) {
        seen.add(full.toLowerCase());
        found.push(item);
      }
    } else if (e.isDirectory() && depth > 0 && !e.name.startsWith('.') && !/^(node_modules|\$recycle\.bin|locales|resources)$/i.test(e.name)) {
      found.push(...(await findExecutables(full, depth - 1, seen)));
    }
  }
  return found;
}

// What is at this path? Used when the user adds a tool by hand.
async function inspectPath(p) {
  p = path.resolve(String(p));
  let st;
  try {
    st = await fsp.stat(p);
  } catch {
    throw new Error('That file or folder does not exist.');
  }
  let items;
  if (st.isFile()) {
    const one = identifyExe(path.dirname(p), path.basename(p));
    items = one ? [one] : [{ name: '', category: 'Other', version: '', path: path.dirname(p), exe: p, detail: path.basename(p) }];
  } else {
    items = [];
    // Unreal / Unity install roots are recognised by their layout.
    if (fs.existsSync(path.join(p, 'Engine', 'Build', 'Build.version'))) items.push({ name: 'Unreal Engine', category: 'Engine', version: '', path: p, exe: '', detail: 'Unreal Engine install folder' });
    if (fs.existsSync(path.join(p, 'Editor', 'Unity.exe'))) items.push(identifyExe(path.join(p, 'Editor'), 'Unity.exe'));
    if (!items.length) items = await findExecutables(p, 3);
  }
  await addUnrealVersions(items);
  return dedupe(items.map((i) => ({ ...i, source: 'Added manually' })));
}

async function fromPortable(env) {
  const roots = [env.desktop, env.downloads, env.documents, path.join(env.localAppData, 'Programs'), path.join(env.home, 'scoop', 'apps'), path.join(env.localAppData, 'Microsoft', 'WinGet', 'Packages'), 'C:\\Godot', 'C:\\Tools', 'C:\\Games'];
  const seen = new Set();
  const found = [];
  for (const r of roots) if (r && isDir(r)) found.push(...(await findExecutables(r, 2, seen)).map((i) => ({ ...i, source: 'Found on disk' })));
  // Folders the user asked us to search (e.g. D:\Engines holding several Godot versions).
  for (const r of env.extraRoots || []) if (r && isDir(r)) found.push(...(await findExecutables(r, 3, seen)).map((i) => ({ ...i, source: 'Search folder' })));
  // Godot leaves one editor_settings-<ver>.tres per version it has run.
  for (const f of await fsp.readdir(path.join(env.appData, 'Godot')).catch(() => [])) {
    const m = f.match(/^editor_settings-(\d+(?:\.\d+)*)\.tres$/);
    if (m) found.push({ name: 'Godot Engine', category: 'Engine', version: m[1], path: '', source: 'Editor settings', detail: `Godot ${m[1]} has been run on this PC` });
  }
  return found;
}

function defaultEnv() {
  const home = os.homedir();
  const e = process.env;
  return {
    regQuery,
    home,
    appData: e.APPDATA || path.join(home, 'AppData', 'Roaming'),
    localAppData: e.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
    programData: e.ProgramData || 'C:\\ProgramData',
    programFiles: e.ProgramFiles || 'C:\\Program Files',
    programFilesX86: e['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    desktop: path.join(home, 'Desktop'),
    downloads: path.join(home, 'Downloads'),
    documents: path.join(home, 'Documents'),
  };
}

// Engines GOLEM has installed, with their exact program paths.
async function fromGolem(golem) {
  if (!golem) return [];
  return golem.engines.map((e) => ({
    name: 'Godot Engine',
    category: 'Engine',
    version: e.mono ? `${e.version}-mono` : e.version, // .NET builds are separate installs
    path: path.dirname(e.exe),
    exe: e.exe,
    source: 'GOLEM',
    detail: [e.name, e.mono ? '.NET (C#) build' : ''].filter(Boolean).join(', '),
  }));
}

async function detectInstalled(overrides = {}) {
  if (process.platform !== 'win32' && !overrides.regQuery) return [];
  const env = { ...defaultEnv(), ...overrides };
  // GOLEM (GodotHub): its engines, and its engine scan folders as extra search folders.
  // A fake environment (tests) only sees GOLEM data when it brings its own.
  const golem = overrides.golemPaths ? await golemLib.readGolem(overrides.golemPaths).catch(() => null)
    : overrides.regQuery ? null : await golemLib.readGolem().catch(() => null);
  if (golem && golem.versionScanDirs.length) env.extraRoots = [...(env.extraRoots || []), ...golem.versionScanDirs];
  const parts = await Promise.all([fromUninstallRegistry(env), fromUnreal(env), fromUnityHub(env), fromSteam(env), fromGolem(golem), fromPortable(env)].map((p) => p.catch(() => [])));
  const all = parts.flat();
  await addUnrealVersions(all);
  return sortItems(dedupe(all));
}

// Unreal installs carry their exact version in Engine/Build/Build.version.
async function addUnrealVersions(items) {
  for (const item of items) {
    if (item.name !== 'Unreal Engine' || !item.path) continue;
    const b = await readJson(path.join(item.path, 'Engine', 'Build', 'Build.version'));
    if (b && Number.isInteger(b.MajorVersion)) item.version = [b.MajorVersion, b.MinorVersion, b.PatchVersion].filter((n) => n != null).join('.');
    else if (!item.version) item.version = (path.basename(item.path).match(/^UE_(\d+\.\d+)/) || [])[1] || '';
  }
}

// Merge duplicates (same tool + version), preferring entries that know a path.
function dedupe(items) {
  const byKey = new Map();
  for (const item of items) {
    const key = `${item.name}|${item.version}`.toLowerCase();
    const cur = byKey.get(key);
    if (!cur) byKey.set(key, { ...item, sources: [...new Set([...(item.sources || []), item.source].filter(Boolean))] });
    else {
      for (const s of item.sources || [item.source]) if (s && !cur.sources.includes(s)) cur.sources.push(s);
      if (!cur.path && item.path) cur.path = item.path;
      if (!cur.exe && item.exe) cur.exe = item.exe;
    }
  }
  return [...byKey.values()];
}

function sortItems(items) {
  const order = (c) => (c === 'Engine' ? 0 : c === 'Launcher' ? 1 : 2);
  return items.sort((a, b) => order(a.category) - order(b.category) || a.category.localeCompare(b.category) || a.name.localeCompare(b.name) || String(b.version).localeCompare(String(a.version), undefined, { numeric: true }));
}

// Names the app knows, for autocomplete when adding a tool by hand.
const KNOWN_NAMES = [...new Set([...RULES.map((r) => r[1]), ...PORTABLE.map((r) => r[1])])].sort();
const KNOWN_CATEGORIES = Object.fromEntries([...RULES, ...PORTABLE].map((r) => [r[1], r[2]]));

// Does an installed version satisfy a project's required version?
// "5.4" matches "5.4.4"; "2022.3.10f1" needs an exact match.
function versionMatches(required, installed) {
  if (!required) return true;
  if (!installed) return false;
  const r = required.toLowerCase();
  const i = installed.toLowerCase();
  return i === r || i.startsWith(r + '.') || i.startsWith(r + '-');
}

module.exports = { detectInstalled, inspectPath, sortItems, versionMatches, classify, parseReg, KNOWN_NAMES, KNOWN_CATEGORIES };
