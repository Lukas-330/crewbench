// Talks to the MCP server that ships with Roblox Studio, over stdio.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function studioCommand() {
  if (process.env.CREWBENCH_STUDIO_CMD) { const [cmd, ...args] = JSON.parse(process.env.CREWBENCH_STUDIO_CMD); return { cmd, args }; }
  if (process.platform === 'win32') {
    const bat = path.join(process.env.LOCALAPPDATA || '', 'Roblox', 'mcp.bat');
    return fs.existsSync(bat) ? { cmd: 'cmd.exe', args: ['/d', '/c', bat] } : null;
  }
  const mac = ['/Applications', path.join(os.homedir(), 'Applications')].map(d => path.join(d, 'RobloxStudio.app/Contents/MacOS/StudioMCP')).find(f => fs.existsSync(f));
  return mac ? { cmd: mac, args: [] } : null;
}
export const textOf = r => (r?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');

export class Studio extends EventEmitter {
  constructor() { super(); this.n = 0; this.wait = new Map(); this.tools = []; this.studios = []; this.problem = ''; this.ready = false; this.seen = new Map(); this.goneMs = 13000; }
  start() { this.stopped = false; this.boot(); this.poll = setInterval(() => this.refresh(), 6000); }
  async boot() {
    if (this.stopped || this.proc) return;
    const c = studioCommand();
    if (!c) { this.problem = 'Roblox Studio was not found on this computer. Install or update it, then restart Crewbench.'; this.emit('change'); this.again(15000); return; }
    const p = this.proc = spawn(c.cmd, c.args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let buf = ''; p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) { try { this.take(JSON.parse(l)); } catch { /* not protocol output */ } } } });
    p.stdin.on('error', () => {});
    let ended = false;
    const gone = () => { if (ended) return; ended = true; if (this.proc === p) this.proc = null; this.ready = false; this.studios = []; for (const w of this.wait.values()) w.no(Object.assign(new Error('Roblox Studio disconnected.'), { gone: true })); this.wait.clear(); this.emit('change'); this.again(4000); };
    p.on('error', gone); p.on('exit', gone);
    try {
      await this.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'crewbench', version: '1.0.0' } }, 20000);
      this.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      this.tools = (await this.rpc('tools/list', {}, 20000)).tools || []; this.ready = true; await this.refresh();
    } catch (e) { this.problem = e.message; this.emit('change'); this.kill(p); }
  }
  again(ms) { if (!this.stopped) { clearTimeout(this.reT); this.reT = setTimeout(() => this.boot(), ms); } }
  kill(p) { try { p.stdin.end(); } catch { /* closed */ } setTimeout(() => p.exitCode === null && p.kill(), 1500).unref(); }
  send(o) { this.proc?.stdin.write(JSON.stringify(o) + '\n'); }
  take(m) {
    if (m.id !== undefined && m.method) return this.send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Not supported' } });
    const w = this.wait.get(m.id); if (!w) return; this.wait.delete(m.id); clearTimeout(w.t);
    m.error ? w.no(new Error(m.error.message || 'Studio error')) : w.ok(m.result);
  }
  rpc(method, params, ms = 180000) {
    if (!this.proc) return Promise.reject(Object.assign(new Error('Roblox Studio is not connected.'), { gone: true }));
    const id = ++this.n;
    return new Promise((ok, no) => { const t = setTimeout(() => { this.wait.delete(id); no(new Error('Roblox Studio took too long to answer.')); }, ms); this.wait.set(id, { ok, no, t }); this.send({ jsonrpc: '2.0', id, method, params }); });
  }
  /** Whoever asks while a look is under way gets that one's result. */
  refresh() { return this.looking ||= this.look().finally(() => { this.looking = null; }); }
  async look() {
    if (!this.ready) return;
    try {
      const r = await this.rpc('tools/call', { name: 'list_roblox_studios', arguments: {} }, 15000);
      const list = JSON.parse(textOf(r)).studios || [];
      this.studios = list.map(s => ({ id: s.id, name: String(s.name || s.file || 'Untitled'), placeId: s.placeId ? String(s.placeId) : null, universeId: s.universeId ? String(s.universeId) : null, cloud: s.persistedToCloud === true, mode: s.mode }));
      this.seen = new Map(this.studios.map(s => [s.id, Date.now()])); this.problem = list.length ? '' : 'Open your place in Roblox Studio.';
    } catch (e) { this.studios = []; this.problem = this.ready ? 'Open your place in Roblox Studio, and turn on “Enable Studio as MCP server” under Assistant, …, Manage MCP Servers.' : e.message; }
    this.emit('change');
  }
  /** Closed for good, not just slow to answer once. */
  gone(id) { return !this.studios.some(s => s.id === id) && Date.now() - (this.seen.get(id) || 0) > this.goneMs; }
  call(id, name, args, ms) { return this.rpc('tools/call', { name, arguments: { ...args, studio_id: id } }, ms); }
  stop() { this.stopped = true; clearInterval(this.poll); clearTimeout(this.reT); if (this.proc) this.kill(this.proc); }
}
