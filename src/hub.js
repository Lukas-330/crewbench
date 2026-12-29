// The shared room. One person hosts it; everyone's app connects to it over WebSocket.
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { WebSocketServer } from 'ws';
import { uid, secret, sha, same, str, own, readJson, writeJson, normPath, overlaps } from './util.js';
import { ROLES } from './roles.js';

const COLORS = ['#F2B705', '#2F9E8F', '#E4572E', '#4C7BD9', '#B0528F', '#6B9A2F', '#C98A3B', '#6E6BD1'];
const COLS = ['members', 'agents', 'tasks', 'changes', 'messages', 'feed', 'notes', 'locks'];
const CAP = { changes: 300, messages: 500, feed: 400, tasks: 1000, notes: 200, locks: 2000, agents: 200, members: 100 };
const EVICT = ['changes', 'messages', 'feed'], CHANGE_CHARS = 100000, CHANGES_TOTAL = 12e6;
const UNSETTLED = ['pending', 'reworking'], open = c => UNSETTLED.includes(c.status);
const TASK_OPEN = ['todo', 'doing', 'blocked'];
class Refused extends Error {}
const need = (ok, why) => { if (!ok) throw new Refused(why); };

export class Hub extends EventEmitter {
  constructor({ file, name = 'New game', hostId, graceMs = 60000 }) {
    super();
    this.file = file; this.graceMs = graceMs; this.conns = new Map(); this.timers = new Map();
    const saved = readJson(file, null);
    this.auth = saved?.auth || { key: secret(), members: {}, banned: {} };
    this.s = saved?.state || { room: { id: uid('r'), name: str(name, 60) || 'New game', hostId, brief: '', paused: false, autoApprove: false, universeId: null, placeId: null } };
    for (const c of COLS) this.s[c] ||= {};
    for (const m of Object.values(this.s.members)) { m.online = false; m.studio = null; }
    for (const a of Object.values(this.s.agents)) { a.status = 'off'; a.taskId = null; }
    for (const t of Object.values(this.s.tasks)) if (t.status === 'doing') { t.status = 'todo'; t.agentId = null; }
    this.s.locks = {};
  }

  // ---- state ----
  put(col, val) {
    this.s[col][val.id] = val;
    if (EVICT.includes(col)) { const ids = Object.keys(this.s[col]); if (ids.length > CAP[col]) this.del(col, (col === 'changes' && ids.find(i => !open(this.s.changes[i]))) || ids[0]); }
    this.cast({ ev: 'set', col, val }); this.save(); return val;
  }
  /** Makes space for one more entry, or refuses. */
  room(col) {
    if (Object.keys(this.s[col]).length < CAP[col]) return;
    const old = col === 'tasks' && Object.values(this.s.tasks).find(t => ['done', 'cancelled'].includes(t.status));
    need(old, `This crew has reached its limit of ${CAP[col]} ${col}.`); this.del('tasks', old.id);
  }
  del(col, id) { if (own(this.s[col], id)) { delete this.s[col][id]; this.cast({ ev: 'del', col, id }); this.save(); } }
  setRoom(patch) { Object.assign(this.s.room, patch); this.cast({ ev: 'room', val: this.s.room }); this.save(); }
  save() { this.saveT ||= setTimeout(() => this.flush(), 400); }
  flush() { clearTimeout(this.saveT); this.saveT = null;
    try { writeJson(this.file, { auth: this.auth, state: this.s }); }
    catch (e) { console.error('[hub] could not save, trying again:', e.message); if (!this.closed) this.saveT = setTimeout(() => this.flush(), 3000); }
  }
  cast(o) { const d = JSON.stringify(o); for (const ws of this.conns.values()) if (ws.readyState === 1) ws.send(d); }
  feed(who, text, extra = {}) { this.put('feed', { id: uid('f'), ts: Date.now(), ...who, text: str(text, 300), ...extra }); }
  who(ctx, agentId) {
    if (!agentId) return { memberId: ctx.id, agentId: null };
    const a = own(this.s.agents, agentId);
    need(a && a.memberId === ctx.id, 'That agent belongs to someone else.');
    return { memberId: ctx.id, agentId };
  }
  task(id) { const t = own(this.s.tasks, id); need(t, 'That task no longer exists.'); return t; }
  held(id, ctx, agentId) {
    const t = this.task(id); this.who(ctx, agentId);
    need(agentId && t.agentId === agentId && t.status === 'doing', 'This task is no longer yours.'); return t;
  }
  unlock(agentId) { for (const l of Object.values(this.s.locks)) if (l.agentId === agentId) this.del('locks', l.id); }
  free(agentId) { const a = this.s.agents[agentId]; if (a) this.put('agents', { ...a, status: 'idle', taskId: null, note: '' }); this.unlock(agentId); }
  /** Lets any agent with the role take tasks that were meant for this one. */
  unpin(agentId) { for (const t of Object.values(this.s.tasks)) if (t.forAgent === agentId && TASK_OPEN.includes(t.status)) this.put('tasks', { ...t, forAgent: null }); }
  batchDone(t) {
    if (!t.batch) return;
    const all = Object.values(this.s.tasks).filter(x => x.batch === t.batch);
    if (all.some(x => TASK_OPEN.includes(x.status)) || this.s.room.lastBatch === t.batch) return;
    this.setRoom({ lastBatch: t.batch });
    const n = all.filter(x => x.status === 'review').length;
    this.put('messages', { id: uid('m'), ts: Date.now(), system: true, text: `All ${all.length} planned tasks are finished.${n ? ` ${n} waiting in Review.` : ''}` });
  }

