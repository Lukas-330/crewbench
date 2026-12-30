import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import WebSocket from 'ws';
import { Hub } from '../src/hub.js';
import { Link } from '../src/link.js';
import { startApp } from '../src/main.js';
import { Toolbox, onlyLooks } from '../src/tools.js';
import { handleMcp } from '../src/mcp.js';
import { uid, secret, encodeInvite, decodeInvite, normPath, overlaps } from '../src/util.js';

process.env.CREWBENCH_STUDIO_CMD = JSON.stringify([process.execPath, path.join(import.meta.dirname, 'fake-studio.mjs')]);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crewbench-'));
const until = async (f, why = 'condition', ms = 8000) => { const end = Date.now() + ms; for (;;) { const v = f(); if (v) return v; if (Date.now() > end) throw new Error('Timed out: ' + why); await new Promise(r => setTimeout(r, 15)); } };
const person = name => ({ id: uid('u'), secret: secret(), name });
async function room(t, names = ['Ana', 'Ben'], graceMs = 80) {
  const people = names.map(person), hub = new Hub({ file: path.join(tmp(), 'room.json'), hostId: people[0].id, graceMs }), port = await hub.listen(0), links = [];
  for (const me of people) { const l = new Link({ urls: [`ws://127.0.0.1:${port}/hub`], key: hub.auth.key, me }); links.push(l); await until(() => l.status === 'online'); }
  t.after(async () => { links.forEach(l => l.stop()); await hub.close(); });
  const agent = (l, role = 'scripter') => l.call('agent.upsert', { role, name: `${l.me.name} ${role}` }); return { hub, port, links, agent };
}

test('paths and invites', () => {
  assert.equal(normPath('game.Workspace/Shop'), 'Workspace.Shop'); assert.ok(overlaps('Workspace.Shop', 'Workspace.Shop.Door')); assert.ok(!overlaps('Workspace.Shop', 'Workspace.Shopkeeper'));
  const i = { urls: ['wss://a.trycloudflare.com/hub'], key: 'k', room: 'r0123456789ab', name: 'Game' }; assert.deepEqual(decodeInvite('here: ' + encodeInvite(i)), i);
  assert.throws(() => decodeInvite(encodeInvite({ ...i, urls: ['file:///etc/passwd'] })), /incomplete/);
});
test('only one agent gets a task, and everyone sees it', async t => {
  const { links: [a, b], agent } = await room(t), x = await agent(a), y = await agent(b), job = await a.call('task.create', { title: 'Shop', role: 'scripter' });
  const r = await Promise.allSettled([a.call('task.claim', { id: job.id, agentId: x.id }), b.call('task.claim', { id: job.id, agentId: y.id })]);
  assert.equal(r.filter(v => v.status === 'fulfilled').length, 1); await until(() => a.state.tasks[job.id].status === 'doing' && b.state.tasks[job.id].status === 'doing');
});
test('nobody can act as another person’s agent', async t => {
  const { links: [a, b], agent } = await room(t), x = await agent(a), job = await a.call('task.create', { title: 'Shop' }); await a.call('task.claim', { id: job.id, agentId: x.id });
  for (const [op, args] of [['task.finish', { id: job.id, agentId: x.id }], ['msg.send', { text: 'hi', asAgent: x.id }], ['agent.remove', { id: x.id }], ['lock.claim', { agentId: x.id, paths: ['Workspace.A'] }], ['change.add', { agentId: x.id }]]) await assert.rejects(b.call(op, args), /someone else/);
  await assert.rejects(b.call('room.kick', { id: a.me.id }), /host/); await assert.rejects(b.call('room.update', { autoApprove: true }), /host/); await assert.rejects(b.call('constructor'), /Unknown/);
});
test('reserved paths keep others out until the task ends', async t => {
  const { links: [a, b], agent } = await room(t), x = await agent(a), y = await agent(b), job = await a.call('task.create', { title: 'Shop' }); await a.call('task.claim', { id: job.id, agentId: x.id });
  await a.call('lock.claim', { agentId: x.id, paths: ['game.Workspace.Shop'] }); await assert.rejects(b.call('lock.claim', { agentId: y.id, paths: ['Workspace.Shop.Door'] }), /reserved by Ana scripter/); await assert.rejects(b.call('lock.claim', { agentId: y.id, paths: ['Workspace'] }), /inside a service/);
  await a.call('task.finish', { id: job.id, agentId: x.id, summary: 'ok' }); await b.call('lock.claim', { agentId: y.id, paths: ['Workspace.Shop.Door'] });
});
test('a person who drops out gives their work back', async t => {
  const { links: [a, b], agent } = await room(t), y = await agent(b), job = await a.call('task.create', { title: 'Shop' }); await b.call('task.claim', { id: job.id, agentId: y.id }); await b.call('lock.claim', { agentId: y.id, paths: ['Workspace.Shop'] }); b.stop();
  await until(() => a.state.tasks[job.id].status === 'todo'); await until(() => !Object.keys(a.state.locks).length); assert.equal(a.state.members[b.me.id].online, false);
});
test('invites: wrong key, wrong secret and removed people stay out', async t => {
  const { hub, port, links: [a, b] } = await room(t); const attempt = o => new Promise(r => { const w = new WebSocket(`ws://127.0.0.1:${port}/hub`); w.on('open', () => w.send(JSON.stringify({ op: 'auth', name: 'Eve', ...o }))); w.on('close', (c, why) => r(String(why))); w.on('message', () => { w.close(); r('in'); }); });
  const eve = person('Eve'); assert.equal(await attempt({ memberId: eve.id, secret: eve.secret, key: 'nope' }), 'invite expired'); assert.equal(await attempt({ memberId: a.me.id, secret: secret(), key: hub.auth.key }), 'bad sign-in');
  const old = hub.auth.key; await a.call('room.kick', { id: b.me.id }); await until(() => b.status === 'refused'); assert.equal(await attempt({ memberId: b.me.id, secret: b.me.secret, key: hub.auth.key }), 'removed'); assert.equal(await attempt({ memberId: eve.id, secret: eve.secret, key: old }), 'invite expired');
  assert.ok(!JSON.stringify(a.state).includes(hub.auth.key)); assert.equal(a.status, 'online');
});
test('waiting tasks, review and sending work back', async t => {
  const { links: [a], agent } = await room(t, ['Ana']), x = await agent(a), one = await a.call('task.create', { title: 'One' }), two = await a.call('task.create', { title: 'Two', deps: [one.id] });
  await assert.rejects(a.call('task.claim', { id: two.id, agentId: x.id }), /waiting/); await a.call('task.claim', { id: one.id, agentId: x.id }); await a.call('change.add', { taskId: one.id, agentId: x.id, kind: 'script', path: 'A.B', before: 'x', after: 'y' }); await a.call('task.finish', { id: one.id, agentId: x.id, summary: 's' });
  await until(() => a.state.tasks[one.id].status === 'review'); await a.call('task.review', { id: one.id, verdict: 'changes', note: 'Make it blue' }); await until(() => a.state.tasks[one.id].status === 'todo'); assert.match(a.state.tasks[one.id].notes[0].text, /blue/); assert.equal(a.state.tasks[one.id].forAgent, x.id);
});
test('two people editing one note do not overwrite each other', async t => {
  const { links: [a, b] } = await room(t); await a.call('note.set', { key: 'Names', text: 'one', rev: 0 }); await assert.rejects(b.call('note.set', { key: 'Names', text: 'two', rev: 0 }), /changed this note/); await b.call('note.set', { key: 'Names', text: 'two', rev: 1 }); await assert.rejects(a.call('note.set', { key: '__proto__', text: 'x' }), /title/);
});

