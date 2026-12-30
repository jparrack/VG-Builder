'use strict';
// Save check: reads a Godot game's save files, and says whether they are whole
// and whether a build still has everything that they use. Also sums up the
// errors in the game's logs. Only reads; a save is never changed.
//
// Saves that can be read: store_var / var_to_bytes (also compressed) and JSON.
// Checks for any game: is it whole, does the backup read, broken numbers, two
// things in one place, files and items that the build doesn't have. Checks for
// one game only are in PROFILES.

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const zlib = require('node:zlib');
const { Nums, decodeVariant, plain, isTestName } = require('./godotbuild');

const MAX_SAVE = 256 * 1024 * 1024;
const LOG_MAX = 16 * 1024 * 1024; // of each log, from the end
const LOGS = 10; // the newest ones
const TRANSFORM = 18;

// ---------------------------------------------------------------- finding saves
const NOT_SAVES = new Set(['logs', 'shader_cache', 'vulkan', 'cache', 'crash_reports', 'screenshots']);
const BACKUP = /\.(bak|backup|old)$/i;
/** The save files in a game's own folder, newest first: [{ file, name, size, at, backup }]. */
async function findSaves(dir) {
  const out = [];
  const walk = async (d, depth, inSaves) => {
    for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 3 && !NOT_SAVES.has(e.name.toLowerCase())) await walk(file, depth + 1, inSaves || /^(save|slot|profile)/i.test(e.name)); continue; }
      if (!e.isFile() || BACKUP.test(e.name)) continue;
      const sure = /\.(sav|save|savegame)$/i.test(e.name);
      const maybe = /\.(dat|json|bin|data|var|res|tres)$/i.test(e.name) && (inSaves || /save|slot|progress|world/i.test(e.name));
      if (!sure && !maybe) continue;
      const st = await fsp.stat(file).catch(() => null);
      if (st) out.push({ file, name: path.relative(dir, file).replace(/\\/g, '/'), size: st.size, at: st.mtimeMs, backup: await backupOf(file) });
    }
  };
  if (dir) await walk(dir, 0, false);
  return out.sort((a, b) => b.at - a.at);
}
async function backupOf(file) {
  for (const p of [`${file}.bak`, `${file}.backup`, `${file}.old`, file.replace(/\.\w+$/, '.bak')]) if (p !== file && await fsp.stat(p).then((s) => s.isFile(), () => false)) return p;
  return '';
}

