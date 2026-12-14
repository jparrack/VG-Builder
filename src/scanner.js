'use strict';
// Walks a project folder, classifies files, and infers which tools were used.

const fsp = require('node:fs').promises;
const fs = require('node:fs');
const path = require('node:path');

// Generated / cache / VCS folders of common engines and toolchains.
const SKIP_DIRS = new Set([
  '.git', '.svn', '.hg', '.plastic', '.vgbuilder', '.vs', '.vscode', '.idea', 'node_modules', '__pycache__',
  // Unity
  'library', 'temp', 'logs', 'obj', 'usersettings',
  // Unreal
  'binaries', 'intermediate', 'deriveddatacache', 'saved',
  // Godot
  '.godot', '.import',
]);
const SKIP_EXTS = new Set(['.meta', '.import', '.tmp', '.bak', '.blend1', '.blend2']);
const SKIP_FILES = new Set(['desktop.ini', 'thumbs.db', '.ds_store']);

const CATEGORY_EXTS = {
  model: ['fbx', 'obj', 'blend', 'gltf', 'glb', 'dae', '3ds', 'max', 'ma', 'mb', 'c4d', 'usd', 'usda', 'usdc', 'usdz', 'stl', 'ply', 'abc', 'ztl', 'zpr', 'hip', 'hipnc', 'vox'],
  texture: ['png', 'jpg', 'jpeg', 'tga', 'tif', 'tiff', 'exr', 'hdr', 'psd', 'psb', 'bmp', 'webp', 'dds', 'ktx', 'ktx2', 'gif', 'svg', 'kra', 'aseprite', 'ase', 'xcf', 'afphoto', 'afdesign', 'clip', 'ai', 'ico', 'avif'],
  material: ['sbsar', 'sbs', 'spp', 'mat', 'shadergraph', 'material', 'tres'],
  audio: ['wav', 'mp3', 'ogg', 'flac', 'aif', 'aiff', 'm4a', 'opus', 'bank', 'fsb', 'bnk', 'wem', 'flp', 'als', 'rpp', 'aup3', 'cpr', 'mid', 'midi', 'fspro', 'wproj'],
  video: ['mp4', 'mov', 'webm', 'avi', 'mkv', 'ogv'],
  animation: ['anim', 'controller', 'spine', 'skel', 'bvh', 'atlas'],
  level: ['umap', 'unity', 'tscn', 'scn', 'tmx', 'tmj', 'tsx', 'ldtk', 'prefab'],
  engine: ['uasset', 'asset', 'uproject', 'godot', 'yyp', 'yy', 'res'],
  code: ['cs', 'cpp', 'c', 'h', 'hpp', 'gd', 'py', 'js', 'ts', 'lua', 'rs', 'go', 'java', 'hlsl', 'glsl', 'shader', 'compute', 'usf', 'ush', 'gdshader', 'json', 'xml', 'yaml', 'yml', 'ini', 'cfg', 'toml', 'sln', 'csproj'],
  font: ['ttf', 'otf', 'woff', 'woff2', 'fnt'],
  doc: ['md', 'txt', 'pdf', 'doc', 'docx', 'rtf', 'xlsx', 'csv'],
};
const EXT_TO_CATEGORY = new Map();
for (const [cat, exts] of Object.entries(CATEGORY_EXTS)) for (const e of exts) if (!EXT_TO_CATEGORY.has('.' + e)) EXT_TO_CATEGORY.set('.' + e, cat);

const categorize = (ext) => EXT_TO_CATEGORY.get(ext) || 'other';

async function scanProject(root, { limit = 50000 } = {}) {
  const files = [];
  let truncated = false;

  async function walk(dir, relDir) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return; // unreadable folder: skip
    }
    const subdirs = [];
    const batch = [];
    for (const ent of entries) {
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name.toLowerCase())) subdirs.push([path.join(dir, ent.name), rel]);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (SKIP_EXTS.has(ext) || SKIP_FILES.has(ent.name.toLowerCase())) continue;
        if (files.length + batch.length >= limit) {
          truncated = true;
          break;
        }
        batch.push({ full: path.join(dir, ent.name), rel, name: ent.name, ext });
      }
    }
    const stats = await Promise.all(batch.map((b) => fsp.stat(b.full).catch(() => null)));
    batch.forEach((b, i) => {
      const st = stats[i];
      if (!st) return;
      files.push({ rel: b.rel, name: b.name, ext: b.ext, category: categorize(b.ext), size: st.size, mtime: st.mtimeMs });
    });
    for (const [full, rel] of subdirs) {
      if (truncated) return;
      await walk(full, rel);
    }
  }

  await walk(root, '');
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return { files, truncated, limit };
}

// ---------------------------------------------------------------- detection