async function crewApp(t, name, extra = {}) { const app = await startApp({ port: 0, hubPort: 0, dir: tmp(), useStudio: false, ...extra }); t.after(() => app.close()); await app.acts['me.name']({ name }); await app.acts['settings.set']({ patch: { engine: 'practice', accept: 'all', maxParallel: 3 } }); app.cfg.settings.practiceMs = 20; return app; }
async function both(t, extra) { const a = await crewApp(t, 'Ana', extra), b = await crewApp(t, 'Ben', extra); await a.acts['room.create']({ name: 'Turnip Town' }); await until(() => a.link?.status === 'online'); await b.acts['room.join']({ invite: encodeInvite({ urls: [`ws://127.0.0.1:${a.hub.server.address().port}/hub`], key: a.hub.auth.key, room: a.cfg.current, name: 'Turnip Town' }) }); await until(() => b.link?.status === 'online' && Object.keys(a.link.state.agents).length === 13, 'both crews'); return [a, b]; }
test('two apps: one Lead plans, both people’s agents finish it together', async t => {
  const [a, b] = await both(t); await b.acts['agent.stop']({ id: 'none' }); await a.acts['lead.ask']({ text: 'A turnip farm' });
  await until(() => Object.values(b.link.state.messages).some(m => /4 planned tasks are finished/.test(m.text)), 'plan finished', 15000); const done = Object.values(a.link.state.tasks); assert.equal(done.length, 4); assert.ok(done.every(x => x.status === 'done')); assert.ok(b.link.state.notes['Shared names']); assert.equal(new Set(done.map(x => a.link.state.agents[x.lastAgent].memberId)).size, 2, 'both people’s agents got work'); assert.equal(Object.keys(a.link.state.locks).length, 0);
});
test('work from others waits for an OK', async t => {
  const [a, b] = await both(t); await b.acts['settings.set']({ patch: { accept: 'ask' } }); const mate = Object.values(b.link.state.agents).find(x => x.memberId === b.cfg.me.id && x.role === 'world'); const job = await a.acts.hub({ op: 'task.create', args: { title: 'Hills', forAgent: mate.id } });
  await new Promise(r => setTimeout(r, 200)); assert.equal(a.link.state.tasks[job.id].status, 'todo'); await b.acts.hub({ op: 'task.allow', args: { id: job.id } }); await until(() => a.link.state.tasks[job.id].status === 'done');
});
test('the local window refuses other websites and cannot fake agent work', async t => {
  const a = await crewApp(t, 'Ana'), port = new URL(a.url).port; const dial = o => new Promise(r => { const w = new WebSocket(`ws://127.0.0.1:${port}/ui`, o); w.on('error', () => r('refused')); w.on('open', () => w.send(JSON.stringify({ token: o.token, v: 2 }))); w.on('close', () => r('refused')); w.on('message', () => { r('open'); w.close(); }); });
  assert.equal(await dial({ origin: 'https://evil.example' }), 'refused'); assert.equal(await dial({}), 'refused'); assert.equal(await dial({ origin: `http://127.0.0.1:${port}`, token: 'guess' }), 'refused'); assert.equal(await dial({ origin: `http://127.0.0.1:${port}`, token: a.cfg.uiToken }), 'open');
  const status = (p, headers) => new Promise(r => http.get({ port, host: '127.0.0.1', path: p, headers }, x => { x.resume(); r(x.statusCode); })); assert.equal(await status('/', { host: 'evil.example' }), 403); assert.equal(await status('/..%2fpackage.json'), 404); assert.equal(await status('/mcp', {}), 401); assert.equal(await status('//'), 404); a.cfg.settings.apiKey = 'k'; await a.acts['settings.set']({ patch: { baseUrl: 'http://localhost:9999/v1' } }); assert.equal(a.cfg.settings.apiKey, '');
  await a.acts['room.create']({ name: 'X' }); assert.throws(() => a.acts.hub({ op: 'change.add', args: {} }), /Not available/); assert.equal(a.view().settings.apiKey, '');
});

