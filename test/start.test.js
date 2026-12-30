import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
const MAIN = path.join(import.meta.dirname, '..', 'src', 'main.js'), tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'crewbench-'));
/** Four ports in a row of ten that nobody uses. */
async function ports() { for (;;) { const p = 20000 + Math.floor(Math.random() * 40000), ok = await Promise.all([0, 1, 10, 11, 20, 30].map(d => new Promise(r => { const s = net.createServer(); s.once('error', () => r(false)); s.listen(p + d, '127.0.0.1', () => s.close(() => r(true))); }))); if (ok.every(Boolean)) return p; } }
function start(t, port, data) {
  const home = tmp(), p = spawn(process.execPath, [MAIN], { env: { ...process.env, HOME: home, USERPROFILE: home, CREWBENCH_PORT: port, CREWBENCH_HUB_PORT: port + 1, CREWBENCH_DATA: data, CREWBENCH_NO_OPEN: '1', CREWBENCH_NO_STUDIO: '1' }, windowsHide: true }); let out = ''; t.after(() => p.kill());
  const said = new Promise(r => { const on = d => { out += d; if (/Ctrl\+C|already running|still running|Close them/.test(out)) setTimeout(() => r(out), 60); }; p.stdout.on('data', on); p.stderr.on('data', on); p.on('exit', () => r(out)); }); return { p, said };
}
test('a second start opens the running one, another copy is named, another program is avoided', async t => {
  const port = await ports(), data = tmp(), one = await start(t, port, data).said; assert.match(one, /is running\. If no window/);
  const [again, other] = await Promise.all([start(t, port, data).said, start(t, port, tmp()).said]); assert.match(again, /already running at\s+http:\/\/127\.0\.0\.1:\d+\/#[\w-]{20,}/); assert.match(other, /still running on this computer/); assert.ok(!/at .*main\.js|EADDRINUSE/.test(again + other)); assert.ok(!/#/.test(other), 'no window token for a stranger');
});
test('a port that another program uses is left alone', async t => {
  const port = await ports(), srv = http.createServer((q, r) => r.end('hello')); await new Promise(r => srv.listen(port, '127.0.0.1', r)); t.after(() => srv.close()); const out = await start(t, port, tmp()).said; assert.match(out, new RegExp(`127\\.0\\.0\\.1:${port + 10}/#`));
});
