// Ways for friends to reach the hub on this computer.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveDirect } from './util.js';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
export const lanUrls = port => Object.values(os.networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')).map(i => `ws://${i.address}:${port}/hub`);
const exeName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared', localBin = dir => path.join(dir, 'bin', exeName);
const RELEASES = { 'win32-x64': 'cloudflared-windows-amd64.exe', 'win32-arm64': 'cloudflared-windows-amd64.exe', 'darwin-arm64': 'cloudflared-darwin-arm64.tgz', 'darwin-x64': 'cloudflared-darwin-amd64.tgz' };
export const canGetCloudflared = Object.hasOwn(RELEASES, `${process.platform}-${process.arch}`);
/** The Mac release is a .tgz with one program in it. */
function unpack(tgz) {
  const tar = zlib.gunzipSync(tgz, { maxOutputLength: 300e6 });
  for (let at = 0; at + 512 <= tar.length;) { const name = tar.toString('utf8', at, at + 100).replace(/\0.*$/s, ''), size = parseInt(tar.toString('utf8', at + 124, at + 136), 8) || 0; if (path.posix.basename(name) === 'cloudflared' && size) return tar.subarray(at + 512, at + 512 + size); at += 512 + Math.ceil(size / 512) * 512; }
  throw new Error('The cloudflared download did not contain the program.');
}
export function findCloudflared(dir) {
  const dirs = [path.join(dir, 'bin'), ...(process.env.PATH || '').split(path.delimiter), 'C:\\Program Files (x86)\\cloudflared', 'C:\\Program Files\\cloudflared', path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links'), '/opt/homebrew/bin', '/usr/local/bin'];
  return dirs.map(d => path.join(d, exeName)).find(f => fs.existsSync(f)) || null;
}
/** Fetches Cloudflare's own release without admin rights and checks it against the published checksum. */
export async function getCloudflared(dir, fetcher = fetch, system = `${process.platform}-${process.arch}`) {
  const name = Object.hasOwn(RELEASES, system) ? RELEASES[system] : null; if (!name) throw new Error('Install cloudflared yourself on this system, then restart Crewbench.');
  const rel = await fetcher('https://api.github.com/repos/cloudflare/cloudflared/releases/latest', { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(20000) }).then(r => r.json(), () => null), a = rel?.assets?.find(x => x.name === name), want = /^sha256:([0-9a-f]{64})$/.exec(a?.digest || '')?.[1];
  if (!want || !a.browser_download_url.startsWith('https://github.com/cloudflare/cloudflared/releases/download/') || a.size > 150e6) throw new Error('Could not find the official cloudflared download. Try again later.');
  const r = await fetcher(a.browser_download_url, { signal: AbortSignal.timeout(300000) }).catch(() => null); if (!r?.ok) throw new Error('The cloudflared download did not finish. Try again.');
  const data = Buffer.from(await r.arrayBuffer()); if (crypto.createHash('sha256').update(data).digest('hex') !== want) throw new Error('The cloudflared download did not match its checksum, so it was thrown away.');
  const f = localBin(dir); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', name.endsWith('.tgz') ? unpack(data) : data, { mode: 0o755 }); fs.renameSync(f + '.tmp', f); return rel.tag_name;
}
export function openTunnel(port, onDown, dir, signal) {
  const bin = findCloudflared(dir); if (!bin) return Promise.reject(new Error('cloudflared is not installed yet.'));
  const p = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  const stop = () => p.kill(); signal?.addEventListener('abort', stop); if (signal?.aborted) stop();
  return new Promise((ok, no) => {
    let log = '', url = null, up = false, dead = false; const t = setTimeout(() => { stop(); no(new Error('The internet link did not open in time. Try again.')); }, 40000);
    // Nobody should look the name up before it exists, so the invite waits for it. Networks that block other name servers get it after a moment anyway.
    const ready = async host => { const nap = ms => new Promise(r => setTimeout(r, ms)), end = Date.now() + 15000; let found = false; while (!found && !dead && Date.now() < end) { found = await Promise.race([resolveDirect(host).then(() => true, () => false), nap(end - Date.now()).then(() => false)]); if (!found) await nap(800); } if (!dead) { up = true; ok({ url, stop }); } };
    p.stderr.on('data', d => { if (url) return; log += d; const m = /https:\/\/([\w-]+\.trycloudflare\.com)/.exec(log); if (m && m[1] !== 'api.trycloudflare.com') { url = `wss://${m[1]}/hub`; clearTimeout(t); ready(m[1]); } });
    p.on('error', e => { dead = true; clearTimeout(t); no(e); }); p.on('exit', () => { dead = true; clearTimeout(t); up ? onDown() : no(new Error('cloudflared stopped before the link was ready.')); });
  });
}