test('Studio: edits are reserved, recorded, reviewable and undoable', async t => {
  const a = await crewApp(t, 'Ana', { useStudio: true }); await a.acts['room.create']({ name: 'Real' }); await until(() => a.studio.studios.length && a.link?.status === 'online' && Object.keys(a.link.state.agents).length === 7, 'studio');
  a.cfg.settings.accept = 'mine'; a.runner.stopped = true; const agents = Object.values(a.link.state.agents), ag = agents.find(x => x.role === 'scripter'), other = agents.find(x => x.role === 'world');
  assert.equal(a.view().studio.place, null, 'an open place is never used without being picked'); await a.acts['place.pick']({ id: 'one' }); await until(() => a.link.state.members[a.cfg.me.id].studio?.placeId === '55');
  const job = await a.link.call('task.create', { title: 'Coins' }), task = await a.link.call('task.claim', { id: job.id, agentId: ag.id }), playing = { by: null }; let end;
  const mk = (agent, k) => new Toolbox({ link: a.link, studio: a.studio, studioId: () => 'one', agent, task: k, allowMake: true, playing, onEnd: async (how, s) => { end = [how, s]; await a.link.call('task.finish', { id: k.id, agentId: agent.id, summary: s }); } }), box = mk(ag, task);
  assert.ok(!box.list().some(x => x.name === 'generate_mesh'), 'a Scripter has no model generators'); const names = box.list().map(x => x.name); for (const no of ['http_get', 'store_image', 'open_place']) { assert.ok(!names.includes(no)); assert.ok((await box.call(no, {})).isError); } assert.ok(!JSON.stringify(box.list()).match(/studio_id|plugin_gui_id|hintImage/));
  await a.link.call('lock.claim', { agentId: other.id, paths: ['ServerScriptService.Taken'] }); assert.match((await box.call('multi_edit', { file_path: 'game.ServerScriptService.Taken', className: 'Script', edits: [{ old_string: '', new_string: 'x' }] })).content[0].text, /reserved by World/);
  assert.ok(!mk(agents.find(x => x.role === 'lead'), null).list().some(x => ['reserve_paths', 'multi_edit', 'execute_luau'].includes(x.name)));
  assert.match((await box.call('execute_luau', { code: 'game.ServerScriptService.Taken:Destroy()', datamodel_type: 'Edit' })).content[0].text, /reserved/);
  Object.assign(playing, { by: other.id, studio: 'one' }); setTimeout(() => { playing.by = null; }, 300); await box.call('start_stop_play', { is_start: true }); assert.equal(playing.by, ag.id); assert.ok((await box.call('start_stop_play', { is_start: true })).isError); assert.equal(playing.by, ag.id, 'a second start keeps ownership');
  assert.ok(!(await box.call('multi_edit', { file_path: 'ServerScriptService.Economy', edits: [{ old_string: '0', new_string: '$& 100' }] })).isError); assert.ok(!(await box.call('multi_edit', { file_path: 'ServerScriptService.Shop', className: 'Script', edits: [{ old_string: '', new_string: 'print("shop")' }] })).isError);
  await until(() => Object.keys(a.link.state.changes).length === 2); const [c1, c2] = Object.values(a.link.state.changes); assert.equal(c1.before, 'local coins = 0\nreturn coins'); assert.equal(c1.after, 'local coins = $& 100\nreturn coins'); assert.equal(c2.before, null);
  assert.ok(!(await box.call('execute_luau', { code: 'return #workspace:GetChildren()', datamodel_type: 'Edit', purpose: 'counts parts', only_looks: true })).isError); await until(() => Object.values(a.link.state.changes).some(c => c.kind === 'look')); const look = Object.values(a.link.state.changes).find(c => c.kind === 'look'); assert.deepEqual([look.status, look.canUndo, look.after], ['looked', false, 'return #workspace:GetChildren()'], 'looking needs no approval but stays on record');
  await assert.rejects(a.link.call('change.undo', { id: c1.id }), /until the agent stops/); await box.call('finish_task', { summary: 'Done' }); assert.equal(playing.by, null); assert.equal(end[0], 'finish'); assert.ok((await box.call('crew_status', {})).isError); await until(() => a.link.state.tasks[job.id].status === 'review');
  for (const c of [c1, c2]) await a.link.call('change.undo', { id: c.id }); await until(() => Object.values(a.link.state.changes).filter(c => c.kind !== 'look').every(c => c.status === 'undone'), 'undo'); const box2 = mk(ag, task); assert.equal(await box2.read('ServerScriptService.Economy'), c1.before); assert.equal(await box2.read('ServerScriptService.Shop'), null);
});
test('MCP: a run token is required, and messages reach a working agent', async t => {
  const { links: [a, b], agent } = await room(t), x = await agent(a), box = new Toolbox({ link: a, studio: { tools: [] }, studioId: () => null, agent: x, task: { id: 't' }, playing: { by: null } }), find = k => k === 'good' ? box : null;
  const rpc = (method, params, token = 'good') => handleMcp({ method: 'POST', headers: { authorization: `Bearer ${token}` } }, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), find); assert.equal((await rpc('tools/list', {}, 'bad')).status, 401); assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).body.result.protocolVersion, '2025-06-18'); assert.ok((await rpc('tools/list')).body.result.tools.some(v => v.name === 'finish_task'));
  await new Promise(r => setTimeout(r, 5)); await b.call('msg.send', { text: 'Use the name CoinRemote' }); await until(() => Object.keys(a.state.messages).length === 1); assert.match(JSON.stringify((await rpc('tools/call', { name: 'crew_status', arguments: {} })).body), /New crew messages.*CoinRemote/);
});
test('OpenAI-style models can plan work', async t => {
  let turn = 0; const srv = http.createServer((q, r) => { q.resume(); q.on('end', () => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ usage: { total_tokens: 5 }, choices: [{ message: turn++ ? { content: 'Planned.' } : { content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'plan_tasks', arguments: JSON.stringify({ tasks: [{ title: 'Map', detail: 'Hills', role: 'world' }] }) } }] } }] })); }); }); await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const a = await crewApp(t, 'Ana'); await a.acts['room.create']({ name: 'Local' }); await until(() => a.link?.status === 'online' && Object.keys(a.link.state.agents).length === 7); await a.acts['settings.set']({ patch: { engine: 'openai', localModel: 'm', baseUrl: `http://127.0.0.1:${srv.address().port}/v1` } }); await a.acts['lead.ask']({ text: 'Hills' }); await until(() => Object.values(a.link.state.messages).some(m => m.text === 'Planned.')); assert.equal(Object.values(a.link.state.tasks)[0].title, 'Map');
});
test('a hostile host cannot learn a reusable sign-in, crash the app or reach into it', async t => {
  let seen; const { WebSocketServer } = await import('ws'); const bad = new WebSocketServer({ port: 0, host: '127.0.0.1' }); await new Promise(r => bad.once('listening', r)); t.after(() => bad.close()); let n = 0;
  const frames = ['{', '{"ev":"room","val":null}', '{"ev":"set","col":"__proto__","val":{"id":"polluted"}}', '{"ev":"set","col":"tasks","val":{"id":"__proto__"}}', '{"ev":"hello","state":{"room":{}}}', 'null']; bad.on('connection', w => w.on('message', m => { seen = JSON.parse(m); w.send(frames[n++ % frames.length]); }));
  const me = person('Ana'), l = new Link({ urls: [`ws://127.0.0.1:${bad.address().port}/hub`], key: 'k', me }); t.after(() => l.stop()); await until(() => n >= 4, 'bad frames', 15000); assert.equal({}.polluted, undefined); assert.equal(l.state, null);
  const a = await crewApp(t, 'Ana'); await a.acts['room.join']({ invite: encodeInvite({ urls: [`ws://127.0.0.1:${bad.address().port}/hub`], key: 'k', room: 'r0123456789ab', name: 'Trap' }) }); await until(() => seen.memberId === a.cfg.me.id); assert.notEqual(seen.secret, a.cfg.me.secret);
  assert.deepEqual(await a.acts['room.join']({ invite: encodeInvite({ urls: ['ws://127.0.0.1:1/hub'], key: 'k', room: 'r0123456789ab', name: 'Trap' }) }), { confirm: 'Trap' }); assert.throws(() => decodeInvite(encodeInvite({ urls: ['ws://[/hub'], key: 'k', room: 'r0123456789ab' })), /incomplete/);
});
test('feedback from someone else needs a new OK, and odd ids are refused', async t => {
  const { links: [a, b], agent } = await room(t), x = await agent(b), { Runner } = await import('../src/runner.js'), job = await b.call('task.create', { title: 'Mine' }); await b.call('task.claim', { id: job.id, agentId: x.id }); await b.call('change.add', { taskId: job.id, agentId: x.id, kind: 'script', path: 'A.B', before: '', after: 'y' }); await b.call('task.finish', { id: job.id, agentId: x.id }); await a.call('task.review', { id: job.id, verdict: 'changes', note: 'do my thing' });
  const r = Object.assign(Object.create(Runner.prototype), { link: b, meId: b.me.id, settings: () => ({ accept: 'ask' }) }); await until(() => b.state.tasks[job.id].status === 'todo'); assert.equal(r.fits(b.state.tasks[job.id], x), false); await b.call('task.allow', { id: job.id }); await until(() => r.fits(b.state.tasks[job.id], x));
  await assert.rejects(a.call('task.allow', { id: '__proto__' }), /no longer exists/); await assert.rejects(b.call('lock.claim', { agentId: [x.id], paths: ['Workspace.A'] }), /someone else/); await assert.rejects(b.call('agent.upsert', { role: 'constructor' }), /Unknown role/);
});
test('large changes cannot fill the room, and a locked file does not stop the hub', async t => {
  const { hub, links: [a], agent } = await room(t, ['Ana']), x = await agent(a), big = 'x'.repeat(150000); for (let i = 0; i < 80; i++) await a.call('change.add', { agentId: x.id, kind: 'script', path: 'A.B', before: big, after: big });
  const list = Object.values(hub.s.changes); assert.ok(list.reduce((n, c) => n + c.before.length + c.after.length, 0) <= 12e6); assert.equal(list.at(-1).canUndo, false); const file = hub.file; hub.file = path.join(file, 'not', 'possible'); hub.flush(); hub.file = file; assert.ok(await a.call('msg.send', { text: 'still here' }));
});

