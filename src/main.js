import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { uid, secret, readJson, writeJson, encodeInvite, decodeInvite, str, same, sha, roomSecret, fold } from './util.js';
import { Meet } from './meet.js';
import { dataHome, adopt, findSaves, bring, backup, heal, untouched, rename, ours, freeName, summary, roomFile } from './saves.js';
import { ROLES, DEFAULT_CREW } from './roles.js';
import { Hub } from './hub.js';
import { Link, sound } from './link.js';
import { Studio } from './studio.js';
import { Runner } from './runner.js';
import { undoChange } from './tools.js';
import { handleMcp } from './mcp.js';
import { checkClaude } from './engines/claude.js';
import { lanUrls, findCloudflared, getCloudflared, canGetCloudflared, openTunnel } from './share.js';
import { Stats, searchAssets } from './roblox.js';
import { DirectLine } from './line.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = String(readJson(path.join(ROOT, 'package.json'), {}).version || '');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const DEFAULTS = { engine: 'claude', model: '', effort: 'medium', claudePath: '', baseUrl: 'http://localhost:11434/v1', localModel: '', apiKey: '', maxParallel: 2, accept: 'ask', allowMake: true, theme: 'day' };

/** home: this person's home folder, for connecting their own Claude. Only the real start below passes it, so nothing else can touch it. */
/** Shows a second start that the program on this port really is the Crewbench with the same data. */
const proof = (token, n) => crypto.createHmac('sha256', String(token)).update('hello ' + n).digest('hex');
async function whoIsThere(port, dir) {
  const at = `http://127.0.0.1:${port}`, get = u => fetch(at + u, { signal: AbortSignal.timeout(4000) }).then(r => r.text(), () => ''), n = secret(), token = readJson(path.join(dir, 'config.json'), {})?.uiToken;
  let o = null; try { o = JSON.parse(await get('/hello?n=' + n)); } catch { /* 1.0 or another program */ }
  if (o?.app === 'crewbench' && token && same(String(o.proof), proof(token, n))) return { mine: true, version: String(o.version), url: `${at}/#${token}` };
  return { crewbench: o?.app === 'crewbench' || /<title>Crewbench<\/title>/.test(await get('/')) };
}

