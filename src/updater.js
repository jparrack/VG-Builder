'use strict';
// Update checks against the public GitHub releases of jparrack/VG-Builder.
//
// A release must carry the zip that `npm run package` builds
// (VG-Builder-<version>-win-<arch>.zip). The download is verified against a
// SHA-256 before anything runs: GitHub's own asset digest, a <zip>.sha256
// asset, or a "sha256" line in the release notes. Without one, the app only
// offers the release page.
//
// Installing reuses the self-installer: the new "VG Builder.exe" is started
// with --install --silent --relaunch --wait-pid <this pid>, this app quits,
// and the new copy installs itself over us and relaunches. The exe is never
// modified, which keeps Windows Smart App Control happy.

// In plain Node (tests) require("electron") is just a path string: fall back to global fetch.
const electron = require('electron');
const app = electron.app;
const netFetch = (...args) => (electron.net ? electron.net.fetch(...args) : fetch(...args));
const { EventEmitter } = require('node:events');
const { execFile, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const os = require('node:os');
const path = require('node:path');

const REPO = 'jparrack/VG-Builder';
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases`;
const DAY = 24 * 60 * 60 * 1000;
const MAX_DOWNLOAD = 600 * 1024 * 1024;
const TMP_PREFIX = 'vgbuilder-update-';
const HEADERS = { 'User-Agent': 'VG-Builder-Updater', Accept: 'application/vnd.github+json' };

// "0.10.2" > "0.9.9"; a leading "v" is ignored.
function compareVersions(a, b) {
  const pa = String(a).replace(/^v/i, '').split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const pb = String(b).replace(/^v/i, '').split(/[.-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x < y ? -1 : 1;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}

const isHex64 = (s) => /^[a-f0-9]{64}$/i.test(s || '');

async function fetchJson(url) {
  const res = await netFetch(url, { headers: HEADERS });
  if (res.status === 404) throw Object.assign(new Error('No published release found. (Is the repository public?)'), { code: 'NO_RELEASE' });
  if (res.status === 403 || res.status === 429) throw new Error('GitHub is rate-limiting update checks. Try again later.');
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  return res.json();
}

// Pull what we need out of a GitHub release.
async function describeRelease(rel, arch) {
  const version = String(rel.tag_name || rel.name || '').replace(/^v/i, '');
  if (!/^\d+(\.\d+)*/.test(version)) throw new Error(`Latest release has no version number (${rel.tag_name}).`);
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const wanted = `VG-Builder-${version}-win-${arch}.zip`;
  const asset = assets.find((a) => a.name === wanted) || assets.find((a) => new RegExp(`-win-${arch}\\.zip$`, 'i').test(a.name));
  let sha256 = '';
  if (asset) {
    // 1. GitHub's own digest ("sha256:<hex>"), computed by GitHub at upload.
    if (typeof asset.digest === 'string' && asset.digest.startsWith('sha256:') && isHex64(asset.digest.slice(7))) sha256 = asset.digest.slice(7);
    // 2. A <zip>.sha256 asset.
    const side = !sha256 && assets.find((a) => a.name.toLowerCase() === `${asset.name.toLowerCase()}.sha256`);
    if (side) {
      try {
        const res = await netFetch(side.browser_download_url, { headers: { 'User-Agent': HEADERS['User-Agent'] } });
        const m = res.ok && (await res.text()).match(/[a-f0-9]{64}/i);
        if (m) sha256 = m[0];
      } catch {
        /* fall through */
      }
    }
    // 3. A line in the release notes mentioning the zip (or "sha256") and a hash.
    if (!sha256 && rel.body) {
      for (const line of String(rel.body).split(/\r?\n/)) {
        const m = line.match(/[a-f0-9]{64}/i);
        if (m && (line.includes(asset.name) || /sha-?256/i.test(line))) {
          sha256 = m[0];
          break;
        }
      }
    }
  }
  return {
    version,
    name: rel.name || `v${version}`,
    notesUrl: rel.html_url || RELEASES_PAGE,
    notes: String(rel.body || '').slice(0, 4000),
    publishedAt: rel.published_at || null,
    asset: asset ? { name: asset.name, url: asset.browser_download_url, size: asset.size || 0, sha256: sha256.toLowerCase() } : null,
  };
}

class Updater extends EventEmitter {
  constructor({ userDir, canInstall }) {
    super();
    this.file = path.join(userDir, 'update-state.json');
    this.canInstall = canInstall; // false when running from source (npm start)
    this.arch = process.arch;
    this.saved = { lastCheck: null, latest: null };
    this.run = { checking: false, error: null, progress: null, installing: false };
  }

  async load() {
    try {
      const s = JSON.parse(await fsp.readFile(this.file, 'utf8'));
      this.saved = { lastCheck: s.lastCheck || null, latest: s.latest || null };
    } catch {
      /* first run */
    }
    this.cleanupLeftovers();
  }

  async persist() {
    await fsp.writeFile(this.file, JSON.stringify(this.saved, null, 2)).catch(() => {});
  }

  status() {
    const cur = app.getVersion();
    const latest = this.saved.latest;
    const available = !!latest && compareVersions(latest.version, cur) > 0;
    return {
      current: cur,
      arch: this.arch,
      lastCheck: this.saved.lastCheck,
      latest,
      available,
      installable: available && this.canInstall && !!(latest.asset && latest.asset.sha256),
      canInstall: this.canInstall,
      releasesPage: RELEASES_PAGE,
      ...this.run,
    };
  }

  emitStatus() {
    this.emit('status', this.status());
  }

  // Automatic check: at most once a day.
  async maybeCheck() {
    const last = this.saved.lastCheck ? Date.parse(this.saved.lastCheck) : 0;
    if (Date.now() - last < DAY) return this.status();
    return this.check().catch(() => this.status());
  }

  async check() {
    if (this.run.checking) return this.status();
    this.run.checking = true;
    this.run.error = null;
    this.emitStatus();
    try {
      const rel = await fetchJson(LATEST_URL);
      this.saved.latest = await describeRelease(rel, this.arch);
      this.saved.lastCheck = new Date().toISOString();
      await this.persist();
    } catch (e) {
      this.run.error = e.code === 'NO_RELEASE' ? e.message : `Couldn't check for updates: ${e.message}`;
      if (e.code === 'NO_RELEASE') {
        this.saved.lastCheck = new Date().toISOString();
        this.saved.latest = null;
        await this.persist();
      }
    } finally {
      this.run.checking = false;
      this.emitStatus();
    }
    return this.status();
  }

  // Download, verify, extract, hand over to the new build, quit.
  async install() {
    const st = this.status();
    if (!st.available) throw new Error('No update available.');
    if (!this.canInstall) throw new Error('This copy runs from source: update it with git pull instead.');
    const latest = this.saved.latest;
    if (!latest.asset) throw new Error(`The ${latest.version} release has no download for this PC (win-${this.arch}).`);
    if (!latest.asset.sha256) throw new Error('The release has no SHA-256 checksum, so it can\'t be verified. Download it from the release page instead.');
    if (this.run.installing) return;
    this.run.installing = true;
    this.run.error = null;
    this.run.progress = { received: 0, total: latest.asset.size || 0 };
    this.emitStatus();
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), `${TMP_PREFIX}${latest.version}-`));
    try {
      const zip = path.join(dir, latest.asset.name.replace(/[^\w.-]/g, '_'));
      const hash = await this.download(latest.asset.url, zip);
      if (hash !== latest.asset.sha256) throw new Error('The download is corrupt or was tampered with (SHA-256 mismatch). Nothing was installed.');
      const out = path.join(dir, 'extracted');
      await fsp.mkdir(out);
      await new Promise((resolve, reject) => execFile(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', out], { windowsHide: true }, (err) => (err ? reject(new Error(`Couldn't unpack the update: ${err.message}`)) : resolve())));
      const exe = await findExe(out);
      if (!exe) throw new Error('The update zip doesn\'t contain "VG Builder.exe".');
      this.run.progress = null;
      this.emitStatus();
      spawn(exe, ['--install', '--silent', '--relaunch', '--wait-pid', String(process.pid)], { detached: true, stdio: 'ignore', cwd: path.dirname(exe) }).unref();
      setTimeout(() => app.quit(), 300);
    } catch (e) {
      this.run.installing = false;
      this.run.progress = null;
      this.run.error = e.message;
      this.emitStatus();
      fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
  }

  async download(url, file) {
    const res = await netFetch(url, { headers: { 'User-Agent': HEADERS['User-Agent'] } });
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`);
    const total = Number(res.headers.get('content-length')) || this.run.progress.total;
    const hash = crypto.createHash('sha256');
    const outStream = fs.createWriteStream(file);
    const reader = res.body.getReader();
    let received = 0;
    let lastEmit = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (received > MAX_DOWNLOAD) throw new Error('The download is unexpectedly large.');
        hash.update(value);
        if (!outStream.write(value)) await new Promise((r) => outStream.once('drain', r));
        if (Date.now() - lastEmit > 250) {
          lastEmit = Date.now();
          this.run.progress = { received, total };
          this.emitStatus();
        }
      }
    } finally {
      await new Promise((r) => outStream.end(r));
    }
    this.run.progress = { received, total: total || received };
    this.emitStatus();
    return hash.digest('hex');
  }

  // Remove extracted updates from earlier runs (best effort, after start-up).
  cleanupLeftovers() {
    setTimeout(async () => {
      const tmp = os.tmpdir();
      const self = path.resolve(process.execPath).toLowerCase();
      for (const name of await fsp.readdir(tmp).catch(() => [])) {
        if (!name.startsWith(TMP_PREFIX)) continue;
        const dir = path.join(tmp, name);
        // Never delete the copy we're running from (setup's "Run without installing").
        if (self.startsWith(path.resolve(dir).toLowerCase() + path.sep)) continue;
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    }, 60e3);
  }
}

async function findExe(dir, depth = 2) {
  for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase() === 'vg builder.exe') return p;
    if (e.isDirectory() && depth > 0) {
      const hit = await findExe(p, depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

module.exports = { Updater, compareVersions, describeRelease, RELEASES_PAGE };