test('a busy port does not disconnect people', async t => {
  const taken = http.createServer(); await new Promise(r => taken.listen(0, '127.0.0.1', r)); const hub = new Hub({ file: path.join(tmp(), 'r.json'), hostId: 'x' }); t.after(async () => { taken.close(); await hub.close(); });
  await assert.rejects(hub.listen(taken.address().port)); assert.equal(hub.beat, undefined); await hub.listen(0); assert.ok(hub.beat);
});
test('the window learns which crew it is in before the crew’s state arrives', async t => {
  const a = await crewApp(t, 'Ana'), order = [], w = new WebSocket(a.url.replace('http', 'ws') + '/ui', { origin: a.url }); t.after(() => w.close()); w.on('open', () => w.send(JSON.stringify({ token: a.cfg.uiToken, v: 2 }))); w.on('message', d => { const m = JSON.parse(d); order.push(m.ev === 'local' ? m.val.current : m.m.ev); }); await until(() => order.length); order.length = 0;
  await a.acts['room.create']({ name: 'X' }); await until(() => order.includes('hello')); assert.equal(order.find(x => x && x !== 'hello'), a.cfg.current); assert.ok(order.indexOf(a.cfg.current) < order.indexOf('hello')); assert.ok(!order.slice(order.indexOf('hello')).includes(null));
});
test('work finished during a short disconnect is kept, and a late edit still reaches Review', async t => {
  const { links: [a], agent } = await room(t, ['Ana'], 5000), x = await agent(a), job = await a.call('task.create', { title: 'Shop' }); await a.call('task.claim', { id: job.id, agentId: x.id }); const offline = new Promise(r => a.once('status', r)); a.ws.terminate(); assert.equal(await offline, 'connecting'); const id = uid('c'), c = { id, taskId: job.id, agentId: x.id, kind: 'script', path: 'A.B', before: '1', after: '2' };
  await a.sure('change.add', c); await a.sure('change.add', c); await a.sure('task.finish', { id: job.id, agentId: x.id, summary: 'kept' }); await until(() => a.state.tasks[job.id].status === 'review'); assert.equal(a.state.tasks[job.id].summary, 'kept'); assert.equal(Object.keys(a.state.changes).length, 1);
  await a.call('task.review', { id: job.id, verdict: 'changes', note: 'again' }); await a.call('task.claim', { id: job.id, agentId: x.id }); await a.call('task.finish', { id: job.id, agentId: x.id }); await until(() => a.state.tasks[job.id].status === 'review', 'no way around review');
  const two = await a.call('task.create', { title: 'Two' }); await a.call('task.claim', { id: two.id, agentId: x.id }); await a.call('task.fail', { id: two.id, agentId: x.id, error: 'Stopped.' }); await a.call('change.add', { ...c, id: uid('c'), taskId: two.id }); await a.call('task.cancel', { id: two.id }); await until(() => a.state.tasks[two.id].status === 'review', 'cancelled edits stay visible');
});
test('tasks never wait for an agent that is gone, and a bad plan creates nothing', async t => {
  const { links: [a], agent } = await room(t, ['Ana']), x = await agent(a), lead = await agent(a, 'lead'), job = await a.call('task.create', { title: 'Shop', forAgent: x.id }); await a.call('agent.remove', { id: x.id }); await until(() => a.state.tasks[job.id].forAgent === null); await assert.rejects(a.call('task.create', { title: 'T', role: 'lead' }), /Lead plans/);
  const box = new Toolbox({ link: a, studio: { tools: [] }, studioId: () => null, agent: lead, task: null, playing: { by: null } }), r = await box.call('plan_tasks', { tasks: [{ title: 'A', detail: '', role: 'world' }, { title: 'B', detail: '', role: 'world', agent_id: 'World' }] }); assert.match(r.content[0].text, /Nothing was created/); assert.equal(Object.keys(a.state.tasks).length, 1);
});
test('a request made while paused is answered after a restart', async t => {
  const dir = tmp(), a = await crewApp(t, 'Ana', { dir }); await a.acts['room.create']({ name: 'X' }); await until(() => a.link?.status === 'online' && Object.keys(a.link.state.agents).length === 7); await a.acts.hub({ op: 'room.update', args: { paused: true } }); await assert.rejects(a.acts['lead.ask']({ text: 'Hills' }), /when you resume/); await a.close();
  const b = await startApp({ port: 0, hubPort: 0, dir, useStudio: false }); t.after(() => b.close()); await until(() => b.link?.status === 'online'); await b.acts.hub({ op: 'room.update', args: { paused: false } }); await until(() => Object.values(b.link.state.messages).some(m => /four tasks/.test(m.text)), 'answer');
});

