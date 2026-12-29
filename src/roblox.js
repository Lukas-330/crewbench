// Public Roblox data: game numbers and the Creator Store. No sign-in, and only fixed addresses with checked ids.
import path from 'node:path';
import { readJson, writeJson, str } from './util.js';
const digits = v => /^\d{1,18}$/.test(String(v)) ? String(v) : null;
export const net = { fetch: (...a) => fetch(...a) };
async function get(url, opt = {}) {
  let r; try { r = await net.fetch(url, { signal: AbortSignal.timeout(12000), ...opt }); } catch { throw new Error('Roblox did not answer. Check your internet and try again.'); }
  if (r.status === 429) throw new Error('Roblox asks to slow down. Try again in a minute.');
  if (r.status === 404 || r.status === 400) return null;
  if (!r.ok) throw new Error(`Roblox answered with an error (${r.status}). Try again later.`);
  return r.json();
}
const universeOf = async place => digits((await get(`https://apis.roblox.com/universes/v1/places/${place}/universe`))?.universeId);
const listed = async url => ((await get(url))?.data || []).map(g => digits(g.id)).filter(Boolean);
const ofUser = id => listed(`https://games.roblox.com/v2/users/${id}/games?accessFilter=Public&limit=50&sortOrder=Desc`);
const ofGroup = id => listed(`https://games.roblox.com/v2/groups/${id}/gamesV2?accessFilter=2&limit=50&sortOrder=Desc`);

