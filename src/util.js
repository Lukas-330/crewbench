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
  const text = JSON.stringify(value); fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file); return text.length;
}

/** "game.Workspace.Shop" and "Workspace/Shop" both become "Workspace.Shop". */
export const normPath = p => String(p || '').trim().replace(/[\\/]/g, '.').replace(/^game\./i, '')
  .replace(/^workspace(?=\.|$)/i, 'Workspace').replace(/\.+$/, '').slice(0, 400);
export const overlaps = (a, b) => a === b || a.startsWith(b + '.') || b.startsWith(a + '.');

const direct = new dns.promises.Resolver({ timeout: 2500, tries: 2 }); direct.setServers(['1.1.1.1', '8.8.8.8']);
export const resolveDirect = host => direct.resolve4(host);
/** Like the normal name lookup, but asks a public server when this computer says the name does not exist.
 *  Fresh internet links are often remembered as missing for minutes. */
export function lookup(host, opt, done) {
  dns.lookup(host, opt, (e, addr, fam) => {
    if (!e || !['ENOTFOUND', 'EAI_AGAIN'].includes(e.code)) return done(e, addr, fam);
    resolveDirect(host).then(ips => opt.all ? done(null, ips.map(address => ({ address, family: 4 }))) : done(null, ips[0], 4), () => done(e));
  });
}
export const encodeInvite = o => 'crewbench:' + Buffer.from(JSON.stringify(o)).toString('base64url');
export function decodeInvite(text) {
  const m = /crewbench:([\w-]+)/.exec(String(text || ''));
  if (!m) throw new Error('That does not look like a Crewbench invite.');
  let o;
  try { o = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); } catch { throw new Error('That invite is incomplete. Copy the whole thing.'); }
  const urls = (Array.isArray(o.urls) ? o.urls : []).filter(u => /^wss?:\/\/[\w.:[\]-]+\/hub$/.test(u) && URL.canParse(u)).slice(0, 8);
  if (!urls.length || typeof o.key !== 'string' || typeof o.room !== 'string' || !/^r[0-9a-f]{12}$/.test(o.room)) throw new Error('That invite is incomplete. Copy the whole thing.');
  return { urls, key: o.key.slice(0, 100), room: o.room, name: str(o.name, 60, 'Crew') };
}
