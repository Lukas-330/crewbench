// The shared room. One person hosts it; everyone's app connects to it over WebSocket.
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { WebSocketServer } from 'ws';
import { hostProof, looks, unseen, plain, uid, secret, sha, same, str, own, readJson, writeJson, normPath, overlaps } from './util.js';
import { ROLES, HANDS } from './roles.js';

const COLORS = ['#F2B705', '#2F9E8F', '#E4572E', '#4C7BD9', '#B0528F', '#6B9A2F', '#C98A3B', '#6E6BD1'];
const COLS = ['members', 'agents', 'tasks', 'changes', 'messages', 'feed', 'notes', 'locks'];
const CAP = { changes: 1500, messages: 500, feed: 400, tasks: 1000, notes: 200, locks: 2000, agents: 200, members: 100 };
const EVICT = ['changes', 'messages', 'feed'], CHANGE_CHARS = 100000, CHANGES_TOTAL = 12e6;
const UNSETTLED = ['pending', 'reworking'], open = c => UNSETTLED.includes(c.status);
/** A crew file this big would soon be too much for one message, and then nobody could open the crew. */
const MOST = 40e6, GROWS = /^(task\.(create|answer|review|finish|ask|fail|handover)|change\.add|msg\.send|note\.set|agent\.upsert|lock\.claim)$/;
const TASK_OPEN = ['todo', 'doing', 'blocked'];
const HALTED = 'The check was stopped before it was done.';
const LEFT = 'Cancelled before it was finished. These edits are still in the place: undo or approve them.';
/** Who did it. via: 'claude' when this person's own Claude acted for them. It never changes what is allowed. */
const by = (c, agentId = null) => ({ memberId: c.id, agentId, ...(c.via ? { via: c.via } : {}) });
class Refused extends Error {}
const short = s => { const one = s.replace(/\s+/g, ' '); return one.length > 120 ? one.slice(0, 119).trimEnd() + '…' : one; };
/** What the next run needs from the last one. An empty hand-over never replaces a real one. */
const left = (t, text, from) => { const s = typeof text === 'string' ? text.trim().slice(-2500) : ''; return s ? { handover: s, handBy: from } : { handover: t.handover || '' }; };
/** Edits of a cancelled task: only a person can say what should happen to them. */
const leftover = w => ({ status: 'review', summary: LEFT, verdict: { kind: 'person', note: 'It was cancelled before it was finished.', ts: Date.now(), ...w } });
const need = (ok, why) => { if (!ok) throw new Refused(why); };

export class Hub extends EventEmitter {
  constructor({ file, name = 'New game', hostId, graceMs = 60000 }) {
    super();
    this.file = file; this.graceMs = graceMs; this.conns = new Map(); this.timers = new Map(); this.hushed = new Set();
    const saved = readJson(file, null);
    this.auth = saved?.auth || { key: secret(), members: {}, banned: {} };
    this.s = saved?.state || { room: { id: uid('r'), name: str(name, 60) || 'New game', hostId, brief: '', paused: false, autoApprove: false, universeId: null, placeId: null } };
    for (const c of COLS) this.s[c] ||= {};
    for (const m of Object.values(this.s.members)) { m.online = false; m.studio = null; }
    for (const a of Object.values(this.s.agents)) { a.status = 'off'; a.taskId = null; }
    for (const t of Object.values(this.s.tasks)) {
      t.check = null; if (t.status === 'doing') { t.status = 'todo'; t.agentId = null; }
      if (t.status === 'review' && !t.verdict && t.summary === LEFT) t.verdict = leftover({}).verdict; // cancelled by 1.0, which had no verdicts
    }
    this.s.locks = {};
  }

