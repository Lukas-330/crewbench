// Runs the person's own, unmodified Claude Code with their own sign-in. Built-in tools are off:
// the agent only gets the tools in tools.js, so it cannot read files or run commands on this computer.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function findClaude(custom) {
  const exe = process.platform === 'win32' ? ['claude.exe'] : ['claude'];
  const dirs = [path.join(os.homedir(), '.local', 'bin'), ...(process.env.PATH || '').split(path.delimiter), ...(process.platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin'])];
  if (process.platform === 'win32') for (const d of [...dirs, path.join(process.env.APPDATA || '', 'npm')]) dirs.push(path.join(d, 'node_modules', '@anthropic-ai', 'claude-code', 'bin'));
  for (const f of [process.platform !== 'win32' || /\.exe$/i.test(custom || '') ? custom : null, ...dirs.filter(Boolean).flatMap(d => exe.map(e => path.join(d, e)))]) { try { if (f && fs.statSync(f).isFile()) return f; } catch { /* next */ } }
  return null;
}
const env = () => { const e = { ...process.env }; for (const k of Object.keys(e)) if (/^CLAUDE(CODE$|_CODE_(?!OAUTH_TOKEN|GIT_BASH))/.test(k)) delete e[k]; return e; };
export function checkClaude(custom) {
  const bin = findClaude(custom); if (!bin) return Promise.resolve({ ok: false, need: 'install' });
  return new Promise(r => { try { execFile(bin, ['auth', 'status'], { windowsHide: true, timeout: 20000, env: env() }, err => r(err ? { ok: false, need: 'login', bin } : { ok: true, bin })); } catch { r({ ok: false, need: 'install' }); } });
}
const TURNS = 600;
/** Says what kind of trouble it was. halt: no other agent of this person can work either. stall: it was still going, so the task can simply go on. */
export function trouble(result, said) {
  if (result?.subtype === 'error_max_turns') return Object.assign(new Error(`It used all ${TURNS} steps of one run without finishing.`), { stall: true });
  const why = String(said || 'it ended without an answer').trim().replace(/\s+/g, ' ').slice(0, 500);
  if (/log ?in|auth|credential|401|403/i.test(why)) return Object.assign(new Error(`Claude Code needs you to sign in again: ${why}`), { halt: true });
  if (/limit|credit|billing|429/i.test(why)) return Object.assign(new Error(`Usage limit of your Claude account: ${why}`), { halt: true });
  return new Error(`Claude Code stopped with an error: ${why}`);
}
export function runClaude({ settings, system, prompt, mcp, dir, signal, onText, onUsage, onLife }) {
  const bin = findClaude(settings.claudePath); if (!bin) return Promise.reject(Object.assign(new Error('Claude Code is not installed yet. See Settings.'), { halt: true }));
  fs.mkdirSync(dir, { recursive: true });
  const cfg = path.join(dir, `mcp-${mcp.token.slice(0, 8)}.json`), sys = path.join(dir, `role-${mcp.token.slice(0, 8)}.txt`);
  fs.writeFileSync(cfg, JSON.stringify({ mcpServers: { crew: { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } } }), { mode: 0o600 }); fs.writeFileSync(sys, system);
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--mcp-config', cfg, '--tools', '', '--allowedTools', 'mcp__crew', '--permission-mode', 'dontAsk', '--system-prompt-file', sys, '--max-turns', String(TURNS)];
  args.push('--no-session-persistence', '--disable-slash-commands');
  if (settings.effort) args.push('--effort', settings.effort);
  if (settings.model) args.push('--model', settings.model);
  return new Promise((ok, no) => {
    const p = spawn(bin, args, { cwd: dir, windowsHide: true, env: { ...env(), MCP_TOOL_TIMEOUT: '620000' } });
    let buf = '', err = '', result = null, done = false;
    const stop = () => p.kill(); signal.addEventListener('abort', stop); if (signal.aborted) stop();
    const end = (e, v) => { if (done) return; done = true; signal.removeEventListener('abort', stop); fs.rmSync(cfg, { force: true }); fs.rmSync(sys, { force: true }); e ? no(e) : ok(v); };
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { let m; try { m = JSON.parse(buf.slice(0, i)); } catch { m = null; } buf = buf.slice(i + 1);
      if (m?.type === 'assistant') onLife?.();
      if (m?.type === 'assistant') for (const b of m.message?.content || []) if (b.type === 'text' && b.text.trim()) onText(b.text);
      if (m?.type === 'result') { result = m; onUsage((m.usage?.input_tokens || 0) + (m.usage?.output_tokens || 0) + (m.usage?.cache_creation_input_tokens || 0)); } } });
    p.stderr.on('data', d => { err = (err + d).slice(-1500); });
    p.on('error', e => end(Object.assign(new Error(`Claude Code did not start: ${e.message}`), { halt: true })));
    p.on('close', () => {
      if (signal.aborted) return end(new Error('Stopped.'));
      if (result && !result.is_error && result.subtype === 'success') return end(null, String(result.result || ''));
      end(trouble(result, result?.result || result?.errors?.join(' ') || err));
    });
    p.stdin.on('error', () => {}); p.stdin.end(prompt);
  });
}
