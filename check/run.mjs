// Twice-daily health check: digest (collect.mjs) -> one Claude Opus call at low effort, no tools -> panel /api/health.
// Exits 1 on any high issue so GitHub emails Nemo. Only self-heal: dispatch run.yml when no worker is alive.
// Flags: --mock <file> (offline), --plant <file> (live + planted accounts), --dry (no post, no heal).
import fs from 'fs';
import { spawnSync } from 'child_process';
import { collect } from './collect.mjs';

const arg = k => process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined;
const mock = arg('--mock'), plant = arg('--plant'), dry = process.argv.includes('--dry') || !!mock || !!plant;
const PANEL = process.env.PANEL_URL || 'https://audit-cloud.noemakram.workers.dev', REPO = process.env.GITHUB_REPOSITORY || 'Noaman-Akram/audit-sub';
const H = { authorization: 'Basic ' + Buffer.from('gh:' + process.env.PANEL_PASS).toString('base64'), 'content-type': 'application/json' };
const CI = !!process.env.GITHUB_ACTIONS;
if (process.env.CLAUDE_CODE_OAUTH_TOKEN) process.env.CLAUDE_CODE_OAUTH_TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN.replace(/\s+/g, '');

// Workers dispatch this when the last check is old (GitHub never fires the schedule here): skip if a recent one exists,
// so queued or repeated dispatches never post twice.
const older = +process.env.IF_OLDER_THAN_H || 0;
if (older && !dry) {
  const last = await (await fetch(`${PANEL}/api/health`, { headers: H })).json().catch(() => ({}));
  const age = last?.at ? (Date.now() - Date.parse(last.at)) / 3600e3 : Infinity;
  if (age < older) { console.log(`skipped: last check ${age.toFixed(1)} h ago (< ${older} h)`); process.exit(0); }
}
const t0 = Date.now(), { digest, flags, heal, names, brief } = await collect({ mock, plant });
// Public repo: account names never reach the job log.
if (CI) for (const n of names) process.stdout.write(`::add-mask::${n}\n`);
const esc = n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), order = names.map((n, i) => [n, i]).sort((x, y) => y[0].length - x[0].length);
const hide = s => order.reduce((t, [n, i]) => t.replace(new RegExp(`(?<![\\w-])${esc(n)}(?![\\w-])`, 'g'), `acct${i + 1}`), String(s));
console.log(`digest: ${names.length} accounts, ${digest.length} chars, ${flags.length} rule flags, ${Math.round((Date.now() - t0) / 1000)} s`);
if (CI) brief.forEach((b, i) => console.log(`  acct${i + 1} ${b}`)); else console.log(digest); // numbers only in the public log

const SYSTEM = fs.readFileSync(new URL('./prompt.txt', import.meta.url), 'utf8');
const r = spawnSync('claude', ['-p', '--model', 'opus', '--effort', 'low', '--tools', '', '--system-prompt', SYSTEM,
  '--output-format', 'json', '--no-session-persistence'], { input: digest, encoding: 'utf8', timeout: 300000, cwd: '/tmp' });
let ai = null, why = '';
try {
  const out = JSON.parse(r.stdout), u = out.usage || {};
  console.log(`claude: in ${u.input_tokens} (+cache write ${u.cache_creation_input_tokens || 0}, read ${u.cache_read_input_tokens || 0}), out ${u.output_tokens}, $${out.total_cost_usd?.toFixed(4)} list price, ${Math.round(out.duration_ms / 1000)} s`);
  if (out.is_error) throw new Error(String(out.result).slice(0, 150));
  ai = JSON.parse(out.result.slice(out.result.indexOf('{'), out.result.lastIndexOf('}') + 1));
} catch (e) { why = (e.message || '') + ' ' + (r.stderr || '').slice(0, 150) + (r.error ? ' ' + r.error.message : ''); }

// Rule flags of sev high always stand (they are portal facts); the AI confirms, adds, and writes the summary.
const issues = ai?.issues?.filter(i => i?.text && ['high', 'low'].includes(i.sev)) || [];
for (const fl of flags.filter(x => x.sev === 'high'))
  if (!issues.some(i => i.sev === 'high' && (fl.account ? i.account === fl.account : fl.about ? fl.about.includes(i.account) : !i.account)))
    issues.push({ sev: fl.sev, ...(fl.account && { account: fl.account }), text: '[rule] ' + fl.text });
if (!ai) issues.push({ sev: 'high', text: `health check could not ask Claude (rule checks only): ${hide(why).trim().slice(0, 150)}` });
if (heal) {
  if (dry) issues.push({ sev: 'low', text: 'self-heal: would dispatch run.yml (dry run)' });
  else {
    const tok = process.env.GITHUB_TOKEN || spawnSync('gh', ['auth', 'token'], { encoding: 'utf8' }).stdout.trim();
    const d = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/run.yml/dispatches`, { method: 'POST',
      headers: { authorization: `Bearer ${tok}`, accept: 'application/vnd.github+json' }, body: JSON.stringify({ ref: 'main' }) });
    issues.push({ sev: 'low', text: `self-heal: dispatched run.yml (${d.status === 204 ? 'ok' : 'failed ' + d.status})` });
  }
}
const high = issues.filter(i => i.sev === 'high').length;
const health = { at: new Date().toISOString(), ok: !high, summary: String(ai?.summary || `${high} high issue(s), rule checks only`).slice(0, 200), issues };

console.log(`ok=${health.ok} high=${high} low=${issues.length - high}: ${hide(health.summary)}`);
for (const i of issues) console.log(`- ${i.sev} ${i.account ? hide(i.account) + ': ' : ''}${hide(i.text)}`);
if (!dry) {
  const p = await fetch(`${PANEL}/api/health`, { method: 'POST', headers: H, body: JSON.stringify(health) }).catch(e => ({ status: e.name }));
  console.log(`panel /api/health: ${p.status}`);
  if (p.status !== 200) process.exitCode = 1;
}
if (high && !dry) process.exitCode = 1; // test runs (mock, plant) stay green: the log is the evidence