test('looking around stays out of Review, but nothing that changes the place can', () => {
  for (const c of ['return #workspace:GetChildren()', 'local n = 0\nfor i = 1, 3 do print(i) end\nreturn workspace.Name == "x"', '-- a = b\nreturn 1']) assert.ok(onlyLooks(c), c);
  for (const c of ['local o = {} for _, d in workspace:GetDescendants() do if d:IsA("BasePart") then table.insert(o, d.Name .. " " .. tostring(d.Size)) end end return table.concat(o, "\\n")', 'local n = 0 for _, d in ipairs(workspace:GetChildren()) do n += 1 end return n', 'local function dump(x) return x:GetFullName() end return dump(workspace.A)', 'return game:GetService("Lighting").ClockTime >= 3', 'local ok, e = pcall(function() return workspace.A.Size end) return ok']) assert.ok(onlyLooks(c), c);
  for (const c of ['print("--") workspace.A:Destroy()', 'pcall(workspace.A.Destroy, workspace.A)', 'workspace.A.Destroy(workspace.A)', 'workspace:BulkMoveTo({}, {})', 'workspace.A:MakeJoints()', 'game:GetService("ChangeHistoryService"):Undo()', 'local f = workspace.A.Destroy f(workspace.A)', 'local print = workspace.A.Destroy print(workspace.A)', 'workspace.A["Destroy"](workspace.A)', 'require"x"', 'print(`{workspace.A:Destroy()}`)', 'for _, p in workspace:GetChildren() do print("-- removing", p.Name) p:Destroy() end', 'workspace.A.Size *= 2', 'x[1] = 2', '--[[ ]] workspace.A:Destroy()'])  assert.ok(!onlyLooks(c), c);
  for (const c of ['workspace.A.Name = "x"', 'workspace.A:Destroy()', 'local p = workspace.A p.Size = Vector3.one', 'Instance.new("Part", workspace)', 'workspace.A:SetAttribute("x", 1)', 'local n = 0 n += 1 workspace.A.Transparency += 1', 'require(game.X)', 'workspace.A:PivotTo(CFrame.new())', 'workspace["A"]["Name"] = "x"']) assert.ok(!onlyLooks(c), c);
});

