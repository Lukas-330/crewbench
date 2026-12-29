// The small MCP endpoint that Claude Code connects to. One secret token per run.
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
export async function handleMcp(req, body, find) {
  const token = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1], box = token && find(token);
  if (!box) return { status: 401, body: { error: 'unknown run' } };
  if (req.method !== 'POST') return { status: 405 };
  let m; try { m = JSON.parse(body); } catch { return { status: 400, body: { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } } }; }
  if (m?.id === undefined) return { status: 202 };
  const ok = result => ({ status: 200, body: { jsonrpc: '2.0', id: m.id, result } });
  if (m.method === 'initialize') return ok({ protocolVersion: VERSIONS.includes(m.params?.protocolVersion) ? m.params.protocolVersion : VERSIONS[1], capabilities: { tools: {} }, serverInfo: { name: 'crewbench', version: '1.0.0' } });
  if (m.method === 'ping') return ok({});
  if (m.method === 'tools/list') return ok({ tools: box.list() });
  if (m.method === 'tools/call') return ok(await box.call(m.params?.name, m.params?.arguments));
  return { status: 200, body: { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } } };
}
