// What an agent can do. Crew tools go to the shared room; Studio tools go through here so that
// reserved paths are respected and every edit lands in Review.
import { normPath, overlaps, own, uid } from './util.js';
import { ROLES, HANDS } from './roles.js';
import { textOf } from './studio.js';
import { onlyLooks } from './looks.js';
export { onlyLooks };

export const LOOK = ['search_game_tree', 'script_search', 'script_grep', 'script_read', 'inspect_instance', 'get_studio_state', 'get_console_output', 'screen_capture', 'get_best_practices', 'list_roblox_skills', 'get_roblox_skill', 'search_asset'];
export const EDIT = ['multi_edit', 'execute_luau', 'insert_asset'];
export const PLAY = ['start_stop_play', 'character_navigation', 'user_keyboard_input', 'user_mouse_input'];
export const MAKE = ['generate_mesh', 'generate_material', 'generate_texture', 'generate_procedural_model', 'wait_job_finished'];
// Arguments that would let an agent read files from this computer or press buttons in other plugins.
const HIDE = ['studio_id', 'plugin_gui_id', 'hintImage', 'attachedImageUri'];
// Every agent pays for tool descriptions, and Studio repeats these paragraphs on most tools. The role text says it once.
const REPEATED = /^(Before planning|Before you answer|During a playtest this tool)/;
export const brief = t => (t || '').split(/\n\s*\n/).filter(p => !REPEATED.test(p.trim())).join('\n\n').trim();
const slim = (k, v) => k === 'datamodel_type' ? { type: v.type, enum: v.enum, description: 'Edit is the place itself. Client and Server exist only during a playtest.' } : v;
const LUAU_EXTRA = { purpose: { type: 'string', description: 'What this does, in a few plain words for the people, such as: builds the pond' }, only_looks: { type: 'boolean', description: 'true when the code only reads and changes nothing' } };
const O = (properties, required = []) => ({ type: 'object', properties, required });
const S = d => ({ type: 'string', description: d });
const L = d => ({ type: 'array', items: { type: 'string' }, description: d });

const CREW = [
  { name: 'crew_status', description: 'See the people, agents, open tasks, reserved paths, notes and latest messages of the whole crew.', inputSchema: O({}) },
  { name: 'send_message', description: 'Write to the crew chat, or to one agent by id. Agents working right now see it on their next step.', inputSchema: O({ text: S('The message'), to: S('Agent id, or leave out for everyone') }, ['text']) },
  { name: 'read_note', description: 'Read one shared note, such as agreed names or the design.', inputSchema: O({ key: S('Title of the note') }, ['key']) },
  { name: 'write_note', description: 'Create or replace a shared note that every agent can read. Use it for agreed names, interfaces and decisions.', inputSchema: O({ key: S('Short title'), text: S('The whole note') }, ['key', 'text']) },
  { name: 'reserve_paths', description: 'Reserve instances or scripts before changing them so no other agent touches them. Covers everything inside. Released when your task ends.', inputSchema: O({ paths: L('Full paths such as Workspace.Shop or ServerScriptService.Economy') }, ['paths']) },
];
const CHECK = [
  { name: 'read_changes', description: 'Read the work you are checking: the task, what its agent says about it, the notes, and every change with the lines that differ. Long work comes in parts; the end of each part says what is still to read.', inputSchema: O({ from: { type: 'integer', description: 'Where to go on, as the last part said' } }) },
  { name: 'decide', description: 'Give your verdict, once, at the end. approve: it is sound. changes: it goes back to its agent with your note. person: a person has to decide, and your note says why.', inputSchema: O({ verdict: { type: 'string', enum: ['approve', 'changes', 'person'] }, note: S('For changes: script, line and what right looks like. For person: what they have to decide. For approve: one short sentence') }, ['verdict']) },
];
const PLAN = { name: 'plan_tasks', description: 'Hand out work to the crew. Tasks start at once unless they wait for others.', inputSchema: O({ tasks: { type: 'array', items: O({ title: S('Short title'), detail: S('Everything the agent needs: what to build, exact paths it owns, names to use, how to tell it is done'), role: { type: 'string', enum: HANDS }, agent_id: S('Only when one particular agent must do it'), after: { type: 'array', items: { type: 'integer' }, description: 'Positions in this list, from 0, that must finish first' } }, ['title', 'detail', 'role']) } }, ['tasks']) };
const WORK = [
  { name: 'request_help', description: 'Create one task for another agent, for example a bug you found or a part outside your role.', inputSchema: O({ title: S('Short title'), detail: S('What is needed and why'), role: { type: 'string', enum: HANDS } }, ['title', 'detail', 'role']) },
  { name: 'ask_person', description: 'Ask the people a question you cannot settle yourself. Your task stops and starts again with the answer.', inputSchema: O({ question: S('One clear question') }, ['question']) },
  { name: 'finish_task', description: 'Call once when the task is complete.', inputSchema: O({ summary: S('What you made and how to try it, in plain words') }, ['summary']) },
];

