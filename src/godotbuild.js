'use strict';
// Exported Godot builds: finds them, and reads what is inside. Nothing is
// extracted, run or changed. Read from the build itself:
//   the pack's index       a .pck, or one embedded at the end of an .exe (Godot 3 and 4)
//   project.binary         the game's name, version and main scene
//   *.remap and *.import   which source file each exported file was made from
// A pack whose index is encrypted can't be read.

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { categorize } = require('./scanner');

const MAGIC = 0x43504447; // "GDPC"
const MAX_INDEX = 256 * 1024 * 1024;
const MAX_FILES = 1e6;
const SMALL = 64 * 1024; // .remap and .import files are far smaller than this
const SKIP_DIRS = new Set(['.git', '.godot', '.import', '.vgbuilder', 'node_modules', '$recycle.bin', 'system volume information']);
const LOOK_DEPTH = 3;
const LOOK_DIRS = 3000;

// ---------------------------------------------------------------- values
/** Numbers that belong together (a position, a transform, a colour...). type: Godot's number for it. */
class Nums { constructor(type, v) { this.type = type; this.v = v; } }

/** Godot's binary form of a value (var_to_bytes, store_var). Dictionaries become Maps.
 *  Throws if the bytes don't make sense. Returns { value, end }. */
function decodeVariant(buf, at = 0) {
  let i = at;
  const u32 = () => { const x = buf.readUInt32LE(i); i += 4; return x; };
  const i32 = () => { const x = buf.readInt32LE(i); i += 4; return x; };
  const i64 = () => { const x = Number(buf.readBigInt64LE(i)); i += 8; return x; };
  const bytes = (n) => { if (i + n > buf.length) throw new RangeError('Cut short.'); const b = buf.subarray(i, i + n); i += n; return b; };
  const text = () => { const n = u32(); const s = bytes(n).toString('utf8'); i += (4 - (n % 4)) % 4; return s; };
  const floats = (n, wide) => Array.from({ length: n }, () => { const x = wide ? buf.readDoubleLE(i) : buf.readFloatLE(i); i += wide ? 8 : 4; return x; });
  const count = (min) => { const n = u32() & 0x7fffffff; if (n * min > buf.length - i) throw new RangeError('Cut short.'); return n; };
  const list = (min, one) => { const n = count(min); const out = []; for (let k = 0; k < n; k++) out.push(one()); return out; };
  const contained = (kind) => { if (kind === 1) i += 4; else if (kind) text(); };
  const FLOATS = { 5: 2, 7: 4, 9: 3, 11: 6, 12: 4, 14: 4, 15: 4, 16: 6, 17: 9, 18: 12, 19: 16 };
  const INTS = { 6: 2, 8: 4, 10: 3, 13: 4 };
  const value = (depth) => {
    if (depth > 200) throw new Error('Nested too deeply.');
    const head = u32();
    const type = head & 0xff;
    const flags = head >>> 16;
    const wide = !!(flags & 1);
    if (FLOATS[type]) return new Nums(type, floats(FLOATS[type], wide));
    if (INTS[type]) return new Nums(type, Array.from({ length: INTS[type] }, i32));
    switch (type) {
      case 0: return null;
      case 1: return u32() !== 0;
      case 2: return wide ? i64() : i32();
      case 3: return floats(1, wide)[0];
      case 4: case 21: return text();
      case 20: return new Nums(type, floats(4, false));
      case 22: { // a node path
        const n = u32();
        if (!(n & 0x80000000)) { i -= 4; return text(); }
        const names = n & 0x7fffffff;
        const subs = u32();
        const absolute = u32() & 1;
        if ((names + subs) * 4 > buf.length - i) throw new RangeError('Cut short.');
        const parts = Array.from({ length: names + subs }, text);
        return (absolute ? '/' : '') + parts.slice(0, names).join('/') + parts.slice(names).map((s) => ':' + s).join('');
      }
      case 23: i += 8; return null;
      case 24: { // an object: its properties, or only its number
        if (wide) { i += 8; return null; }
        if (!text()) return null;
        const props = new Map();
        const n = count(8);
        for (let k = 0; k < n; k++) { const name = text(); props.set(name, value(depth + 1)); }
        return props;
      }
      case 25: return null;
      case 26: text(); i += 8; return null;
      case 27: {
        contained(flags & 3);
        contained((flags >> 2) & 3);
        const n = count(8);
        const map = new Map();
        for (let k = 0; k < n; k++) {
          const key = value(depth + 1);
          map.set(key !== null && typeof key === 'object' ? JSON.stringify(plain(key)) : key, value(depth + 1));
        }
        return map;
      }
      case 28: contained(flags & 3); return list(4, () => value(depth + 1));
      case 29: { const n = count(1); const b = bytes(n); i += (4 - (n % 4)) % 4; return b; }
      case 30: return list(4, i32);
      case 31: return list(8, i64);
      case 32: return floats(count(4), false);
      case 33: return floats(count(8), true);
      case 34: return list(4, text);
      case 35: return list(wide ? 16 : 8, () => new Nums(5, floats(2, wide)));
      case 36: return list(wide ? 24 : 12, () => new Nums(9, floats(3, wide)));
      case 37: return list(16, () => new Nums(20, floats(4, false)));
      case 38: return list(wide ? 32 : 16, () => new Nums(12, floats(4, wide)));
      default: throw new Error(`Unknown kind of value (${type}).`);
    }
  };
  const v = value(0);
  if (i > buf.length) throw new RangeError('Cut short.');
  return { value: v, end: i };
}
/** The same value in plain objects and arrays, for comparing and showing. */
function plain(v) {
  if (v instanceof Nums) return v.v;
  if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [k, plain(x)]));
  if (Buffer.isBuffer(v)) return v.toString('base64');
  return Array.isArray(v) ? v.map(plain) : v;
}

