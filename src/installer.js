'use strict';
// Self-install for the portable build. The app ships as the official, unmodified
// Electron executable renamed to "VG Builder.exe" with our code in resources/app.
// Leaving the executable byte-for-byte unchanged keeps the reputation Windows
// Smart App Control uses, so no installer exe or script is needed: the app
// copies itself per-user, creates shortcuts and registers an uninstall entry.

const { app, dialog, shell } = require('electron');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const shellMenu = require('./shellmenu');

const APP_NAME = 'VG Builder';
const EXE_NAME = 'VG Builder.exe';
const UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\VGBuilder';
const AUMID = 'app.vgbuilder.desktop';

const installDir = () => path.join(process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'), 'Programs', APP_NAME);
const installedExe = () => path.join(installDir(), EXE_NAME);
// App settings > "Edit with VG Builder" in Explorer (default on).
function explorerMenuWanted() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'config.json'), 'utf8'));
    return !(c && c.prefs && c.prefs.explorerMenu === false);
  } catch {
    return true;
  }
}
const installedIcon = () => shellMenu.iconFor(installedExe());
const currentDir = () => path.dirname(process.execPath);
const shortcutPaths = () => [
  path.join(app.getPath('desktop'), `${APP_NAME}.lnk`),
  path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${APP_NAME}.lnk`),
];

const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
// Portable build = packaged, on Windows, with our layout (resources/app next to the exe).
const isPortableBuild = () => process.platform === 'win32' && app.isPackaged && fs.existsSync(path.join(currentDir(), 'resources', 'app', 'package.json'));
const isInstalledCopy = () => samePath(currentDir(), installDir());

function installedVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(installDir(), 'resources', 'app', 'package.json'), 'utf8')).version || null;
  } catch {
    return null;
  }
}

const reg = (args) =>
  new Promise((resolve, reject) => execFile('reg', args, { windowsHide: true }, (err, _o, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve())));

async function dirSizeKB(dir) {
  let total = 0;
  const walk = async (d) => {
    for (const e of await fsp.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else total += (await fsp.stat(p)).size;
    }
  };
  await walk(dir).catch(() => {});
  return Math.round(total / 1024);
}

async function install() {
  const src = currentDir();
  const dest = installDir();
  await fsp.mkdir(dest, { recursive: true });
  // Replace the app code wholesale so deleted files don't linger after an update.
  await fsp.rm(path.join(dest, 'resources', 'app'), { recursive: true, force: true });
  try {
    await fsp.cp(src, dest, { recursive: true, force: true });
  } catch (e) {
    if (['EBUSY', 'EPERM'].includes(e.code)) throw Object.assign(new Error('The installed copy of VG Builder is running. Close it and try again.'), { code: 'IN_USE' });
    throw e;
  }
  const exe = installedExe();
  for (const lnk of shortcutPaths()) {
    await fsp.mkdir(path.dirname(lnk), { recursive: true });
    shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', { target: exe, cwd: dest, description: 'Track game assets and tools', icon: installedIcon(), iconIndex: 0, appUserModelId: AUMID });
  }
  const v = (name, type, data) => reg(['add', UNINSTALL_KEY, '/v', name, '/t', type, '/d', String(data), '/f']);
  await v('DisplayName', 'REG_SZ', APP_NAME);
  await v('DisplayVersion', 'REG_SZ', app.getVersion());
  await v('Publisher', 'REG_SZ', APP_NAME);
  await v('InstallLocation', 'REG_SZ', dest);
  await v('DisplayIcon', 'REG_SZ', installedIcon());
  await v('UninstallString', 'REG_SZ', `"${exe}" --uninstall`);
  await v('QuietUninstallString', 'REG_SZ', `"${exe}" --uninstall --silent`);
  await v('NoModify', 'REG_DWORD', 1);
  await v('NoRepair', 'REG_DWORD', 1);
  await v('EstimatedSize', 'REG_DWORD', await dirSizeKB(dest));
  // Explorer's "Edit design doc with VG Builder" entries. Not worth failing the install over.
  // Skipped if it was turned off in App settings, so updates don't bring it back.
  if (explorerMenuWanted()) await shellMenu.register(exe).catch((e) => console.error('Explorer menu:', e.message));
  else await shellMenu.unregister();
  return exe;
}

async function uninstall({ silent }) {
  let removeData = false;
  if (!silent) {
    const r = await dialog.showMessageBox({
      type: 'question',
      title: `Uninstall ${APP_NAME}`,
      message: `Uninstall ${APP_NAME} from this PC?`,
      detail: 'Your projects\' notes stay in each project\'s .vgbuilder folder either way.',
      checkboxLabel: 'Also delete the project list and tool library',
      buttons: ['Uninstall', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
    });
    if (r.response !== 0) return false;
    removeData = r.checkboxChecked;
  }
  for (const lnk of shortcutPaths()) {
    // Only remove shortcuts that point at the installed copy.
    try {
      if (samePath(shell.readShortcutLink(lnk).target, installedExe())) fs.rmSync(lnk, { force: true });
    } catch {
      /* missing or unreadable */
    }
  }
  await reg(['delete', UNINSTALL_KEY, '/f']).catch(() => {});
  await shellMenu.unregister();
  if (removeData) fs.rmSync(app.getPath('userData'), { recursive: true, force: true });
  // The running exe can't delete its own folder: let cmd.exe do it once we exit.
  const dir = installDir();
  // Electron's helper processes can hold files for a few seconds after exit,
  // so retry for up to ~30 s. Runs from %TEMP% so cmd doesn't lock the folder.
  if (fs.existsSync(dir)) {
    const q = `"${dir}"`;
    const script = `for /l %i in (1,1,30) do @(if exist ${q} (ping -n 2 127.0.0.1 >nul & rmdir /s /q ${q} 2>nul))`;
    spawn('cmd.exe', ['/d', '/c', `"${script}"`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: true,
      cwd: require('node:os').tmpdir(),
    }).unref();
  }
  return true;
}

function relaunchInstalled(exe) {
  app.releaseSingleInstanceLock();
  spawn(exe, [], { detached: true, stdio: 'ignore', cwd: path.dirname(exe) }).unref();
}

// Called before the window opens. Returns true if the app should keep starting.
async function handleStartup() {
  const argv = process.argv;
  const silent = argv.includes('--silent');
  if (argv.includes('--uninstall')) {
    if (!isPortableBuild()) return false;
    await uninstall({ silent }).catch((e) => !silent && dialog.showErrorBox('Uninstall failed', e.message));
    return false;
  }
  if (!isPortableBuild() || isInstalledCopy()) return true;

  const have = installedVersion();
  const mine = app.getVersion();
  let choice;
  if (argv.includes('--install')) choice = 0;
  else {
    const cmp = have ? have.localeCompare(mine, undefined, { numeric: true }) : null;
    const verb = !have ? 'Install' : cmp < 0 ? 'Update' : cmp === 0 ? 'Reinstall' : 'Downgrade';
    const message = {
      Install: `Install ${APP_NAME} ${mine} on this PC?`,
      Update: `Update ${APP_NAME} ${have} to ${mine}?`,
      Reinstall: `${APP_NAME} ${mine} is already installed. Reinstall it?`,
      Downgrade: `A newer ${APP_NAME} (${have}) is installed. Replace it with ${mine}?`,
    }[verb];
    const r = await dialog.showMessageBox({
      type: 'question',
      title: APP_NAME,
      message,
      detail: `Installs for your user account in:\n${installDir()}\n\nAdds Start menu and desktop shortcuts and an entry in Settings > Apps. No admin rights needed. Your projects and notes are kept.`,
      buttons: [verb, 'Run without installing', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
    });
    choice = r.response;
  }
  if (choice === 2) return false;
  if (choice === 1) return true;

  // In-app updates: the old app passes its pid and quits; wait for it to go,
  // then retry while Electron's helper processes still hold files.
  const relaunch = argv.includes('--relaunch');
  const waitPid = Number(argValue('--wait-pid'));
  if (waitPid) await waitForExit(waitPid, 60e3);
  try {
    let exe;
    for (let attempt = 1; ; attempt++) {
      try {
        exe = await install();
        break;
      } catch (e) {
        if (e.code !== 'IN_USE' || !waitPid || attempt >= 15) throw e;
        await sleep(1000);
      }
    }
    if (!silent || relaunch) relaunchInstalled(exe);
  } catch (e) {
    // An update the user asked for should never fail silently.
    if (silent && !relaunch) console.error(e.message);
    else dialog.showErrorBox(`${APP_NAME} could not be ${relaunch ? 'updated' : 'installed'}`, e.message);
  }
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
async function waitForExit(pid, timeoutMs) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(pid, 0); // throws once the process is gone
    } catch {
      break;
    }
    if (Date.now() > until) break;
    await sleep(250);
  }
  await sleep(1500); // GPU/utility helpers exit just after the main process
}

module.exports = { handleStartup, isPortableBuild, isInstalledCopy, installDir, installedExe, AUMID };