// ---------------------------------------------------------------- reading one
const fromJson = (v) => (Array.isArray(v) ? v.map(fromJson) : v && typeof v === 'object' ? new Map(Object.entries(v).map(([k, x]) => [k, fromJson(x)])) : v);
/** Godot's compressed files: "GCPF", the method, the block size, the full size, the size of each block, the blocks. */
function unpack(buf) {
  const [mode, block, total] = [4, 8, 12].map((o) => buf.readUInt32LE(o));
  const open = { 1: zlib.inflateSync, 2: zlib.zstdDecompressSync, 3: zlib.gunzipSync }[mode];
  if (!open) throw new Error('It is compressed in a way that can\'t be read here.');
  if (!block || total > MAX_SAVE) throw new Error('It is damaged.');
  const n = Math.floor(total / block) + 1;
  let at = 16 + n * 4;
  const parts = [];
  let left = total;
  for (let k = 0; k < n && left > 0; k++) {
    const size = buf.readUInt32LE(16 + k * 4);
    if (at + size > buf.length) throw new RangeError('Cut short.');
    const part = open(buf.subarray(at, at + size), { maxOutputLength: block });
    parts.push(part);
    left -= part.length;
    at += size;
  }
  if (left) throw new RangeError('Cut short.');
  return Buffer.concat(parts);
}
/** { value, format } or { error, unknown }. unknown: it may be fine, but it can't be read here. */
function readSave(buf) {
  if (!buf.length) return { error: 'The file is empty.' };
  const magic = buf.toString('latin1', 0, 4);
  if (magic === 'GDEC') return { error: 'It is encrypted, so it can\'t be checked.', unknown: true };
  if (magic === 'RSRC' || magic === 'RSCC' || magic === '[gd_') return { error: 'It is saved as a Godot resource, which can\'t be checked yet.', unknown: true };
  if (magic === 'GCPF') {
    try { buf = unpack(buf); } catch (e) { return e instanceof RangeError ? { error: 'The file is cut short.' } : { error: e.message, unknown: true }; }
    if (!buf.length) return { error: 'The file is empty.' };
  }
  // Text only: the length in front of a binary save can start with the same byte as "{".
  if (!buf.subarray(0, 64).includes(0) && /^\uFEFF?\s*[[{]/.test(buf.toString('utf8', 0, 64))) {
    try { return { value: fromJson(JSON.parse(buf.toString('utf8').replace(/^\uFEFF/, ''))), format: 'JSON' }; } catch { return { error: 'The file is damaged or cut short: it isn\'t complete JSON.' }; }
  }
  const holds = (at) => buf.length >= at + 4 && [27, 28].includes(buf.readUInt16LE(at)); // a dictionary or a list
  if (holds(4)) {
    // One or more values, each after its length.
    const values = [];
    for (let at = 0; at < buf.length;) {
      const len = at + 4 <= buf.length ? buf.readUInt32LE(at) : Infinity;
      if (at + 4 + len > buf.length) return { error: Number.isFinite(len) ? `The file is cut short: ${(at + 4 + len - buf.length).toLocaleString('en')} bytes are missing.` : 'The file is cut short.' };
      try { values.push(decodeVariant(buf.subarray(at + 4, at + 4 + len)).value); } catch { return { error: 'The file is damaged: its contents don\'t add up.' }; }
      at += 4 + len;
    }
    return { value: values.length === 1 ? values[0] : values, format: 'Godot data' };
  }
  if (holds(0)) {
    try { return { value: decodeVariant(buf).value, format: 'Godot data' }; } catch { return { error: 'The file is damaged or cut short.' }; }
  }
  return { error: 'This kind of save can\'t be read here.', unknown: true };
}

// ---------------------------------------------------------------- checking one
const kindOf = (key) => String(key).split('/').pop().replace(/[_-]?\d+$/, '');
const num = (n) => n.toLocaleString('en');
const some = (n, one, many = one + 's') => `${num(n)} ${n === 1 ? one : many}`;

/** Every value inside a value. visit(value, trail of keys) */
function walk(v, visit, trail = []) {
  visit(v, trail);
  if (v instanceof Map) for (const [k, x] of v) walk(x, visit, [...trail, k]);
  else if (Array.isArray(v)) { if (v.length && (typeof v[0] === 'object' || typeof v[0] === 'string')) v.forEach((x, k) => walk(x, visit, [...trail, k])); else visit(new Nums(0, v), trail); }
}
/** The big lists of things in a save: dictionaries of 20 or more named things. */
function collections(root) {
  const out = [];
  walk(root, (v) => { if (v instanceof Map && v.size >= 20 && [...v.keys()].every((k) => typeof k === 'string') && [...v.values()].filter((x) => x instanceof Map).length > v.size / 2) out.push(v); });
  return out;
}
/** Kinds of thing in the save, in groups by the folder part of their names. Map group -> Map kind -> how many */
function kinds(root) {
  const groups = new Map();
  for (const c of collections(root)) for (const k of c.keys()) {
    const g = k.split('/').slice(0, -1).join('/');
    if (!groups.has(g)) groups.set(g, new Map());
    const m = groups.get(g);
    m.set(kindOf(k), (m.get(kindOf(k)) || 0) + 1);
  }
  return groups;
}

// What only one game's saves have. match(root), facts(root, build): [[label, value]], checks(root): [check]
const PROFILES = [{
  match: (r) => r instanceof Map && r.get('world') instanceof Map && r.get('world').get('StockLedger') instanceof Map,
  facts(r, build) {
    const world = r.get('world');
    // The save keeps rack parts, devices and props with the stock. Where the build has them tells them apart;
    // an item the build doesn't have (renamed, removed) counts as stock.
    const inStock = new Set();
    const elsewhere = new Set();
    for (const s of build ? build.sources : []) if (/\.(tscn|tres)$/.test(s.path)) (s.path.startsWith('store_objects/stock/') ? inStock : elsewhere).add(path.posix.basename(s.path).replace(/(_data)?\.\w+$/, ''));
    const stock = build ? [...world.keys()].filter((k) => k.startsWith('Stock/') && (inStock.has(kindOf(k)) || !elsewhere.has(kindOf(k)))).length : 0;
    const ledger = world.get('StockLedger');
    const bays = new Set([...world.values()].map((v) => v instanceof Map && v.get('placement') instanceof Map && v.get('placement').get('rack')).filter(Boolean)).size;
    const mess = r.get('mess') instanceof Map ? r.get('mess') : new Map();
    // The game's own count: items in the right place, items on shelves, bays that aren't full
    const tally = Array.isArray(ledger.get('tally')) && ledger.get('tally').length === 3 && ledger.get('tally').every(Number.isFinite) ? ledger.get('tally') : null;
    const total = (m) => (m instanceof Map ? [...m.values()].reduce((n, x) => n + (Number(x) || 0), 0) : 0);
    const binned = [...world].filter(([k]) => k.startsWith('RubbishBins/')).reduce((n, [, v]) => n + (v instanceof Map ? Number(v.get('count')) || 0 : 0), 0);
    return [
      tally ? ['Items on shelves', stock ? `${num(tally[1])} of ${num(stock)}` : num(tally[1])] : null, tally ? ['In the right place', num(tally[0])] : null,
      tally && stock ? ['Not on a shelf', num(Math.max(0, stock - tally[1]))] : null,
      ledger.get('paid_bays') instanceof Map ? ['Bays finished', bays ? `${num(ledger.get('paid_bays').size)} of ${num(bays)}` : num(ledger.get('paid_bays').size)] : null, // those that have given their bonus
      typeof ledger.get('earned') === 'number' ? ['Points earned', num(ledger.get('earned'))] : null,
      ledger.get('spent') instanceof Map ? ['Points spent', num(total(ledger.get('spent')))] : null,
      ['Rubbish binned', num(binned)],
      typeof mess.get('preset') === 'string' ? ['Mess', mess.get('preset')] : null,
    ].filter(Boolean);
  },
  checks(r) {
    const low = [...r.get('world')].filter(([, v]) => v instanceof Map && v.get('transform') instanceof Nums && v.get('transform').type === TRANSFORM && v.get('transform').v[10] < -0.5).map(([k]) => k);
    return [low.length ? { level: 'bad', text: `${some(low.length, 'thing has', 'things have')} fallen through the floor`, items: low } : { level: 'ok', text: 'Nothing has fallen through the floor' }];
  },
}];

/** What a read save says about itself. */
function facts(root, build = null) {
  const out = [];
  if (!(root instanceof Map)) return out;
  const get = (re) => { const k = [...root.keys()].find((x) => re.test(String(x))); return k === undefined ? undefined : root.get(k); };
  const played = get(/^(play_?(time|seconds)|time_?played|seconds_?played)$/i);
  if (typeof played === 'number' && played > 0 && played < 1e8) out.push(['Time played', played < 3600 ? `${Math.max(1, Math.round(played / 60))} min` : `${Math.floor(played / 3600)} h ${Math.round((played % 3600) / 60) % 60} min`]);
  const p = PROFILES.find((x) => x.match(root));
  return p ? [...out, ...p.facts(root, build)] : out;
}

/** The checks on what is in a save. build: from inspectBuild, or null. Checks are { level: ok | info | warn | bad, text, items?, build?: true when the build is what's wrong }. */
function checkContents(root, build) {
  const out = [];
  // Broken numbers
  const broken = new Set();
  walk(root, (v, trail) => {
    const bad = v instanceof Nums ? v.v.some((x) => typeof x === 'number' && !Number.isFinite(x)) : typeof v === 'number' && !Number.isFinite(v);
    if (bad) broken.add(trail.join(' > '));
  });
  out.push(broken.size ? { level: 'bad', text: `${some(broken.size, 'value isn\'t a', 'values aren\'t')} real number${broken.size === 1 ? '' : 's'}, such as a position the game lost track of`, items: [...broken] } : { level: 'ok', text: 'Every number and position is valid' });

  // Two things in one place: the same position, or the same slot of the same shelf
  const lists = collections(root);
  const spots = new Map();
  let placed = 0;
  for (const c of lists) for (const [k, v] of c) {
    if (!(v instanceof Map)) continue;
    for (const [name, x] of v) {
      let spot = '';
      if (x instanceof Nums && x.type === TRANSFORM) spot = x.v.slice(9).map((n) => n.toFixed(3)).join();
      else if (x instanceof Map && x.size >= 3 && ['slot', 'cell', 'peg'].some((s) => x.has(s))) spot = JSON.stringify(Object.entries(plain(x)).sort(([a], [b]) => (a < b ? -1 : 1)));
      if (!spot) continue;
      placed++;
      spot = `${name}|${spot}`;
      spots.set(spot, [...(spots.get(spot) || []), k]);
    }
  }
  const shared = [...spots.values()].filter((s) => s.length > 1);
  if (placed) out.push(shared.length ? { level: 'warn', text: `${some(shared.length, 'place holds', 'places hold')} more than one thing`, items: shared.map((s) => s.join(' and ')) } : { level: 'ok', text: `No two of ${num(placed)} placed things are in the same spot` });

  const p = PROFILES.find((x) => x.match(root));
  if (p) out.push(...p.checks(root));
  if (!build) return out;

  // Files the save names
  const have = new Set(build.sources.map((s) => s.path));
  const refs = new Set();
  walk(root, (v) => { if (typeof v === 'string' && /^res:\/\/[^:]+\.\w+$/.test(v)) refs.add(v.slice(6)); });
  const lost = [...refs].filter((r) => !have.has(r));
  if (refs.size) out.push(lost.length ? { level: 'bad', build: true, text: `${some(lost.length, 'file')} that this save uses ${lost.length === 1 ? 'isn\'t' : 'aren\'t'} in this build`, items: lost } : { level: 'ok', text: `This build has ${refs.size === 1 ? 'the file' : `all ${num(refs.size)} files`} that the save names` });

  // Items the save names. Only for groups that are mostly named after the build's files: others are named some other way.
  const names = new Set();
  for (const s of build.sources) { const n = path.posix.basename(s.path).replace(/\.\w+$/, '').toLowerCase(); names.add(n); names.add(n.replace(/_data$/, '')); }
  let matched = 0;
  const gone = [];
  const tests = [];
  for (const g of kinds(root).values()) {
    const all = [...g];
    const known = all.filter(([k]) => names.has(k.toLowerCase()));
    if (all.length < 10 || known.length < all.length / 2) continue;
    matched += all.length;
    gone.push(...all.filter(([k]) => !names.has(k.toLowerCase())));
    tests.push(...all.filter(([k]) => isTestName(k)));
  }
  if (gone.length) out.push({ level: 'bad', build: true, text: `${some(gone.length, 'kind')} of item in this save ${gone.length === 1 ? 'isn\'t' : 'aren\'t'} in this build: renamed or removed`, items: gone.map(([k, n]) => `${k} (${num(n)} in the save)`) });
  else if (matched) out.push({ level: 'ok', text: `This build has all ${num(matched)} kinds of item in the save` });
  if (tests.length) out.push({ level: 'info', text: `${some(tests.length, 'kind')} of test or placeholder item ${tests.length === 1 ? 'is' : 'are'} in use: replace ${tests.length === 1 ? 'it' : 'them'} in the game before removing ${tests.length === 1 ? 'it' : 'them'}`, items: tests.map(([k, n]) => `${k} (${num(n)} in the save)`) });
  if (!matched && !refs.size) out.push({ level: 'info', text: 'This save doesn\'t name items the way the build does, so renamed or removed items can\'t be spotted' });
  return out;
}

async function load(file) {
  const st = await fsp.stat(file);
  if (st.size > MAX_SAVE) return { at: st.mtimeMs, error: 'The file is too big to check.', unknown: true };
  return { at: st.mtimeMs, ...readSave(await fsp.readFile(file)) };
}
/** Check a save against a build (or null). Returns { verdict: ok | warn | bad | build (it isn't whole, or doesn't fit this build) | unknown, format, facts, checks }. */
async function checkSave(file, build) {
  const s = await load(file);
  const checks = [];
  if (s.error) checks.push({ level: s.unknown ? 'info' : 'bad', text: s.error });
  else checks.push({ level: 'ok', text: 'The file is whole and can be read' }, ...checkContents(s.value, build));
  const backup = await backupOf(file);
  if (backup) {
    const b = await load(backup).catch((e) => ({ error: e.message }));
    const mins = Math.round((s.at - b.at) / 60e3);
    const age = !Number.isFinite(mins) || mins < 1 ? '' : mins < 120 ? `, from ${some(mins, 'minute')} earlier` : `, from ${some(Math.round(mins / 60), 'hour')} earlier`;
    if (b.error) checks.push({ level: b.unknown ? 'info' : 'warn', text: `The backup: ${b.error.charAt(0).toLowerCase()}${b.error.slice(1)}` });
    else {
      checks.push({ level: 'ok', text: `${s.error && !s.unknown ? 'The backup is whole: it can take this save\'s place' : 'The backup is whole too'}${age}` });
      if (!s.error) {
        const keys = (v) => new Set(collections(v).flatMap((c) => [...c.keys()]));
        const now = keys(s.value);
        const gone = [...keys(b.value)].filter((k) => !now.has(k));
        if (gone.length) checks.push({ level: 'info', text: `${some(gone.length, 'thing')} in the backup ${gone.length === 1 ? 'is' : 'are'} no longer in the save`, items: gone });
      }
    }
  } else if (!s.unknown) checks.push({ level: 'info', text: 'There is no backup beside this save' });
  const has = (l) => checks.some((c) => c.level === l);
  return { verdict: s.unknown ? 'unknown' : checks.some((c) => c.level === 'bad' && !c.build) ? 'bad' : has('bad') ? 'build' : has('warn') ? 'warn' : 'ok', format: s.format || '', facts: s.error ? [] : facts(s.value, build), checks: checks.map((c) => (c.items ? { ...c, more: Math.max(0, c.items.length - 200), items: c.items.slice(0, 200) } : c)) };
}

// ---------------------------------------------------------------- logs
/** Errors and warnings in one log's text, the same ones together: Map "level|text" -> { level, text, example, count } */
function readLog(text) {
  const out = new Map();
  for (const line of text.split('\n')) {
    const m = /^(?:USER )?(SCRIPT ERROR|SHADER ERROR|ERROR|WARNING): (.+)$/.exec(line.trimEnd());
    if (!m) continue;
    const level = m[1] === 'WARNING' ? 'warn' : 'bad';
    const same = m[2].replace(/[-+]?\d+(?:\.\d+)*/g, '#').slice(0, 300);
    const key = `${level}|${same}`;
    const x = out.get(key);
    if (x) x.count++;
    else out.set(key, { level, text: same, example: m[2].slice(0, 300), count: 1 });
  }
  return out;
}
/** What went wrong in the newest logs of a game. */
async function readLogs(dir) {
  const folder = path.join(dir, 'logs');
  const files = [];
  for (const n of await fsp.readdir(folder).catch(() => [])) {
    const st = /\.log$/i.test(n) ? await fsp.stat(path.join(folder, n)).catch(() => null) : null;
    if (st) files.push({ name: n, size: st.size, at: st.mtimeMs });
  }
  files.sort((a, b) => b.at - a.at);
  const groups = new Map();
  for (const f of files.slice(0, LOGS)) {
    let text = '';
    try {
      const fh = await fsp.open(path.join(folder, f.name), 'r');
      try { const len = Math.min(LOG_MAX, f.size); const b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, f.size - len); text = b.toString('utf8', 0, bytesRead); } finally { await fh.close(); }
    } catch { /* gone, or in use */ }
    f.errors = f.warnings = 0;
    for (const [k, x] of readLog(text)) {
      f[x.level === 'bad' ? 'errors' : 'warnings'] += x.count;
      const g = groups.get(k) || { ...x, count: 0, logs: 0 };
      g.count += x.count;
      g.logs++;
      groups.set(k, g);
    }
  }
  return { files: files.slice(0, LOGS), groups: [...groups.values()].sort((a, b) => (a.level === b.level ? b.count - a.count : a.level === 'bad' ? -1 : 1)).slice(0, 60) };
}

module.exports = { findSaves, readSave, checkContents, checkSave, facts, readLog, readLogs };
