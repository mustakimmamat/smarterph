# Testing Checklist – SMART eRPH AI

- **Part A** lists what is verified automatically and how to run it.
- **Part B** must be completed on the **live Google deployment**. It covers features that depend on Google servers or credentials and cannot be verified locally.
- **Part C** is the user-acceptance checklist per role.

Record the result (✅ / ❌ + note), the tester and the date for every Part B and Part C item before go-live.

---

## Part A – Automated tests (run before every deployment)

### A1. Backend tests: `npm test` (240 tests, all passing at the time of writing)

These run the **real** `src/*.js` code inside a Google Apps Script emulator (`tests/gas-mocks.js`), which provides in-memory Sheets, Drive, Properties, Cache, Lock, UrlFetch (Gemini mocked), Utilities and Session. Files are loaded in reverse order to prove the code does not depend on load order.

| Suite | Tests | Covers |
|---|---:|---|
| Phase 1 · Database initialisation | 5 | Idempotent schema creation, no overwrite, formula-injection escaping, lock required for writes |
| Phase 1 · First-run setup & authentication | 14 | Setup lock, password policy, login, throttling, sessions, Google login, deactivated users |
| Phase 1 · Role-based access control | 11 | Every route checks permissions server-side; permission changes apply immediately |
| Phase 2 · Timetable management | 8 | CRUD, overlap conflicts, CSV list and grid parsing, verified import |
| Phase 2 · School calendar & expected RPH | 8 | Holiday exclusion, `rphRequired` overrides, teaching-day calculation |
| Phase 2 · Automatic RPH scheduling | 5 | Generation from the timetable, no duplicates, date limits |
| Phase 2 · RPH editor & workflow | 18 | Validation, autosave, versions/restore, copy, submit rules, reflection, materials |
| Phase 3 · Review scope | 6 | Department, panel and assignment scope; no self-review |
| Phase 3 · Review workflow & digital approval | 16 | Start/approve/return/comment, stale-version guard, signature, append-only history, bulk approve |
| Phase 3 · Monitoring & dashboard | 5 | Totals computed from data |
| Phase 4 · AI configuration & security | 4 | Key never returned to the client; header-based key; feature toggles |
| Phase 4 · AI RPH generator | 11 | JSON validation, invalid/truncated/safety-blocked responses, retry/backoff, 400 not retried, quota |
| Phase 4 · AI reflection | 3 | Grounding check flags numbers the teacher did not provide |
| Phase 4 · Quality / assistant / OCR | 6 | Rating normalisation, suggestions only, timetable extraction |
| Phase 5 · Reports | 12 | All 8 report types, scope, exports, HTML escaping |
| Phase 6 · Notifications & announcements | 5 | Delivery, read state, reminders, targeting |
| Phase 6 · Settings, audit & administration | 6 | Validation, secret redaction, triggers |
| Phase 6 · Backup & recovery | 3 | Confirmation, safety backup, protected tables never restored |
| Phase 6 · Security hardening | 6 | Unknown actions, privilege escalation attempts, generic server errors |
| Phase 12 · Kriteria Kejayaan removed | 1 | Not required, filtered from old settings, ignored on save |
| Phase 12 · DSKP upload and management | 5 | CSV parsing (merged cells, multi-line SP), server-side Ketua Panitia / admin check, validation, replace on re-save, AI PDF read + feature toggle |
| Phase 12 · DSKP dropdown options | 3 | Tajuk → SK → SP tree, RPT fallback with SP matched to SK by code, `rph.own` required, delete |

### A2. Browser UI smoke test: `npm run ui-test` (120 checks)

This starts the local dev server with a **demo** dataset and simulated AI, then uses Playwright and Chromium to check the following:

- Logs in as a teacher, a Ketua Panitia, a PK and the Super Admin, and opens **every page** each role can see (46 pages). It fails on any JavaScript error, console error, in-app error state or empty page.
- **Workflow**: the teacher opens an RPH, generates content with AI, applies it and submits. The Ketua Panitia then opens the review queue and approves it.
- **Apps Script frame**: the app is loaded inside a cross-origin sandboxed iframe, exactly as Apps Script serves it, and sidebar links, portal tabs and in-page tabs are clicked. It fails if any click navigates the browser away from the app (the cause of blank pages in a live deployment). It also starts the app with browser storage blocked (strict cookie policy) and checks that login and navigation still work instead of an endless loading screen.
- **Responsive**: 6 key pages at desktop 1440, tablet 820 and mobile 390 widths. It fails on horizontal page overflow. Screenshots are saved to `tests/screenshots/`.

### A3. What automated tests do **not** prove

They do not exercise real Google services: PDF rendering, Drive storage, the Excel export endpoint, the real Gemini API, MailApp, triggers, Calendar, real `Session.getActiveUser()`, or Apps Script quotas and latency. These are covered by Part B.

---

## Part B – Live verification on the deployed web app

