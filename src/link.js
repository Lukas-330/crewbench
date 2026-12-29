// This app's connection to the shared room. Reconnects by itself and mirrors the room's state.
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { lookup } from './util.js';
const COLS = ['members', 'agents', 'tasks', 'changes', 'messages', 'feed', 'notes', 'locks'], obj = o => o !== null && typeof o === 'object' && !Array.isArray(o);
const idOk = id => typeof id === 'string' && id !== '__proto__';
/** The host is another person's computer, so its messages are checked before use. */
const sound = m => obj(m) && (m.re !== undefined || (m.ev === 'hello' ? obj(m.state) && obj(m.state.room) && COLS.every(c => obj(m.state[c]) && Object.values(m.state[c]).every(obj)) : m.ev === 'set' ? COLS.includes(m.col) && obj(m.val) && idOk(m.val.id) : m.ev === 'del' ? COLS.includes(m.col) && idOk(m.id) : m.ev === 'room' ? obj(m.val) : m.ev === 'undo' && idOk(m.changeId)));

export class Link extends EventEmitter {
  constructor({ urls, key, me }) { super(); Object.assign(this, { urls, key, me, state: null, status: 'connecting', reason: '', n: 0, wait: new Map(), tries: 0 }); this.open(); }
  open() {
    if (this.stopped) return;
    const url = this.urls[this.tries++ % this.urls.length];
    const ws = this.ws = new WebSocket(url, { handshakeTimeout: 8000, lookup, maxPayload: 128 * 1024 * 1024 });
    let alive = Date.now(); const watch = setInterval(() => { if (Date.now() - alive > 50000) ws.terminate(); }, 10000);
    ws.on('ping', () => { alive = Date.now(); });
    ws.on('open', () => ws.send(JSON.stringify({ op: 'auth', key: this.key, memberId: this.me.id, secret: this.me.secret, name: this.me.name })));
    ws.on('message', raw => { alive = Date.now(); try { const m = JSON.parse(raw); if (!sound(m)) throw new Error('unexpected message'); this.take(m); } catch (e) { console.error('[crew] ignored the host:', e.message); ws.terminate(); } });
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
    if (m.re) { const w = this.wait.get(m.re); this.wait.delete(m.re); if (w) m.ok ? w.ok(m.data) : w.no(new Error(m.error)); return; }
    if (m.ev !== 'hello' && !this.state) return; // the snapshot that follows already includes this
    if (m.ev === 'hello') { this.state = m.state; this.tries = 0; this.set('online'); this.emit('hello'); }
    else if (m.ev === 'set') this.state[m.col][m.val.id] = m.val;
    else if (m.ev === 'del') delete this.state[m.col][m.id];
    else if (m.ev === 'room') this.state.room = m.val;
    this.emit('event', m);
  }
  call(op, args = {}) {
    if (this.status !== 'online') return Promise.reject(Object.assign(new Error('Not connected to the crew right now.'), { lost: true }));
    const id = ++this.n;
    return new Promise((ok, no) => { this.wait.set(id, { ok, no }); this.ws.send(JSON.stringify({ id, op, args })); });
  }
  /** For results that must not get lost: waits out a short disconnect and sends again. */
  async sure(op, args, ms = 120000) {
    for (const end = Date.now() + ms; ;) {
      try { return await this.call(op, args); } catch (e) { if (!e.lost || this.stopped || this.status === 'refused' || Date.now() > end) throw e; }
      await new Promise(r => setTimeout(r, 250));
    }
  }
  stop() { this.stopped = true; clearTimeout(this.retry); this.ws?.close(); for (const w of this.wait.values()) w.no(new Error('Left the crew.')); this.wait.clear(); }
}
