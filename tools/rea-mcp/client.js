// Finds the REA apps that are open and talks to their control sockets.
// Used by the MCP server (server.js), the command line (cli.js) and the tests.

import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const APPS = ['kiln', 'lathe', 'strobe', 'grain'];
export const controlDir = () => process.env.REA_CONTROL_DIR || path.join(os.homedir(), '.rea', 'control');

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Reads ~/.rea/control/*.json (or another folder, as rea batch uses). Files left behind by a crashed app (dead pid) are skipped.
export function discover(dir = controlDir()) {
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch (e) { return []; }
  const out = [];
  for (const f of names) {
    try {
      const info = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (info.port && info.token && alive(info.pid)) out.push(info);
    } catch (e) { /* half-written or foreign file */ }
  }
  return out;
}

export class AppConnection {
  constructor(info) { this.info = info; this.sock = null; this.next = 1; this.pending = new Map(); this.buf = ''; }

  open(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const sock = net.connect({ host: '127.0.0.1', port: this.info.port });
      const t = setTimeout(() => { sock.destroy(); reject(new Error(`Could not reach ${this.info.app} on port ${this.info.port}`)); }, timeoutMs);
      sock.setEncoding('utf8');
      sock.on('data', (d) => this.onData(d));
      sock.on('error', (e) => { clearTimeout(t); this.failAll(e); reject(e); });
      sock.on('close', () => { this.sock = null; this.failAll(new Error(`${this.info.app} closed the connection`)); });
      sock.on('connect', async () => {
        clearTimeout(t);
        this.sock = sock;
        try { await this.request('auth', { token: this.info.token }, timeoutMs); resolve(this); } catch (e) { sock.destroy(); reject(e); }
      });
    });
  }

  onData(d) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let msg; try { msg = JSON.parse(line); } catch (e) { continue; }
      const p = this.pending.get(msg.id);
      if (!p) continue;
      this.pending.delete(msg.id); clearTimeout(p.t);
      if (msg.error) p.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code })); else p.resolve(msg.result);
    }
  }

  failAll(e) { for (const [, p] of this.pending) { clearTimeout(p.t); p.reject(e); } this.pending.clear(); }

  request(method, params = {}, timeoutMs = 600000) {
    if (!this.sock) return Promise.reject(new Error(`Not connected to ${this.info.app}`));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(`${this.info.app} did not answer ${method} within ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, t });
      this.sock.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }

  close() { this.sock?.end(); this.sock = null; }
}

// Keeps one connection per app and reconnects when the app restarts (new port or token).
export class Apps {
  constructor(dir) { this.dir = dir; this.conns = new Map(); }
  list() { return discover(this.dir); }
  async get(app) {
    const info = this.list().find((i) => i.app === app);
    if (!info) throw new Error(`${app} is not open. Launch it first (rea_launch, or npm run ${app} in the repo).`);
    const c = this.conns.get(app);
    if (c && c.sock && c.info.port === info.port && c.info.token === info.token) return c;
    c?.close();
    const conn = await new AppConnection(info).open();
    this.conns.set(app, conn);
    return conn;
  }
  async call(app, method, params, timeoutMs) { return (await this.get(app)).request(method, params, timeoutMs); }
  closeAll() { for (const c of this.conns.values()) c.close(); this.conns.clear(); }
}
