// What an agent can do. Crew tools go to the shared room; Studio tools go through here so that
// reserved paths are respected and every edit lands in Review.
import { normPath, overlaps, own, uid } from './util.js';
import { ROLES } from './roles.js';
import { textOf } from './studio.js';

const LOOK = ['search_game_tree', 'script_search', 'script_grep', 'script_read', 'inspect_instance', 'get_studio_state', 'get_console_output', 'screen_capture', 'get_best_practices', 'list_roblox_skills', 'get_roblox_skill', 'search_asset'];
const EDIT = ['multi_edit', 'execute_luau', 'insert_asset'];
const PLAY = ['start_stop_play', 'character_navigation', 'user_keyboard_input', 'user_mouse_input'];
const MAKE = ['generate_mesh', 'generate_material', 'generate_texture', 'generate_procedural_model', 'wait_job_finished'];
// Arguments that would let an agent read files from this computer or press buttons in other plugins.
const HIDE = ['studio_id', 'plugin_gui_id', 'hintImage', 'attachedImageUri'];
// Every agent pays for tool descriptions, and Studio repeats these paragraphs on most tools. The role text says it once.
const REPEATED = /^(Before planning|Before you answer|During a playtest this tool)/;
export const brief = t => (t || '').split(/\n\s*\n/).filter(p => !REPEATED.test(p.trim())).join('\n\n').trim();
const slim = (k, v) => k === 'datamodel_type' ? { type: v.type, enum: v.enum, description: 'Edit is the place itself. Client and Server exist only during a playtest.' } : v;
const LUAU_EXTRA = { purpose: { type: 'string', description: 'What this does, in a few plain words for the people, such as: builds the pond' }, only_looks: { type: 'boolean', description: 'true when the code only reads and changes nothing' } };
// Code that claims to only look is recorded anyway unless every part of it is known to be harmless.
const TOKENS = /--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|\[(=*)\[[\s\S]*?\]\2\]|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`/g;
const WORDS = 'and or not if elseif while until return in do then else end local function for repeat'.split(' ');
const PLAIN = 'print warn tostring tonumber type typeof ipairs pairs next select unpack assert error rawget rawequal rawlen'.split(' ');
const LIBS = 'math string table utf8 bit32 os Vector3 Vector2 CFrame Color3 UDim2 UDim BrickColor Region3 RaycastParams OverlapParams NumberRange Ray'.split(' ');
const READS = /^(Get\w*|Find\w*|Is\w*|WaitForChild|QueryDescendants|Raycast|Blockcast|Spherecast|JSONEncode|To\w*|PointTo\w*|VectorTo\w*|Inverse|Lerp|Dot|Cross|Angle|FuzzyEq|format|sub|lower|upper|len|gsub|gmatch|match|find|rep|split|byte|reverse)$/;
export function onlyLooks(code) {
  let sure = true; const c = code.replace(TOKENS, t => { if (t[0] === '`' && t.includes('{')) sure = false; return t.startsWith('--') ? ' ' : ' "" '; });
  const defined = [...c.matchAll(/\bfunction\s+(\w+)\s*\(/g)].map(m => m[1]);
  if (!sure || /[)\]]\s*[({]|[)\]]\s*""\s*[^\s\]),;}]?\s*\(/.test(c) || /[.\]]\s*\w*\s*(?:[-+*/%^]|\/\/|\.\.)?=(?!=)/.test(c.replace(/[~<>=]=/g, ' '))) return false; // calls on results, and writing into anything
  if (/\.\s*(Destroy|Remove|Clear|Clone|Set|Fill|Write|Move|Pivot|Add|Insert|Load|Apply|Fire|Invoke|Undo|Redo)\w*(?!\w*\s*\()/.test(c.replace(/\btable\s*\.\s*\w+/g, ' '))) return false; // passing a changing method around
  for (const m of c.matchAll(/(?:(\w+)\s*(\.)\s*|(:)\s*)?\b([A-Za-z_]\w*)\s*(?=[({]|"")/g)) {
    const [, owner, dot, colon, name] = m;
    if (colon ? !READS.test(name) : dot ? !(LIBS.includes(owner) || (owner === 'task' && name === 'wait')) : !(WORDS.includes(name) || PLAIN.includes(name) || defined.includes(name) || (name === 'pcall' && /^\s*\(\s*function\b/.test(c.slice(m.index + m[0].length))))) return false;
  }
  return ![...PLAIN, ...LIBS].some(n => new RegExp(`\\b(?:local|function)\\s+(?:\\w+\\s*,\\s*)*${n}\\b|(?:^|[;\\s])${n}\\s*=(?!=)`).test(c));
}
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
const PLAN = { name: 'plan_tasks', description: 'Hand out work to the crew. Tasks start at once unless they wait for others.', inputSchema: O({ tasks: { type: 'array', items: O({ title: S('Short title'), detail: S('Everything the agent needs: what to build, exact paths it owns, names to use, how to tell it is done'), role: { type: 'string', enum: Object.keys(ROLES).filter(r => r !== 'lead') }, agent_id: S('Only when one particular agent must do it'), after: { type: 'array', items: { type: 'integer' }, description: 'Positions in this list, from 0, that must finish first' } }, ['title', 'detail', 'role']) } }, ['tasks']) };
const WORK = [
  { name: 'request_help', description: 'Create one task for another agent, for example a bug you found or a part outside your role.', inputSchema: O({ title: S('Short title'), detail: S('What is needed and why'), role: { type: 'string', enum: Object.keys(ROLES).filter(r => r !== 'lead') } }, ['title', 'detail', 'role']) },
  { name: 'ask_person', description: 'Ask the people a question you cannot settle yourself. Your task stops and starts again with the answer.', inputSchema: O({ question: S('One clear question') }, ['question']) },
  { name: 'finish_task', description: 'Call once when the task is complete.', inputSchema: O({ summary: S('What you made and how to try it, in plain words') }, ['summary']) },
];

const ok = v => ({ content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 1) }] });
const bad = v => ({ isError: true, content: [{ type: 'text', text: v }] });
export const plainSource = text => text.split('\n').map(l => l.replace(/^\s*\d+→/, '')).join('\n');
export const numbered = text => text.split('\n').every(l => l === '' || /^\s*\d+→/.test(l));

