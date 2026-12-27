'use strict';
// The MCP server (src/mcp.js) as Claude uses it: started as a process, spoken
// to in JSON-RPC over stdio. First with VG Builder closed (it works on the
// files), then with the app "open" (a bridge server in this process).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Store } = require('../src/store');
const { callTool } = require('../src/mcp-tools');
const bridge = require('../src/mcp-bridge');

function startServer(userDir) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'mcp.js')], { env: { ...process.env, VGB_USER_DATA: userDir }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const waiting = new Map();
  let next = 1;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      const w = waiting.get(msg.id);
      if (w) { waiting.delete(msg.id); w(msg); }
    }
  });
  const rpc = (method, params) => new Promise((resolve) => {
    const id = next++;
    waiting.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name, args) => {
    const r = await rpc('tools/call', { name, arguments: args });
    assert.ok(r.result, JSON.stringify(r));
    const text = r.result.content[0].text;
    return r.result.isError ? { error: text } : JSON.parse(text);
  };
  return { rpc, call, notify: (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n'), stop: () => child.stdin.end() };
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vgb-mcp-'));
  const userDir = path.join(tmp, 'userdata');
  const root = path.join(tmp, 'Sky Raiders');
  for (const f of ['art/hero.png', 'art/enemy.png', 'audio/laser.wav', 'project.godot']) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), 'x');
  }
  const setup = new Store(userDir);
  await setup.init();
  const id = await setup.addProject({ root, name: 'Sky Raiders', engine: 'Godot Engine' });
  await setup.saveGdd(id, { title: 'Sky Raiders GDD', sections: [{ id: 's1', title: 'Pitch', body: 'A shmup.' }, { id: 's2', title: 'Combat', body: '' }] });

  // ---- VG Builder closed: the server works on the files
  let srv = startServer(userDir);
  const init = await srv.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'vg-builder');
  assert.match(init.result.instructions, /list_projects/);
  srv.notify('notifications/initialized');
  const list = await srv.rpc('tools/list', {});
  const names = list.result.tools.map((t) => t.name);
  for (const n of ['list_projects', 'read_design_doc', 'update_design_doc_section', 'add_design_doc_section', 'read_story', 'save_story_entry', 'save_outline_item', 'save_timeline_event', 'read_achievements', 'save_achievement', 'list_assets', 'update_asset']) assert.ok(names.includes(n), n);
  assert.ok(!names.some((n) => /delete|remove/.test(n)), 'no delete tools');
  assert.equal(list.result.tools.find((t) => t.name === 'read_story').annotations.readOnlyHint, true);
  assert.equal((await srv.rpc('nope/method', {})).error.code, -32601);

  const projects = await srv.call('list_projects', {});
  assert.deepEqual(projects.projects.map((p) => [p.name, p.engine]), [['Sky Raiders', 'Godot Engine']]);
  assert.match((await srv.call('read_design_doc', { project: 'Nope' })).error, /No project called "Nope". Projects: Sky Raiders/);

  let doc = await srv.call('read_design_doc', { project: 'sky raiders' });
  assert.deepEqual(doc.sections.map((s) => s.title), ['Pitch', 'Combat']);
  let r = await srv.call('update_design_doc_section', { project: 'Sky Raiders', section: 'Pitch', append: 'Fast and loud.', assignee: 'Mira', status: 'draft', due: '2027-01-15' });
  assert.deepEqual([r.saved, r.section.assignee, r.section.status, r.section.due], [true, 'Mira', 'draft', '2027-01-15']);
  assert.match((await srv.call('update_design_doc_section', { project: 'Sky Raiders', section: 'Pitch', due: 'soon' })).error, /YYYY-MM-DD/);
  assert.match((await srv.call('update_design_doc_section', { project: 'Sky Raiders', section: 'Nowhere', body: 'x' })).error, /No section "Nowhere"/);
  r = await srv.call('add_design_doc_section', { project: id, title: 'Audio', body: 'Chiptune.', after: 'Pitch' });
  doc = await srv.call('read_design_doc', { project: root });
  assert.deepEqual(doc.sections.map((s) => s.title), ['Pitch', 'Audio', 'Combat']);
  assert.equal(doc.sections[0].body, 'A shmup.\n\nFast and loud.');
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, '.vgbuilder', 'gdd.json'), 'utf8'));
  assert.equal(onDisk.sections[0].assignee, 'Mira', 'saved in the project folder');

  // story
  r = await srv.call('save_story_entry', { project: 'Sky Raiders', type: 'character', name: 'Kit', summary: 'Courier pilot.' });
  const kit = r.entry.id;
  await srv.call('save_story_entry', { project: 'Sky Raiders', type: 'location', name: 'Port Halcyon', related: ['Kit'] });
  assert.match((await srv.call('save_story_entry', { project: 'Sky Raiders', type: 'item', name: 'X', related: ['Nobody'] })).error, /No story bible entry "Nobody"/);
  await srv.call('save_outline_item', { project: 'Sky Raiders', level: 'act', title: 'Departure' });
  await srv.call('save_outline_item', { project: 'Sky Raiders', level: 'act', title: 'Landfall' });
  r = await srv.call('save_outline_item', { project: 'Sky Raiders', level: 'scene', title: 'The docks', after: 'Departure', who: ['Kit', 'Port Halcyon'], status: 'draft' });
  assert.equal(r.item.number, '1.1');
  r = await srv.call('save_timeline_event', { project: 'Sky Raiders', when: 'Year 0', title: 'The Long Fall', revealed_in: 'The docks', who: [kit] });
  const story = await srv.call('read_story', { project: 'Sky Raiders' });
  assert.deepEqual(story.outline.map((x) => `${x.level} ${x.number} ${x.title}`), ['act 1 Departure', 'scene 1.1 The docks', 'act 2 Landfall']);
  assert.deepEqual(story.outline[1].who, ['Kit', 'Port Halcyon']);
  assert.equal(story.timeline[0].revealedIn, 'scene 1.1: The docks');
  assert.equal(story.outline[1].dialogueAndQuests, undefined, 'none yet');
  assert.deepEqual(story.bible.find((e) => e.name === 'Port Halcyon').related, ['Kit']);

  // achievements
  r = await srv.call('save_achievement', { project: 'Sky Raiders', title: 'First Delivery!', description: 'Deliver a parcel.', points: 10, grade: 'bronze' });
  assert.equal(r.achievement.apiName, 'ACH_FIRST_DELIVERY');
  await srv.call('save_achievement', { project: 'Sky Raiders', api_name: 'ach_first_delivery', status: 'implemented' });
  const ach = await srv.call('read_achievements', { project: 'Sky Raiders' });
  assert.deepEqual([ach.achievements.length, ach.achievements[0].status, ach.totalPoints], [1, 'implemented', 10], 'found by API name, not added twice');
  assert.deepEqual(ach.achievements[0].problems, ['no unlocked icon', 'no unlock condition']);

  // assets
  let assets = await srv.call('list_assets', { project: 'Sky Raiders', category: 'texture' });
  assert.deepEqual(assets.assets.map((a) => a.path).sort(), ['art/enemy.png', 'art/hero.png']);
  r = await srv.call('update_asset', { project: 'Sky Raiders', path: 'art/hero.png', status: 'wip', add_tags: ['#hero'], append_notes: 'Needs a run cycle.' });
  assert.deepEqual([r.asset.status, r.asset.tags, r.asset.notes], ['wip', ['hero'], 'Needs a run cycle.']);
  assert.match((await srv.call('update_asset', { project: 'Sky Raiders', path: 'ART/HERO.PNG', status: 'final' })).error, /Did you mean "art\/hero.png"/);
  assets = await srv.call('list_assets', { project: 'Sky Raiders', search: 'run cycle' });
  assert.deepEqual(assets.assets.map((a) => a.path), ['art/hero.png']);

  // Activity says who
  const check = new Store(userDir);
  await check.init();
  const meta = await check.getProject(id);
  assert.ok(meta.activity.some((a) => a.by === 'Claude' && /Edited hero.png/.test(a.text)), 'asset edit logged as Claude');
  assert.ok(meta.activity.some((a) => a.by === 'Claude' && /design doc section "Audio"/.test(a.text)));
  assert.ok(meta.activity.some((a) => a.text === 'Edited the achievement "First Delivery!"'), 'named by title, not by id or API name');

  // Read-only: changes are refused, reading still works
  await check.setPrefs({ claudeWrite: false });
  assert.match((await srv.call('save_story_entry', { project: 'Sky Raiders', type: 'lore', name: 'Nope' })).error, /read projects but not change them/);
  assert.equal((await srv.call('read_design_doc', { project: 'Sky Raiders' })).sections.length, 3);
  await check.setPrefs({ claudeWrite: true });
  srv.stop();

  // ---- VG Builder open: the tools run in the app (here: a bridge in this process)
  const app = new Store(userDir);
  await app.init();
  const appDoc = await app.getGdd(id); // the app has the doc open
  const changes = [];
  const { scanProject } = require('../src/scanner');
  const server = bridge.startServer(userDir, (name, args) => callTool({ store: app, scan: (pid) => scanProject(app.rootOf(pid)), changed: (kind, pid) => changes.push([kind, pid]) }, args.name, args.args));
  await new Promise((res) => server.once('listening', res));
  srv = startServer(userDir);
  await srv.rpc('initialize', { protocolVersion: '2024-11-05' });
  r = await srv.call('update_design_doc_section', { project: 'Sky Raiders', section: 'Combat', body: 'Dash and shoot.' });
  assert.equal(r.saved, true);
  assert.deepEqual(changes, [['gdd', id]], 'the app was told, so its windows update');
  assert.equal((await app.checkGdd(id)).changed, true, 'an open editor sees "This file has been updated"');
  // The person kept typing in the old version and saves: theirs is kept as a copy, Claude's edit stays.
  const saved = await app.saveGdd(id, { ...appDoc, sections: appDoc.sections.map((s) => (s.id === 's1' ? { ...s, body: 'Mine' } : s)) });
  assert.ok(saved.conflict, 'kept as a copy');
  assert.equal(saved.sections.find((s) => s.title === 'Combat').body, 'Dash and shoot.');
  // A wrong key is refused
  fs.writeFileSync(bridge.keyFile(userDir), 'x'.repeat(64));
  r = await srv.call('list_projects', {});
  assert.match(r.error, /Not allowed/);
  srv.stop();
  server.close();

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('mcp test passed');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
