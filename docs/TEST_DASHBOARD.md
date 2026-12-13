# Testing & Performance Audit dashboard

A local development tool (not deployed to Apps Script) that runs the project's **real** test suites and checks,
streams the results live to a browser dashboard, and keeps the history of every run.

```bash
npm install          # once (chart.js, lucide; Playwright/Chromium are needed for the UI and page-load tests)
npm run dashboard    # → http://localhost:4173   (options: --port 4173 --host 0.0.0.0)
```

## What is executed

| Phase | Source | Tests |
|---|---|---|
| Functional (backend) | `tests/phase1–9.test.js` in the GAS emulator, one child process per file | P1-001 … (discovered automatically) |
| Database integrity | `tools/dashboard/checks.js` | DB-01 – DB-05: referential integrity of the running app, schema, unique keys, text safety, sheet growth |
| Security audit | `tools/dashboard/checks.js` | SEC-01 – SEC-12: secrets in frontend, server-only AI, route permissions, unauthenticated / forged-token / RBAC refusals, password-field exposure, key masking, login throttle, append-only history, token storage |
| Performance | `tools/dashboard/checks.js` against the app on `tools/devserver.js --demo --fake-ai` | PF-01 – PF-11: login, API, page load (Chromium), DB queries, 10/25/50 concurrent users, CPU, memory, error rate |
| Browser UI | `tests/ui-smoke.js` (Playwright) | UI-001 … (one per check printed by the suite) |

All timings are measured locally against the emulator with demonstration data and simulated AI; they are **not**
Google Apps Script production latency. Nothing is sent to Google or to production.

## Live data
Server-Sent Events on `/events` (automatic reconnect; on reconnect the full state is reloaded). The header shows
LIVE while a run is executing, otherwise "Latest result" or "Historical" with the run time. Runs are stored in
`tools/dashboard/data/` (git-ignored).

## Controls
Start (choose phases) · Pause / Resume (child processes are suspended with SIGSTOP/SIGCONT; in-process checks wait
at the next step) · Stop (remaining tests are recorded as "Not tested") · Run Selected (backend tests run with the
earlier tests of the same file as setup; any UI-xxx runs the whole UI suite) · Run Failed Again (failed, blocked
and warning tests of the latest run) · Refresh · Export audit report (PDF) · CSV export in Test results.

## Scoring
The exact rules are in `tools/dashboard/scoring.js` and are shown in the dashboard (System health) and in the PDF
report. A readiness verdict is only given for a complete full run.

## Issues
Every failed test opens an issue (or updates the open one) with a recommended solution. Workflow, enforced by the
server: Open → In Progress → **Re-test** (runs the linked test) → Re-tested (only if it passed) → Resolved.
"Resolved" is refused unless the fix was verified by a passing re-test; a failing re-test reopens the issue.
