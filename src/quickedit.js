'use strict';
// "Edit design doc with VG Builder": open one design doc file on its own,
// edit it, and save it back to the same file. Three kinds of target:
//   a folder      -> <folder>\.vgbuilder\gdd.json (created on first save)
//   a .json file  -> VG Builder's own design doc format
//   a .md file    -> any Markdown note, edited losslessly: properties, the text
//                    before the first heading, heading levels, [[links]] and
//                    everything else are written back exactly as they were.
// Saving never replaces a newer file silently: the caller compares the file's
// fingerprint with the one it was opened at, and asks the user first.

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { MARK } = require('./gddcopy');

const MAX_SIZE = 10 * 1024 * 1024;
const hash = (t) => crypto.createHash('sha1').update(String(t == null ? '' : t)).digest('hex');
let idSeq = 0;
const newId = () => `q${Date.now().toString(36)}${(idSeq++).toString(36)}`;

// --------------------------------------------------------------- targets
// Resolve what was right-clicked into the file to edit.
async function resolveTarget(p) {
  const abs = path.resolve(String(p));
  const st = await fsp.stat(abs).catch(() => null);
  if (!st) throw new Error(`${abs} doesn't exist.`);
  if (st.isDirectory()) {
    return { file: path.join(abs, '.vgbuilder', 'gdd.json'), kind: 'json', name: path.basename(abs) || abs, folder: abs };
  }
  const ext = path.extname(abs).toLowerCase();
  if (ext === '.json') {
    const dir = path.dirname(abs);
    const folder = path.basename(dir).toLowerCase() === '.vgbuilder' ? path.dirname(dir) : dir;
    return { file: abs, kind: 'json', name: path.basename(folder), folder };
  }
  if (ext === '.md' || ext === '.markdown') return { file: abs, kind: 'md', name: path.basename(abs, path.extname(abs)), folder: path.dirname(abs) };
  throw new Error('Choose a project folder, a design doc (gdd.json) or a Markdown (.md) file.');
}

// A Markdown copy made by VG Builder: the project's real design doc, if found
// in a .vgbuilder folder at or above the note.
async function projectDocFor(mdFile, text) {
  if (!String(text || '').replace(/^﻿/, '').startsWith(MARK)) return null;
  let dir = path.dirname(mdFile);
  for (let i = 0; i < 5; i++) {
    const candidate = path.join(dir, '.vgbuilder', 'gdd.json');
    if (fs.existsSync(path.join(dir, '.vgbuilder'))) return candidate;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

// ---------------------------------------------------------------- JSON
function parseJsonDoc(text) {
  let raw;
  try {
    raw = JSON.parse(String(text).replace(/^﻿/, ''));
  } catch {
    throw new Error("This design doc file isn't valid JSON, so it can't be opened.");
  }
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.sections)) throw new Error("This JSON file isn't a VG Builder design doc.");
  return {
    title: typeof raw.title === 'string' ? raw.title : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    sections: raw.sections.filter((s) => s && typeof s === 'object').map((s) => ({
      id: typeof s.id === 'string' && s.id ? s.id : newId(),
      title: typeof s.title === 'string' ? s.title : '',
      body: typeof s.body === 'string' ? s.body : '',
      ...sectionExtras(s),
    })),
  };
}

// Assignee, status and due date of a section, kept when present.
function sectionExtras(s) {
  const out = {};
  if (typeof s.assignee === 'string' && s.assignee.trim()) out.assignee = s.assignee.trim().slice(0, 60);
  if (['draft', 'review', 'done'].includes(s.status)) out.status = s.status;
  if (typeof s.due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.due)) out.due = s.due;
  return out;
}

function serializeJsonDoc(doc) {
  const clean = {
    title: String((doc && doc.title) || ''),
    updatedAt: new Date().toISOString(),
    sections: ((doc && doc.sections) || []).map((s) => ({ id: String(s.id || newId()), title: String(s.title || ''), body: String(s.body || ''), ...sectionExtras(s) })),
  };
  return JSON.stringify(clean, null, 2);
}

