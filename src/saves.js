// Where crews live on this computer, and how crews from earlier versions get there. Up to 1.1 they were inside the
// download folder, so every update looked like a fresh start. Bringing a crew over copies it; the old one stays.
import fs from 'node:fs';
import path from 'node:path';
import { fold, writeJson, goodUrls, roomSecret, sha, str } from './util.js';
const json = (f, most = 60e6) => { try { const s = fs.statSync(f); if (!s.isFile() || s.size > most) return null; const o = JSON.parse(fs.readFileSync(f, 'utf8')); return o && typeof o === 'object' ? o : null; } catch { return null; } }, ROOM = /^r[0-9a-f]{12}$/, PERSON = /^u[0-9a-f]{12}$/;
/** A crew's file, if all of it is there. */
const whole = f => { const o = json(f); return o?.auth?.key && o.state?.room && o.state.members ? o : null; };
/** A copy is complete or not there at all. */
const copyWhole = (a, b) => { fs.mkdirSync(path.dirname(b), { recursive: true }); const t = `${b}.part`; try { fs.copyFileSync(a, t); fs.renameSync(t, b); } catch (e) { fs.rmSync(t, { force: true }); throw e; } };
export const dataHome = home => path.join(home, '.crewbench', 'data');
const newest = s => Math.max(0, ...['feed', 'messages', 'tasks', 'notes'].map(c => Number(Object.values(s?.[c] || {}).at(-1)?.ts) || 0).filter(t => t < Date.now() + 864e5));
export const roomFile = (dir, id) => path.join(dir, 'rooms', `${id}.json`), copyFile = (dir, id) => path.join(dir, 'rooms', `${id}.copy.json`);
/** What a crew's file holds, in a few numbers. */
export function summary(dir, r) { const s = r.host ? json(roomFile(dir, r.id))?.state : json(copyFile(dir, r.id))?.state, n = c => Object.keys(s?.[c] || {}).length; return { id: r.id, name: String(s?.room?.name || r.name || '').slice(0, 60), host: !!r.host, tasks: n('tasks'), notes: n('notes'), people: n('members'), ts: newest(s) }; }

/** First start of this version: the data of the same download folder moves in as it is. */
export function adopt(dir, old) {
  if (path.resolve(dir) === path.resolve(old) || fs.existsSync(path.join(dir, 'config.json')) || !json(path.join(old, 'config.json'))?.me) return false;
  old = fs.realpathSync(old); const tmp = `${dir}.new`; fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 }); fs.cpSync(old, tmp, { recursive: true, dereference: true, filter: f => !/[\\/]agents([\\/]|$)/.test(f.slice(old.length)) });
  if (fs.existsSync(dir)) { fs.cpSync(tmp, dir, { recursive: true, filter: f => f !== path.join(tmp, 'config.json') }); fs.copyFileSync(path.join(tmp, 'config.json'), path.join(dir, 'config.json')); } else fs.renameSync(tmp, dir); fs.rmSync(tmp, { recursive: true, force: true }); return true;
}
const once = rooms => [...new Map(rooms.filter(r => ROOM.test(r?.id)).map(r => [r.id, r])).values()].slice(0, 50);
/** Is this file really from this person's own crew? Only their own copies hold the fingerprint of their secret; other members never see it. */
export const ours = (dir, id, me) => json(roomFile(dir, id))?.auth?.members?.[me.id] === sha(roomSecret(me.secret, id));
/** Looks for Crewbench folders with crews in them, a few levels deep, the nearest folders first. */
export async function findSaves(places, { skip = [], depth = 3, most = 6000 } = {}) {
  const found = new Map(), seen = new Set(), no = new Set(skip.map(d => path.resolve(d))); let n = 0;
  let next = places.map(p => [p, depth]); const walk = async ([d, left]) => {
    d = path.resolve(d); if (seen.has(d) || ++n > most) return; seen.add(d); let all; try { all = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; }
    const names = new Set(all.map(e => e.name)); if (names.has('data') && names.has('package.json') && json(path.join(d, 'package.json'), 1e5)?.name === 'crewbench') { const at = path.join(d, 'data'), c = json(path.join(at, 'config.json'), 5e6); if (c && PERSON.test(c.me?.id) && Array.isArray(c.rooms) && !no.has(at)) { const crews = []; for (const r of once(c.rooms)) { crews.push(summary(at, r)); await new Promise(ok => setImmediate(ok)); } if (crews.length) found.set(at, { dir: at, name: String(c.me.name || '').slice(0, 30), crews, ts: Math.max(...crews.map(x => x.ts)) }); } return; }
    if (left > 0) for (const e of all) if (e.isDirectory() && !e.name.startsWith('.') && !/^(node_modules|Library|AppData|Applications|Program Files.*|Windows)$/i.test(e.name)) next.push([path.join(d, e.name), left - 1]);
  };
  while (next.length) { const now = next; next = []; for (const x of now) await walk(x); }
  return [...found.values()].sort((a, b) => b.ts - a.ts);
}
/** Copies the crews of an earlier folder into this one. Each keeps the sign-in it was made with, so its host and its friends still know this person.
 *  Settings that name programs, servers or keys are left behind: a folder found somewhere is trusted with crews, not with those. */
