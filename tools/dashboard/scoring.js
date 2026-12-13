'use strict';
/**
 * Scores derived ONLY from the results of a run. The same text is shown in the dashboard ("Scoring criteria").
 * A category with no executed tests is "Not tested" (grey) and is left out of the overall score.
 */
const SEV_W = { Critical: 3, High: 2, Medium: 1, Low: 1 };

const CRITERIA = [
  { key: 'performance', name: 'Performance', weight: 15,
    rule: 'Mean score of the performance checks (PF-xx). A check scores 100 at or below its target, falls linearly to 50 at its limit and to 0 at twice the limit. Status: green ≥ 85, yellow ≥ 60, red below.' },
  { key: 'security', name: 'Security', weight: 25,
    rule: 'Severity-weighted pass rate of the security checks (SEC-xx; Critical ×3, High ×2, Medium ×1). Status: red if any Critical check failed, yellow if any other check failed, green if all passed.' },
  { key: 'reliability', name: 'Reliability', weight: 35,
    rule: 'Pass rate of executed functional tests (backend phases 1–9) and browser UI checks. Blocked tests count as not passed. Status: green ≥ 98 %, yellow ≥ 90 %, red below.' },
  { key: 'database', name: 'Database integrity', weight: 15,
    rule: 'Severity-weighted pass rate of the database checks (DB-xx: referential integrity, schema, unique keys, text safety, sheet growth). Status: red if any Critical check failed, yellow if any other failed, green if all passed.' },
  { key: 'network', name: 'Network stability', weight: 10,
    rule: 'Share of HTTP requests to the app server that completed with a valid response (no connection error, timeout or non-200). Measured over local HTTP to the dev server; Apps Script\'s own network cannot be measured locally. Status: green ≥ 99.5 %, yellow ≥ 98 %, red below.' },
  { key: 'readiness', name: 'Overall readiness', weight: 0,
    rule: 'Weighted mean of the tested categories (reliability 35, security 25, performance 15, database 15, network 10; re-normalised over tested categories). Any failed Critical test makes the system "Not ready". Green "Ready" ≥ 90, yellow "Ready with warnings" ≥ 75, red "Not ready" below. A readiness verdict is given only for a complete full run: grey "In progress", "Incomplete" (tests not run, e.g. stopped) or "Partial" (selected tests, or a category not tested) otherwise.' }
];

function perfScore(r) {
  if (r.value === null || r.value === undefined || !r.target) return r.status === 'passed' ? 100 : r.status === 'warning' ? 60 : 0;
  const v = r.value, t = r.target, l = r.limit;
  if (v <= t) return 100;
  if (v <= l) return 100 - 50 * ((v - t) / (l - t));
  return Math.max(0, 50 - 50 * ((v - l) / l));
}
const level = (s, g, y) => (s === null ? 'grey' : s >= g ? 'green' : s >= y ? 'yellow' : 'red');

function weighted(results) {
  const done = results.filter((r) => ['passed', 'failed', 'warning'].includes(r.status));
  if (!done.length) return { score: null, color: 'grey', label: 'Not tested', tested: 0 };
  let w = 0, got = 0;
  done.forEach((r) => { const k = SEV_W[r.severity] || 1; w += k; if (r.status === 'passed') got += k; else if (r.status === 'warning') got += k / 2; });
  const critFail = done.some((r) => r.status === 'failed' && r.severity === 'Critical');
  const anyFail = done.some((r) => r.status !== 'passed');
  const color = critFail ? 'red' : anyFail ? 'yellow' : 'green';
  return { score: (got / w) * 100, color, label: critFail ? 'Fail' : anyFail ? 'Warning' : 'Pass', tested: done.length };
}

function compute(run) {
  const all = Object.values(run.results || {});
  const by = (ph) => all.filter((r) => r.phase === ph);
  const out = {};

  const perf = by('performance').filter((r) => ['passed', 'failed', 'warning'].includes(r.status));
  if (perf.length) { const s = perf.reduce((a, r) => a + perfScore(r), 0) / perf.length; out.performance = { score: s, color: level(s, 85, 60), label: s >= 85 ? 'Good' : s >= 60 ? 'Needs attention' : 'Poor', tested: perf.length }; }
  else out.performance = { score: null, color: 'grey', label: 'Not tested', tested: 0 };

  out.security = weighted(by('security'));
  out.database = weighted(by('database'));

  const rel = all.filter((r) => (r.phase === 'functional' || r.phase === 'ui') && ['passed', 'failed', 'blocked', 'warning'].includes(r.status));
  if (rel.length) { const s = (rel.filter((r) => r.status === 'passed').length / rel.length) * 100; out.reliability = { score: s, color: level(s, 98, 90), label: `${rel.filter((r) => r.status === 'passed').length}/${rel.length} passed`, tested: rel.length }; }
  else out.reliability = { score: null, color: 'grey', label: 'Not tested', tested: 0 };

  const net = run.network || { total: 0, failed: 0 };
  if (net.total) { const s = (1 - net.failed / net.total) * 100; out.network = { score: s, color: level(s, 99.5, 98), label: `${net.total - net.failed}/${net.total} requests OK`, tested: net.total }; }
  else out.network = { score: null, color: 'grey', label: 'Not tested', tested: 0 };

  const cats = CRITERIA.filter((c) => c.weight);
  const tested = cats.filter((c) => out[c.key].score !== null);
  const critFail = all.some((r) => r.status === 'failed' && r.severity === 'Critical');
  if (!tested.length) out.readiness = { score: null, color: 'grey', label: 'Not tested' };
  else {
    const wsum = tested.reduce((a, c) => a + c.weight, 0);
    const s = tested.reduce((a, c) => a + out[c.key].score * c.weight, 0) / wsum;
    const partial = tested.length < cats.length;
    let color = s >= 90 ? 'green' : s >= 75 ? 'yellow' : 'red', label = s >= 90 ? 'Ready' : s >= 75 ? 'Ready with warnings' : 'Not ready';
    const notRun = all.filter((r) => ['not_tested', 'queued', 'running'].includes(r.status)).length;
    if (critFail) { color = 'red'; label = 'Not ready (critical failure)'; }
    else if (run.status === 'running') { color = 'grey'; label = 'In progress'; }
    else if (notRun) { color = 'grey'; label = `Incomplete (${notRun} test${notRun > 1 ? 's' : ''} not run)`; }
    else if (run.mode && run.mode !== 'full') { color = 'grey'; label = 'Partial (selected tests only)'; }
    else if (partial) { color = 'grey'; label = `Partial (${tested.length}/${cats.length} categories tested)`; }
    out.readiness = { score: s, color, label, partial: partial || !!notRun || (run.mode && run.mode !== 'full') };
  }

  const count = (st) => all.filter((r) => r.status === st).length;
  out.counts = { total: all.length, executed: all.filter((r) => ['passed', 'failed', 'warning', 'blocked'].includes(r.status)).length,
    passed: count('passed'), failed: count('failed'), warning: count('warning'), blocked: count('blocked'), notTested: count('not_tested') + count('queued'),
    critical: all.filter((r) => r.status === 'failed' && r.severity === 'Critical').length };
  return out;
}

module.exports = { CRITERIA, compute, perfScore };
