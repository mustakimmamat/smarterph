'use strict';
/**
 * Security, database and performance checks. Every check measures the real application:
 *  - static checks read the source in src/
 *  - dynamic checks call the running app (tools/devserver.js: the real backend code in the GAS emulator)
 *  - database checks run the real DatabaseService against the emulated spreadsheet
 * Each check returns { status: passed|warning|failed, actual, logs[], value? }.
 */
const fs = require('fs');
const path = require('path');
const { ROOT, pct, avg, round, apiCall, sleep } = require('./util');

const DEMO_PASS = 'Demo1234';
const ACC = { guru: 'aminah@demo.sekolah.my', kp: 'kamal@demo.sekolah.my', pk: 'pk@demo.sekolah.my', admin: 'admin@demo.sekolah.my' };

function walk(dir, ext) {
  let out = [];
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) out = out.concat(walk(p, ext)); else if (ext.some((e) => f.name.endsWith(e))) out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(ROOT, p);
function grepFiles(files, re) {
  const hits = [];
  files.forEach((f) => fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (re.test(line)) hits.push(`${rel(f)}:${i + 1}: ${line.trim().slice(0, 140)}`); }));
  return hits;
}
const FRONT = () => walk(path.join(ROOT, 'src', 'frontend'), ['.html']);
const BACK = () => walk(path.join(ROOT, 'src'), ['.js']);

async function login(ctx, who) {
  if (ctx.tokens[who]) return ctx.tokens[who];
  const r = await apiCall(ctx.target, 'auth.login', { email: ACC[who], password: DEMO_PASS });
  if (!r.ok) throw new Error(`Login as ${who} failed: ${JSON.stringify(r.error)}`);
  ctx.tokens[who] = r.body.data.token;
  return ctx.tokens[who];
}
const verdict = (pass, actual, logs, extra) => Object.assign({ status: pass ? 'passed' : 'failed', actual, logs: logs || [] }, extra || {});

/* ======================================================================= */
/* SECURITY                                                                 */
/* ======================================================================= */
const SELF_SERVICE = ['auth.session', 'auth.logout', 'auth.changePassword', 'profile.update', 'school.logo', 'master.all', 'announcements.list', 'notifications.list', 'notifications.markRead', 'notifications.markAllRead', 'ai.status', 'academic.weeks'];

