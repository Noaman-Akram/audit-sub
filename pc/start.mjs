// PC launcher: while this PC is on, it tells the panel every minute how many accounts it can take and which of its tools have
// room (Codex logins, Antigravity). The panel's allocator then moves accounts here, and moves them back when the PC goes quiet.
// Uses Codex logins on this PC (desktop app login + extra ones from ADD-CODEX.bat), then Antigravity when Codex is capped.
// Nothing here is uploaded: logins stay in this PC's folders. Updates itself from GitHub (git pull) and restarts.
import { spawn, spawnSync } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path';
import readline from 'readline'; import { fileURLToPath } from 'url';
import net from 'net';
// one runner per PC: a second copy (e.g. autostart plus a manual start) would claim the same accounts twice
await new Promise(res => net.createServer().once('error', () => { console.log('The audit runner is already running on this PC. This window can be closed.'); setTimeout(() => process.exit(2), 600000); }).listen(47831, '127.0.0.1', res));
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))), envFile = path.join(root, 'pc', '.env');
const ask = q => new Promise(r => { const i = readline.createInterface({ input: process.stdin, output: process.stdout }); i.question(q, a => { i.close(); r(a.trim()); }); });
const cfg = fs.existsSync(envFile) ? Object.fromEntries(fs.readFileSync(envFile, 'utf8').split(/\r?\n/).filter(l => l.includes('=')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) : {};
if (!cfg.PANEL_PASS) { cfg.PANEL_PASS = await ask('Panel password (asked once, saved on this PC only): '); }
cfg.SLOTS ||= '2'; cfg.CLIS ||= 'codex,agy'; cfg.CODEX_EFFORT ||= 'low';
fs.writeFileSync(envFile, Object.entries(cfg).map(([k, v]) => `${k}=${v}`).join('\n'));
const has = c => spawnSync(process.platform === 'win32' ? 'where' : 'which', [c]).status === 0;
const home = os.homedir(), extra = path.join(home, '.audit-codex'), host = (process.env.PC_NAME || os.hostname()).replace(/[^\w.-]/g, '_');
const homes = [path.join(home, '.codex'), ...(fs.existsSync(extra) ? fs.readdirSync(extra).map(d => path.join(extra, d)) : [])]
  .filter(d => fs.existsSync(path.join(d, 'auth.json')));
const clis = cfg.CLIS.split(',').filter(c => has(c));
const STATE = path.join(home, '.audit-pc-state.json'), PANEL_URL = process.env.PANEL_URL || 'https://audit-cloud.noemakram.workers.dev';
const H = { authorization: 'Basic ' + Buffer.from('pc:' + cfg.PANEL_PASS).toString('base64'), 'content-type': 'application/json' };
const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' }), ver = (git('rev-parse', '--short', 'HEAD').stdout || '').trim();
console.log(`\nAudit runner on ${host} (version ${ver || '?'})`);
console.log(`Codex logins found: ${homes.length}${homes.length ? ` (desktop app${homes.length > 1 ? ` + ${homes.length - 1} extra` : ''})` : ''}`);
console.log(`Tools ready: ${clis.join(' -> ') || 'NONE'}   workers: ${cfg.SLOTS}`);
if (!clis.length) { console.log('Install Codex (npm i -g @openai/codex) or Antigravity first.'); process.exit(1); }
console.log('The panel moves accounts here while this window is open ("Use my PC" on the panel). Close it to stop: they go back to the cloud.\n');

// The tools with room right now (limits shared by the workers through STATE).
const st = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } };
const tools = () => { const s = st(); return [...(clis.includes('codex') ? homes.map((h, i) => ({ name: i ? `codex ${i + 1}` : 'codex app', capped_until: s.codex?.[h] || 0 })) : []),
  ...clis.filter(c => c !== 'codex').map(c => ({ name: c, capped_until: s[c] || 0 }))]; };
const beat = (bye = false) => { const t = tools(); return fetch(`${PANEL_URL}/api/pc`, { method: 'POST', headers: H, signal: AbortSignal.timeout(15000),
  body: JSON.stringify({ host, slots: +cfg.SLOTS, ready: t.filter(x => !(x.capped_until > Date.now())).length, has_codex: clis.includes('codex'), tools: t, ver, bye }) }).then(r => r.json()).catch(() => null); };

const kids = new Set();
function worker(i) {
  const p = spawn(process.execPath, [path.join(root, 'sub', 'gh.mjs')], { cwd: root, shell: false,
    env: { ...process.env, PANEL_URL, PANEL_PASS: cfg.PANEL_PASS, POOL: 'pc', WORKER: `pc-${host}-${i}`, RUN_MINUTES: '1000000',
      CODEX_HOMES: homes.join(';'), CLIS: clis.join(','), CODEX_EFFORT: cfg.CODEX_EFFORT, PC_STATE: STATE } });
  kids.add(p);
  const tag = l => l && console.log(`[w${i + 1}] ${l}`);
  p.stdout.on('data', d => String(d).split('\n').forEach(tag)); p.stderr.on('data', d => String(d).split('\n').forEach(l => tag(l && 'err ' + l.slice(0, 200))));
  p.on('close', () => { kids.delete(p); if (!quitting) setTimeout(() => worker(i), 60000); }); // crashed: try again in a minute
}
let quitting = false;
async function quit(code = 0) { if (quitting) return; quitting = true; await beat(true); for (const p of kids) p.kill(); setTimeout(() => process.exit(code), 1500); }
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => quit(0)); // SIGHUP = console window closed on Windows

let last = 0;
setInterval(async () => { const r = await beat(); if (r && Date.now() - last > 30 * 60000) { last = Date.now(); if (r.use === false) console.log('"Use my PC" is off on the panel: no accounts come here.'); } }, 60000);
const firstBeat = await beat();
if (firstBeat?.pool_ready) console.log(`Codex cloud pool logins available: ${firstBeat.pool_ready} (borrowed exclusively when needed)`);
// Self-update every 30 min: new code on GitHub -> restart (START.bat starts this again).
setInterval(() => { const before = (git('rev-parse', 'HEAD').stdout || '').trim(); git('pull', '-q', '--ff-only');
  if ((git('rev-parse', 'HEAD').stdout || '').trim() !== before) { console.log('Updated from GitHub, restarting...'); spawnSync('npm', ['install', '--omit=dev', '--silent'], { cwd: root, shell: true }); quit(0); } }, 30 * 60000);
for (let i = 0; i < +cfg.SLOTS; i++) worker(i);
