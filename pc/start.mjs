// PC launcher: runs audit workers on this PC for every account set to "My PC" on the panel.
// Uses Codex logins on this PC (desktop app login + extra ones), then Antigravity when Codex is capped.
// Nothing here is uploaded: logins stay in this PC's folders.
import { spawn, spawnSync } from 'child_process'; import fs from 'fs'; import os from 'os'; import path from 'path';
import readline from 'readline'; import { fileURLToPath } from 'url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url))), envFile = path.join(root, 'pc', '.env');
const ask = q => new Promise(r => { const i = readline.createInterface({ input: process.stdin, output: process.stdout }); i.question(q, a => { i.close(); r(a.trim()); }); });
const cfg = fs.existsSync(envFile) ? Object.fromEntries(fs.readFileSync(envFile, 'utf8').split(/\r?\n/).filter(l => l.includes('=')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])) : {};
if (!cfg.PANEL_PASS) { cfg.PANEL_PASS = await ask('Panel password (asked once, saved on this PC only): '); }
cfg.SLOTS ||= '2'; cfg.CLIS ||= 'codex,agy'; cfg.CODEX_EFFORT ||= 'low';
fs.writeFileSync(envFile, Object.entries(cfg).map(([k, v]) => `${k}=${v}`).join('\n'));
const has = c => spawnSync(process.platform === 'win32' ? 'where' : 'which', [c]).status === 0;
const home = os.homedir(), extra = path.join(home, '.audit-codex');
const homes = [path.join(home, '.codex'), ...(fs.existsSync(extra) ? fs.readdirSync(extra).map(d => path.join(extra, d)) : [])]
  .filter(d => fs.existsSync(path.join(d, 'auth.json')));
const clis = cfg.CLIS.split(',').filter(c => has(c) && (c !== 'codex' || homes.length));
console.log(`\nCodex logins found: ${homes.length} (desktop app${homes.length > 1 ? ` + ${homes.length - 1} extra` : ''})`);
console.log(`Tools ready: ${clis.join(' -> ') || 'NONE'}   workers: ${cfg.SLOTS}`);
if (!clis.length) { console.log('Install Codex (npm i -g @openai/codex) or Antigravity first.'); process.exit(1); }
console.log('Set accounts to "My PC" on the panel. Close this window to stop.\n');
const PANEL_URL = 'https://audit-cloud.noemakram.workers.dev';
function worker(i) {
  const p = spawn(process.execPath, [path.join(root, 'sub', 'gh.mjs')], { cwd: root, shell: false,
    env: { ...process.env, PANEL_URL, PANEL_PASS: cfg.PANEL_PASS, POOL: 'pc', WORKER: `pc-${os.hostname()}-${i}`, RUN_MINUTES: '1000000',
      CODEX_HOMES: homes.join(';'), CLIS: clis.join(','), CODEX_EFFORT: cfg.CODEX_EFFORT } });
  const tag = l => l && console.log(`[w${i + 1}] ${l}`);
  p.stdout.on('data', d => String(d).split('\n').forEach(tag)); p.stderr.on('data', d => String(d).split('\n').forEach(l => tag(l && 'err ' + l.slice(0, 200))));
  p.on('close', () => { setTimeout(() => worker(i), 60000); }); // idle or crashed: try again in a minute
}
for (let i = 0; i < +cfg.SLOTS; i++) worker(i);
