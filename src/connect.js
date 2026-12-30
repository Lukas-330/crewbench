// Connects this person's own Claude with Crewbench, only when they ask for it in the window. Claude Code gets an
// entry through its own command, Claude desktop gets an extension file that its own install window opens.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { findClaude } from './engines/claude.js';

const NAME = 'crewbench', BRIDGE = fileURLToPath(new URL('./bridge.mjs', import.meta.url));
const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
const parse = t => { try { return JSON.parse(t.replace(/^\uFEFF/, '')); } catch { return undefined; } };
function write(file, data, mode = 0o600) { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, data, { mode }); fs.renameSync(tmp, file); }

const TABLE = Array.from({ length: 256 }, (_, n) => { for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
export const crc32 = b => { let c = 0xffffffff; for (const x of b) c = TABLE[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** A plain zip without compression. files: [[name, text or Buffer]] */
export function zip(files) {
  const parts = [], index = []; let at = 0;
  for (const [name, data] of files) {
    const n = Buffer.from(name), d = Buffer.from(data), h = Buffer.alloc(30), c = Buffer.alloc(46), crc = (zlib.crc32 || crc32)(d);
    h.writeUInt32LE(0x04034b50, 0); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4);
    // Both headers carry the same block: version, flags (names are UTF-8), method, time, date, checksum, sizes, name length.
    for (const [b, o] of [[h, 4], [c, 6]]) { b.writeUInt16LE(20, o); b.writeUInt16LE(0x800, o + 2); b.writeUInt16LE(0x21, o + 8); b.writeUInt32LE(crc, o + 10); b.writeUInt32LE(d.length, o + 14); b.writeUInt32LE(d.length, o + 18); b.writeUInt16LE(n.length, o + 22); }
    c.writeUInt32LE(at, 42); parts.push(h, n, d); index.push(c, n); at += 30 + n.length + d.length;
  }
  const dir = Buffer.concat(index), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, dir, end]);
}
export const manifest = version => ({
  manifest_version: '0.3', name: NAME, display_name: 'Crewbench', version, description: 'Work in your Crewbench crew from any Claude chat: see the crew, plan, review, and build in the Roblox place.',
  long_description: 'Connects Claude with the Crewbench app on this computer. Crewbench has to be running. Nothing is sent anywhere else.', author: { name: 'Crewbench' },
  server: { type: 'node', entry_point: 'server/bridge.mjs', mcp_config: { command: 'node', args: ['${__dirname}/server/bridge.mjs'], env: { CREWBENCH_FROM: 'desktop' } } },
  tools: [{ name: 'crew_overview', description: 'See the crew, its tasks, reviews, notes and messages' }, { name: 'ask_lead', description: 'Ask your Lead for something bigger' }, { name: 'start_work', description: 'Work in the Roblox place yourself' }, { name: 'finish_work', description: 'Hand your work to Review' }], tools_generated: true,
  compatibility: { platforms: ['darwin', 'win32'], runtimes: { node: '>=18.0.0' } },
});

const run = (bin, args, opt) => new Promise(r => { try { execFile(bin, args, { ...opt, windowsHide: true, timeout: 40000 }, (e, out, err) => r({ ok: !e, out: `${out}\n${err}`.trim() })); } catch (e) { r({ ok: false, out: e.message }); } });
const show = file => { const [c, a] = process.platform === 'win32' ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe'), [file]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [file]]; spawn(c, a, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); };
/** Homebrew keeps each Node version in its own folder and removes it on the next upgrade. The link next to it stays. */
const steady = node => { if (process.platform !== 'win32') for (const f of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) { try { if (fs.realpathSync(f) === fs.realpathSync(node)) return f; } catch { /* not there */ } } return node; };

export class Connect {
  /** renew() makes a new secret for the line and returns it.
   *  Without a home folder nothing is read, written or opened. A home other than this person's own never leads to their real Claude. */
  constructor({ home = null, version = '1.1.0', node = steady(process.execPath), claude = () => findClaude(), exec = run, open, renew = () => this.at?.token } = {}) {
    const real = home === os.homedir(); Object.assign(this, { home, version, node, claude, exec, renew, at: null, turn: Promise.resolve(), cutting: false, cache: {}, found: { ts: 0, bin: null } });
    this.open = open || (real ? show : () => { throw new Error('Opening files is off here.'); });
    this.config = home && path.join((real && process.env.CLAUDE_CONFIG_DIR) || home, '.claude.json');
    this.env = { ...process.env }; for (const k of Object.keys(this.env)) if (/^CLAUDE(CODE$|_CODE_(?!OAUTH_TOKEN|GIT_BASH))/.test(k) || (!real && /^(CLAUDE_CONFIG_DIR|HOME|USERPROFILE)$/i.test(k))) delete this.env[k];
    if (!real && home) Object.assign(this.env, { HOME: home, USERPROFILE: home });
  }
  file(n) { return path.join(this.home, '.crewbench', n); }
  get line() { const o = this.home && parse(read(this.file('line.json')) || ''); return o && typeof o === 'object' ? o : null; }
  save(o) { fs.mkdirSync(this.file(''), { recursive: true, mode: 0o700 }); write(this.file('line.json'), JSON.stringify(o)); }
  bin() { if (Date.now() - this.found.ts > 15000) this.found = { ts: Date.now(), bin: this.home ? this.claude() : null }; return this.found.bin; }

  /** Claude's own settings file can be large and the window asks often, so it is only read again after it changed. */
  settings() {
    let s; try { s = fs.statSync(this.config); } catch { return null; }
    const k = `${s.mtimeMs}.${s.size}`; if (this.cache.k !== k) this.cache = { k, o: parse(read(this.config) || '') }; return this.cache.o;
  }
  entry() { const e = this.settings()?.mcpServers?.[NAME]; return e && typeof e === 'object' ? e : null; }
  ours(e) { return Array.isArray(e?.args) && e.args.includes(this.file('bridge.mjs')) && typeof e.command === 'string' && fs.existsSync(e.command); }
  status() {
    if (!this.home) return { code: 'missing', desktop: 'missing' };
    const there = this.ours(this.entry()); let l = this.line;
    if (!there && l?.left && !this.cutting) try { this.keep({ ...l, left: undefined }); l = this.line; } catch { /* next time */ }
    // The person pasted the command themselves. An entry that is just being removed, or could not be, does not count.
    if (there && this.at && !l?.code && !l?.left && !this.cutting) try { this.prepare('code'); l = this.line; } catch { /* shown as not connected */ }
    return { code: there && l?.code ? 'connected' : this.bin() ? 'ready' : 'missing', desktop: l?.desktop && l.seen ? 'connected' : 'ready' };
  }
  get ready() { const l = this.line; return !!(l && (l.code || l.desktop) && this.at && l.url === this.at.url && l.token === this.at.token); }
  manual() { return this.home ? `claude mcp add --scope user --transport stdio ${NAME} -- "${this.node}" "${this.file('bridge.mjs')}"` : ''; }

  /** Call at every start. Only writes something when the person has connected Claude before. */
  writeLine({ url, token }) {
    this.at = { url, token }; if (!this.home) return false;
    const l = this.line; if (!l?.code && !l?.desktop) return this.status().code === 'connected';
    this.prepare(); return true;
  }
  prepare(which) {
    if (!this.at) throw new Error('Crewbench is still starting. Try again in a moment.');
    this.save({ ...this.line, ...this.at, ...(which ? { [which]: true } : {}), ...(which === 'code' ? { left: undefined } : {}) });
    const src = fs.readFileSync(BRIDGE); if (read(this.file('bridge.mjs')) !== src.toString()) write(this.file('bridge.mjs'), src);
  }
  /** Remembers that a chat came in through the desktop extension, because Claude does not say whether it was installed. */
  seen(which) { const l = this.line; if (which === 'desktop' && l?.desktop && !l.seen) this.save({ ...l, seen: true }); }

  /** One click after the other, so that connecting and disconnecting never mix. */
  connect(which) { return this.next(() => this.join(which)); }
  disconnect(which) { return this.next(() => this.cut(which)); }
  next(f) { const p = this.turn.then(f); this.turn = p.catch(() => {}); return p; }
  async join(which) {
    if (!this.home) throw new Error('Not available here.');
    if (which === 'desktop') {
      this.prepare('desktop'); const f = this.file('Crewbench.mcpb');
      write(f, zip([['manifest.json', JSON.stringify(manifest(this.version), null, 2)], ['server/bridge.mjs', fs.readFileSync(BRIDGE)]])); await this.open(f);
      return { file: f, next: 'Claude opens an install window. Press Install there, then open a new chat.' };
    }
    if (which !== 'code') throw new Error('Unknown kind of Claude.');
    this.found.ts = 0; const bin = this.bin(), had = this.line; if (!bin) throw new Error('Claude Code was not found on this computer. Install it first, or paste the command into the terminal where you use it.');
    if (this.settings() === undefined) throw new Error('Claude’s settings file is damaged, so nothing was changed. Start Claude Code once to repair it.');
    this.prepare('code'); const cli = (...a) => this.exec(bin, ['mcp', ...a], { cwd: this.home, env: this.env });
    if (this.entry()) await cli('remove', '--scope', 'user', NAME); // it may still name an old folder
    const r = await cli('add', '--scope', 'user', '--transport', 'stdio', NAME, '--', this.node, this.file('bridge.mjs'));
    if (!this.ours(this.entry()) && !(await cli('get', NAME)).out.includes(this.file('bridge.mjs'))) { had ? this.save(had) : fs.rmSync(this.file('line.json'), { force: true }); throw new Error(`Claude Code did not add it: ${r.out.slice(0, 300) || 'no answer'}`); }
    return { next: 'Open a new Claude chat and say: I am working on this in Crewbench, look at it.' };
  }
  /** Keeps what is still connected, or nothing. A secret only stays in the file while somebody needs it. */
  keep({ code, desktop, seen, left }) {
    if (code || desktop) this.save({ ...this.at, code, desktop, seen: desktop ? seen : undefined, left }); else { if (left) this.save({ left }); else fs.rmSync(this.file('line.json'), { force: true }); fs.rmSync(this.file('tools.json'), { force: true }); }
  }
  async cut(which) {
    if (!this.home) throw new Error('Not available here.'); if (!['code', 'desktop'].includes(which)) throw new Error('Unknown kind of Claude.');
    this.cutting = true; try { return await this.drop(which); } finally { this.cutting = false; }
  }
  async drop(which) {
    // Cutting the line comes first, with a new secret: from here on, chats that are still open get no answer, whatever happens below.
    const token = this.renew(); if (this.at && token) this.at = { ...this.at, token };
    const gone = { ...this.line, [which]: undefined }; this.keep({ ...gone, left: which === 'code' && this.entry() ? true : gone.left });
    if (which === 'desktop') { fs.rmSync(this.file('Crewbench.mcpb'), { force: true }); return { next: 'Crewbench no longer answers Claude desktop. To remove the extension too, open Claude, Settings, Extensions.' }; }
    if (this.entry()) { this.found.ts = 0; const bin = this.bin(); if (bin) await this.exec(bin, ['mcp', 'remove', '--scope', 'user', NAME], { cwd: this.home, env: this.env }); if (this.entry()) this.erase(); }
    this.keep({ ...this.line, left: undefined }); return { next: 'Disconnected. Chats that are still open get no more answers from Crewbench.' };
  }
  /** Takes the entry out by hand when Claude Code's own command is not there or did not do it. Everything else in the file stays. */
  erase() {
    const f = fs.realpathSync(this.config), o = parse(read(f) || ''); if (!o || typeof o !== 'object') throw new Error('Claude’s settings file is damaged, so it was left alone.');
    const { [NAME]: _, ...rest } = o.mcpServers || {}; try { fs.copyFileSync(f, `${f}.before-crewbench`, fs.constants.COPYFILE_EXCL); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    write(f, JSON.stringify({ ...o, mcpServers: rest }, null, 2), fs.statSync(f).mode & 0o777);
  }
}
