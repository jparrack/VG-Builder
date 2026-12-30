'use strict';
// Exported Godot builds and saves: reading made-up ones, whole and damaged.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { Nums, decodeVariant, readSettings, inspectBuild, compareBuilds, findBuilds, previousOf, versionIn, guessSource, isTestName, userDir } = require('../src/godotbuild');
const { findSaves, readSave, checkContents, checkSave, facts, readLog, readLogs } = require('../src/savecheck');
const { Store } = require('../src/store');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vgb-gb-'));
const w = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, v); return p; };

// ---- writing what Godot writes
const u32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4)); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const text = (s) => { const b = Buffer.from(s); return Buffer.concat([u32(b.length), b, Buffer.alloc((4 - (b.length % 4)) % 4)]); };
const f32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((x, i) => b.writeFloatLE(x, i * 4)); return b; };
class T { constructor(...o) { this.v = [1, 0, 0, 0, 1, 0, 0, 0, 1, ...o]; } } // a transform at a place
function enc(v) {
  if (v === null) return u32(0);
  if (typeof v === 'boolean') return u32(1, v ? 1 : 0);
  if (typeof v === 'number') { if (Number.isInteger(v)) return u32(2, v); const b = Buffer.alloc(8); b.writeDoubleLE(v); return Buffer.concat([u32(3 | (1 << 16)), b]); }
  if (typeof v === 'string') return Buffer.concat([u32(4), text(v)]);
  if (v instanceof T) return Buffer.concat([u32(18), f32(...v.v)]);
  if (Array.isArray(v)) return Buffer.concat([u32(28, v.length), ...v.map(enc)]);
  const e = Object.entries(v);
  return Buffer.concat([u32(27, e.length), ...e.flatMap(([k, x]) => [enc(k), enc(x)])]);
}
const stored = (v) => { const b = enc(v); return Buffer.concat([u32(b.length), b]); };
const settings = (o) => Buffer.concat([Buffer.from('ECFG'), u32(Object.keys(o).length), ...Object.entries(o).flatMap(([k, v]) => { const b = enc(v); return [u32(Buffer.byteLength(k)), Buffer.from(k), u32(b.length), b]; })]);
/** files: { path: contents }. format 1 to 3. */
function pack(files, { format = 3, flags = format >= 2 ? 2 : 0, engine = [4, 5, 1] } = {}) {
  const names = Object.keys(files);
  const headSize = format >= 3 ? 112 : format === 2 ? 96 : 84;
  const bodies = names.map((n) => Buffer.from(files[n]));
  const index = (base) => { let at = base; return Buffer.concat([u32(names.length), ...names.flatMap((n, i) => { const p = Buffer.from(format < 3 ? `res://${n}` : n); const pad = Buffer.alloc((4 - (p.length % 4)) % 4); const e = [u32(p.length + pad.length), p, pad, u64(at), u64(bodies[i].length), crypto.createHash('md5').update(bodies[i]).digest(), ...(format >= 2 ? [u32(0)] : [])]; at += bodies[i].length; return e; })]); };
  const data = Buffer.concat(bodies);
  const head = Buffer.alloc(headSize);
  head.write('GDPC', 0, 'latin1');
  [format, ...engine].forEach((x, i) => head.writeUInt32LE(x, 4 + i * 4));
  if (format >= 2) head.writeUInt32LE(flags, 20);
  if (format >= 3) { head.writeBigUInt64LE(BigInt(headSize), 24); head.writeBigUInt64LE(BigInt(headSize + data.length), 32); return Buffer.concat([head, data, index(0)]); }
  const before = headSize + index(0).length;
  if (format === 2) { head.writeBigUInt64LE(BigInt(before), 24); return Buffer.concat([head, index(0), data]); }
  return Buffer.concat([head, index(before), data]);
}
const exported = (name, body, ext = 'scn') => ({ [`${name}.remap`]: `[remap]\n\npath="res://.godot/exported/1/export-ab-${name.split('/').pop()}.${ext}"\n`, [`.godot/exported/1/export-ab-${name.split('/').pop()}.${ext}`]: body });
const imported = (name, body) => ({ [`${name}.import`]: `[remap]\nimporter="mp3"\npath="res://.godot/imported/${name.split('/').pop()}-ff.mp3str"\n`, [`.godot/imported/${name.split('/').pop()}-ff.mp3str`]: body });
const items = Array.from({ length: 12 }, (_, i) => `tin_${'abcdefghijkl'[i]}`);
const game = (extra = {}, skip = '') => ({
  'project.binary': settings({ 'application/config/name': 'My: Game', 'application/run/main_scene': 'res://main.tscn', 'application/config/version': '1.2' }),
  ...exported('main.tscn', 'main'), ...exported('stock/test_box.tscn', 'box'),
  ...Object.assign({}, ...items.filter((n) => n !== skip).map((n) => exported(`stock/${n}.tscn`, `body of ${n}`))),
  ...imported('music/hitslab-bossa-nova-jazz-637865.mp3', 'x'.repeat(5000)), ...imported('sfx/beep_1.mp3', 'beep'),
  'core/a.gd.remap': '[remap]\npath="res://core/a.gdc"\n', 'core/a.gdc': 'code', 'addons/voice/voice.gdc': 'v', ...extra,
});

