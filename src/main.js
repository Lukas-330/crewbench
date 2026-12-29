import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { uid, secret, readJson, writeJson, encodeInvite, decodeInvite, str, same, roomSecret } from './util.js';
import { ROLES, DEFAULT_CREW } from './roles.js';
import { Hub } from './hub.js';
import { Link } from './link.js';
import { Studio } from './studio.js';
import { Runner } from './runner.js';
import { undoChange } from './tools.js';
import { handleMcp } from './mcp.js';
import { checkClaude } from './engines/claude.js';
import { lanUrls, findCloudflared, getCloudflared, canGetCloudflared, openTunnel } from './share.js';
import { Stats, searchAssets } from './roblox.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const DEFAULTS = { engine: 'claude', model: '', effort: 'medium', claudePath: '', baseUrl: 'http://localhost:11434/v1', localModel: '', apiKey: '', maxParallel: 2, accept: 'ask', allowMake: true, theme: 'day' };

export async function startApp({ port = 4700, hubPort = 4701, dir = path.join(ROOT, 'data'), useStudio = true } = {}) {
  const cfgFile = path.join(dir, 'config.json');
  const cfg = readJson(cfgFile, null) || { me: { id: uid('u'), secret: secret(), name: '' }, rooms: [], current: null, settings: {}, places: {} };
  cfg.settings = { ...DEFAULTS, ...cfg.settings }; cfg.uiToken ||= secret(); const save = () => writeJson(cfgFile, cfg);
  const studio = new Studio(), stats = new Stats(path.join(dir, 'games.json'), () => push()); let hub, link, runner, tunnel, shareCtl, share = { mode: 'off', busy: false, error: '' }, engine = { ok: false, need: 'checking' }, live = null, uis = new Set(), localPort, hubAt, moving = Promise.resolve();
  const room = () => cfg.rooms.find(r => r.id === cfg.current);

  // Work only in the place this person picked for this room, never just whatever is open.
  const place = () => { const want = cfg.places[cfg.current]; return want ? studio.studios.find(s => want.placeId && want.placeId !== '0' ? s.placeId === want.placeId : s.id === want.id) || null : null; }; // unsaved places often share a name, so only the exact window counts
  const tellStudio = () => { const p = place(), v = p ? { name: p.name, placeId: p.placeId, universeId: p.universeId, cloud: p.cloud } : null, k = JSON.stringify(v); if (link?.status === 'online' && link.toldStudio !== k) { link.toldStudio = k; link.call('member.update', { studio: v }).catch(() => { link.toldStudio = null; }); } push(); };
  studio.on('change', tellStudio);
  const engineName = () => ({ claude: 'Claude Code', openai: cfg.settings.localModel || 'Local model', practice: 'Practice' })[cfg.settings.engine];
  async function checkEngine() { const s = cfg.settings; engine = s.engine === 'practice' ? { ok: true } : s.engine === 'openai' ? { ok: !!s.localModel, need: s.localModel ? '' : 'model' } : await checkClaude(s.claudePath); link?.call('member.update', { engine: engineName() }).catch(() => {}); push(); }

  async function leave() { runner?.stop(); if (runner?.runs.size) await new Promise(r => setTimeout(r, 300)); link?.stop(); const t = tunnel; tunnel = null; t?.stop(); shareCtl?.abort(); await hub?.close(); runner = link = hub = tunnel = null; share = { mode: 'off', busy: false, error: '' }; live = null; }
  async function enter(id) {
    await leave(); cfg.current = id; save(); pushNow(); const r = room(); if (!r) return; // the window must know which crew it is before that crew's state arrives
    let urls = r.urls, key = r.key;
    if (r.host) { hub = new Hub({ file: path.join(dir, 'rooms', `${r.id}.json`), name: r.name, hostId: cfg.me.id }); hub.on('rekey', push); hubAt = await hub.listen(hubPort).catch(() => hub.listen(0)); urls = [`ws://127.0.0.1:${hubAt}/hub`]; key = hub.auth.key; }
    const l = link = new Link({ urls, key, me: { ...cfg.me, secret: roomSecret(cfg.me.secret, r.id) } });
    const run = runner = new Runner({ link: l, studio, studioId: () => place()?.id || null, settings: () => cfg.settings, meId: cfg.me.id, dir, mcpUrl: `http://127.0.0.1:${localPort}/mcp`, onChange: push });
    l.on('status', push);
    l.on('hello', async () => { try {
      l.toldStudio = null; run.resync(); tellStudio(); l.call('member.update', { engine: engineName() }).catch(() => {});
      if (!r.crewed) { if (!Object.values(l.state.agents).some(x => x.memberId === cfg.me.id)) for (const role of DEFAULT_CREW) await l.call('agent.upsert', { role, name: ROLES[role].title }).catch(() => {}); r.crewed = true; save(); }
      run.tick(); push();
    } catch (e) { console.error('[crew]', e.message); } });
    l.on('event', m => {
      for (const ui of uis) if (ui.readyState === 1 && l === link) ui.send(JSON.stringify({ ev: 'room-event', m }));
      if (m.ev === 'undo') undo(l, m.changeId);
      if (m.ev === 'room' && m.val.name !== r.name) { r.name = m.val.name; save(); push(); }
      if (['tasks', 'agents'].includes(m.col) || m.ev === 'room') run.tick();
    });
    push();
  }
  const go = id => (moving = moving.catch(() => {}).then(() => enter(id)));
  async function undo(l, id) { let error; try { const p = place(); if (!p) throw new Error('Studio is not connected on the computer that made this edit.'); await undoChange(studio, p.id, l.state.changes[id]); } catch (e) { error = e.message; } l.call('change.undone', { id, error }).catch(() => {}); }

  // ---- what the window shows ----
  const view = () => ({
    me: { id: cfg.me.id, name: cfg.me.name }, rooms: cfg.rooms.map(r => ({ id: r.id, name: r.name, host: !!r.host })), current: cfg.current, link: link ? { status: link.status, reason: link.reason } : null,
    settings: { ...cfg.settings, apiKey: '', hasKey: !!cfg.settings.apiKey }, engine, roles: ROLES, live, halt: runner?.halt || '', tokens: runner?.tokens || 0, playing: runner?.playing.by || null, platform: process.platform,
    studio: { list: studio.studios, problem: studio.problem, place: place(), picked: cfg.places[cfg.current] || null }, share: { ...share, canTunnel: !!findCloudflared(dir), canGet: canGetCloudflared, invite: hub && share.mode !== 'off' ? encodeInvite({ urls: share.urls, key: hub.auth.key, room: room().id, name: room().name }) : '' },
    games: stats.view(),
    logs: runner ? Object.fromEntries([...runner.runs].map(([id, r]) => [id, r.log.slice(-40)])) : {},
  });
  let pushT; const pushNow = () => { clearTimeout(pushT); pushT = null; const d = JSON.stringify({ ev: 'local', val: view() }); for (const ui of uis) if (ui.readyState === 1) ui.send(d); }; function push() { pushT ||= setTimeout(pushNow, 60); }

  const acts = {
    'me.name': a => { cfg.me.name = str(a.name, 30).trim(); save(); link?.call('member.update', { name: cfg.me.name }).catch(() => {}); },
    'room.create': async a => { const id = uid('r'); cfg.rooms.push({ id, name: str(a.name, 60).trim() || 'New game', host: true }); await go(id); },
    'room.join': async a => { const i = decodeInvite(a.invite); let r = cfg.rooms.find(x => x.id === i.room); if (r?.host) throw new Error('This is your own crew. Send the invite to a friend.'); if (r && !a.confirm && i.urls.join() !== r.urls.join()) return { confirm: r.name }; if (!r) cfg.rooms.push(r = { id: i.room, name: i.name }); Object.assign(r, { urls: i.urls, key: i.key }); await go(r.id); },
    'room.open': a => go(cfg.rooms.some(r => r.id === a.id) ? a.id : null),
    'room.forget': async a => { const r = cfg.rooms.find(x => x.id === a.id); if (!r) return; if (r.host) throw new Error('You host this crew. Its file stays in the data folder.'); cfg.rooms = cfg.rooms.filter(x => x !== r); if (cfg.current === a.id) await go(null); save(); push(); },
    'share.set': async a => {
      if (!hub) throw new Error('Only the host can invite people.'); if (share.busy) throw new Error('One moment, still switching.');
      // Results only count while this is still the newest switch in the same crew.
      const h = hub, port = hubAt, ctl = shareCtl = new AbortController(), mine = share = { mode: 'off', busy: true, error: '' }, live = () => share === mine && hub === h && !ctl.signal.aborted; let next = { mode: 'off' }; push();
      try {
        tunnel?.stop(); tunnel = null;
        await new Promise(r => { for (const c of h.wss.clients) c.terminate(); h.server.close(r); h.server.closeAllConnections(); }); if (!live()) return;
        const listen = (p, host) => new Promise((ok, no) => { const bad = e => { h.server.off('listening', good); no(e); }, good = () => { h.server.off('error', bad); ok(); }; h.server.once('error', bad); h.server.once('listening', good); h.server.listen(p, host); });
        await listen(port, a.mode === 'lan' ? '0.0.0.0' : '127.0.0.1');
        if (a.mode === 'lan') { const urls = lanUrls(port); if (!urls.length) throw new Error('This computer is not on a network.'); next = { mode: 'lan', urls }; }
        else if (a.mode === 'web') { const t = await openTunnel(port, () => { if (tunnel === t) { tunnel = null; share = { mode: 'off', error: 'The internet link closed. Open it again and send the new invite.' }; push(); } }, dir, ctl.signal); if (!live()) return t.stop(); tunnel = t; next = { mode: 'web', urls: [t.url] }; }
      } catch (e) { next = { mode: 'off', error: e.message }; } finally { if (live()) share = { ...next, busy: false }; push(); }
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
    'lead.ask': async a => { if (!runner) throw new Error('Open a crew first.'); const paused = link.state?.room.paused; await link.call('msg.send', { text: a.text, to: 'lead' }); if (!runner.mine().some(x => x.role === 'lead')) throw new Error('Sent, but your crew has no Lead that is switched on.'); runner.askLead(); if (paused) throw new Error('Sent. Your Lead answers when you resume the crew.'); },
    'agent.stop': a => runner?.stopAgent(a.id),
    'live.refresh': async () => {
      const id = link?.state?.room.universeId; if (!/^\d+$/.test(id || '') || id === '0') throw new Error('Save your place to Roblox first, then its numbers show up here.');
      const r = await fetch(`https://games.roblox.com/v1/games?universeIds=${id}`, { signal: AbortSignal.timeout(10000) }); const g = r.ok && (await r.json()).data?.[0]; if (!g) throw new Error('Roblox has no public numbers for this game yet.');
      live = { name: g.name, playing: g.playing, visits: g.visits, favorites: g.favoritedCount, ts: Date.now() }; push();
    },
    'hub': a => { if (!link) throw new Error('Open a crew first.'); if (/^(change\.(add|undone)|task\.(claim|finish|fail|ask)|lock\.|agent\.status)/.test(a.op)) throw new Error('Not available here.'); return link.call(a.op, a.args); },
  };

  // ---- local server: this computer only ----
  const okHost = q => { const h = q.headers.host || ''; return h === `127.0.0.1:${localPort}` || h === `localhost:${localPort}`; };
  const server = http.createServer((q, r) => {
    const send = (code, body, type = 'text/plain; charset=utf-8') => { r.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://*.rbxcdn.com; frame-ancestors 'none'" }); r.end(body); };
    if (!okHost(q)) return send(403, 'Wrong address');
    const p = q.url.split('?')[0];
    if (p === '/mcp') { const parts = []; let n = 0; q.on('data', d => { n += d.length; if (n > 8e6) q.destroy(); else parts.push(d); }); q.on('end', async () => { try { const o = await handleMcp(q, Buffer.concat(parts).toString('utf8'), t => runner?.boxes.get(t)); send(o.status, o.body ? JSON.stringify(o.body) : '', 'application/json'); } catch (e) { send(500, JSON.stringify({ error: e.message }), 'application/json'); } }); return; }
    const f = path.join(ROOT, 'public', path.basename(p === '/' ? 'index.html' : p)); fs.readFile(f, (e, d) => e ? send(404, 'Not found') : send(200, d, TYPES[path.extname(f)] || 'application/octet-stream'));
  });
  const wss = new WebSocketServer({ server, path: '/ui', maxPayload: 1e6, verifyClient: ({ origin, req }) => okHost(req) && origin === `http://${req.headers.host}` });
  wss.on('error', () => {}); // ws repeats the server's errors here; without a listener a busy port crashes before the check below sees it
  // Other programs on this computer can fake headers, so the window also proves it was opened by Crewbench.
  wss.on('connection', ws => { ws.on('error', () => {}); const late = setTimeout(() => ws.close(4001), 5000); ws.once('message', raw => { clearTimeout(late); let m; try { m = JSON.parse(raw); } catch { /* refused below */ } if (typeof m?.token === 'string' && same(m.token, cfg.uiToken)) open(ws); else ws.close(4001); }); });
  const open = ws => {
    uis.add(ws); ws.on('close', () => uis.delete(ws)); ws.on('error', () => {});
    ws.send(JSON.stringify({ ev: 'local', val: view() })); if (link?.state) ws.send(JSON.stringify({ ev: 'room-event', m: { ev: 'hello', state: link.state } }));
    ws.on('message', async raw => { let m; try { m = JSON.parse(raw); } catch { return; } let o; try { if (!Object.hasOwn(acts, m.act)) throw new Error('Unknown action.'); o = { re: m.id, ok: true, data: await acts[m.act](m.args || {}) ?? null }; } catch (e) { o = { re: m.id, ok: false, error: e.message }; } if (ws.readyState === 1) ws.send(JSON.stringify(o)); push(); });
  };
  await new Promise((ok, no) => { server.once('error', no); server.listen(port, '127.0.0.1', ok); }); localPort = server.address().port; save();
  stats.start(); if (useStudio) studio.start(); await go(cfg.current).catch(e => { console.error('[crew]', e.message); return go(null); }); checkEngine().catch(e => console.error('[engine]', e.message));
  return { url: `http://127.0.0.1:${localPort}`, window: `http://127.0.0.1:${localPort}/#${cfg.uiToken}`, acts, view, get link() { return link; }, get hub() { return hub; }, get runner() { return runner; }, studio, cfg, close: async () => { await leave(); stats.stop(); studio.stop(); for (const w of uis) w.terminate(); server.closeAllConnections(); await new Promise(r => server.close(r)); } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.CREWBENCH_PORT) || 4700;
  const show = url => { if (process.env.CREWBENCH_NO_OPEN) return; const [c, a] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]]; spawn(c, a, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); };
  try {
    const app = await startApp({ port, hubPort: Number(process.env.CREWBENCH_HUB_PORT) || 4701, dir: process.env.CREWBENCH_DATA || undefined, useStudio: !process.env.CREWBENCH_NO_STUDIO });
    console.log(`\n  Crewbench is running. If no window opens, go to\n  ${app.window}\n  Keep this window open. Press Ctrl+C to stop.\n`); show(app.window);
    let bye = false; for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, async () => { if (bye) process.exit(); bye = true; await app.close(); process.exit(); });
  } catch (e) { if (e.code !== 'EADDRINUSE') throw e; const c = readJson(path.join(process.env.CREWBENCH_DATA || path.join(ROOT, 'data'), 'config.json'), {}), url = `http://127.0.0.1:${port}/#${c.uiToken || ''}`; console.log(`\n  Crewbench is already running at\n  ${url}\n`); show(url); }
}
