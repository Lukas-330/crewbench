// Stands in for Studio's MCP server: a few scripts in memory, same tool names and answer formats.
import readline from 'node:readline';
const scripts = new Map([['ServerScriptService.Economy', 'local coins = 0\nreturn coins']]);
const P = (props, required = []) => ({ type: 'object', properties: { studio_id: { type: 'string' }, ...props }, required: ['studio_id', ...required] });
const s = { type: 'string' };
const tools = [['script_read', P({ target_file: s, datamodel_type: s, should_read_entire_file: { type: 'boolean' } }, ['target_file'])], ['multi_edit', P({ file_path: s, className: s, edits: { type: 'array' }, datamodel_type: s }, ['file_path', 'edits'])], ['execute_luau', P({ code: s, datamodel_type: s }, ['code'])], ['start_stop_play', P({ is_start: { type: 'boolean' } }, ['is_start'])], ['user_mouse_input', P({ actions: { type: 'array' }, plugin_gui_id: s })], ['generate_mesh', P({ textPrompt: s, hintImage: s })], ['http_get', P({ url: s })], ['store_image', P({ filePath: s })], ['open_place', P({ file_path: s })]].map(([name, inputSchema]) => ({ name, description: name, inputSchema }));
const text = (t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });
const call = (n, a) => {
  if (n === 'list_roblox_studios') return text(JSON.stringify({ studios: [{ id: 'one', name: 'Test place', placeId: '55', universeId: '77', persistedToCloud: true, mode: 'Edit' }] }));
  if (a.studio_id !== 'one') return text('wrong studio', true);
  if (n === 'script_read') return scripts.has(a.target_file) ? text(scripts.get(a.target_file).split('\n').map((l, i) => `${String(i + 1).padStart(6)}→${l}`).join('\n')) : text(`Script not found at path: ${a.target_file}`, true);
  if (n === 'multi_edit') { let v = scripts.get(a.file_path); if (v === undefined && !a.className) return text('className required', true); v ??= ''; for (const e of a.edits) { if (!v.includes(e.old_string)) return text('old_string not found', true); v = v.replace(e.old_string, () => e.new_string); } scripts.set(a.file_path, v); return text('edited'); }
  if (n === 'execute_luau') { const m = /ipairs\(\{(.+?)\}\)/.exec(a.code); if (m) scripts.delete(JSON.parse(`[${m[1]}]`).join('.')); return text('ok'); }
  return text(JSON.stringify(a));
};
readline.createInterface({ input: process.stdin }).on('line', l => { const m = JSON.parse(l); if (m.id === undefined) return; const result = m.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fake' } } : m.method === 'tools/list' ? { tools } : call(m.params.name, m.params.arguments); process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\n'); }).on('close', () => process.exit());
