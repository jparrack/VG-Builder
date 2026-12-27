'use strict';
// The tools Claude can use on VG Builder projects (through the MCP server,
// src/mcp.js). The same code runs inside the app (when it's open, so edits
// show up live) or directly on the files (when it's closed).
//
// backend: {
//   store          a Store (src/store.js), already initialised
//   scan(id)       -> { files: [{ rel, name, ext, category, size }] }
//   changed(kind, id)  tell open windows (kind: gdd | story | achievements | project)
// }
// Edits are logged in the project's Activity as "Claude". Nothing is deleted.

const path = require('node:path');

const BY = 'Claude';
const LEVELS = { act: 0, chapter: 1, scene: 2 };
const LEVEL_NAMES = ['act', 'chapter', 'scene'];
const ENTRY_TYPES = ['character', 'location', 'faction', 'item', 'lore'];
const ASSET_STATUS = ['', 'wip', 'review', 'approved', 'final', 'placeholder', 'deprecated'];
const ORIGINS = ['', 'original', 'purchased', 'free', 'licensed', 'commissioned', 'generated'];
const uid = () => require('node:crypto').randomUUID();

const P = { type: 'string', description: 'The project: its name (as shown in VG Builder), its id, or its folder path.' };
const obj = (props, required = []) => ({ type: 'object', properties: props, required, additionalProperties: false });

