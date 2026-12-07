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
const { PANEL_URL, PANEL_PASS, CLI = 'claude', ANTHROPIC_API_KEY, WORKER = 'w' + Date.now() } = process.env;
let ACCOUNT = process.env.ACCOUNT;
const H = { authorization: 'Basic ' + Buffer.from('gh:' + PANEL_PASS).toString('base64') };
const rules = fs.readFileSync(new URL('../rules.txt', import.meta.url), 'utf8');
const subs = {}; let cli = CLI; // the panel can switch the tool any time
// Codex pool: lease an account from the panel, rotate when it hits its limit, save refreshed logins back.
import os from 'os'; import path from 'path';
let lease = null;
// PC mode: local Codex logins (folders), never uploaded. The desktop app's own login (~/.codex) is shared the
// official way (same folder as Codex app and CLI), so the app stays signed in.
const HOMES = (process.env.CODEX_HOMES || '').split(';').filter(Boolean), capUntil = {};
const POOL = process.env.POOL || '', CLIS = (process.env.CLIS || '').split(',').filter(Boolean); let cliOff = 0;
if (CLIS.length) cli = CLIS[0];
async function leaseNext(skip = '') {
  if (HOMES.length) { const h = HOMES.find(h => h !== skip && !(capUntil[h] > Date.now()));
    lease = h ? { id: h, dir: h, local: true, answers: 0 } : null; if (h) say(`codex: account ${HOMES.indexOf(h) + 1} of ${HOMES.length}`); return; }
  const r = await (await fetch(`${PANEL_URL}/api/pool/lease?skip=${encodeURIComponent(skip)}`, { headers: H })).json();
  if (!r.id) { lease = null; return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-')); fs.writeFileSync(path.join(dir, 'auth.json'), r.auth);
  lease = { id: r.id, dir, auth: r.auth, answers: 0 }; say(`codex pool: switched account (${skip ? 'previous capped' : 'start'})`);
}
const poolReport = async (extra = {}) => { if (!lease) return; if (lease.local) { if (extra.capped) capUntil[lease.id] = Date.now() + extra.minutes * 60000; return; } const auth = fs.readFileSync(path.join(lease.dir, 'auth.json'), 'utf8');
  await fetch(`${PANEL_URL}/api/pool/report`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ id: lease.id, auth: auth !== lease.auth ? auth : undefined, answers: lease.answers, ...extra }) });
  lease.auth = auth; lease.answers = 0; };
const capped = e => /usage limit|rate.?limit|429|quota|exceeded|too many requests/i.test(e.message || '');
const sub = async it => {
  if (cli !== 'codex') return (subs[cli] ||= makeJudge({ rules, cli }))(it);
  subs.codex ||= makeJudge({ rules, cli: 'codex', env: () => lease ? { CODEX_HOME: lease.dir } : {} });
  if (!lease) await leaseNext();
  for (let tries = 0; ; tries++) try { const d = await subs.codex(it); if (lease) lease.answers++; return d; } catch (e) {
    if (!capped(e) || !lease || tries > 5) throw e;
    const m = (e.message.match(/(\d+)\s*(hour|hr|minute|min)/i) || []), minutes = m[1] ? +m[1] * (/h/i.test(m[2]) ? 60 : 1) : 60;
    const old = lease.id; await poolReport({ capped: true, minutes }); await leaseNext(old); if (!lease) throw e;
  }
};
let subOff = 0; // when the subscription hits its cap, use the API key for 30 min
const judge = async it => {
  if (CLIS.length > 1 && cli !== CLIS[0] && Date.now() > cliOff) { cli = CLIS[0]; say(`back to ${cli}`); }
  if (CLIS.length > 1 && cli === CLIS[0]) try { return await sub(it); } catch (e) {
    if (!capped(e)) throw e; cli = CLIS[1]; cliOff = Date.now() + 30 * 60000; say(`${CLIS[0]} capped, using ${cli} for 30 min`); }
  if (Date.now() > subOff) try { return await sub(it); } catch (e) {
    console.log('subscription:', e.message.slice(0, 200)); if (!ANTHROPIC_API_KEY) throw e; subOff = Date.now() + 30 * 60000; }
  return ask(it, { apiKey: ANTHROPIC_API_KEY, rules });
};
// claim an account on the panel (names never appear in the public log)
const claim = async () => (await (await fetch(`${PANEL_URL}/api/claim?worker=${encodeURIComponent(WORKER)}&pool=${POOL}`, { headers: H })).json()).name;
if (!ACCOUNT) ACCOUNT = await claim();
if (!ACCOUNT) { say('no free account to run'); process.exit(0); }
if (process.env.GITHUB_ACTIONS) process.stdout.write(`::add-mask::${ACCOUNT}\n`); else say(`running ${ACCOUNT}`);
const end = Date.now() + (+process.env.RUN_MINUTES || 340) * 60000;
while (Date.now() < end - 120000) {
  if (await claim() !== ACCOUNT) { say('account taken by another worker, stopping'); break; } // heartbeat
  const a = await (await fetch(`${PANEL_URL}/api/acc?name=${encodeURIComponent(ACCOUNT)}`, { headers: H })).json();
  if (!a.cookie) { console.log('no sign-in on the panel'); break; }
  if (a.cli === 'cloud') { console.log('switched back to Cloudflare on the panel'); break; }
  if (POOL === 'pc') { if (a.cli !== 'pc') { say('moved off My PC on the panel'); break; } } else if (a.cli) cli = a.cli;
  if (!a.left) { console.log('resting (schedule)'); await new Promise(r => setTimeout(r, 300000)); continue; }
  const lines = [];
  const r = await runFor(Math.min(10, a.left) * 60000, { cookie: a.cookie, target: a.target, judge,
    log: l => { lines.push(`${new Date().toISOString().slice(11, 19)} ${l}`); } });
  await poolReport().catch(() => {});
  say(`burst done: ${lines.length} lines${r.stop ? ', stopped' : ''}`);
  await fetch(`${PANEL_URL}/api/report`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ name: ACCOUNT, today: r.today, stop: r.stop, usd: r.usd, lines }) });
  if (/^signed out/.test(r.stop || '')) break;
}