const ok = v => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 1) }] });
const bad = v => ({ isError: true, content: [{ type: 'text', text: v }] });
export const plainSource = text => text.split('\n').map(l => l.replace(/^\s*\d+→/, '')).join('\n');
export const numbered = text => text.split('\n').every(l => l === '' || /^\s*\d+→/.test(l));

const lines = (text, mark) => text.split('\n').map(l => mark + l).join('\n');
/** Only the lines that differ, each with a little around it. */
export function diff(before, after, around = 2) {
  const a = before.split('\n'), b = after.split('\n'); let s = 0, e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e), y = b.slice(s, b.length - e), n = x.length, m = y.length, out = []; // out: [mark, line, its number in the new script]
  if (!n && !m) return '(no difference)';
  if (n * m <= 4e6) {
    const w = m + 1, L = new Uint16Array((n + 1) * w); let i = 0, j = 0;
    for (let p = n - 1; p >= 0; p--) for (let q = m - 1; q >= 0; q--) L[p * w + q] = x[p] === y[q] ? L[(p + 1) * w + q + 1] + 1 : Math.max(L[(p + 1) * w + q], L[p * w + q + 1]);
    while (i < n || j < m) if (i < n && j < m && x[i] === y[j]) { out.push([' ', x[i], s + j + 1]); i++; j++; } else if (i < n && (j === m || L[(i + 1) * w + j] >= L[i * w + j + 1])) out.push(['-', x[i++], s + j + 1]); else out.push(['+', y[j], s + ++j]);
  } else out.push(...x.map(l => ['-', l, s + 1]), ...y.map((l, j) => ['+', l, s + j + 1]));
  out.unshift(...a.slice(Math.max(0, s - around), s).map((l, i, k) => [' ', l, s - k.length + i + 1])); out.push(...a.slice(a.length - e, a.length - e + around).map((l, i) => [' ', l, b.length - e + i + 1]));
  const keep = new Uint8Array(out.length); out.forEach((o, i) => { if (o[0] !== ' ') for (let k = Math.max(0, i - around); k <= Math.min(out.length - 1, i + around); k++) keep[k] = 1; });
  return out.map((o, i) => !keep[i] ? null : (keep[i - 1] ? '' : `@@ line ${o[2]}\n`) + o[0] + o[1]).filter(l => l !== null).join('\n');
}
const known = new WeakMap(), CUT = 100000; // the hub keeps this many characters of a script
function shown(c) {
  if (known.has(c)) return known.get(c); let t;
  if (c.kind !== 'script') t = c.after ? lines(c.after, '|') : '(nothing more on record)';
  else if (typeof c.after !== 'string') t = `The result could not be read back, so look at the script itself.${c.before ? '\nBefore:\n' + lines(c.before, '-') : ''}`;
  else t = typeof c.before === 'string' ? diff(c.before, c.after) : 'New script, or one that was not on record before:\n' + lines(c.after, '+');
  if (c.kind === 'script' && [c.before, c.after].some(v => v?.length >= CUT)) t += '\n(Too long to keep whole. Look at the script itself for the rest.)';
  known.set(c, t); return t;
}
const PAGE = 36000, whose = (s, w) => { const a = s.agents[w?.agentId], m = s.members[w?.memberId]; return (a ? `${a.name} (${m?.name}'s agent)` : m?.name || 'Someone who left').replace(/\s+/g, ' '); };
/** Everything there is to know about one piece of work. Lines written by others carry a mark, so none of them can pass for a heading. */
export function workText(s, t) {
  const mine = Object.values(s.changes).filter(c => c.taskId === t.id), all = mine.filter(c => c.kind !== 'look'), looked = mine.filter(c => c.kind === 'look'), head = c => `${c.path || c.label || 'a change'}${c.path && c.label ? `, ${c.label}` : ''}`.replace(/\s+/g, ' ');
  return [`Task: ${t.title.replace(/\s+/g, ' ')}`, `Asked for by ${whose(s, t.by)}. Made by ${s.agents[t.lastAgent] ? whose(s, { agentId: t.lastAgent, memberId: s.agents[t.lastAgent].memberId }) : 'an agent that has left'}.`,
    `\nWhat was asked:\n${lines(t.detail || t.title, '> ')}`, `\nWhat its agent says about the result:\n${lines(t.summary || '(nothing)', '> ')}`,
    ...(t.notes.length ? ['\nNotes on the task, oldest first:', ...t.notes.map(n => lines(`${whose(s, n)}: ${n.text}`, '> '))] : []),
    `\nChanges on record: ${all.length}${t.lost ? `. ${t.lost} earlier ones were dropped to save space, so this is not everything` : ''}`, ...all.map((c, i) => `\n=== Change ${i + 1} of ${all.length}: ${head(c)} ===\n${c.status === 'undone' ? '(a person has undone this one)' : (c.status === 'reworking' ? '(from before the work was sent back)\n' : '') + shown(c)}`),
    ...(looked.length ? [`\nCode that should only have looked around, ${looked.length} in all. An automatic filter found nothing in it that changes the place. Say so if you see something:`, ...looked.map((c, i) => `\n=== Look ${i + 1} of ${looked.length}: ${head(c)} ===\n${lines((c.after || '').slice(0, 1500), '> ')}${(c.after || '').length > 1500 ? '\n> …' : ''}`)] : [])].join('\n');
}
/** One part of a long text, small enough for a single answer. */
export function part(text, from = 0, how = n => `Call read_changes with from ${n}.`) {
  const at = Math.min(text.length, Math.max(0, Math.floor(Number(from)) || 0)); let end = Math.min(text.length, at + PAGE); const nl = text.lastIndexOf('\n', end - 1);
  if (end < text.length && nl > at + PAGE / 2) end = nl + 1;
  const h = at ? text.lastIndexOf('\n=== ', at) : -1, inside = h >= 0 ? text.slice(h + 1, text.indexOf('\n', h + 1)) : '';
  return { at, end, text: `${inside ? `(goes on inside ${inside})\n` : ''}${text.slice(at, end)}\n\n${end < text.length ? `Still to read: ${text.length - end} characters. ${how(end)}` : 'That is everything.'}` };
}

