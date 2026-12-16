'use strict';
// Import an Obsidian note, several notes, or a vault folder as design doc
// sections. Obsidian notes are Markdown plus a few extensions; these are turned
// into the plain Markdown the Design Doc renders:
//   [[Note#Heading|alias]]  -> alias (or "Note › Heading")
//   ![[image.png]]          -> *(image: image.png)*      (images aren't stored in the doc)
//   ![[Other note]]         -> *(embedded note: Other note)*
//   > [!tip] Title          -> > **Tip: Title**
//   ==highlight==           -> **highlight**
//   %%comment%%             -> removed
//   --- YAML properties --- -> removed (a `title` property names the section)
// Code blocks are left exactly as they are.

const fsp = require('node:fs').promises;
const path = require('node:path');

const MAX_FILE = 2 * 1024 * 1024;
const MAX_TOTAL = 10 * 1024 * 1024;
const MAX_NOTES = 500;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|avif|tiff?|psd|kra|aseprite)$/i;
const SKIP_DIRS = new Set(['.obsidian', '.trash', '.git', 'node_modules']);
// Names that suggest an index / Map of Content note (used to break ties).
const INDEX_NAME = /(^|[\s_-])(index|readme|home|moc|gdd|design doc(ument)?)([\s_-]|$)/i;

// ---------------------------------------------------------------- properties
function splitFrontmatter(text) {
  const t = String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const m = t.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!m) return { props: {}, body: t };
  const props = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) props[kv[1].toLowerCase()] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return { props, body: t.slice(m[0].length) };
}

