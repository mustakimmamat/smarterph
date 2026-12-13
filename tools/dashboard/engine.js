'use strict';
/**
 * Test execution engine. Runs the project's real test suites and checks, in phases:
 *   functional  – tests/phaseN.test.js (backend in the GAS emulator), one child process per file
 *   database    – DB-xx checks
 *   security    – SEC-xx checks (static source checks + calls to the running app)
 *   performance – PF-xx measurements against the running app
 *   ui          – tests/ui-smoke.js (Playwright, real browser)
 * Pause/resume: child processes are suspended with SIGSTOP/SIGCONT; in-process checks wait at the next step.
 * Stop: children are terminated; tests that did not run are reported as "Not tested".
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const EventEmitter = require('events');
const { ROOT, now, sleep, treeSampler, startTarget } = require('./util');
const util = require('./util');
const checks = require('./checks');
const scoring = require('./scoring');
const store = require('./store');

const PHASES = [
  { key: 'functional', name: 'Functional (backend)' },
  { key: 'database', name: 'Database integrity' },
  { key: 'security', name: 'Security audit' },
  { key: 'performance', name: 'Performance' },
  { key: 'ui', name: 'Browser UI' }
];
const FILES = fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => /^phase\d+\.test\.js$/.test(f)).sort((a, b) => parseInt(a.slice(5), 10) - parseInt(b.slice(5), 10));
const CHECKS = { database: checks.DATABASE, security: checks.SECURITY, performance: checks.PERFORMANCE };

function functionalSeverity(suite, name) {
  const s = suite + ' ' + name;
  if (/auth|login|password|session|rbac|permission|scope|forbidden|self-review|security|token/i.test(s)) return 'Critical';
  if (/review|submit|approv|withdraw|delete|backup|restore|integrity|grid|database|lock/i.test(s)) return 'High';
  return 'Medium';
}
function uiSeverity(section, name) {
  if (/startup|iframe|login/i.test(section + ' ' + name)) return 'Critical';
  if (/workflow/i.test(section)) return 'High';
  if (/responsive/i.test(section)) return 'Low';
  return 'Medium';
}

class Engine extends EventEmitter {
  constructor() {
    super();
    this.status = 'idle'; // idle | running | paused | stopping
    this.run = null;
    this.catalog = null; // discovered tests
    this.children = new Set();
    this.lastUpdate = now();
    util.apiCall.hook = null;
  }

  /* ---------- catalog (test discovery) ---------- */
  discover() {
    const list = [];
    for (const f of FILES) {
      const n = parseInt(f.slice(5), 10);
      const out = require('child_process').spawnSync(process.execPath, [path.join(ROOT, 'tests', 'run-tests.js'), f.replace('.test.js', '.test')], { cwd: ROOT, env: Object.assign({}, process.env, { TEST_EVENTS: '1', TEST_LIST: '1' }), encoding: 'utf8', timeout: 60000 });
      String(out.stdout).split('\n').filter((l) => l.startsWith('@@EVT ')).map((l) => JSON.parse(l.slice(6))).filter((e) => e.type === 'discover').forEach((e) => {
        list.push({ id: `P${n}-${String(e.idx).padStart(3, '0')}`, phase: 'functional', file: f, idx: e.idx, module: e.suite.replace(/^Phase \d+\s*·\s*/, ''), description: e.name,
          expected: 'All assertions in the test pass', severity: functionalSeverity(e.suite, e.name) });
      });
    }
    for (const ph of ['database', 'security', 'performance']) CHECKS[ph].forEach((c) => list.push({ id: c.id, phase: ph, module: c.module, description: c.description, expected: c.expected, severity: c.severity, recommendation: c.recommendation }));
    // UI checks are produced by tests/ui-smoke.js at run time; the last run's list is reused for planning.
    const last = store.lastUiCatalog();
    last.forEach((u) => list.push(Object.assign({}, u, { phase: 'ui' })));
    this.catalog = list;
    return list;
  }

  snapshot() {
    return { status: this.status, lastUpdate: this.lastUpdate, run: this.run ? store.summarize(this.run) : null, phases: PHASES, criteria: scoring.CRITERIA };
  }

  touch(kind, data) { this.lastUpdate = now(); this.emit('event', { kind, data, t: this.lastUpdate }); }
  log(level, msg, extra) {
    if (!this.run) return;
    const e = Object.assign({ t: now(), level, phase: this.run.current.phase, msg }, extra || {});
    this.run.logs.push(e); if (this.run.logs.length > 5000) this.run.logs.shift();
    this.touch('log', e);
  }
  sample(kind, row) {
    if (!this.run) return;
    const r = Object.assign({ t: now(), phase: this.run.current.phase }, row);
    (this.run.samples[kind] = this.run.samples[kind] || []).push(r);
    this.touch('sample', { kind, row: r });
  }
  setResult(id, patch) {
    const r = this.run.results[id];
    Object.assign(r, patch);
    if (['passed', 'failed', 'warning', 'blocked'].includes(r.status)) {
      r.finishedAt = now();
      const ph = this.run.phases.find((p) => p.key === r.phase); if (ph) ph.done++;
      if (r.status === 'failed') store.recordFailure(r, this.run.id);
      this.run.scores = scoring.compute(this.run);
    }
    this.touch('result', r);
  }

  /* ---------- controls ---------- */
  async start(opts = {}) {
    if (this.status !== 'idle') throw new Error('A test run is already in progress.');
    const catalog = this.discover();
    const sel = opts.ids ? new Set(opts.ids) : null;
    const phasesWanted = opts.phases && opts.phases.length ? opts.phases : PHASES.map((p) => p.key);
    let planned = catalog.filter((t) => phasesWanted.includes(t.phase) && (!sel || sel.has(t.id)));
    const runUi = phasesWanted.includes('ui') && (!sel || [...sel].some((id) => id.startsWith('UI-')));
    if (runUi) planned = planned.filter((t) => t.phase !== 'ui'); // UI list is rebuilt from the live run
    const id = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
    this.run = {
      id, mode: opts.mode || (sel ? 'selected' : 'full'), label: opts.label || '', startedAt: now(), endedAt: null, status: 'running', retestBugs: opts.retestBugs || [],
      phases: PHASES.filter((p) => phasesWanted.includes(p.key) && (planned.some((t) => t.phase === p.key) || (p.key === 'ui' && runUi)))
        .map((p) => ({ key: p.key, name: p.name, status: 'queued', planned: p.key === 'ui' ? (store.lastUiCatalog().length || null) : planned.filter((t) => t.phase === p.key).length, done: 0 })),
      current: { phase: null, test: null }, results: {}, logs: [], samples: { resource: [], http: [], page: [], db: [], concurrency: [] }, network: { total: 0, failed: 0 }, scores: null
    };
    planned.forEach((t) => { this.run.results[t.id] = Object.assign({}, t, { status: 'queued', actual: '', ms: null, logs: [] }); });
    this.status = 'running';
    util.apiCall.hook = (r) => { if (!this.run) return; this.run.network.total++; if (!r.transportOk) this.run.network.failed++; };
    this.log('info', `Run ${id} started (${this.run.mode}${opts.label ? ': ' + opts.label : ''}); ${planned.length} tests planned${runUi ? ' + browser UI suite' : ''}`);
    this.touch('state', this.snapshot());
    this.sampler = setInterval(() => this.sampleResources(), 250);
    this.saver = setInterval(() => store.saveRun(this.run), 5000);
    this.loop(sel, runUi).catch((e) => this.log('error', 'Engine error: ' + e.stack)).finally(() => this.finish());
    return this.run.id;
  }

  async loop(sel, runUi) {
    for (const ph of this.run.phases) {
      if (this.status === 'stopping') break;
      ph.status = 'running'; this.run.current = { phase: ph.key, test: null };
      this.log('info', `Phase started: ${ph.name}`); this.touch('state', this.snapshot());
      try {
        if (ph.key === 'functional') await this.runFunctional(sel);
        else if (ph.key === 'ui') await this.runUi();
        else await this.runChecks(ph.key);
        ph.status = this.status === 'stopping' ? 'stopped' : 'done';
      } catch (e) {
        ph.status = 'error'; this.log('error', `Phase ${ph.name} aborted: ${e.message}`);
        Object.values(this.run.results).filter((r) => r.phase === ph.key && ['queued', 'running'].includes(r.status)).forEach((r) => this.setResult(r.id, { status: 'blocked', actual: 'Blocked: ' + e.message }));
      }
      this.log('info', `Phase finished: ${ph.name}`);
    }
    if (this.target) { this.target.stop(); this.target = null; }
  }

  finish() {
    clearInterval(this.sampler); clearInterval(this.saver);
    const stopped = this.status === 'stopping';
    Object.values(this.run.results).filter((r) => ['queued', 'running'].includes(r.status)).forEach((r) => { r.status = 'not_tested'; r.actual = stopped ? 'Not run: testing was stopped' : 'Not run'; });
    this.run.status = stopped ? 'stopped' : 'completed';
    this.run.endedAt = now(); this.run.current = { phase: null, test: null };
    this.run.scores = scoring.compute(this.run);
    store.finishRetests(this.run);
    store.saveRun(this.run);
    this.status = 'idle';
    this.log('info', `Run ${this.run.id} ${this.run.status}: ${this.run.scores.counts.passed} passed, ${this.run.scores.counts.failed} failed, ${this.run.scores.counts.warning} warnings, ${this.run.scores.counts.blocked} blocked`);
    util.apiCall.hook = null;
    this.touch('state', this.snapshot());
    this.touch('finished', { id: this.run.id });
  }

  pause() {
    if (this.status !== 'running') throw new Error('Nothing is running.');
    this.status = 'paused';
    this.children.forEach((c) => { try { process.kill(-c.pid, 'SIGSTOP'); } catch (e) { /* gone */ } });
    this.log('warn', 'Testing paused'); this.touch('state', this.snapshot());
  }
  resume() {
    if (this.status !== 'paused') throw new Error('Testing is not paused.');
    this.status = 'running';
    this.children.forEach((c) => { try { process.kill(-c.pid, 'SIGCONT'); } catch (e) { /* gone */ } });
    this.log('info', 'Testing resumed'); this.touch('state', this.snapshot());
  }
  stop() {
    if (!['running', 'paused'].includes(this.status)) throw new Error('Nothing is running.');
    const wasPaused = this.status === 'paused';
    this.status = 'stopping';
    this.children.forEach((c) => { try { if (wasPaused) process.kill(-c.pid, 'SIGCONT'); process.kill(-c.pid, 'SIGTERM'); } catch (e) { /* gone */ } });
    this.log('warn', 'Stop requested: finishing the current step, remaining tests will not run'); this.touch('state', this.snapshot());
  }
  async gate() { while (this.status === 'paused') await sleep(200); if (this.status === 'stopping') throw new StopSignal(); }

  sampleResources() {
    if (this.status !== 'running' || !this.subjectPid) return;
    if (!this._sampler || this._samplerPid !== this.subjectPid) { this._sampler = treeSampler(this.subjectPid); this._samplerPid = this.subjectPid; this._sampler(); return; }
    const s = this._sampler(); if (s) this.sample('resource', { cpu: s.cpu, rssMB: s.rssMB, subject: this.subjectName });
  }

  spawnChild(args, env, name) {
    const child = spawn(process.execPath, args, { cwd: ROOT, env: Object.assign({}, process.env, env || {}), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.children.add(child); this.subjectPid = child.pid; this.subjectName = name;
    child.on('exit', () => { this.children.delete(child); });
    if (this.status === 'paused') { try { process.kill(-child.pid, 'SIGSTOP'); } catch (e) { /* */ } }
    return child;
  }

  /* ---------- functional ---------- */
  async runFunctional(sel) {
    const byFile = {};
    Object.values(this.run.results).filter((r) => r.phase === 'functional').forEach((r) => { (byFile[r.file] = byFile[r.file] || []).push(r); });
    for (const f of FILES) {
      if (!byFile[f]) continue;
      if (this.status === 'stopping') return;
      await this.gate().catch(() => {});
      if (this.status === 'stopping') return;
      const n = parseInt(f.slice(5), 10);
      const wanted = new Set(byFile[f].map((r) => r.idx));
      const until = sel ? Math.max(...wanted) : 0;
      this.log('info', `Running ${f}${until ? ` (tests 1–${until}; earlier tests run as setup)` : ''}`);
      await new Promise((resolve) => {
        const child = this.spawnChild([path.join(ROOT, 'tests', 'run-tests.js'), f.replace('.test.js', '.test')], { TEST_EVENTS: '1', TEST_UNTIL: until ? String(until) : '' }, 'test process ' + f);
        let buf = '', errBuf = '';
        child.stdout.on('data', (d) => {
          buf += d; let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i); buf = buf.slice(i + 1);
            if (!line.startsWith('@@EVT ')) continue;
            const e = JSON.parse(line.slice(6)); const id = `P${n}-${String(e.idx).padStart(3, '0')}`;
            const mine = wanted.has(e.idx) && this.run.results[id];
            if (e.type === 'start' && mine) { this.run.current.test = id; this.setResult(id, { status: 'running', startedAt: now() }); this.touch('state', this.snapshot()); }
            if (e.type === 'result') {
              if (!mine) { this.log('info', `setup ${id} ${e.status}: ${e.name}`); continue; }
              const passed = e.status === 'passed';
              this.setResult(id, { status: e.status, ms: e.ms, actual: passed ? `All ${e.assertions} assertion(s) passed` : e.error, logs: passed ? [`${e.assertions} assertions passed in ${e.ms.toFixed(2)} ms`] : [e.error, e.stack].filter(Boolean),
                recommendation: passed ? undefined : `Reproduce with "node tests/run-tests.js phase${n}". Failing assertion: ${e.error}. Fix the service behind "${this.run.results[id].module}", then re-test.` });
              this.log(passed ? 'pass' : 'fail', `${id} ${passed ? 'PASSED' : 'FAILED'} (${e.ms.toFixed(1)} ms) ${e.name}${passed ? '' : ' — ' + e.error}`, { testId: id });
            }
          }
        });
        child.stderr.on('data', (d) => { errBuf += d; });
        child.on('exit', (code, signal) => {
          const left = byFile[f].filter((r) => ['queued', 'running'].includes(this.run.results[r.id].status));
          if (left.length && this.status !== 'stopping') {
            const why = `Test process ended (${signal || 'exit ' + code}) before this test ran. ${errBuf.trim().split('\n').slice(-3).join(' ')}`;
            left.forEach((r) => this.setResult(r.id, { status: 'blocked', actual: why, logs: [errBuf.slice(-2000)] }));
            this.log('error', `${f}: ${left.length} test(s) blocked — ${why}`);
          }
          resolve();
        });
      });
    }
  }

  /* ---------- in-process checks (database / security / performance) ---------- */
  async ensureTarget() {
    if (this.target && this.target.child.exitCode === null) return this.target;
    this.target = await startTarget((l, m) => this.log(l, m));
    this.tokens = {};
    return this.target;
  }
  async runChecks(phase) {
    const target = await this.ensureTarget();
    this.subjectPid = target.child.pid; this.subjectName = 'app server (dev server)';
    const list = CHECKS[phase].filter((c) => this.run.results[c.id]);
    const ctx = { target, tokens: this.tokens, gate: () => this.gate(), sample: (k, r) => this.sample(k, r), dbEnv: this.dbEnv,
      phaseSamples: (k) => (this.run.samples[k] || []).filter((x) => x.phase === 'performance') };
    for (const c of list) {
      try { await this.gate(); } catch (e) { return; }
      this.run.current.test = c.id; this.setResult(c.id, { status: 'running', startedAt: now() }); this.touch('state', this.snapshot());
      const t0 = Date.now();
      let out;
      try { out = await c.run(ctx); }
      catch (e) { if (e instanceof StopSignal) { this.setResult(c.id, { status: 'queued' }); return; } out = { status: 'blocked', actual: 'Blocked: ' + e.message, logs: [String(e.stack || '').split('\n').slice(0, 5).join('\n')] }; }
      this.dbEnv = ctx.dbEnv;
      const ms = Date.now() - t0;
      this.setResult(c.id, Object.assign({ ms, recommendation: c.recommendation }, out));
      this.log(out.status === 'passed' ? 'pass' : out.status === 'warning' ? 'warn' : 'fail', `${c.id} ${out.status.toUpperCase()} (${ms} ms) ${c.description} — ${out.actual}`, { testId: c.id });
    }
  }

  /* ---------- browser UI (tests/ui-smoke.js) ---------- */
  async runUi() {
    let n = 0, section = 'startup', last = Date.now(), pending = null;
    const uiList = [];
    await new Promise((resolve) => {
      const child = this.spawnChild([path.join(ROOT, 'tests', 'ui-smoke.js')], {}, 'browser UI test (Playwright + dev server)');
      let buf = '';
      const finishPending = () => { if (pending) { this.closeUi(pending.id, 'failed', pending.why); pending = null; } };
      child.stdout.on('data', (d) => {
        buf += d; let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const raw = buf.slice(0, i); buf = buf.slice(i + 1); const line = raw.trim();
          if (pending && raw.startsWith('      ')) { pending.why = (pending.why ? pending.why + ' ' : '') + line; continue; }
          finishPending();
          const sec = line.match(/^\[([^\]]+)\]\s*(.*)$/);
          if (sec) { section = sec[1] + (sec[2] ? ' – ' + sec[2] : ''); this.log('info', `UI section: ${section}`); continue; }
          const m = line.match(/^([✓✗])\s+(.*)$/);
          if (!m) continue;
          n++; const id = `UI-${String(n).padStart(3, '0')}`; const ms = Date.now() - last; last = Date.now();
          const item = { id, phase: 'ui', module: section.split(' – ')[0], description: m[2], expected: 'Page/workflow works without page errors or error states', severity: uiSeverity(section, m[2]) };
          uiList.push(item);
          this.run.results[id] = Object.assign({}, item, { status: 'running', actual: '', ms, logs: [`Section: ${section}`] });
          this.run.current.test = id;
          if (m[1] === '✓') this.closeUi(id, 'passed', 'Check passed');
          else pending = { id, why: '' };
        }
      });
      child.on('exit', (code, signal) => {
        finishPending();
        if (!n && this.status !== 'stopping') {
          this.run.results['UI-000'] = { id: 'UI-000', phase: 'ui', module: 'startup', description: 'Browser UI suite', expected: 'Suite runs', severity: 'High', status: 'blocked', actual: `UI suite ended (${signal || 'exit ' + code}) without results`, logs: [] };
          const ph = this.run.phases.find((p) => p.key === 'ui'); if (ph) ph.done++;
        }
        resolve();
      });
    });
    if (uiList.length && this.status !== 'stopping') store.saveUiCatalog(uiList);
    const ph = this.run.phases.find((p) => p.key === 'ui'); if (ph) ph.planned = n || ph.planned;
  }
  closeUi(id, status, why) {
    this.setResult(id, { status, actual: why, recommendation: status === 'failed' ? `Reproduce with "npm run ui-test" and open tests/screenshots/. Check: ${why}` : undefined, logs: this.run.results[id].logs.concat(why ? [why] : []) });
    this.log(status === 'passed' ? 'pass' : 'fail', `${id} ${status.toUpperCase()} ${this.run.results[id].description}${status === 'failed' ? ' — ' + why : ''}`, { testId: id });
  }
}
class StopSignal extends Error {}

module.exports = { Engine, PHASES };
