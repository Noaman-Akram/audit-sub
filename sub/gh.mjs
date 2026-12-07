// GitHub Actions runner: one account, judged with your subscription CLI (claude or codex), API key as fallback.
// Gets the sign-in and hours from the Cloudflare panel, reports each burst back so the panel shows it.
// Env: ACCOUNT, PANEL_URL, PANEL_PASS, CLI (claude|codex), RUN_MINUTES, optional ANTHROPIC_API_KEY.
import fs from 'fs';
// Public repo: logs stay quiet (no account names, products or notes). Details go to the private panel only.
const say = m => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${m}\n`); console.log = () => {};
// pasted tokens often carry line breaks from terminal wrapping
if (process.env.CLAUDE_CODE_OAUTH_TOKEN) process.env.CLAUDE_CODE_OAUTH_TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN.replace(/\s+/g, '');
import { runFor, ask } from '../core.mjs';
import { makeJudge } from './judge.mjs';
const { ACCOUNT, PANEL_URL, PANEL_PASS, CLI = 'claude', ANTHROPIC_API_KEY } = process.env;
const H = { authorization: 'Basic ' + Buffer.from('gh:' + PANEL_PASS).toString('base64') };
const rules = fs.readFileSync(new URL('../rules.txt', import.meta.url), 'utf8');
const subs = {}; let cli = CLI; // the panel can switch the tool any time
const sub = it => (subs[cli] ||= makeJudge({ rules, cli }))(it);
let subOff = 0; // when the subscription hits its cap, use the API key for 30 min
const judge = async it => {
  if (Date.now() > subOff) try { return await sub(it); } catch (e) {
    console.log('subscription:', e.message.slice(0, 200)); if (!ANTHROPIC_API_KEY) throw e; subOff = Date.now() + 30 * 60000; }
  return ask(it, { apiKey: ANTHROPIC_API_KEY, rules });
};
const end = Date.now() + (+process.env.RUN_MINUTES || 340) * 60000;
while (Date.now() < end - 120000) {
  const a = await (await fetch(`${PANEL_URL}/api/acc?name=${encodeURIComponent(ACCOUNT)}`, { headers: H })).json();
  if (!a.cookie) { console.log('no sign-in on the panel'); break; }
  if (a.cli === 'cloud') { console.log('switched back to Cloudflare on the panel'); break; }
  if (a.cli) cli = a.cli;
  if (!a.left) { console.log('resting (schedule)'); await new Promise(r => setTimeout(r, 300000)); continue; }
  const lines = [];
  const r = await runFor(Math.min(10, a.left) * 60000, { cookie: a.cookie, target: a.target, judge,
    log: l => { lines.push(`${new Date().toISOString().slice(11, 19)} ${l}`); } });
  say(`burst done: ${lines.length} lines${r.stop ? ', stopped' : ''}`);
  await fetch(`${PANEL_URL}/api/report`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ name: ACCOUNT, today: r.today, stop: r.stop, usd: r.usd, lines }) });
  if (/^signed out/.test(r.stop || '')) break;
}
