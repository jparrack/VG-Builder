'use strict';
// Explorer's right-click entries, registered per user (HKCU, no admin rights):
//   a folder, or the empty space inside one  "Edit design doc with VG Builder"
//   gdd.json                                 "Edit design doc with VG Builder"
//   .md / .markdown notes                    "Edit with VG Builder"
// Each runs VG Builder with --gdd "<path>". On Windows 11 they're under
// "Show more options" (or Shift+right-click), like other classic entries.

const { execFile } = require('node:child_process');
const path = require('node:path');

const ROOT = 'HKCU\\Software\\Classes';
const VERB = 'VGBuilder.EditGdd';

// The logo ships next to the app's code; the exe itself has Electron's icon.
const iconFor = (exe) => path.win32.join(path.win32.dirname(exe), 'resources', 'app', 'src', 'assets', 'icon.ico');

function entries(exe) {
  const cmd = (arg) => `"${exe}" --gdd "${arg}"`;
  const icon = `"${iconFor(exe)}"`;
  const doc = 'Edit design doc with VG Builder';
  return [
    { key: `Directory\\shell\\${VERB}`, label: doc, icon, command: cmd('%1') },
    { key: `Directory\\Background\\shell\\${VERB}`, label: doc, icon, command: cmd('%V') },
    { key: `SystemFileAssociations\\.json\\shell\\${VERB}`, label: doc, icon, command: cmd('%1'), appliesTo: 'System.FileName:="gdd.json"' },
    { key: `SystemFileAssociations\\.md\\shell\\${VERB}`, label: 'Edit with VG Builder', icon, command: cmd('%1') },
    { key: `SystemFileAssociations\\.markdown\\shell\\${VERB}`, label: 'Edit with VG Builder', icon, command: cmd('%1') },
  ];
}

const reg = (args) =>
  new Promise((resolve, reject) => execFile('reg', args, { windowsHide: true }, (err, out, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve(out))));

async function register(exe, root = ROOT) {
  for (const e of entries(exe)) {
    const k = `${root}\\${e.key}`;
    await reg(['add', k, '/ve', '/t', 'REG_SZ', '/d', e.label, '/f']);
    await reg(['add', k, '/v', 'Icon', '/t', 'REG_SZ', '/d', e.icon, '/f']);
    if (e.appliesTo) await reg(['add', k, '/v', 'AppliesTo', '/t', 'REG_SZ', '/d', e.appliesTo, '/f']);
    await reg(['add', `${k}\\command`, '/ve', '/t', 'REG_SZ', '/d', e.command, '/f']);
  }
}

async function unregister(root = ROOT) {
  for (const e of entries('x')) await reg(['delete', `${root}\\${e.key}`, '/f']).catch(() => {});
}

module.exports = { entries, iconFor, register, unregister, ROOT, VERB };
