/** Tiny test framework (no dependencies). */
'use strict';
const results = { pass: 0, fail: 0, failures: [] };
let currentSuite = '';
function suite(name, fn) { currentSuite = name; console.log('\n▶ ' + name); fn(); }
function test(name, fn) {
  try { fn(); results.pass++; console.log('  ✓ ' + name); }
  catch (e) { results.fail++; results.failures.push(currentSuite + ' › ' + name + ': ' + e.message); console.log('  ✗ ' + name + '\n      ' + e.message); }
}
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'not equal') + ` – got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`); }
function ok(v, msg) { if (!v) throw new Error(msg || 'expected truthy'); }
function okRes(r, msg) { if (!r.ok) throw new Error((msg || 'expected ok') + ' – ' + JSON.stringify(r.error)); return r.data; }
function errRes(r, code, msg) { if (r.ok) throw new Error((msg || 'expected error') + ' – got ok'); if (code && r.error.code !== code) throw new Error(`${msg || 'error code'} – got ${r.error.code} (${r.error.message}), expected ${code}`); return r.error; }
module.exports = { suite, test, eq, ok, okRes, errRes, results };
