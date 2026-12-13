'use strict';
/** Shared helpers: timestamps, percentiles, process sampling from /proc, the dev-server target and its HTTP API. */
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pct(arr, p) {
  if (!arr.length) return null;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const round = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
}

/* ---------- process sampling (Linux /proc) ---------- */
const CLK = 100; // USER_HZ on Linux
const PAGE_MB = 4096 / 1048576;
function readStat(pid) {
  try {
    const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
    return { ppid: Number(f[1]), ticks: Number(f[11]) + Number(f[12]), rssMB: Number(f[21]) * PAGE_MB };
  } catch (e) { return null; }
}
function descendants(root) {
  const kids = {};
  for (const d of fs.readdirSync('/proc')) { if (!/^\d+$/.test(d)) continue; const st = readStat(d); if (st) (kids[st.ppid] = kids[st.ppid] || []).push(Number(d)); }
  const out = [root]; for (let i = 0; i < out.length; i++) (kids[out[i]] || []).forEach((k) => out.push(k));
  return out;
}
/** Samples CPU % (of one core) and RSS of a process tree. Call repeatedly; the first call primes the counters. */
function treeSampler(rootPid) {
  let last = null;
  return function sample() {
    const pids = descendants(rootPid);
    let ticks = 0, rss = 0, alive = 0;
    for (const p of pids) { const st = readStat(p); if (st) { ticks += st.ticks; rss += st.rssMB; alive++; } }
    if (!alive) return null;
    const t = Date.now();
    const out = last ? { cpu: Math.max(0, ((ticks - last.ticks) / CLK) / ((t - last.t) / 1000) * 100), rssMB: rss, procs: alive } : null;
    last = { ticks, t };
    return out;
  };
}

/* ---------- target: the real app on the local dev server (GAS emulator, demo data, simulated AI) ---------- */
async function startTarget(log) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'tools', 'devserver.js'), '--demo', '--fake-ai', '--port', String(port)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  let errText = '';
  child.stderr.on('data', (d) => { errText += d; });
  await new Promise((res, rej) => {
    const to = setTimeout(() => rej(new Error('Dev server did not start in 20 s. ' + errText.slice(0, 300))), 20000);
    child.stdout.on('data', (d) => { if (String(d).includes('dev server:')) { clearTimeout(to); res(); } });
    child.on('exit', (c) => { clearTimeout(to); rej(new Error('Dev server exited with code ' + c + '. ' + errText.slice(0, 300))); });
  });
  log && log('info', `Target app started: http://localhost:${port} (dev server pid ${child.pid}, demo data, simulated AI)`);
  return { port, child, base: `http://localhost:${port}`, stop: () => { try { child.kill('SIGTERM'); } catch (e) { /* gone */ } } };
}

/** Calls the app's single API endpoint exactly as the browser shim does. Resolves {ms, status, body, ok, error}. */
function apiCall(target, action, payload, token, timeoutMs = 15000) {
  const body = JSON.stringify([JSON.stringify({ action, payload: payload || {}, token: token || null })]);
  return new Promise((resolve) => {
    const done = (r) => { try { if (apiCall.hook) apiCall.hook(r); } catch (e) { /* ignore */ } resolve(r); };
    const t0 = process.hrtime.bigint();
    const req = http.request(`${target.base}/gas/api`, { method: 'POST', agent: false, headers: { 'Content-Type': 'text/plain', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      let txt = '';
      res.on('data', (c) => { txt += c; });
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        let parsed = null; try { parsed = JSON.parse(txt); } catch (e) { /* non-JSON */ }
        done({ ms, status: res.statusCode, body: parsed, raw: txt, transportOk: res.statusCode === 200 && !!parsed, ok: !!(parsed && parsed.ok), error: parsed && parsed.error });
      });
    });
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('timeout')); });
    req.on('error', (e) => done({ ms: Number(process.hrtime.bigint() - t0) / 1e6, status: 0, body: null, transportOk: false, ok: false, error: { code: 'NETWORK', message: e.message } }));
    req.end(body);
  });
}

module.exports = { ROOT, now, sleep, pct, avg, round, freePort, treeSampler, startTarget, apiCall };