// ------------------------------------------------------------ tool list
const TOOLS = [
  {
    name: 'list_projects',
    description: 'List the game projects tracked in VG Builder, with their engine and folder. Start here to find the project name to pass to the other tools.',
    inputSchema: obj({}),
    read: true,
  },
  {
    name: 'get_project_summary',
    description: 'Overview of one project: description, engine, asset counts by type and status, tools used, open issues, and how far along the design doc, story and achievements are.',
    inputSchema: obj({ project: P }, ['project']),
    read: true,
  },
  {
    name: 'read_design_doc',
    description: 'Read the project\'s game design document (GDD): its title and every section, with each section\'s id, title, Markdown text, assignee, status (draft, review, done) and due date.',
    inputSchema: obj({ project: P, section: { type: 'string', description: 'Optional: only this section (its id or exact title).' } }, ['project']),
    read: true,
  },
  {
    name: 'update_design_doc_section',
    description: 'Change one section of the design doc: its text (replace, or append to the end), title, assignee, status or due date. Only the fields you pass change. The text is Markdown. If the doc is open in VG Builder, the person sees "This file has been updated" and can keep their own version instead.',
    inputSchema: obj({
      project: P,
      section: { type: 'string', description: 'The section\'s id or exact title (from read_design_doc).' },
      body: { type: 'string', description: 'New Markdown text for the whole section.' },
      append: { type: 'string', description: 'Markdown to add at the end of the section instead of replacing it.' },
      title: { type: 'string' },
      assignee: { type: 'string', description: 'Who writes this section (a teammate\'s name); empty to unassign.' },
      status: { type: 'string', enum: ['', 'draft', 'review', 'done'] },
      due: { type: 'string', description: 'Due date as YYYY-MM-DD; empty to clear.' },
    }, ['project', 'section']),
  },
  {
    name: 'add_design_doc_section',
    description: 'Add a new section to the design doc, at the end or after a given section. Creates the doc if the project has none yet.',
    inputSchema: obj({
      project: P,
      title: { type: 'string' },
      body: { type: 'string', description: 'Markdown text.' },
      after: { type: 'string', description: 'Optional: id or title of the section to put it after.' },
      assignee: { type: 'string' },
      status: { type: 'string', enum: ['', 'draft', 'review', 'done'] },
      due: { type: 'string', description: 'YYYY-MM-DD' },
    }, ['project', 'title']),
  },
  {
    name: 'read_story',
    description: 'Read the Story Builder: the story bible (characters, locations, factions, items, lore), the outline (acts, chapters, scenes in play order), the timeline of world events, and dialogue/quest graphs (as readable lines with their choices and conditions).',
    inputSchema: obj({ project: P, part: { type: 'string', enum: ['all', 'bible', 'outline', 'timeline', 'dialogue'], description: 'Which part (default all).' } }, ['project']),
    read: true,
  },
  {
    name: 'save_story_entry',
    description: 'Add a story bible entry (character, location, faction, item or lore), or update one by id. Only the fields you pass change on an update.',
    inputSchema: obj({
      project: P,
      id: { type: 'string', description: 'To update an existing entry (from read_story). Leave out to add a new one.' },
      type: { type: 'string', enum: ENTRY_TYPES },
      name: { type: 'string' },
      summary: { type: 'string', description: 'One line.' },
      body: { type: 'string', description: 'Notes, in Markdown.' },
      tags: { type: 'array', items: { type: 'string' } },
      related: { type: 'array', items: { type: 'string' }, description: 'Names or ids of related entries.' },
    }, ['project']),
  },
  {
    name: 'save_outline_item',
    description: 'Add an act, chapter or scene to the story outline (after a given item, or at the end), or update one by id. Scenes have a status: idea, draft or done.',
    inputSchema: obj({
      project: P,
      id: { type: 'string', description: 'To update an existing item. Leave out to add one.' },
      level: { type: 'string', enum: ['act', 'chapter', 'scene'] },
      title: { type: 'string' },
      summary: { type: 'string', description: 'What happens (Markdown).' },
      status: { type: 'string', enum: ['idea', 'draft', 'done'] },
      after: { type: 'string', description: 'Id or title of the item to place it after (new items only).' },
      who: { type: 'array', items: { type: 'string' }, description: 'Names or ids of story bible entries in it (characters, the location…).' },
    }, ['project']),
  },
  {
    name: 'save_timeline_event',
    description: 'Add an event to the world timeline (after a given event, or at the end), or update one by id. The timeline is in the order things happened in the world.',
    inputSchema: obj({
      project: P,
      id: { type: 'string' },
      when: { type: 'string', description: 'Free text, like "Year 312" or "Long ago".' },
      title: { type: 'string', description: 'What happened.' },
      body: { type: 'string' },
      after: { type: 'string', description: 'Id or title of the event it comes after (new events only).' },
      who: { type: 'array', items: { type: 'string' }, description: 'Names or ids of story bible entries involved.' },
      revealed_in: { type: 'string', description: 'Id or title of the scene that reveals it to the player.' },
    }, ['project']),
  },
  {
    name: 'read_achievements',
    description: 'Read the project\'s achievements (trophies): API name, title, description, type, status (idea, designed, implemented, tested), points, trophy grade, hidden/missable flags, unlock condition, progress stat and target, icons, and problems VG Builder found.',
    inputSchema: obj({ project: P }, ['project']),
    read: true,
  },
  {
    name: 'save_achievement',
    description: 'Add an achievement, or update one by id or API name. Only the fields you pass change on an update. A new achievement without api_name gets one from its title (ACH_...).',
    inputSchema: obj({
      project: P,
      id: { type: 'string' },
      api_name: { type: 'string', description: 'Letters, numbers and _ (e.g. ACH_FIRST_DELIVERY). Also used to find an existing achievement.' },
      title: { type: 'string' },
      description: { type: 'string', description: 'What players read.' },
      type: { type: 'string', enum: ['story', 'progression', 'collection', 'skill', 'exploration', 'misc'] },
      status: { type: 'string', enum: ['idea', 'designed', 'implemented', 'tested'] },
      points: { type: 'integer', minimum: 0, maximum: 1000 },
      grade: { type: 'string', enum: ['', 'bronze', 'silver', 'gold', 'platinum'] },
      hidden: { type: 'boolean' },
      hidden_description: { type: 'string' },
      unlock: { type: 'string', description: 'Exactly when it unlocks, for whoever builds it.' },
      stat: { type: 'string', description: 'Progress stat name, e.g. drones_destroyed.' },
      target: { type: 'integer', minimum: 0 },
      missable: { type: 'boolean' },
      missable_note: { type: 'string' },
      notes: { type: 'string' },
    }, ['project']),
  },
  {
    name: 'list_assets',
    description: 'List the project\'s asset files (art, models, audio…) with their notes: status, tags, assignee, origin, license, author. Search by name, folder or tag.',
    inputSchema: obj({
      project: P,
      search: { type: 'string', description: 'Words that must all appear in the path, tags or notes.' },
      category: { type: 'string', enum: ['', 'model', 'texture', 'material', 'audio', 'video', 'animation', 'level', 'engine', 'code', 'font', 'doc', 'other'] },
      status: { type: 'string', enum: ASSET_STATUS },
      limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Default 100.' },
    }, ['project']),
    read: true,
  },
  {
    name: 'update_asset',
    description: 'Change one asset\'s notes in VG Builder (never the file itself): status, tags, assignee, origin, author, license, source URL or notes. Only the fields you pass change.',
    inputSchema: obj({
      project: P,
      path: { type: 'string', description: 'The asset\'s path inside the project, as list_assets shows it (e.g. art/sprites/hero.png).' },
      status: { type: 'string', enum: ASSET_STATUS },
      add_tags: { type: 'array', items: { type: 'string' } },
      remove_tags: { type: 'array', items: { type: 'string' } },
      assignee: { type: 'string' },
      origin: { type: 'string', enum: ORIGINS },
      author: { type: 'string' },
      license: { type: 'string' },
      source_url: { type: 'string' },
      notes: { type: 'string', description: 'Replaces the notes.' },
      append_notes: { type: 'string', description: 'Added to the end of the notes.' },
    }, ['project', 'path']),
  },
];

