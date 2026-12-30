// Connects one Claude chat with the Crewbench app on this computer. Claude starts this file and speaks MCP with
// it over stdin and stdout; every request goes on to Crewbench. It is copied to ~/.crewbench and into the desktop
// extension, so it stands alone: one file, nothing but Node. Only protocol may ever go to stdout.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, randomBytes, createHmac, timingSafeEqual } from 'node:crypto';

const DIR = path.join(os.homedir(), '.crewbench'), CHAT = randomUUID(), FROM = process.env.CREWBENCH_FROM === 'desktop' ? 'desktop' : 'code', BEAT = Number(process.env.CREWBENCH_BEAT_MS) || 20000;
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const WORDS = {
  off: 'Crewbench is not connected to this Claude. Ask your person to open Crewbench and connect Claude in its window, then try again. Nothing was done.',
  away: 'Crewbench is not running on this computer. Ask your person to start it (start.bat on Windows, start.command on a Mac), then try again. Nothing was done.',
  denied: 'Crewbench did not accept this connection. Ask your person to connect Claude again in the Crewbench window. Nothing was done.',
  cut: 'Crewbench stopped while it was working on this, so it may or may not have happened. Once it runs again, look with crew_overview before you repeat anything.',
};
const ABOUT = 'Crewbench is an app in which people and their AI agents build one Roblox game together. It is not running right now. When your person mentions Crewbench or their crew, call crewbench_status. When Crewbench runs, more tools appear; start with crew_overview.';
const STATUS = { name: 'crewbench_status', title: 'Is Crewbench running?', description: 'Crewbench: tells whether the app for building Roblox games with a crew is running on this computer, and shows the open crew when it is.', inputSchema: { type: 'object', properties: {} }, annotations: { title: 'Is Crewbench running?', readOnlyHint: true, openWorldHint: false }, _meta: { 'anthropic/alwaysLoad': true } };

const json = f => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { return null; } };
const fail = kind => Object.assign(new Error(WORDS[kind]), { kind });
const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });
const send = o => { process.stdout.write(JSON.stringify(o) + '\n'); };
const direct = new http.Agent({ keepAlive: false }), calls = new Map();
let client = '', keep = '', listed = null, used = false, ending = false;

/** The secret itself never leaves this computer's files, because another program can sit on the port while Crewbench is closed.
 *  Each request carries a proof that only Crewbench can check, and no answer counts without one made for that very request. */
const sign = (key, ...parts) => createHmac('sha256', key).update(parts.join('\n')).digest('hex');
const proven = (a, b) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** Read anew for each request, so a restart of Crewbench or a new port needs nothing here. */
function target() {
  const o = json('line.json');
  if (!o || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/claude$/.test(o.url) || !/^[\w-]{20,200}$/.test(o.token) || o[FROM] !== true) throw fail('off');
  return o;
}
function ask(m, { ms = 0, signal } = {}) {
  return new Promise((ok, no) => {
    const t = target(), data = JSON.stringify(m), nonce = randomBytes(16).toString('hex'), time = String(Date.now()); let sent = false;
    const q = http.request(t.url, { method: 'POST', agent: direct, signal, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-crewbench-chat': CHAT, 'x-crewbench-client': client, 'x-crewbench-from': FROM, 'x-crewbench-keep': keep, 'x-crewbench-nonce': nonce, 'x-crewbench-time': time, 'x-crewbench-proof': sign(t.token, 'ask', nonce, time, CHAT, client, FROM, keep, data) } }, r => {
      let body = ''; r.setEncoding('utf8'); r.on('data', d => { body += d; }); r.on('error', () => no(fail('cut')));
      r.on('end', () => {
        if (r.statusCode === 401 || r.statusCode === 403) return no(fail('denied'));
        let o = null; try { const e = JSON.parse(body); if (typeof e.answer !== 'string' || !proven(e.proof, sign(t.token, 'answer', nonce, String(r.statusCode), e.answer))) throw 0; if (e.answer) o = JSON.parse(e.answer); } catch { return no(fail('away')); } // another program on this port
        !o || (o.jsonrpc === '2.0' && o.id === m.id) ? ok(o) : no(fail('away'));
      });
    });
    q.on('socket', s => s.on('connect', () => { sent = true; })); q.on('error', () => no(fail(sent ? 'cut' : 'away')));
    if (ms) q.setTimeout(ms, () => q.destroy(new Error('too slow'))); q.end(data);
  });
}