const SECURITY = [
  { id: 'SEC-01', module: 'Secrets', severity: 'Critical', description: 'No API keys or secrets in frontend source', expected: 'No Google API key (AIza…), OpenAI-style key or hard-coded GEMINI_API_KEY value in src/frontend',
    recommendation: 'Remove the key from the frontend, rotate it in Google AI Studio and store it only in Script Properties (GEMINI_API_KEY).',
    run: async () => { const hits = grepFiles(FRONT(), /AIza[0-9A-Za-z_\-]{20,}|sk-[A-Za-z0-9]{20,}|GEMINI_API_KEY\s*[:=]\s*['"][^'"]{8,}/); return verdict(!hits.length, hits.length ? `${hits.length} match(es) found` : `0 matches in ${FRONT().length} frontend files`, hits); } },
  { id: 'SEC-02', module: 'Secrets', severity: 'Critical', description: 'Gemini is called only from the server', expected: 'Frontend never calls generativelanguage.googleapis.com or reads Script Properties',
    recommendation: 'Move the AI call into AIService (server side) and call it through the api() endpoint.',
    run: async () => { const hits = grepFiles(FRONT(), /generativelanguage\.googleapis|PropertiesService|getScriptProperties/); return verdict(!hits.length, hits.length ? `${hits.length} reference(s) in frontend` : 'No direct AI or Script Properties access in frontend', hits); } },
  { id: 'SEC-03', module: 'RBAC', severity: 'High', description: 'Every API route declares a permission (or is documented self-service)', expected: 'Routes without perm are only public auth routes or the documented self-service list',
    recommendation: 'Add a perm to the route in src/backend/Router.js, or document why any signed-in user may call it.',
    run: async () => {
      const src = fs.readFileSync(path.join(ROOT, 'src', 'backend', 'Router.js'), 'utf8');
      const routes = [...src.matchAll(/^\s*'([a-zA-Z.]+)':\s*\{([^\n]*)/gm)].map((m) => ({ name: m[1], line: m[2] }));
      const open = routes.filter((r) => !/perm:/.test(r.line) && !/public:\s*true/.test(r.line));
      const extra = open.filter((r) => !SELF_SERVICE.includes(r.name)).map((r) => r.name);
      return verdict(!extra.length, `${routes.length} routes; ${routes.length - open.length} with perm/public; ${open.length - extra.length} documented self-service; ${extra.length} undocumented`,
        [`Self-service routes: ${open.filter((r) => SELF_SERVICE.includes(r.name)).map((r) => r.name).join(', ')}`].concat(extra.map((e) => 'Undocumented: ' + e)));
    } },
  { id: 'SEC-04', module: 'Authentication', severity: 'Critical', description: 'Protected routes reject calls without a session', expected: 'UNAUTHENTICATED for 6 protected routes called without a token',
    recommendation: 'Make api() reject every non-public route when the token is missing (Router/Code.js).',
    run: async (ctx) => {
      const routes = ['rph.list', 'users.list', 'review.queue', 'db.stats', 'ai.config', 'dashboard.teacher'];
      const logs = []; let bad = 0;
      for (const r of routes) { const res = await apiCall(ctx.target, r, {}, null); const code = res.error && res.error.code; logs.push(`${r} → ${res.ok ? 'OK (!)' : code} (${round(res.ms)} ms)`); if (res.ok || code !== 'UNAUTHENTICATED') bad++; }
      return verdict(!bad, `${routes.length - bad}/${routes.length} rejected with UNAUTHENTICATED`, logs);
    } },
  { id: 'SEC-05', module: 'Authentication', severity: 'Critical', description: 'Forged session tokens are rejected', expected: 'UNAUTHENTICATED for random and tampered tokens',
    recommendation: 'Validate tokens against the SESSIONS store and expiry on every call.',
    run: async (ctx) => {
      const real = await login(ctx, 'guru');
      const tokens = { random: 'x'.repeat(40), tampered: real.slice(0, -4) + (real.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA'), empty: '' };
      const logs = []; let bad = 0;
      for (const [k, t] of Object.entries(tokens)) { const res = await apiCall(ctx.target, 'rph.list', {}, t); const code = res.error && res.error.code; logs.push(`${k} token → ${res.ok ? 'OK (!)' : code}`); if (res.ok) bad++; }
      return verdict(!bad, `${3 - bad}/3 forged tokens rejected`, logs);
    } },
  { id: 'SEC-06', module: 'RBAC', severity: 'Critical', description: 'Teacher cannot call administrator routes', expected: 'FORBIDDEN for users.list, db.stats, ai.config, settings.save, roles.savePermissions as a teacher',
    recommendation: 'Check the route perm in Router.js and the role permissions in Config.js (ROLES).',
    run: async (ctx) => {
      const t = await login(ctx, 'guru');
      const routes = [['users.list', {}], ['db.stats', {}], ['ai.config', {}], ['settings.save', { values: { 'academic.year': '1999' } }], ['roles.savePermissions', { roleId: 'TEACHER', permissions: ['*'] }]];
      const logs = []; let bad = 0;
      for (const [r, p] of routes) { const res = await apiCall(ctx.target, r, p, t); const code = res.error && res.error.code; logs.push(`${r} → ${res.ok ? 'OK (!)' : code}`); if (res.ok || !['FORBIDDEN', 'NOT_FOUND'].includes(code)) bad++; }
      return verdict(!bad, `${routes.length - bad}/${routes.length} refused`, logs);
    } },
  { id: 'SEC-07', module: 'RBAC', severity: 'Critical', description: 'Teacher cannot approve RPH (no self-approval path)', expected: 'FORBIDDEN for review.approve, review.decideWeek, review.bulkApprove as a teacher',
    recommendation: 'Keep review.approve permission off the TEACHER role and keep the no-self-review rule in ReviewService.',
    run: async (ctx) => {
      const t = await login(ctx, 'guru');
      const routes = [['review.approve', { rphId: 'RPH-X' }], ['review.decideWeek', { approveIds: ['RPH-X'] }], ['review.bulkApprove', { rphIds: ['RPH-X'] }]];
      const logs = []; let bad = 0;
      for (const [r, p] of routes) { const res = await apiCall(ctx.target, r, p, t); const code = res.error && res.error.code; logs.push(`${r} → ${res.ok ? 'OK (!)' : code}`); if (res.ok || code !== 'FORBIDDEN') bad++; }
      return verdict(!bad, `${routes.length - bad}/${routes.length} refused`, logs);
    } },
  { id: 'SEC-08', module: 'Data exposure', severity: 'High', description: 'User list never exposes password hashes or salts', expected: 'No passwordHash / passwordSalt fields in users.list (admin)',
    recommendation: 'Map users through a safe projection (Users.publicUser) before returning them.',
    run: async (ctx) => {
      const t = await login(ctx, 'admin');
      const res = await apiCall(ctx.target, 'users.list', {}, t);
      if (!res.ok) return verdict(false, 'users.list failed: ' + JSON.stringify(res.error));
      const txt = JSON.stringify(res.body.data);
      const leak = /passwordHash|passwordSalt/.test(txt);
      return verdict(!leak, leak ? 'Password fields present in response' : `${(res.body.data.rows || res.body.data).length} users returned, no password fields`);
    } },
  { id: 'SEC-09', module: 'Secrets', severity: 'High', description: 'AI configuration returns only a key hint', expected: 'ai.config shows ••••last4, never the stored key',
    recommendation: 'Return only a masked hint from AIService.config().',
    run: async (ctx) => {
      const t = await login(ctx, 'admin');
      const res = await apiCall(ctx.target, 'ai.config', {}, t);
      if (!res.ok) return verdict(false, 'ai.config failed: ' + JSON.stringify(res.error));
      const leak = res.raw.includes('DEV-FAKE-KEY-0000000000000000');
      return verdict(!leak, leak ? 'Full API key returned' : `Key hint only: "${res.body.data.keyHint}"`);
    } },
  { id: 'SEC-10', module: 'Authentication', severity: 'High', description: 'Repeated wrong passwords are throttled', expected: 'TOO_MANY_ATTEMPTS after the configured number of failed logins (default 5)',
    recommendation: 'Keep the login throttle in AuthService.login (security.maxLoginAttempts).',
    run: async (ctx) => {
      const email = 'lockout-probe-' + Date.now() + '@probe.invalid'; const logs = []; let locked = false;
      for (let i = 1; i <= 7 && !locked; i++) { const r = await apiCall(ctx.target, 'auth.login', { email, password: 'wrong-' + i }); const c = r.error && r.error.code; logs.push(`attempt ${i} → ${c}`); if (c === 'TOO_MANY_ATTEMPTS') locked = true; }
      return verdict(locked, locked ? `Locked after ${logs.length - 1} failed attempts` : 'No throttle after 7 attempts', logs);
    } },
  { id: 'SEC-11', module: 'Audit trail', severity: 'High', description: 'Review history and audit log are append-only', expected: 'No backend code deletes or rewrites RPH_REVIEWS or AUDIT_LOGS rows',
    recommendation: 'Remove the delete/replace call; history must only be appended.',
    run: async () => { const hits = grepFiles(BACK(), /DB\.(remove|removeMany|replaceAll|update|updateMany)\(\s*'(RPH_REVIEWS|AUDIT_LOGS)'/); return verdict(!hits.length, hits.length ? `${hits.length} write path(s) found` : 'Only inserts found for RPH_REVIEWS and AUDIT_LOGS', hits); } },
  { id: 'SEC-12', module: 'Session', severity: 'Medium', description: 'Session token is not kept in persistent storage', expected: 'No localStorage use for the session token (sessionStorage or memory only)',
    recommendation: 'Store the token in sessionStorage (cleared when the tab closes) instead of localStorage.',
    run: async () => { const hits = grepFiles(FRONT(), /localStorage\.setItem\([^)]*token/i); return verdict(!hits.length, hits.length ? 'Token written to localStorage' : 'Token never written to localStorage', hits); } }
];

/* ======================================================================= */
/* DATABASE                                                                 */
/* ======================================================================= */
/** Builds a fresh emulated spreadsheet with the demo school and runs one real workflow on it. */
function dbEnv() {
  const { loadBackend } = require(path.join(ROOT, 'tests', 'gas-mocks'));
  const env = loadBackend({});
  require(path.join(ROOT, 'tools', 'demo-seed')).seed(env);
  return env;
}

const DATABASE = [
  { id: 'DB-01', module: 'Database', severity: 'Critical', description: 'Referential integrity of the running app', expected: 'db.integrity returns 0 broken foreign keys',
    recommendation: 'Open Super Admin › Pangkalan Data › Semak integriti, fix or remove the orphan rows listed.',
    run: async (ctx) => {
      const t = await login(ctx, 'admin');
      const r = await apiCall(ctx.target, 'db.integrity', {}, t);
      if (!r.ok) return verdict(false, 'db.integrity failed: ' + JSON.stringify(r.error));
      const issues = r.body.data;
      return verdict(!issues.length, `${issues.length} broken reference(s)`, issues.slice(0, 20).map((i) => `${i.table} ${i.id || ''}: ${i.issue}`));
    } },
  { id: 'DB-02', module: 'Database', severity: 'Critical', description: 'Every sheet matches the schema', expected: 'ensureSchema creates no sheet and adds no column on an initialised database',
    recommendation: 'Run initializeDatabase() from the Apps Script editor, then compare the sheet headers with SCHEMA in Config.js.',
    run: async (ctx) => {
      const env = ctx.dbEnv || (ctx.dbEnv = dbEnv());
      const rep = env.ctx.DB.ensureSchema();
      const added = Object.keys(rep.columnsAdded || {});
      return verdict(!rep.created.length && !added.length, `${rep.ok.length} sheets OK, ${rep.created.length} created, ${added.length} with missing columns`, [].concat(rep.created.map((c) => 'Created: ' + c), added.map((a) => `Columns added to ${a}: ${rep.columnsAdded[a].join(', ')}`)));
    } },
  { id: 'DB-03', module: 'Database', severity: 'Critical', description: 'Primary keys are unique in every table', expected: 'No duplicate primary key in any sheet',
    recommendation: 'Find the duplicate rows in the sheet named in the log and remove the copy made by the failed write.',
    run: async (ctx) => {
      const env = ctx.dbEnv || (ctx.dbEnv = dbEnv());
      const SCHEMA = env.ctx.SCHEMA; const logs = []; let dups = 0, rows = 0;
      Object.keys(SCHEMA).forEach((name) => {
        const pk = SCHEMA[name].pk; if (!pk) return;
        const seen = new Set(); env.ctx.DB.all(name).forEach((r) => { rows++; if (seen.has(r[pk])) { dups++; logs.push(`${name}: duplicate ${r[pk]}`); } seen.add(r[pk]); });
      });
      return verdict(!dups, `${dups} duplicate key(s) in ${rows} rows across ${Object.keys(SCHEMA).length} tables`, logs);
    } },
  { id: 'DB-04', module: 'Database', severity: 'High', description: 'Values that look like dates, times or numbers are stored as text', expected: 'A topic "07/12" and time "07:30" read back unchanged after save',
    recommendation: 'Keep the text prefix in DatabaseService.serialize so Sheets does not convert values.',
    run: async (ctx) => {
      const env = ctx.dbEnv || (ctx.dbEnv = dbEnv());
      const DB = env.ctx.DB; const rec = DB.all('RPH_RECORDS')[0];
      if (!rec) return { status: 'blocked', actual: 'No RPH record in the demo data', logs: [] };
      DB.withLock(() => DB.update('RPH_RECORDS', rec.rphId, { topic: '07/12', reflection: '1.50' })); DB.reset();
      const back = DB.get('RPH_RECORDS', rec.rphId);
      const okv = back.topic === '07/12' && back.reflection === '1.50' && /^\d\d:\d\d$/.test(back.startTime);
      return verdict(okv, `topic="${back.topic}", reflection="${back.reflection}", startTime="${back.startTime}"`);
    } },
  { id: 'DB-05', module: 'Database', severity: 'High', description: 'Sheet grows before large writes', expected: 'Inserting 1,200 rows into a new 1000-row sheet succeeds and all rows read back',
    recommendation: 'Keep ensureGrid() before every bulk write in DatabaseService.',
    run: async (ctx) => {
      const env = ctx.dbEnv || (ctx.dbEnv = dbEnv());
      const DB = env.ctx.DB; const before = DB.count('AUDIT_LOGS');
      const list = Array.from({ length: 1200 }, (_, i) => ({ action: 'DASHBOARD_PROBE', entity: 'TEST', entityId: String(i), userId: 'probe', details: '{}' }));
      try { DB.withLock(() => DB.insertMany('AUDIT_LOGS', list)); } catch (e) { return verdict(false, 'insertMany threw: ' + e.message); }
      DB.reset(); const after = DB.count('AUDIT_LOGS');
      return verdict(after - before === 1200, `${after - before} of 1200 rows stored`);
    } }
];

/* ======================================================================= */
/* PERFORMANCE                                                              */
/* ======================================================================= */
// target: pass at or below; limit: warning up to the limit, failed above it.
const API_MIX = [['guru', 'dashboard.teacher', {}], ['guru', 'rph.list', {}], ['guru', 'notifications.list', { limit: 20 }], ['guru', 'master.all', {}], ['kp', 'review.weekQueue', {}], ['kp', 'dashboard.management', {}]];
function grade(value, target, limit) { if (value === null) return 'blocked'; return value <= target ? 'passed' : value <= limit ? 'warning' : 'failed'; }
const perfVerdict = (value, unit, target, limit, logs, extra) => Object.assign({ status: grade(value, target, limit), actual: value === null ? 'No measurement' : `${round(value)} ${unit} (target ≤ ${target} ${unit}, limit ${limit} ${unit})`, value, target, limit, unit, logs: logs || [] }, extra || {});

async function concurrent(ctx, users, perUser) {
  const toks = [await login(ctx, 'guru'), await login(ctx, 'kp')];
  const times = []; let errors = 0;
  const t0 = Date.now();
  await Promise.all(Array.from({ length: users }, async (_, u) => {
    for (let i = 0; i < perUser; i++) {
      const [who, action, p] = API_MIX[(u + i) % API_MIX.length];
      const r = await apiCall(ctx.target, action, p, who === 'kp' ? toks[1] : toks[0]);
      times.push(r.ms); if (!r.ok) errors++;
      ctx.sample('http', { kind: 'concurrent', endpoint: action, users, ms: r.ms, ok: r.ok });
    }
  }));
  const secs = (Date.now() - t0) / 1000;
  const row = { users, total: times.length, errors, p50: pct(times, 50), p95: pct(times, 95), rps: times.length / secs };
  ctx.sample('concurrency', row);
  return row;
}
const concCheck = (id, users, target, limit) => ({ id, module: 'Concurrency', severity: 'High', description: `${users} concurrent users (5 requests each)`, expected: `p95 ≤ ${target} ms and 0 errors`,
  recommendation: 'Reduce sheet reads per request (cache master data, read only the columns needed) and check the slowest endpoint in the API chart.',
  run: async (ctx) => {
    const r = await concurrent(ctx, users, 5);
    const v = perfVerdict(r.p95, 'ms', target, limit, [`${r.total} requests, ${r.errors} errors, p50 ${round(r.p50)} ms, p95 ${round(r.p95)} ms, ${round(r.rps)} req/s`]);
    if (r.errors) { v.status = 'failed'; v.actual += `, ${r.errors} errors`; }
    return v;
  } });

const PERFORMANCE = [
  { id: 'PF-01', module: 'Login', severity: 'High', description: 'Login response time (20 logins)', expected: 'p95 ≤ 250 ms',
    recommendation: 'Profile Auth.login: password hashing rounds and the USERS lookup are the main costs.',
    run: async (ctx) => {
      const times = []; const accs = Object.keys(ACC);
      for (let i = 0; i < 20; i++) { await ctx.gate(); const who = accs[i % accs.length]; const r = await apiCall(ctx.target, 'auth.login', { email: ACC[who], password: DEMO_PASS }); times.push(r.ms); ctx.sample('http', { kind: 'login', endpoint: 'auth.login', ms: r.ms, ok: r.ok }); if (r.ok && !ctx.tokens[who]) ctx.tokens[who] = r.body.data.token; }
      return perfVerdict(pct(times, 95), 'ms', 250, 750, [`samples: ${times.map((t) => round(t, 0)).join(', ')}`]);
    } },
  { id: 'PF-02', module: 'API', severity: 'High', description: 'API response time, 6 read endpoints × 10 calls', expected: 'p95 ≤ 150 ms',
    recommendation: 'Look at the slowest endpoint in the API chart and cache or narrow its sheet reads.',
    run: async (ctx) => {
      const times = []; const logs = [];
      for (const [who, action, p] of API_MIX) {
        const t = await login(ctx, who); const mine = [];
        for (let i = 0; i < 10; i++) { await ctx.gate(); const r = await apiCall(ctx.target, action, p, t); mine.push(r.ms); times.push(r.ms); ctx.sample('http', { kind: 'api', endpoint: action, ms: r.ms, ok: r.ok }); }
        logs.push(`${action}: p50 ${round(pct(mine, 50))} ms, p95 ${round(pct(mine, 95))} ms`);
      }
      return perfVerdict(pct(times, 95), 'ms', 150, 500, logs);
    } },
  { id: 'PF-03', module: 'Page load', severity: 'Medium', description: 'Page loading time: login page ready (5 loads, headless Chromium)', expected: '≤ 1500 ms (median)',
    recommendation: 'Defer chart/icon libraries until after login and trim inline CSS/JS on the first page.',
    run: async (ctx) => pageLoad(ctx, false) },
  { id: 'PF-04', module: 'Page load', severity: 'Medium', description: 'Dashboard ready after login (3 runs, headless Chromium)', expected: '≤ 2500 ms (median)',
    recommendation: 'Load dashboard data in one API call and render charts after the summary cards.',
    run: async (ctx) => pageLoad(ctx, true) },
  { id: 'PF-05', module: 'Database', severity: 'Medium', description: 'Database query performance (DatabaseService on the demo data)', expected: 'p95 ≤ 25 ms per query',
    recommendation: 'Avoid full-table reads in hot paths; use DB.get by id or cached indexes.',
    run: async (ctx) => {
      const env = ctx.dbEnv || (ctx.dbEnv = dbEnv()); const DB = env.ctx.DB; const times = []; const logs = [];
      const someId = (DB.all('RPH_RECORDS')[0] || {}).rphId;
      const ops = [['all RPH_RECORDS (cold)', () => { DB.reset(); DB.all('RPH_RECORDS'); }], ['all RPH_RECORDS (cached)', () => DB.all('RPH_RECORDS')],
        ['get RPH by id', () => DB.get('RPH_RECORDS', someId)], ['filter SUBMITTED', () => DB.all('RPH_RECORDS', (r) => r.status === 'SUBMITTED')],
        ['update + lock', () => DB.withLock(() => DB.update('RPH_RECORDS', someId, { followUp: 'probe ' + Date.now() }))]];
      for (const [name, fn] of ops) {
        const mine = [];
        for (let i = 0; i < 15; i++) { const t0 = process.hrtime.bigint(); fn(); const ms = Number(process.hrtime.bigint() - t0) / 1e6; mine.push(ms); times.push(ms); ctx.sample('db', { op: name, ms }); }
        logs.push(`${name}: p50 ${round(pct(mine, 50), 2)} ms, p95 ${round(pct(mine, 95), 2)} ms`);
      }
      return perfVerdict(pct(times, 95), 'ms', 25, 100, logs);
    } },
  concCheck('PF-06', 10, 500, 1500),
  concCheck('PF-07', 25, 1000, 3000),
  concCheck('PF-08', 50, 2000, 6000),
  { id: 'PF-09', module: 'Resources', severity: 'Medium', description: 'CPU utilisation of the app server during the performance phase', expected: 'average ≤ 70 % of one core',
    recommendation: 'Profile the busiest endpoint; the emulated backend runs single-threaded like Apps Script.',
    run: async (ctx) => { const s = ctx.phaseSamples('resource'); const v = avg(s.map((x) => x.cpu)); return perfVerdict(v, '%', 70, 95, [`${s.length} samples, peak ${round(Math.max(0, ...s.map((x) => x.cpu)))} %`]); } },
  { id: 'PF-10', module: 'Resources', severity: 'Medium', description: 'Memory of the app server during the performance phase', expected: 'peak RSS ≤ 300 MB',
    recommendation: 'Check for growing caches (DB table cache, sessions) in the server process.',
    run: async (ctx) => { const s = ctx.phaseSamples('resource'); const v = s.length ? Math.max(...s.map((x) => x.rssMB)) : null; return perfVerdict(v, 'MB', 300, 600, [`${s.length} samples, average ${round(avg(s.map((x) => x.rssMB)))} MB`]); } },
  { id: 'PF-11', module: 'Reliability', severity: 'High', description: 'Error rate of all performance requests', expected: '≤ 0.5 % failed requests',
    recommendation: 'Open the failed requests in the log; fix the endpoint or the timeout that caused them.',
    run: async (ctx) => {
      const s = ctx.phaseSamples('http'); if (!s.length) return perfVerdict(null, '%', 0.5, 2);
      const errs = s.filter((x) => !x.ok).length;
      return perfVerdict((errs / s.length) * 100, '%', 0.5, 2, [`${errs} failed of ${s.length} requests`]);
    } }
];

async function pageLoad(ctx, afterLogin) {
  let chromium; try { ({ chromium } = require('playwright')); } catch (e) { return { status: 'blocked', actual: 'Playwright is not installed', logs: [] }; }
  const browser = await chromium.launch(); const times = []; const logs = [];
  try {
    for (let i = 0; i < (afterLogin ? 3 : 5); i++) {
      await ctx.gate();
      const page = await browser.newPage();
      const t0 = Date.now();
      await page.goto(ctx.target.base + '/'); await page.waitForSelector('#li-email', { timeout: 20000 });
      if (!afterLogin) { const ms = Date.now() - t0; times.push(ms); ctx.sample('page', { name: 'Login page', ms }); }
      else {
        await page.fill('#li-email', ACC.guru); await page.fill('#li-pass', DEMO_PASS);
        const t1 = Date.now();
        await page.click('#form-login button[type=submit]');
        await page.waitForSelector('#view .stat', { timeout: 30000 });
        const ms = Date.now() - t1; times.push(ms); ctx.sample('page', { name: 'Dashboard after login', ms });
      }
      await page.close();
    }
  } finally { await browser.close(); }
  logs.push('samples: ' + times.join(', ') + ' ms');
  return afterLogin ? perfVerdict(pct(times, 50), 'ms', 2500, 6000, logs) : perfVerdict(pct(times, 50), 'ms', 1500, 4000, logs);
}

module.exports = { SECURITY, DATABASE, PERFORMANCE, login, sleep };
