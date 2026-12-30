'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

async function call(channel, ...args) {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

contextBridge.exposeInMainWorld('vg', {
  projects: {
    list: () => call('projects:list'),
    get: (id) => call('projects:get', id),
    add: (info) => call('projects:add', info),
    update: (id, patch) => call('projects:update', id, patch),
    remove: (id) => call('projects:remove', id),
    findMoved: (id) => call('projects:findMoved', id),
    checkFolder: (id, root) => call('projects:checkFolder', id, root),
    relocate: (id, root, opts) => call('projects:relocate', id, root, opts),
    root: (id) => call('projects:root', id),
    engine: (id) => call('projects:engine', id),
    launchEngine: (id) => call('projects:launchEngine', id),
    openInGolem: (id) => call('projects:openInGolem', id),
    golemProjects: () => call('golem:projects'),
  },
  assets: {
    scan: (id) => call('assets:scan', id),
    update: (id, rels, patch, opts) => call('assets:update', id, rels, patch, opts),
    forget: (id, rels) => call('assets:forget', id, rels),
    restore: (id, snap, note) => call('assets:restore', id, snap, note),
    relink: (id, from, to) => call('assets:relink', id, from, to),
  },
  conflicts: {
    list: (id) => call('conflicts:list', id),
    compare: (id, name) => call('conflicts:compare', id, name),
    restore: (id, name) => call('conflicts:restore', id, name),
    delete: (id, name) => call('conflicts:delete', id, name),
    reveal: (id, name) => call('conflicts:reveal', id, name),
  },
  fields: {
    set: (id, defs) => call('fields:set', id, defs),
    adoptAssignee: (id, fieldId) => call('fields:adoptAssignee', id, fieldId),
  },
  claims: {
    list: (id) => call('claims:list', id),
    set: (id, refs, minutes) => call('claims:set', id, refs, minutes),
  },
  gdd: {
    get: (id) => call('gdd:get', id),
    save: (id, doc, opts) => call('gdd:save', id, doc, opts),
    check: (id) => call('gdd:check', id),
    importObsidian: (kind) => call('gdd:import', kind),
    copyStatus: (id) => call('gddCopy:status', id),
    copyChoose: (id) => call('gddCopy:choose', id),
    copySet: (id) => call('gddCopy:set', id),
    copyStop: (id) => call('gddCopy:stop', id),
    copyOverwrite: (id) => call('gddCopy:overwrite', id),
    copyReveal: (id) => call('gddCopy:reveal', id),
  },
  story: {
    get: (id) => call('story:get', id),
    save: (id, data, opts) => call('story:save', id, data, opts),
    check: (id) => call('story:check', id),
  },
  achievements: {
    get: (id) => call('achievements:get', id),
    save: (id, data, opts) => call('achievements:save', id, data, opts),
    check: (id) => call('achievements:check', id),
  },
  buildwatch: {
    get: (id) => call('buildwatch:get', id),
    details: (id, test) => call('buildwatch:details', id, test),
    openLog: (id, test, reveal) => call('buildwatch:openLog', id, test, reveal),
  },
  // Exported Godot builds and their saves. Builds and saves go by the key that the lists give.
  builds: {
    list: (id) => call('builds:list', id),
    addDir: (id) => call('builds:addDir', id),
    removeDir: (id, dir) => call('builds:removeDir', id, dir),
    inspect: (id, key) => call('builds:inspect', id, key),
    compare: (id, from, to) => call('builds:compare', id, from, to),
    reveal: (id, key) => call('builds:reveal', id, key),
    saves: (id, key) => call('builds:saves', id, key),
    pickSave: (id) => call('builds:pickSave', id),
    checkSave: (id, key, save) => call('builds:checkSave', id, key, save),
    revealSave: (id, save) => call('builds:revealSave', id, save),
    logs: (id, key) => call('builds:logs', id, key),
    openLogs: (id, key) => call('builds:openLogs', id, key),
  },
  external: {
    upsert: (id, item, opts) => call('external:upsert', id, item, opts),
    add: (id, items) => call('external:add', id, items),
    remove: (id, extId) => call('external:remove', id, extId),
  },
  tools: {
    upsert: (id, tools) => call('tools:upsert', id, tools),
    remove: (id, toolId) => call('tools:remove', id, toolId),
    library: () => call('tools:library'),
    detect: (id) => call('tools:detect', id),
  },
  shell: {
    open: (id, rel) => call('shell:open', id, rel),
    reveal: (id, rel) => call('shell:reveal', id, rel),
    url: (url) => call('shell:url', url),
    revealSaved: (p) => call('shell:revealSaved', p),
  },
  installed: {
    get: () => call('installed:get'),
    scan: () => call('installed:scan'),
    reveal: (p) => call('installed:reveal', p),
    pick: (kind) => call('installed:pick', kind),
    inspect: (p) => call('installed:inspect', p),
    saveManual: (entry) => call('installed:saveManual', entry),
    removeManual: (id) => call('installed:removeManual', id),
    addSearchDir: (dir) => call('installed:addSearchDir', dir),
    removeSearchDir: (dir) => call('installed:removeSearchDir', dir),
  },
  storage: {
    status: () => call('storage:status'),
    pick: () => call('storage:pick'),
    set: (opts) => call('storage:set', opts),
    sharedProjects: () => call('storage:sharedProjects'),
  },
  backup: {
    set: (patch) => call('backup:set', patch),
    now: () => call('backup:now'),
    list: () => call('backup:list'),
    restore: (snapPath, opts) => call('backup:restore', snapPath, opts),
    open: () => call('backup:open'),
  },
  onStorageStatus: (cb) => ipcRenderer.on('storage-status', (_e, s) => cb(s)),
  onStorageNotice: (cb) => ipcRenderer.on('storage-notice', (_e, t) => cb(t)),
  prefs: {
    get: () => call('prefs:get'),
    set: (patch) => call('prefs:set', patch),
  },
  appInfo: () => call('app:info'),
  update: {
    status: () => call('update:status'),
    check: () => call('update:check'),
    install: () => call('update:install'),
    notes: () => call('update:notes'),
  },
  onGddCopyStatus: (cb) => ipcRenderer.on('gdd-copy-status', (_e, id, s) => cb(id, s)),
  onUpdateStatus: (cb) => ipcRenderer.on('update-status', (_e, s) => cb(s)),
  pickFolder: () => call('dialog:folder'),
  saveFile: (name, content) => call('export:save', name, content),
  copy: (text) => call('clipboard:write', text),
  // Path of a file or folder dropped on the window (Electron no longer exposes File.path).
  pathForFile: (file) => webUtils.getPathForFile(file),
  isDir: (p) => call('path:isDir', p),
  onProjectChanged: (cb) => ipcRenderer.on('project-changed', (_e, id) => cb(id)),
  onGddExternal: (cb) => ipcRenderer.on('gdd-external', (_e, id) => cb(id)),
  onOpenProject: (cb) => ipcRenderer.on('open-project', (_e, id) => cb(id)),
  onDataExternal: (cb) => ipcRenderer.on('data-external', (_e, kind, id) => cb(kind, id)),
  // The "Edit with VG Builder" window: works only on the file it was opened on.
  quick: {
    open: () => call('quick:open'),
    check: () => call('quick:check'),
    save: (doc, opts) => call('quick:save', doc, opts),
    useProjectDoc: () => call('quick:useProjectDoc'),
    openInApp: () => call('quick:openInApp'),
    reveal: () => call('quick:reveal'),
    onCheck: (cb) => ipcRenderer.on('quick-check', () => cb()),
  },
});
