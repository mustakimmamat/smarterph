'use strict';
const path = require('path');
const fs = require('fs');
const { results } = require('./harness');
const only = process.argv[2];
fs.readdirSync(__dirname).filter(f => /^phase\d.*\.test\.js$/.test(f) && (!only || f.includes(only))).sort()
  .forEach(f => require(path.join(__dirname, f)));
console.log(`\n${results.pass} passed, ${results.fail} failed`);
if (results.fail) { console.log('\nFailures:\n - ' + results.failures.join('\n - ')); process.exit(1); }
