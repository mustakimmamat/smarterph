'use strict';
/**
 * Persistence for the dashboard (JSON files in tools/dashboard/data, git-ignored):
 *   runs/<id>.json   every test run (live runs are saved every 5 s and at the end)
 *   bugs.json        issues found by failed tests, with status history
 *   ui-catalog.json  list of browser UI checks from the last complete UI run (for planning/progress)
 *
 * Bug workflow (enforced here, not only in the UI):
 *   Open → In Progress → (Re-test runs the linked test) → Re-tested (only if that test PASSED) → Resolved
 *   "Resolved" is refused unless the bug is "Re-tested", i.e. its fix was verified by a passing re-run.
 *   A failing re-test, or the test failing again later, sets the bug back to "Open".
 */
const fs = require('fs');
const path = require('path');
const { now } = require('./util');

const DATA = process.env.DASHBOARD_DATA || path.join(__dirname, 'data');
const RUNS = path.join(DATA, 'runs');
fs.mkdirSync(RUNS, { recursive: true });
const BUGS = path.join(DATA, 'bugs.json');
const UICAT = path.join(DATA, 'ui-catalog.json');

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return d; } };
const writeJson = (f, o) => { const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(o)); fs.renameSync(tmp, f); };

function saveRun(run) { if (run) writeJson(path.join(RUNS, run.id + '.json'), run); }
function loadRun(id) {
  if (!/^[0-9A-Za-z-]+$/.test(id)) return null;
  const run = readJson(path.join(RUNS, id + '.json'), null);
  if (run && run.status !== 'running') run.scores = require('./scoring').compute(run); // always scored with the current documented rules
  return run;
}
function listRuns() {
  return fs.readdirSync(RUNS).filter((f) => f.endsWith('.json')).sort().reverse().map((f) => loadRun(f.slice(0, -5))).filter(Boolean).map(summarize);
}
function summarize(run) {
  const s = run.scores || {};
  return { id: run.id, mode: run.mode, label: run.label, status: run.status, startedAt: run.startedAt, endedAt: run.endedAt, phases: run.phases, current: run.current,
    counts: s.counts || null, scores: s, network: run.network, planned: Object.keys(run.results).length,
    perf: Object.fromEntries(Object.values(run.results).filter((r) => r.phase === 'performance' && typeof r.value === 'number').map((r) => [r.id, Math.round(r.value * 100) / 100])) };
}

const lastUiCatalog = () => readJson(UICAT, []);
const saveUiCatalog = (list) => writeJson(UICAT, list.map((u) => ({ id: u.id, module: u.module, description: u.description, expected: u.expected, severity: u.severity })));

/* ---------- bugs ---------- */
const STATUSES = ['Open', 'In Progress', 'Re-tested', 'Resolved'];
const loadBugs = () => readJson(BUGS, []);
const saveBugs = (b) => writeJson(BUGS, b);

function recordFailure(r, runId) {
  const bugs = loadBugs();
  let b = bugs.find((x) => x.testId === r.id && x.status !== 'Resolved');
  const reg = !b && bugs.find((x) => x.testId === r.id && x.status === 'Resolved');
  if (b) {
    b.occurrences++; b.lastSeenRun = runId; b.lastSeenAt = now(); b.actual = r.actual;
    if (b.status === 'Re-tested') { b.history.push({ t: now(), from: b.status, to: 'Open', note: `Failed again in run ${runId}` }); b.status = 'Open'; b.verifiedRunId = null; }
  } else {
    b = { id: 'BUG-' + String(bugs.length + 1).padStart(3, '0'), testId: r.id, phase: r.phase, title: r.description, module: r.module, severity: r.severity, status: 'Open',
      description: `${r.description}. Expected: ${r.expected}. Actual: ${r.actual}`, actual: r.actual, recommendation: r.recommendation || 'Reproduce the failing test and fix the cause, then re-test.',
      createdAt: now(), firstSeenRun: runId, lastSeenRun: runId, lastSeenAt: now(), occurrences: 1, verifiedRunId: null,
      history: [{ t: now(), from: null, to: 'Open', note: reg ? `Regression of ${reg.id} (resolved earlier), found in run ${runId}` : `Found by ${r.id} in run ${runId}` }] };
    bugs.push(b);
  }
  saveBugs(bugs);
}

function setBugStatus(id, status, note) {
  const bugs = loadBugs(); const b = bugs.find((x) => x.id === id);
  if (!b) throw Object.assign(new Error('Bug not found'), { code: 404 });
  if (!STATUSES.includes(status)) throw Object.assign(new Error('Unknown status'), { code: 400 });
  if (status === 'Re-tested') throw Object.assign(new Error('"Re-tested" is set only by a passing re-test. Use the Re-test button.'), { code: 409 });
  if (status === 'Resolved') {
    if (b.status !== 'Re-tested' || !b.verifiedRunId) throw Object.assign(new Error('Cannot resolve: the fix has not been verified. Run Re-test first; it must pass.'), { code: 409 });
    const run = loadRun(b.verifiedRunId); const res = run && run.results[b.testId];
    if (!res || res.status !== 'passed') throw Object.assign(new Error('Cannot resolve: the verification run does not show this test as passed.'), { code: 409 });
  }
  if (b.status !== status) { b.history.push({ t: now(), from: b.status, to: status, note: note || '' }); b.status = status; }
  else if (note) b.history.push({ t: now(), from: status, to: status, note });
  saveBugs(bugs); return b;
}

function markRetesting(ids, runId) {
  const bugs = loadBugs();
  bugs.filter((b) => ids.includes(b.id)).forEach((b) => b.history.push({ t: now(), from: b.status, to: b.status, note: `Re-test started (run ${runId})` }));
  saveBugs(bugs);
}
function finishRetests(run) {
  if (!run.retestBugs || !run.retestBugs.length) return;
  const bugs = loadBugs();
  run.retestBugs.forEach((bid) => {
    const b = bugs.find((x) => x.id === bid); if (!b) return;
    const r = run.results[b.testId];
    if (r && r.status === 'passed') { b.history.push({ t: now(), from: b.status, to: 'Re-tested', note: `Verified: ${b.testId} passed in run ${run.id}` }); b.status = 'Re-tested'; b.verifiedRunId = run.id; }
    else if (r && ['failed', 'warning'].includes(r.status)) { b.history.push({ t: now(), from: b.status, to: 'Open', note: `Re-test ${r.status} in run ${run.id}: ${r.actual}` }); b.status = 'Open'; b.verifiedRunId = null; }
    else b.history.push({ t: now(), from: b.status, to: b.status, note: `Re-test did not complete (${r ? r.status : 'not run'}) in run ${run.id}` });
  });
  saveBugs(bugs);
}

module.exports = { saveRun, loadRun, listRuns, summarize, lastUiCatalog, saveUiCatalog, loadBugs, recordFailure, setBugStatus, markRetesting, finishRetests, STATUSES, DATA };
