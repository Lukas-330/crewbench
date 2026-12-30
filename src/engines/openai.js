// Any server that speaks the OpenAI chat format: Ollama and LM Studio on this computer, or a hosted one.
const TURNS = 300;
const flat = r => (r.content || []).map(c => c.type === 'text' ? c.text : '[picture: this model cannot see it]').join('\n').slice(0, 30000);
export async function runOpenAI({ settings, system, prompt, toolbox, signal, onText, onUsage, onLife }) {
  const base = settings.baseUrl.replace(/\/+$/, ''), messages = [{ role: 'system', content: system }, { role: 'user', content: prompt }];
  const halt = m => Object.assign(new Error(m), { halt: true });
  if (!settings.localModel) throw halt('Choose a model in Settings first.');
  for (let turn = 0; turn < TURNS; turn++) {
    const tools = toolbox.list().map(t => ({ type: 'function', function: { name: t.name, description: (t.description || '').slice(0, 1500), parameters: t.inputSchema } }));
    let res; try { res = await fetch(base + '/chat/completions', { method: 'POST', signal, headers: { 'content-type': 'application/json', ...(settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {}) }, body: JSON.stringify({ model: settings.localModel, messages, tools }) }); }
    catch (e) { if (signal.aborted) throw new Error('Stopped.'); throw halt(`Could not reach ${base}. Is the model server running? (${e.cause?.code || e.message})`); }
    if (!res.ok) throw halt(`The model server said ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const j = await res.json(), m = j.choices?.[0]?.message; if (!m) throw halt('The model server sent an empty answer.');
    onLife?.(); onUsage(j.usage?.total_tokens || 0); if (m.content?.trim()) onText(m.content);
    messages.push({ role: 'assistant', content: m.content || '', ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}) });
    if (!m.tool_calls?.length) return m.content || '';
    for (const c of m.tool_calls) {
      let a, r; try { a = typeof c.function.arguments === 'string' ? JSON.parse(c.function.arguments || '{}') : c.function.arguments; } catch { a = null; }
      r = a ? await toolbox.call(c.function.name, a) : { content: [{ type: 'text', text: 'The arguments were not valid JSON. Try again.' }] };
      if (signal.aborted) throw new Error('Stopped.');
      messages.push({ role: 'tool', tool_call_id: c.id, content: flat(r) });
    }
    if (toolbox.over) return m.content || '';
  }
  throw Object.assign(new Error(`It used all ${TURNS} steps of one run without finishing.`), { stall: true });
}
