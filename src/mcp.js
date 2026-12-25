'use strict';
// VG Builder's MCP server, for Claude Code and the Claude desktop app.
// Started by Claude as:  ELECTRON_RUN_AS_NODE=1 "VG Builder.exe" "<app>\src\mcp.js"
// (the app's own executable, running as plain Node). It speaks MCP over
// stdin/stdout, one JSON-RPC message per line; logs go to stderr.
//
// If VG Builder is open, each tool runs inside the app (src/mcp-bridge.js),
// so edits appear live and open editors can keep their own version.
// Otherwise the tools work on the project files directly.

const path = require('node:path');
const { toolList, callTool } = require('./mcp-tools');
const { callApp, userDirDefault } = require('./mcp-bridge');

const VERSION = (() => { try { return require('../package.json').version; } catch { return '0'; } })();
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const userDir = userDirDefault();
const log = (...a) => process.stderr.write(`[vg-builder mcp] ${a.join(' ')}\n`);

// When the app isn't running: a fresh view of the files for every call.
async function direct(name, args) {
  const { Store } = require('./store');
  const { scanProject } = require('./scanner');
  const store = new Store(userDir);
  await store.init();
  return callTool({ store, scan: (id) => scanProject(store.rootOf(id)), changed: () => {} }, name, args);
}

async function runTool(name, args) {
  try {
    return await callApp(userDir, 'tool', { name, args });
  } catch (e) {
    if (e.code !== 'NOAPP') return { isError: true, content: [{ type: 'text', text: e.message }] };
    return direct(name, args);
  }
}

const INSTRUCTIONS = [
  'VG Builder tracks game projects: their asset files and notes, tools, a game design document (GDD), a Story Builder (story bible, outline, timeline, dialogue and quest graphs) and achievements.',
  'Call list_projects first to find the project. Read before you change anything, and change only what the person asked for.',
  'Edits are saved straight away, listed in the project\'s Activity as "Claude", and nothing can be deleted with these tools. If the person has the same document open in VG Builder, they see "This file has been updated" and can keep their own version.',
  'The design doc and story text is Markdown.',
].join(' ');

async function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => id !== undefined && send({ jsonrpc: '2.0', id, result });
  const error = (code, message) => id !== undefined && send({ jsonrpc: '2.0', id, error: { code, message } });
  switch (method) {
    case 'initialize': {
      const asked = params && params.protocolVersion;
      return reply({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'vg-builder', title: 'VG Builder', version: VERSION },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: toolList() });
    case 'tools/call': {
      if (!params || typeof params.name !== 'string') return error(-32602, 'Missing tool name.');
      return reply(await runTool(params.name, params.arguments || {}));
    }
    default:
      if (method && method.startsWith('notifications/')) return undefined; // initialized, cancelled…
      return error(-32601, `Method not found: ${method}`);
  }
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    handle(msg).catch((e) => {
      log('error', e && e.stack ? e.stack : e);
      if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: e.message || String(e) } });
    });
  }
});
process.stdin.on('end', () => process.exit(0));
log(`started (data: ${path.basename(userDir)})`);