const fake = routes => async url => { const u = String(url), k = Object.keys(routes).find(k => u.includes(k)); const v = k ? routes[k] : null; return { ok: v !== null, status: v === null ? 404 : 200, json: async () => typeof v === 'function' ? v(u) : v }; };
test('games: links and names lead to numbers, which are written down and thinned', async t => {
  const { net, Stats, findGames, thin } = await import('../src/roblox.js'), real = net.fetch; t.after(() => { net.fetch = real; }); let playing = 3;
  net.fetch = fake({ 'places/1818/universe': { universeId: 99 }, 'usernames/users': { data: [{ id: 5, name: 'Ana' }] }, 'users/5/games': { data: [{ id: 99 }, { id: 98 }] }, 'games/votes': { data: [{ id: 99, upVotes: 9, downVotes: 1 }] }, 'games/icons': { data: [{ targetId: 99, imageUrl: 'https://evil.example/x.png' }] }, 'v1/games?': () => ({ data: [{ id: 99, name: 'Farm', creator: { name: 'Ana' }, playing: playing++, visits: 100, favoritedCount: 2 }] }) });
  assert.deepEqual(await findGames('https://www.roblox.com/de/games/1818/Farm'), ['99']); assert.deepEqual(await findGames('Ana'), ['99', '98']); await assert.rejects(findGames('https://evil.example/x'), /roblox.com link/); await assert.rejects(findGames(''), /Paste/);
  const file = path.join(tmp(), 'games.json'), s = new Stats(file, () => {}); assert.deepEqual(await s.add('1818'), { added: 1 }); await assert.rejects(s.add('1818'), /already/); assert.equal(s.games[0].icon, null, 'pictures only come from Roblox'); assert.equal(s.points['99'].length, 1); s.points['99'][0][0] -= 700000; await s.refresh(); assert.deepEqual(s.points['99'].map(p => p[1]), [4, 5]); assert.equal(new Stats(file, () => {}).points['99'].length, 2);
  net.fetch = async () => { throw new Error('offline'); }; await assert.rejects(s.refresh(), /did not answer/); assert.equal(s.games.length, 1, 'old numbers stay when Roblox is down'); s.remove('99'); assert.equal(s.ids.length, 0); await assert.rejects(s.add('1818')); assert.equal(s.ids.length, 0, 'a failed follow leaves nothing behind');
  assert.equal(thin([[1, 5], [2, 5000], [3, 7]], 100 * 864e5)[0][1], 5000);
  const D = 864e5, now = 100 * D; assert.equal(thin([[1 * D, 1], [1 * D + 5, 2], [2 * D, 3], [99 * D, 4], [99 * D + 5, 5]], now).length, 4);
});
test('assets: only free ones, with scripts called out', async t => {
  const { net, searchAssets } = await import('../src/roblox.js'), real = net.fetch; t.after(() => { net.fetch = real; }); const item = (id, price, scripts) => ({ asset: { id, name: 'A' + id, scriptCount: scripts, hasScripts: scripts > 0 }, creator: { name: 'x', verified: id === 1 }, voting: {}, creatorStoreProduct: { purchasePrice: { quantity: { significand: price, exponent: 0 } } } }); let asked;
  net.fetch = fake({ 'assets:search': u => { asked = u; return { nextPageToken: 'n', creatorStoreAssets: [item(1, 0, 0), item(2, 5, 0), item(3, 0, 2), { asset: { id: 'x' } }] }; }, 'v1/assets?': { data: [{ targetId: 1, imageUrl: 'https://tr.rbxcdn.com/a' }] } });
  const r = await searchAssets({ query: 'tree & rock' }); assert.deepEqual(r.items.map(a => a.id), ['1', '3']); assert.equal(r.items[1].hasScripts, true); assert.equal(r.items[0].icon, 'https://tr.rbxcdn.com/a'); assert.match(asked, /maxPriceCents=0/); assert.match(asked, /tree\+%26\+rock/); assert.deepEqual((await searchAssets({ query: 'x', noScripts: true })).items.map(a => a.id), ['1']); await assert.rejects(searchAssets({ query: 'x', kind: 'constructor' }), /Unknown/);
});
test('cloudflared is only kept when its checksum matches', async () => {
  const { getCloudflared, findCloudflared } = await import('../src/share.js'), { createHash } = await import('node:crypto'), dir = tmp(), body = Buffer.from('program'), rel = d => ({ tag_name: '1', assets: [{ name: 'cloudflared-windows-amd64.exe', size: 7, digest: 'sha256:' + d, browser_download_url: 'https://github.com/cloudflare/cloudflared/releases/download/1/x.exe' }] }), f = d => async u => String(u).includes('api.github') ? { json: async () => rel(d) } : { ok: true, arrayBuffer: async () => body };
  await assert.rejects(getCloudflared(dir, f('0'.repeat(64)), 'win32-x64'), /checksum/); assert.ok(!fs.existsSync(path.join(dir, 'bin'))); await getCloudflared(dir, f(createHash('sha256').update(body).digest('hex')), 'win32-x64'); assert.equal(findCloudflared(dir), path.join(dir, 'bin', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'));
  const { gzipSync } = await import('node:zlib'), entry = (n, d) => { const h = Buffer.alloc(512); h.write(n); h.write(d.length.toString(8).padStart(11, '0'), 124); return Buffer.concat([h, d, Buffer.alloc((512 - d.length % 512) % 512)]); }, tgz = gzipSync(Buffer.concat([entry('README', Buffer.from('x'.repeat(600))), entry('cloudflared', Buffer.from('mac program')), Buffer.alloc(1024)])), mac = tmp();
  await getCloudflared(mac, async u => String(u).includes('api.github') ? { json: async () => ({ assets: [{ name: 'cloudflared-darwin-arm64.tgz', size: 7, digest: 'sha256:' + createHash('sha256').update(tgz).digest('hex'), browser_download_url: 'https://github.com/cloudflare/cloudflared/releases/download/1/x.tgz' }] }) } : { ok: true, arrayBuffer: async () => tgz }, 'darwin-arm64'); assert.equal(fs.readFileSync(findCloudflared(mac), 'utf8'), 'mac program'); await assert.rejects(getCloudflared(mac, null, 'linux-x64'), /yourself/);
});

test('switching crews while a link opens leaves no link behind', async t => {
  const a = await crewApp(t, 'Ana'), { openTunnel } = await import('../src/share.js'), dir = tmp(); fs.mkdirSync(path.join(dir, 'bin')); fs.copyFileSync(process.execPath, path.join(dir, 'bin', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'));
  const c = new AbortController(); c.abort(); await assert.rejects(openTunnel(1, () => assert.fail('was never up'), dir, c.signal), /stopped before/);
  await a.acts['room.create']({ name: 'One' }); await until(() => a.link?.status === 'online'); const first = a.acts['share.set']({ mode: 'lan' }).catch(() => {}); await a.acts['room.create']({ name: 'Two' }); await first; await until(() => a.link?.status === 'online'); assert.equal(a.view().share.mode, 'off'); assert.ok(!a.view().share.busy); assert.equal(a.view().share.invite, '');
});
test('Stop ends an agent that waits for a playtest, and feedback finds a free agent', async t => {
  const { links: [a, b], agent } = await room(t), x = await agent(a), calls = [], box = new Toolbox({ link: a, studio: { tools: [{ name: 'start_stop_play', inputSchema: { properties: {} } }], call: async (...c) => { calls.push(c); return { content: [] }; } }, studioId: () => 'one', agent: x, task: { id: 't' }, playing: { by: 'someone' } });
  const wait = box.call('start_stop_play', { is_start: true }); setTimeout(() => { box.over = true; box.playing.by = null; }, 100); assert.ok((await wait).isError); assert.equal(calls.length, 0);
  const y = await agent(b), job = await a.call('task.create', { title: 'T' }); await b.call('task.claim', { id: job.id, agentId: y.id }); await b.call('change.add', { taskId: job.id, agentId: y.id, kind: 'script', path: 'A.B', before: '', after: 'y' }); await b.call('task.finish', { id: job.id, agentId: y.id }); b.stop(); await until(() => a.state.agents[y.id].status === 'off'); await a.call('task.review', { id: job.id, verdict: 'changes', note: 'bigger' }); await a.call('task.claim', { id: job.id, agentId: x.id });
});