/** A playtest ends with the Studio it runs in. */
export const freePlay = (playing, studio) => { if (playing.by && playing.studio && studio?.gone?.(playing.studio)) playing.by = null; };
const ENDED = 'This task has ended. Stop here.', nap = ms => new Promise(r => setTimeout(r, ms));

/** Finds an instance without guessing: every step must exist. */
export const removeLuau = p => `local at = game
for _, name in ipairs({${p.split('.').map(s => JSON.stringify(s)).join(', ')}}) do at = at:FindFirstChild(name) if not at then error("Not found: " .. name) end end
if not at:IsA("LuaSourceContainer") or #at:GetChildren() > 0 then error("Not a plain script any more") end
at.Parent = nil
return "removed"`;

export class Toolbox {
  /** ctx: { link, studio, studioId(), agent, task|null, allowMake, playing:{by}, onNote(name, args, now), onEnd(how, text, verdict) }
   *  Optional: check (this run only checks the task), lost() (why its Studio can never come back, or ''), onLife() (called whenever something happens),
   *  via (see Link.call), studioWaitMs and playWaitMs. */
  constructor(ctx) { Object.assign(this, ctx); this.seen = Date.now(); this.over = false; this.busy = new Set(); this.had = !!this.studioId?.(); this.window = null; this.readTo = 0; this.text = ''; }
  /** Waits for edits that Studio is still making, so none goes unrecorded. */
  async settle(ms = 60000) { if (this.busy.size) await Promise.race([Promise.allSettled([...this.busy]), new Promise(r => setTimeout(r, ms).unref())]); }
  get lead() { return !this.task; }
  list() {
    this.had ||= !!this.studioId(); // from then on its tools stay, even while Studio is briefly away
    const names = this.lead ? LOOK : this.check ? [...LOOK, ...PLAY, 'execute_luau'] : [...LOOK, ...EDIT, ...PLAY, ...(this.allowMake && ['world', 'effects'].includes(this.agent.role) ? MAKE : [])];
    const studio = this.had ? this.studio.tools.filter(t => names.includes(t.name)).map(t => {
      const properties = Object.fromEntries(Object.entries(t.inputSchema?.properties || {}).filter(([k]) => !HIDE.includes(k)).map(([k, v]) => [k, slim(k, v)]));
      const luau = t.name === 'execute_luau'; if (luau && !this.check) Object.assign(properties, LUAU_EXTRA);
      return { name: t.name, description: brief(t.description) + (luau && this.check ? '\n\nYou can only look: in Edit, code that could change anything is refused. In Client and Server it runs during your own playtest.' : ''), inputSchema: { ...t.inputSchema, type: 'object', properties, required: [...(t.inputSchema?.required || []).filter(k => !HIDE.includes(k)), ...(luau && !this.check ? ['purpose'] : [])] } };
    }) : [];
    return [...CREW.filter(t => this.check ? ['crew_status', 'send_message', 'read_note'].includes(t.name) : !this.lead || t.name !== 'reserve_paths'), ...(this.lead ? [PLAN] : this.check ? CHECK : WORK), ...studio];
  }
  async call(name, args) {
    args = args && typeof args === 'object' ? args : {};
    if (this.over) return bad(ENDED); this.onLife?.();
    if (!this.list().some(t => t.name === name)) return bad(`There is no tool called ${name}.`);
    let r; try { r = Object.hasOwn(this.crew, name) ? ok(await this.crew[name](args) ?? 'Done.') : await this.track(this.inStudio(name, args)); } catch (e) { r = bad(e.message); } this.onLife?.();
    const mail = this.mail(); if (mail) r = { ...r, content: [...(r.content || []), { type: 'text', text: mail }] };
    return r;
  }
  track(p) { this.busy.add(p); const off = () => this.busy.delete(p); p.then(off, off); return p; }
  name(w) { return whose(this.link.state, w); }
  put(op, args) { return this.link.call(op, args, this.via); }
  mail() {
    const fresh = Object.values(this.link.state?.messages || {}).filter(m => m.ts > this.seen && m.agentId !== this.agent.id && !m.system && (!m.to || m.to === this.agent.id));
    if (!fresh.length) return ''; this.seen = Math.max(...fresh.map(m => m.ts));
    return 'New crew messages:\n' + fresh.slice(-8).map(m => `- ${this.name(m)}: ${m.text.slice(0, 1200)}`).join('\n');
  }
  crew = {
    crew_status: () => {
      const s = this.link.state;
      return { game: s.room.name, people: Object.values(s.members).map(m => ({ name: m.name, online: m.online, studio: m.studio?.name || 'not connected' })),
        agents: Object.values(s.agents).filter(a => a.enabled).map(a => ({ id: a.id, name: a.name, role: a.role, of: s.members[a.memberId]?.name, status: a.status, task: s.tasks[a.taskId]?.title })),
        tasks: Object.values(s.tasks).filter(t => ['todo', 'doing', 'blocked', 'review'].includes(t.status)).map(t => ({ id: t.id, title: t.title, role: t.role, status: t.status, by: s.agents[t.agentId]?.name, review: t.status !== 'review' ? undefined : t.check ? `${s.agents[t.check.by]?.name || 'A Checker'} is checking it` : t.verdict?.kind === 'person' ? 'waits for a person' : 'waits for a check' })),
        reserved: Object.values(s.locks).map(l => ({ path: l.path, by: s.agents[l.agentId]?.name })), notes: Object.keys(s.notes),
        messages: Object.values(s.messages).slice(-12).map(m => ({ from: m.system ? 'Crewbench' : this.name(m), text: m.text.slice(0, 600) })) };
    },
    send_message: async a => { await this.put('msg.send', { text: a.text, to: a.to, asAgent: this.agent.id }); },
    read_note: a => { const n = this.link.state.notes; if (!Object.hasOwn(n, a.key)) throw new Error(`No note called “${a.key}”. There are: ${Object.keys(n).join(', ') || 'none yet'}.`); return n[a.key].text; },
    write_note: async a => { await this.put('note.set', { key: a.key, text: a.text, asAgent: this.agent.id }); },
    reserve_paths: a => this.put('lock.claim', { paths: a.paths, agentId: this.agent.id }),
    plan_tasks: async a => {
      const list = Array.isArray(a.tasks) ? a.tasks.slice(0, 20) : []; if (!list.length) throw new Error('Give at least one task.');
      list.forEach((t, i) => { if ((t.after || []).some(n => !Number.isInteger(n) || n < 0 || n >= i)) throw new Error(`Task ${i} may only wait for tasks listed before it.`); });
      const s = this.link.state; list.forEach((t, i) => {
        if (!String(t?.title || '').trim()) throw new Error(`Task ${i} needs a title. Nothing was created.`);
        const role = t.agent_id ? own(s.agents, t.agent_id)?.role : own(ROLES, t.role) && t.role;
        if (!HANDS.includes(role)) throw new Error(`Task ${i} needs ${t.agent_id ? 'the id of an agent from crew_status' : 'a role'} that builds or tests, not a Lead or Checker. Nothing was created.`);
      });
      const ids = [], batch = 'b' + Date.now().toString(36);
      try { for (const t of list) ids.push((await this.put('task.create', { title: t.title, detail: t.detail, role: t.role, forAgent: t.agent_id || null, deps: (t.after || []).map(n => ids[n]), batch, asAgent: this.agent.id })).id); }
      catch (e) { for (const id of ids.reverse()) await this.put('task.cancel', { id }).catch(() => {}); throw e; }
      return { created: ids };
    },
    request_help: async a => ({ created: (await this.put('task.create', { title: a.title, detail: a.detail, role: a.role, batch: this.task.batch, asAgent: this.agent.id })).id }),
    ask_person: async a => { if (!String(a.question || '').trim()) throw new Error('Write the question.'); await this.end('ask', a.question); return 'Your question is with the crew. Stop here; the task starts again with the answer.'; },
    finish_task: async a => { await this.end('finish', String(a.summary || '')); return 'Task finished. Stop here.'; },
    read_changes: a => {
      const text = this.work(), p = part(text, a.from); if (text !== this.text) { this.text = text; this.readTo = 0; }
      if (p.at <= this.readTo) this.readTo = Math.max(this.readTo, p.end); return p.text;
    },
    decide: async a => {
      const note = String(a.note || '').trim(); if (!['approve', 'changes', 'person'].includes(a.verdict)) throw new Error('The verdict is approve, changes or person.');
      if (a.verdict !== 'approve' && !note) throw new Error(a.verdict === 'person' ? 'Say in the note what a person has to decide.' : 'Say in the note what should change.');
      // Nothing gets approved unseen, also not what was added while the Checker was reading.
      if (a.verdict === 'approve') { const text = this.work(); if (text !== this.text) throw new Error(this.text ? 'The work has changed since you read it. Read it again with read_changes first.' : 'Read the work with read_changes first.'); if (this.readTo < text.length) throw new Error(`There is more to read. Call read_changes with from ${this.readTo}, or choose person.`); }
      await this.end('decide', note, a.verdict); return 'Your verdict is in. Stop here.';
    },
  };
  work() { const s = this.link.state; return workText(s, s.tasks[this.task.id] || this.task); }
  async end(how, text, verdict) { await this.settle(); await this.stopPlay(); await this.onEnd(how, text, verdict); this.over = true; }
  async stopPlay() { if (this.playing.by !== this.agent.id) return; try { await this.studio.call(this.playing.studio, 'start_stop_play', { is_start: false }, 30000); } catch { /* Studio closed */ } this.playing.by = null; }