// ------------------------------------------------------------- conversion
function cap(s) {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function convertLine(line, stats) {
  // Callout header: > [!type]+ Optional title
  line = line.replace(/^(\s*>\s*)\[!([\w-]+)\][+-]?[ \t]*(.*)$/, (_, q, type, title) => {
    stats.callouts++;
    return `${q}**${cap(type.toLowerCase())}${title ? `: ${title.trim()}` : ''}**`;
  });
  // Embeds first (they start with !)
  line = line.replace(/!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g, (_, target) => {
    const t = target.trim();
    if (IMAGE_EXT.test(t)) {
      stats.images++;
      return `*(image: ${path.basename(t)})*`;
    }
    stats.embeds++;
    return `*(embedded note: ${t.replace(/\.md$/i, '')})*`;
  });
  // Standard Markdown images pointing at local files (the doc can't show them)
  line = line.replace(/!\[([^\]]*)\]\((?!https?:)([^)]+)\)/g, (_, alt, src) => {
    stats.images++;
    return `*(image: ${alt || path.basename(decodeURIComponent(src.split(/[?#]/)[0]))})*`;
  });
  // Wikilinks: [[Note]], [[Note|alias]], [[Note#Heading]], [[#Heading]]
  line = line.replace(/\[\[([^\]|#]*)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g, (_, target, heading, alias) => {
    stats.links++;
    if (alias && alias.trim()) return alias.trim();
    const t = (target || '').trim().replace(/\.md$/i, '');
    const hd = (heading || '').replace(/^\^/, '').trim();
    if (!t) return hd;
    return hd ? `${t} › ${hd}` : t;
  });
  // ==highlight== -> **highlight**
  line = line.replace(/==([^=\n]+)==/g, '**$1**');
  return line;
}

// Convert a note body. Code blocks and inline code are left untouched.
function convertBody(md, stats = newStats()) {
  let text = String(md).replace(/\r\n?/g, '\n');
  const out = [];
  let fence = null;
  // %%comments%% can span lines; strip them outside code fences.
  const lines = text.split('\n');
  let inComment = false;
  for (let line of lines) {
    const f = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      out.push(line);
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
      continue;
    }
    if (f && !inComment) {
      fence = f[1];
      out.push(line);
      continue;
    }
    // remove comments (possibly opening/closing on this line)
    let kept = '';
    let rest = line;
    while (rest.length) {
      const i = rest.indexOf('%%');
      if (i < 0) {
        if (!inComment) kept += rest;
        break;
      }
      if (!inComment) kept += rest.slice(0, i);
      else stats.comments++;
      inComment = !inComment;
      rest = rest.slice(i + 2);
    }
    if (inComment && !kept.trim() && line.includes('%%') === false) continue; // a line inside a comment
    // protect inline code spans from conversion
    const parts = kept.split(/(`[^`]*`)/);
    out.push(parts.map((p, i) => (i % 2 ? p : convertLine(p, stats))).join(''));
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function newStats() {
  return { images: 0, embeds: 0, callouts: 0, links: 0, comments: 0 };
}

// ------------------------------------------------------- one note -> sections
// Split at the top heading level the note uses for its parts. A single H1 at
// the top becomes the document title.
function splitIntoSections(md, fallbackTitle) {
  const lines = md.split('\n');
  const heads = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    const m = !fence && l.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (m) heads.push({ i, level: m[1].length, text: m[2].trim() });
  });
  let title = '';
  let start = 0;
  const h1s = heads.filter((x) => x.level === 1);
  if (h1s.length === 1 && heads[0] === h1s[0] && !lines.slice(0, heads[0].i).join('').trim()) {
    title = h1s[0].text;
    start = heads[0].i + 1;
  }
  const rest = heads.filter((x) => x.i >= start);
  if (!rest.length) return { title, sections: [{ title: title || fallbackTitle, body: lines.slice(start).join('\n').trim() }] };
  const level = Math.min(...rest.map((x) => x.level));
  const cuts = rest.filter((x) => x.level === level);
  const sections = [];
  const intro = lines.slice(start, cuts[0].i).join('\n').trim();
  if (intro) sections.push({ title: 'Introduction', body: intro });
  cuts.forEach((c, k) => {
    const end = k + 1 < cuts.length ? cuts[k + 1].i : lines.length;
    // Deeper headings inside a section move up so the section's own heading level becomes "##".
    const body = lines.slice(c.i + 1, end).map((l) => l.replace(/^(#{1,6})(\s)/, (_, h, s) => '#'.repeat(Math.max(1, h.length - level + 1)) + s)).join('\n').trim();
    sections.push({ title: c.text, body });
  });
  return { title, sections };
}

// --------------------------------------------------------------- reading
async function listNotes(dir, depth = 4, out = []) {
  let ents;
  try {
    ents = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of ents) {
    if (out.length >= MAX_NOTES) break;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth > 0 && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) await listNotes(p, depth - 1, out);
    } else if (e.isFile() && /\.md$/i.test(e.name)) out.push(p);
  }
  return out;
}

async function readNote(file, budget) {
  const st = await fsp.stat(file);
  if (st.size > MAX_FILE) throw new Error(`${path.basename(file)} is larger than 2 MB.`);
  budget.used += st.size;
  if (budget.used > MAX_TOTAL) throw new Error('These notes add up to more than 10 MB. Import fewer at a time.');
  const { props, body } = splitFrontmatter(await fsp.readFile(file, 'utf8'));
  const name = path.basename(file, path.extname(file));
  return { file, name, props, body };
}

const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

// Several notes: one section each. An index/MOC note orders them by its links.
function notesToSections(notes, stats) {
  const byName = new Map(notes.map((n) => [n.name.toLowerCase(), n]));
  // The index is the note that links to the most of the others (at least 2 and
  // 40% of them); a name like "GDD", "Index" or "MOC" breaks ties.
  const linksOf = (n) => {
    const set = [];
    for (const m of n.body.matchAll(/\[\[([^\]|#]+)/g)) {
      const t = byName.get(path.basename(m[1].trim()).replace(/\.md$/i, '').toLowerCase());
      if (t && t !== n && !set.includes(t)) set.push(t);
    }
    return set;
  };
  let index = null;
  let best = -1;
  for (const n of notes) {
    const score = linksOf(n).length * 2 + (INDEX_NAME.test(n.name) ? 1 : 0);
    if (linksOf(n).length >= 2 && linksOf(n).length >= 0.4 * (notes.length - 1) && score > best) {
      best = score;
      index = n;
    }
  }
  let ordered = notes.slice().sort((a, b) => natural(a.file, b.file));
  let title = '';
  const sections = [];
  if (index) {
    title = index.props.title || (index.body.match(/^#\s+(.+)$/m) || [])[1] || '';
    const linked = linksOf(index);
    ordered = [...linked, ...ordered.filter((n) => n !== index && !linked.includes(n))];
    // Keep the index note's own text if it's more than a list of links.
    const own = index.body.replace(/^#\s+.+$/m, '').split('\n').filter((l) => !/^\s*([-*+]|\d+[.)])?\s*!?\[\[[^\]]+\]\]\s*$/.test(l)).join('\n').trim();
    if (own) sections.push({ title: 'Overview', body: convertBody(own, stats), from: index.file });
  }
  for (const n of ordered) {
    let body = n.body;
    let t = n.props.title || '';
    const h1 = body.match(/^\s*#\s+(.+?)\s*$/m);
    if (!t && h1 && body.trim().startsWith('#')) {
      t = h1[1];
      body = body.replace(h1[0], '');
    }
    body = convertBody(body, stats);
    if (!body && !t) continue;
    sections.push({ title: t || n.name, body, from: n.file });
  }
  return { title, sections };
}

function summary(stats, notes) {
  const w = [];
  if (stats.images) w.push(`${stats.images} image${stats.images === 1 ? ' is' : 's are'} shown as a placeholder: the design doc stores text only.`);
  if (stats.embeds) w.push(`${stats.embeds} embedded note${stats.embeds === 1 ? ' is' : 's are'} shown as a placeholder.`);
  if (stats.links) w.push(`${stats.links} link${stats.links === 1 ? '' : 's'} between notes became plain text.`);
  if (stats.callouts) w.push(`${stats.callouts} callout${stats.callouts === 1 ? '' : 's'} became quotes.`);
  if (stats.comments) w.push(`${stats.comments} %%comment%%${stats.comments === 1 ? ' was' : 's were'} left out.`);
  if (notes >= MAX_NOTES) w.push(`Only the first ${MAX_NOTES} notes were read.`);
  return w;
}

// Import selected .md files (one file: split at headings; several: a section each).
async function importFiles(files) {
  const budget = { used: 0 };
  const notes = [];
  for (const f of files.slice(0, MAX_NOTES)) notes.push(await readNote(f, budget));
  const stats = newStats();
  if (notes.length === 1) {
    const n = notes[0];
    const split = splitIntoSections(convertBody(n.body, stats), n.name);
    return { title: n.props.title || split.title || n.name, sections: split.sections, notes: 1, warnings: summary(stats, 1) };
  }
  const r = notesToSections(notes, stats);
  return { title: r.title, sections: r.sections, notes: notes.length, warnings: summary(stats, notes.length) };
}

// Import every note in a folder (a vault or a folder inside one).
async function importFolder(dir) {
  const files = await listNotes(dir);
  if (!files.length) throw new Error('No Markdown (.md) notes in that folder.');
  const r = await importFiles(files);
  if (files.length > 1 && !r.title) r.title = path.basename(dir);
  return r;
}

module.exports = { importFiles, importFolder, convertBody, splitFrontmatter, splitIntoSections, notesToSections, newStats };