  // ---- operations ----
  ops = {
    'member.update': (c, a) => {
      const m = { ...this.s.members[c.id] };
      if ('name' in a) m.name = str(a.name, 30).trim() || m.name;
      if ('studio' in a) m.studio = a.studio ? { name: str(a.studio.name, 80), placeId: a.studio.placeId ? String(a.studio.placeId).slice(0, 20) : null, universeId: a.studio.universeId ? String(a.studio.universeId).slice(0, 20) : null, cloud: !!a.studio.cloud } : null;
      if ('engine' in a) m.engine = str(a.engine, 40);
      this.put('members', m);
      if (c.id === this.s.room.hostId && m.studio?.placeId && m.studio.placeId !== '0') this.setRoom({ placeId: m.studio.placeId, universeId: m.studio.universeId });
    },
    'agent.upsert': (c, a) => {
      need(own(ROLES, a.role), 'Unknown role.');
      if (!a.id) this.room('agents');
      if (a.id) this.who(c, a.id);
      const old = a.id ? this.s.agents[a.id] : null;
      if (old && a.enabled === false) this.unpin(old.id);
      need(old || Object.values(this.s.agents).filter(x => x.memberId === c.id).length < 12, 'Twelve agents each is the limit.');
      return this.put('agents', { status: 'idle', taskId: null, note: '', ...old, id: old?.id || uid('a'), memberId: c.id, role: a.role, name: str(a.name, 30).trim() || ROLES[a.role].title, enabled: a.enabled !== false });
    },
    'agent.remove': (c, a) => { this.who(c, a.id); need(!this.s.agents[a.id].taskId, 'Stop its task first.'); this.unlock(a.id); this.unpin(a.id); this.del('agents', a.id); },
    'agent.status': (c, a) => {
      this.who(c, a.id);
      need(['idle', 'working', 'error'].includes(a.status), 'Bad status.');
      this.put('agents', { ...this.s.agents[a.id], status: a.status, note: str(a.note, 200) });
    },
    'task.create': (c, a) => {
      const w = this.who(c, a.asAgent), title = str(a.title, 140).trim();
      need(title, 'A task needs a title.');
      need(!a.role || own(ROLES, a.role), 'Unknown role.');
      need(!a.forAgent || own(this.s.agents, a.forAgent), 'That agent has left.');
      need((a.forAgent ? this.s.agents[a.forAgent].role : a.role) !== 'lead', 'A Lead plans. Give the task to another agent.');
      this.room('tasks');
      const id = uid('t');
      const deps = (Array.isArray(a.deps) ? a.deps : []).filter(d => own(this.s.tasks, d)).slice(0, 20);
      const t = this.put('tasks', { id, ts: Date.now(), title, detail: str(a.detail, 6000), role: a.forAgent ? this.s.agents[a.forAgent].role : (a.role || 'scripter'), forAgent: a.forAgent || null, deps, batch: str(a.batch, 40) || null, by: w, status: 'todo', agentId: null, lastAgent: null, notes: [], summary: '', ok: {} });
      this.feed(w, `added “${title}”`, { taskId: id }); return t;
    },
    'task.claim': (c, a) => {
      const t = this.task(a.id); const w = this.who(c, a.agentId); const ag = this.s.agents[a.agentId];
      need(a.agentId && ag.enabled, 'That agent is off.');
      need(!this.s.room.paused, 'The crew is paused.');
      need(t.status === 'todo', 'Already taken.');
      need(!t.forAgent || t.forAgent === a.agentId, 'That task is for another agent.');
      need(!ag.taskId, 'That agent is busy.');
      need(t.deps.every(d => !this.s.tasks[d] || ['review', 'done'].includes(this.s.tasks[d].status)), 'It is waiting on another task.');
      this.put('tasks', { ...t, status: 'doing', agentId: a.agentId, lastAgent: a.agentId, started: Date.now() });
      this.put('agents', { ...ag, status: 'working', taskId: t.id, note: '' });
      this.feed(w, `started “${t.title}”`, { taskId: t.id }); return this.s.tasks[t.id];
    },
    'task.finish': (c, a) => {
      const t = this.held(a.id, c, a.agentId), touched = Object.values(this.s.changes).some(x => x.taskId === t.id && open(x));
      const review = touched && !this.s.room.autoApprove;
      this.put('tasks', { ...t, status: review ? 'review' : 'done', summary: str(a.summary, 3000), agentId: null, finished: Date.now() });
      if (touched && !review) this.settle(t.id, 'approved');
      this.free(a.agentId); this.feed({ memberId: c.id, agentId: a.agentId }, `finished “${t.title}”`, { taskId: t.id }); this.batchDone(t);
    },
    'task.ask': (c, a) => {
      const t = this.held(a.id, c, a.agentId);
      this.put('tasks', { ...t, status: 'blocked', question: str(a.question, 1000), error: '', agentId: null, forAgent: a.agentId });
      this.free(a.agentId); this.feed({ memberId: c.id, agentId: a.agentId }, `has a question about “${t.title}”`, { taskId: t.id });
    },
    'task.fail': (c, a) => {
      const t = this.held(a.id, c, a.agentId);
      if (a.requeue) this.put('tasks', { ...t, status: 'todo', agentId: null });
      else this.put('tasks', { ...t, status: 'blocked', question: '', error: str(a.error, 600) || 'It stopped early.', agentId: null });
      this.free(a.agentId); this.feed({ memberId: c.id, agentId: a.agentId }, a.requeue ? `put “${t.title}” back` : `got stuck on “${t.title}”`, { taskId: t.id });
    },
    'task.answer': (c, a) => {
      const t = this.task(a.id); need(t.status === 'blocked', 'It is not waiting for an answer.');
      const text = str(a.text, 2000).trim(); need(text || !t.question, 'Write an answer first.');
      const notes = text ? [...t.notes, { ts: Date.now(), memberId: c.id, text: t.question ? `Question: ${t.question}\nAnswer: ${text}` : text }] : t.notes;
      this.put('tasks', { ...t, status: 'todo', question: '', error: '', notes: notes.slice(-20), ...(text ? { ok: { [c.id]: true } } : {}) });
      this.feed({ memberId: c.id, agentId: null }, t.question ? `answered “${t.title}”` : `retried “${t.title}”`, { taskId: t.id });
    },
    'task.allow': (c, a) => { const t = this.task(a.id); this.put('tasks', { ...t, ok: { ...t.ok, [c.id]: true } }); },
    'task.cancel': (c, a) => {
      const t = this.task(a.id); need(['todo', 'blocked'].includes(t.status), 'Stop the agent first.');
      const left = Object.values(this.s.changes).some(x => x.taskId === t.id && open(x));
      this.put('tasks', { ...t, question: '', error: '', ...(left ? { status: 'review', summary: 'Cancelled before it was finished. These edits are still in the place: undo or approve them.' } : { status: 'cancelled' }) }); this.feed({ memberId: c.id, agentId: null }, `cancelled “${t.title}”`, { taskId: t.id });
      for (const d of Object.values(this.s.tasks)) if (d.deps.includes(t.id)) this.put('tasks', { ...d, deps: d.deps.filter(x => x !== t.id) });
      this.batchDone(t);
    },
    'task.review': (c, a) => {
      const t = this.task(a.id); need(t.status === 'review', 'It is not in review.');
      const me = { memberId: c.id, agentId: null }, note = str(a.note, 2000).trim();
      if (a.verdict === 'approve') { this.settle(t.id, 'approved'); this.put('tasks', { ...t, status: 'done' }); this.feed(me, `approved “${t.title}”`, { taskId: t.id }); }
      else if (a.verdict === 'changes') {
        need(note, 'Say what should change.'); this.settle(t.id, 'reworking');
        this.put('tasks', { ...t, status: 'todo', forAgent: this.s.agents[t.lastAgent]?.enabled && this.s.agents[t.lastAgent].status !== 'off' ? t.lastAgent : null, ok: { [c.id]: true }, notes: [...t.notes, { ts: Date.now(), memberId: c.id, text: `Reviewer asked for changes: ${note}` }].slice(-20) });
        this.feed(me, `asked for changes on “${t.title}”`, { taskId: t.id });
      } else need(false, 'Unknown verdict.');
    },
    'change.add': (c, a) => {
      const w = this.who(c, a.agentId), t = a.taskId ? this.task(a.taskId) : null;
      // An edit can land just after its task was stopped. It still has to be on record.
      need(!t || t.agentId === a.agentId || t.lastAgent === a.agentId, 'This task is no longer yours.');
      const id = /^c[0-9a-f]{12}$/.test(a.id) ? a.id : uid('c'), again = own(this.s.changes, id); if (again) { need(again.agentId === a.agentId, 'Not your change.'); return { id }; }
      const big = v => typeof v === 'string' ? v.slice(0, CHANGE_CHARS) : null;
      const cut = [a.before, a.after].some(v => typeof v === 'string' && v.length > CHANGE_CHARS);
      const v = this.put('changes', { id, ts: Date.now(), taskId: t?.id || null, ...w, kind: a.kind === 'script' ? 'script' : 'luau', path: str(a.path, 400), label: str(a.label, 200), before: big(a.before), after: big(a.after), canUndo: a.kind === 'script' && !cut && a.canUndo !== false, status: 'pending' });
      const size = x => (x.before?.length || 0) + (x.after?.length || 0), list = Object.values(this.s.changes); let total = list.reduce((n, x) => n + size(x), 0);
      for (const x of [...list.filter(x => !open(x)), ...list.filter(open)]) { if (total <= CHANGES_TOTAL) break; if (x.id !== v.id) { total -= size(x); this.del('changes', x.id); } }
      this.feed(w, v.kind === 'script' ? `edited ${v.path}` : v.label || 'changed the place', { taskId: v.taskId, changeId: v.id }); return { id: v.id };
    },
    'change.undo': (c, a) => {
      const v = own(this.s.changes, a.id); need(v, 'That change is gone.'); need(v.canUndo && v.status !== 'undone', 'This one cannot be undone automatically.');
      need(v.taskId == null || this.s.tasks[v.taskId]?.status !== 'doing', 'Wait until the agent stops.');
      const ws = this.conns.get(v.memberId); need(ws, 'The person whose agent made this is offline.');
      ws.send(JSON.stringify({ ev: 'undo', changeId: v.id, by: c.id }));
    },
    'change.undone': (c, a) => {
      const v = own(this.s.changes, a.id); need(v && v.memberId === c.id, 'Not your change.');
      this.put('changes', a.error ? { ...v, undoError: str(a.error, 300) } : { ...v, status: 'undone', undoError: '' });
      if (!a.error) this.feed({ memberId: c.id, agentId: null }, `undid the edit to ${v.path}`, { changeId: v.id });
    },
    'msg.send': (c, a) => {
      const w = this.who(c, a.asAgent), text = str(a.text, 8000).trim(); need(text, 'Nothing to send.');
      return this.put('messages', { id: uid('m'), ts: Date.now(), ...w, to: a.to === 'lead' || own(this.s.agents, a.to) ? a.to : null, re: str(a.re, 20) || null, text });
    },
    'note.set': (c, a) => {
      const w = this.who(c, a.asAgent), id = str(a.key, 60).trim(); need(id && !['__proto__', 'constructor', 'prototype'].includes(id), 'A note needs a title.');
      const old = Object.hasOwn(this.s.notes, id) ? this.s.notes[id] : null;
      need(a.rev === undefined || a.rev === (old?.rev || 0), 'Someone changed this note while you were writing. Copy your text and reopen it.');
      if (!old) this.room('notes');
      this.put('notes', { id, text: str(a.text, 20000), ts: Date.now(), rev: (old?.rev || 0) + 1, ...w }); this.feed(w, `updated the note “${id}”`);
    },
    'note.del': (c, a) => this.del('notes', String(a.key)),
    'lock.claim': (c, a) => {
      const w = this.who(c, a.agentId); need(w.agentId, 'Only agents reserve paths.');
      const paths = [...new Set((Array.isArray(a.paths) ? a.paths : []).map(normPath).filter(Boolean))].slice(0, 40);
      need(paths.length, 'Name at least one path.');
      need(!paths.some(p => !p.includes('.')), 'Reserve something inside a service, not the whole service.');
      for (const l of Object.values(this.s.locks)) if (l.agentId !== a.agentId) for (const p of paths) if (overlaps(p, l.path)) {
        const o = this.s.agents[l.agentId], m = this.s.members[l.memberId];
        need(false, `${p} is reserved by ${o?.name} (${m?.name}) for “${this.s.tasks[o?.taskId]?.title || 'their task'}”.`);
      }
      const mine = Object.values(this.s.locks).filter(l => l.agentId === a.agentId).map(l => l.path);
      for (const p of paths) if (!mine.includes(p)) this.room('locks') || this.put('locks', { id: uid('l'), path: p, ...w });
      return { reserved: paths };
    },
    'lock.release': (c, a) => { this.who(c, a.agentId); this.unlock(a.agentId); },
    'room.update': (c, a) => {
      const p = {};
      if ('brief' in a) p.brief = str(a.brief, 8000);
      if ('paused' in a) { p.paused = !!a.paused; this.feed({ memberId: c.id, agentId: null }, p.paused ? 'paused the crew' : 'resumed the crew'); }
      if ('name' in a || 'autoApprove' in a) {
        need(c.id === this.s.room.hostId, 'Only the host can change that.');
        if ('name' in a) p.name = str(a.name, 60).trim() || this.s.room.name;
        if ('autoApprove' in a) p.autoApprove = !!a.autoApprove;
      }
      this.setRoom(p);
    },
    'room.kick': (c, a) => {
      need(c.id === this.s.room.hostId && a.id !== c.id, 'Only the host can remove people.');
      need(own(this.s.members, a.id), 'They already left.');
      this.auth.banned[a.id] = true; delete this.auth.members[a.id]; this.auth.key = secret();
      const ws = this.conns.get(a.id); this.conns.delete(a.id); ws?.close(4003, 'removed');
      const name = this.s.members[a.id].name; this.drop(a.id);
      for (const g of Object.values(this.s.agents)) if (g.memberId === a.id) { this.unpin(g.id); this.del('agents', g.id); }
      this.del('members', a.id); this.feed({ memberId: c.id, agentId: null }, `removed ${name}`); this.emit('rekey');
    },
  };
  settle(taskId, status) { for (const v of Object.values(this.s.changes)) if (v.taskId === taskId && open(v)) this.put('changes', { ...v, status }); }