  // ---- state ----
  put(col, val) {
    this.s[col][val.id] = val;
    if (EVICT.includes(col)) { const ids = Object.keys(this.s[col]); if (ids.length > CAP[col]) { const id = (col === 'changes' && ids.find(i => !open(this.s.changes[i]))) || ids[0]; col === 'changes' ? this.forget(this.s.changes[id]) : this.del(col, id); } }
    this.cast({ ev: 'set', col, val }); this.save(); return val;
  }
  /** Makes space for one more entry, or refuses. */
  room(col) {
    if (Object.keys(this.s[col]).length < CAP[col]) return;
    const old = col === 'tasks' && Object.values(this.s.tasks).find(t => ['done', 'cancelled'].includes(t.status));
    need(old, `This crew has reached its limit of ${CAP[col]} ${col}.`); this.del('tasks', old.id);
  }
  /** Makes room among the edits. When one leaves that nobody has reviewed, its task remembers it. */
  forget(v) { const t = open(v) && own(this.s.tasks, v.taskId); this.del('changes', v.id); if (t) this.put('tasks', { ...t, lost: (t.lost || 0) + 1 }); }
  del(col, id) { if (own(this.s[col], id)) { delete this.s[col][id]; this.cast({ ev: 'del', col, id }); this.save(); } }
  setRoom(patch) { Object.assign(this.s.room, patch); this.cast({ ev: 'room', val: this.s.room }); this.save(); }
  save() { this.saveT ||= setTimeout(() => this.flush(), 400); }
  flush() { clearTimeout(this.saveT); this.saveT = null;
    try { this.size = writeJson(this.file, { auth: this.auth, state: this.s }); if (this.bad) { this.bad = false; this.emit('saved'); } }
    catch (e) { this.bad = true; this.emit('saved', e); console.error('[hub] could not save, trying again:', e.message); if (!this.closed) this.saveT = setTimeout(() => this.flush(), 3000); }
  }
  cast(o) { const d = JSON.stringify(o); for (const ws of this.conns.values()) if (ws.readyState === 1) ws.send(d); }
  feed(who, text, extra = {}) { this.put('feed', { id: uid('f'), ts: Date.now(), ...who, text: str(text, 300), ...extra }); }
  who(ctx, agentId) {
    if (!agentId) return by(ctx);
    const a = own(this.s.agents, agentId);
    need(a && a.memberId === ctx.id, 'That agent belongs to someone else.');
    return by(ctx, agentId);
  }
  name(memberId) { return this.s.members[memberId]?.name || 'The host'; }
  isAdmin(c) { return c.id === this.s.room.hostId; }
  get admin() { return this.name(this.s.room.hostId); }
  over(g) { return g.memberId === this.s.room.hostId ? this.admin : `${this.name(g.memberId)} or ${this.admin}`; }
  /** Why this person's agents may not start anything right now, or ''. */
  resting(memberId) {
    const p = this.s.members[memberId]?.paused;
    return this.s.room.paused ? 'The crew is paused.' : !p ? '' : p.by === memberId ? 'Your agents are paused.' : `${this.name(p.by)} paused your agents.`;
  }
  mine(c, id) { need(id, 'Say which agent.'); this.who(c, id); return this.s.agents[id]; }
  /** The caller's own agent, if it can start something now. */
  ready(c, id) {
    const g = this.mine(c, id); need(g.enabled, 'That agent is off.');
    const why = this.resting(c.id); need(!why, why); need(!g.taskId, 'That agent is busy.'); return g;
  }
  task(id) { const t = own(this.s.tasks, id); need(t, 'That task no longer exists.'); return t; }
  held(id, ctx, agentId) {
    const t = this.task(id); this.who(ctx, agentId);
    need(agentId && t.agentId === agentId && t.status === 'doing', 'This task is no longer yours.'); return t;
  }
  checked(id, c, agentId) { const t = this.task(id); this.who(c, agentId); need(agentId && t.check?.by === agentId && t.status === 'review', 'This check is no longer yours.'); return t; }
  unlock(agentId) { for (const l of Object.values(this.s.locks)) if (l.agentId === agentId) this.del('locks', l.id); }
  free(agentId) { const a = this.s.agents[agentId]; if (a) this.put('agents', { ...a, status: 'idle', taskId: null, note: '' }); this.unlock(agentId); }
  /** Takes these agents off their work. The room changes first, so it holds even when their app is slow or old, and then the app is told.
   *  why: 'pause' (go on later), 'halt' (a person ended it) or 'review' (a person decided before the Checker did). */
  halt(agents, why, back = { status: 'todo' }) {
    const told = new Map();
    for (const { id } of agents) {
      const g = this.s.agents[id]; if (!g || g.status === 'off') continue;
      const t = own(this.s.tasks, g.taskId), doing = t?.agentId === id && t.status === 'doing', busy = g.status !== 'idle' || !!g.taskId;
      if (doing) this.put('tasks', { ...t, agentId: null, ...back }); else if (t?.check?.by === id) this.put('tasks', { ...t, check: null, ...(why === 'halt' ? { verdict: { kind: 'person', note: HALTED, ts: Date.now(), memberId: g.memberId, agentId: null } } : {}) }); // or nobody would look at it again
      if (g.role === 'lead' && busy) this.hushed.add(id);
      if (busy) this.free(id); else this.unlock(id);
      // A Lead that has just begun may not have said so yet.
      if (busy || g.role === 'lead') { const o = told.get(g.memberId) || { ids: [], doing: false }; o.ids.push(id); o.doing ||= doing; told.set(g.memberId, o); }
    }
    for (const [memberId, o] of told) {
      const ws = this.conns.get(memberId); if (!ws) continue;
      if (this.s.members[memberId]?.v >= 2) ws.send(JSON.stringify({ ev: 'stop', agentIds: o.ids, why }));
      else if (o.doing) ws.close(1012, 'stopped'); // an old app only lets go of its work when it connects again
    }
  }
  /** Settles a review, for people and Checkers alike. */
  judge(t, kind, note, w) {
    const verdict = { kind, note, ts: Date.now(), ...w }, last = this.s.agents[t.lastAgent], says = w.agentId ? 'Checker' : 'Reviewer';
    if (kind === 'approve') { this.settle(t.id, 'approved'); this.put('tasks', { ...t, status: 'done', check: null, verdict }); }
    else if (kind === 'changes') {
      this.settle(t.id, 'reworking');
      this.put('tasks', { ...t, status: 'todo', check: null, verdict, checkFails: 0, stalls: 0, rounds: w.agentId ? (t.rounds || 0) + 1 : 0, forAgent: last?.enabled && last.status !== 'off' && HANDS.includes(last.role) ? t.lastAgent : null, ok: { [w.memberId]: true }, notes: [...t.notes, { ts: Date.now(), ...w, text: `${says} asked for changes: ${note}` }].slice(-20) });
    } else this.put('tasks', { ...t, check: null, verdict });
    this.feed(w, `${{ approve: 'approved', changes: 'asked for changes on', person: 'wants a person to look at' }[kind]} “${t.title}”`, { taskId: t.id });
  }
  /** Lets any agent with the role take tasks that were meant for this one. */
  unpin(agentId) { for (const t of Object.values(this.s.tasks)) if (t.forAgent === agentId && TASK_OPEN.includes(t.status)) this.put('tasks', { ...t, forAgent: null }); }
  batchDone(t) {
    if (!t.batch) return;
    const all = Object.values(this.s.tasks).filter(x => x.batch === t.batch);
    if (all.some(x => TASK_OPEN.includes(x.status)) || this.s.room.lastBatch === t.batch) return;
    this.setRoom({ lastBatch: t.batch });
    const n = all.filter(x => x.status === 'review').length;
    this.put('messages', { id: uid('m'), ts: Date.now(), system: true, text: `All ${all.length} planned tasks are finished${n ? ' and go through Review' : ''}.` });
  }