// ------------------------------------------------------------- Markdown
// Lossless: everything that isn't a section heading or the title stays in a
// section body or in `meta`, and is written back in place.
function parseMarkdownDoc(text, fallbackTitle) {
  let t = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const meta = { frontmatter: '', mark: false, titleLine: false, level: 2 };
  const fm = t.match(/^---\n[\s\S]*?\n---[ \t]*(?:\n|$)/);
  if (fm) {
    meta.frontmatter = fm[0].replace(/\n$/, '');
    t = t.slice(fm[0].length);
  }
  const markLine = t.replace(/^\n+/, '');
  if (markLine.startsWith(MARK)) {
    meta.mark = true;
    t = markLine.slice(MARK.length);
  }
  const lines = t.split('\n');
  const heads = [];
  let fence = null;
  lines.forEach((l, i) => {
    const f = l.match(/^\s*(```+|~~~+)/);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      return;
    }
    if (f) { fence = f[1]; return; }
    const m = l.match(/^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/);
    if (m) heads.push({ i, level: m[1].length, text: m[2] });
  });
  let start = 0;
  let title = '';
  const h1s = heads.filter((h) => h.level === 1);
  const firstText = lines.findIndex((l) => l.trim() !== '');
  if (h1s.length === 1 && heads[0] === h1s[0] && heads[0].i === firstText) {
    title = h1s[0].text;
    meta.titleLine = true;
    start = heads[0].i + 1;
  }
  const rest = heads.filter((h) => h.i >= start);
  const trimBlank = (arr) => {
    let a = 0;
    let b = arr.length;
    while (a < b && !arr[a].trim()) a++;
    while (b > a && !arr[b - 1].trim()) b--;
    return arr.slice(a, b).join('\n');
  };
  const sections = [];
  if (!rest.length) {
    sections.push({ id: newId(), title: '', body: trimBlank(lines.slice(start)), noHeading: true });
  } else {
    meta.level = Math.min(...rest.map((h) => h.level));
    const cuts = rest.filter((h) => h.level === meta.level);
    const pre = trimBlank(lines.slice(start, cuts[0].i));
    if (pre) sections.push({ id: newId(), title: '', body: pre, noHeading: true });
    cuts.forEach((c, k) => {
      const end = k + 1 < cuts.length ? cuts[k + 1].i : lines.length;
      sections.push({ id: newId(), title: c.text, body: trimBlank(lines.slice(c.i + 1, end)) });
    });
  }
  if (!title && !meta.titleLine) title = fallbackTitle || '';
  return { doc: { title, sections }, meta };
}

function serializeMarkdownDoc(doc, meta = {}) {
  const level = meta.level || 2;
  const out = [];
  if (meta.frontmatter) out.push(meta.frontmatter, '');
  if (meta.mark) out.push(MARK, '');
  // Write a "# Title" line only if the note had one (or the user gave it a title it didn't have).
  if (meta.titleLine || (doc.title && meta.titleLine === undefined)) out.push(`# ${doc.title}`, '');
  for (const s of doc.sections || []) {
    // Text that sat before the first heading keeps having no heading (unless the user gave it a title).
    if (s.noHeading && !s.title) {
      if (String(s.body || '').trim()) out.push(String(s.body).replace(/\s+$/, ''), '');
      continue;
    }
    out.push(`${'#'.repeat(level)} ${s.title || 'Untitled section'}`, '');
    if (String(s.body || '').trim()) out.push(String(s.body).replace(/\s+$/, ''), '');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '') + '\n';
}

// ------------------------------------------------------------ file I/O
async function readFileText(file) {
  const st = await fsp.stat(file).catch(() => null);
  if (!st) return null;
  if (st.size > MAX_SIZE) throw new Error('This file is larger than 10 MB.');
  return fsp.readFile(file, 'utf8');
}

async function writeAtomic(file, text) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.vgb-tmp`;
  await fsp.writeFile(tmp, text, 'utf8');
  try {
    await fsp.rename(tmp, file);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

// Reading and writing go through an "io": the file itself by default, or the
// app's project store (so a shared-folder project saves to the shared copy).
const fileIO = (file) => ({ read: () => readFileText(file), write: (text) => writeAtomic(file, text) });

const parseText = (target, text) => (target.kind === 'json' ? { doc: parseJsonDoc(text), meta: {} } : parseMarkdownDoc(text, target.name));
const serialize = (target, doc, meta) => (target.kind === 'json' ? serializeJsonDoc(doc) : serializeMarkdownDoc(doc, meta));

// Open a target: { doc (null when there's no design doc yet), meta, baseHash, projectDoc }.
async function openDoc(target, io = fileIO(target.file)) {
  const text = await io.read();
  if (text == null) return { doc: null, meta: target.kind === 'md' ? { level: 2, titleLine: true } : {}, baseHash: hash(null), projectDoc: null };
  const { doc, meta } = parseText(target, text);
  return { doc, meta, baseHash: hash(text), projectDoc: target.kind === 'md' ? await projectDocFor(target.file, text) : null };
}

// Has the file changed since `baseHash`? { changed, hash }
async function checkDoc(target, baseHash, io = fileIO(target.file)) {
  const h = hash(await io.read());
  return { changed: h !== baseHash, hash: h };
}

// Save, unless the file changed since baseHash: then nothing is written and
// { changed: true } comes back, so the user can choose which version to keep.
// force: write anyway (the user chose to keep their version).
async function saveDoc(target, doc, meta, baseHash, { force = false, io = fileIO(target.file) } = {}) {
  const current = await checkDoc(target, baseHash, io);
  if (current.changed && !force) return { changed: true, hash: current.hash };
  const text = serialize(target, doc, meta);
  await io.write(text);
  return { changed: false, hash: hash(text), savedAt: new Date().toISOString() };
}

module.exports = { resolveTarget, openDoc, checkDoc, saveDoc, parseText, serialize, parseMarkdownDoc, serializeMarkdownDoc, parseJsonDoc, serializeJsonDoc, projectDocFor, readFileText, writeAtomic, fileIO, hash };