// -------------------------------------------------------------- helpers
class ToolError extends Error {}
const fail = (msg) => { throw new ToolError(msg); };
const has = (o, k) => o[k] !== undefined && o[k] !== null;
const norm = (s) => String(s || '').trim().toLowerCase();

async function findProject(store, ref) {
  if (!ref) fail('Say which project (see list_projects).');
  const list = store.config.projects;
  const r = norm(ref);
  let p = list.find((x) => x.id === ref) || list.find((x) => norm(x.root) === r || norm(path.resolve(String(ref))) === norm(x.root));
  if (!p) {
    for (const x of list) {
      const meta = await store.getProject(x.id).catch(() => null);
      if (meta && norm(meta.name) === r) { p = x; break; }
    }
  }
  if (!p) {
    const names = [];
    for (const x of list) {
      const meta = await store.getProject(x.id).catch(() => null);
      names.push(meta ? meta.name : path.basename(x.root));
    }
    fail(`No project called "${ref}". Projects: ${names.join(', ') || '(none yet)'}.`);
  }
  return p.id;
}
// An item by id, or by exact title (case-insensitive).
function pick(list, ref, titleKey = 'title', what = 'item') {
  if (!ref) return null;
  const byId = list.find((x) => x.id === ref);
  if (byId) return byId;
  const matches = list.filter((x) => norm(x[titleKey]) === norm(ref));
  if (matches.length > 1) fail(`More than one ${what} is called "${ref}": use its id.`);
  if (!matches.length) fail(`No ${what} "${ref}".`);
  return matches[0];
}
const entryIds = (story, refs) => (refs || []).map((r) => pick(story.entries, r, 'name', 'story bible entry').id);
const validDate = (d) => {
  if (!d) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d))) fail(`"${d}" isn't a date: use YYYY-MM-DD.`);
  return d;
};
const apiNameFor = (title) => 'ACH_' + (String(title).normalize('NFKD').replace(/[^\w\s]/g, '').trim().replace(/\s+/g, '_').toUpperCase().slice(0, 60) || 'NEW');

