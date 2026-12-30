import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dns from 'node:dns';

export const uid = (p = '') => p + crypto.randomBytes(6).toString('hex');
export const secret = () => crypto.randomBytes(24).toString('base64url');
export const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
export const same = (a, b) => crypto.timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));
/** Each crew gets its own derived secret, so no host ever sees one that works elsewhere. */
export const roomSecret = (mine, room) => crypto.createHmac('sha256', mine).update(room).digest('base64url');
/** Only the host and one member can make this: k is the fingerprint of that member's secret. It counts for one question (n) and one address (at). */
export const hostProof = (k, n, at) => crypto.createHmac('sha256', k).update(`crewbench host\n${n}\n${at}`).digest('hex');
/** Looks up an entry by an id that came from someone else. */
export const own = (o, id) => typeof id === 'string' && Object.hasOwn(o, id) ? o[id] : null;
/** Control characters say nothing to people and take six times their space in the crew's file. */
export const plain = s => s.replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
export const str = (v, max, fallback = '') => plain((typeof v === 'string' ? v : fallback).slice(0, max));

export function readJson(file, fallback) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return fallback; }
  try { return JSON.parse(raw); } catch {
    // Keep a damaged file for recovery instead of silently writing over it.
    fs.copyFileSync(file, `${file}.damaged-${Date.now()}`);
    return fallback;
  }
}
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  const text = JSON.stringify(value); fs.writeFileSync(tmp, text, { mode: 0o600, flush: true });
  fs.renameSync(tmp, file); return text.length;
}

/** "game.Workspace.Shop" and "Workspace/Shop" both become "Workspace.Shop". */
export const normPath = p => String(p || '').trim().replace(/[\\/]/g, '.').replace(/^game\./i, '')
  .replace(/^workspace(?=\.|$)/i, 'Workspace').replace(/\.+$/, '').slice(0, 400);
export const overlaps = (a, b) => a === b || a.startsWith(b + '.') || b.startsWith(a + '.');

/** All quick links live at the same addresses of Cloudflare, so a link works there even before its own name is known everywhere.
 *  A fresh name can take minutes, and computers remember "does not exist" for a while. */
export const edge = () => dns.promises.lookup('api.trycloudflare.com', { all: true, family: 4 });
export function lookup(host, opt, done) {
  dns.lookup(host, opt, (e, addr, fam) => {
    if (!e || !/\.trycloudflare\.com$/.test(host)) return done(e, addr, fam);
    edge().then(all => opt.all ? done(null, all) : done(null, all[0].address, 4), () => done(e));
  });
}
export const goodUrls = v => (Array.isArray(v) ? v : []).filter(u => typeof u === 'string' && /^wss?:\/\/[\w.:[\]-]+\/hub$/.test(u) && URL.canParse(u)).slice(0, 8);
/** Two names that people would take for the same one. */
export const fold = s => String(s || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
/** Marks that nobody sees, or that turn the text around. */
export const unseen = s => String(s || '').normalize('NFKC').replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, '');
const TWINS = Object.fromEntries(['аaеeоoрpсcуyхxіiјjѕsԁdһhкkмmтtвbнhӏl', 'αaοoνvρpιiκkτtυu', '0o1lil|l'].flatMap(x => x.match(/../gu).map(p => [...p])));
/** The same for names that people cannot tell apart, such as a Latin and a Cyrillic a. */
export const looks = s => fold(unseen(s)).replace(/./gu, c => TWINS[c] || c).replaceAll('i', 'l');
export const encodeInvite = o => 'crewbench:' + Buffer.from(JSON.stringify(o)).toString('base64url');
export function decodeInvite(text) {
  const m = /crewbench:([\w-]+)/.exec(String(text || ''));
  if (!m) throw new Error('That does not look like a Crewbench invite.');
  let o;
  try { o = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); } catch { throw new Error('That invite is incomplete. Copy the whole thing.'); }
  const urls = goodUrls(o.urls);
  if (!urls.length || typeof o.key !== 'string' || typeof o.room !== 'string' || !/^r[0-9a-f]{12}$/.test(o.room)) throw new Error('That invite is incomplete. Copy the whole thing.');
  return { urls, key: o.key.slice(0, 100), room: o.room, name: str(o.name, 60, 'Crew'), ...(o.v >= 3 ? { proves: true } : {}) };
}
