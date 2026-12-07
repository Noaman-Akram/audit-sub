// Health digest of the audit system, no AI. Reads the panel (what the system says), the portal (the truth) and
// GitHub (workers), and computes rule flags. Prints nothing secret; account names leave only inside the digest.
// Env: PANEL_PASS, optional PANEL_URL, GITHUB_TOKEN (else `gh auth token`), GITHUB_REPOSITORY.
import fs from 'fs';
import { execSync } from 'child_process';

const PANEL = process.env.PANEL_URL || 'https://audit-cloud.noemakram.workers.dev';
const PORTAL = 'https://dashboard.docclinic.online';
const REPO = process.env.GITHUB_REPOSITORY || 'Noaman-Akram/audit-sub';
const H = { authorization: 'Basic ' + Buffer.from('gh:' + process.env.PANEL_PASS).toString('base64') };
const GHR = ['claude', 'codex', 'gemini', 'agy'], CLOUD = ['cloud', 'gemapi'];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ms = t => typeof t === 'number' ? t : Date.parse(t);
const ago = t => t ? Math.round((Date.now() - ms(t)) / 60000) : null; // minutes
const cday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }), cairoDay = t => cday.format(new Date(t));
const RECHECK = +(process.env.RECHECK_MIN ?? 6); // minutes before a silent account is read again
// newest answer line in the panel log ("HH:MM:SS today key by | title"), used when the portal cannot be read
const panelLast = log => { const l = (Array.isArray(log) ? log : []).findLast(x => /^\d\d:\d\d:\d\d \d+ [1-5] /.test(x)); if (!l) return null;
  const d = new Date(); d.setUTCHours(...l.slice(0, 8).split(':').map(Number), 0); if (d > Date.now()) d.setUTCDate(d.getUTCDate() - 1); return d.toISOString(); };
const pmap = async (xs, n, f) => { const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) { const k = i++; out[k] = await f(xs[k]); } })); return out; };

// JSON GET with retries (the portal's data service drops out for a minute at a time). null = endpoint answers non-JSON.
async function get(url, headers, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(5000 * i);
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(90000) });
      if (r.status === 401 || r.status === 403) return { _out: r.status };
      const t = await r.text(); let j; try { j = JSON.parse(t); } catch { return null; }
      if (r.ok) return j; last = j?.detail || r.status;
    } catch (e) { last = e.name; }
  }
  return { _err: String(last).slice(0, 80) };
}

// Mock files use "ago:N" (N minutes ago, ISO) and "in:N" (epoch ms N minutes ahead) so planted faults stay fresh.
const loadMock = f => JSON.parse(fs.readFileSync(f, 'utf8'), (k, v) => {
  const m = typeof v === 'string' && v.match(/^(ago|in):(\d+)$/);
  return !m ? v : m[1] === 'ago' ? new Date(Date.now() - m[2] * 60000).toISOString() : Date.now() + m[2] * 60000;
});

async function panelStatus() {
  const s = await get(`${PANEL}/api/status`, H, 2);
  if (s?.accounts) return { ...s, src: 'status' };
  // Until /api/status ships: names, engine, state and today scraped from the panel page, minutes left from /api/acc.
  const html = await (await fetch(PANEL + '/', { headers: H })).text();
  const accounts = html.split('<div class=acc ').slice(1).map(c => {
    const t = c.match(/<div class=nums><div class=n><b>([^<]*)</)?.[1];
    return { name: c.match(/data-n="([^"]*)"/)?.[1]?.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>'),
      runner: c.match(/data-eng=(\w+)/)?.[1], state: c.match(/data-st=(\w+)/)?.[1], today: /^\d+$/.test(t) ? +t : null };
  }).filter(a => a.name);
  return { at: new Date().toISOString(), accounts, engines: [], pc: null, src: 'page' };
}

