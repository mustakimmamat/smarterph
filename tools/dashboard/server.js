#!/usr/bin/env node
/**
 * SMART eRPH AI – Testing & Performance Audit dashboard (local development tool, not deployed to Apps Script).
 *
 *   npm run dashboard            → http://localhost:4173
 *   node tools/dashboard/server.js --port 4173 [--host 0.0.0.0]
 *
 * Live updates: Server-Sent Events on /events (the browser reconnects automatically; on reconnect it reloads the
 * full state from /api/state, so nothing is missed).
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Engine } = require('./engine');
const store = require('./store');
const { ROOT } = require('./util');

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const PORT = Number(opt('--port', process.env.PORT || 4173));
const HOST = opt('--host', '127.0.0.1');
const PUB = path.join(__dirname, 'public');
const engine = new Engine();
const clients = new Set();

engine.on('event', (ev) => {
  const msg = `event: ${ev.kind}\ndata: ${JSON.stringify(ev)}\n\n`;
  clients.forEach((res) => res.write(msg));
});
setInterval(() => clients.forEach((res) => res.write(`event: ping\ndata: {"t":"${new Date().toISOString()}"}\n\n`)), 15000);

const send = (res, code, obj, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type + (type.startsWith('text') || type === 'application/json' ? '; charset=utf-8' : ''), 'Cache-Control': 'no-store' }); res.end(typeof obj === 'string' || Buffer.isBuffer(obj) ? obj : JSON.stringify(obj)); };
const body = (req) => new Promise((res) => { let b = ''; req.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); }); req.on('end', () => { try { res(b ? JSON.parse(b) : {}); } catch (e) { res({}); } }); });
const runFor = (id) => (!id || id === 'live' ? engine.run || store.listRuns().map((r) => store.loadRun(r.id))[0] || null : store.loadRun(id));

const STATIC = { '/': 'index.html', '/app.js': 'app.js', '/app.css': 'app.css' };
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

function csv(run) {
  const cols = ['id', 'phase', 'module', 'description', 'expected', 'actual', 'status', 'ms', 'severity'];
  const esc = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const head = ['Test ID', 'Phase', 'Test Module', 'Test Description', 'Expected Result', 'Actual Result', 'Status', 'Execution Time (ms)', 'Severity'];
  return '﻿' + [head.join(',')].concat(Object.values(run.results).map((r) => cols.map((c) => esc(c === 'ms' && r.ms !== null && r.ms !== undefined ? Math.round(r.ms * 100) / 100 : r[c])).join(','))).join('\n');
}

function reportHtml(run) {
  const e = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const s = run.scores || {}; const c = s.counts || {};
  const col = { green: '#0aac23', yellow: '#fbb315', red: '#dc3c3d', grey: '#9c9c9c' };
  const cat = (k, n) => { const x = s[k] || {}; return `<td><span class="dot" style="background:${col[x.color] || col.grey}"></span>${e(n)}</td><td>${x.score === null || x.score === undefined ? '–' : Math.round(x.score)}</td><td>${e(x.label || 'Not tested')}</td>`; };
  const bugs = store.loadBugs();
  const rows = Object.values(run.results).map((r) => `<tr class="${r.status}"><td>${e(r.id)}</td><td>${e(r.module)}</td><td>${e(r.description)}</td><td>${e(r.expected)}</td><td>${e(r.actual)}</td><td><b>${e(r.status)}</b></td><td>${r.ms === null || r.ms === undefined ? '' : Math.round(r.ms * 10) / 10}</td><td>${e(r.severity)}</td></tr>`).join('');
  const { CRITERIA } = require('./scoring');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Audit report ${e(run.id)}</title><style>
  body{font:11px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#191919;margin:24px}h1{font-size:20px;margin:0}h2{font-size:14px;margin:18px 0 6px}
  table{border-collapse:collapse;width:100%}td,th{border:1px solid #e7e7e7;padding:4px 6px;text-align:left;vertical-align:top}th{background:#f4f4f4}
  .dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px}.failed td{background:#fdecec}.warning td{background:#fff7e0}.muted{color:#666}
  .kpi{display:inline-block;border:1px solid #e7e7e7;border-radius:8px;padding:8px 12px;margin:0 8px 8px 0}.kpi b{font-size:18px;display:block}</style></head><body>
  <h1>SMART eRPH AI – System Testing &amp; Performance Audit</h1>
  <p class="muted">Run ${e(run.id)} (${e(run.mode)}) • ${e(run.status)} • started ${e(run.startedAt)} • ended ${e(run.endedAt || '–')}<br>
  Environment: local Apps Script emulator (tests/gas-mocks.js) with demonstration data and simulated AI. Timings are local measurements, not Google production latency.</p>
  <div><span class="kpi"><b>${c.executed || 0}</b>Executed</span><span class="kpi"><b>${c.passed || 0}</b>Passed</span><span class="kpi"><b>${c.failed || 0}</b>Failed</span><span class="kpi"><b>${c.warning || 0}</b>Warnings</span><span class="kpi"><b>${c.blocked || 0}</b>Blocked</span><span class="kpi"><b>${c.critical || 0}</b>Critical failures</span></div>
  <h2>System health</h2><table><tr><th>Category</th><th>Score</th><th>Status</th></tr>
  <tr>${cat('readiness', 'Overall readiness')}</tr><tr>${cat('reliability', 'Reliability')}</tr><tr>${cat('security', 'Security')}</tr><tr>${cat('performance', 'Performance')}</tr><tr>${cat('database', 'Database integrity')}</tr><tr>${cat('network', 'Network stability')}</tr></table>
  <h2>Scoring criteria</h2><table>${CRITERIA.map((k) => `<tr><td><b>${e(k.name)}</b>${k.weight ? ' (weight ' + k.weight + ')' : ''}</td><td>${e(k.rule)}</td></tr>`).join('')}</table>
  <h2>Issues</h2>${bugs.length ? `<table><tr><th>ID</th><th>Test</th><th>Description</th><th>Severity</th><th>Module</th><th>Status</th><th>Recommended solution</th></tr>${bugs.map((b) => `<tr><td>${e(b.id)}</td><td>${e(b.testId)}</td><td>${e(b.description)}</td><td>${e(b.severity)}</td><td>${e(b.module)}</td><td>${e(b.status)}</td><td>${e(b.recommendation)}</td></tr>`).join('')}</table>` : '<p class="muted">No issues recorded.</p>'}
  <h2>Test results (${Object.keys(run.results).length})</h2><table><tr><th>Test ID</th><th>Module</th><th>Description</th><th>Expected</th><th>Actual</th><th>Status</th><th>ms</th><th>Severity</th></tr>${rows}</table>
  </body></html>`;
}

async function pdf(run) {
  const { chromium } = require('playwright');
  const b = await chromium.launch();
  try { const p = await b.newPage(); await p.setContent(reportHtml(run), { waitUntil: 'load' }); return await p.pdf({ format: 'A4', landscape: true, margin: { top: '10mm', bottom: '10mm', left: '8mm', right: '8mm' }, printBackground: true }); }
  finally { await b.close(); }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (req.method === 'GET' && STATIC[p]) { const f = STATIC[p]; res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] + '; charset=utf-8', 'Cache-Control': 'no-store' }); return fs.createReadStream(path.join(PUB, f)).pipe(res); }
    if (req.method === 'GET' && p === '/vendor/chart.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return fs.createReadStream(path.join(ROOT, 'node_modules', 'chart.js', 'dist', 'chart.umd.js')).pipe(res); }
    if (req.method === 'GET' && p === '/vendor/lucide.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return fs.createReadStream(path.join(ROOT, 'node_modules', 'lucide', 'dist', 'umd', 'lucide.min.js')).pipe(res); }
    if (req.method === 'GET' && p === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`retry: 2000\nevent: hello\ndata: ${JSON.stringify({ t: new Date().toISOString() })}\n\n`);
      clients.add(res); req.on('close', () => clients.delete(res)); return;
    }
    if (req.method === 'GET' && p === '/api/state') return send(res, 200, engine.snapshot());
    if (req.method === 'GET' && p === '/api/runs') return send(res, 200, store.listRuns());
    if (req.method === 'GET' && p === '/api/run') {
      const id = url.searchParams.get('id'); const run = runFor(id);
      if (!run) return send(res, 200, null);
      return send(res, 200, Object.assign({}, run, { live: !!(engine.run && run.id === engine.run.id && engine.status !== 'idle') }));
    }
    if (req.method === 'GET' && p === '/api/catalog') return send(res, 200, engine.catalog || engine.discover());
    if (req.method === 'GET' && p === '/api/bugs') return send(res, 200, store.loadBugs());
    if (req.method === 'POST' && p.startsWith('/api/bugs/')) {
      const [, , , id, action] = p.split('/');
      const b = await body(req);
      if (action === 'retest') {
        const bug = store.loadBugs().find((x) => x.id === id); if (!bug) return send(res, 404, { error: 'Bug not found' });
        const runId = await engine.start({ ids: [bug.testId], mode: 'retest', label: `Re-test ${bug.id} (${bug.testId})`, retestBugs: [bug.id] });
        store.markRetesting([bug.id], runId);
        return send(res, 200, { runId });
      }
      return send(res, 200, store.setBugStatus(id, b.status, b.note));
    }
    if (req.method === 'POST' && p === '/api/control') {
      const b = await body(req);
      switch (b.action) {
        case 'start': return send(res, 200, { runId: await engine.start({ phases: b.phases, mode: 'full' }) });
        case 'run-selected': if (!b.ids || !b.ids.length) return send(res, 400, { error: 'Select at least one test.' }); return send(res, 200, { runId: await engine.start({ ids: b.ids, mode: 'selected', label: `${b.ids.length} selected test(s)` }) });
        case 'run-failed': {
          const last = runFor('live'); const ids = last ? Object.values(last.results).filter((r) => ['failed', 'blocked', 'warning'].includes(r.status)).map((r) => r.id) : [];
          if (!ids.length) return send(res, 400, { error: 'The latest run has no failed, blocked or warning tests.' });
          return send(res, 200, { runId: await engine.start({ ids, mode: 'rerun-failed', label: `Re-run ${ids.length} failed/blocked/warning test(s) from ${last.id}` }) });
        }
        case 'pause': engine.pause(); return send(res, 200, engine.snapshot());
        case 'resume': engine.resume(); return send(res, 200, engine.snapshot());
        case 'stop': engine.stop(); return send(res, 200, engine.snapshot());
        default: return send(res, 400, { error: 'Unknown action' });
      }
    }
    if (req.method === 'GET' && p === '/api/export.csv') { const run = runFor(url.searchParams.get('id')); if (!run) return send(res, 404, { error: 'No run' }); res.setHeader('Content-Disposition', `attachment; filename="test-results-${run.id}.csv"`); return send(res, 200, csv(run), 'text/csv'); }
    if (req.method === 'GET' && p === '/api/report.html') { const run = runFor(url.searchParams.get('id')); if (!run) return send(res, 404, { error: 'No run' }); return send(res, 200, reportHtml(run), 'text/html'); }
    if (req.method === 'GET' && p === '/api/report.pdf') {
      const run = runFor(url.searchParams.get('id')); if (!run) return send(res, 404, { error: 'No run' });
      const buf = await pdf(run); res.setHeader('Content-Disposition', `attachment; filename="audit-report-${run.id}.pdf"`); return send(res, 200, buf, 'application/pdf');
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    send(res, e.code && e.code >= 400 && e.code < 600 ? e.code : 409, { error: e.message });
  }
});
server.listen(PORT, HOST, () => console.log(`Testing dashboard: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`));