const EXT_TOOLS = [
  [['.blend'], 'Blender', '3D / DCC', 'https://www.blender.org'],
  [['.ma', '.mb'], 'Autodesk Maya', '3D / DCC', 'https://www.autodesk.com/products/maya'],
  [['.max'], 'Autodesk 3ds Max', '3D / DCC', 'https://www.autodesk.com/products/3ds-max'],
  [['.c4d'], 'Cinema 4D', '3D / DCC', 'https://www.maxon.net/cinema-4d'],
  [['.hip', '.hipnc', '.hiplc'], 'Houdini', '3D / DCC', 'https://www.sidefx.com'],
  [['.ztl', '.zpr'], 'ZBrush', '3D / DCC', 'https://www.maxon.net/zbrush'],
  [['.vox'], 'MagicaVoxel', '3D / DCC', 'https://ephtracy.github.io'],
  [['.spp'], 'Substance 3D Painter', 'Texturing', 'https://www.adobe.com/products/substance3d-painter.html'],
  [['.sbs', '.sbsar'], 'Substance 3D Designer', 'Texturing', 'https://www.adobe.com/products/substance3d-designer.html'],
  [['.psd', '.psb'], 'Adobe Photoshop', '2D / Art', 'https://www.adobe.com/products/photoshop.html'],
  [['.ai'], 'Adobe Illustrator', '2D / Art', 'https://www.adobe.com/products/illustrator.html'],
  [['.kra'], 'Krita', '2D / Art', 'https://krita.org'],
  [['.xcf'], 'GIMP', '2D / Art', 'https://www.gimp.org'],
  [['.aseprite', '.ase'], 'Aseprite', '2D / Art', 'https://www.aseprite.org'],
  [['.afphoto', '.afdesign'], 'Affinity', '2D / Art', 'https://affinity.serif.com'],
  [['.clip'], 'Clip Studio Paint', '2D / Art', 'https://www.clipstudio.net'],
  [['.spine'], 'Spine', 'Animation', 'https://esotericsoftware.com'],
  [['.tmx', '.tmj', '.tiled-project'], 'Tiled', 'Level design', 'https://www.mapeditor.org'],
  [['.ldtk'], 'LDtk', 'Level design', 'https://ldtk.io'],
  [['.flp'], 'FL Studio', 'Audio', 'https://www.image-line.com'],
  [['.als'], 'Ableton Live', 'Audio', 'https://www.ableton.com'],
  [['.rpp'], 'REAPER', 'Audio', 'https://www.reaper.fm'],
  [['.aup3', '.aup'], 'Audacity', 'Audio', 'https://www.audacityteam.org'],
  [['.cpr'], 'Cubase', 'Audio', 'https://www.steinberg.net/cubase'],
  [['.fspro', '.bank'], 'FMOD Studio', 'Audio middleware', 'https://www.fmod.com'],
  [['.wproj', '.bnk', '.wem'], 'Wwise', 'Audio middleware', 'https://www.audiokinetic.com'],
  [['.sln', '.csproj', '.vcxproj'], 'Visual Studio', 'IDE', 'https://visualstudio.microsoft.com'],
  [['.code-workspace'], 'Visual Studio Code', 'IDE', 'https://code.visualstudio.com'],
];

