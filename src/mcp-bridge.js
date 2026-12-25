'use strict';
// A private line between the MCP server process (src/mcp.js) and the running
// VG Builder app: a Windows named pipe for this user, with a random key kept
// in the app's data folder, so only this Windows user's processes can use it.
// One JSON message per line: { id, key, name, args } -> { id, ok, value | error }.

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const userDirDefault = () => process.env.VGB_USER_DATA || path.join(process.env.APPDATA || path.join(require('node:os').homedir(), 'AppData', 'Roaming'), 'VG Builder');
// The pipe's name is tied to the data folder, so a test copy doesn't reach the real app.
const pipeName = (userDir) => (process.platform === 'win32'
  ? `\\\\.\\pipe\\vgbuilder-mcp-${crypto.createHash('sha1').update(path.resolve(userDir).toLowerCase()).digest('hex').slice(0, 16)}`
  : path.join(require('node:os').tmpdir(), `vgbuilder-mcp-${crypto.createHash('sha1').update(path.resolve(userDir)).digest('hex').slice(0, 16)}.sock`));
const keyFile = (userDir) => path.join(userDir, 'mcp-key');

// --------------------------------------------------------------- server
// handle(name, args) -> Promise<tool result>. Returns the net.Server.
function startServer(userDir, handle) {
  const key = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(userDir, { recursive: true });
  fs.writeFileSync(keyFile(userDir), key, { mode: 0o600 });
  const server = net.createServer((sock) => {
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk) => {
      buf += chunk;
      if (buf.length > 8 * 1024 * 1024) return sock.destroy();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let msg;
        try { msg = JSON.parse(line); } catch { return sock.destroy(); }
        const reply = (r) => !sock.destroyed && sock.write(JSON.stringify({ id: msg.id, ...r }) + '\n');
        if (!msg || typeof msg.key !== 'string' || msg.key.length !== key.length || !crypto.timingSafeEqual(Buffer.from(msg.key), Buffer.from(key))) {
          reply({ ok: false, error: 'Not allowed.' });
          return sock.destroy();
        }
        if (msg.name === '__ping') { reply({ ok: true, value: 'pong' }); continue; }
        Promise.resolve()
          .then(() => handle(String(msg.name), msg.args || {}))
          .then((value) => reply({ ok: true, value }), (e) => reply({ ok: false, error: e && e.message ? e.message : String(e) }));
      }
    });
    sock.on('error', () => {});
  });
  server.on('error', (e) => console.error('[mcp bridge]', e.message));
  server.listen(pipeName(userDir));
  return server;
}

// --------------------------------------------------------------- client
// Resolves with the app's answer, or rejects with code 'NOAPP' if the app
// isn't running (then the MCP server works on the files itself).
function callApp(userDir, name, args, timeoutMs = 60e3) {
  return new Promise((resolve, reject) => {
    let key;
    try { key = fs.readFileSync(keyFile(userDir), 'utf8').trim(); } catch { return reject(Object.assign(new Error('VG Builder is not running.'), { code: 'NOAPP' })); }
    const sock = net.connect(pipeName(userDir));
    let buf = '';
    let done = false;
    const finish = (fn, v) => { if (!done) { done = true; clearTimeout(timer); sock.destroy(); fn(v); } };
    const timer = setTimeout(() => finish(reject, new Error('VG Builder took too long to answer.')), timeoutMs);
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(JSON.stringify({ id: 1, key, name, args }) + '\n'));
    sock.on('data', (chunk) => {
      buf += chunk;
      const i = buf.indexOf('\n');
      if (i < 0) return;
      let msg;
      try { msg = JSON.parse(buf.slice(0, i)); } catch { return finish(reject, new Error('Bad answer from VG Builder.')); }
      if (msg.ok) finish(resolve, msg.value);
      else finish(reject, new Error(msg.error || 'VG Builder refused.'));
    });
    sock.on('error', (e) => finish(reject, ['ENOENT', 'ECONNREFUSED'].includes(e.code) ? Object.assign(new Error('VG Builder is not running.'), { code: 'NOAPP' }) : e));
  });
}

module.exports = { startServer, callApp, pipeName, keyFile, userDirDefault };