function outlineNumbers(outline) {
  let act = 0; let ch = 0; let sc = 0; let inCh = false;
  return outline.map((b) => {
    if (b.level === 0) { act++; ch = 0; sc = 0; inCh = false; return String(act); }
    if (b.level === 1) { ch++; sc = 0; inCh = true; return `${act || 1}.${ch}`; }
    sc++;
    return inCh ? `${act || 1}.${ch}.${sc}` : `${act || 1}.${sc}`;
  });
}
const blockEnd = (o, i) => { let j = i + 1; while (j < o.length && o[j].level > o[i].level) j++; return j; };

// ------------------------------------------------------------ the tools
const handlers = {
  async list_projects(b) {
    const out = [];
    for (const p of b.store.config.projects) {
      const meta = await b.store.getProject(p.id).catch(() => null);
      out.push({ id: p.id, name: meta ? meta.name : path.basename(p.root), engine: (meta && meta.engine) || '', folder: p.root, available: !!meta });
    }
    return { projects: out };
  },

  async get_project_summary(b, a) {
    const id = await findProject(b.store, a.project);
    const meta = await b.store.getProject(id);
    const scan = await b.scan(id).catch(() => ({ files: [] }));
    const byCat = {};
    const byStatus = {};
    for (const f of scan.files) {
      byCat[f.category] = (byCat[f.category] || 0) + 1;
      const st = (meta.assets[f.rel] || {}).status || 'none';
      byStatus[st] = (byStatus[st] || 0) + 1;
    }
    const third = new Set(['purchased', 'free', 'licensed', 'commissioned', 'generated']);
    const unlicensed = Object.entries(meta.assets).filter(([, m]) => third.has(m.origin) && !m.license).map(([rel]) => rel);
    const gdd = await b.store.getGdd(id).catch(() => null);
    const story = await b.store.getData(id, 'story').catch(() => null);
    const ach = await b.store.getData(id, 'achievements').catch(() => null);
    return {
      name: meta.name,
      engine: meta.engine,
      description: meta.description,
      assets: { files: scan.files.length, byType: byCat, byStatus, unlicensedThirdParty: unlicensed.slice(0, 50) },
      tools: meta.tools.map((t) => ({ name: t.name, version: t.version, category: t.category, license: t.license, usedFor: t.usedFor })),
      designDoc: gdd ? { title: gdd.title, sections: gdd.sections.length, done: gdd.sections.filter((s) => s.status === 'done').length, assigned: gdd.sections.filter((s) => s.assignee).length } : null,
      story: story ? { entries: story.entries.length, scenes: story.outline.filter((x) => x.level === 2).length, scenesDone: story.outline.filter((x) => x.level === 2 && x.status === 'done').length, timelineEvents: story.timeline.length, graphs: story.graphs.length } : null,
      achievements: ach ? { count: ach.items.length, points: ach.items.reduce((n, x) => n + x.points, 0), tested: ach.items.filter((x) => x.status === 'tested').length } : null,
      recentActivity: meta.activity.slice(0, 10).map((x) => `${x.at.slice(0, 16).replace('T', ' ')} ${x.by || 'VG Builder'}: ${x.text}`),
    };
  },

  async read_design_doc(b, a) {
    const id = await findProject(b.store, a.project);
    const gdd = await b.store.getGdd(id);
    if (!gdd) return { exists: false, note: 'This project has no design doc yet. add_design_doc_section creates one.' };
    const sections = a.section ? [pick(gdd.sections, a.section, 'title', 'section')] : gdd.sections;
    return { title: gdd.title, updatedAt: gdd.updatedAt, sections: sections.map((s) => ({ id: s.id, title: s.title, assignee: s.assignee || '', status: s.status || '', due: s.due || '', body: s.body })) };
  },

  async update_design_doc_section(b, a) {
    const id = await findProject(b.store, a.project);
    let sid;
    let name;
    const { data } = await b.store.modifyDoc(id, 'gdd', (doc) => {
      const s = pick(doc.sections, a.section, 'title', 'section');
      if (has(a, 'body') && has(a, 'append')) fail('Pass body or append, not both.');
      if (has(a, 'body')) s.body = a.body;
      if (has(a, 'append')) s.body = s.body.replace(/\s+$/, '') + (s.body.trim() ? '\n\n' : '') + a.append;
      if (has(a, 'title')) s.title = a.title;
      if (has(a, 'assignee')) s.assignee = a.assignee.trim();
      if (has(a, 'status')) s.status = a.status;
      if (has(a, 'due')) s.due = validDate(a.due);
      sid = s.id;
      name = s.title;
    }, { by: BY, note: () => `Edited the design doc section "${name || 'Untitled section'}"` });
    b.changed('gdd', id);
    const s = data.sections.find((x) => x.id === sid) || {};
    return { saved: true, section: { id: s.id, title: s.title, assignee: s.assignee || '', status: s.status || '', due: s.due || '' } };
  },

  async add_design_doc_section(b, a) {
    const id = await findProject(b.store, a.project);
    const meta = await b.store.getProject(id);
    const sec = { id: uid(), title: a.title, body: a.body || '' };
    if (a.assignee) sec.assignee = a.assignee.trim();
    if (a.status) sec.status = a.status;
    if (a.due) sec.due = validDate(a.due);
    await b.store.modifyDoc(id, 'gdd', (doc) => {
      if (!doc.title && !doc.sections.length) doc.title = `${meta.name}: Game Design Document`;
      const at = a.after ? doc.sections.indexOf(pick(doc.sections, a.after, 'title', 'section')) + 1 : doc.sections.length;
      doc.sections.splice(at, 0, sec);
    }, { by: BY, note: `Added the design doc section "${a.title}"` });
    b.changed('gdd', id);
    return { saved: true, section: { id: sec.id, title: sec.title } };
  },

  async read_story(b, a) {
    const id = await findProject(b.store, a.project);
    const d = await b.store.getData(id, 'story');
    if (!d) return { exists: false, note: 'This project has no story yet. save_story_entry, save_outline_item and save_timeline_event start one.' };
    const part = a.part || 'all';
    const name = (eid) => { const e = d.entries.find((x) => x.id === eid); return e ? e.name : null; };
    const nums = outlineNumbers(d.outline);
    const out = {};
    if (part === 'all' || part === 'bible') {
      out.bible = d.entries.map((e) => ({ id: e.id, type: e.type, name: e.name, summary: e.summary, body: e.body, tags: e.tags, related: e.links.map(name).filter(Boolean), assets: e.assets }));
    }
    if (part === 'all' || part === 'outline') {
      out.outline = d.outline.map((x, i) => ({ id: x.id, level: LEVEL_NAMES[x.level], number: nums[i], title: x.title, status: x.level === 2 ? x.status : undefined, summary: x.summary, who: x.entries.map(name).filter(Boolean), assets: x.assets, dialogueAndQuests: x.graphs.length ? x.graphs.map((gid) => { const g = d.graphs.find((y) => y.id === gid); return `${g.kind}: ${g.name || 'Untitled'}`; }) : undefined }));
    }
    if (part === 'all' || part === 'timeline') {
      out.timeline = d.timeline.map((t) => {
        const sc = d.outline.findIndex((x) => x.id === t.scene);
        return { id: t.id, when: t.when, title: t.title, body: t.body, who: t.entries.map(name).filter(Boolean), revealedIn: sc >= 0 ? `${LEVEL_NAMES[d.outline[sc].level]} ${nums[sc]}: ${d.outline[sc].title}` : null };
      });
    }
    if (part === 'all' || part === 'dialogue') {
      out.dialogue = d.graphs.map((g) => {
        const node = (nid) => g.nodes.find((n) => n.id === nid);
        return {
          id: g.id, name: g.name, kind: g.kind,
          builtFromScene: g.scene || undefined,
          boxes: g.nodes.map((n) => ({
            id: n.id, type: n.type, speaker: name(n.speaker) || n.who || undefined, text: n.text,
            next: g.edges.filter((e) => e.from === n.id).map((e) => ({ to: e.to, toType: (node(e.to) || {}).type, label: e.label || undefined, condition: e.cond || undefined })),
          })),
        };
      });
    }
    return out;
  },

  async save_story_entry(b, a) {
    const id = await findProject(b.store, a.project);
    if (!a.id && !a.name) fail('A new entry needs a name.');
    if (a.type && !ENTRY_TYPES.includes(a.type)) fail(`type must be one of ${ENTRY_TYPES.join(', ')}.`);
    let result;
    await b.store.modifyDoc(id, 'story', (d) => {
      let e = a.id ? d.entries.find((x) => x.id === a.id) : null;
      if (a.id && !e) fail(`No story bible entry with id ${a.id}.`);
      const isNew = !e;
      if (!e) {
        e = { id: uid(), type: a.type || 'character', name: '', summary: '', body: '', tags: [], assets: [], links: [] };
        d.entries.push(e);
      }
      if (has(a, 'type')) e.type = a.type;
      if (has(a, 'name')) e.name = a.name;
      if (has(a, 'summary')) e.summary = a.summary;
      if (has(a, 'body')) e.body = a.body;
      if (has(a, 'tags')) e.tags = a.tags;
      if (has(a, 'related')) e.links = entryIds(d, a.related).filter((x) => x !== e.id);
      result = { saved: true, added: isNew, entry: { id: e.id, type: e.type, name: e.name } };
    }, { by: BY, note: () => `${result.added ? 'Added' : 'Edited'} the story entry "${result.entry.name}"` });
    b.changed('story', id);
    return result;
  },

  async save_outline_item(b, a) {
    const id = await findProject(b.store, a.project);
    if (!a.id && !a.title) fail('A new outline item needs a title.');
    let result;
    await b.store.modifyDoc(id, 'story', (d) => {
      const o = d.outline;
      let x = a.id ? o.find((y) => y.id === a.id) : null;
      if (a.id && !x) fail(`No outline item with id ${a.id}.`);
      const isNew = !x;
      if (!x) {
        x = { id: uid(), level: LEVELS[a.level || 'scene'], title: '', summary: '', status: 'idea', entries: [], assets: [], graphs: [] };
        let at = o.length;
        if (a.after) {
          const ref = pick(o, a.after, 'title', 'outline item');
          const i = o.indexOf(ref);
          at = x.level <= ref.level ? blockEnd(o, i) : i + 1;
        }
        o.splice(at, 0, x);
      }
      if (has(a, 'level')) x.level = LEVELS[a.level];
      if (has(a, 'title')) x.title = a.title;
      if (has(a, 'summary')) x.summary = a.summary;
      if (has(a, 'status')) x.status = a.status;
      if (has(a, 'who')) x.entries = entryIds(d, a.who);
      result = { saved: true, added: isNew, item: { id: x.id, level: LEVEL_NAMES[x.level], number: outlineNumbers(o)[o.indexOf(x)], title: x.title } };
    }, { by: BY, note: () => `${result.added ? 'Added' : 'Edited'} the ${result.item.level} "${result.item.title}"` });
    b.changed('story', id);
    return result;
  },

  async save_timeline_event(b, a) {
    const id = await findProject(b.store, a.project);
    if (!a.id && !a.title) fail('A new event needs a title.');
    let result;
    await b.store.modifyDoc(id, 'story', (d) => {
      const t = d.timeline;
      let x = a.id ? t.find((y) => y.id === a.id) : null;
      if (a.id && !x) fail(`No timeline event with id ${a.id}.`);
      const isNew = !x;
      if (!x) {
        x = { id: uid(), when: '', title: '', body: '', entries: [], scene: '' };
        t.splice(a.after ? t.indexOf(pick(t, a.after, 'title', 'timeline event')) + 1 : t.length, 0, x);
      }
      if (has(a, 'when')) x.when = a.when;
      if (has(a, 'title')) x.title = a.title;
      if (has(a, 'body')) x.body = a.body;
      if (has(a, 'who')) x.entries = entryIds(d, a.who);
      if (has(a, 'revealed_in')) x.scene = a.revealed_in ? pick(d.outline, a.revealed_in, 'title', 'scene').id : '';
      result = { saved: true, added: isNew, event: { id: x.id, when: x.when, title: x.title } };
    }, { by: BY, note: () => `${result.added ? 'Added' : 'Edited'} the timeline event "${result.event.title}"` });
    b.changed('story', id);
    return result;
  },

  async read_achievements(b, a) {
    const id = await findProject(b.store, a.project);
    const d = await b.store.getData(id, 'achievements');
    if (!d || !d.items.length) return { achievements: [], note: 'No achievements yet. save_achievement adds one.' };
    const names = new Map();
    for (const x of d.items) if (x.apiName) names.set(x.apiName.toUpperCase(), (names.get(x.apiName.toUpperCase()) || 0) + 1);
    return {
      totalPoints: d.items.reduce((n, x) => n + x.points, 0),
      achievements: d.items.map((x) => {
        const problems = [];
        if (!x.description) problems.push('no description');
        if (!x.icon) problems.push('no unlocked icon');
        if (!x.unlock) problems.push('no unlock condition');
        if (!x.apiName) problems.push('no API name');
        else if (!/^[A-Za-z0-9_]+$/.test(x.apiName)) problems.push('API name has characters other than letters, numbers and _');
        else if (names.get(x.apiName.toUpperCase()) > 1) problems.push('duplicate API name');
        return { id: x.id, apiName: x.apiName, title: x.title, description: x.description, type: x.type, status: x.status, points: x.points, grade: x.grade, hidden: x.hidden, hiddenDescription: x.hiddenDescription, unlock: x.unlock, stat: x.stat, target: x.target, missable: x.missable, missableNote: x.missableNote, icon: x.icon, iconLocked: x.iconLocked, notes: x.notes, problems };
      }),
    };
  },

  async save_achievement(b, a) {
    const id = await findProject(b.store, a.project);
    let result;
    await b.store.modifyDoc(id, 'achievements', (d) => {
      let x = a.id ? d.items.find((y) => y.id === a.id) : a.api_name ? d.items.find((y) => norm(y.apiName) === norm(a.api_name)) : null;
      if (a.id && !x) fail(`No achievement with id ${a.id}.`);
      const isNew = !x;
      if (!x) {
        if (!a.title) fail('A new achievement needs a title.');
        x = { id: uid(), apiName: '', title: '', description: '', hidden: false, hiddenDescription: '', type: 'misc', status: 'idea', points: 0, grade: '', icon: '', iconLocked: '', stat: '', target: 0, unlock: '', missable: false, missableNote: '', story: [], notes: '' };
        d.items.push(x);
      }
      const map = { api_name: 'apiName', title: 'title', description: 'description', type: 'type', status: 'status', points: 'points', grade: 'grade', hidden: 'hidden', hidden_description: 'hiddenDescription', unlock: 'unlock', stat: 'stat', target: 'target', missable: 'missable', missable_note: 'missableNote', notes: 'notes' };
      for (const [k, f] of Object.entries(map)) if (has(a, k)) x[f] = a[k];
      if (!x.apiName) x.apiName = apiNameFor(x.title);
      result = { saved: true, added: isNew, achievement: { id: x.id, apiName: x.apiName, title: x.title } };
    }, { by: BY, note: () => `${result.added ? 'Added' : 'Edited'} the achievement "${result.achievement.title}"` });
    b.changed('achievements', id);
    return result;
  },

  async list_assets(b, a) {
    const id = await findProject(b.store, a.project);
    const meta = await b.store.getProject(id);
    const scan = await b.scan(id);
    const words = norm(a.search).split(/\s+/).filter(Boolean);
    const limit = Math.min(500, a.limit || 100);
    const rows = [];
    let matches = 0;
    for (const f of scan.files) {
      const m = meta.assets[f.rel] || {};
      if (a.category && f.category !== a.category) continue;
      if (a.status && (m.status || '') !== a.status) continue;
      const hay = `${f.rel} ${(m.tags || []).join(' ')} ${m.notes || ''} ${m.author || ''}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
      matches++;
      if (rows.length < limit) {
        rows.push({ path: f.rel, type: f.category, size: f.size, status: m.status || '', tags: m.tags || [], assignee: m.assignee || '', origin: m.origin || '', author: m.author || '', license: m.license || '', sourceUrl: m.sourceUrl || '', notes: m.notes || '' });
      }
    }
    return { total: matches, shown: rows.length, assets: rows, more: matches > rows.length ? 'Narrow it down with search, category or status, or raise limit.' : undefined };
  },

  async update_asset(b, a) {
    const id = await findProject(b.store, a.project);
    const rel = String(a.path).replace(/\\/g, '/').replace(/^\.?\//, '');
    const scan = await b.scan(id);
    if (!scan.files.some((f) => f.rel === rel)) {
      const lower = scan.files.find((f) => f.rel.toLowerCase() === rel.toLowerCase());
      fail(lower ? `No asset "${rel}". Did you mean "${lower.rel}"?` : `No asset "${rel}" in the project (see list_assets).`);
    }
    const meta = await b.store.getProject(id);
    const cur = meta.assets[rel] || {};
    const patch = {};
    for (const [k, f] of Object.entries({ status: 'status', assignee: 'assignee', origin: 'origin', author: 'author', license: 'license', source_url: 'sourceUrl', notes: 'notes' })) if (has(a, k)) patch[f] = a[k];
    if (has(a, 'append_notes')) patch.notes = (has(a, 'notes') ? a.notes : cur.notes || '').replace(/\s+$/, '') + ((has(a, 'notes') ? a.notes : cur.notes || '').trim() ? '\n' : '') + a.append_notes;
    if (a.add_tags) patch.addTags = a.add_tags.map((t) => String(t).replace(/^#/, ''));
    if (a.remove_tags) patch.removeTags = a.remove_tags.map((t) => String(t).replace(/^#/, ''));
    if (!Object.keys(patch).length) fail('Nothing to change: pass at least one field.');
    const next = await b.store.updateAssets(id, [rel], patch, { by: BY });
    b.changed('project', id);
    const m = next.assets[rel] || {};
    return { saved: true, asset: { path: rel, status: m.status || '', tags: m.tags || [], assignee: m.assignee || '', origin: m.origin || '', license: m.license || '', notes: m.notes || '' } };
  },
};

// Run a tool. Returns MCP tool-result content.
async function callTool(backend, name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { isError: true, content: [{ type: 'text', text: `Unknown tool ${name}.` }] };
  try {
    if (!tool.read && backend.store.config.prefs.claudeWrite === false) {
      fail('VG Builder is set to let Claude read projects but not change them. The person can allow changes in VG Builder: App settings > Claude.');
    }
    const value = await handlers[name](backend, args || {});
    return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: e instanceof ToolError ? e.message : `VG Builder couldn't do that: ${e.message}` }] };
  }
}

const toolList = () => TOOLS.map(({ name, description, inputSchema, read }) => ({ name, description, inputSchema, annotations: { readOnlyHint: !!read, destructiveHint: false } }));

module.exports = { TOOLS, toolList, callTool };