// The portal's own record of one account: newest answers (one page) and accuracy. To check the panel's "today"
// without paging the whole day, one probe reads the answer at position `need`: if it is from today, the portal has at least that many.
async function portal(cookie, need) {
  const PH = { cookie: `dash_session=${cookie}`, accept: 'application/json' }, mine = (n, o) => get(`${PORTAL}/api/audit/mine?limit=${n}&offset=${o}`, PH);
  const me = await get(`${PORTAL}/api/audit/me`, PH);
  if (me?._out) return { out: true };
  const now = Date.now(), cToday = cairoDay(now), uToday = new Date(now).toISOString().slice(0, 10);
  const isToday = r => cairoDay(r.ts) === cToday || r.ts.slice(0, 10) === uToday; // portal day may be Cairo or UTC
  const j = await mine(200, 0), rows = j?.rows;
  if (!rows) return { err: j?._err || 'no data', me: me?._err ? null : me };
  const n = rows.filter(isToday).length; let today = n === 200 ? `>=200` : n;
  if (n === 200 && need > 200) { const pr = await mine(1, need - 1); if (pr?.rows) today = pr.rows[0] && isToday(pr.rows[0]) ? `>=${need}` : `<${need}`; }
  const v = {}; for (const r of rows.filter(isToday)) v[r.verdict] = (v[r.verdict] || 0) + 1;
  const val = x => x?.verdict ?? x, adm = rows.filter(r => val(r.admin)), peer = rows.filter(r => r.others?.length);
  const maj = r => { const c = {}; for (const o of r.others) c[val(o)] = (c[val(o)] || 0) + 1; return Object.entries(c).sort((a, b) => b[1] - a[1])[0][0]; };
  return {
    today, last: rows[0]?.ts || null, h1: rows.filter(r => now - Date.parse(r.ts) < 3600e3).length, mix: v,
    adm: adm.length ? [adm.filter(r => val(r.admin) === r.verdict).length, adm.length] : null,
    peer: peer.length ? [peer.filter(r => maj(r) === r.verdict).length, peer.length] : null,
    me: me && !me._err ? { agree: me.admin_agreement, n: me.admin_compared, overruled: me.overruled, tests_failed: me.tests_failed, under_6s: me.under_6s, total: (me.first || 0) + (me.repeat || 0) + (me.recheck || 0) } : null,
  };
}

async function github() {
  const tok = process.env.GITHUB_TOKEN || execSync('gh auth token').toString().trim();
  const GH = { authorization: `Bearer ${tok}`, accept: 'application/vnd.github+json' }, api = `https://api.github.com/repos/${REPO}/actions`;
  const since = new Date(Date.now() - 12 * 3600e3).toISOString();
  const runs = (await get(`${api}/workflows/run.yml/runs?per_page=40&created=>=${since}`, GH))?.workflow_runs;
  if (!runs) return { err: 'GitHub API unreachable' };
  const jobs = (await pmap(runs, 6, r => get(`${api}/runs/${r.id}/jobs?per_page=100`, GH))).flatMap(j => j?.jobs || []);
  const w = jobs.filter(j => /^worker/.test(j.name)), dur = j => (ms(j.completed_at) - ms(j.started_at)) / 60000;
  return {
    runs: runs.length, active_runs: runs.filter(r => r.status !== 'completed').length,
    alive: w.filter(j => j.status === 'in_progress').length, queued: w.filter(j => j.status === 'queued').length,
    idle_exits: w.filter(j => j.conclusion === 'success' && dur(j) < 3).length, finished: w.filter(j => j.conclusion === 'success' && dur(j) >= 3).length,
    cancelled: w.filter(j => j.conclusion === 'cancelled').length,
    failed: jobs.filter(j => j.conclusion === 'failure').map(j => `${j.name} ${ago(j.completed_at)}m ago at "${j.steps?.find(s => s.conclusion === 'failure')?.name || '?'}"`),
  };
}

