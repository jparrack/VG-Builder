'use strict';
// Read-only integration with GOLEM (formerly GodotHub, github.com/Rykode/Golem),
// a launcher that installs Godot versions side by side and assigns one to each
// project. Its files (Windows):
//   %APPDATA%\Ryko.GodotHub\godot-versions.json            installed engines
//   %APPDATA%\Ryko.GodotHub\workspaces.json                  workspace list
//   %APPDATA%\Ryko.GodotHub\workspaces\<id>\projects.json    projects + assigned version
//   %APPDATA%\Ryko.GodotHub\workspaces\<id>\settings.json    scan folders
//   %LOCALAPPDATA%\GodotHub\godothub.exe                      the app (also a CLI: `open <path>`)
// VG Builder never writes these: GOLEM may be running, and it is their owner.
// VGB_GOLEM_DIR (tests / self-checks) replaces the data folder.

const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

function defaultPaths() {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  return {
    dataDir: process.env.VGB_GOLEM_DIR || path.join(appData, 'Ryko.GodotHub'),
    appDir: path.join(local, 'GodotHub'),
  };
}

async function readJson(file) {
  try {
    return JSON.parse((await fsp.readFile(file, 'utf8')).replace(/^﻿/, ''));
  } catch {
    return null; // missing, unreadable or mid-write: treat as absent
  }
}

// Settings hold folder lists as a string; allow newline/semicolon-separated values or arrays.
const folderList = (v) => (Array.isArray(v) ? v : String(v || '').split(/[\r\n;|]+/)).map((s) => String(s).trim()).filter(Boolean);

const normPath = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '').toLowerCase();

// "4.3-stable-mono" -> { version: "4.3-stable", mono: true }
function splitTag(tag, isMono) {
  const t = String(tag || '');
  const mono = !!isMono || /[-_](mono|dotnet|\.net)$/i.test(t);
  return { version: t.replace(/[-_](mono|dotnet|\.net)$/i, ''), mono };
}

async function readGolem(paths = defaultPaths()) {
  const { dataDir, appDir } = paths;
  const exe = path.join(appDir, 'godothub.exe');
  const launcher = await readJson(path.join(appDir, 'launcher.json'));
  const versions = await readJson(path.join(dataDir, 'godot-versions.json'));
  const ws = await readJson(path.join(dataDir, 'workspaces.json'));
  const found = fs.existsSync(dataDir) || fs.existsSync(exe);
  const result = {
    found,
    exe: fs.existsSync(exe) ? exe : null,
    appVersion: (launcher && typeof launcher.current === 'string' && launcher.current) || '',
    engines: [],
    projects: [],
    versionScanDirs: [],
    projectScanDirs: [],
  };
  if (!found) return result;

  for (const v of Array.isArray(versions) ? versions : []) {
    if (!v || typeof v.executable_path !== 'string' || !v.executable_path) continue;
    const { version, mono } = splitTag(v.tag || v.version, v.is_mono);
    result.engines.push({
      tag: String(v.tag || v.version || ''),
      version,
      mono,
      exe: v.executable_path,
      name: typeof v.custom_name === 'string' && v.custom_name ? v.custom_name : '',
    });
  }

  const workspaces = ws && Array.isArray(ws.workspaces) ? ws.workspaces : [];
  // Workspace folders that exist even if workspaces.json is missing or behind.
  const wsDir = path.join(dataDir, 'workspaces');
  const ids = new Set(workspaces.map((w) => String(w.id)));
  for (const d of await fsp.readdir(wsDir, { withFileTypes: true }).catch(() => [])) if (d.isDirectory()) ids.add(d.name);
  const seenDirs = new Set();
  for (const id of ids) {
    if (!/^[\w-]+$/.test(id)) continue;
    const meta = workspaces.find((w) => String(w.id) === id) || {};
    const dir = path.join(wsDir, id);
    const store = await readJson(path.join(dir, 'projects.json'));
    for (const p of store && Array.isArray(store.projects) ? store.projects : []) {
      if (!p || typeof p.path !== 'string' || !p.path) continue;
      result.projects.push({
        name: String(p.name || path.basename(p.path)),
        path: p.path,
        godotVersion: typeof p.godot_version === 'string' ? p.godot_version : '',
        workspace: String(meta.name || ''),
        missing: !!p.missing || !fs.existsSync(p.path),
        lastOpened: p.last_opened || null,
      });
    }
    const settings = await readJson(path.join(dir, 'settings.json'));
    if (settings) {
      for (const d of folderList(settings.version_scan_dirs)) if (!seenDirs.has('v' + normPath(d))) { seenDirs.add('v' + normPath(d)); result.versionScanDirs.push(d); }
      for (const d of folderList(settings.project_scan_dirs)) if (!seenDirs.has('p' + normPath(d))) { seenDirs.add('p' + normPath(d)); result.projectScanDirs.push(d); }
      if (typeof settings.download_dir === 'string' && settings.download_dir.trim() && !seenDirs.has('v' + normPath(settings.download_dir))) {
        seenDirs.add('v' + normPath(settings.download_dir));
        result.versionScanDirs.push(settings.download_dir.trim());
      }
    }
  }
  return result;
}

// GOLEM's record of a project folder, or null.
function findProject(golem, root) {
  if (!golem || !golem.projects.length) return null;
  const n = normPath(root);
  return golem.projects.find((p) => normPath(p.path) === n) || null;
}

// The installed GOLEM engine for an assigned tag ("4.3-stable", "4.3-stable-mono").
function engineForTag(golem, tag) {
  if (!golem || !tag) return null;
  const t = String(tag).toLowerCase();
  return golem.engines.find((e) => e.tag.toLowerCase() === t) || null;
}

module.exports = { readGolem, findProject, engineForTag, splitTag, folderList, defaultPaths };
