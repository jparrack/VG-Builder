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

// One-file installer: VG-Builder-Setup-<version>-win-<arch>.exe, made with
// IExpress (built into Windows). It carries the zip and a small script that
// unpacks it to %LOCALAPPDATA%\Temp and starts "VG Builder.exe", which shows
// the usual Install / Update prompt. The unpacked copy is deleted by the
// installed app on its next start (the "vgbuilder-update-" prefix).
//
// Unlike VG Builder.exe, the setup exe is a new unsigned file each release, so
// Smart App Control decides on it case by case (cloud reputation). The zip is
// still published for that case and for in-app updates.
function buildSetupExe(zip, stageName) {
  const iexpress = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'iexpress.exe');
  if (!fs.existsSync(iexpress)) {
    console.log('IExpress not found: skipping the setup exe.');
    return;
  }
  // IExpress can't cope with spaces in paths (the project folder has one), so
  // build in a space-free temp folder and move the result into dist/.
  const work = path.join(require('node:os').tmpdir(), `vgbuilder-setup-build-${arch}`);
  if (/\s/.test(work)) throw new Error(`The temp folder path has a space, which IExpress can't handle: ${work}`);
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  fs.copyFileSync(zip, path.join(work, 'VG-Builder.zip'));
  fs.writeFileSync(path.join(work, 'setup.cmd'), [
    '@echo off',
    'setlocal',
    `title VG Builder ${pkg.version} setup`,
    'echo Preparing VG Builder setup, one moment...',
    'set "D=%LOCALAPPDATA%\\Temp\\vgbuilder-update-setup-%RANDOM%%RANDOM%"',
    'mkdir "%D%" || goto fail',
    '"%SystemRoot%\\System32\\tar.exe" -xf "%~dp0VG-Builder.zip" -C "%D%" || goto fail',
    `start "" "%D%\\${stageName}\\VG Builder.exe"`,
    'exit /b 0',
    ':fail',
    'echo Setup could not unpack VG Builder. Download the .zip from the release page instead.',
    'pause',
    'exit /b 1',
    '',
  ].join('\r\n'));
  const out = path.join(ROOT, 'dist', `VG-Builder-Setup-${pkg.version}-win-${arch}.exe`);
  const built = path.join(work, 'setup.exe');
  fs.rmSync(out, { force: true });
  const sed = [
    '[Version]', 'Class=IEXPRESS', 'SEDVersion=3',
    '[Options]', 'PackagePurpose=InstallApp', 'ShowInstallProgramWindow=1', 'HideExtractAnimation=0',
    'UseLongFileName=1', 'InsideCompressed=0', 'CAB_FixedSize=0', 'CAB_ResvCodeSigning=0', 'RebootMode=N',
    'InstallPrompt=%InstallPrompt%', 'DisplayLicense=%DisplayLicense%', 'FinishMessage=%FinishMessage%',
    'TargetName=%TargetName%', 'FriendlyName=%FriendlyName%', 'AppLaunched=%AppLaunched%',
    'PostInstallCmd=%PostInstallCmd%', 'AdminQuietInstCmd=%AdminQuietInstCmd%', 'UserQuietInstCmd=%UserQuietInstCmd%',
    'SourceFiles=SourceFiles',
    '[Strings]', 'InstallPrompt=', 'DisplayLicense=', 'FinishMessage=',
    `TargetName=${built}`, `FriendlyName=VG Builder ${pkg.version} setup`, 'AppLaunched=setup.cmd', // IExpress runs a bare .cmd; "cmd /c setup.cmd" silently does nothing
    'PostInstallCmd=<None>', 'AdminQuietInstCmd=', 'UserQuietInstCmd=',
    'FILE0="VG-Builder.zip"', 'FILE1="setup.cmd"',
    '[SourceFiles]', `SourceFiles0=${work}\\`,
    '[SourceFiles0]', '%FILE0%=', '%FILE1%=',
    '',
  ].join('\r\n');
  const sedFile = path.join(work, 'setup.sed');
  fs.writeFileSync(sedFile, sed, 'ascii');
  console.log('Building setup exe with IExpress…');
  execFileSync(iexpress, ['/N', '/Q', sedFile], { windowsHide: true });
  if (!fs.existsSync(built)) throw new Error('IExpress did not produce the setup exe.');
  fs.copyFileSync(built, out);
  fs.rmSync(work, { recursive: true, force: true });
  console.log(`Wrote ${out} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
}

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

  buildSetupExe(zip, name);
})().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