export function bring(cfg, dir, from) {
  const c = json(path.join(from, 'config.json'), 5e6); if (!c || !Array.isArray(c.rooms) || !PERSON.test(c.me?.id) || typeof c.me.secret !== 'string') throw new Error('This folder has no crews in it.');
  const fresh = !cfg.rooms.length, s = c.settings || {}; cfg.me.name ||= str(c.me.name, 30); // never the sign-in: whoever made the folder would know it for every later crew
  if (s.baseUrl && s.baseUrl !== cfg.settings.baseUrl) s.localModel = ''; // its server stays behind, so the model has to be chosen again
  if (fresh) for (const [k, ok] of Object.entries({ engine: v => ['claude', 'openai', 'practice'].includes(v), effort: v => ['', 'low', 'medium', 'high'].includes(v), theme: v => ['day', 'night'].includes(v), model: v => /^[\w.:/[\]-]{0,100}$/.test(v), localModel: v => /^[\w.:/-]{0,100}$/.test(v), maxParallel: v => Number.isInteger(v) && v >= 1 && v <= 6, allowMake: v => typeof v === 'boolean' })) if (typeof s[k] !== 'object' && s[k] !== undefined && ok(s[k])) cfg.settings[k] = s[k];
  const same = c.me.id === cfg.me.id && c.me.secret === cfg.me.secret, brought = [], copy = f => { const a = path.join(from, 'rooms', f), b = path.join(dir, 'rooms', f); if (fs.existsSync(a)) copyWhole(a, b); };
  for (const r of once(c.rooms)) {
    if (!r.host && !goodUrls(r.urls).length) continue; const have = cfg.rooms.find(x => x.id === r.id), then = summary(from, r);
    // A crew that is here already is only replaced by a later state of this person's own file.
    if (have && (!r.host || !have.host || summary(dir, have).ts >= then.ts || !ours(from, r.id, have.me || cfg.me))) continue;
    if (r.host && !whole(roomFile(from, r.id))) continue; if (have) backup(dir, r.id, `before-${Date.now()}`); if (r.host) copy(`${r.id}.json`); else copy(`${r.id}.copy.json`); copy(`${r.id}.late.json`); brought.push(r.id); if (have) continue;
    // Only what is known. Not the way of sharing, and not the place, which the person picks again.
    const { id, secret } = r.me && PERSON.test(r.me.id) && typeof r.me.secret === 'string' ? r.me : c.me;
    cfg.rooms.push({ id: r.id, name: then.name || str(r.name, 60) || 'Crew', host: !!r.host, ...(r.host ? {} : { urls: goodUrls(r.urls), key: str(r.key, 100) }), ...(same && !r.me ? {} : { me: { id, secret } }), crewed: !!r.crewed, checker: !!r.checker, hostName: str(r.hostName, 30), opened: then.ts });
  }
  const games = json(path.join(from, 'games.json')), mine = path.join(dir, 'games.json'); if (games && !fs.existsSync(mine)) writeJson(mine, games);
  return brought.sort((a, b) => summary(dir, cfg.rooms.find(r => r.id === b)).ts - summary(dir, cfg.rooms.find(r => r.id === a)).ts);
}
/** One copy a day of each crew this person hosts, the last seven days. */
export function backup(dir, id, tag = new Date().toISOString().slice(0, 10)) {
  const from = roomFile(dir, id), to = path.join(dir, 'rooms', 'backup'), f = path.join(to, `${id}.${tag}.json`); if (fs.existsSync(f) || !whole(from)) return false;
  copyWhole(from, f); const old = fs.readdirSync(to).filter(x => x.startsWith(id + '.2')).sort(); for (const x of old.slice(0, -7)) fs.rmSync(path.join(to, x), { force: true }); return true;
}
/** Makes sure that a crew's file can be read, if need be with the newest backup. 'fine', the time of the backup, or false when there is nothing to open. */
export function heal(dir, id) {
  const f = roomFile(dir, id), b = path.join(dir, 'rooms', 'backup'); if (whole(f)) return 'fine';
  let all = []; try { all = fs.readdirSync(b).filter(x => x.startsWith(`${id}.`) && x.endsWith('.json') && whole(path.join(b, x))).map(x => [fs.statSync(path.join(b, x)).mtimeMs, x]).sort((p, q) => q[0] - p[0]); } catch { /* no backups yet */ }
  if (!all.length) return false; if (fs.existsSync(f)) fs.renameSync(f, `${f}.damaged-${Date.now()}`); copyWhole(path.join(b, all[0][1]), f); return all[0][0];
}
/** A crew that was only just made: nobody else in it, nothing planned, written or built. */
/** The name is also in the crew's own file, which is what everybody in it sees. */
export function rename(dir, r, name) { r.name = name; const f = roomFile(dir, r.id), s = json(f); if (s?.state?.room) { s.state.room.name = name; writeJson(f, s); } }
export const untouched = (dir, r) => { const s = summary(dir, r); return r.host && s.tasks === 0 && s.notes === 0 && s.people <= 1 && !Object.keys(json(roomFile(dir, r.id))?.state?.messages || {}).length; };
export const freeName = (name, taken) => { const t = new Set(taken.map(fold)); if (!t.has(fold(name))) return name; for (let i = 2; ; i++) if (!t.has(fold(`${name} ${i}`))) return `${name} ${i}`; };
