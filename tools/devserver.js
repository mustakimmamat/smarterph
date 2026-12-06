#!/usr/bin/env node
/**
 * Local development server – NOT used in production.
 * Serves the real frontend (src/frontend) and executes the real backend code (src/*.js) inside the
 * GAS emulation from tests/gas-mocks.js. google.script.run is shimmed to POST to /gas/<fn>.
 *
 *   node tools/devserver.js [--port 8080] [--demo] [--fake-ai]
 *     --demo     seeds a DEMONSTRATION school (clearly fictitious data) for UI testing
 *     --fake-ai  answers Gemini calls with canned responses (to exercise the AI UI offline)
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadBackend } = require('../tests/gas-mocks');

const args = process.argv.slice(2);
const PORT = Number((args[args.indexOf('--port') + 1]) || 0) || 8080;
const SRC = path.join(__dirname, '..', 'src');
const NM = path.join(__dirname, '..', 'node_modules');

const fakeAi = args.includes('--fake-ai') ? require('./fake-ai') : null;
const env = loadBackend({ fetchHandler: fakeAi ? fakeAi.handler : null, activeEmail: process.env.DEV_GOOGLE_EMAIL || '' });
if (fakeAi) env.state.props.set('GEMINI_API_KEY', 'DEV-FAKE-KEY-0000000000000000');
if (args.includes('--demo')) require('./demo-seed').seed(env);

function render(file) {
  let s = fs.readFileSync(path.join(SRC, file + '.html'), 'utf8');
  s = s.replace(/<\?!=\s*include\('([^']+)'\);?\s*\?>/g, (_, f) => render(f));
  return s;
}

const SHIM = `<script>
(function(){
  function runner(ok, fail){
    return new Proxy({}, { get: function(_, name){
      if (name === 'withSuccessHandler') return function(fn){ return runner(fn, fail); };
      if (name === 'withFailureHandler') return function(fn){ return runner(ok, fn); };
      return function(){ var a = Array.prototype.slice.call(arguments);
        fetch('/gas/' + name, { method: 'POST', body: JSON.stringify(a) }).then(function(r){ if(!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
          .then(function(t){ ok && ok(t); }).catch(function(e){ fail && fail(e); }); };
    } });
  }
  window.google = { script: { run: runner() } };
})();
</script>`;

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
    let page = render('frontend/index')
      .replace('https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js', '/vendor/chart.js')
      .replace('https://unpkg.com/lucide@0.460.0/dist/umd/lucide.min.js', '/vendor/lucide.js')
      .replace(/<link[^>]+fonts\.googleapis[^>]+>/g, '')
      .replace('<base target="_top">', '<base target="_top">' + SHIM);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(page);
  }
  if (req.method === 'GET' && req.url === '/vendor/chart.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return fs.createReadStream(path.join(NM, 'chart.js/dist/chart.umd.js')).pipe(res); }
  if (req.method === 'GET' && req.url === '/vendor/lucide.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return fs.createReadStream(path.join(NM, 'lucide/dist/umd/lucide.min.js')).pipe(res); }
  if (req.method === 'POST' && req.url.startsWith('/gas/')) {
    const fn = req.url.slice(5);
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 30e6) req.destroy(); });
    req.on('end', () => {
      if (fn !== 'api') { res.writeHead(404); return res.end(); }
      try {
        const out = env.ctx.api.apply(null, JSON.parse(body));
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(out);
      } catch (e) { console.error(e); res.writeHead(500); res.end(String(e)); }
    });
    return;
  }
  res.writeHead(404); res.end('Not found');
});
server.listen(PORT, () => console.log(`SMART eRPH AI dev server: http://localhost:${PORT}  (demo=${args.includes('--demo')}, fakeAi=${!!fakeAi})`));
module.exports = server;
