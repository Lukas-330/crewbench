// This app's connection to the shared room. Reconnects by itself and mirrors the room's state.
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { lookup } from './util.js';
const COLS = ['members', 'agents', 'tasks', 'changes', 'messages', 'feed', 'notes', 'locks'], obj = o => o !== null && typeof o === 'object' && !Array.isArray(o);
const idOk = id => typeof id === 'string' && id !== '__proto__', EVENTS = ['hello', 'set', 'del', 'room', 'undo', 'stop'];
/** The host is another person's computer, so its messages are checked before use. */
const sound = m => obj(m) && (m.re !== undefined || (m.ev === 'hello' ? obj(m.state) && obj(m.state.room) && COLS.every(c => obj(m.state[c]) && Object.values(m.state[c]).every(obj)) : m.ev === 'set' ? COLS.includes(m.col) && obj(m.val) && idOk(m.val.id) : m.ev === 'del' ? COLS.includes(m.col) && idOk(m.id) : m.ev === 'room' ? obj(m.val) : m.ev === 'stop' ? Array.isArray(m.agentIds) && m.agentIds.every(idOk) : m.ev === 'undo' && idOk(m.changeId)));
/** Something a newer host says that this version has no use for. */
const newer = m => obj(m) && m.re === undefined && typeof m.ev === 'string' && !EVENTS.includes(m.ev);

export class Link extends EventEmitter {
  constructor({ urls, key, me }) { super(); Object.assign(this, { urls, key, me, state: null, status: 'connecting', reason: '', n: 0, wait: new Map(), unsent: new Map(), tries: 0 }); this.open(); }
  open() {
    if (this.stopped) return;
    const url = this.urls[this.tries++ % this.urls.length];
    const ws = this.ws = new WebSocket(url, { handshakeTimeout: 8000, lookup, maxPayload: 128 * 1024 * 1024 });
    let alive = Date.now(); const watch = setInterval(() => { if (Date.now() - alive > 50000) ws.terminate(); }, 10000);
    ws.on('ping', () => { alive = Date.now(); });
    ws.on('open', () => ws.send(JSON.stringify({ op: 'auth', v: 2, key: this.key, memberId: this.me.id, secret: this.me.secret, name: this.me.name })));
    ws.on('message', raw => { alive = Date.now(); try { const m = JSON.parse(raw); if (newer(m)) return; if (!sound(m)) throw new Error('unexpected message'); this.take(m); } catch (e) { console.error('[crew] ignored the host:', e.message); ws.terminate(); } });
    ws.on('error', () => {});
    ws.on('close', (code, why) => {
      clearInterval(watch); if (this.ws !== ws || this.stopped) return;
      for (const w of this.wait.values()) w.no(Object.assign(new Error('Lost the connection to the crew.'), { lost: true })); this.wait.clear();
      const final = [4003, 4009].includes(code);
      this.reason = final ? ({ removed: 'The host removed you from this crew.', 'invite expired': 'This invite is no longer valid. Ask the host for a new one.', 'opened elsewhere': 'You opened this crew in another window.' }[String(why)] || 'The host did not accept this sign-in.') : '';
      this.set(final ? 'refused' : 'connecting');
      if (!final) this.retry = setTimeout(() => this.open(), Math.min(10000, 500 * this.tries));
    });
  }
  set(s) { this.status = s; this.emit('status', s); }
  take(m) {
    if (m.re) { const w = this.wait.get(m.re); this.wait.delete(m.re); if (w) m.ok ? w.ok(m.data) : w.no(Object.assign(new Error(String(m.error)), { crew: true })); return; } // crew: these are the words of the host
    if (m.ev !== 'hello' && !this.state) return; // the snapshot that follows already includes this
    if (m.ev === 'hello') { this.state = m.state; this.hubV = Number(m.v) || 1; this.tries = 0; this.set('online'); this.emit('hello'); }
    else if (m.ev === 'set') this.state[m.col][m.val.id] = m.val;
    else if (m.ev === 'del') delete this.state[m.col][m.id];
    else if (m.ev === 'room') this.state.room = m.val;
    this.emit('event', m);
  }
  /** via: 'claude' marks what this person's own Claude did for them. */
  call(op, args = {}, via) {
    if (this.status !== 'online') return Promise.reject(Object.assign(new Error('Not connected to the crew right now.'), { lost: true }));
    const id = ++this.n;
    return new Promise((ok, no) => { this.wait.set(id, { ok, no }); this.ws.send(JSON.stringify({ id, op, args, via })); });
  }
  /** For results that must not get lost: waits out a short disconnect and sends again. */
  async sure(op, args, ms = 120000, via) {
    for (const end = Date.now() + ms; ;) {
      try { return await this.call(op, args, via); } catch (e) { if (!e.lost || this.stopped || this.status === 'refused' || Date.now() > end) throw e; }
      await new Promise(r => setTimeout(r, 250));
    }
  }
  /** An edit that is in the place already. Until the crew has it, it stays in unsent, which main.js keeps on disk while the crew is away. */
  async edit(args, via) {
    this.unsent.set(args.id, { args, via }); if (this.status !== 'online') this.emit('unsent'); const off = () => { this.unsent.delete(args.id); this.emit('unsent'); };
    try { const r = await this.sure('change.add', args, Infinity, via); off(); return r; } catch (e) { if (e.crew) off(); throw e; }
  }
  stop() { this.stopped = true; clearTimeout(this.retry); this.ws?.close(); for (const w of this.wait.values()) w.no(new Error('Left the crew.')); this.wait.clear(); }
}