  // ---- operations ----
  ops = {
    'member.update': (c, a) => {
      const m = { ...this.s.members[c.id] };
      if (a.name) m.name = this.callName(c.id, a.name);
      if ('studio' in a) m.studio = a.studio ? { name: str(a.studio.name, 80), placeId: a.studio.placeId ? String(a.studio.placeId).slice(0, 20) : null, universeId: a.studio.universeId ? String(a.studio.universeId).slice(0, 20) : null, cloud: !!a.studio.cloud } : null;
      if ('engine' in a) m.engine = str(a.engine, 40);
      if ('halted' in a) m.halted = str(a.halted, 200); // why this person's agents do nothing right now, for the others
      this.put('members', m);
      if (c.id === this.s.room.hostId && m.studio?.placeId && m.studio.placeId !== '0') this.setRoom({ placeId: m.studio.placeId, universeId: m.studio.universeId });
    },
    'agent.upsert': (c, a) => {
      need(own(ROLES, a.role), 'Unknown role.');
      if (!a.id) this.room('agents');
      if (a.id) this.who(c, a.id);
      const old = a.id ? this.s.agents[a.id] : null, chat = a.role === 'claude';
      need(!old || old.role === a.role || !old.taskId, 'Stop its task first.');
      // Chats have their own limit, so turning one kind into the other counts as a new agent.
      // Checkers and chats have limits of their own, or a full crew could never get a Checker.
      const kind = r => ['claude', 'checker'].includes(r) ? r : 'crew', k = kind(a.role), [most, why] = { claude: [4, 'Four chats at work each is the limit.'], checker: [4, 'Four Checkers each is the limit.'], crew: [12, 'Twelve agents each is the limit.'] }[k];
      need((old && kind(old.role) === k) || Object.values(this.s.agents).filter(x => x.memberId === c.id && kind(x.role) === k).length < most, why);
      if (old && (a.enabled === false || !HANDS.includes(a.role))) this.unpin(old.id);
      if (old && a.enabled !== false) this.mayWake(c, old);
      return this.put('agents', { status: 'idle', taskId: null, note: '', ...old, id: old?.id || uid('a'), memberId: c.id, role: a.role, name: str(a.name, 30).trim() || ROLES[a.role].title, enabled: a.enabled !== false, offBy: a.enabled === false ? (old && !old.enabled && old.offBy) || c.id : null });
    },
    'agent.remove': (c, a) => { const g = this.mine(c, a.id); if (this.s.tasks[g.taskId]?.check?.by === g.id) this.halt([g], 'halt'); need(!this.s.agents[a.id].taskId, 'Stop its task first.'); this.unlock(a.id); this.unpin(a.id); this.del('agents', a.id); },
    'agent.status': (c, a) => {
      const g = this.mine(c, a.id); need(['idle', 'working', 'error'].includes(a.status), 'Bad status.');
      if (a.status !== 'working') this.hushed.delete(g.id);
      else if (!g.taskId && g.role !== 'lead') return; // the last words of a run that was stopped
      this.put('agents', { ...g, status: a.status, note: str(a.note, 200) });
    },
    'agent.halt': (c, a) => {
      const g = own(this.s.agents, a.id); need(g, 'That agent has left.'); need(g.memberId === c.id || this.isAdmin(c), `Only ${this.over(g)} can stop this agent.`);
      this.stopOne(c, g);
    },
    'agent.enable': (c, a) => {
      const g = own(this.s.agents, a.id), on = a.enabled; need(g, 'That agent has left.'); need(g.memberId === c.id || this.isAdmin(c), `Only ${this.over(g)} can switch this agent on or off.`);
      need(typeof on === 'boolean', 'Say on or off.'); if (on) this.mayWake(c, g);
      if (g.enabled !== on) { this.put('agents', { ...g, enabled: on, offBy: on ? null : c.id }); if (g.memberId !== c.id) this.feed(by(c), `switched ${g.name} (${this.name(g.memberId)}) ${on ? 'on' : 'off'}`); }
      if (!on) { this.stopOne(c, g, 'off'); this.unpin(g.id); }
    },
    'crew.pause': (c, a) => {
      const on = a.paused === true, now = on && a.now === true, boss = this.isAdmin(c); need(typeof a.paused === 'boolean', 'Say pause or resume.');
      if (a.memberId == null) {
        need(boss, this.onlyAdmin(on));
        if (this.s.room.paused !== on) this.setRoom({ paused: on }); else if (!now) return;
        this.feed(by(c), now ? 'stopped all agents and paused the crew' : on ? 'paused the crew' : 'resumed the crew');
        if (now) this.halt(Object.values(this.s.agents), 'pause'); return;
      }
      const m = own(this.s.members, a.memberId), mine = m?.id === c.id; need(m, 'They already left.');
      need(mine || boss, `Only ${this.admin} can ${on ? 'pause' : 'resume'} other people’s agents. You can pause your own agents.`);
      const forced = !!m.paused && m.paused.by !== m.id; need(on || boss || !forced, `${this.name(m.paused?.by)} paused your agents, so only ${this.admin} can resume them.`);
      need(on || mine || !m.paused || forced, `${m.name} paused their own agents, so only they can resume them.`); // resuming spends that person's plan
      // Pausing yourself must not turn the admin's pause into one you can end, and the admin's pause must not end your own.
      const self = !mine && (m.paused?.by === m.id || !!m.paused?.self), next = on ? (forced && !boss ? { ...m.paused, self: true } : { by: c.id, ...(self ? { self } : {}) }) : !mine && self ? { by: m.id } : null, same = (m.paused?.by || null) === (next?.by || null) && !!m.paused?.self === !!next?.self;
      if (!same) this.put('members', { ...m, paused: next }); else if (!now) return;
      this.feed(by(c), `${now ? 'stopped and paused' : on ? 'paused' : 'resumed'} ${mine ? 'their own' : m.name + '’s'} agents`);
      if (now) this.halt(Object.values(this.s.agents).filter(g => g.memberId === m.id), 'pause');
    },
    'task.create': (c, a) => {
      const w = this.who(c, a.asAgent), title = str(a.title, 140).trim();
      need(title, 'A task needs a title.');
      need(!a.role || own(ROLES, a.role), 'Unknown role.');
      need(!a.forAgent || own(this.s.agents, a.forAgent), 'That agent has left.');
      const role = a.forAgent ? this.s.agents[a.forAgent].role : (a.role || 'scripter');
      need(HANDS.includes(role), { lead: 'A Lead plans. Give the task to another agent.', checker: 'A Checker only checks finished work. Give the task to another agent.' }[role] || 'That is someone’s own Claude. Give the task to another agent.');
      need(!a.asAgent || !this.hushed.has(a.asAgent), 'This agent was stopped.');
      // A person's own Claude makes a task and takes it in one step, or a free agent would be faster.
      const taker = a.claim == null ? null : this.ready(c, a.claim); need(!taker || taker.role === 'claude', 'Only your own Claude can take a task right away.');
      const id = uid('t');
      const deps = (Array.isArray(a.deps) ? a.deps : []).filter(d => own(this.s.tasks, d) && this.s.tasks[d].status !== 'cancelled').slice(0, 20);
      need(!taker || (!a.forAgent && this.settled(deps)), 'It is waiting on another task.'); this.room('tasks');
      const t = this.put('tasks', { id, ts: Date.now(), title, detail: str(a.detail, 6000), role, forAgent: a.forAgent || null, deps, batch: str(a.batch, 40) || null, by: w, status: 'todo', agentId: null, lastAgent: null, notes: [], summary: '', ok: {}, check: null, verdict: null, rounds: 0, checkFails: 0, stalls: 0, handover: '' });
      this.feed(w, `added “${title}”`, { taskId: id }); return taker ? this.start(t, taker, by(c, taker.id)) : t;
    },
    'task.claim': (c, a) => {
      const t = this.task(a.id), ag = this.ready(c, a.agentId);
      need(HANDS.includes(ag.role) || ag.role === 'claude', 'That agent does not take tasks.');
      need(t.status === 'todo', 'Already taken.');
      need(!t.forAgent || t.forAgent === a.agentId, 'That task is for another agent.');
      need(this.settled(t.deps), 'It is waiting on another task.');
      return this.start(t, ag, by(c, ag.id));
    },
    'task.finish': (c, a) => {
      const t = this.held(a.id, c, a.agentId), touched = t.lost > 0 || Object.values(this.s.changes).some(x => x.taskId === t.id && open(x));
      const review = touched && !this.s.room.autoApprove;
      this.put('tasks', { ...t, status: review ? 'review' : 'done', summary: str(a.summary, 3000), agentId: null, finished: Date.now(), handover: '', stalls: 0 });
      if (touched && !review) this.settle(t.id, 'approved');
      this.free(a.agentId); this.feed(by(c, a.agentId), `finished “${t.title}”`, { taskId: t.id }); this.batchDone(t);
    },
    'task.ask': (c, a) => {
      const t = this.held(a.id, c, a.agentId);
      this.put('tasks', { ...t, ...left(t, a.handover, c.id), status: 'blocked', question: str(a.question, 1000), error: '', agentId: null, forAgent: HANDS.includes(this.s.agents[a.agentId].role) ? a.agentId : null });
      this.free(a.agentId); this.feed(by(c, a.agentId), `has a question about “${t.title}”`, { taskId: t.id });
    },
    'task.fail': (c, a) => {
      const t = this.held(a.id, c, a.agentId), why = str(a.error, 600).trim(), stalls = (t.stalls || 0) + (a.stall === true ? 1 : 0), back = !!a.requeue || (a.stall === true && stalls < 2);
      this.put('tasks', { ...t, ...left(t, a.handover, c.id), status: back ? 'todo' : 'blocked', question: '', error: why || (back ? '' : 'It stopped early and gave no reason.'), stalls, agentId: null });
      this.free(a.agentId); this.feed(by(c, a.agentId), `${back ? `put “${t.title}” back` : `got stuck on “${t.title}”`}${why ? ': ' + short(why) : ''}`, { taskId: t.id });
    },
    // Where a run got to, kept while it works and after it was stopped, so that the next one can go on from there.
    'task.handover': (c, a) => {
      const t = this.task(a.id); need(this.who(c, a.agentId).agentId && t.lastAgent === a.agentId && TASK_OPEN.includes(t.status), 'This task is no longer yours.');
      if (left(t, a.text).handover) this.put('tasks', { ...t, ...left(t, a.text, c.id) });
    },
    'task.answer': (c, a) => {
      const t = this.task(a.id); need(t.status === 'blocked', 'It is not waiting for an answer.');
      need(!t.haltedBy || [t.haltedBy, this.s.agents[t.lastAgent]?.memberId].includes(c.id) || this.isAdmin(c), `${this.name(t.haltedBy)} stopped this. Only they, the agent's person or ${this.admin} can start it again.`);
      const text = str(a.text, 2000).trim(); need(text || !t.question, 'Write an answer first.');
      const notes = text ? [...t.notes, { ts: Date.now(), ...by(c), text: t.question ? `Question: ${t.question}\nAnswer: ${text}` : text }] : t.notes;
      this.put('tasks', { ...t, status: 'todo', question: '', error: '', stalls: 0, notes: notes.slice(-20), ...(text ? { ok: { [c.id]: true } } : {}) });
      this.feed(by(c), t.question ? `answered “${t.title}”` : `retried “${t.title}”`, { taskId: t.id });
    },
    'task.allow': (c, a) => { const t = this.task(a.id); this.put('tasks', { ...t, ok: { ...t.ok, [c.id]: true } }); },
    'task.cancel': (c, a) => {
      let t = this.task(a.id); if (t.status === 'doing' && this.isAdmin(c)) { this.halt([this.s.agents[t.agentId]], 'halt'); t = this.task(a.id); }
      need(['todo', 'blocked'].includes(t.status), 'Stop the agent first.');
      const edits = Object.values(this.s.changes).some(x => x.taskId === t.id && open(x));
      this.put('tasks', { ...t, question: '', error: '', ...(edits ? leftover(by(c)) : { status: 'cancelled' }) }); this.feed(by(c), `cancelled “${t.title}”`, { taskId: t.id });
      for (const d of Object.values(this.s.tasks)) if (d.deps.includes(t.id)) this.put('tasks', { ...d, deps: d.deps.filter(x => x !== t.id) });
      this.batchDone(t);
    },
    'task.review': (c, a) => {
      const t = this.task(a.id); need(t.status === 'review', 'It is not in review.');
      const note = str(a.note, 2000).trim(); need(['approve', 'changes'].includes(a.verdict), 'Unknown verdict.'); need(note || a.verdict === 'approve', 'Say what should change.');
      const g = own(this.s.agents, t.check?.by); if (g) this.halt([g], 'review'); // a person never has to wait for a Checker
      this.judge(this.task(t.id), a.verdict, note, by(c));
    },
    'check.claim': (c, a) => {
      const t = this.task(a.id), g = this.ready(c, a.agentId); need(g.role === 'checker', 'Only a Checker does that.');
      need(t.status === 'review', 'It is not in review.'); need(!t.check, 'Another Checker has it.'); need(t.verdict?.kind !== 'person', 'It waits for a person.');
      this.put('tasks', { ...t, check: { by: g.id, ts: Date.now() } }); this.put('agents', { ...g, status: 'working', taskId: t.id, note: '' }); return this.s.tasks[t.id];
    },
    'check.finish': (c, a) => {
      const t = this.checked(a.id, c, a.agentId), note = str(a.note, 2000).trim(); need(['approve', 'changes', 'person'].includes(a.verdict), 'Unknown verdict.');
      need(note || a.verdict === 'approve', a.verdict === 'person' ? 'Say why a person should decide.' : 'Say what should change.');
      const enough = a.verdict === 'changes' && (t.rounds || 0) >= 2, gone = a.verdict === 'approve' && t.lost > 0, kind = enough || gone ? 'person' : a.verdict;
      this.judge(t, kind, enough ? `It went back twice and is still not right. Still open: ${note}` : gone ? `${t.lost} earlier edits of this task are no longer on record, so not everything could be checked. What is on record looked right. ${note}`.trim() : note, by(c, a.agentId)); this.free(a.agentId); return { verdict: kind };
    },
    'check.drop': (c, a) => {
      const t = this.checked(a.id, c, a.agentId), error = str(a.error, 600).trim(), checkFails = (t.checkFails || 0) + (error ? 1 : 0);
      if (error && checkFails >= 2) this.judge({ ...t, checkFails }, 'person', `The check did not work twice. The last time: ${error}`, by(c, a.agentId)); else this.put('tasks', { ...t, check: null, checkFails, ...(a.stopped === true ? { verdict: { kind: 'person', note: HALTED, ts: Date.now(), ...by(c) } } : {}) });
      this.free(a.agentId);
    },
    'check.again': (c, a) => {
      const t = this.task(a.id); need(t.status === 'review', 'It is not in review.');
      this.put('tasks', { ...t, verdict: null, rounds: 0, checkFails: 0, asked: Date.now() }); this.feed(by(c), `asked for another check of “${t.title}”`, { taskId: t.id });
    },
    'change.add': (c, a) => {
      const w = a.agentId && !own(this.s.agents, a.agentId) ? by(c) : this.who(c, a.agentId), t = a.taskId ? this.task(a.taskId) : null; // an agent can be removed while its last build still runs
      // An edit can land just after its task was stopped. It still has to be on record.
      need(!t || (a.agentId && (t.agentId === a.agentId || t.lastAgent === a.agentId || t.hands?.includes(a.agentId))), 'This task is no longer yours.');
      const id = /^c[0-9a-f]{12}$/.test(a.id) ? a.id : uid('c'), again = own(this.s.changes, id); if (again) { need(again.memberId === c.id, 'Not your change.'); return { id }; }
      const look = a.kind === 'look', big = v => typeof v === 'string' ? plain(v.slice(0, CHANGE_CHARS)) : null;
      const cut = [a.before, a.after].some(v => typeof v === 'string' && big(v) !== v); // only the exact text can be put back
      const v = this.put('changes', { id, ts: Date.now(), taskId: t?.id || null, ...w, kind: look ? 'look' : a.kind === 'script' ? 'script' : 'luau', path: str(a.path, 400), label: str(a.label, 200), before: big(a.before), after: big(a.after), canUndo: a.kind === 'script' && !cut && a.canUndo !== false, status: look ? 'looked' : 'pending' });
      if (!look && ['cancelled', 'done'].includes(t?.status)) this.put('tasks', { ...t, ...leftover(w), ...(t.status === 'done' ? { summary: t.summary, verdict: { kind: 'person', note: 'This edit arrived after the task was finished.', ts: Date.now(), ...w } } : {}) }); // it was still being made when the task was cancelled
      const size = x => (x.before?.length || 0) + (x.after?.length || 0), list = Object.values(this.s.changes); let total = list.reduce((n, x) => n + size(x), 0);
      for (const x of [...list.filter(x => !open(x)), ...list.filter(open)]) { if (total <= CHANGES_TOTAL) break; if (x.id !== v.id) { total -= size(x); this.forget(x); } }
      if (!look) this.feed(w, v.kind === 'script' ? `edited ${v.path}` : v.label || 'changed the place', { taskId: v.taskId, changeId: v.id }); return { id: v.id };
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
      if (!a.error) this.feed(by(c), `undid the edit to ${v.path}`, { changeId: v.id });
    },
    'msg.send': (c, a) => {
      const w = this.who(c, a.asAgent), text = str(a.text, 8000).trim(); need(text, 'Nothing to send.');
      const had = a.re && w.agentId && Object.values(this.s.messages).find(x => x.re === a.re && x.agentId === w.agentId); if (had) return had; // sent again after a lost connection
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
    'lock.release': (c, a) => { this.unlock(this.mine(c, a.agentId).id); },
    'room.update': (c, a) => {
      const p = {}; need(!('paused' in a) || this.isAdmin(c), this.onlyAdmin(a.paused));
      if ('brief' in a) p.brief = str(a.brief, 8000);
      if ('name' in a || 'autoApprove' in a) {
        need(this.isAdmin(c), 'Only the host can change that.');
        if ('name' in a) p.name = str(a.name, 60).trim() || this.s.room.name;
        if ('autoApprove' in a) p.autoApprove = !!a.autoApprove;
      }
      if ('paused' in a) { p.paused = !!a.paused; this.feed(by(c), p.paused ? 'paused the crew' : 'resumed the crew'); }
      this.setRoom(p);
    },
    'room.kick': (c, a) => {
      need(c.id === this.s.room.hostId && a.id !== c.id, 'Only the host can remove people.');
      need(own(this.s.members, a.id), 'They already left.');
      this.auth.banned[a.id] = this.auth.members[a.id] || true; delete this.auth.members[a.id]; this.auth.key = secret();
      const ws = this.conns.get(a.id); this.conns.delete(a.id); ws?.close(4003, 'removed');
      const name = this.s.members[a.id].name; this.drop(a.id);
      for (const g of Object.values(this.s.agents)) if (g.memberId === a.id) { this.unpin(g.id); this.del('agents', g.id); }
      this.del('members', a.id); this.feed(by(c), `removed ${name}`); this.emit('rekey');
    },
  };
  onlyAdmin(on) { return `Only ${this.admin}, the admin of this crew, can ${on ? 'pause' : 'resume'} everyone. You can pause your own agents.`; }
  settled(deps) { return deps.every(d => !this.s.tasks[d] || ['review', 'done'].includes(this.s.tasks[d].status)); }
  start(t, g, w) {
    this.put('tasks', { ...t, status: 'doing', haltedBy: null, agentId: g.id, lastAgent: g.id, hands: [...new Set([...(t.hands || []), g.id])].slice(-12), started: Date.now(), error: '', check: null, verdict: null, checkFails: 0 });
    this.put('agents', { ...g, status: 'working', taskId: t.id, note: '' });
    this.feed(w, `started “${t.title}”`, { taskId: t.id }); return this.s.tasks[t.id];
  }
  /** Whoever switched an agent off decides when it works again: the admin for the crew's sake, its person for their plan's. */
  mayWake(c, g) { const by = g.offBy; need(g.enabled || !by || by === c.id || !this.s.members[by] || (by !== g.memberId && this.isAdmin(c)), by === g.memberId ? `${this.name(by)} switched this agent off, so only they can switch it on.` : `${this.name(by)} switched this agent off, so only ${this.admin} can switch it on.`); }
  stopOne(c, g, why = 'halt') {
    const now = this.s.agents[g.id], t = own(this.s.tasks, now.taskId);
    if (t || now.status === 'working') this.feed(by(c), `stopped ${g.name}${t ? ` on “${t.title}”` : ''}`, { taskId: t?.id || null });
    this.halt([now], why, { status: 'blocked', question: '', error: `Stopped by ${this.name(c.id)}.`, haltedBy: c.id });
  }
  settle(taskId, status) { for (const v of Object.values(this.s.changes)) if (v.taskId === taskId && open(v)) this.put('changes', { ...v, status }); }

  /** A member is gone: give their running tasks and locks back to the crew. */
  drop(memberId) {
    clearTimeout(this.timers.get(memberId)); this.timers.delete(memberId);
    for (const g of Object.values(this.s.agents)) if (g.memberId === memberId) {
      const t = g.taskId && this.s.tasks[g.taskId];
      if (t?.status === 'doing') this.put('tasks', { ...t, status: 'todo', agentId: null }); else if (t?.check?.by === g.id) this.put('tasks', { ...t, check: null });
      this.hushed.delete(g.id); this.unlock(g.id); this.unpin(g.id); this.put('agents', { ...g, status: 'off', taskId: null, note: '' });
    }
  }

  // ---- connections ----
  listen(port, host = '127.0.0.1') {
    this.server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/plain' }); r.end('Crewbench hub'); });
    this.wss = new WebSocketServer({ server: this.server, path: '/hub', maxPayload: 2 * 1024 * 1024, perMessageDeflate: { threshold: 16384, zlibDeflateOptions: { level: 3 }, serverNoContextTakeover: true, clientNoContextTakeover: true } }); // a long crew's first state is several MB
    this.wss.on('connection', ws => this.accept(ws));
    this.wss.on('error', () => {});
    const beat = () => setInterval(() => { for (const ws of this.wss.clients) { if (ws.dead) ws.terminate(); else { ws.dead = true; ws.ping(); } } }, 20000);
    const { server, wss } = this;
    return new Promise((ok, no) => { const bad = e => { wss.close(); no(e); }; server.once('error', bad); server.listen(port, host, () => { server.off('error', bad); this.beat = beat(); for (const id of Object.keys(this.s.members)) if (!this.conns.has(id) && !this.timers.has(id)) this.timers.set(id, setTimeout(() => this.drop(id), this.graceMs)); ok(server.address().port); }); });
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
        // Before an app says who it is, it can ask whether this is really its host, at the address it called.
        if (m.op === 'who') return typeof m.n === 'string' && m.n.length >= 20 && typeof m.at === 'string' && (!this.here || this.here(m.at)) ? ws.send(JSON.stringify({ ev: 'host', proof: hostProof(this.knows(m.memberId), m.n, m.at) })) : ws.close(4004, 'not here');
        if (m.op !== 'auth') return ws.close(4001, 'sign in first');
        const why = this.login(m); if (why) return ws.close(4003, why);
        clearTimeout(late); me = { id: m.memberId }; const prev = this.conns.get(me.id); this.conns.set(me.id, ws); prev?.close(4009, 'opened elsewhere');
        clearTimeout(this.timers.get(me.id)); this.timers.delete(me.id);
        const was = this.s.members[me.id], v = Number.isInteger(m.v) && m.v > 0 ? Math.min(m.v, 999) : 1;
        this.put('members', { studio: null, engine: '', paused: null, ...was, id: me.id, v, name: this.callName(me.id, m.name), color: was?.color || COLORS[Object.keys(this.s.members).length % COLORS.length], online: true });
        for (const g of Object.values(this.s.agents)) if (g.memberId === me.id) {
          if (g.status === 'off') this.put('agents', { ...g, status: 'idle' });
          if (v >= 2) this.hushed.delete(g.id);
          // What an agent reserved in the moment it was stopped, and a check an old app knows nothing about.
          if (!g.taskId) this.unlock(g.id); else if (v < 2 && this.s.tasks[g.taskId]?.check?.by === g.id) this.halt([g], 'halt');
        }
        if (me.id === this.s.room.hostId) for (const o of Object.values(this.s.members)) if (o.id !== me.id && looks(o.name) === looks(this.s.members[me.id].name)) this.put('members', { ...o, name: this.callName(o.id, o.name) });
        if (!was) this.feed({ memberId: me.id, agentId: null }, 'joined the crew');
        return ws.send(JSON.stringify({ ev: 'hello', v: 3, state: this.s }));
      }
      if (this.conns.get(me.id) !== ws) return;
      const fn = Object.hasOwn(this.ops, m.op) ? this.ops[m.op] : null; let out;
      try { need(fn, 'Unknown request.'); need(!(this.size > MOST) || !GROWS.test(m.op), 'This crew’s file is full. Delete old notes, or start a new crew.'); out = { re: m.id, ok: true, data: fn(m.via === 'claude' ? { id: me.id, via: 'claude' } : { id: me.id }, m.args && typeof m.args === 'object' ? m.args : {}) ?? null }; }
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
  /** What this host shares with one person only. A newcomer has nothing but the invite. */
  knows(id) { const k = own(this.auth.members, id) || own(this.auth.banned, id); return typeof k === 'string' ? k : sha(this.auth.key); }
  /** Whom to leave the address for: those who still hold an unused invite, and members. A new address is for all of them, because it just cut off everybody who was here. */
  boxes(all = true) { return [sha(this.auth.key), ...Object.entries(this.auth.members).filter(([id]) => id !== this.s.room.hostId && (all || !this.conns.has(id))).map(([, k]) => k)].slice(0, 50); }
  /** Tells everybody else why this crew is closing. */
  goodbye(why) { for (const [id, ws] of this.conns) if (id !== this.s.room.hostId) ws.close(4003, why); }
  /** Nobody in a crew has a name that somebody else has. A second Ana gets a mark that always stays the same. */
  callName(id, want) {
    const n = unseen(str(want, 30)).replaceAll('#', '').trim() || 'Builder', taken = x => Object.values(this.s.members).some(m => m.id !== id && looks(m.name) === looks(x)); if (id === this.s.room.hostId || !taken(n)) return n; // the admin never gets a mark
    for (const k of [4, 6, 12]) { const x = `${n.slice(0, 29 - k)}#${id.slice(-k)}`; if (!taken(x)) return x; } return id;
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
    await new Promise(r => { if (!this.server) return r(); this.server.close(r); this.server.closeAllConnections(); });
  }
}