const runnerOf = a => a.runner === 'github' ? 'claude' : a.runner || 'cloud';
const errLines = log => (Array.isArray(log) ? log : String(log || '').split('\n')).slice(-30)
  .filter(l => /error|refused|hiccup|no answer|capped|limit|fail|timeout|unreachable/i.test(l))
  .map(l => l.replace(/^\d\d:\d\d(:\d\d)?\s*/, '').replace(/\b(?!\d{3}\b)\d+\b/g, '#').slice(0, 90));
const outage = l => /hiccup|unreachable|verdict refused 5\d\d|timeout/i.test(l); // portal-side, counted once for all accounts

// mock: replace the panel with a saved status (offline test). plant: add the mock's accounts to live data.
export async function collect({ mock, plant } = {}) {
  const m = mock || plant ? loadMock(mock || plant) : null;
  const [st, gh] = await Promise.all([mock ? { ...m, src: 'mock' } : panelStatus(), mock ? m._github : github()]);
  if (plant) st.accounts.push(...m.accounts);
  const accs = await pmap(st.accounts, 3, async a => {
    a = { ...a, runner: runnerOf(a) };
    if (a._portal) return { ...a, p: a._portal };
    const acc = await get(`${PANEL}/api/acc?name=${encodeURIComponent(a.name)}`, H);
    if (a.left == null) a.left = acc?.left ?? null;
    if (a.left === 0 && CLOUD.includes(a.runner) && a.state) a.left = ['ok', 'warn'].includes(a.state) ? null : 0; // /api/acc says 0 for cloud
    const tol = Math.max(10, Math.ceil((a.today || 0) * 0.05)); // panel may lag; only "panel above portal" is wrong
    return { ...a, _c: acc?.cookie, p: acc?.cookie ? await portal(acc.cookie, (a.today || 0) - tol) : { err: 'no sign-in' } };
  });

  const now = Date.now(), works = a => (a.left > 0 || a.left == null && ['ok', 'warn'].includes(a.state)) && a.on !== false && !a.stop;
  // Stall: in a work session (left > 0) with no answer for 30+ min. Right after a break a session looks the same for a
  // few minutes, so suspects are read again after RECHECK min (fresh left, newest portal answer); still silent = stalled.
  const lastOf = a => a.p.last || (a.p.err ? panelLast(a.log) : null);
  let quiet = accs.filter(a => isQuiet(a)), real = quiet.filter(a => !a._portal);
  if (real.length && RECHECK > 0) {
    await sleep(RECHECK * 60000);
    const st2 = st.src === 'status' ? await get(`${PANEL}/api/status`, H, 2) : null;
    await pmap(real, 3, async a => {
      const b = st2?.accounts?.find(x => x.name === a.name); if (b) Object.assign(a, { left: b.left, stop: b.stop, on: b.on });
      const j = await get(`${PORTAL}/api/audit/mine?limit=1&offset=0`, { cookie: `dash_session=${a._c}`, accept: 'application/json' });
      if (j?.rows?.[0]) a.p.last = j.rows[0].ts;
    });
    quiet = quiet.filter(a => isQuiet(a));
  }
  function isQuiet(a) { const t = lastOf(a); return works(a) && !a.p.out && (t == null || ago(t) > 30); }
  const flags = [], f = (sev, account, text, about) => flags.push({ sev, ...(account && { account }), text, ...(about && { about }) }); // about: accounts a system flag concerns
  for (const a of quiet) { const t = lastOf(a);
    f('high', a.name, `${a.left ?? '?'} min of work left but no answer ${t ? `for ${ago(t)} min` : 'today'}${a.p.last ? '' : ' (panel log; portal unreadable)'}${a._portal || !RECHECK ? '' : `, still silent ${RECHECK} min later`}`); }
  for (const a of accs) {
    const p = a.p, last = p.last ? ago(p.last) : null;
    if (p.out) f('high', a.name, 'portal refuses the sign-in (signed out)');
    if (a.stop && !/target .* reached/.test(a.stop)) f(/signed out|pause|requal|refus|budget|block/i.test(a.stop) ? 'high' : 'low', a.name, `stopped: ${String(a.stop).slice(0, 80)}`);
    // panel above the portal = counts not from the portal. Skip when the panel still shows yesterday (no answer today yet).
    const pt = typeof p.today === 'number' ? p.today : null, fresh = a.ran ? cairoDay(a.ran) === cairoDay(now) : pt !== 0;
    const above = String(p.today).startsWith('<') || pt != null && a.today > pt + Math.max(10, pt * 0.05);
    if (a.today != null && !p.err && !p.out && fresh && above)
      f('high', a.name, `panel says ${a.today} answered today, portal has ${p.today}: panel count is inflated or not from the portal`);
    const errs = errLines(a.log).filter(l => !outage(l)), rep = Object.entries(errs.reduce((c, l) => (c[l] = (c[l] || 0) + 1, c), {})).sort((x, y) => y[1] - x[1])[0];
    if (rep && rep[1] >= 5) f('high', a.name, `error loop: "${rep[0]}" x${rep[1]} in last 30 log lines`);
    const ref = errs.filter(l => /verdict refused/i.test(l));
    if (ref.length) f(ref.length >= 3 ? 'high' : 'low', a.name, `portal refused ${ref.length} verdict(s) in last 30 log lines: ${ref[0]}`);
    const me = p.me;
    if (me?.n >= 20 && me.agree != null && me.agree < 0.9) f('high', a.name, `admin agreement ${(me.agree * 100).toFixed(1)}% over ${me.n}`);
    if (p.adm?.[1] >= 10 && p.adm[0] / p.adm[1] < 0.85) f('high', a.name, `today admin agreement ${p.adm[0]}/${p.adm[1]}`);
    if (p.peer?.[1] >= 20 && p.peer[0] / p.peer[1] < 0.6) f('low', a.name, `agrees with other auditors on only ${p.peer[0]}/${p.peer[1]}`);
    if (works(a) && a.rate >= 30 && last != null && last <= 30 && p.h1 < a.rate * 0.3) f('low', a.name, `only ${p.h1} answers in the last hour vs usual ${Math.round(a.rate)}/h`);
  }
  for (const e of st.engines || []) if (ms(e.capped_until) > now) {
    const stuck = accs.filter(a => a.runner === e.id && works(a));
    if (stuck.length) f(stuck.some(a => a.auto) ? 'high' : 'low', null, `${e.id} capped for ${Math.round((ms(e.capped_until) - now) / 60000)} more min but ${stuck.length} working account(s) still on it: ${stuck.map(a => a.name).join(', ')}`, stuck.map(a => a.name));
  }
  const onPc = accs.filter(a => a.runner === 'pc' && works(a)); // PC heartbeat: its own field or its workers' claims (gh_owner pc-*)
  const pcSeen = Math.max(ms(st.pc?.last_seen) || 0, ...accs.filter(a => /^pc-/.test(a.gh_owner || '')).map(a => ms(a.gh_seen) || 0));
  if (onPc.length && (!pcSeen || ago(pcSeen) > 15)) f('high', null, `PC last seen ${pcSeen ? ago(pcSeen) + ' min ago' : 'never'} but ${onPc.length} account(s) are on the PC`, onPc.map(a => a.name));
  const flaky = accs.filter(a => errLines(a.log).some(outage)).length;
  if (flaky) f('low', null, `portal hiccups/unreachable in recent logs of ${flaky} account(s) (portal side)`);
  const ghWork = accs.filter(a => GHR.includes(a.runner) && works(a));
  const heal = !gh.err && gh.alive === 0 && gh.active_runs === 0 && ghWork.length > 0;
  if (heal) f('high', null, `no GitHub worker alive while ${ghWork.length} GitHub account(s) have time left`);
  const want = st.gh?.want || 0, topup = st.gh?.topup_at ? ago(st.gh.topup_at) : null; // panel: GitHub workers missing, last run start
  if (want > 0 && !gh.queued && (topup == null || topup > 15)) f('high', null, `panel wants ${want} more GitHub worker(s) but no run started for ${topup ?? '?'} min`);
  if (gh.failed?.length >= 3) f('low', null, `${gh.failed.length} failed GitHub jobs in 12 h`);
  const down = accs.filter(a => a.p.err && a.p.err !== 'no sign-in');
  if (down.length) f(down.length === accs.length ? 'high' : 'low', null, `portal data unreachable for ${down.length} account(s): ${down[0].p.err}`);

  const n = x => x ?? '-', pct = x => x ? `${x[0]}/${x[1]}` : '-';
  const L = [
    `now ${new Date().toISOString().slice(0, 16)}Z (Cairo ${new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' }).format(new Date())}), panel source=${st.src}`,
    'accounts: name|runner|auto|left min|panel today|portal today|last answer min ago|answers last 60m|rate/h|verdict counts today (of last 200)|admin agree all-time (n)|admin agree (last 200)|peer agree (last 200)|worker seen min ago|stop|err|recent errors',
    ...accs.map(a => { const p = a.p, me = p.me || {};
      return [a.name, a.runner, a.auto ? 'auto' : '-', n(a.left), n(a.today), p.out ? 'SIGNED OUT' : p.err ? 'ERR ' + p.err : n(p.today), lastOf(a) ? ago(lastOf(a)) + (p.last ? '' : ' (panel)') : '-', n(p.h1),
        a.rate != null ? Math.round(a.rate) : '-', p.mix ? Object.entries(p.mix).map(([k, v]) => `${k}:${v}`).join(' ') : '-',
        me.agree != null ? `${(me.agree * 100).toFixed(1)}% (${me.n})` : '-', pct(p.adm), pct(p.peer), a.gh_seen ? ago(a.gh_seen) : '-',
        a.stop || '-', a.err ? String(a.err).slice(0, 80) : '-', [...new Set(errLines(a.log))].slice(-2).join(' / ') || '-'].join('|'); }),
    `github run.yml last 12h: ${gh.err || `runs ${gh.runs} (active ${gh.active_runs}), workers alive ${gh.alive}, queued ${gh.queued}, idle exits (no free account) ${gh.idle_exits}, finished after work ${gh.finished}, cancelled ${gh.cancelled}, failed ${gh.failed.length}${gh.failed.length ? ': ' + gh.failed.slice(0, 4).join('; ') : ''}`}`,
    `panel github: ${st.gh ? `workers missing ${want}, last run start ${topup ?? '-'} min ago` : 'n/a'}`,
    `engines: ${(st.engines || []).map(e => `${e.id}: ${ms(e.capped_until) > now ? `AT CAP for ${Math.round((ms(e.capped_until) - now) / 60000)} more min` : 'not at cap'}, usage ${JSON.stringify(e.usage ?? '-').slice(0, 80)} err ${e.last_error ? String(e.last_error).slice(0, 60) : '-'}`).join('; ') || 'n/a'}`,
    `pc: ${st.pc ? `last seen ${pcSeen ? ago(pcSeen) : '-'} min ago, slots ${n(st.pc.slots)}, use ${JSON.stringify(st.pc.use ?? '-').slice(0, 60)}` : 'n/a'}`,
    'rule flags:', ...(flags.length ? flags.map(x => `- ${x.sev} ${x.account ? x.account + ': ' : ''}${x.text}`) : ['- none']),
  ];
  return { digest: L.join('\n'), flags, heal, names: accs.map(a => a.name),
    brief: accs.map(a => `${a.runner} left=${a.left ?? '-'} last=${lastOf(a) ? ago(lastOf(a)) : '-'}m h1=${a.p.h1 ?? '-'} today=${a.today ?? '-'}/${a.p.out ? 'out' : a.p.err ? 'err' : a.p.today ?? '-'}`) };
}

if (import.meta.url === `file://${process.argv[1]}`) { // node check/collect.mjs [--mock f | --plant f]
  const arg = k => process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined;
  console.log((await collect({ mock: arg('--mock'), plant: arg('--plant') })).digest);
}