/** The settings in project.binary: { "application/config/name": "...", ... }. Values that can't be read are left out. */
function readSettings(buf) {
  const out = {};
  if (buf.toString('latin1', 0, 4) !== 'ECFG') return out;
  try {
    let i = 8;
    for (let n = buf.readUInt32LE(4); n > 0; n--) {
      const len = buf.readUInt32LE(i);
      const key = buf.toString('utf8', i + 4, i + 4 + len).replace(/\0+$/, '');
      i += 4 + len;
      const size = buf.readUInt32LE(i);
      i += 4;
      try { out[key] = decodeVariant(buf.subarray(i, i + size)).value; } catch { /* a kind that isn't needed */ }
      i += size;
    }
  } catch { /* keep what was read */ }
  return out;
}

// ---------------------------------------------------------------- the pack
async function readAt(fh, pos, len) {
  const buf = Buffer.alloc(len);
  let got = 0;
  while (got < len) {
    const { bytesRead } = await fh.read(buf, got, len - got, pos + got);
    if (!bytesRead) break;
    got += bytesRead;
  }
  return buf.subarray(0, got);
}
/** Where the pack starts: 0 in a .pck, further on in an .exe that holds its own. -1: no pack. */
async function packStart(fh, size) {
  if (size < 100) return -1;
  if ((await readAt(fh, 0, 4)).readUInt32LE(0) === MAGIC) return 0;
  const end = await readAt(fh, size - 12, 12);
  if (end.readUInt32LE(8) !== MAGIC) return -1;
  const start = size - 12 - Number(end.readBigUInt64LE(0));
  if (start < 0 || start > size - 100) return -1;
  return (await readAt(fh, start, 4)).readUInt32LE(0) === MAGIC ? start : -1;
}
function parseIndex(b, format) {
  const n = b.readUInt32LE(0);
  if (n > MAX_FILES) throw new Error('This build\'s list of files is damaged.');
  const files = [];
  let i = 4;
  for (let k = 0; k < n; k++) {
    const len = b.readUInt32LE(i);
    if (len > 65536) throw new Error('This build\'s list of files is damaged.');
    if (i + 4 + len + 32 > b.length) throw new RangeError('Cut short.');
    const name = b.toString('utf8', i + 4, i + 4 + len).replace(/\0+$/, '').replace(/^res:\/\//, '');
    i += 4 + len;
    const file = { path: name, at: Number(b.readBigUInt64LE(i)), size: Number(b.readBigUInt64LE(i + 8)), md5: b.toString('hex', i + 16, i + 32), encrypted: false };
    i += 32;
    let flags = 0;
    if (format >= 2) { flags = b.readUInt32LE(i); i += 4; }
    file.encrypted = !!(flags & 1);
    if (!(flags & 2)) files.push(file); // 2: a patch's note that a file was removed
  }
  return files;
}
/** The pack's header and list of files. at: places in the whole file. */
async function readIndex(fh, size) {
  const start = await packStart(fh, size);
  if (start < 0) throw new Error('This isn\'t a Godot build, or it isn\'t complete.');
  const head = await readAt(fh, start, 112);
  const format = head.readUInt32LE(4);
  const engine = [8, 12, 16].map((o) => head.readUInt32LE(o)).join('.').replace(/^(\d+\.\d+)\.0$/, '$1');
  if (format < 1 || format > 9) throw new Error(`This build uses a pack format that isn't known here (${format}).`);
  const flags = format >= 2 ? head.readUInt32LE(20) : 0;
  if (flags & 1) throw new Error('This build\'s list of files is encrypted, so it can\'t be looked into.');
  let base = format >= 2 ? Number(head.readBigUInt64LE(24)) : 0;
  if (flags & 2) base += start;
  const at = format >= 3 ? start + Number(head.readBigUInt64LE(32)) : start + (format === 2 ? 96 : 84);
  if (at >= size) throw new Error('This build isn\'t complete: its list of files is missing.');
  // Older packs keep the list in front of the files, with no length: read on until it fits.
  for (let len = 1024 * 1024; ; len *= 4) {
    const b = await readAt(fh, at, Math.min(len, size - at));
    try {
      const files = parseIndex(b, format);
      for (const f of files) f.at += base;
      return { format, engine, embedded: start > 0, files };
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      if (len >= size - at || len > MAX_INDEX) throw new Error('This build isn\'t complete: its list of files is cut short.');
    }
  }
}
/** The contents of several small files, read together where they lie close to each other. Map path -> Buffer. */
async function readSmall(fh, files) {
  const out = new Map();
  const todo = files.filter((f) => !f.encrypted).sort((a, b) => a.at - b.at);
  for (let i = 0; i < todo.length;) {
    let j = i;
    let end = todo[i].at + todo[i].size;
    while (j + 1 < todo.length && todo[j + 1].at - end < SMALL && todo[j + 1].at + todo[j + 1].size - todo[i].at < 4 * 1024 * 1024) { j++; end = Math.max(end, todo[j].at + todo[j].size); }
    const b = await readAt(fh, todo[i].at, end - todo[i].at);
    for (let k = i; k <= j; k++) out.set(todo[k].path, b.subarray(todo[k].at - todo[i].at, todo[k].at - todo[i].at + todo[k].size));
    i = j + 1;
  }
  return out;
}
/** The files as they are named in the project: an exported file counts as the file it was made from. */
function toSources(files, small) {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const out = new Map();
  const used = new Set();
  for (const f of files) {
    const m = /^(.+)\.(remap|import)$/.exec(f.path);
    const b = m && small.get(f.path);
    if (!b) continue;
    const parts = [...b.toString('utf8').matchAll(/^path(?:\.\w+)?="res:\/\/([^"]+)"/gm)].map((x) => byPath.get(x[1])).filter(Boolean);
    used.add(f.path);
    for (const p of parts) used.add(p.path);
    out.set(m[1], { path: m[1], size: parts.reduce((n, p) => n + p.size, 0), hash: parts.map((p) => p.md5).join() || f.md5 });
  }
  for (const f of files) {
    if (used.has(f.path) || out.has(f.path)) continue;
    const name = f.path.replace(/\.gdc$/, '.gd');
    out.set(name, { path: name, size: f.size, hash: f.md5 });
  }
  return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
}

// ---------------------------------------------------------------- what is in it
const TEST_WORD = /(?:^|[/_\-. ])(?:tests?|placeholders?|debug|dummy|todo)(?=$|[/_\-. \d])/i;
const words = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
/** Is it named like something for testing, or a stand-in? */
const isTestName = (name) => TEST_WORD.test(words(name));

const tidyTitle = (s) => s.replace(/[_-]+/g, ' ').trim().replace(/(^|\s)([a-z])/g, (m, a, b) => a + b.toUpperCase());
/** Where a sound came from, going by how sites name their downloads. A guess, for the user to confirm. */
function guessSource(file) {
  const name = file.split('/').pop().replace(/\.\w+$/, '');
  let m = /^(\d+)__([a-z0-9][\w.-]*?)__(.+)$/i.exec(name);
  if (m) return { site: 'Freesound', id: m[1], author: m[2], title: tidyTitle(m[3]), url: `https://freesound.org/s/${m[1]}/` };
  m = /^([a-z0-9_]+)-([a-z0-9][a-z0-9_-]*-[a-z0-9_-]*[a-z0-9]|[a-z][a-z0-9_]*)-(\d{4,7})$/i.exec(name);
  if (m) return { site: 'Pixabay', id: m[3], author: /^\d+$/.test(m[1]) ? '' : m[1], title: tidyTitle(m[2]), url: '' };
  m = /^zapsplat_(.+?)(?:_(\d+))?$/i.exec(name);
  if (m) return { site: 'ZapSplat', id: m[2] || '', author: '', title: tidyTitle(m[1]), url: '' };
  return null;
}

/** Where Godot keeps the game's saves and logs on this PC. */
function userDir(settings, appData) {
  const name = typeof settings['application/config/name'] === 'string' ? settings['application/config/name'] : '';
  const safe = (s) => s.replace(/[:*?"<>|]/g, '-').trim();
  const own = settings['application/config/use_custom_user_dir'] === true;
  const custom = own ? safe(String(settings['application/config/custom_user_dir_name'] || '')).replace(/\\/g, '/') : '';
  const dir = path.resolve(appData, own ? custom || safe(name).replace(/[\\/]/g, '-') : path.join('Godot', 'app_userdata', safe(name).replace(/[\\/]/g, '-') || '[unnamed project]'));
  return dir.toLowerCase().startsWith(path.resolve(appData).toLowerCase() + path.sep) ? dir : '';
}

/** Everything about one build. The sources are kept for comparing; the page doesn't get them. */
async function inspectBuild(file, { appData = process.env.APPDATA || '' } = {}) {
  const fh = await fsp.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const index = await readIndex(fh, size);
    const small = await readSmall(fh, index.files.filter((f) => f.size <= SMALL && /\.(remap|import)$/.test(f.path)));
    const bin = index.files.find((f) => f.path === 'project.binary');
    const settings = bin && !bin.encrypted && bin.size < 16 * 1024 * 1024 ? readSettings(await readAt(fh, bin.at, bin.size)) : {};
    const sources = toSources(index.files, small);
    const real = sources.filter((s) => !s.path.startsWith('.godot/'));
    const sum = (key) => {
      const m = new Map();
      for (const s of real) { const k = key(s); const x = m.get(k) || { name: k, count: 0, size: 0 }; x.count++; x.size += s.size; m.set(k, x); }
      return [...m.values()].sort((a, b) => b.size - a.size || b.count - a.count);
    };
    const beside = await fsp.readdir(path.dirname(file)).catch(() => []);
    const exe = index.embedded ? file : beside.map((n) => path.join(path.dirname(file), n)).find((p) => p.toLowerCase() === file.replace(/\.pck$/i, '.exe').toLowerCase());
    const text = (k) => (typeof settings[k] === 'string' ? settings[k] : '');
    return {
      file, size, engine: index.engine, embedded: index.embedded,
      exeSize: exe && !index.embedded ? (await fsp.stat(exe).catch(() => ({ size: 0 }))).size : 0,
      name: text('application/config/name'), version: text('application/config/version'), mainScene: text('application/run/main_scene').replace(/^res:\/\//, ''),
      userDir: appData && bin ? userDir(settings, appData) : '',
      count: real.length, encrypted: index.files.filter((f) => f.encrypted).length,
      types: sum((s) => categorize(path.posix.extname(s.path).toLowerCase())),
      folders: sum((s) => (s.path.includes('/') ? s.path.split('/')[0] : '(top folder)')),
      biggest: [...real].sort((a, b) => b.size - a.size).slice(0, 12).map(({ path: p, size: n }) => ({ path: p, size: n })),
      addons: [...new Set(real.map((s) => (/^addons\/([^/]+)\//.exec(s.path) || [])[1]).filter(Boolean))],
      libraries: beside.filter((n) => /\.(dll|so|dylib)$/i.test(n)),
      audio: real.filter((s) => categorize(path.posix.extname(s.path).toLowerCase()) === 'audio').map((s) => ({ path: s.path, size: s.size, source: guessSource(s.path) })),
      tests: real.filter((s) => isTestName(s.path)).map((s) => s.path),
      credits: real.filter((s) => /licen[cs]e|credits?\b|copying|attribution|third.?party/i.test(words(s.path))).map((s) => s.path),
      sources,
    };
  } finally {
    await fh.close();
  }
}

/** What changed from build a to build b (both from inspectBuild). */
function compareBuilds(a, b) {
  const old = new Map(a.sources.map((s) => [s.path, s]));
  const now = new Map(b.sources.map((s) => [s.path, s]));
  const seen = (p) => !p.startsWith('.godot/');
  const out = { added: [], removed: [], changed: [], moved: [], sizeBefore: a.size, sizeAfter: b.size, engineBefore: a.engine, engineAfter: b.engine };
  for (const s of now.values()) {
    if (!seen(s.path)) continue;
    const o = old.get(s.path);
    if (!o) out.added.push({ path: s.path, size: s.size, hash: s.hash });
    else if (o.hash !== s.hash) out.changed.push({ path: s.path, size: s.size, by: s.size - o.size });
  }
  for (const s of old.values()) if (seen(s.path) && !now.has(s.path)) out.removed.push({ path: s.path, size: s.size, hash: s.hash });
  // The same contents under another name: moved, when only one file on each side has them.
  const only = (list) => { const m = new Map(); for (const x of list) m.set(x.hash, m.has(x.hash) ? null : x); return m; };
  const from = only(out.removed);
  for (const [hash, x] of only(out.added)) if (x && x.size && from.get(hash)) out.moved.push({ path: x.path, from: from.get(hash).path, size: x.size });
  const gone = new Set(out.moved.map((m) => m.from));
  const come = new Set(out.moved.map((m) => m.path));
  const strip = (list, skip) => list.filter((x) => !skip.has(x.path)).map(({ path: p, size }) => ({ path: p, size })).sort((x, y) => y.size - x.size);
  out.added = strip(out.added, come);
  out.removed = strip(out.removed, gone);
  out.changed.sort((x, y) => Math.abs(y.by) - Math.abs(x.by));
  return out;
}

// ---------------------------------------------------------------- finding them
/** "Game_v_0_0_59" -> "0.0.59" */
function versionIn(name) {
  const all = [...name.matchAll(/(?:^|[^a-z0-9])v?[._ -]?(\d+(?:[._]\d+){1,3})(?![\d])/gi)];
  return all.length ? all[all.length - 1][1].replace(/_/g, '.') : '';
}
function compareVersions(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
}
const stem = (name) => name.replace(/\.\w+$/, '').toLowerCase().replace(/[._ -]*v?[._ -]?\d+(?:[._]\d+){1,3}.*$/, '').replace(/[^a-z0-9]/g, '');

const embeddedSeen = new Map(); // "path|size|time" -> holds a pack
async function holdsPack(file, st) {
  const key = `${file}|${st.size}|${st.mtimeMs}`;
  if (!embeddedSeen.has(key)) {
    if (embeddedSeen.size > 5000) embeddedSeen.clear();
    let yes = false;
    try { const fh = await fsp.open(file, 'r'); try { yes = (await packStart(fh, st.size)) > 0; } finally { await fh.close(); } } catch { /* in use or not allowed */ }
    embeddedSeen.set(key, yes);
  }
  return embeddedSeen.get(key);
}
/** The builds in some folders, newest first: by version when they all have one, else by date. */
async function findBuilds(dirs) {
  const found = new Map();
  let looked = 0;
  const walk = async (dir, depth) => {
    if (looked++ > LOOK_DIRS) return;
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    const names = new Set(entries.map((e) => e.name.toLowerCase()));
    for (const e of entries) {
      const file = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < LOOK_DEPTH && !SKIP_DIRS.has(e.name.toLowerCase())) await walk(file, depth + 1); continue; }
      const pck = /\.pck$/i.test(e.name);
      if (!e.isFile() || (!pck && (!/\.exe$/i.test(e.name) || names.has(e.name.toLowerCase().replace(/\.exe$/, '.pck'))))) continue;
      const st = await fsp.stat(file).catch(() => null);
      if (!st || (!pck && !(await holdsPack(file, st)))) continue;
      found.set(file.toLowerCase(), { file, name: e.name.replace(/\.\w+$/, ''), folder: dir, stem: stem(e.name), version: versionIn(e.name) || versionIn(path.basename(dir)), size: st.size, at: st.mtimeMs });
    }
  };
  for (const d of dirs) await walk(d, 0);
  const list = [...found.values()];
  const all = list.every((b) => b.version);
  return list.sort((a, b) => (all && compareVersions(b.version, a.version)) || b.at - a.at || a.file.localeCompare(b.file));
}
/** The build to compare with: the one before it of the same game. */
function previousOf(list, file) {
  const i = list.findIndex((b) => b.file === file);
  const p = i < 0 ? null : list.slice(i + 1).find((b) => b.stem === list[i].stem);
  return p ? p.file : null;
}
const digest = (s) => crypto.createHash('sha1').update(s.toLowerCase()).digest('hex').slice(0, 16);

module.exports = { Nums, decodeVariant, plain, readSettings, inspectBuild, compareBuilds, findBuilds, previousOf, versionIn, compareVersions, guessSource, isTestName, userDir, digest };