/** Accepts a game link, a profile or group link, a user name or a number, and gives universe ids. */
export async function findGames(text) {
  const t = str(text, 300).trim(), m = re => re.exec(t)?.[1]; let ids = [], id;
  if (!t) throw new Error('Paste a game link or write a Roblox user name.');
  if ((id = m(/roblox\.com\/(?:[\w-]+\/)?games\/(\d+)/i))) ids = [await universeOf(id)];
  else if ((id = m(/experiences\/(\d+)/i))) ids = [digits(id)];
  else if ((id = m(/roblox\.com\/(?:[\w-]+\/)?(?:groups|communities)\/(\d+)/i))) ids = await ofGroup(id);
  else if ((id = m(/roblox\.com\/(?:[\w-]+\/)?users\/(\d+)/i))) ids = await ofUser(id);
  else if (digits(t)) ids = [await universeOf(t) || t];
  else if (/^@?\w{3,20}$/.test(t)) {
    const u = (await get('https://users.roblox.com/v1/usernames/users', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ usernames: [t.replace('@', '')], excludeBannedUsers: true }) }))?.data?.[0];
    if (!u) throw new Error(`Roblox has no user called ${t}.`); ids = await ofUser(digits(u.id)); if (!ids.length) throw new Error(`${u.name} has no public games.`);
  } else throw new Error('Paste a roblox.com link, or write a user name.');
  ids = ids.filter(Boolean); if (!ids.length) throw new Error('No public game found there. Private games have no public numbers.'); return ids;
}
export async function gameNumbers(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const q = ids.slice(i, i + 50).join(','), [g, v, p] = await Promise.all([get(`https://games.roblox.com/v1/games?universeIds=${q}`), get(`https://games.roblox.com/v1/games/votes?universeIds=${q}`).catch(() => null), get(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${q}&size=150x150&format=Png&isCircular=false`).catch(() => null)]);
    for (const x of g?.data || []) { const w = v?.data?.find(y => y.id === x.id), n = k => Math.max(0, Number(k) || 0); out.push({ id: String(x.id), placeId: digits(x.rootPlaceId), name: str(x.name, 100), by: str(x.creator?.name, 60), playing: n(x.playing), visits: n(x.visits), favorites: n(x.favoritedCount), up: n(w?.upVotes), down: n(w?.downVotes), updated: str(x.updated, 40), icon: image(p?.data?.find(y => y.targetId === x.id)?.imageUrl) }); }
  }
  return out;
}
const image = u => typeof u === 'string' && /^https:\/\/[\w-]+\.rbxcdn\.com\//.test(u) ? u : null;

const KINDS = { Model: 'Model', MeshPart: 'MeshPart', Decal: 'Decal', Audio: 'Audio' };
export async function searchAssets({ kind = 'Model', query, noScripts, verified, page }) {
  const q = str(query, 100).trim(); if (!q) throw new Error('Write what you are looking for.'); if (!Object.hasOwn(KINDS, kind)) throw new Error('Unknown kind of asset.');
  const u = new URL('https://apis.roblox.com/toolbox-service/v2/assets:search'); for (const [k, v] of Object.entries({ searchCategoryType: kind, query: q, minPriceCents: 0, maxPriceCents: 0, maxPageSize: 30, ...(verified ? { includeOnlyVerifiedCreators: true } : {}), ...(typeof page === 'string' && page ? { pageToken: page.slice(0, 300) } : {}) })) u.searchParams.set(k, v);
  const j = await get(u); if (!j) throw new Error('Roblox could not search for that. Try other words.');
  const items = (j.creatorStoreAssets || []).map(x => {
    const a = x.asset || {}, price = x.creatorStoreProduct?.purchasePrice?.quantity;
    return { id: digits(a.id), kind, name: str(a.name, 100), about: str(a.description, 300), by: str(x.creator?.name, 60), verified: !!x.creator?.verified, scripts: Number(a.scriptCount) || 0, hasScripts: !!a.hasScripts || a.scriptCount > 0, triangles: Number(a.objectMeshSummary?.triangles) || 0, seconds: Number(a.durationSeconds) || 0, votes: Number(x.voting?.voteCount) || 0, liked: Number(x.voting?.upVotePercent) || 0, free: price ? Number(price.significand) === 0 : false };
  }).filter(a => a.id && a.free && !(noScripts && a.hasScripts) && !(verified && !a.verified));
  if (items.length && kind !== 'Audio') { const t = await get(`https://thumbnails.roblox.com/v1/assets?assetIds=${items.map(a => a.id).join(',')}&size=150x150&format=Png&returnPolicy=PlaceHolder&isCircular=false`).catch(() => null); for (const a of items) a.icon = image(t?.data?.find(y => String(y.targetId) === a.id)?.imageUrl); }
  return { items, next: str(j.nextPageToken, 300) || null };
}

const DAY = 864e5;
/** Everything from the last week, then one point a day with that day's highest player count. */
export function thin(points, now = Date.now()) { const days = new Map(), recent = []; for (const p of points) if (now - p[0] > 7 * DAY) { const d = Math.floor(p[0] / DAY), q = days.get(d); days.set(d, q ? [p[0], Math.max(q[1], p[1]), p[2], p[3]] : p); } else recent.push(p); return [...days.values(), ...recent]; }
/** Remembers the numbers of the games this person follows, because Roblox only gives the current ones. */
export class Stats {
  constructor(file, onChange) { this.file = file; this.onChange = onChange; const s = readJson(file, {}); this.ids = (s.ids || []).filter(digits); this.points = s.points || {}; this.games = s.games || []; this.ts = s.ts || 0; this.error = ''; }
  start(ms = 600000) { this.timer = setInterval(() => this.refresh().catch(() => {}), ms); if (this.ids.length) this.refresh().catch(() => {}); }
  stop() { clearInterval(this.timer); }
  save() { try { writeJson(this.file, { ids: this.ids, points: this.points, games: this.games, ts: this.ts }); } catch (e) { console.error('[games] could not save:', e.message); } }
  async add(text) { const ids = await findGames(text), fresh = ids.filter(i => !this.ids.includes(i)); if (!fresh.length) throw new Error('You already follow that.'); if (this.ids.length + fresh.length > 100) throw new Error('You can follow up to 100 games.');
    await this.busy?.catch(() => {}); const real = (await gameNumbers(fresh)).map(g => g.id).filter(i => !this.ids.includes(i)); if (!real.length) throw new Error('Roblox has no public numbers for that. The game may be private.');
    this.ids.push(...real); await this.refresh(); return { added: real.length }; }
  remove(id) { this.ids = this.ids.filter(i => i !== id); this.games = this.games.filter(g => g.id !== id); delete this.points[id]; this.save(); this.onChange(); }
  refresh() { return this.busy ||= this.load().finally(() => { this.busy = null; }); }
  async load() {
    if (!this.ids.length) return; const ids = [...this.ids];
    try { const got = await gameNumbers(ids), now = Date.now(); if (!got.length) throw new Error('Roblox has no public numbers for these games.');
      this.games = this.ids.map(i => got.find(g => g.id === i) || this.games.find(g => g.id === i)).filter(Boolean);
      for (const g of got) if (this.ids.includes(g.id)) { const p = this.points[g.id] ||= []; if (!p.length || now - p.at(-1)[0] > 60000) p.push([now, g.playing, g.visits, g.favorites]); this.points[g.id] = thin(p, now); }
      this.ts = now; this.error = ''; this.save(); } catch (e) { this.error = e.message; throw e; } finally { this.onChange(); }
  }
  view() { return { games: this.games, ts: this.ts, error: this.error, count: this.ids.length }; }
}