  /** A member is gone: give their running tasks and locks back to the crew. */
  drop(memberId) {
    clearTimeout(this.timers.get(memberId)); this.timers.delete(memberId);
    for (const g of Object.values(this.s.agents)) if (g.memberId === memberId) {
      const t = g.taskId && this.s.tasks[g.taskId];
      if (t?.status === 'doing') this.put('tasks', { ...t, status: 'todo', agentId: null });
      this.unlock(g.id); this.unpin(g.id); this.put('agents', { ...g, status: 'off', taskId: null, note: '' });
    }
  }

  // ---- connections ----
  listen(port, host = '127.0.0.1') {
    this.server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/plain' }); r.end('Crewbench hub'); });
    this.wss = new WebSocketServer({ server: this.server, path: '/hub', maxPayload: 2 * 1024 * 1024 });
    this.wss.on('connection', ws => this.accept(ws));
    this.wss.on('error', () => {});
    const beat = () => setInterval(() => { for (const ws of this.wss.clients) { if (ws.dead) ws.terminate(); else { ws.dead = true; ws.ping(); } } }, 20000);
    const { server, wss } = this;
    return new Promise((ok, no) => { const bad = e => { wss.close(); no(e); }; server.once('error', bad); server.listen(port, host, () => { server.off('error', bad); this.beat = beat(); ok(server.address().port); }); });
  }
  accept(ws) {
    let me = null, budget = 400;
    const refill = setInterval(() => { budget = Math.min(400, budget + 100); }, 1000);
    const late = setTimeout(() => ws.close(4001, 'too slow'), 10000);
    ws.on('pong', () => { ws.dead = false; }); ws.on('error', () => {});
    ws.on('message', raw => {
      if (--budget < 0) return ws.close(4008, 'too many messages');
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (!me) {
        if (m.op !== 'auth') return ws.close(4001, 'sign in first');
        const why = this.login(m); if (why) return ws.close(4003, why);
        clearTimeout(late); me = { id: m.memberId }; const prev = this.conns.get(me.id); this.conns.set(me.id, ws); prev?.close(4009, 'opened elsewhere');
        clearTimeout(this.timers.get(me.id)); this.timers.delete(me.id);
        const was = this.s.members[me.id];
        this.put('members', { studio: null, engine: '', ...was, id: me.id, name: str(m.name, 30).trim() || 'Builder', color: was?.color || COLORS[Object.keys(this.s.members).length % COLORS.length], online: true });
        for (const g of Object.values(this.s.agents)) if (g.memberId === me.id && g.status === 'off') this.put('agents', { ...g, status: 'idle' });
        if (!was) this.feed({ memberId: me.id, agentId: null }, 'joined the crew');
        return ws.send(JSON.stringify({ ev: 'hello', state: this.s }));
      }
      if (this.conns.get(me.id) !== ws) return;
      const fn = Object.hasOwn(this.ops, m.op) ? this.ops[m.op] : null; let out;
      try { need(fn, 'Unknown request.'); out = { re: m.id, ok: true, data: fn(me, m.args && typeof m.args === 'object' ? m.args : {}) ?? null }; }
      catch (e) { if (!(e instanceof Refused)) console.error('[hub]', m.op, e); out = { re: m.id, ok: false, error: e instanceof Refused ? e.message : 'The hub could not do that.' }; }
      ws.send(JSON.stringify(out));
    });
    ws.on('close', () => {
      clearInterval(refill); clearTimeout(late);
      if (!me || this.conns.get(me.id) !== ws) return;
      this.conns.delete(me.id); if (this.closed) return;
      const m = this.s.members[me.id]; if (m) this.put('members', { ...m, online: false, studio: null });
      this.timers.set(me.id, setTimeout(() => this.drop(me.id), this.graceMs));
    });
  }
  login(m) {
    if (typeof m.memberId !== 'string' || !/^u[0-9a-f]{12}$/.test(m.memberId) || typeof m.secret !== 'string' || m.secret.length < 20) return 'bad sign-in';
    if (this.auth.banned[m.memberId]) return 'removed';
    const known = this.auth.members[m.memberId];
    if (known) return same(known, sha(m.secret)) ? null : 'bad sign-in';
    if (typeof m.key !== 'string' || !same(m.key, this.auth.key)) return 'invite expired';
    if (Object.keys(this.auth.members).length >= CAP.members) return 'crew is full';
    this.auth.members[m.memberId] = sha(m.secret); return null;
  }
  async close() {
    this.closed = true; clearInterval(this.beat); for (const t of this.timers.values()) clearTimeout(t);
    this.flush(); for (const ws of this.wss?.clients || []) ws.terminate();
    await new Promise(r => this.server ? this.server.close(r) : r());
  }
}