export async function startApp({ port = 4700, hubPort = 4701, dir = path.join(ROOT, 'data'), useStudio = true, home = null, look = [], meetBase = null, lanMs = 20000 } = {}) {
  const cfgFile = path.join(dir, 'config.json');
  // Without this file nothing leads to the crews any more, so there are two of it.
  const lastFile = path.join(dir, 'config.last.json'), good = c => c?.me && /^u[0-9a-f]{12}$/.test(c.me.id) && typeof c.me.secret === 'string' && Array.isArray(c.rooms) ? { places: {}, settings: {}, current: null, ...c } : null;
  const cfg = good(readJson(cfgFile, null)) || good(readJson(lastFile, null)) || { me: { id: uid('u'), secret: secret(), name: '' }, rooms: [], current: null, settings: {}, places: {} };
  cfg.settings = { ...DEFAULTS, ...cfg.settings }; cfg.uiToken ||= secret(); cfg.lineToken ||= secret(); const save = () => { writeJson(cfgFile, cfg); writeJson(lastFile, cfg); };
  const studio = new Studio(), stats = new Stats(path.join(dir, 'games.json'), () => push()); let hub, link, runner, tunnel, shareCtl, share = { mode: 'off', busy: false, error: '' }, engine = { ok: false, need: 'checking' }, live = null, uis = new Set(), localPort, hubAt, moving = Promise.resolve();
  const room = () => cfg.rooms.find(r => r.id === cfg.current);
  /** Who this person is in the open crew. Crews brought over from an earlier folder know them by the sign-in from there. */
  const self = () => ({ ...cfg.me, ...(room()?.me || {}), name: cfg.me.name });
  let lanT, flaps = 0, trouble = '', saves = [], since = 0, daily, meetT, flushCopy = null; const meeting = (secret, id) => meetBase && secret ? new Meet({ secret, room: id, base: meetBase }) : null;

  // Work only in the place this person picked for this room, never just whatever is open.
  const place = () => { const want = cfg.places[cfg.current]; return want ? studio.studios.find(s => want.placeId && want.placeId !== '0' ? s.placeId === want.placeId : s.id === want.id) || null : null; }; // unsaved places often share a name, so only the exact window counts
  /** Stays the same while the same place is picked, also when Studio restarts and gives its window a new id. */
  const placeKey = () => { const want = cfg.places[cfg.current]; return !want ? null : want.placeId && want.placeId !== '0' ? `place ${want.placeId}` : `window ${want.id}`; };
  const tellStudio = () => { const p = place(), v = p ? { name: p.name, placeId: p.placeId, universeId: p.universeId, cloud: p.cloud } : null, k = JSON.stringify(v); if (link?.status === 'online' && link.toldStudio !== k) { link.toldStudio = k; link.call('member.update', { studio: v }).catch(() => { link.toldStudio = null; }); } push(); };
  studio.on('change', tellStudio);
  const engineName = () => ({ claude: 'Claude Code', openai: cfg.settings.localModel || 'Local model', practice: 'Practice' })[cfg.settings.engine];
  let engineTry = 0; // a slow answer must not replace the one for a newer choice
  async function checkEngine() { const s = cfg.settings, mine = ++engineTry, found = s.engine === 'practice' ? { ok: true } : s.engine === 'openai' ? { ok: !!s.localModel, need: s.localModel ? '' : 'model' } : await checkClaude(s.claudePath); if (mine !== engineTry) return; engine = found; link?.call('member.update', { engine: engineName() }).catch(() => {}); push(); }

  /** An edit that Studio is still making has to reach Review first. */
  async function leave() { const left = line.leave(); runner?.stop(); for (const t = Date.now(); runner?.runs.size && Date.now() - t < ([...runner.boxes.values()].some(b => b.busy.size) ? 8000 : 300);) await new Promise(r => setTimeout(r, 20)); await left; link?.stop(); const t = tunnel; tunnel = null; t?.stop(); shareCtl?.abort(); clearTimeout(meetT); clearInterval(daily); clearInterval(lanT); flaps = 0; flushCopy?.(); flushCopy = null; await hub?.close(); runner = link = hub = tunnel = null; share = { mode: 'off', busy: false, error: '' }; live = null; }
  async function enter(id) {
    await leave(); cfg.current = id; save(); pushNow(); const r = room(); if (!r) return; // the window must know which crew it is before that crew's state arrives
    let urls = r.urls, key = r.key; const me = self(), before = !r.fresh; trouble = '';
    // Only a crew that was just made may start empty. A damaged or missing file must not.
    if (r.host && before) { const h = heal(dir, r.id); if (!h) { cfg.current = null; save(); throw new Error(trouble = `The file of “${r.name}” cannot be read, and there is no backup of it here. Crewbench deleted nothing. The file is ${roomFile(dir, r.id)}`); } if (h !== 'fine') trouble = `The file of this crew was damaged. This is the backup of ${new Date(h).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}. What came after it is missing.`; }
    since = r.opened = Date.now(); save();
    if (r.host) { const copy = () => { try { backup(dir, r.id); } catch (e) { console.error('[crew] no backup:', e.message); } }; copy(); daily = setInterval(copy, 3600000); daily.unref(); const h = hub = new Hub({ file: path.join(dir, 'rooms', `${r.id}.json`), name: r.name, hostId: me.id }); hub.on('rekey', push); hub.on('saved', e => { if (hub !== h) return; trouble = e ? `Crewbench cannot save this crew (${e.code === 'ENOSPC' ? 'the disk is full' : e.code || e.message}). Keep it open and make space. What you do now is lost if it closes.` : ''; push(); }); if (!before) { hub.flush(); delete r.fresh; save(); } hubAt = await hub.listen(hubPort).catch(() => hub.listen(0)); urls = [`ws://127.0.0.1:${hubAt}/hub`]; key = hub.auth.key; }
    // Members keep a copy, so that they can look at the crew while the host is away.
    const copyFile = path.join(dir, 'rooms', `${r.id}.copy.json`), was = r.host ? null : readJson(copyFile, null), old = sound({ ev: 'hello', state: was?.state }) ? was.state : null;
    /** Nobody else can be seen while the host is away. This person and their agents are still here. */
    const alone = s => { for (const m of Object.values(s.members)) { m.online = m.id === me.id; if (!m.online) m.studio = null; } for (const a of Object.values(s.agents || {})) a.status = a.memberId !== me.id ? 'off' : run?.runs.has(a.id) ? a.status : 'idle'; }, show = s => { for (const ui of uis) if (ui.readyState === 1) ui.send(JSON.stringify({ ev: 'room-event', m: { ev: 'hello', v: l.hubV, state: s } })); }; let run = null; if (old) alone(old);
    const mine = roomSecret(me.secret, r.id), known = () => r.in ?? r.crewed ? [sha(mine)] : [sha(mine), sha(r.key)]; if (hub) hub.here = u => [...(share.urls || []), ...lanUrls(hubAt), `ws://127.0.0.1:${hubAt}/hub`].includes(u);
    const l = link = new Link({ urls, key, me: { ...me, secret: mine }, state: old, proofs: () => r.host || !r.proves ? null : known(), find: r.host || !meetBase ? null : async () => { const all = (await Promise.all(known().map(k => meeting(k, r.id).ask()))).filter(Boolean).flatMap(x => x.urls); if (!all.length) return null; r.proves = true; save(); return all; } }); // only a host from 1.2 on leaves an address
    l.stale = old ? was.ts : 0;
    if (old) { l.hubV = Number(was.v) || 3; show(old); }
    let copyT = null; const writeCopy = () => { clearTimeout(copyT); copyT = null; if (!r.host && l.state && !l.stale) try { writeJson(copyFile, { ts: Date.now(), v: l.hubV, state: l.state }); } catch (e) { console.error('[crew] no copy:', e.message); } }; if (!r.host) flushCopy = writeCopy;
    l.on('moved', u => { r.urls = u; save(); });
    run = runner = new Runner({ link: l, studio, studioId: () => place()?.id || null, placeKey, settings: () => cfg.settings, meId: me.id, dir, mcpUrl: `http://127.0.0.1:${localPort}/mcp`, onChange: push });
    const late = path.join(dir, 'rooms', `${r.id}.late.json`), keep = () => { try { l.unsent.size ? writeJson(late, [...l.unsent.values()]) : fs.rmSync(late, { force: true }); } catch (e) { console.error('[crew]', e.message); } };
    line.attach(); l.on('status', s => { if (s !== 'online' && l.state && !l.stale && !r.host) { writeCopy(); l.stale = Date.now(); alone(l.state); show(l.state); } push(); if (s === 'refused') run.stopMine(); else if (l.unsent.size) keep(); }); l.on('unsent', keep);
    for (const x of readJson(late, [])) l.edit(x.args, x.via).catch(() => {});
    l.on('hello', async () => { try {
      l.toldStudio = l.toldHalt = null; l.stale = 0; if (!r.host) { r.in = true; r.proves = l.hubV >= 3; } r.hostName = l.state.members[l.state.room.hostId]?.name || r.hostName; if (typeof l.state.room.name === 'string') r.name = l.state.room.name.slice(0, 60) || r.name; save(); if (!r.host) writeCopy(); run.resync(); tellStudio(); l.call('member.update', { engine: engineName() }).catch(() => {});
      if (!r.crewed) { if (!Object.values(l.state.agents).some(x => x.memberId === me.id)) for (const role of DEFAULT_CREW) await l.call('agent.upsert', { role, name: ROLES[role].title }).catch(() => {}); r.crewed = true; save(); }
      // Once per crew, so that removing it is respected.
      if (r.host && !r.checker) { const there = Object.values(l.state.agents).some(x => x.role === 'checker'); if (there || await l.call('agent.upsert', { role: 'checker', name: ROLES.checker.title }).then(() => true, () => false)) { r.checker = true; save(); } }
      run.tick(); push();
    } catch (e) { console.error('[crew]', e.message); } });
    l.on('event', m => {
      for (const ui of uis) if (ui.readyState === 1 && l === link) ui.send(JSON.stringify({ ev: 'room-event', m }));
      if (m.ev === 'undo') undo(l, m.changeId);
      if (m.ev === 'stop') run.onStop(m);
      if (m.ev === 'room' && m.val.name !== r.name) { r.name = m.val.name; save(); push(); }
      if (['tasks', 'agents'].includes(m.col) || m.ev === 'room' || (m.col === 'members' && m.val?.id === me.id)) run.tick(); if (!r.host && m.ev !== 'hello') copyT ||= setTimeout(writeCopy, 15000);
    });
    // The address in a home network changes: after sleep, in another network, or because Wi-Fi came up after Crewbench.
    if (r.host) { const h = hub; lanT = setInterval(() => { if (hub !== h || r.share !== 'lan' || share.busy || (share.mode !== 'lan' && !share.error)) return; const now = lanUrls(hubAt); if (!now.length || now.join() === share.urls?.join()) return; share = { mode: 'lan', urls: now, busy: false, error: '' }; tellMeet(h, now); push(); }, lanMs); lanT.unref(); }
    push(); if (r.host && ['lan', 'web'].includes(r.share)) acts['share.set']({ mode: r.share, auto: true }).catch(e => console.error('[share]', e.message)); // friends find their way back by themselves
  }
  const go = id => (moving = moving.catch(() => {}).then(() => enter(id)));
  async function undo(l, id) { let error; try { const p = place(); if (!p) throw new Error('Studio is not connected on the computer that made this edit.'); const v = l.state.changes[id]; if (Object.values(l.state.changes).some(c => c.kind === 'script' && c.path === v.path && c.ts > v.ts && c.status !== 'undone')) throw new Error('This script was edited again later. Undo the newer edit first.'); await undoChange(studio, p.id, l.state.changes[id]); } catch (e) { error = e.message; } l.call('change.undone', { id, error }).catch(() => {}); }

  // ---- this person's own Claude (src/line.js) plugs in here ----
  // Its context: everything it may use. It listens for { ev: 'stop', agentIds } and new state on link().on('event') and 'hello'.
  const lineCtx = { link: () => link, runner: () => runner, hub: () => hub, save, studio, placeId: () => place()?.id || null, placeKey, get acts() { return acts; }, view: () => view(), cfg, home, version: VERSION, me: self, onChange: () => push() };
  const line = new DirectLine(lineCtx);

  // ---- what the window shows ----
  /** The username is settled once this person has been in a crew. A dead invite does not count. */
  const named = () => !!cfg.me.name && cfg.rooms.some(r => r.host || r.crewed);
  const view = () => ({
    version: VERSION, appV: 2, line: line.view(),
    me: { id: self().id, name: cfg.me.name, fixed: named() }, rooms: [...cfg.rooms].sort((a, b) => (b.opened || 0) - (a.opened || 0)).map(r => ({ id: r.id, name: r.name, host: !!r.host, hostName: r.hostName || '', opened: r.opened || 0 })), current: cfg.current, link: link ? { status: link.status, reason: link.reason, stale: link.stale || 0, host: room()?.hostName || '', since, finds: !!meetBase } : null,
    saves: saves.map(({ dir: d, name, crews, ts }) => ({ id: d, name, ts, crews })), dataDir: dir, trouble,
    settings: { ...cfg.settings, apiKey: '', hasKey: !!cfg.settings.apiKey }, engine, roles: ROLES, live, halt: runner?.halt || '', tokens: runner?.tokens || 0, playing: runner?.playing.by || null, platform: process.platform,
    studio: { list: studio.studios, problem: studio.problem, place: place(), picked: cfg.places[cfg.current] || null }, share: { ...share, chosen: !!room()?.share, canTunnel: !!findCloudflared(dir), canGet: canGetCloudflared, invite: hub && share.mode !== 'off' ? encodeInvite({ urls: share.urls, key: hub.auth.key, room: room().id, name: room().name, v: 3 }) : '' },
    games: stats.view(),
    logs: runner ? Object.fromEntries([...runner.runs].map(([id, r]) => [id, r.log.slice(-40)])) : {},
  });
  const tellHalt = () => { const h = runner?.halt || ''; if (link?.status === 'online' && (link.toldHalt ?? '') !== h) { link.toldHalt = h; link.call('member.update', { halted: h }).catch(() => { link.toldHalt = null; }); } };
  let pushT; const pushNow = () => { tellHalt(); clearTimeout(pushT); pushT = null; const d = JSON.stringify({ ev: 'local', val: view() }); for (const ui of uis) if (ui.readyState === 1) ui.send(d); }; function push() { pushT ||= setTimeout(pushNow, 60); }

  const freeCrew = (name, but) => { if (cfg.rooms.some(r => r.id !== but && r.host && fold(r.name) === fold(name))) throw new Error(`You already have a crew called “${name}”. Choose another name.`); };
  const putAway = r => { const f = roomFile(dir, r.id), to = path.join(dir, 'rooms', 'removed'); if (fs.existsSync(f)) { fs.mkdirSync(to, { recursive: true }); fs.renameSync(f, path.join(to, `${r.id}.${Date.now()}.json`)); } };
  /** Folders with a crew that is not here yet, or further along there than here. */
  const news = list => list.filter(s => !(cfg.skipped || []).includes(s.dir) && s.crews.some(c => { const r = cfg.rooms.find(x => x.id === c.id); return !r ? !untouched(s.dir, c) : c.host && r.host && c.ts > summary(dir, r).ts && ours(s.dir, c.id, r.me || cfg.me); }))
    .map(s => ({ ...s, crews: s.crews.map(({ here, ...c }) => { const r = cfg.rooms.find(x => x.id === c.id && x.host); return r ? { ...c, here: summary(dir, r) } : c; }) }));
  /** Leaves the present address at the meeting point, and again before it would be forgotten there. */
  async function tellMeet(h, urls, n = 0, left = null, again = false) {
    clearTimeout(meetT); const id = room()?.id; if (!meetBase || !id || hub !== h || share.urls !== urls) return; const to = left || h.boxes(!again), took = await Promise.all(to.map(k => meeting(k, id).say(urls))), missed = to.filter((k, i) => !took[i]), ok = !missed.length; if (hub !== h || share.urls !== urls) return;
    share.known = ok; push(); meetT = setTimeout(() => tellMeet(h, urls, ok ? 0 : n + 1, ok ? null : missed, true), ok ? 3 * 3600000 : Math.min(600000, 30000 * 2 ** n)); meetT.unref();
  }
  const reopen = (h, wait = 5000) => { setTimeout(() => { if (hub === h && room()?.share === 'web' && share.mode === 'off' && !share.busy) acts['share.set']({ mode: 'web', auto: true, wait }).catch(() => {}); }, wait).unref(); };
  const acts = {
    'me.name': a => {
      const n = str(a.name, 40).normalize('NFKC').trim(); if (n === cfg.me.name) return; if (named()) throw new Error('You have already chosen your username. It stays the same in all your crews.');
      if (!/^[\p{L}\p{N}][\p{L}\p{N}_.-]{1,19}$/u.test(n)) throw new Error('A username has 2 to 20 letters, numbers, dots, dashes or underscores, and no spaces.'); cfg.me.name = n; save(); link?.call('member.update', { name: cfg.me.name }).catch(() => {}); },
    'room.create': async a => { const name = str(a.name, 60).replace(/\s+/g, ' ').trim(); if (!name) throw new Error('Give your crew a name.'); freeCrew(name); const id = uid('r'); cfg.rooms.push({ id, name, host: true, fresh: true }); await go(id); },
    /** Only out of the list. The file moves to a folder of its own, in case it was a mistake. */
    'room.delete': async a => {
      const r = cfg.rooms.find(x => x.id === a.id); if (!r?.host) throw new Error('Only a crew you started can be deleted.'); if (fold(a.name) !== fold(r.name)) throw new Error('Write the name of the crew to delete it.');
      if (cfg.current === r.id) { hub?.goodbye('deleted'); await new Promise(ok => setTimeout(ok, 200)); await go(null); } putAway(r); cfg.rooms = cfg.rooms.filter(x => x !== r); save();
    },
    'saves.look': async () => { 
      cfg.skipped = []; save(); let cloud = []; try { cloud = home ? fs.readdirSync(home).filter(n => /^OneDrive/i.test(n)).map(n => path.join(home, n)) : []; } catch { /* none */ }
      saves = await findSaves(home ? [ROOT, ...[home, ...cloud].flatMap(h => ['Downloads', 'Desktop', 'Documents'].map(d => path.join(h, d)))] : look, { skip: [dir], depth: 4 }).then(news); push(); return { found: saves.length };
    },
    'saves.skip': a => { cfg.skipped = [...new Set([...(cfg.skipped || []), String(a.id)])].slice(-50); saves = saves.filter(s => s.dir !== a.id); save(); },
    'saves.bring': async a => {
      const s = saves.find(x => x.dir === a.id); if (!s) throw new Error('That folder is no longer there.'); const was = cfg.current, now = room();
      // The open crew goes on, unless it is one of those that change. Friends may be working in it.
      const stay = !!now && !s.crews.some(c => c.id === now.id || (c.host && now.host && fold(c.name) === fold(now.name))); if (!stay) await go(null); let ids;
      try { ids = bring(cfg, dir, s.dir); } catch (e) { if (!stay) await go(was); throw e; }
      let moved = '';
      for (const id of ids) { const r = cfg.rooms.find(x => x.id === id), twin = r.host && cfg.rooms.find(x => x !== r && x.host && fold(x.name) === fold(r.name)); if (twin && untouched(dir, r)) { putAway(r); cfg.rooms = cfg.rooms.filter(x => x !== r); } else if (twin && untouched(dir, twin)) { putAway(twin); cfg.rooms = cfg.rooms.filter(x => x !== twin); } else if (twin) { rename(dir, twin, freeName(twin.name, cfg.rooms.map(x => x.name))); moved = twin.name; } }
      saves = news(saves); save(); ids = ids.filter(id => cfg.rooms.some(r => r.id === id)); if (!stay) await go(ids[0] || (cfg.rooms.some(r => r.id === was) ? was : null)); checkEngine().catch(() => {}); push(); return { brought: ids.length, stay, moved };
    },
    'room.join': async a => { const i = decodeInvite(a.invite); let r = cfg.rooms.find(x => x.id === i.room); if (r?.host) throw new Error('This is your own crew. Send the invite to a friend.'); if (r && !a.confirm && i.urls.join() !== r.urls.join()) return { confirm: r.name }; if (!r) cfg.rooms.push(r = { id: i.room, name: i.name }); Object.assign(r, { urls: i.urls, key: i.key, proves: !!i.proves, in: false }); saves = news(saves); await go(r.id); },
    'room.open': a => go(cfg.rooms.some(r => r.id === a.id) ? a.id : null),
    'room.forget': async a => { const r = cfg.rooms.find(x => x.id === a.id); if (!r) return; if (r.host) throw new Error('You started this crew. You can delete it in its settings.'); cfg.rooms = cfg.rooms.filter(x => x !== r); if (cfg.current === a.id) await go(null); fs.rmSync(path.join(dir, 'rooms', `${r.id}.copy.json`), { force: true }); saves = news(saves); save(); push(); },
    'share.set': async a => {
      if (!hub) throw new Error('Only the host can invite people.'); if (share.busy && !share.opening) throw new Error('One moment, still switching.'); shareCtl?.abort(); // waiting for Cloudflare can be called off
      // Results only count while this is still the newest switch in the same crew.
      const h = hub, r = room(), port = hubAt, ctl = shareCtl = new AbortController(), mine = share = { mode: 'off', busy: true, error: '' }, live = () => share === mine && hub === h && !ctl.signal.aborted; let next = { mode: 'off' }; push();
      try {
        tunnel?.stop(); tunnel = null;
        await new Promise(r => { for (const c of h.wss.clients) c.terminate(); h.server.close(r); h.server.closeAllConnections(); }); if (!live()) return;
        const listen = (p, host) => new Promise((ok, no) => { const bad = e => { h.server.off('listening', good); no(e); }, good = () => { h.server.off('error', bad); ok(); }; h.server.once('error', bad); h.server.once('listening', good); h.server.listen(p, host); });
        await listen(port, a.mode === 'lan' ? '0.0.0.0' : '127.0.0.1');
        if (a.mode === 'lan') { const urls = lanUrls(port); if (!urls.length) throw new Error('This computer is not on a network.'); next = { mode: 'lan', urls }; }
        else if (a.mode === 'web') { mine.opening = true; push(); let opened = 0; const t = await openTunnel(port, () => { if (tunnel === t) { tunnel = null; share = { mode: 'off', error: 'The internet link closed. Crewbench opens it again by itself.' }; push(); flaps = Date.now() - opened < 300000 ? flaps + 1 : 0; reopen(h, Math.min(600000, 5000 * 4 ** flaps)); } }, dir, ctl.signal, { onSlow: () => { mine.slow = true; push(); } }); if (!live()) return t.stop(); tunnel = t; opened = Date.now(); next = { mode: 'web', urls: [t.url] }; }
      } catch (e) { next = { mode: 'off', error: e.message }; } finally {
        if (live()) {
          const later = a.mode === 'web' && !!next.error && !!findCloudflared(dir); share = { ...next, ...(later ? { error: `${next.error} Crewbench tries again by itself.` } : {}), busy: false }; if (!a.auto && (!next.error || later)) { r.share = a.mode; save(); } if (share.urls) tellMeet(h, share.urls); else clearTimeout(meetT);
          if (later) reopen(h, Math.min(120000, (a.wait || 5000) * 2));
        }
        push();
      }
    },
    'share.get': async () => { if (share.busy) throw new Error('One moment, still working.'); const was = share, mine = share = { ...share, busy: true, getting: true, error: '' }; push(); try { await getCloudflared(dir); } finally { if (share === mine) share = { ...was, busy: false }; push(); } },
    'games.add': a => stats.add(a.text),
    'games.remove': a => stats.remove(String(a.id)),
    'games.refresh': () => stats.refresh(),
    'games.history': a => Object.hasOwn(stats.points, a.id) ? stats.points[a.id] : [],
    'assets.search': a => searchAssets(a),
    'place.pick': a => { const s = studio.studios.find(x => x.id === a.id); if (!s) throw new Error('That Studio window is closed.'); cfg.places[cfg.current] = { id: s.id, name: s.name, placeId: s.placeId }; save(); tellStudio(); runner?.tick(); },
    'place.clear': () => { delete cfg.places[cfg.current]; save(); tellStudio(); },
    'settings.set': async a => {
      const s = cfg.settings, v = a.patch || {};
      if (['claude', 'openai', 'practice'].includes(v.engine)) s.engine = v.engine; if (['all', 'ask', 'mine'].includes(v.accept)) s.accept = v.accept; if (['', 'low', 'medium', 'high'].includes(v.effort)) s.effort = v.effort; if (['day', 'night'].includes(v.theme)) s.theme = v.theme;
      for (const k of ['model', 'claudePath', 'localModel', 'apiKey']) if (typeof v[k] === 'string') s[k] = v[k].trim().slice(0, 400);
      if (typeof v.baseUrl === 'string') { if (!/^https?:\/\//.test(v.baseUrl.trim())) throw new Error('The address must start with http:// or https://'); const u = v.baseUrl.trim(); if (!URL.canParse(u)) throw new Error('That address is not complete.'); if (new URL(u).origin !== new URL(s.baseUrl).origin && typeof v.apiKey !== 'string') s.apiKey = ''; s.baseUrl = u; }
      if (v.maxParallel) s.maxParallel = Math.min(6, Math.max(1, Math.round(v.maxParallel) || 1)); if (typeof v.allowMake === 'boolean') s.allowMake = v.allowMake;
      save(); if (runner) runner.halt = ''; await checkEngine(); runner?.tick();
    },
    'engine.check': async () => { await checkEngine(); if (engine.ok && runner) { runner.halt = ''; runner.tick(); } },
    'lead.ask': async (a, via) => {
      if (!runner) throw new Error('Open a crew first.'); const s = link.state, mine = self().id, me = s?.members[mine], boss = s?.room.hostId, name = id => id === mine ? 'you resume' : `${s.members[id]?.name || 'the host'} resumes`;
      const paused = s?.room.paused ? `${name(boss)} the crew` : me?.paused ? `${name(me.paused.by)} your agents` : ''; await link.call('msg.send', { text: a.text, to: 'lead' }, via); if (!runner.mine().some(x => x.role === 'lead')) throw new Error('Sent, but your crew has no Lead that is switched on.'); runner.askLead(); if (paused) throw new Error(`Sent. Your Lead answers when ${paused}.`);
    },
    'line.connect': a => line.connect.connect(a.which),
    'line.disconnect': a => line.connect.disconnect(a.which),
    'agent.stop': a => runner?.stopAgent(a.id),
    'agents.stop': () => runner?.stopMine() || { stopped: 0 },
    'live.refresh': async () => {
      const id = link?.state?.room.universeId; if (!/^\d+$/.test(id || '') || id === '0') throw new Error('Save your place to Roblox first, then its numbers show up here.');
      const r = await fetch(`https://games.roblox.com/v1/games?universeIds=${id}`, { signal: AbortSignal.timeout(10000) }); const g = r.ok && (await r.json()).data?.[0]; if (!g) throw new Error('Roblox has no public numbers for this game yet.');
      live = { name: g.name, playing: g.playing, visits: g.visits, favorites: g.favoritedCount, ts: Date.now() }; push();
    },
    'hub': a => { if (!link) throw new Error('Open a crew first.'); if (/^(change\.(add|undone)|task\.(claim|finish|fail|ask|handover)|check\.(claim|finish|drop)|lock\.|agent\.status)/.test(a.op) || a.args?.claim != null) throw new Error('Not available here.'); if (a.op === 'room.update' && a.args?.name != null) freeCrew(str(a.args.name, 60).trim(), cfg.current); return link.call(a.op, a.args); },
  };

  // ---- local server: this computer only ----
  const okHost = q => { const h = q.headers.host || ''; return h === `127.0.0.1:${localPort}` || h === `localhost:${localPort}`; };
  const server = http.createServer((q, r) => {
    const send = (code, body, type = 'text/plain; charset=utf-8') => { r.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.rbxcdn.com; frame-ancestors 'none'" }); r.end(body); };
    if (!okHost(q)) return send(403, 'Wrong address');
    const p = q.url.split('?')[0];
    /** Reads the request, lets handle(text) answer with { status, body }, and sends that. */
    const answer = handle => { const parts = []; let n = 0; q.on('data', d => { n += d.length; if (n > 8e6) q.destroy(); else parts.push(d); }); q.on('end', async () => { try { const o = await handle(Buffer.concat(parts).toString('utf8')); send(o.status, o.body ? JSON.stringify(o.body) : '', 'application/json'); } catch (e) { send(500, JSON.stringify({ error: e.message }), 'application/json'); } }); };
    if (p === '/hello') { const n = /[?&]n=([\w-]{8,64})$/.exec(q.url)?.[1]; return send(200, JSON.stringify({ app: 'crewbench', version: VERSION, proof: n ? proof(cfg.uiToken, n) : '' }), 'application/json'); }
    if (p === '/claude') return answer(text => line.handle(q, text));
    if (p === '/mcp') return answer(text => handleMcp(q, text, t => runner?.boxes.get(t)));
    const f = path.join(ROOT, 'public', path.basename(p === '/' ? 'index.html' : p)); fs.readFile(f, (e, d) => e ? send(404, 'Not found') : send(200, d, TYPES[path.extname(f)] || 'application/octet-stream'));
  });
  const wss = new WebSocketServer({ server, path: '/ui', maxPayload: 1e6, verifyClient: ({ origin, req }) => okHost(req) && origin === `http://${req.headers.host}` });
  wss.on('error', () => {}); // the server's own listener below reports a port that is taken
  // Other programs on this computer can fake headers, so the window also proves it was opened by Crewbench.
  wss.on('connection', ws => { ws.on('error', () => {}); const late = setTimeout(() => ws.close(4001), 5000); ws.once('message', raw => { clearTimeout(late); let m; try { m = JSON.parse(raw); } catch { /* refused below */ } if (typeof m?.token === 'string' && same(m.token, cfg.uiToken) && m.v >= 2) open(ws); else ws.close(4001); }); });
  const open = ws => {
    uis.add(ws); ws.on('close', () => uis.delete(ws)); ws.on('error', () => {});
    ws.send(JSON.stringify({ ev: 'local', val: view() })); if (link?.state) ws.send(JSON.stringify({ ev: 'room-event', m: { ev: 'hello', v: link.hubV, state: link.state } }));
    ws.on('message', async raw => { let m; try { m = JSON.parse(raw); } catch { return; } let o; try { if (!Object.hasOwn(acts, m.act)) throw new Error('Unknown action.'); o = { re: m.id, ok: true, data: await acts[m.act](m.args || {}) ?? null }; } catch (e) { o = { re: m.id, ok: false, error: e.message }; } if (ws.readyState === 1) ws.send(JSON.stringify(o)); push(); });
  };
  await new Promise((ok, no) => { server.once('error', no); server.listen(port, '127.0.0.1', ok); }); localPort = server.address().port; save(); line.start(`http://127.0.0.1:${localPort}`);
  if (look.length) findSaves(look, { skip: [dir] }).then(l => { saves = news(l); push(); }).catch(e => console.error('[crews]', e.message));
  stats.start(); if (useStudio) studio.start(); await go(cfg.current).catch(e => { console.error('[crew]', e.message); return go(null); }); checkEngine().catch(e => console.error('[engine]', e.message));
  return { url: `http://127.0.0.1:${localPort}`, window: `http://127.0.0.1:${localPort}/#${cfg.uiToken}`, acts, view, get link() { return link; }, get hub() { return hub; }, get runner() { return runner; }, studio, cfg, close: async () => { await leave(); line.stop(); stats.stop(); studio.stop(); for (const w of uis) w.terminate(); server.closeAllConnections(); await new Promise(r => server.close(r)); } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.CREWBENCH_PORT) || 4700;
  const show = url => { if (process.env.CREWBENCH_NO_OPEN) return; const [c, a] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]]; spawn(c, a, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); };
  const home = os.homedir(), dir = process.env.CREWBENCH_DATA || dataHome(home); let moved = false; try { moved = !process.env.CREWBENCH_DATA && adopt(dir, path.join(ROOT, 'data')); } catch (e) { console.log(`\n  Your crews could not be copied to ${dir}\n  (${e.message})\n  Nothing is lost: they are still in ${path.join(ROOT, 'data')}\n`); process.exit(1); }
  if (moved) console.log(`\n  Your crews now live in ${dir}\n  and stay there when you update. The old data folder was only copied.`);
  // Earlier versions lie next to this one, usually in Downloads. A whole home folder is not searched, only what is called Crewbench in it.
  const look = [ROOT, ...new Set([path.dirname(ROOT), path.dirname(path.dirname(ROOT))])].flatMap(p => { if (!(home + path.sep).startsWith(p.endsWith(path.sep) ? p : p + path.sep)) return [p]; try { return fs.readdirSync(p).filter(n => /crewbench/i.test(n)).map(n => path.join(p, n)); } catch { return []; } }).filter(p => p !== '/Volumes');
  // One program for each data folder, also when it had to take another port.
  const lock = path.join(dir, 'running.json'), was = readJson(lock, null)?.port, now = Number.isInteger(was) && was !== port && await whoIsThere(was, dir);
  if (now?.mine) { console.log(now.version === VERSION ? `\n  Crewbench is already running at\n  ${now.url}\n` : `\n  Crewbench ${now.version} is still running on this computer.\n  Close the window it runs in first, then start this one again.\n`); if (now.version === VERSION) show(now.url); process.exit(now.version === VERSION ? 0 : 1); }
  const meetBase = process.env.CREWBENCH_MEET === 'off' ? null : process.env.CREWBENCH_MEET || 'https://ntfy.sh', start = async port => {
    const app = await startApp({ port, hubPort: Number(process.env.CREWBENCH_HUB_PORT) || 4701, dir, useStudio: !process.env.CREWBENCH_NO_STUDIO, home, look, meetBase }); writeJson(lock, { port: Number(new URL(app.url).port) });
    console.log(`\n  Crewbench is running. If no window opens, go to\n  ${app.window}\n  Keep this window open. Press Ctrl+C to stop.\n`); show(app.window);
    let bye = false; for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, async () => { if (bye) process.exit(); bye = true; await app.close(); process.exit(); });
  };
  for (const at of [port, port + 10, port + 20, port + 30]) {
    try { await start(at); if (at !== port) console.log(`  Another program uses port ${port}, so Crewbench took ${at}.\n`); break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
    const there = await whoIsThere(at, dir);
    if (there.mine && there.version === VERSION) { console.log(`\n  Crewbench is already running at\n  ${there.url}\n`); show(there.url); break; }
    if (there.mine || there.crewbench) { console.log(`\n  ${there.version ? `Crewbench ${there.version}` : 'Another copy of Crewbench'} is still running on this computer.\n  Close the window it runs in first, then start this one again.\n`); process.exitCode = 1; break; }
    if (at === port + 30) { console.log(`\n  Other programs use the ports Crewbench needs (${port} to ${at}). Close them and start again.\n`); process.exitCode = 1; }
  }
}