/** Finds an instance without guessing: every step must exist. */
export const removeLuau = p => `local at = game
for _, name in ipairs({${p.split('.').map(s => JSON.stringify(s)).join(', ')}}) do at = at:FindFirstChild(name) if not at then error("Not found: " .. name) end end
if not at:IsA("LuaSourceContainer") or #at:GetChildren() > 0 then error("Not a plain script any more") end
at.Parent = nil
return "removed"`;

export class Toolbox {
  /** ctx: { link, studio, studioId(), agent, task|null, allowMake, playing:{by}, onNote, onEnd } */
  constructor(ctx) { Object.assign(this, ctx); this.seen = Date.now(); this.over = false; this.busy = new Set(); }
  /** Waits for edits that Studio is still making, so none goes unrecorded. */
  async settle(ms = 60000) { if (this.busy.size) await Promise.race([Promise.allSettled([...this.busy]), new Promise(r => setTimeout(r, ms).unref())]); }
  get lead() { return !this.task; }
  list() {
    const names = this.lead ? LOOK : [...LOOK, ...EDIT, ...PLAY, ...(this.allowMake && ['world', 'effects'].includes(this.agent.role) ? MAKE : [])];
    const studio = this.studioId() ? this.studio.tools.filter(t => names.includes(t.name)).map(t => {
      const properties = Object.fromEntries(Object.entries(t.inputSchema?.properties || {}).filter(([k]) => !HIDE.includes(k)).map(([k, v]) => [k, slim(k, v)]));
      if (t.name === 'execute_luau') Object.assign(properties, LUAU_EXTRA);
      return { name: t.name, description: brief(t.description), inputSchema: { ...t.inputSchema, type: 'object', properties, required: [...(t.inputSchema?.required || []).filter(k => !HIDE.includes(k)), ...(t.name === 'execute_luau' ? ['purpose'] : [])] } };
    }) : [];
    return [...CREW.filter(t => !this.lead || t.name !== 'reserve_paths'), ...(this.lead ? [PLAN] : WORK), ...studio];
  }
  async call(name, args) {
    args = args && typeof args === 'object' ? args : {};
    if (this.over) return bad('This task has ended. Stop here.');
    if (!this.list().some(t => t.name === name)) return bad(`There is no tool called ${name}.`);
    let r; try { r = Object.hasOwn(this.crew, name) ? ok(await this.crew[name](args) ?? 'Done.') : await this.track(this.inStudio(name, args)); } catch (e) { r = bad(e.message); }
    const mail = this.mail(); if (mail) r = { ...r, content: [...(r.content || []), { type: 'text', text: mail }] };
    return r;
  }
  track(p) { this.busy.add(p); const off = () => this.busy.delete(p); p.then(off, off); return p; }
  name(w) { const s = this.link.state, a = s.agents[w.agentId], m = s.members[w.memberId]; return a ? `${a.name} (${m?.name}'s agent)` : m?.name || 'Someone'; }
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
        tasks: Object.values(s.tasks).filter(t => ['todo', 'doing', 'blocked', 'review'].includes(t.status)).map(t => ({ id: t.id, title: t.title, role: t.role, status: t.status, by: s.agents[t.agentId]?.name })),
        reserved: Object.values(s.locks).map(l => ({ path: l.path, by: s.agents[l.agentId]?.name })), notes: Object.keys(s.notes),
        messages: Object.values(s.messages).slice(-12).map(m => ({ from: m.system ? 'Crewbench' : this.name(m), text: m.text.slice(0, 600) })) };
    },
    send_message: async a => { await this.link.call('msg.send', { text: a.text, to: a.to, asAgent: this.agent.id }); },
    read_note: a => { const n = this.link.state.notes; if (!Object.hasOwn(n, a.key)) throw new Error(`No note called “${a.key}”. There are: ${Object.keys(n).join(', ') || 'none yet'}.`); return n[a.key].text; },
    write_note: async a => { await this.link.call('note.set', { key: a.key, text: a.text, asAgent: this.agent.id }); },
    reserve_paths: a => this.link.call('lock.claim', { paths: a.paths, agentId: this.agent.id }),
    plan_tasks: async a => {
      const list = Array.isArray(a.tasks) ? a.tasks.slice(0, 20) : []; if (!list.length) throw new Error('Give at least one task.');
      list.forEach((t, i) => { if ((t.after || []).some(n => !Number.isInteger(n) || n < 0 || n >= i)) throw new Error(`Task ${i} may only wait for tasks listed before it.`); });
      const s = this.link.state; list.forEach((t, i) => {
        if (!String(t?.title || '').trim()) throw new Error(`Task ${i} needs a title. Nothing was created.`);
        const role = t.agent_id ? own(s.agents, t.agent_id)?.role : own(ROLES, t.role) && t.role;
        if (!role || role === 'lead') throw new Error(`Task ${i} needs ${t.agent_id ? 'an agent id from crew_status' : 'a valid role'}, not a Lead. Nothing was created.`);
      });
      const ids = [], batch = 'b' + Date.now().toString(36);
      try { for (const t of list) ids.push((await this.link.call('task.create', { title: t.title, detail: t.detail, role: t.role, forAgent: t.agent_id || null, deps: (t.after || []).map(n => ids[n]), batch, asAgent: this.agent.id })).id); }
      catch (e) { for (const id of ids.reverse()) await this.link.call('task.cancel', { id }).catch(() => {}); throw e; }
      return { created: ids };
    },
    request_help: async a => ({ created: (await this.link.call('task.create', { title: a.title, detail: a.detail, role: a.role, batch: this.task.batch, asAgent: this.agent.id })).id }),
    ask_person: async a => { if (!String(a.question || '').trim()) throw new Error('Write the question.'); await this.end('ask', a.question); return 'Your question is with the crew. Stop here; the task starts again with the answer.'; },
    finish_task: async a => { await this.end('finish', String(a.summary || '')); return 'Task finished. Stop here.'; },
  };
  async end(how, text) { await this.settle(); await this.stopPlay(); await this.onEnd(how, text); this.over = true; }
  async stopPlay() { if (this.playing.by !== this.agent.id) return; try { await this.studio.call(this.playing.studio, 'start_stop_play', { is_start: false }, 30000); } catch { /* Studio closed */ } this.playing.by = null; }

  async read(path) {
    const r = await this.studio.call(this.studioId(), 'script_read', { target_file: path, datamodel_type: 'Edit', should_read_entire_file: true });
    const t = textOf(r);
    if (r.isError) { if (/not found/i.test(t)) return null; throw new Error(t || 'Could not read the script.'); }
    return numbered(t) ? plainSource(t) : undefined; // undefined: exists, but shown in a form we cannot restore from
  }
  async inStudio(name, args) {
    const id = this.studioId(); if (!id) return bad('Roblox Studio is not connected on this computer.');
    args = Object.fromEntries(Object.entries(args).filter(([k]) => !HIDE.includes(k)));
    this.onNote?.(name, args);
    if (PLAY.includes(name)) {
      // Waiting here costs nothing, while asking again and again costs the agent a turn each time.
      for (const end = Date.now() + (this.playWaitMs ?? 150000); name === 'start_stop_play' && args.is_start && this.playing.by && this.playing.by !== this.agent.id && !this.over && Date.now() < end;) await new Promise(r => setTimeout(r, 250));
      if (this.over) return bad('This task has ended. Stop here.');
      if (this.playing.by && this.playing.by !== this.agent.id) return bad('Another agent is playtesting in this Studio. Do something else first.');
      if (name === 'start_stop_play') {
        if (args.is_start) { if (this.playing.by) return bad('Your playtest is already running.'); Object.assign(this.playing, { by: this.agent.id, studio: id }); }
        else if (this.playing.by !== this.agent.id) return bad('You did not start a playtest.');
        try { const r = await this.studio.call(id, name, args); if (!!args.is_start === !!r.isError) this.playing.by = null; return r; } catch (e) { if (args.is_start) this.playing.by = null; throw e; }
      }
    }
    if (name === 'multi_edit') {
      const path = normPath(args.file_path); if (!path) return bad('Give the script path.');
      await this.link.call('lock.claim', { paths: [path], agentId: this.agent.id });
      const before = await this.read(path), r = await this.studio.call(id, name, { ...args, file_path: path, datamodel_type: 'Edit' });
      if (!r.isError) {
        let after; try { after = await this.read(path); } catch { after = undefined; }
        await this.record({ kind: 'script', path, before: before ?? null, after: after ?? null, canUndo: before !== undefined && typeof after === 'string' });
      }
      return r;
    }
    if (name === 'insert_asset') {
      const parent = normPath(args.parentPath || 'Workspace'); this.clear(parent, true);
      const r = await this.studio.call(id, name, args);
      if (!r.isError) await this.record({ kind: 'luau', path: parent, label: `inserted ${args.assetName || 'asset ' + args.assetId}`, after: `Asset ${args.assetId} into ${parent}` });
      return r;
    }
    if (name === 'execute_luau') {
      // Luau can touch anything, so this is a check for honest mistakes, not a sandbox.
      const code = String(args.code || '');
      for (const l of Object.values(this.link.state.locks)) if (l.agentId !== this.agent.id && code.includes(l.path)) return bad(`${l.path} is reserved by ${this.link.state.agents[l.agentId]?.name}. Work on something else or message them.`);
      const { purpose, only_looks: looks, ...rest } = args, why = String(purpose || '').trim().slice(0, 120);
      const r = await this.studio.call(id, name, rest, 300000);
      if (looks === true && onlyLooks(code)) return r;
      if (!['Client', 'Server'].includes(args.datamodel_type)) await this.record({ kind: 'luau', path: '', label: (why ? `build script: ${why}` : 'ran a build script') + (r.isError ? ' (stopped with an error)' : ''), after: code });
      return r;
    }
    const r = await this.studio.call(id, name, args, 300000);
    if (name.startsWith('generate_') && !r.isError) await this.record({ kind: 'luau', path: '', label: `used ${name.replaceAll('_', ' ')}`, after: JSON.stringify(args, null, 1) });
    return r;
  }
  clear(path, parentOnly) { for (const l of Object.values(this.link.state.locks)) if (l.agentId !== this.agent.id && (parentOnly ? path === l.path || path.startsWith(l.path + '.') : overlaps(path, l.path))) throw new Error(`${l.path} is reserved by ${this.link.state.agents[l.agentId]?.name}.`); }
  async record(c) { try { await this.link.sure('change.add', { id: uid('c'), ...c, taskId: this.task?.id, agentId: this.agent.id }); } catch (e) { throw new Error(`The edit was made, but it could not be added to Review: ${e.message}`); } }
}

/** Puts a script back the way it was, only if nobody has edited it since. */
export async function undoChange(studio, id, v) {
  const read = async () => { const r = await studio.call(id, 'script_read', { target_file: v.path, datamodel_type: 'Edit', should_read_entire_file: true }); if (r.isError) throw new Error('The script is gone or was moved.'); return plainSource(textOf(r)); };
  if (await read() !== v.after) throw new Error('Someone edited this script afterwards, so it was left alone.');
  const r = v.before === null ? await studio.call(id, 'execute_luau', { code: removeLuau(v.path), datamodel_type: 'Edit' })
    : await studio.call(id, 'multi_edit', { file_path: v.path, datamodel_type: 'Edit', edits: [{ old_string: v.after, new_string: v.before }] });
  if (r.isError) throw new Error(textOf(r).slice(0, 250) || 'Studio refused the undo.');
}
