/* Testing & Performance Audit dashboard – client. All data comes from the engine (/api/*, /events). */
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtT = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour12: false }) : '–');
const fmtDT = (iso) => (iso ? new Date(iso).toLocaleString([], { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '–');
const fmtMs = (ms) => (ms === null || ms === undefined ? '–' : ms < 1 ? ms.toFixed(2) + ' ms' : ms < 1000 ? ms.toFixed(ms < 10 ? 1 : 0) + ' ms' : (ms / 1000).toFixed(2) + ' s');
const dur = (a, b) => { if (!a) return '–'; const s = Math.round(((b ? new Date(b) : new Date()) - new Date(a)) / 1000); return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min ' + (s % 60) + ' s'; };
const icons = () => window.lucide && lucide.createIcons({ attrs: { 'aria-hidden': 'true' } });
const pctl = (a, p) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]; };

const STATUS = {
  passed: ['Passed', 'green', 'check-circle-2'], failed: ['Failed', 'red', 'x-circle'], warning: ['Warning', 'yellow', 'alert-triangle'],
  blocked: ['Blocked', 'orange', 'ban'], not_tested: ['Not tested', 'grey', 'circle-dashed'], queued: ['Queued', 'grey', 'clock'], running: ['Running', 'blue', 'loader']
};
const SEV = { Critical: 'red', High: 'orange', Medium: 'yellow', Low: 'grey' };
const VIEW_TITLES = { overview: 'Overview', live: 'Live monitor', performance: 'Performance monitoring', results: 'Test results explorer', health: 'System health', bugs: 'Issues', runs: 'Run history' };
const badge = (st) => { const s = STATUS[st] || [st, 'grey']; return `<span class="badge ${s[1]}">${esc(s[0])}</span>`; };
const sevBadge = (s) => `<span class="badge ${SEV[s] || 'grey'}">${esc(s || '–')}</span>`;

const S = {
  snap: null, runs: [], viewRun: 'live', run: null, bugs: [], catalog: [], selected: new Set(), view: 'overview',
  f: { q: '', status: '', severity: '', phase: '', sort: { k: '', dir: 1 } }, perf: { phase: '', period: 'run', trend: '7d', trendMetric: 'PF-02' },
  logFilter: '', autoscroll: true, connected: false, everDisconnected: false, lastEventAt: 0, charts: {}
};

/* ---------------- API ---------------- */
async function api(path, opts) {
  const r = await fetch(path, opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
  return j;
}
const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
function toast(msg, type = 'info', ms = 4500) { const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = msg; $('#toasts').appendChild(t); setTimeout(() => t.remove(), ms); }

/* ---------------- data loading ---------------- */
async function loadAll() {
  try {
    const [snap, runs, bugs] = await Promise.all([api('/api/state'), api('/api/runs'), api('/api/bugs')]);
    S.snap = snap; S.runs = runs; S.bugs = bugs;
    $('#last-update').textContent = 'Last update: ' + fmtT(snap.lastUpdate) + ' (refreshed ' + fmtT(new Date().toISOString()) + ')';
    if (!S.catalog.length) api('/api/catalog').then((c) => { S.catalog = c; render(); }).catch(() => {});
    await loadRun();
    S.loadError = null;
  } catch (e) { S.loadError = e.message; }
  render();
}
async function loadRun() {
  S.run = await api('/api/run' + (S.viewRun === 'live' ? '' : '?id=' + encodeURIComponent(S.viewRun)));
}
const isLive = () => !!(S.run && S.snap && S.snap.run && S.run.id === S.snap.run.id && S.snap.status !== 'idle');

/* ---------------- live connection (Server-Sent Events) ---------------- */
function connect() {
  const es = new EventSource('/events');
  const setConn = (ok, text) => {
    S.connected = ok;
    $('#conn').innerHTML = `<span class="dot ${ok ? 'green' : 'red'}"></span><span>${esc(text)}</span>`;
    const b = $('#banner');
    if (!ok) { b.className = 'banner warn'; b.innerHTML = '<i data-lucide="wifi-off"></i> Connection to the test engine lost. Reconnecting automatically… Data shown may be out of date.'; icons(); }
    else if (b.classList.contains('warn')) b.className = 'banner hidden';
  };
  es.addEventListener('hello', () => { setConn(true, 'Live (connected)'); if (S.everDisconnected) { toast('Reconnected – reloading state', 'success'); loadAll(); } S.lastEventAt = Date.now(); });
  es.addEventListener('ping', () => { S.lastEventAt = Date.now(); });
  es.onerror = () => { if (S.connected) S.everDisconnected = true; setConn(false, 'Disconnected – retrying'); };
  const onEv = (fn) => (m) => { S.lastEventAt = Date.now(); const ev = JSON.parse(m.data); $('#last-update').textContent = 'Last update: ' + fmtT(ev.t); fn(ev.data); };
  es.addEventListener('state', onEv(async (snap) => {
    const prevId = S.snap && S.snap.run && S.snap.run.id;
    S.snap = snap;
    if (S.viewRun === 'live' && snap.run && snap.run.id !== (S.run && S.run.id)) { await loadRun(); render(); return; }
    if (S.run && snap.run && S.run.id === snap.run.id) { S.run.phases = snap.run.phases; S.run.current = snap.run.current; S.run.status = snap.run.status; S.run.scores = snap.run.scores; }
    if (prevId !== (snap.run && snap.run.id)) api('/api/runs').then((r) => { S.runs = r; renderRunSelect(); });
    schedule();
  }));
  es.addEventListener('result', onEv((r) => { if (S.run && isLiveRunEvent()) { S.run.results[r.id] = r; schedule(); } }));
  es.addEventListener('log', onEv((l) => { if (S.run && isLiveRunEvent()) { S.run.logs.push(l); appendLog(l); } }));
  es.addEventListener('sample', onEv((d) => { if (S.run && isLiveRunEvent()) { (S.run.samples[d.kind] = S.run.samples[d.kind] || []).push(d.row); S.perfDirty = true; schedule(); } }));
  es.addEventListener('finished', onEv(async () => { const [runs, bugs, cat] = await Promise.all([api('/api/runs'), api('/api/bugs'), api('/api/catalog')]); S.runs = runs; S.bugs = bugs; S.catalog = cat; await loadRun(); toast('Test run finished', 'success'); render(); }));
  setInterval(() => { if (S.connected && Date.now() - S.lastEventAt > 40000) { $('#conn').innerHTML = '<span class="dot yellow"></span><span>No heartbeat – connection may be stale</span>'; } }, 5000);
}
const isLiveRunEvent = () => S.snap && S.snap.run && S.run.id === S.snap.run.id;

let raf = null, lastPerf = 0;
function schedule() { if (raf) return; raf = setTimeout(() => { raf = null; render(true); }, 250); }

/* ---------------- render root ---------------- */
function render(soft) {
  renderControls(); renderRunSelect(); renderBadge();
  const nb = S.bugs.filter((b) => b.status !== 'Resolved').length; const el = $('#nav-bugs'); el.textContent = nb; el.classList.toggle('hidden', !nb);
  const v = S.view;
  if (v === 'overview') renderOverview();
  if (v === 'live') renderLive(soft);
  if (v === 'performance') { if (!soft || (S.perfDirty && Date.now() - lastPerf > 1500)) { renderPerformance(); lastPerf = Date.now(); S.perfDirty = false; } }
  if (v === 'results') renderResults(soft);
  if (v === 'health') renderHealth();
  if (v === 'bugs') renderBugs();
  if (v === 'runs') renderRuns();
  icons();
}

function renderControls() {
  const st = S.snap ? S.snap.status : 'offline';
  const idle = st === 'idle';
  const latest = S.runs[0];
  const hasFailed = !!(latest && latest.counts && (latest.counts.failed + latest.counts.blocked + latest.counts.warning));
  const set = (id, en, title) => { const b = $(id); b.disabled = !en; if (title) b.title = title; };
  set('#c-start', idle && S.connected, idle ? 'Run all test phases' : 'A run is in progress');
  set('#c-pause', st === 'running'); set('#c-resume', st === 'paused'); set('#c-stop', st === 'running' || st === 'paused');
  set('#c-selected', idle && S.selected.size > 0, S.selected.size ? `Run ${S.selected.size} selected test(s)` : 'Select tests in Test results first');
  set('#c-failed', idle && hasFailed, hasFailed ? 'Re-run failed, blocked and warning tests of the latest run' : 'The latest run has no failed tests');
  set('#c-report', !!S.run);
  const sc = $('#sel-count'); sc.textContent = S.selected.size; sc.classList.toggle('hidden', !S.selected.size);
}
function renderRunSelect() {
  const sel = $('#run-select');
  const opts = [`<option value="live">${S.snap && S.snap.status !== 'idle' ? 'Live run' : 'Latest run'}</option>`].concat(S.runs.map((r) => `<option value="${esc(r.id)}">${esc(r.id)} · ${esc(r.mode)}${r.label ? ' · ' + esc(r.label) : ''} · ${esc(r.status)}</option>`));
  const html = opts.join('');
  if (sel.dataset.h !== html) { sel.innerHTML = html; sel.dataset.h = html; }
  sel.value = S.viewRun;
}
function renderBadge() {
  const b = $('#mode-badge');
  if (!S.run) { b.className = 'badge grey'; b.textContent = 'No runs yet'; return; }
  if (isLive()) { b.className = 'badge live ' + (S.snap.status === 'paused' ? 'yellow' : 'green'); b.textContent = S.snap.status === 'paused' ? 'LIVE · paused' : S.snap.status === 'stopping' ? 'LIVE · stopping' : 'LIVE'; }
  else { b.className = 'badge grey'; b.textContent = (S.viewRun === 'live' ? 'Latest result · ' : 'Historical · ') + fmtDT(S.run.endedAt || S.run.startedAt); }
}

/* ---------------- helpers on the current run ---------------- */
const results = () => (S.run ? Object.values(S.run.results) : []);
function counts() {
  const r = results(); const c = { total: r.length, passed: 0, failed: 0, warning: 0, blocked: 0, not_tested: 0, queued: 0, running: 0, critical: 0 };
  r.forEach((x) => { c[x.status] = (c[x.status] || 0) + 1; if (x.status === 'failed' && x.severity === 'Critical') c.critical++; });
  c.executed = c.passed + c.failed + c.warning + c.blocked; return c;
}
const scores = () => (S.run && S.run.scores) || {};
const color = (k) => (scores()[k] || {}).color || 'grey';
const fmtScore = (v) => (v === null || v === undefined ? '–' : v >= 99.95 ? '100' : v.toFixed(1));
const scoreTxt = (k) => { const s = scores()[k]; return s ? fmtScore(s.score) : '–'; };
function emptyRun(view) {
  const el = $(`[data-v="${view}"]`);
  if (S.loadError) { el.innerHTML = `<div class="card empty"><i data-lucide="plug-zap"></i><b>Cannot reach the test engine</b>${esc(S.loadError)}<div class="mt"><button class="btn" onclick="loadAll()">Retry</button></div></div>`; return true; }
  if (!S.snap) { el.innerHTML = '<div class="card card-b"><div class="skeleton" style="width:40%"></div><div class="skeleton"></div><div class="skeleton" style="width:70%"></div></div>'; return true; }
  if (!S.run) { el.innerHTML = '<div class="card empty"><i data-lucide="flask-conical"></i><b>No test results yet</b>Click <b>Start Testing</b> to run the functional, database, security, performance and browser UI tests.</div>'; return true; }
  return false;
}

/* ---------------- Overview ---------------- */
function kpi(title, val, sub, ic, col) { return `<div class="card kpi"><div class="k-top"><span class="k-ico ico-${col}"><i data-lucide="${ic}"></i></span>${esc(title)}</div><div class="k-val">${val}</div><div class="k-sub">${sub}</div></div>`; }
function renderOverview() {
  if (emptyRun('overview')) return;
  const c = counts(); const sc = scores(); const rd = sc.readiness || {}; const sec = sc.security || {};
  const pf = sc.performance || {};
  const html = `<div class="grid g-kpi">
    ${kpi('Overall system health', `<span style="font-size:20px">${esc(rd.label || 'Not tested')}</span>`, `<span class="dot ${color('readiness')}"></span> Readiness score ${scoreTxt('readiness')}`, 'heart-pulse', color('readiness') === 'grey' ? 'grey' : color('readiness'))}
    ${kpi('Total tests executed', c.executed, `of ${c.total} planned${c.running ? ' · 1 running' : ''}`, 'list-checks', 'blue')}
    ${kpi('Tests passed', c.passed, c.executed ? `${fmtScore((c.passed / c.executed) * 100)} % of executed` : '–', 'check-circle-2', 'green')}
    ${kpi('Tests failed', c.failed, c.warning ? `+ ${c.warning} warning(s)` : 'Warnings: 0', 'x-circle', c.failed ? 'red' : 'grey')}
    ${kpi('Tests blocked', c.blocked, `Not tested: ${c.not_tested + c.queued}`, 'ban', c.blocked ? 'orange' : 'grey')}
    ${kpi('Critical issues', c.critical, `Open issues: ${S.bugs.filter((b) => b.status !== 'Resolved').length}`, 'siren', c.critical ? 'red' : 'grey')}
    ${kpi('Performance score', scoreTxt('performance'), `<span class="dot ${color('performance')}"></span> ${esc(pf.label || 'Not tested')}`, 'gauge', color('performance') === 'grey' ? 'grey' : color('performance'))}
    ${kpi('Security audit status', `<span style="font-size:20px">${esc(sec.label || 'Not tested')}</span>`, `<span class="dot ${color('security')}"></span> ${sec.tested ? sec.tested + ' checks · score ' + scoreTxt('security') : 'No security checks run'}`, 'shield-check', color('security') === 'grey' ? 'grey' : color('security'))}
  </div>
  <div class="grid g-main mt">
    <div class="card"><div class="card-h"><h2>Testing phases</h2><span class="sub">${esc(S.run.id)} · ${esc(S.run.mode)}${S.run.label ? ' · ' + esc(S.run.label) : ''}</span><div class="right"><span class="badge ${isLive() ? 'blue' : S.run.status === 'completed' ? 'green' : 'grey'}">${esc(isLive() ? S.snap.status : S.run.status)}</span></div></div>
      <div class="card-b">${phaseRows()}</div></div>
    <div class="card"><div class="card-h"><h2>Result distribution</h2></div><div class="card-b">${distribution(c)}</div></div>
  </div>
  <div class="card mt"><div class="card-h"><h2>Failed and blocked tests</h2><div class="right"><a data-goto="results" data-filter="failed">Open in explorer</a></div></div><div class="card-b">${failList()}</div></div>`;
  $('[data-v="overview"]').innerHTML = html;
  bindGoto($('[data-v="overview"]'));
}
function phaseRows() {
  return (S.run.phases || []).map((p) => {
    const rs = results().filter((r) => r.phase === p.key);
    const n = (st) => rs.filter((r) => r.status === st).length;
    const planned = p.planned || rs.length || 0;
    const w = (x) => (planned ? (x / planned) * 100 : 0);
    const st = p.status === 'running' ? 'blue' : p.status === 'done' ? (n('failed') ? 'red' : n('warning') || n('blocked') ? 'yellow' : 'green') : p.status === 'error' ? 'red' : 'grey';
    return `<div class="phase-row"><span class="dot ${st}"></span><div><b>${esc(p.name)}</b><div class="small muted">${esc(p.status)}${p.key === 'ui' && !p.planned ? ' · total known after first run' : ''}</div></div>
      <div class="progress" title="${n('passed')} passed, ${n('failed')} failed, ${n('warning')} warning, ${n('blocked')} blocked"><span class="p-good" style="width:${w(n('passed'))}%"></span><span class="p-warn" style="width:${w(n('warning'))}%"></span><span class="p-blk" style="width:${w(n('blocked'))}%"></span><span class="p-bad" style="width:${w(n('failed'))}%"></span></div>
      <span class="small mono" style="text-align:right">${n('passed') + n('failed') + n('warning') + n('blocked')}/${planned || '?'}</span></div>`;
  }).join('') || '<div class="empty">No phases</div>';
}
function distribution(c) {
  const parts = [['passed', c.passed], ['failed', c.failed], ['warning', c.warning], ['blocked', c.blocked], ['not_tested', c.not_tested + c.queued + c.running]];
  const tot = c.total || 1;
  const bar = parts.map(([k, v]) => `<span class="${{ passed: 'p-good', failed: 'p-bad', warning: 'p-warn', blocked: 'p-blk', not_tested: '' }[k]}" style="width:${(v / tot) * 100}%;${k === 'not_tested' ? 'background:var(--none)' : ''}"></span>`).join('');
  return `<div class="progress big">${bar}</div><div class="stack" style="gap:8px;margin-top:14px">${parts.map(([k, v]) => `<div style="display:flex;align-items:center;gap:8px"><span class="dot ${STATUS[k][1]}"></span><span style="flex:1">${STATUS[k][0]}</span><b class="mono">${v}</b><span class="small muted" style="width:44px;text-align:right">${Math.round((v / tot) * 100)} %</span></div>`).join('')}</div>`;
}
function failList() {
  const rs = results().filter((r) => ['failed', 'blocked'].includes(r.status));
  if (!rs.length) return '<div class="empty"><i data-lucide="party-popper"></i><b>No failed or blocked tests</b>in this run.</div>';
  return `<div class="t-wrap"><table class="t"><thead><tr><th>Test ID</th><th>Module</th><th>Description</th><th>Actual result</th><th>Status</th><th>Severity</th></tr></thead><tbody>${rs.slice(0, 12).map((r) => `<tr class="click" data-test="${esc(r.id)}"><td class="mono">${esc(r.id)}</td><td>${esc(r.module)}</td><td class="wrap">${esc(r.description)}</td><td class="wrap small">${esc(r.actual)}</td><td>${badge(r.status)}</td><td>${sevBadge(r.severity)}</td></tr>`).join('')}</tbody></table></div>`;
}
function bindGoto(root) {
  $$('[data-goto]', root).forEach((a) => a.onclick = () => { if (a.dataset.filter) S.f.status = a.dataset.filter; go(a.dataset.goto); });
  $$('[data-test]', root).forEach((tr) => tr.onclick = (e) => { if (e.target.closest('input')) return; showTest(tr.dataset.test); });
}

/* ---------------- Live monitor ---------------- */
function renderLive(soft) {
  if (emptyRun('live')) return;
  const el = $('[data-v="live"]');
  const c = counts(); const planned = (S.run.phases || []).reduce((a, p) => a + (p.planned || 0), 0) || c.total;
  const done = c.executed; const pct = planned ? Math.min(100, Math.round((done / planned) * 100)) : 0;
  const cur = S.run.current || {}; const curTest = cur.test && S.run.results[cur.test];
  const phase = (S.run.phases || []).find((p) => p.key === cur.phase);
  const head = `<div class="card"><div class="card-h"><h2>${isLive() ? 'Running now' : 'Run summary (not running)'}</h2><span class="sub">${esc(S.run.id)}</span><div class="right">${isLive() ? `<span class="badge live ${S.snap.status === 'paused' ? 'yellow' : 'green'}">${esc(S.snap.status.toUpperCase())}</span>` : `<span class="badge grey">${esc(S.run.status)}</span>`}</div></div>
    <div class="card-b"><div class="grid g-3">
      <div class="now-box"><span class="lbl">Current testing phase</span><span class="val">${esc(phase ? phase.name : isLive() ? 'Starting…' : '–')}</span></div>
      <div class="now-box"><span class="lbl">Test currently running</span><span class="val">${curTest ? `<span class="mono">${esc(curTest.id)}</span> ${esc(curTest.description)}` : isLive() ? 'Preparing…' : '–'}</span></div>
      <div class="now-box"><span class="lbl">Elapsed</span><span class="val">${dur(S.run.startedAt, S.run.endedAt)}</span><span class="small muted">Started ${fmtDT(S.run.startedAt)}</span></div>
    </div>
    <div style="display:flex;align-items:center;gap:12px;margin-top:16px"><div class="progress big" style="flex:1"><span class="p-good" style="width:${pct}%;${c.failed ? 'background:linear-gradient(90deg,var(--good),var(--good))' : ''}"></span></div><b class="mono" style="width:48px;text-align:right">${pct} %</b></div>
    <div class="grid g-kpi mt" style="gap:10px">
      <div><div class="small muted">Completed</div><b style="font-size:20px">${done}</b></div>
      <div><div class="small muted">Remaining</div><b style="font-size:20px">${Math.max(0, planned - done)}</b>${(S.run.phases || []).some((p) => p.key === 'ui' && !p.planned) ? '<div class="small muted">+ UI checks (count known after first run)</div>' : ''}</div>
      <div><div class="small muted">Passed / failed</div><b style="font-size:20px"><span style="color:var(--good-ink)">${c.passed}</span> / <span style="color:var(--crit-ink)">${c.failed}</span></b></div>
      <div><div class="small muted">Warnings / blocked</div><b style="font-size:20px">${c.warning} / ${c.blocked}</b></div>
    </div></div></div>`;
  if (soft && $('#live-head')) { $('#live-head').innerHTML = head; return; }
  el.innerHTML = `<div id="live-head">${head}</div>
    <div class="card mt"><div class="card-h"><h2>Test execution log</h2><span class="sub" id="log-count"></span><div class="right">
      <div class="seg" id="log-filter">${[['', 'All'], ['pass', 'Passed'], ['fail', 'Failed'], ['warn', 'Warnings'], ['info', 'Info']].map(([k, l]) => `<button data-k="${k}" class="${S.logFilter === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="autoscroll" ${S.autoscroll ? 'checked' : ''}> Auto-scroll</label></div></div>
      <div class="card-b"><div class="log" id="log"></div></div></div>`;
  $$('#log-filter button').forEach((b) => b.onclick = () => { S.logFilter = b.dataset.k; renderLive(); icons(); });
  $('#autoscroll').onchange = (e) => { S.autoscroll = e.target.checked; };
  const log = $('#log'); const lines = S.run.logs.filter(logMatch);
  log.innerHTML = lines.slice(-1500).map(logLine).join('') || '<div class="empty">No log entries</div>';
  $('#log-count').textContent = `${S.run.logs.length} entries`;
  log.scrollTop = log.scrollHeight;
}
const logMatch = (l) => !S.logFilter || l.level === S.logFilter || (S.logFilter === 'fail' && l.level === 'error');
const logLine = (l) => `<div class="l"><span class="lt">${fmtT(l.t)}</span><span class="ll lv-${esc(l.level)}">${esc(l.level)}</span><span>${l.testId ? `<a data-test="${esc(l.testId)}">${esc(l.msg)}</a>` : esc(l.msg)}</span></div>`;
function appendLog(l) {
  if (S.view !== 'live' || !logMatch(l)) return;
  const log = $('#log'); if (!log) return;
  if (log.querySelector('.empty')) log.innerHTML = '';
  log.insertAdjacentHTML('beforeend', logLine(l));
  const a = log.lastElementChild.querySelector('a'); if (a) a.onclick = () => showTest(a.dataset.test);
  if (S.autoscroll) log.scrollTop = log.scrollHeight;
  const c = $('#log-count'); if (c) c.textContent = `${S.run.logs.length} entries`;
}

/* ---------------- Performance ---------------- */
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
function chartDefaults() {
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily; Chart.defaults.font.size = 12;
  Chart.defaults.color = cssVar('--text-3'); Chart.defaults.borderColor = cssVar('--grid');
  Chart.defaults.plugins.tooltip.backgroundColor = cssVar('--surface'); Chart.defaults.plugins.tooltip.titleColor = cssVar('--text'); Chart.defaults.plugins.tooltip.bodyColor = cssVar('--text-2');
  Chart.defaults.plugins.tooltip.borderColor = cssVar('--border-2'); Chart.defaults.plugins.tooltip.borderWidth = 1; Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.animation.duration = 250;
}
function mkChart(id, cfg) {
  if (S.charts[id]) { S.charts[id].destroy(); delete S.charts[id]; }
  const cv = document.getElementById(id); if (!cv) return;
  const n = cfg.data.datasets.length;
  cfg.options = Object.assign({ responsive: true, maintainAspectRatio: false, interaction: { mode: 'nearest', intersect: false },
    plugins: { legend: { display: n > 1, position: 'top', align: 'end', labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true } } } }, cfg.options || {});
  S.charts[id] = new Chart(cv, cfg);
}
const ser = (i) => cssVar('--s' + i);
function periodFilter(rows) {
  if (S.perf.period === 'run' || !rows.length) return rows;
  const end = isLive() ? Date.now() : new Date(S.run.endedAt || rows[rows.length - 1].t).getTime();
  const span = S.perf.period === '1m' ? 60e3 : 300e3;
  return rows.filter((r) => new Date(r.t).getTime() >= end - span);
}
const phaseFilter = (rows) => (S.perf.phase ? rows.filter((r) => r.phase === S.perf.phase) : rows);
function perfEmpty(id, msg) { const c = document.getElementById(id); if (c) c.parentElement.innerHTML = `<div class="empty"><i data-lucide="line-chart"></i><b>No measurements</b>${esc(msg)}</div>`; }

function renderPerformance() {
  if (emptyRun('performance')) return;
  const el = $('[data-v="performance"]');
  const smp = S.run.samples || {};
  const phases = [...new Set((smp.resource || []).concat(smp.http || []).map((r) => r.phase))].filter(Boolean);
  const PFS = [['PF-01', 'Login p95 (ms)'], ['PF-02', 'API p95 (ms)'], ['PF-03', 'Login page load (ms)'], ['PF-04', 'Dashboard ready (ms)'], ['PF-05', 'DB query p95 (ms)'], ['PF-07', '25 users p95 (ms)'], ['PF-09', 'CPU avg (%)'], ['PF-10', 'Memory peak (MB)'], ['PF-11', 'Error rate (%)']];
  el.innerHTML = `<div class="card"><div class="card-b filters">
      <span class="small muted">Testing phase</span><select class="select" id="pf-phase"><option value="">All phases</option>${phases.map((p) => `<option value="${esc(p)}" ${S.perf.phase === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
      <span class="small muted" style="margin-left:8px">Time period</span><div class="seg" id="pf-period">${[['run', 'Whole run'], ['5m', 'Last 5 min'], ['1m', 'Last 1 min']].map(([k, l]) => `<button data-k="${k}" class="${S.perf.period === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <span class="note" style="margin:0 0 0 auto">Run ${esc(S.run.id)} · measured against the local dev server (Apps Script emulator) – not Google production latency.</span></div></div>
    <div class="grid g-2 mt">
      ${chartCard('ch-api', 'API response time', 'p50 and p95 per endpoint (10 calls each)')}
      ${chartCard('ch-login', 'Login response time', 'Each auth.login call, in order')}
      ${chartCard('ch-page', 'Page loading time', 'Headless Chromium, per load')}
      ${chartCard('ch-db', 'Database query performance', 'p50 and p95 per operation (15 runs each)')}
      ${chartCard('ch-cpu', 'CPU utilisation', 'System under test, % of one core, sampled every 250 ms')}
      ${chartCard('ch-mem', 'Memory utilisation', 'Resident memory (RSS) of the system under test')}
      ${chartCard('ch-err', 'Error rate', 'Share of failed performance requests per second')}
      ${chartCard('ch-conc', 'Concurrent user performance', 'Response time by number of simultaneous users')}
    </div>
    <div class="card mt"><div class="card-h"><h2>Trend across runs</h2><span class="sub">Measured value of a performance check in each completed run</span><div class="right">
      <select class="select" id="tr-metric">${PFS.map(([k, l]) => `<option value="${k}" ${S.perf.trendMetric === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <div class="seg" id="tr-period">${[['24h', '24 h'], ['7d', '7 days'], ['all', 'All']].map(([k, l]) => `<button data-k="${k}" class="${S.perf.trend === k ? 'on' : ''}">${l}</button>`).join('')}</div></div></div>
      <div class="card-b"><div class="chart-box"><canvas id="ch-trend"></canvas></div></div></div>
    <div class="card mt"><div class="card-h"><h2>Concurrency results</h2></div><div class="card-b" id="conc-table"></div></div>`;
  $('#pf-phase').onchange = (e) => { S.perf.phase = e.target.value; renderPerformance(); icons(); };
  $$('#pf-period button').forEach((b) => b.onclick = () => { S.perf.period = b.dataset.k; renderPerformance(); icons(); });
  $('#tr-metric').onchange = (e) => { S.perf.trendMetric = e.target.value; renderPerformance(); icons(); };
  $$('#tr-period button').forEach((b) => b.onclick = () => { S.perf.trend = b.dataset.k; renderPerformance(); icons(); });
  chartDefaults();
  const http = phaseFilter(periodFilter(smp.http || []));

  const api = http.filter((r) => r.kind === 'api'); const eps = [...new Set(api.map((r) => r.endpoint))];
  if (eps.length) mkChart('ch-api', { type: 'bar', data: { labels: eps, datasets: [
    { label: 'p50', data: eps.map((e) => pctl(api.filter((r) => r.endpoint === e).map((r) => r.ms), 50)), backgroundColor: ser(1), borderRadius: 4, maxBarThickness: 26 },
    { label: 'p95', data: eps.map((e) => pctl(api.filter((r) => r.endpoint === e).map((r) => r.ms), 95)), backgroundColor: ser(2), borderRadius: 4, maxBarThickness: 26 }] },
    options: { scales: { y: { beginAtZero: true, title: { display: true, text: 'ms' } }, x: { grid: { display: false } } } } });
  else perfEmpty('ch-api', 'Run the Performance phase (PF-02).');

  const login = http.filter((r) => r.kind === 'login');
  if (login.length) mkChart('ch-login', { type: 'line', data: { labels: login.map((r, i) => '#' + (i + 1)), datasets: [{ label: 'auth.login', data: login.map((r) => r.ms), borderColor: ser(1), backgroundColor: ser(1), borderWidth: 2, pointRadius: 3, tension: .25 }] },
    options: { scales: { y: { beginAtZero: true, title: { display: true, text: 'ms' } }, x: { grid: { display: false } } }, plugins: { tooltip: { callbacks: { afterLabel: (c) => fmtT(login[c.dataIndex].t) } } } } });
  else perfEmpty('ch-login', 'Run the Performance phase (PF-01).');

  const page = periodFilter(smp.page || []); const pnames = [...new Set(page.map((r) => r.name))];
  if (page.length) { const maxN = Math.max(...pnames.map((n) => page.filter((r) => r.name === n).length));
    mkChart('ch-page', { type: 'bar', data: { labels: Array.from({ length: maxN }, (_, i) => 'Load ' + (i + 1)), datasets: pnames.map((n, i) => ({ label: n, data: page.filter((r) => r.name === n).map((r) => r.ms), backgroundColor: ser(i + 1), borderRadius: 4, maxBarThickness: 26 })) },
      options: { scales: { y: { beginAtZero: true, title: { display: true, text: 'ms' } }, x: { grid: { display: false } } } } }); }
  else perfEmpty('ch-page', 'Run the Performance phase (PF-03, PF-04).');

  const db = periodFilter(smp.db || []); const ops = [...new Set(db.map((r) => r.op))];
  if (ops.length) mkChart('ch-db', { type: 'bar', data: { labels: ops, datasets: [
    { label: 'p50', data: ops.map((o) => pctl(db.filter((r) => r.op === o).map((r) => r.ms), 50)), backgroundColor: ser(1), borderRadius: 4, maxBarThickness: 26 },
    { label: 'p95', data: ops.map((o) => pctl(db.filter((r) => r.op === o).map((r) => r.ms), 95)), backgroundColor: ser(2), borderRadius: 4, maxBarThickness: 26 }] },
    options: { indexAxis: 'y', scales: { x: { beginAtZero: true, title: { display: true, text: 'ms' } }, y: { grid: { display: false } } } } });
  else perfEmpty('ch-db', 'Run the Performance phase (PF-05).');

  const res = phaseFilter(periodFilter(smp.resource || []));
  const t0 = res.length ? new Date(res[0].t).getTime() : 0;
  const xs = res.map((r) => ((new Date(r.t).getTime() - t0) / 1000).toFixed(1) + ' s');
  const resPhases = [...new Set(res.map((r) => r.phase))];
  const byPhase = (key) => resPhases.map((ph, i) => ({ label: ph, data: res.map((r) => (r.phase === ph ? r[key] : null)), borderColor: ser(i + 1), backgroundColor: ser(i + 1), borderWidth: 2, pointRadius: 0, spanGaps: false, tension: .2 }));
  const tip = { callbacks: { afterLabel: (c) => (res[c.dataIndex] ? res[c.dataIndex].subject + ' · ' + fmtT(res[c.dataIndex].t) : '') } };
  if (res.length) {
    mkChart('ch-cpu', { type: 'line', data: { labels: xs, datasets: byPhase('cpu') }, options: { scales: { y: { beginAtZero: true, title: { display: true, text: '% of one core' } }, x: { ticks: { maxTicksLimit: 8 }, grid: { display: false } } }, plugins: { tooltip: tip, legend: { display: resPhases.length > 1 } } } });
    mkChart('ch-mem', { type: 'line', data: { labels: xs, datasets: byPhase('rssMB') }, options: { scales: { y: { beginAtZero: true, title: { display: true, text: 'MB' } }, x: { ticks: { maxTicksLimit: 8 }, grid: { display: false } } }, plugins: { tooltip: tip, legend: { display: resPhases.length > 1 } } } });
  } else { perfEmpty('ch-cpu', 'No resource samples for this filter.'); perfEmpty('ch-mem', 'No resource samples for this filter.'); }

  if (http.length) {
    const h0 = new Date(http[0].t).getTime(); const buckets = {};
    http.forEach((r) => { const b = Math.floor((new Date(r.t).getTime() - h0) / 1000); (buckets[b] = buckets[b] || { n: 0, e: 0 }).n++; if (!r.ok) buckets[b].e++; });
    const keys = Object.keys(buckets).map(Number).sort((a, b) => a - b);
    mkChart('ch-err', { type: 'line', data: { labels: keys.map((k) => k + ' s'), datasets: [{ label: 'Error rate', data: keys.map((k) => (buckets[k].e / buckets[k].n) * 100), borderColor: ser(8), backgroundColor: ser(8), borderWidth: 2, pointRadius: 3, stepped: true }] },
      options: { scales: { y: { beginAtZero: true, suggestedMax: 5, title: { display: true, text: '% failed' } }, x: { grid: { display: false } } }, plugins: { tooltip: { callbacks: { afterLabel: (c) => `${buckets[keys[c.dataIndex]].e} of ${buckets[keys[c.dataIndex]].n} requests failed` } } } } });
  } else perfEmpty('ch-err', 'No requests for this filter.');

  const conc = smp.concurrency || [];
  if (conc.length) {
    mkChart('ch-conc', { type: 'line', data: { labels: conc.map((r) => r.users + ' users'), datasets: [
      { label: 'p50', data: conc.map((r) => r.p50), borderColor: ser(1), backgroundColor: ser(1), borderWidth: 2, pointRadius: 4 },
      { label: 'p95', data: conc.map((r) => r.p95), borderColor: ser(2), backgroundColor: ser(2), borderWidth: 2, pointRadius: 4 }] },
      options: { scales: { y: { beginAtZero: true, title: { display: true, text: 'ms' } }, x: { grid: { display: false } } } } });
    $('#conc-table').innerHTML = `<table class="t"><thead><tr><th>Users</th><th>Requests</th><th>Errors</th><th>p50</th><th>p95</th><th>Throughput</th></tr></thead><tbody>${conc.map((r) => `<tr><td>${r.users}</td><td>${r.total}</td><td>${r.errors ? `<span class="badge red">${r.errors}</span>` : '0'}</td><td>${fmtMs(r.p50)}</td><td>${fmtMs(r.p95)}</td><td>${r.rps.toFixed(1)} req/s</td></tr>`).join('')}</tbody></table>`;
  } else { perfEmpty('ch-conc', 'Run the Performance phase (PF-06 – PF-08).'); $('#conc-table').innerHTML = '<div class="empty">No concurrency measurements in this run.</div>'; }

  const since = S.perf.trend === '24h' ? Date.now() - 864e5 : S.perf.trend === '7d' ? Date.now() - 7 * 864e5 : 0;
  const tr = S.runs.filter((r) => r.perf && r.perf[S.perf.trendMetric] !== undefined && r.perf[S.perf.trendMetric] !== null && new Date(r.startedAt).getTime() >= since).slice().reverse();
  if (tr.length) mkChart('ch-trend', { type: 'line', data: { labels: tr.map((r) => fmtDT(r.startedAt)), datasets: [{ label: PFS.find((p) => p[0] === S.perf.trendMetric)[1], data: tr.map((r) => r.perf[S.perf.trendMetric]), borderColor: ser(1), backgroundColor: ser(1), borderWidth: 2, pointRadius: 4 }] },
    options: { scales: { y: { beginAtZero: true }, x: { offset: true, ticks: { maxTicksLimit: 6 }, grid: { display: false } } }, plugins: { tooltip: { callbacks: { afterLabel: (c) => 'Run ' + tr[c.dataIndex].id } } } } });
  else perfEmpty('ch-trend', 'No completed run with this measurement in the selected period.');
}
const chartCard = (id, title, sub) => `<div class="card"><div class="card-h"><h2>${title}</h2><span class="sub">${sub}</span></div><div class="card-b"><div class="chart-box"><canvas id="${id}" role="img" aria-label="${esc(title)}"></canvas></div></div></div>`;

/* ---------------- Results explorer ---------------- */
function explorerRows() {
  const inRun = S.run ? S.run.results : {};
  let rows = S.catalog.map((t) => inRun[t.id] || Object.assign({ status: 'not_tested', actual: S.run ? 'Not included in this run' : '', ms: null }, t));
  if (S.run) { const seen = new Set(rows.map((r) => r.id)); results().forEach((r) => { if (!seen.has(r.id)) rows.push(r); }); }
  const f = S.f; const q = f.q.toLowerCase();
  if (q) rows = rows.filter((r) => [r.id, r.module, r.description, r.expected, r.actual].join(' ').toLowerCase().includes(q));
  if (f.status === 'failed') rows = rows.filter((r) => ['failed', 'blocked'].includes(r.status) || (f.status === r.status));
  else if (f.status) rows = rows.filter((r) => r.status === f.status);
  if (f.severity) rows = rows.filter((r) => r.severity === f.severity);
  if (f.phase) rows = rows.filter((r) => r.phase === f.phase);
  const k = f.sort.k, d = f.sort.dir;
  if (!k) return rows;
  const sevOrd = { Critical: 0, High: 1, Medium: 2, Low: 3 }; const stOrd = { failed: 0, blocked: 1, warning: 2, running: 3, queued: 4, not_tested: 5, passed: 6 };
  rows.sort((a, b) => { let x = a[k], y = b[k]; if (k === 'severity') { x = sevOrd[x]; y = sevOrd[y]; } if (k === 'status') { x = stOrd[x]; y = stOrd[y]; } if (k === 'ms') { x = x === null || x === undefined ? -1 : x; y = y === null || y === undefined ? -1 : y; }
    return (x > y ? 1 : x < y ? -1 : 0) * d || (a.id > b.id ? 1 : -1); });
  return rows;
}
function renderResults(soft) {
  const el = $('[data-v="results"]');
  if (!S.snap) { emptyRun('results'); return; }
  const rows = explorerRows();
  const COLS = [['id', 'Test ID'], ['module', 'Test module'], ['description', 'Test description'], ['expected', 'Expected result'], ['actual', 'Actual result'], ['status', 'Status'], ['ms', 'Execution time'], ['severity', 'Severity']];
  const body = rows.map((r) => `<tr class="click" data-test="${esc(r.id)}"><td><input type="checkbox" class="sel" value="${esc(r.id)}" ${S.selected.has(r.id) ? 'checked' : ''} aria-label="Select ${esc(r.id)}"></td><td class="mono">${esc(r.id)}</td><td>${esc(r.module)}</td><td class="wrap">${esc(r.description)}</td><td class="wrap small muted">${esc(r.expected)}</td><td class="wrap small">${esc(r.actual)}</td><td>${badge(r.status)}</td><td class="mono" style="white-space:nowrap">${fmtMs(r.ms)}</td><td>${sevBadge(r.severity)}</td></tr>`).join('');
  if (soft && $('#res-body')) { $('#res-body').innerHTML = body || `<tr><td colspan="9"><div class="empty">No tests match the filters.</div></td></tr>`; $('#res-count').textContent = `${rows.length} shown`; bindRows(); return; }
  el.innerHTML = `<div class="card"><div class="card-h"><h2>Test results</h2><span class="sub" id="res-count">${rows.length} shown</span><div class="right">
      <button class="btn sm" id="x-csv" ${S.run ? '' : 'disabled'}><i data-lucide="file-spreadsheet"></i> Export CSV</button><button class="btn sm" id="x-pdf" ${S.run ? '' : 'disabled'}><i data-lucide="file-text"></i> Export PDF</button></div></div>
    <div class="card-b filters" style="padding-bottom:4px">
      <div class="search"><i data-lucide="search"></i><input class="input" id="f-q" placeholder="Search ID, module, description, result…" value="${esc(S.f.q)}"></div>
      <select class="select" id="f-status"><option value="">All statuses</option>${['passed', 'failed', 'warning', 'blocked', 'not_tested', 'running', 'queued'].map((s) => `<option value="${s}" ${S.f.status === s ? 'selected' : ''}>${STATUS[s][0]}${s === 'failed' ? ' (and blocked)' : ''}</option>`).join('')}</select>
      <select class="select" id="f-sev"><option value="">All severities</option>${['Critical', 'High', 'Medium', 'Low'].map((s) => `<option ${S.f.severity === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
      <select class="select" id="f-phase"><option value="">All phases</option>${(S.snap.phases || []).map((p) => `<option value="${p.key}" ${S.f.phase === p.key ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      <button class="btn sm" id="f-failed"><i data-lucide="x-circle"></i> Failed tests</button><button class="btn sm" id="f-clear">Clear</button>
      <span class="small muted" style="margin-left:auto">${S.selected.size} selected · <a id="sel-clear">clear</a></span></div>
    <div class="card-b"><div class="t-wrap"><table class="t"><thead><tr><th><input type="checkbox" id="sel-all" aria-label="Select all shown"></th>${COLS.map(([k, l]) => `<th class="sort" data-k="${k}">${l}<span class="arr">${S.f.sort.k === k ? (S.f.sort.dir > 0 ? '▲' : '▼') : ''}</span></th>`).join('')}</tr></thead>
      <tbody id="res-body">${body || `<tr><td colspan="9"><div class="empty">${S.run ? 'No tests match the filters.' : 'Loading test catalogue…'}</div></td></tr>`}</tbody></table></div>
      <div class="note">${S.run ? `Showing all discovered tests with their result in run ${esc(S.run.id)}${isLive() ? ' (live)' : ''}; tests not included in that run show as Not tested.` : 'No run yet: showing the discovered test catalogue.'} Browser UI checks (UI-xxx) run as one suite: selecting any of them re-runs the whole UI suite. Selected backend tests run together with the earlier tests of the same file, which they depend on (reported as setup in the log).</div></div></div>`;
  $('#f-q').oninput = (e) => { S.f.q = e.target.value; renderResults(true); icons(); };
  $('#f-status').onchange = (e) => { S.f.status = e.target.value; renderResults(true); };
  $('#f-sev').onchange = (e) => { S.f.severity = e.target.value; renderResults(true); };
  $('#f-phase').onchange = (e) => { S.f.phase = e.target.value; renderResults(true); };
  $('#f-failed').onclick = () => { S.f.status = 'failed'; renderResults(); icons(); };
  $('#f-clear').onclick = () => { S.f = { q: '', status: '', severity: '', phase: '', sort: S.f.sort }; renderResults(); icons(); };
  $('#sel-clear').onclick = () => { S.selected.clear(); renderResults(); renderControls(); icons(); };
  $$('th.sort').forEach((th) => th.onclick = () => { const k = th.dataset.k; S.f.sort = { k, dir: S.f.sort.k === k ? -S.f.sort.dir : 1 }; renderResults(); icons(); });
  $('#sel-all').onchange = (e) => { explorerRows().forEach((r) => (e.target.checked ? S.selected.add(r.id) : S.selected.delete(r.id))); renderResults(); renderControls(); icons(); };
  $('#x-csv').onclick = () => { location.href = '/api/export.csv' + (S.run ? '?id=' + S.run.id : ''); };
  $('#x-pdf').onclick = () => exportPdf();
  bindRows();
}
function bindRows() {
  $$('#res-body .sel').forEach((c) => c.onchange = () => { c.checked ? S.selected.add(c.value) : S.selected.delete(c.value); renderControls(); const s = $('[data-v="results"] .filters .small.muted'); if (s) s.firstChild.textContent = `${S.selected.size} selected · `; });
  bindGoto($('#res-body'));
}
function showTest(id) {
  const r = (S.run && S.run.results[id]) || S.catalog.find((t) => t.id === id);
  if (!r) return;
  const idle = S.snap && S.snap.status === 'idle';
  modal(`<h3><span class="mono">${esc(r.id)}</span> · ${esc(r.description)}</h3><div style="display:flex;gap:6px;margin-top:6px">${badge(r.status || 'not_tested')}${sevBadge(r.severity)}<span class="badge grey">${esc(r.phase)}</span></div>
    <dl class="kv"><dt>Module</dt><dd>${esc(r.module)}</dd><dt>Expected result</dt><dd>${esc(r.expected)}</dd><dt>Actual result</dt><dd>${esc(r.actual || '–')}</dd>
      <dt>Execution time</dt><dd>${fmtMs(r.ms)}</dd><dt>Started / finished</dt><dd>${fmtDT(r.startedAt)} / ${fmtDT(r.finishedAt)}</dd>
      ${r.value !== undefined && r.value !== null ? `<dt>Measured</dt><dd>${esc(r.value.toFixed ? r.value.toFixed(2) : r.value)} ${esc(r.unit || '')} (target ≤ ${esc(r.target)}, limit ${esc(r.limit)})</dd>` : ''}
      ${r.recommendation && r.status !== 'passed' ? `<dt>Recommended action</dt><dd>${esc(r.recommendation)}</dd>` : ''}</dl>
    <b class="small">Test log</b><pre class="box">${esc((r.logs || []).join('\n') || 'No log lines recorded.')}</pre>
    <div style="display:flex;gap:8px;margin-top:14px;justify-content:flex-end"><button class="btn" data-close>Close</button><button class="btn primary" id="run-one" ${idle && S.connected ? '' : 'disabled'}><i data-lucide="play"></i> Run this test</button></div>`);
  $('#run-one').onclick = async () => { try { await post('/api/control', { action: 'run-selected', ids: [id] }); closeModal(); S.viewRun = 'live'; toast(`Running ${id}${id.startsWith('UI-') ? ' (whole UI suite)' : ''}`, 'success'); go('live'); } catch (e) { toast(e.message, 'error'); } };
}

/* ---------------- System health ---------------- */
function gauge(score, col) {
  const v = score === null || score === undefined ? 0 : Math.max(0, Math.min(100, score));
  const a = Math.PI * (1 - v / 100); const x = 100 + 80 * Math.cos(a), y = 100 - 80 * Math.sin(a);
  const c = { green: 'var(--good)', yellow: 'var(--warn)', red: 'var(--crit)', grey: 'var(--none)' }[col];
  return `<svg viewBox="0 0 200 112" aria-hidden="true"><path d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke="var(--none-soft)" stroke-width="16" stroke-linecap="round"/>
    ${v > 0 ? `<path d="M20 100 A80 80 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)}" fill="none" stroke="${c}" stroke-width="16" stroke-linecap="round"/>` : ''}</svg>`;
}
function renderHealth() {
  if (emptyRun('health')) return;
  const sc = scores(); const crit = (S.snap.criteria || []);
  const card = (k, title, ic) => { const s = sc[k] || {}; const cr = crit.find((c) => c.key === k) || {};
    return `<div class="card"><div class="card-h"><h2><i data-lucide="${ic}" style="vertical-align:-3px"></i> ${title}</h2><div class="right"><span class="badge ${s.color || 'grey'}">${esc(s.label || 'Not tested')}</span></div></div>
      <div class="card-b"><div class="gauge">${gauge(s.score, s.color || 'grey')}<div class="g-val">${fmtScore(s.score)}</div><div class="g-lbl">${k === 'readiness' ? (s.score === null || s.score === undefined ? 'no measurements' : `based on ${crit.filter((c) => c.weight && sc[c.key] && sc[c.key].score !== null && sc[c.key].score !== undefined).length} of 5 categories`) : s.tested ? `based on ${s.tested} ${k === 'network' ? 'requests' : 'tests'}` : 'no measurements'}</div></div>
      <div class="crit"><b>Scoring:</b> ${esc(cr.rule || '')}${cr.weight ? ` <b>Weight in readiness:</b> ${cr.weight}.` : ''}</div></div></div>`; };
  $('[data-v="health"]').innerHTML = `<div class="grid g-3">${card('readiness', 'Overall system readiness', 'rocket')}${card('performance', 'Performance gauge', 'gauge')}${card('security', 'Security status', 'shield-check')}${card('reliability', 'Reliability status', 'repeat')}${card('database', 'Database integrity', 'database')}${card('network', 'Network stability', 'network')}</div>
    <div class="note">Scores are recomputed from the results of run ${esc(S.run.id)} every time a test finishes. ${isLive() ? 'Live: values change while the run progresses.' : 'Historical values for this run.'}</div>`;
}

/* ---------------- Bugs ---------------- */
function renderBugs() {
  const el = $('[data-v="bugs"]');
  const n = (s) => S.bugs.filter((b) => b.status === s).length;
  el.innerHTML = `<div class="grid g-kpi">${kpi('Open', n('Open'), 'Waiting for a fix', 'circle-dot', n('Open') ? 'red' : 'grey')}${kpi('In progress', n('In Progress'), 'Being fixed', 'wrench', n('In Progress') ? 'yellow' : 'grey')}${kpi('Re-tested', n('Re-tested'), 'Fix verified by a passing re-test', 'badge-check', n('Re-tested') ? 'blue' : 'grey')}${kpi('Resolved', n('Resolved'), 'Closed after verification', 'check-circle-2', n('Resolved') ? 'green' : 'grey')}</div>
    <div class="card mt"><div class="card-h"><h2>Discovered issues</h2><span class="sub">Created automatically when a test fails · ${S.bugs.length} total</span></div><div class="card-b">
    ${S.bugs.length ? `<div class="t-wrap"><table class="t"><thead><tr><th>Bug ID</th><th>Description</th><th>Severity</th><th>Affected module</th><th>Current status</th><th>Recommended solution</th><th>Last seen</th></tr></thead><tbody>
      ${S.bugs.slice().reverse().map((b) => `<tr class="click" data-bug="${esc(b.id)}"><td class="mono">${esc(b.id)}<div class="small muted">${esc(b.testId)}</div></td><td class="wrap">${esc(b.description)}</td><td>${sevBadge(b.severity)}</td><td>${esc(b.module)}</td><td>${bugBadge(b.status)}</td><td class="wrap small">${esc(b.recommendation)}</td><td class="small">${fmtDT(b.lastSeenAt)}<div class="muted">×${b.occurrences}</div></td></tr>`).join('')}</tbody></table></div>`
      : '<div class="empty"><i data-lucide="bug-off"></i><b>No issues recorded</b>An issue is opened automatically for every failed test, with a recommended solution.</div>'}</div></div>`;
  $$('[data-bug]', el).forEach((tr) => tr.onclick = () => showBug(tr.dataset.bug));
}
const bugBadge = (s) => `<span class="badge ${{ Open: 'red', 'In Progress': 'yellow', 'Re-tested': 'blue', Resolved: 'green' }[s] || 'grey'}">${esc(s)}</span>`;
function showBug(id) {
  const b = S.bugs.find((x) => x.id === id); if (!b) return;
  const idle = S.snap && S.snap.status === 'idle';
  const canResolve = b.status === 'Re-tested' && b.verifiedRunId;
  modal(`<h3><span class="mono">${esc(b.id)}</span> · ${esc(b.title)}</h3><div style="display:flex;gap:6px;margin-top:6px">${bugBadge(b.status)}${sevBadge(b.severity)}<span class="badge grey">${esc(b.module)}</span></div>
    <dl class="kv"><dt>Linked test</dt><dd><a data-test="${esc(b.testId)}" class="mono">${esc(b.testId)}</a></dd><dt>Description</dt><dd>${esc(b.description)}</dd><dt>Latest actual result</dt><dd>${esc(b.actual)}</dd>
      <dt>Recommended solution</dt><dd>${esc(b.recommendation)}</dd><dt>First seen</dt><dd>run ${esc(b.firstSeenRun)} · ${fmtDT(b.createdAt)}</dd><dt>Last seen</dt><dd>run ${esc(b.lastSeenRun)} · ${fmtDT(b.lastSeenAt)} (${b.occurrences}×)</dd>
      <dt>Verification</dt><dd>${b.verifiedRunId ? `Verified: ${esc(b.testId)} passed in run ${esc(b.verifiedRunId)}` : 'Not verified – run Re-test after fixing'}</dd></dl>
    <div class="field"><label class="small muted">Note (optional)</label><input class="input" id="bug-note" style="width:100%" maxlength="300" placeholder="e.g. fixed in commit …"></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
      <button class="btn sm" data-st="Open" ${b.status === 'Open' ? 'disabled' : ''}>Mark Open</button>
      <button class="btn sm" data-st="In Progress" ${b.status === 'In Progress' ? 'disabled' : ''}>Mark In Progress</button>
      <button class="btn sm primary" id="bug-retest" ${idle && S.connected && b.status !== 'Resolved' ? '' : 'disabled'} title="Runs ${esc(b.testId)}; if it passes the issue becomes Re-tested"><i data-lucide="flask-conical"></i> Re-test</button>
      <button class="btn sm" data-st="Resolved" ${canResolve ? '' : 'disabled'} title="${canResolve ? 'Close the verified issue' : 'Allowed only after a passing re-test'}"><i data-lucide="check"></i> Mark Resolved</button></div>
    <p class="note">Re-tested is set only by the engine when the linked test passes. Resolved is allowed only after that verification – the server refuses it otherwise.</p>
    <b class="small">History</b><ul class="timeline">${b.history.slice().reverse().map((h) => `<li><b>${esc(h.to)}</b>${h.from && h.from !== h.to ? ` <span class="muted">from ${esc(h.from)}</span>` : ''} · <span class="small muted">${fmtDT(h.t)}</span><div class="small">${esc(h.note)}</div></li>`).join('')}</ul>`);
  $$('[data-st]', $('#modal')).forEach((btn) => btn.onclick = async () => { try { await post(`/api/bugs/${b.id}/status`, { status: btn.dataset.st, note: $('#bug-note').value }); S.bugs = await api('/api/bugs'); toast(`${b.id}: ${btn.dataset.st}`, 'success'); showBug(id); render(); } catch (e) { toast(e.message, 'error', 7000); } });
  $('#bug-retest').onclick = async () => { try { await post(`/api/bugs/${b.id}/retest`); closeModal(); S.viewRun = 'live'; toast(`Re-testing ${b.testId} for ${b.id}`, 'success'); go('live'); } catch (e) { toast(e.message, 'error'); } };
  $$('[data-test]', $('#modal')).forEach((a) => a.onclick = () => showTest(a.dataset.test));
  icons();
}

/* ---------------- Runs ---------------- */
function renderRuns() {
  const el = $('[data-v="runs"]');
  if (!S.runs.length) { el.innerHTML = '<div class="card empty"><i data-lucide="history"></i><b>No runs yet</b>Completed and stopped runs are kept here.</div>'; return; }
  el.innerHTML = `<div class="card"><div class="card-h"><h2>Run history</h2><span class="sub">${S.runs.length} runs · click to view</span></div><div class="card-b t-wrap"><table class="t"><thead><tr><th>Run</th><th>Type</th><th>Status</th><th>Started</th><th>Duration</th><th>Executed</th><th>Passed</th><th>Failed</th><th>Blocked</th><th>Readiness</th></tr></thead><tbody>
    ${S.runs.map((r) => { const c = r.counts || {}; const rd = (r.scores && r.scores.readiness) || {};
      return `<tr class="click" data-run="${esc(r.id)}"><td class="mono">${esc(r.id)}${S.snap && S.snap.run && S.snap.run.id === r.id && S.snap.status !== 'idle' ? ' <span class="badge live green">LIVE</span>' : ''}</td><td>${esc(r.mode)}<div class="small muted">${esc(r.label || '')}</div></td><td>${esc(r.status)}</td><td>${fmtDT(r.startedAt)}</td><td>${dur(r.startedAt, r.endedAt)}</td><td>${c.executed || 0}</td><td>${c.passed || 0}</td><td>${c.failed ? `<span class="badge red">${c.failed}</span>` : 0}</td><td>${c.blocked || 0}</td><td><span class="dot ${rd.color || 'grey'}"></span> ${esc(rd.label || '–')}</td></tr>`; }).join('')}</tbody></table></div></div>`;
  $$('[data-run]', el).forEach((tr) => tr.onclick = async () => { S.viewRun = S.snap && S.snap.run && S.snap.run.id === tr.dataset.run && S.snap.status !== 'idle' ? 'live' : tr.dataset.run; await loadRun(); go('overview'); });
}

/* ---------------- modal / nav / controls ---------------- */
function modal(html) { $('#modal-body').innerHTML = html; $('#modal').classList.remove('hidden'); icons(); }
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-close]')) closeModal(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
function go(view) {
  S.view = view; $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
  $$('.view').forEach((v) => v.classList.toggle('active', v.dataset.v === view));
  $('#view-title').textContent = VIEW_TITLES[view]; $('#side').classList.remove('open');
  history.replaceState(null, '', '#' + view); render();
}
$$('#nav a').forEach((a) => a.onclick = () => go(a.dataset.view));
$('#menu').onclick = () => $('#side').classList.toggle('open');
$('#run-select').onchange = async (e) => { S.viewRun = e.target.value; await loadRun(); render(); };
$('#theme').onclick = () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = t; try { localStorage.setItem('dash-theme', t); } catch (e) { /* */ } S.perfDirty = true; lastPerf = 0; render(); };

async function control(action, extra, msg) {
  try { await post('/api/control', Object.assign({ action }, extra || {})); if (msg) toast(msg, 'success'); if (['start', 'run-selected', 'run-failed'].includes(action)) { S.viewRun = 'live'; go('live'); } }
  catch (e) { toast(e.message, 'error', 7000); }
}
$('#c-start').onclick = () => {
  const ph = (S.snap && S.snap.phases) || [];
  modal(`<h3>Start testing</h3><p class="muted small">Runs the project's real test suites against the local Apps Script emulator with demonstration data and simulated AI. Nothing is sent to Google or to production.</p>
    <div class="stack" style="gap:8px;margin:12px 0">${ph.map((p) => `<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" class="ph" value="${p.key}" checked> <b>${esc(p.name)}</b> <span class="small muted">${{ functional: 'tests/phase1–9 (backend)', database: 'DB-01 – DB-05', security: 'SEC-01 – SEC-12', performance: 'PF-01 – PF-11', ui: 'tests/ui-smoke.js, real Chromium (≈ 2 min)' }[p.key] || ''}</span></label>`).join('')}</div>
    <div style="display:flex;gap:8px;justify-content:flex-end"><button class="btn" data-close>Cancel</button><button class="btn primary" id="go-start"><i data-lucide="play"></i> Start</button></div>`);
  $('#go-start').onclick = () => { const phases = $$('.ph:checked').map((c) => c.value); if (!phases.length) return toast('Choose at least one phase', 'warning'); closeModal(); control('start', { phases }, 'Testing started'); };
};
$('#c-pause').onclick = () => control('pause', null, 'Paused');
$('#c-resume').onclick = () => control('resume', null, 'Resumed');
$('#c-stop').onclick = () => control('stop', null, 'Stopping – remaining tests will be marked Not tested');
$('#c-selected').onclick = () => control('run-selected', { ids: [...S.selected] }, `Running ${S.selected.size} selected test(s)`);
$('#c-failed').onclick = () => control('run-failed', null, 'Re-running failed tests');
$('#c-refresh').onclick = async () => { const b = $('#c-refresh'); b.disabled = true; await loadAll(); b.disabled = false; toast('Dashboard refreshed', 'success', 2000); };
$('#c-report').onclick = () => exportPdf();
async function exportPdf() {
  if (!S.run) return;
  toast('Generating PDF audit report…', 'info', 3000);
  try {
    const r = await fetch('/api/report.pdf?id=' + S.run.id); if (!r.ok) throw new Error((await r.json()).error || 'HTTP ' + r.status);
    const blob = await r.blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `audit-report-${S.run.id}.pdf`; document.body.appendChild(a); a.click(); a.remove();
    toast('Audit report downloaded', 'success');
  } catch (e) { toast('PDF export failed: ' + e.message, 'error', 7000); }
}

/* ---------------- boot ---------------- */
const initial = location.hash.slice(1); if (VIEW_TITLES[initial]) S.view = initial;
go(S.view);
connect();
loadAll();
setInterval(() => { if (isLive() && (S.view === 'live')) { const h = $('#live-head'); if (h) renderLive(true); } }, 1000);