  /** The Studio window to work in now. A crash often takes less than a minute, so it is worth waiting for. */
  async there() {
    const now = () => this.lost?.() ? null : this.studioId();
    if (!now() && this.had && !this.lost?.()) {
      this.onNote?.('Waiting for Roblox Studio', {}, true); let n = 0;
      for (const end = Date.now() + (this.studioWaitMs ?? 120000); !now() && !this.over && !this.lost?.() && Date.now() < end;) { if (n++ % 5 === 0) this.studio.refresh?.(); this.onLife?.(); await nap(Math.min(200, Math.max(10, end - Date.now()))); }
    }
    const id = now(); if (!id) return null;
    if (this.window && this.window !== id) this.restarted = true; this.window = id; this.had = true; return id;
  }
  /** One call to Studio, which may close in the middle of it. */
  async ask(id, name, args, ms) {
    const left = async () => { await this.studio.refresh?.(); return Array.isArray(this.studio.studios) && !this.studio.studios.some(s => s.id === id); };
    try { const r = await this.studio.call(id, name, args, ms); if (!r?.isError || !await left()) return r; } catch (e) { if (!e.gone && !await left()) throw e; }
    this.window = null; throw new Error('Roblox Studio closed or restarted during this call, so it may not have been completed. Recent changes may be missing too. Look at what is there before you go on.');
  }
  /** For calls that change the place. Without an answer the change may still have happened, so it goes on record. */
  async make(id, name, args, entry, ms) {
    try { return await this.ask(id, name, args, ms); }
    catch (e) { await this.record({ ...entry, kind: 'luau', label: `${entry.label} (Studio gave no answer, so check whether it happened)` }); throw e; }
  }
  async read(path, id = this.studioId()) {
    const r = await this.ask(id, 'script_read', { target_file: path, datamodel_type: 'Edit', should_read_entire_file: true });
    const t = textOf(r);
    if (r.isError) { if (/not found/i.test(t)) return null; throw new Error(t || 'Could not read the script.'); }
    return numbered(t) ? plainSource(t) : undefined; // undefined: exists, but shown in a form we cannot restore from
  }
  async inStudio(name, args) {
    let id = await this.there(); if (this.over) return bad(ENDED);
    if (!id) return bad(this.lost?.() || (this.had ? 'Roblox Studio has not come back yet. Do what you can without it, or stop here and say that it has to be opened again.' : 'Roblox Studio is not connected on this computer.'));
    const r = await this.use(id, name, args);
    if (!this.restarted) return r; this.restarted = false;
    return { ...r, content: [...(r.content || []), { type: 'text', text: 'Roblox Studio was restarted since your last step. Recent changes may be missing, so look at what is there before you go on.' }] };
  }
  async use(id, name, args) {
    args = Object.fromEntries(Object.entries(args).filter(([k]) => !HIDE.includes(k)));
    this.onNote?.(name, args);
    if (PLAY.includes(name)) {
      // Waiting here costs nothing, while asking again and again costs the agent a turn each time.
      const taken = () => { freePlay(this.playing, this.studio); return this.playing.by && this.playing.by !== this.agent.id; };
      for (const end = Date.now() + (this.playWaitMs ?? 150000); name === 'start_stop_play' && args.is_start && taken() && !this.over && Date.now() < end;) { this.onLife?.(); await nap(250); }
      if (this.over) return bad(ENDED);
      if (taken()) return bad('Another agent is playtesting in this Studio. Do something else first.');
      id = this.studioId() || id; // it may have restarted during the wait
      if (name !== 'start_stop_play' && this.playing.by !== this.agent.id) return bad('Start a playtest first.');
      if (name === 'start_stop_play') {
        if (args.is_start) { if (this.playing.by) return bad('Your playtest is already running.'); Object.assign(this.playing, { by: this.agent.id, studio: id }); }
        else if (this.playing.by !== this.agent.id) return bad('You did not start a playtest.');
        try { const r = await this.ask(id, name, args); if (!!args.is_start === !!r.isError) this.playing.by = null; return r; } catch (e) { if (args.is_start) this.playing.by = null; throw e; }
      }
    }
    if (name === 'multi_edit') {
      const path = normPath(args.file_path); if (!path) return bad('Give the script path.');
      await this.put('lock.claim', { paths: [path], agentId: this.agent.id });
      const before = await this.read(path, id); if (this.over) return bad(ENDED); // stopped while it was reading
      const r = await this.make(id, name, { ...args, file_path: path, datamodel_type: 'Edit' }, { path, label: 'script edit', after: JSON.stringify(args.edits ?? null, null, 1) });
      if (!r.isError) {
        let after; try { after = await this.read(path, id); } catch { after = undefined; }
        await this.record({ kind: 'script', path, before: before ?? null, after: after ?? null, canUndo: before !== undefined && typeof after === 'string' });
      }
      return r;
    }
    if (name === 'insert_asset') {
      const parent = normPath(args.parentPath || 'Workspace'); this.clear(parent, true);
      const entry = { path: parent, label: `inserted ${args.assetName || 'asset ' + args.assetId}`, after: `Asset ${args.assetId} into ${parent}` }, r = await this.make(id, name, args, entry);
      if (!r.isError) await this.record({ ...entry, kind: 'luau' });
      return r;
    }
    if (name === 'execute_luau') {
      // Luau can touch anything, so this is a check for honest mistakes, not a sandbox.
      const code = String(args.code || ''), playing = ['Client', 'Server'].includes(args.datamodel_type);
      if (this.check) {
        freePlay(this.playing, this.studio);
        if (!playing) return bad('You can only look. Code runs in your own playtest only, with datamodel_type Client or Server, where nothing is kept. For the place itself use inspect_instance, search_game_tree, script_read and screen_capture.');
        if (this.playing.by !== this.agent.id) return bad('Start a playtest first.');
        return this.ask(id, name, { code, datamodel_type: args.datamodel_type }, 300000);
      }
      for (const l of Object.values(this.link.state.locks)) if (l.agentId !== this.agent.id && code.includes(l.path)) return bad(`${l.path} is reserved by ${this.link.state.agents[l.agentId]?.name}. Work on something else or message them.`);
      const { purpose, only_looks: looks, ...rest } = args, label = String(purpose || '').trim().slice(0, 120) ? `ran a build script: ${String(purpose).trim().slice(0, 120)}` : 'ran a build script';
      if (playing) return this.ask(id, name, { ...rest, code }, 300000);
      if (looks === true && onlyLooks(code)) { const r = await this.ask(id, name, { ...rest, code }, 300000); await this.record({ kind: 'look', path: '', label: String(purpose || '').trim().slice(0, 120) || 'looked around', after: code }); return r; }
      const r = await this.make(id, name, { ...rest, code }, { path: '', label, after: code }, 300000);
      await this.record({ kind: 'luau', path: '', label: label + (r.isError ? ' (stopped with an error)' : ''), after: code });
      return r;
    }
    if (!name.startsWith('generate_')) return this.ask(id, name, args, 300000);
    const entry = { path: '', label: `used ${name.replaceAll('_', ' ')}`, after: JSON.stringify(args, null, 1) }, r = await this.make(id, name, args, entry, 300000);
    if (!r.isError) await this.record({ ...entry, kind: 'luau' });
    return r;
  }
  clear(path, parentOnly) { for (const l of Object.values(this.link.state.locks)) if (l.agentId !== this.agent.id && (parentOnly ? path === l.path || path.startsWith(l.path + '.') : overlaps(path, l.path))) throw new Error(`${l.path} is reserved by ${this.link.state.agents[l.agentId]?.name}.`); }
  async record(c) { try { await this.link.edit({ id: uid('c'), ...c, taskId: this.task?.id, agentId: this.agent.id }, this.via); } catch (e) { throw new Error(`The edit was made, but it could not be added to Review: ${e.message}`); } }
}

/** Puts a script back the way it was, only if nobody has edited it since. */
export async function undoChange(studio, id, v) {
  const read = async () => { const r = await studio.call(id, 'script_read', { target_file: v.path, datamodel_type: 'Edit', should_read_entire_file: true }); if (r.isError) throw new Error('The script is gone or was moved.'); return plainSource(textOf(r)); };
  if (await read() !== v.after) throw new Error('Someone edited this script afterwards, so it was left alone.');
  const r = v.before === null ? await studio.call(id, 'execute_luau', { code: removeLuau(v.path), datamodel_type: 'Edit' })
    : await studio.call(id, 'multi_edit', { file_path: v.path, datamodel_type: 'Edit', edits: [{ old_string: v.after, new_string: v.before }] });
  if (r.isError) throw new Error(textOf(r).slice(0, 250) || 'Studio refused the undo.');
}
