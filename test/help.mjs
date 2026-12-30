// What the tests about lasting crews share.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../src/main.js';
import { Meet } from '../src/meet.js';
import { secret, encodeInvite } from '../src/util.js';
export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crewbench-')), nap = ms => new Promise(r => setTimeout(r, ms)), json = f => JSON.parse(fs.readFileSync(f, 'utf8'));
export const until = async (f, why = 'condition', ms = 9000) => { const end = Date.now() + ms; for (;;) { const v = f(); if (v) return v; if (Date.now() > end) throw new Error('Timed out: ' + why); await nap(15); } };
/** A stand-in for the meeting point, with the same answers as ntfy.sh. */
export async function meetingPoint(t) { const topics = new Map(), srv = http.createServer((q, r) => { const [, topic] = q.url.split('?')[0].split('/'); let b = ''; q.on('data', d => { b += d; }); q.on('end', () => { if (q.method === 'POST') { topics.set(topic, [...(topics.get(topic) || []), b]); r.end('{}'); } else r.end((topics.get(topic) || []).map(m => JSON.stringify({ event: 'message', message: m })).join('\n')); }); }); await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close()); return { base: `http://127.0.0.1:${srv.address().port}`, topics }; }
export async function app(t, name, o = {}) { const a = await startApp({ port: 0, hubPort: 0, dir: tmp(), useStudio: false, ...o }); let open = true; const close = a.close; a.close = async () => { if (open) { open = false; await close(); } }; t.after(() => a.close()); if (name) await a.acts['me.name']({ name }); await a.acts['settings.set']({ patch: { engine: 'practice', accept: 'mine' } }); return a; }
export const online = a => until(() => a.link?.status === 'online' && a.link.state.members[a.view().me.id], 'online');
/** An unpacked download with a data folder in it, as versions up to 1.1 made it. */
export async function oldFolder(t, parent, folder, crews, name = 'rosa') {
  const root = path.join(parent, folder), dir = path.join(root, 'data'); fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(path.join(root, 'package.json'), '{"name":"crewbench"}'); const a = await app(t, name, { dir }); for (const c of crews) { await a.acts['room.create']({ name: c }); await online(a); await a.link.call('note.set', { key: 'Plan', text: `The plan of ${c}` }); await a.link.call('msg.send', { text: 'hello' }); } const id = a.cfg.current, me = a.cfg.me.id; await a.close(); return { root, dir, id, me };
}
/** The host leaves its address for everybody who is away, as the app does after opening. */
export const leave = (a, m, urls = [`ws://127.0.0.1:${a.hub.server.address().port}/hub`]) => Promise.all(a.hub.boxes().map(k => new Meet({ secret: k, room: a.cfg.current, base: m.base }).say(urls)));
export const inviteTo = a => encodeInvite({ urls: [`ws://127.0.0.1:${a.hub.server.address().port}/hub`], key: a.hub.auth.key, room: a.cfg.current, name: 'Builders', v: 3 });
