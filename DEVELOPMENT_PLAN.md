# DEVELOPMENT PLAN – SMART eRPH AI (SM Sains Setiu)

## 1. Starting point

The project directory was empty: no existing code, dependencies or configuration to preserve.
Everything below is built from scratch.

## 2. Architecture

```
Browser (HtmlService iframe, SPA)          Google Apps Script (V8)                    Google services
┌──────────────────────────────┐   google.script.run   ┌──────────────────────────┐   ┌──────────────────┐
│ index.html (shell)           │ ───────────────────▶  │ Code.js  api(request)    │   │ Google Sheets    │
│  js/app  (router, API, UI)   │   {action,payload,    │  └ Router.js (ROUTES +   │──▶│  (database)      │
│  js/<module> views           │    token}             │     permission per route)│   │ Google Drive     │
│  Chart.js, Lucide (CDN)      │ ◀───────────────────  │ backend/*Service.js      │──▶│  (files)         │
└──────────────────────────────┘   JSON {ok,data|error}│ DatabaseService (DAL)    │   │ Gemini API       │
                                                       └──────────────────────────┘   │ Calendar, Mail   │
                                                                                      └──────────────────┘
```

* **Single entry point** – every client call goes through `api()` → `Router` which resolves the
  session, checks the route permission **on the server**, then calls the service. Services do the
  record-level checks (ownership, reviewer scope, workflow state).
* **Database abstraction** – `DatabaseService` (DB) is the only code touching SpreadsheetApp.
  Header-mapped columns, typed (de)serialisation, per-execution memoisation, batched writes,
  script lock for writes. Swapping to Firebase/Cloud SQL means re-implementing DB only.
* **Schema-as-code** – `Config.js` defines all tables, columns, types, required fields and FKs.
  `initializeDatabase()` creates missing sheets/columns and seeds missing reference rows without
  touching existing data.

## 3. Phases

> Status "implemented & tested" = backend tests (`npm test`) + browser smoke test (`npm run ui-test`) pass locally in the GAS emulator. Items that need Google servers or credentials (PDF, Drive, XLSX export, Gemini, MailApp, triggers, Calendar, Google sign-in) still require live verification – see docs/TESTING_CHECKLIST.md Part B.

| Phase | Scope | Status |
|---|---|---|
| 1 Foundation | structure, schema + init, auth (Google + password), RBAC, router, audit, UI shell, navigation | implemented & tested |
| 2 Teacher | dashboard, RPH editor + versions, timetable (manual/CSV/XLSX/image/PDF), auto-scheduling, calendar | implemented & tested (XLSX/image/PDF import: live verification pending) |
| 3 Management | review workflow, digital approval + signature, monitoring, management dashboard | implemented & tested |
| 4 AI | Gemini service, RPH generator, reflection, quality checker, assistant, timetable extraction | implemented & tested with mocked Gemini; needs API key + live verification |
| 5 Reporting | analytics, weekly/monthly/teacher/department/panel/review/missing/compliance reports, PDF/CSV/XLSX | implemented & tested (PDF/XLSX rendering: live verification pending) |
| 6 Enhancement | notifications + reminders, audit viewer, backup/restore, performance, responsive QA | implemented & tested (triggers, e-mail: live verification pending) |

## 4. Dependencies

* Runtime: Google Apps Script V8, SpreadsheetApp, DriveApp, Drive advanced service v3 (XLSX import
  only), UrlFetchApp (Gemini, XLSX export), CacheService, PropertiesService, LockService, MailApp
  (optional), CalendarApp (optional sync), ScriptApp triggers.
* Frontend CDN: Chart.js 4.4.1, Lucide 0.460.0, Inter font.
* Dev only (Node 18+): `tests/gas-mocks.js` emulates the GAS services so the backend runs under
  Node; `tools/devserver.js` serves the real UI against the real backend code for browser testing.

## 5. Google Apps Script limitations and solutions

| Limitation | Impact | Solution in this project |
|---|---|---|
| 6-min execution limit (30 s for google.script.run is not a hard limit, but UX) | large report / generation jobs | batch reads (one `getValues` per table per call), memoised tables, RPH generation capped per call (range ≤ 120 days) |
| Sheets is not a real DB (no indexes, ~10 M cells) | slow queries at scale | in-memory indexes per execution, `slotKey` column for duplicate checks, archive per academic year (documented), DAL ready for migration |
| Concurrent writes | lost updates / duplicate submissions | `LockService` script lock around every write; workflow state re-checked inside the lock |
| Sheets auto-converts strings (dates, `=formula`) | data corruption, formula injection | sheets formatted as plain text (`@`); strings starting with `= + - @` escaped with `'` |
| 50 000 chars per cell | large RPH snapshots | length limits per field + guarded truncation |
| No server-side sessions | auth | random 256-bit token stored in `CacheService` (max 6 h), re-validated against USERS on every call |
| `Session.getActiveUser()` returns email only inside the same Workspace domain | Google Sign-In | deploy "Execute as me / Anyone within domain"; password login as fallback |
| google.script.run payload limits / no multipart | uploads | client reads file as base64, 10 MB cap, server stores in Drive |
| HtmlService sandbox, no ES modules | frontend structure | `include()` partials: each CSS/JS module is its own HTML file, loaded in order |
| No native PDF library | PDF export | HTML → `Blob.getAs('application/pdf')`; images embedded as data URIs |
| No native XLSX writer | Excel export | temporary spreadsheet → Drive export endpoint (xlsx) → trashed; CSV with BOM as fallback |
| CacheService value ≤ 100 KB | caching settings/permissions | only small objects cached |
| Gemini key must stay secret | security | Script Properties only; requests are server-side; logs store token counts, never prompts |

## 6. Security model

* Server-side permission per route + record-level checks in services.
* Passwords: salted, iterated SHA-256; login attempt throttling.
* All text inputs length-limited and sanitised; output escaped in UI (`UI.esc`) and in PDF HTML.
* Review history append-only (`RPH_REVIEWS` rows are never updated/deleted by the app).
* Drive files are private to the script owner; they are streamed through authorised API calls.
* Audit trail for logins, RPH lifecycle, user/config changes.