async function readText(file, max = 256 * 1024) {
  try {
    const st = await fsp.stat(file);
    if (st.size > max) return null;
    return await fsp.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

async function readJsonSafe(file) {
  const t = await readText(file);
  if (t == null) return null;
  try {
    return JSON.parse(t.replace(/^﻿/, ''));
  } catch {
    return null;
  }
}

async function detectTools(root, files) {
  const found = new Map();
  const add = (name, category, extra = {}) => {
    const key = name.toLowerCase();
    const cur = found.get(key);
    if (cur) {
      if (extra.evidence) cur.evidence.push(extra.evidence);
      if (extra.version && !cur.version) cur.version = extra.version;
      return;
    }
    found.set(key, { name, category, version: extra.version || '', url: extra.url || '', evidence: extra.evidence ? [extra.evidence] : [] });
  };

  // By file extension
  const extCounts = new Map();
  for (const f of files) extCounts.set(f.ext, (extCounts.get(f.ext) || 0) + 1);
  for (const [exts, name, category, url] of EXT_TOOLS) {
    const hits = exts.filter((e) => extCounts.get(e)).map((e) => `${extCounts.get(e)} ${e} file(s)`);
    if (hits.length) add(name, category, { url, evidence: hits.join(', ') });
  }

  const top = files.filter((f) => !f.rel.includes('/'));
  const has = (rel) => files.some((f) => f.rel.toLowerCase() === rel.toLowerCase());

  // Unreal Engine
  for (const f of top.filter((f) => f.ext === '.uproject')) {
    const j = await readJsonSafe(path.join(root, f.rel));
    const assoc = j && typeof j.EngineAssociation === 'string' ? j.EngineAssociation : '';
    const version = /^\d+(\.\d+)*$/.test(assoc) ? assoc : '';
    add('Unreal Engine', 'Engine', { version, url: 'https://www.unrealengine.com', evidence: f.rel + (assoc && !version ? ` (custom build ${assoc})` : '') });
    for (const p of (j && Array.isArray(j.Plugins) ? j.Plugins : [])) {
      if (p && p.Enabled && typeof p.Name === 'string') add(p.Name, 'Plugin', { evidence: `enabled in ${f.rel}` });
    }
  }
  const uePlugins = new Set(files.filter((f) => /^plugins\/[^/]+\/[^/]+\.uplugin$/i.test(f.rel)).map((f) => f.rel));
  for (const rel of uePlugins) add(path.basename(rel, path.extname(rel)), 'Plugin', { evidence: rel });

  // Unity
  if (has('ProjectSettings/ProjectVersion.txt')) {
    const t = (await readText(path.join(root, 'ProjectSettings', 'ProjectVersion.txt'))) || '';
    const m = t.match(/m_EditorVersion:\s*(\S+)/);
    add('Unity', 'Engine', { version: m ? m[1] : '', url: 'https://unity.com', evidence: 'ProjectSettings/ProjectVersion.txt' });
    const manifest = await readJsonSafe(path.join(root, 'Packages', 'manifest.json'));
    const deps = manifest && manifest.dependencies && typeof manifest.dependencies === 'object' ? manifest.dependencies : {};
    for (const [pkg, ver] of Object.entries(deps)) {
      // Skip built-in modules; keep render pipelines and third-party packages.
      if (pkg.startsWith('com.unity.modules.') || ['com.unity.ugui', 'com.unity.ide.rider', 'com.unity.ide.visualstudio', 'com.unity.ide.vscode', 'com.unity.test-framework', 'com.unity.timeline', 'com.unity.collab-proxy'].includes(pkg)) continue;
      add(pkg, pkg.startsWith('com.unity.') ? 'Plugin' : 'Library', { version: typeof ver === 'string' && /^\d/.test(ver) ? ver : '', evidence: 'Packages/manifest.json' });
    }
  }

  // Godot
  if (has('project.godot')) {
    const t = (await readText(path.join(root, 'project.godot'))) || '';
    const m = t.match(/config\/features\s*=\s*PackedStringArray\("(\d+(?:\.\d+)*)"/);
    const legacy = /config_version\s*=\s*4/.test(t) ? '3.x' : '';
    add('Godot Engine', 'Engine', { version: m ? m[1] : legacy, url: 'https://godotengine.org', evidence: 'project.godot' });
    for (const f of files.filter((f) => /^addons\/[^/]+\/plugin\.cfg$/i.test(f.rel))) {
      const c = (await readText(path.join(root, f.rel))) || '';
      const name = (c.match(/^name\s*=\s*"([^"]+)"/m) || [])[1] || f.rel.split('/')[1];
      const version = (c.match(/^version\s*=\s*"([^"]+)"/m) || [])[1] || '';
      add(name, 'Plugin', { version, evidence: f.rel });
    }
  }

  // Other engines / frameworks
  if (top.some((f) => f.ext === '.yyp')) add('GameMaker', 'Engine', { url: 'https://gamemaker.io', evidence: '.yyp project file' });
  if (has('game.project')) add('Defold', 'Engine', { url: 'https://defold.com', evidence: 'game.project' });
  if (has('conf.lua') && has('main.lua')) add('LÖVE', 'Engine', { url: 'https://love2d.org', evidence: 'conf.lua + main.lua' });
  if (has('Cargo.toml')) {
    const t = (await readText(path.join(root, 'Cargo.toml'))) || '';
    const m = t.match(/^\s*bevy\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/m);
    if (m) add('Bevy', 'Engine', { version: m[1] || m[2] || '', url: 'https://bevyengine.org', evidence: 'Cargo.toml' });
    add('Rust', 'Language', { url: 'https://www.rust-lang.org', evidence: 'Cargo.toml' });
  }
  if (has('package.json')) {
    const j = await readJsonSafe(path.join(root, 'package.json'));
    const deps = { ...(j && j.dependencies), ...(j && j.devDependencies) };
    for (const [name, ver] of Object.entries(deps)) {
      add(name, 'Library', { version: String(ver).replace(/^[\^~]/, ''), evidence: 'package.json' });
    }
  }

  // Version control
  if (fs.existsSync(path.join(root, '.git'))) add('Git', 'Version control', { url: 'https://git-scm.com', evidence: '.git folder' });
  if (has('.gitattributes')) {
    const t = (await readText(path.join(root, '.gitattributes'))) || '';
    if (/filter=lfs/.test(t)) add('Git LFS', 'Version control', { url: 'https://git-lfs.com', evidence: '.gitattributes' });
  }
  if (fs.existsSync(path.join(root, '.plastic'))) add('Unity Version Control (Plastic SCM)', 'Version control', { evidence: '.plastic folder' });
  if (has('.p4config') || has('.p4ignore')) add('Perforce Helix Core', 'Version control', { url: 'https://www.perforce.com', evidence: 'p4 config' });

  return [...found.values()].map((t) => ({ ...t, evidence: t.evidence.slice(0, 3).join('; ') }));
}

module.exports = { scanProject, detectTools, categorize, CATEGORY_EXTS };