| # | Check | Expected |
|---|---|---|
| B1 | Open the `/exec` URL on a fresh deployment | The first-run setup screen appears. After setup it never appears again. |
| B2 | `initializeDatabase` execution log | 26 sheets created. Running it again creates 0 and changes no data. |
| B3 | Drive | The `SMART eRPH AI - SM Sains Setiu` folder and its 8 subfolders exist and are owned by the owner account. |
| B4 | Google sign-in with a registered domain account | Logs in directly. An unregistered account sees "tidak berdaftar". |
| B5 | Password login, wrong password 5 times | The 6th attempt within 15 minutes is blocked. |
| B6 | Teacher opens the spreadsheet URL directly | **Access denied.** The sheet is not shared. |
| B7 | Upload a CSV timetable, then verify and save | Sessions appear in the grid. |
| B8 | Upload an **Excel** timetable | Parsed into the verification table. This needs Drive v3. |
| B9 | Upload a timetable **photo or PDF** | The AI extracts sessions into the verification table, and nothing is saved until confirmed. |
| B10 | **Konfigurasi AI → Uji Sambungan** | "Sambungan berjaya". A log row appears with token counts and no prompt text. |
| B11 | AI RPH generator, reflection, quality check and chat (one each) | Valid output. The reflection warns if it invents numbers. |
| B12 | AI daily limit set to 1, then a second request | Refused with a quota message. |
| B13 | RPH **Muat Turun PDF** | The PDF opens, with the school header and logo, all fields and DD/MM/YYYY dates. |
| B14 | Reviewer approves with signature; the teacher downloads the PDF | The reviewer's signature, name and date are shown. A non-approved RPH shows no signature. |
| B15 | Reports: export **PDF** and **Excel** for each of the 8 types | The files download and the figures match the on-screen table. |
| B16 | Return an RPH for revision with e-mail enabled | The teacher receives the in-app notification and the e-mail. |
| B17 | **Pasang tugasan** | `dailyReminderJob` and `weeklyBackupJob` appear in the Apps Script *Triggers* page. Check the next day's *Executions*. |
| B18 | Calendar sync enabled, then add a holiday | The event appears in the Google Calendar. Deleting it in the app removes it there too. |
| B19 | **Cipta Sandaran**, change a record, then **Pulihkan** that table | The record reverts. A "Sebelum pemulihan" safety backup exists. Review history and the audit log are unchanged. |
| B20 | Two users save different RPHs at the same moment | Both succeed (writes are serialised). No "Sistem sibuk" under normal load. |
| B21 | Browser dev tools → Sources/Network: search for the API key | Not found anywhere. |
| B22 | Mobile phone (real device): log in, open an RPH, save | Usable without horizontal scrolling. |
| B23 | Performance: management dashboard with real data | Loads in under about 10 s. If slower, archive older academic years. |

---

## Part C – User acceptance by role

### Teacher (Guru)
- [ ] The dashboard shows today's timetable, the week's progress and the correct counts.
- [ ] Enter or upload the timetable. A conflicting session is rejected.
- [ ] **Jana RPH dari Jadual** creates RPHs for teaching days only, with no holidays and no duplicates when run twice.
- [ ] Fill an RPH. Autosave runs, navigating to another page inside the app saves pending changes, and closing the browser tab with unsaved changes asks for confirmation.
- [ ] Submitting with required fields empty lists the missing fields.
- [ ] Submit, after which editing is locked. *Perlu pembetulan* lets the teacher edit and resubmit.
- [ ] Copy an RPH to another date or class. View and restore a version.
- [ ] Write a reflection after the lesson, including on an approved RPH.
- [ ] Upload a teaching material (file and link) and download it again.
- [ ] *Laporan Saya* figures match the RPH list.

### Ketua Panitia / Ketua Bidang / Reviewer
- [ ] The queue shows only teachers in scope, never their own RPH.
- [ ] Opening an RPH sets it to *Dalam semakan*.
- [ ] Approving with and without a signature works. Returning without a comment is refused.
- [ ] Bulk approve works.
- [ ] Monitoring tables and CSV export match the queue.

### Principal / PK
- [ ] Management dashboard cards and the 7 charts match the reports for the same period.
- [ ] Teacher, department and panel monitoring all work.
- [ ] Manage the school calendar. A no-PdP day immediately reduces the expected RPH count.
- [ ] Publish an announcement to selected roles, and only those roles see it.
- [ ] Generate all 8 report types and export them.

### Super Admin
- [ ] Create, edit, deactivate and import users. A deactivated user is logged out on their next action.
- [ ] Changing role permissions takes effect immediately.
- [ ] Super Admins cannot demote themselves or remove the last Super Admin.
- [ ] Master data in use cannot be deleted (the app suggests deactivating instead).
- [ ] Academic configuration, system configuration and logo all work.
- [ ] The audit trail shows every action above, with no passwords or keys.
- [ ] *Pangkalan Data → Semak Integriti* reports no issues.