(async () => {
  // Values
  assert.deepEqual(decodeVariant(enc({ a: [1, 2.5, true, null, 'hé'] })).value, new Map([['a', [1, 2.5, true, null, 'hé']]]));
  assert.ok(decodeVariant(enc(new T(1, 2, 3))).value instanceof Nums);
  assert.throws(() => decodeVariant(enc({ a: 'long enough' }).subarray(0, 20)));
  assert.throws(() => decodeVariant(u32(28, 0x7fffffff)), RangeError, 'a made-up length is refused, not reserved');
  assert.equal(readSettings(settings({ 'application/config/name': 'X' }))['application/config/name'], 'X');
  assert.deepEqual(readSettings(Buffer.from('nope')), {});

  // Every form of pack, and one inside a program
  const dir = path.join(tmp, 'builds');
  for (const format of [1, 2, 3]) {
    const b = await inspectBuild(w(path.join(tmp, `f${format}`, 'g.pck'), pack(game(), { format })), { appData: tmp });
    assert.equal(b.engine, '4.5.1');
    assert.equal(b.name, 'My: Game', `format ${format}`);
    assert.equal(b.version, '1.2');
    assert.equal(b.mainScene, 'main.tscn');
    assert.deepEqual(b.addons, ['voice']);
    assert.ok(b.sources.some((s) => s.path === 'core/a.gd') && !b.sources.some((s) => /remap|\.gdc|exported/.test(s.path)), 'named as in the project');
    assert.equal(b.biggest[0].path, 'music/hitslab-bossa-nova-jazz-637865.mp3');
    assert.equal(b.biggest[0].size, 5000, 'an imported file has the size of what was exported');
    assert.deepEqual(b.audio.map((a) => a.source && a.source.site), ['Pixabay', null]);
    assert.deepEqual(b.tests, ['stock/test_box.tscn']);
    assert.equal(b.userDir, path.join(tmp, 'Godot', 'app_userdata', 'My- Game'));
  }
  const inner = pack(game());
  const exe = w(path.join(tmp, 'one', 'Game.exe'), Buffer.concat([Buffer.alloc(3000, 7), inner, u64(inner.length), Buffer.from('GDPC')]));
  const one = await inspectBuild(exe);
  assert.equal(one.embedded, true);
  assert.equal(one.name, 'My: Game');

  // Not builds, or broken ones
  const bad = (name, buf) => inspectBuild(w(path.join(tmp, 'bad', name), buf));
  await assert.rejects(bad('a.pck', Buffer.alloc(500)), /isn't a Godot build/);
  await assert.rejects(bad('b.pck', Buffer.alloc(3)), /isn't a Godot build/);
  await assert.rejects(bad('c.pck', inner.subarray(0, inner.length - 40)), /cut short/);
  await assert.rejects(bad('d.pck', inner.subarray(0, 400)), /isn't complete/);
  await assert.rejects(bad('e.pck', pack(game(), { flags: 3 })), /encrypted/);

  // Finding them: newest version first, whatever their dates
  const older = w(path.join(dir, 'Game_v_0_0_9', 'Game_v0_0_9.pck'), pack(game()));
  const newer = w(path.join(dir, 'Game_v_0_0_10', 'Game_v0_0_10.pck'), pack(game({ 'new.txt': 'n', ...exported('main.tscn', 'main, longer') , ...exported('stock/pot_a.tscn', 'body of tin_a') }, 'tin_a')));
  w(path.join(dir, 'Game_v_0_0_10', 'Game_v0_0_10.exe'), 'program');
  fs.utimesSync(newer, 1e9, 1e9);
  w(path.join(dir, '.godot', 'x.pck'), inner);
  const list = await findBuilds([dir, dir]);
  assert.deepEqual(list.map((b) => b.version), ['0.0.10', '0.0.9']);
  assert.equal(previousOf(list, newer), older);
  assert.equal(previousOf(list, older), null);
  assert.deepEqual((await findBuilds([path.dirname(exe)])).map((b) => b.name), ['Game'], 'a program with its pack inside');
  assert.deepEqual(await findBuilds([path.join(tmp, 'gone')]), []);
  assert.deepEqual(['GameBuildV2_v0_0_59', 'game-1.2', 'Game', 'Level3'].map(versionIn), ['0.0.59', '1.2', '', '']);

  // What changed
  const [a, b] = [await inspectBuild(older), await inspectBuild(newer)];
  const c = compareBuilds(a, b);
  assert.deepEqual(c.added.map((x) => x.path), ['new.txt']);
  assert.deepEqual(c.moved.map((x) => [x.from, x.path]), [['stock/tin_a.tscn', 'stock/pot_a.tscn']]);
  assert.deepEqual(c.changed.map((x) => [x.path, x.by]), [['main.tscn', 8]]);
  assert.deepEqual(c.removed, []);

  // Names
  assert.deepEqual(guessSource('m/123456__some_user__door-slam.wav'), { site: 'Freesound', id: '123456', author: 'some_user', title: 'Door Slam', url: 'https://freesound.org/s/123456/' });
  assert.equal(guessSource('atlasaudio-pop-625676.mp3').title, 'Pop');
  assert.equal(guessSource('39852591-florian-flirts-with-bootsy-175999.mp3').author, '');
  for (const n of ['beep_1.mp3', 'door-open-2.wav', 'main-theme.ogg', 'level-3-boss.ogg']) assert.equal(guessSource(n), null, n);
  assert.deepEqual(['test_box', 'TestLevel', 'arms_placeholder', 'contest', 'latest_news', 'attestation'].map(isTestName), [true, true, true, false, false, false]);
  assert.equal(userDir({ 'application/config/name': 'G', 'application/config/use_custom_user_dir': true, 'application/config/custom_user_dir_name': '../../evil' }, tmp), '', 'never outside AppData');

  // Saves
  const checkFacts = (v) => facts(readSave(stored(v)).value, { sources: ['store_objects/stock/a/tin_data.tres', 'store_objects/racks/beam.tscn', 'entities/pda/pda.tscn'].map((p) => ({ path: p })) });
  const world = (more = {}) => ({ level: 'res://main.tscn', play_seconds: 4000.5, things: { ...Object.fromEntries(items.flatMap((n, i) => [1, 2].map((k) => [`Stock/${n}_00${k}`, { at: new T(i, 0, k) }]))), ...more } });
  const say = (r, level) => r.checks.filter((x) => x.level === level).map((x) => x.text).join(' | ');
  const save = path.join(tmp, 'user', 'saves', 'one.sav');
  w(save, stored(world()));
  w(`${save}.bak`, stored(world({ 'Stock/tin_b_009': { at: new T(50, 0, 0) } })));
  w(path.join(tmp, 'user', 'settings.cfg'), '[a]');
  w(path.join(tmp, 'user', 'logs', 'save.dat'), 'no');
  const found = await findSaves(path.join(tmp, 'user'));
  assert.deepEqual(found.map((s) => [s.name, !!s.backup]), [['saves/one.sav', true]]);
  const good = await checkSave(save, a);
  assert.equal(good.verdict, 'ok', say(good, 'bad'));
  assert.deepEqual(good.facts, [['Time played', '1 h 7 min']]);
  assert.match(say(good, 'ok'), /all 12 kinds of item/);
  assert.match(say(good, 'info'), /1 thing in the backup is no longer/);
  const update = await checkSave(save, b);
  assert.equal(update.verdict, 'build', 'the item was renamed in the newer build');
  assert.deepEqual(update.checks.find((x) => x.build).items, ['tin_a (2 in the save)']);
  const odd = checkContents(readSave(stored(world({ 'Stock/tin_b_003': { at: new T(NaN, 0, 0) }, 'Stock/tin_b_004': { at: new T(0, 0, 1) }, 'Stock/test_box_001': { at: new T(9, 9, 9) } }))).value, a);
  assert.match(odd.find((x) => x.level === 'bad').items[0], /tin_b_003/);
  assert.deepEqual(odd.find((x) => x.level === 'warn').items, ['Stock/tin_a_001 and Stock/tin_b_004']);
  assert.match(odd.find((x) => x.level === 'info').text, /1 kind of test/);

  // What one game's saves say about themselves
  const shop = (ledger) => new Map(checkFacts({ world: { 'Stock/tin_001': { state: 0 }, ...Object.fromEntries([2, 3, 4, 5].map((n) => [`Stock/tin_00${n}`, { state: 2 }])), 'Stock/gone_001': { state: 2 }, 'Stock/beam_001': { state: 2, placement: { rack: '001-01' } }, 'Stock/beam_002': { state: 2, placement: { rack: '001-02' } }, 'Stock/beam_003': { state: 2, placement: { rack: '001-02' } }, 'Stock/pda_001': { state: 0 }, 'RubbishBins/Bin1': { count: 7 }, StockLedger: ledger }, mess: { preset: 'hard' } }));
  assert.deepEqual([...shop({ tally: [3, 5, 2], paid_bays: { a: true }, earned: 9, spent: { x: 4, y: 1 } })],
    [['Items on shelves', '5 of 6'], ['In the right place', '3'], ['Not on a shelf', '1'], ['Bays finished', '1 of 2'], ['Points earned', '9'], ['Points spent', '5'], ['Rubbish binned', '7'], ['Mess', 'hard']]);
  assert.deepEqual([...shop({}).keys()], ['Rubbish binned', 'Mess'], 'what an older save lacks is left out');

  // Damaged, and other kinds of save
  const raw = stored(world());
  assert.match(readSave(raw.subarray(0, raw.length - 10)).error, /10 bytes are missing/);
  assert.match(readSave(Buffer.alloc(0)).error, /empty/);
  const hurt = Buffer.from(raw); hurt.writeUInt32LE(99, 12);
  assert.ok(readSave(hurt).error);
  assert.equal(readSave(Buffer.from('{"a":[1]}')).value.get('a')[0], 1);
  assert.match(readSave(Buffer.from('{"a":[1')).error, /damaged or cut short/);
  assert.equal(readSave(Buffer.from('GDECxxxxxxxx')).unknown, true);
  assert.equal(readSave(Buffer.from('something else')).unknown, true);
  assert.equal(readSave(enc({ a: 1 })).value.get('a'), 1, 'without a length in front');
  assert.equal(readSave(Buffer.concat([stored({ a: 1 }), stored([2])])).value.length, 2, 'several values');
  for (let n = 90; n < 130; n++) { const s = stored({ k: 'x'.repeat(n) }); assert.ok(readSave(s).value, `a length that starts like text (${s[0]})`); }
  for (const [mode, squeeze] of [[1, zlib.deflateSync], [2, zlib.zstdCompressSync], [3, zlib.gzipSync]]) {
    const parts = []; for (let i = 0; i < raw.length; i += 512) parts.push(squeeze(raw.subarray(i, i + 512)));
    if (raw.length % 512 === 0) parts.push(Buffer.alloc(0));
    const packed = Buffer.concat([Buffer.from('GCPF'), u32(mode, 512, raw.length, ...parts.map((p) => p.length)), ...parts, Buffer.from('GCPF')]);
    assert.equal(readSave(packed).value.get('level'), 'res://main.tscn', `compressed (${mode})`);
    assert.match(readSave(packed.subarray(0, packed.length - 60)).error, /cut short|damaged|end of/i);
  }
  w(save, raw.subarray(0, 300));
  const broken = await checkSave(save, a);
  assert.equal(broken.verdict, 'bad');
  assert.match(say(broken, 'ok'), /can take this save's place/);

  // Logs
  const log = 'ERROR: clock changed by -5.2 ms\n   at: x\nERROR: clock changed by +9 ms\nWARNING: hm\nSCRIPT ERROR: Null\nnot an ERROR: here\n';
  assert.deepEqual([...readLog(log).values()].map((g) => [g.level, g.text, g.count]), [['bad', 'clock changed by # ms', 2], ['warn', 'hm', 1], ['bad', 'Null', 1]]);
  w(path.join(tmp, 'user', 'logs', 'godot.log'), log);
  w(path.join(tmp, 'user', 'logs', 'godot1.log'), log);
  const logs = await readLogs(path.join(tmp, 'user'));
  assert.deepEqual([logs.files.length, logs.files[0].errors, logs.groups[0].count, logs.groups[0].logs], [2, 3, 4, 2]);
  assert.deepEqual(await readLogs(path.join(tmp, 'gone')), { files: [], groups: [] });

  // Credits for what was found: one line in Activity
  const store = new Store(path.join(tmp, 'data'));
  await store.init();
  fs.mkdirSync(path.join(tmp, 'proj'));
  const id = await store.addProject({ root: path.join(tmp, 'proj'), name: 'P' });
  const before = (await store.getProject(id)).activity.length;
  const meta = await store.addExternals(id, [{ name: 'Pop', category: 'audio', origin: 'free', author: 'a' }, { name: '', category: 'audio' }]);
  assert.deepEqual(meta.external.map((x) => x.name), ['Pop', 'Unnamed asset']);
  assert.equal(meta.activity.length, before + 1);

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('godotbuild: all passed');
})().catch((e) => { console.error(e); process.exit(1); });