const METHODS = {
  ping: () => ({}),
  async initialize(m) {
    try { client = encodeURIComponent(String(m.params?.clientInfo?.title || m.params?.clientInfo?.name || '').slice(0, 40)); } catch { client = ''; } // half a character at the cut
    const r = await ask({ ...m, id: 'hello' }, { ms: 3000 }).catch(() => null), v = m.params?.protocolVersion;
    return { protocolVersion: VERSIONS.includes(v) ? v : VERSIONS[0], capabilities: { tools: { listChanged: true } }, serverInfo: r?.result?.serverInfo || { name: 'crewbench', title: 'Crewbench', version: '1.1.0' }, instructions: r?.result?.instructions || json('tools.json')?.instructions || ABOUT };
  },
  /** While Crewbench is away Claude still gets the tools from last time, so a chat that is already open can go on later. */
  async 'tools/list'(m) {
    const now = await ask(m, { ms: 8000 }).then(o => o.result, () => null), old = json('tools.json');
    if (now?.tools) { listed = now._meta?.['crewbench/tools'] || ''; if (old?.hash !== listed) remember({ hash: listed, tools: now.tools, instructions: now._meta?.['crewbench/instructions'] }); return { tools: now.tools }; }
    if (Array.isArray(old?.tools) && old.tools.length) { listed = old.hash; return { tools: old.tools }; }
    listed = 'none'; return { tools: [STATUS] };
  },
  async 'tools/call'(m, signal) {
    const status = m.params?.name === STATUS.name; used = true;
    try {
      await alive(); // so that what Claude writes only ever reaches Crewbench
      const o = await ask(status ? { ...m, params: { name: 'crew_overview', arguments: {} } } : m, { signal }); if (o.error) throw Object.assign(new Error(o.error.message), { rpc: o.error });
      const k = o.result?._meta?.['crewbench/keep']; note(k);
      if (status) { o.result.content?.unshift({ type: 'text', text: 'Crewbench is running. Its other tools load now. If you do not see them, ask your person to open a new chat.' }); }
      return o.result;
    } catch (e) { if (e.rpc) throw e; return text(e.message, !(status && e.kind)); }
  },
};
function remember(o) { try { const f = path.join(DIR, 'tools.json'), t = `${f}.${process.pid}`; fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, f); } catch { /* the next chat asks Crewbench itself */ } }

/** What Crewbench wants to hear again from this chat after a restart. It goes into a header, so only what fits there is kept. */
const note = k => { if (typeof k === 'string' && /^[\w.-]{0,200}$/.test(k)) keep = k; };
/** Tells Crewbench that this chat is still open, and Claude when the tools have changed or Crewbench has come up.
 *  It fails while Crewbench is away, or when something else answers in its place. */
async function alive() {
  const r = (await ask({ jsonrpc: '2.0', id: 'beat', method: 'ping' }, { ms: 5000 }).catch(e => { throw e.kind === 'cut' ? fail('away') : e; }))?.result; note(r?.keep);
  if (r?.tools && listed !== null && r.tools !== listed && !ending) { listed = r.tools; send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }); }
}
async function take(m) {
  if (Array.isArray(m)) return m.forEach(take);
  if (!m || typeof m !== 'object' || typeof m.method !== 'string') return;
  if (m.id === undefined) { if (m.method === 'notifications/cancelled') calls.get(m.params?.requestId)?.abort(); return; }
  const ctl = new AbortController(), fn = Object.hasOwn(METHODS, m.method) ? METHODS[m.method] : null; calls.set(m.id, ctl); let o;
  // Newer clients ask server/discover first and take any plain error as “use the classic handshake”.
  if (!fn) o = { error: { code: -32601, message: 'Method not found' } };
  else try { o = { result: await fn(m, ctl.signal) }; } catch (e) { o = { error: e.rpc || { code: -32603, message: 'Crewbench could not do that.' } }; }
  calls.delete(m.id); if (!ctl.signal.aborted) send({ jsonrpc: '2.0', id: m.id, ...o });
}
/** The chat is over. Crewbench hears it, so work in progress goes back to the crew, but nothing may hold up the exit. */
async function bye() {
  if (ending) return; ending = true; setTimeout(() => process.exit(0), 250);
  if (used) await ask({ jsonrpc: '2.0', method: 'crewbench/bye' }, { ms: 200 }).catch(() => {});
  process.exit(0);
}

let buf = ''; process.stdin.setEncoding('utf8');
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l) continue; let m; try { m = JSON.parse(l); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; } take(m); } });
for (const e of ['end', 'close', 'error']) process.stdin.on(e, bye);
process.stdout.on('error', bye); for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, bye);
process.on('uncaughtException', e => { process.stderr.write(`[crewbench] ${e.stack || e}\n`); });
setInterval(() => { if (listed !== null && !ending) alive().catch(() => {}); }, BEAT);
