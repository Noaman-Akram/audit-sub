// Audit worker: a GitHub Actions job, or one worker on your PC (POOL=pc). It claims an account on the panel and answers its
// pairs with the engine the panel's allocator picked for it. It follows the panel: when the account moves (engine limit hit,
// PC on or off, manual pin) it switches engine mid-run, or hands the account back and claims another one.
// Env: PANEL_URL, PANEL_PASS, WORKER, POOL ('' = GitHub, 'pc'), RUN_MINUTES. PC only: CODEX_HOMES, CLIS, PC_STATE.
import fs from 'fs';
// Public repo: logs stay quiet (no account names, products or notes). Details go to the private panel only.
const say = m => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${m}\n`); console.log = () => {};
// pasted tokens often carry line breaks from terminal wrapping
if (process.env.CLAUDE_CODE_OAUTH_TOKEN) process.env.CLAUDE_CODE_OAUTH_TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN.replace(/\s+/g, '');
import os from 'os'; import path from 'path';
import { runFor } from '../core.mjs';
import { makeJudge, agyUsage } from './judge.mjs';
const { PANEL_URL, PANEL_PASS, WORKER = 'w' + Date.now(), POOL = '' } = process.env;
const H = { authorization: 'Basic ' + Buffer.from('gh:' + PANEL_PASS).toString('base64') };
const api = async (p, body) => { try { const r = await fetch(PANEL_URL + p, body ? { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers: H, signal: AbortSignal.timeout(30000) });
  return r.ok ? await r.json() : null; } catch { return null; } };
const rules = fs.readFileSync(new URL('../rules.txt', import.meta.url), 'utf8');
const sleep = ms => new Promise(r => setTimeout(r, ms)), q = encodeURIComponent, ts = () => new Date().toISOString().slice(11, 19);
const GH = ['agy', 'agyc', 'claude', 'codex'], subs = {};
let cli = null;

// Codex pool: exclusive leases from the panel (rotate on limits, save refreshed logins back, release on stop).
let lease = null;
async function leaseNext(skip = '') {
  if (lease?.dir) { fs.rmSync(lease.dir, { recursive: true, force: true }); }
  const r = await api(`/api/pool/lease?skip=${q(skip)}&worker=${q(WORKER)}`);
  if (!r?.id) { lease = null; return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cx-')); fs.writeFileSync(path.join(dir, 'auth.json'), r.auth);
  lease = { id: r.id, dir, auth: r.auth, answers: 0 }; say(`codex pool: leased account (${skip ? 'previous capped' : 'start'})`);
}
const poolReport = async (extra = {}) => { if (!lease) return; const auth = fs.readFileSync(path.join(lease.dir, 'auth.json'), 'utf8');
  await api('/api/pool/report', { id: lease.id, worker: WORKER, auth: auth !== lease.auth ? auth : undefined, answers: lease.answers, ...extra }); lease.auth = auth; lease.answers = 0; };
const poolRelease = async () => { if (!lease) return; await poolReport({ release: true }).catch(() => {}); fs.rmSync(lease.dir, { recursive: true, force: true }); lease = null; };
// Cheap review loop: spot-check 1 in every CODEX_REVIEW_EVERY (default 10) Codex answers with agy (hydrogen-low) and log disagreements.
const REVIEW_EVERY = +(process.env.CODEX_REVIEW_EVERY ?? 10);
let codexSeen = 0;
async function reviewCodex(it, d) {
  if (!(REVIEW_EVERY > 0) || !d?.key || (++codexSeen % REVIEW_EVERY !== 0)) return;
  if (POOL === 'pc' && !CLIS.includes('agy')) return;
  try {
    const r = await (subs._rev ||= makeJudge({ rules, cli: 'agy' }))(it);
    if (!r?.key) return;
    await api('/api/review', { pair_id: it.item_id, amazon: it.amazon.title, competitor: it.competitor.title, codex_key: d.key, codex_note: d.note, check_key: r.key, check_note: r.note, agree: d.key === r.key, pool: POOL || 'gh', checker: 'agy' });
    if (d.key !== r.key) say(`codex review mismatch: codex=${d.key} vs agy=${r.key}`);
  } catch {}
}
async function codexJudge(it, { poolOnly = false } = {}) {
  subs.codex ||= makeJudge({ rules, cli: 'codex', env: () => lease ? { CODEX_HOME: lease.dir } : {} });
  if (!lease) await leaseNext();
  const none = () => Object.assign(new Error('no free codex pool login'), { limit: { until: Date.now() + 10 * 60000, pool: true }, by: 'codex' }); // a pool problem, not the engine's
  if (poolOnly && !lease) throw none();
  for (let tries = 0; ; tries++) try { const d = await subs.codex(it); if (lease) lease.answers++; await reviewCodex(it, d); return d; } catch (e) {
    if (!e.limit || !lease || tries > 5) throw e; // no pool (or all capped): the limit goes to the panel, which moves the account
    const old = lease.id; // a dead login is turned off in the pool; a capped one rests until its reset
    await poolReport(e.limit.auth ? { dead: true, error: String(e.message || e).slice(0, 200) } : { capped: true, minutes: e.limit.until ? Math.ceil((e.limit.until - Date.now()) / 60000) : 60 });
    await leaseNext(old); if (!lease) throw poolOnly ? none() : e;
  }
}

// PC: its own tools in order (CLIS, e.g. codex,agy). Codex logins are folders (CODEX_HOMES), never uploaded. Limits are shared
// by this PC's workers through a small state file, and pc/start.mjs reports them to the panel.
const HOMES = (process.env.CODEX_HOMES || '').split(';').filter(Boolean), CLIS = (process.env.CLIS || '').split(',').filter(Boolean), STATE = process.env.PC_STATE;
const st = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } };
const stSet = f => { if (!STATE) return; const s = st(); f(s); const t = `${STATE}.${process.pid}`; fs.writeFileSync(t, JSON.stringify(s)); fs.renameSync(t, STATE); };
async function untilOf(e, tool) { // a limit without a reset time: Antigravity tells its resets in `agy usage`
  if (e.limit?.until) return e.limit.until;
  if (tool.startsWith('agy')) { const u = await agyUsage(), p = u?.[tool === 'agyc' ? 'claude' : 'gemini'];
    const w = [p?.h5, p?.week].filter(x => x && x.reset > Date.now()).sort((x, y) => x.left - y.left)[0]; if (w) return w.reset; }
  return Date.now() + 60 * 60000;
}
async function pcJudge(it) {
  for (const tool of CLIS) {
    const s = st(), now = Date.now();
    if (tool === 'codex') {
      for (const h of HOMES) { if ((s.codex?.[h] || 0) > now) continue;
        try { const d = await (subs['cx:' + h] ||= makeJudge({ rules, cli: 'codex', env: () => ({ CODEX_HOME: h }) }))(it); await reviewCodex(it, d); return d; }
        catch (e) { if (!e.limit) throw e; const t = await untilOf(e, 'codex'); stSet(x => (x.codex ||= {})[h] = t); say(`codex login ${HOMES.indexOf(h) + 1} capped`); } }
      try { return await codexJudge(it, { poolOnly: true }); }
      catch (e) { if (!e.limit) throw e; say('codex pool busy or capped, trying next tool'); }
      continue;
    }
    if ((s[tool] || 0) > now) continue;
    try { return await (subs[tool] ||= makeJudge({ rules, cli: tool }))(it); }
    catch (e) { if (!e.limit) throw e; const t = await untilOf(e, tool); stSet(x => x[tool] = t); say(`${tool} capped`); }
  }
  throw Object.assign(new Error('every tool on this PC is capped'), { limit: { until: 0 }, by: 'pc' });
}
const judge = it => POOL === 'pc' ? pcJudge(it) : cli === 'codex' ? codexJudge(it, { poolOnly: true }) : (subs[cli] ||= makeJudge({ rules, cli }))(it);

// Main loop: claim, follow the panel, report each burst (2 min, so the panel stays live). Heartbeat every 2.5 min (the panel frees an account after 7 min of silence).
const end = Date.now() + (+process.env.RUN_MINUTES || 340) * 60000;
let ACC = null, lastBeat = 0, idleSaid = 0;
const D = (process.env.GH_DISPATCH_TOKEN ? '&d=2' : '') + '&cv=10'; // d=2: can start run.yml and check.yml; cv: code version (raise it on each runner change)
const accQ = () => `/api/acc?v=2&name=${q(ACC)}&worker=${q(WORKER)}&pool=${POOL}&end=${end}${D}`;
// GitHub's schedule never fires here: the panel asks one worker at a time to start a top-up run (accounts waiting, or runs
// about to end) or the twice-daily health check. Idle workers get these jobs too, so the chain survives a night of rest.
const dispatch = (wf, inputs) => fetch(`https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/actions/workflows/${wf}/dispatches`, { method: 'POST',
  headers: { authorization: 'Bearer ' + process.env.GH_DISPATCH_TOKEN, accept: 'application/vnd.github+json' }, body: JSON.stringify({ ref: process.env.GITHUB_REF_NAME || 'main', ...(inputs && { inputs }) }) })
  .then(r => r.status === 204 ? 'ok' : r.status, () => 'network');
const topUp = async a => { if (!D || !a) return;
  if (a.dispatch) { const s = await dispatch('run.yml'); say(s === 'ok' ? 'started a top-up run' : `top-up run refused (${s})`); }
  if (a.check) { const s = await dispatch('check.yml', { mode: 'live', if_older_than: '1' }); say(s === 'ok' ? 'started the health check' : `health check start refused (${s})`); } };
const release = async why => { await poolRelease(); if (ACC) { await api('/api/release', { name: ACC, worker: WORKER }); say(`handed the account back (${why})`); } ACC = null; };
const halt = async () => { if (Date.now() - lastBeat < 150000) return false; const a = await api(accQ()); if (!a) return false; lastBeat = Date.now(); await topUp(a); return !a.own || a.cli !== (POOL === 'pc' ? 'pc' : cli) || !a.left; };
let stopping = false; for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, async () => { if (stopping) return; stopping = true; await release('stopping'); process.exit(0); });
while (Date.now() < end - 120000) {
  if (!ACC) {
    const c = await api(`/api/claim?v=2&worker=${q(WORKER)}&pool=${POOL}&end=${end}${D}`);
    if (c?.retire) { say('newer workers took over, stopping'); break; } // frees this job's slot for them
    if (!c?.name) { await topUp(c); if (Date.now() - idleSaid > 30 * 60000) { say('standing by for an account'); idleSaid = Date.now(); } await sleep(60000); continue; }
    ACC = c.name; if (process.env.GITHUB_ACTIONS) process.stdout.write(`::add-mask::${ACC}\n`); say(POOL === 'pc' ? `running ${ACC}` : 'claimed an account');
  }
  const a = await api(accQ()); if (!a) { await sleep(30000); continue; } lastBeat = Date.now(); await topUp(a);
  if (!a.own) { say('account moved to another worker'); ACC = null; continue; }
  if (!a.cookie) { await release('no sign-in'); continue; }
  if (!a.left) { await release('resting'); continue; }
  if (POOL === 'pc' ? a.cli !== 'pc' : !GH.includes(a.cli) && a.cli !== 'wait') { await release(`moved to ${a.cli === 'pc' ? 'the PC' : a.cli}`); continue; }
  if (a.cli === 'wait') { say('no engine has room, waiting'); await sleep(120000); continue; }
  if (POOL !== 'pc' && cli !== a.cli) { say(`engine: ${a.cli}`); cli = a.cli; }
  if (a.want_usage && cli?.startsWith('agy')) { const u = await agyUsage(); if (u) await api('/api/engine', { usage: u }); }
  const lines = [], t0 = Date.now();
  const r = await runFor(Math.min(2, a.left) * 60000, { cookie: a.cookie, target: a.target, judge, halt, log: l => lines.push(`${ts()} ${l}`) });
  await poolReport().catch(() => {});
  say(`burst: ${lines.length} lines${r.limit ? ', limit hit' : r.err ? ', errors' : r.halted ? ', moved' : ''}`);
  await api('/api/report', { name: ACC, today: r.today, total: r.total, q: r.q, stop: r.stop, usd: r.usd, lines, err: r.err || null });
  if (r.limit?.pool && POOL !== 'pc') { await release('no free Codex login'); await sleep(60000); continue; } // the panel gives Codex only as many seats as free logins
  if (r.limit && POOL !== 'pc') { // tell the panel at once: it marks the engine capped and moves every account off it
    if (cli.startsWith('agy')) { const u = await agyUsage(); if (u) await api('/api/engine', { usage: u }); }
    await api('/api/engine', { id: cli, capped_until: r.limit.until || -1, error: `${r.limit.auth ? 'signed out: ' : ''}${r.limit.error || 'limit'}` });
  }
  if (r.limit && POOL === 'pc') await sleep(60000); // pc/start.mjs reports the PC's tools; the panel moves the account if none is left
  if (r.err) { await api('/api/engine', { id: POOL === 'pc' ? 'pc' : cli, error: r.err }); await sleep(30000); }
  if (/^signed out/.test(r.stop || '')) await release('signed out');
  else if (r.stop) await sleep(300000); // daily cap reached: look again in 5 min
  else if (Date.now() - t0 < 60000 && !r.limit && !r.halted && !r.err) await sleep(60000); // queue empty or portal hiccup
}
await release('run ending');
