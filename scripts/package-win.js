'use strict';
// Builds dist/VG-Builder-<version>-win-<arch>.zip
//
// Layout: the official Electron release, unmodified except that electron.exe is
// renamed to "VG Builder.exe" (renaming doesn't change the file's bytes), plus
// our code in resources/app. Keeping the exe identical to Electron's release is
// what lets Windows Smart App Control run it; electron-builder edits the exe
// (icon/version resources), which gives it an unknown hash that SAC blocks.
//
// Usage: node scripts/package-win.js [--arch x64|arm64]

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));
const electronVersion = require(path.join(ROOT, 'node_modules', 'electron', 'package.json')).version;
const argArch = process.argv.indexOf('--arch');
const arch = argArch > 0 ? process.argv[argArch + 1] : process.arch;
if (!['x64', 'arm64', 'ia32'].includes(arch)) throw new Error(`Unsupported arch: ${arch}`);

const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');

async function electronDist() {
  const local = path.join(ROOT, 'node_modules', 'electron', 'dist');
  if (arch === process.arch && fs.existsSync(path.join(local, 'electron.exe'))) return local;
  // Other architectures: fetch the official release zip (cached by @electron/get).
  const { downloadArtifact } = require(path.join(ROOT, 'node_modules', '@electron', 'get'));
  console.log(`Downloading Electron ${electronVersion} win32-${arch}…`);
  const zip = await downloadArtifact({ version: electronVersion, platform: 'win32', arch, artifactName: 'electron' });
  const out = path.join(ROOT, 'build', `electron-${electronVersion}-win32-${arch}`);
  if (!fs.existsSync(path.join(out, 'electron.exe'))) {
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    execFileSync(tar, ['-xf', zip, '-C', out]);
  }
  return out;
}

(async () => {
  const dist = await electronDist();
  const name = `VG Builder-win-${arch}`;
  const stage = path.join(ROOT, 'build', name);
  console.log(`Staging ${stage}`);
  fs.rmSync(stage, { recursive: true, force: true });
  fs.cpSync(dist, stage, { recursive: true });

  fs.rmSync(path.join(stage, 'resources', 'default_app.asar'), { force: true });
  fs.renameSync(path.join(stage, 'electron.exe'), path.join(stage, 'VG Builder.exe'));

  const appDir = path.join(stage, 'resources', 'app');
  fs.cpSync(path.join(ROOT, 'src'), path.join(appDir, 'src'), { recursive: true });
  const { name: n, productName, version, description, main } = pkg;
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: n, productName, version, description, main, private: true }, null, 2));

  fs.writeFileSync(path.join(stage, 'README - how to install.txt'), [
    `VG Builder ${pkg.version}`,
    '',
    '1. Extract this whole folder from the zip (right-click the zip > Extract All).',
    '   Running it from inside the zip will not work.',
    '2. Double-click "VG Builder.exe" and choose Install.',
    '',
    'It installs for your user only (no admin needed) into',
    '%LOCALAPPDATA%\\Programs\\VG Builder, with Start menu and desktop shortcuts.',
    'After installing you can delete the extracted folder and the zip.',
    '',
    'To update: run a newer "VG Builder.exe" the same way and choose Update.',
    'To uninstall: Settings > Apps > Installed apps > VG Builder > Uninstall.',
    '',
    'Command line: "VG Builder.exe" --install --silent   /   --uninstall --silent',
    '',
  ].join('\r\n'));

  // The whole approach depends on the exe being byte-identical to Electron's.
  const a = sha256(path.join(dist, 'electron.exe'));
  const b = sha256(path.join(stage, 'VG Builder.exe'));
  if (a !== b) throw new Error('VG Builder.exe differs from the official electron.exe');
  console.log(`exe sha256 ${b} (identical to Electron ${electronVersion} win32-${arch})`);

  fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });
  const zip = path.join(ROOT, 'dist', `VG-Builder-${pkg.version}-win-${arch}.zip`);
  fs.rmSync(zip, { force: true });
  execFileSync(tar, ['-a', '-c', '-f', zip, '-C', path.join(ROOT, 'build'), name]);
  console.log(`Wrote ${zip} (${(fs.statSync(zip).size / 1048576).toFixed(1)} MB)`);

  // Checksum for in-app updates: upload it next to the zip on the GitHub release.
  const sumFile = `${zip}.sha256`;
  const sum = sha256(zip);
  fs.writeFileSync(sumFile, `${sum}  ${path.basename(zip)}\n`);
  console.log(`Wrote ${sumFile}\nsha256 ${sum}`);
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
