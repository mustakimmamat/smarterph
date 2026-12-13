/**
 * Tiny test framework (no dependencies).
 *
 * Machine-readable mode (used by the testing dashboard, tools/dashboard):
 *   TEST_EVENTS=1   also print one "@@EVT {json}" line per suite / test start / test result
 *   TEST_LIST=1     register tests without running them (discovery); suites still execute their bodies
 *   TEST_UNTIL=n    run only tests 1..n of the file (later tests of the same file are skipped), used to run
 *                   selected tests together with the earlier tests they depend on
 */
'use strict';
const results = { pass: 0, fail: 0, failures: [] };
const EVENTS = !!process.env.TEST_EVENTS;
const LIST = !!process.env.TEST_LIST;
const UNTIL = Number(process.env.TEST_UNTIL || 0);
let currentSuite = '';
let idx = 0;
let assertions = 0;
const emit = (o) => { if (EVENTS) process.stdout.write('@@EVT ' + JSON.stringify(o) + '\n'); };

function suite(name, fn) { currentSuite = name; console.log('\n▶ ' + name); emit({ type: 'suite', suite: name }); fn(); }
function test(name, fn) {
  idx++;
  if (LIST) { emit({ type: 'discover', idx, suite: currentSuite, name }); return; }
  if (UNTIL && idx > UNTIL) return;
  emit({ type: 'start', idx, suite: currentSuite, name });
  assertions = 0;
  const t0 = process.hrtime.bigint();
  try {
    fn(); results.pass++; console.log('  ✓ ' + name);
    emit({ type: 'result', idx, suite: currentSuite, name, status: 'passed', ms: Number(process.hrtime.bigint() - t0) / 1e6, assertions });
  } catch (e) {
    results.fail++; results.failures.push(currentSuite + ' › ' + name + ': ' + e.message); console.log('  ✗ ' + name + '\n      ' + e.message);
    emit({ type: 'result', idx, suite: currentSuite, name, status: 'failed', ms: Number(process.hrtime.bigint() - t0) / 1e6, assertions, error: e.message, stack: String(e.stack || '').split('\n').slice(0, 6).join('\n') });
  }
}
function eq(a, b, msg) { assertions++; if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ` – got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`); }
function ok(v, msg) { assertions++; if (!v) throw new Error(msg || 'expected truthy'); }
function okRes(r, msg) { assertions++; if (!r.ok) throw new Error((msg || 'expected ok') + ' – ' + JSON.stringify(r.error)); return r.data; }
function errRes(r, code, msg) { assertions++; if (r.ok) throw new Error((msg || 'expected error') + ' – got ok'); if (code && r.error.code !== code) throw new Error(`${msg || 'error code'} – got ${r.error.code} (${r.error.message}), expected ${code}`); return r.error; }
module.exports = { suite, test, eq, ok, okRes, errRes, results };
