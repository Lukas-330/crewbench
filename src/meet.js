// Internet links change each time the host opens one. So the host leaves its present address at a meeting point,
// and members who lost it look there. It is a public message service (ntfy.sh) that needs no account and keeps
// messages for twelve hours. It only ever sees a random-looking name and an encrypted text of fixed length.
import crypto from 'node:crypto';
import { goodUrls } from './util.js';
const SIZE = 1200, mac = (secret, what) => crypto.createHmac('sha256', secret).update(what).digest();
/** The end of an answer, however long it claims to be. */
async function few(r, most = 1e6) { let s = '', n = 0; const d = new TextDecoder(); for await (const b of r.body) { n += b.length; s = (s + d.decode(b, { stream: true })).slice(-most); if (n > 20 * most) break; } return s; }

export class Meet {
  /** secret: known to the members of this crew only. */
  constructor({ secret, room, fetcher = fetch, base = 'https://ntfy.sh' }) { Object.assign(this, { room, fetcher, base, topic: 'cb' + mac(secret, `topic ${room}`).toString('hex').slice(0, 40), key: mac(secret, `key ${room}`) }); }
  seal(o) {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', this.key, iv), text = Buffer.from(JSON.stringify(o)); if (text.length > SIZE) throw new Error('Too many addresses.');
    return Buffer.concat([iv, c.update(Buffer.concat([text, Buffer.alloc(SIZE - text.length, 32)])), c.final(), c.getAuthTag()]).toString('base64url');
  }
  unseal(s) {
    try { const b = Buffer.from(s, 'base64url'), d = crypto.createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12)); d.setAuthTag(b.subarray(-16)); return JSON.parse(Buffer.concat([d.update(b.subarray(12, -16)), d.final()]).toString('utf8')); } catch { return null; }
  }
  /** The host says where it is. False when the meeting point did not take it; the invite still works then. */
  async say(urls) {
    try { return (await this.fetcher(`${this.base}/${this.topic}`, { method: 'POST', body: this.seal({ room: this.room, urls: urls.slice(0, 8), ts: Date.now() }), headers: { firebase: 'no' }, signal: AbortSignal.timeout(12000) })).ok; } catch { return false; }
  }
  /** Where the host was last, or null. */
  async ask() {
    try {
      const r = await this.fetcher(`${this.base}/${this.topic}/json?poll=1&since=12h`, { signal: AbortSignal.timeout(12000) }); if (!r.ok) return null; const all = [], now = Date.now();
      for (const line of (await few(r)).split('\n')) { let m; try { m = JSON.parse(line); } catch { continue; } const o = m?.event === 'message' && typeof m.message === 'string' ? this.unseal(m.message) : null; if (o?.room === this.room && o.ts > now - 13 * 36e5 && o.ts < now + 24 * 36e5) all.push(o); }
      all.sort((a, b) => b.ts - a.ts); const urls = [...new Set(all.slice(0, 3).flatMap(o => goodUrls(o.urls)))].slice(0, 8); return urls.length ? { urls, ts: all[0].ts } : null;
    } catch { return null; }
  }
}
