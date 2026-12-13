# SMART eRPH AI – SM Sains Setiu

A daily lesson plan (Rancangan Pengajaran Harian, RPH) management system for SM Sains Setiu. It runs as a **Google Apps Script** web app with **Google Sheets** as the database, **Google Drive** for files and **Google Gemini** (server-side only) for AI assistance. The UI is in Bahasa Melayu. Dates display as DD/MM/YYYY with 24-hour time, in the Asia/Kuala_Lumpur timezone.

| Document | Purpose |
|---|---|
| [DEPLOYMENT.md](DEPLOYMENT.md) | Step-by-step deployment to Google Apps Script |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Environment configuration: Script Properties, settings, roles, AI, e-mail, calendar, triggers |
| [docs/DATABASE.md](docs/DATABASE.md) | Database schema (22 tables), keys, types and conventions |
| [docs/TESTING_CHECKLIST.md](docs/TESTING_CHECKLIST.md) | Automated test coverage and the manual UAT checklist for the live deployment |
| [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md) | Architecture, phases, GAS limitations and the solutions used |

---

## 1. Feature status (honest summary)

✅ means implemented **and** covered by automated tests, run against the real backend code in a GAS emulator, plus the browser UI smoke test.
🔌 means implemented, but needs credentials or a live Google environment before it can be verified end-to-end. These have **not** been verified against real Google services yet.

| Area | Status | Notes |
|---|---|---|
| Login with password (salted, iterated SHA-256), login throttling, 6-hour sessions | ✅ | |
| Google sign-in (`Session.getActiveUser`) | 🔌 | Works only when the web app is deployed *within the school's Google Workspace domain*. See DEPLOYMENT §5. |
| First-run setup that creates the Super Admin | ✅ | |
| Teacher self-registration (*Daftar akaun* on the login page): creates a TEACHER account plus teacher profile; by default the account stays **Menunggu kelulusan** until an admin approves it in *Pengurusan Pengguna* (rejecting marks it inactive and keeps the record); optional e-mail domain restriction; throttled | ✅ | Settings `auth.selfRegister`, `auth.registrationApproval`, `auth.allowedEmailDomains`. The role is always TEACHER, whatever the form sends. The approval e-mail goes through MailApp (🔌). |
| RBAC: 9 roles, 27 permissions, all checked server-side; review scope by department, panel or assignment; no self-review | ✅ | |
| Teacher portal (dashboard, RPH, RPH calendar, timetable, AI, reflection, materials, calendar, reports, notifications, profile) | ✅ | |
| Management portal (dashboard with 7 charts, review, teacher/department/panel monitoring, calendar, announcements, reports, review history, digital approval) | ✅ | |
| Super Admin portal (users and CSV import, roles, reviewer assignments, timetables, master data, academic config, system config, AI config, audit, database, backup) | ✅ | |
| RPH editor: template without the "Elemen, Bahan & Pentaksiran" section and without *Kriteria Kejayaan* (old values stay in the sheet), validation, autosave, versions/restore, copy, submit/resubmit, print | ✅ | |
| Daily RPH page (*RPH Harian*): every class of one day on one page – edit, save, AI-generate all classes in one request, submit and print/PDF together | ✅ / 🔌 | AI needs a Gemini key (tested with mocked responses); PDF needs the live server. |
| Managers who also teach (e.g. Super Admin): their RPH appear in review lists, dashboards and reports (marked "Anda") and are approved by another reviewer – never by themselves | ✅ | |
| Weekly RPH: generate a week from the timetable; submit a whole week (e.g. Sunday–Thursday) or a selection in one go, with a check of what is ready; withdraw a submitted RPH (before review starts) to edit or delete it; bulk delete | ✅ | Reviewers get one notification per batch. Review history is never deleted. |
| Weekly review: the review queue shows one row per teacher per week; the reviewer opens the teacher's whole week (all RPH by day, expected vs submitted slots), marks each RPH Lulus or Pulangkan with its own note, and sends one decision; the week prints as one document | ✅ | Every RPH still gets its own append-only review record; the teacher gets one summary notification. The single-RPH list is still available. |
| RPH PDF (`HtmlBlob.getAs('application/pdf')`) | 🔌 | The HTML is generated and tested. PDF conversion itself only runs on Google's servers. |
| Timetable: manual entry, conflict detection, CSV upload (list and grid layouts) with a verification step | ✅ | |
| School weeks (**Minggu 1 … 43**): numbered from the date of week 1 set in *Konfigurasi Akademik*; weeks that are entirely *Cuti Sekolah* in the school calendar are not numbered; shown in the RPH list (with a week picker), editor, daily page, review queue and printouts | ✅ | Settings `academic.week1Start` (empty until the admin sets it) and `academic.totalWeeks` (default 43). |
| **RPT** (*RPT Saya*): upload the yearly plan per subject + form; PDF / image / Word read by Gemini, Excel / CSV parsed directly; the teacher verifies and edits the week rows before saving; then the Tajuk, Standard Kandungan and Standard Pembelajaran of each RPH are filled from the row of its school week | ✅ / 🔌 | Only **empty** fields are filled (when RPH are generated, when the RPT is saved, and when the editor opens); the teacher can edit them, and *Isi semula dari RPT* re-applies. A colleague's RPT for the same subject/form/session is used when the teacher has none (read-only). AI reading is tested with mocked Gemini responses; Word files need the Drive advanced service. |
| **DSKP dropdowns** in the RPH editor and the daily page: the teacher picks *Tajuk / Tema* → *Standard Kandungan* → *Standard Pembelajaran* (one SP, or all SP of the SK) for the subject and the class's form; the choice is written into the RPH fields and stays editable | ✅ / 🔌 | The school loads each DSKP once per subject + form in *DSKP Subjek* (Super Admin, or the subject's Ketua Panitia / Ketua Bidang – checked on the server). Excel / CSV parsed directly; PDF / image / Word read by Gemini (tested with mocked responses only) and verified before saving. **No DSKP content is bundled.** Until a DSKP is loaded, the dropdowns use the school's RPT rows, or show "DSKP belum dimuat naik". |
| Timetable: Excel upload | 🔌 | Needs the **Drive advanced service (v3)**, already declared in `appsscript.json`. |
| Timetable: image/PDF extraction (Gemini vision) with human verification | 🔌 | Needs a Gemini API key. Parsing and validation are tested with mocked responses. |
| Automatic RPH generation that skips holidays and no-PdP days, with no duplicates; any week or month, including past ones (a teacher's first timetable also covers earlier dates) | ✅ | If nothing can be generated, the reason is shown (empty timetable, no school days, timetable not yet in force). |
| School calendar with 9 categories and an `rphRequired` rule | ✅ | |
| Google Calendar sync (optional) | 🔌 | Off by default. Needs a calendar ID and calendar scope consent. |
| Review workflow (DRAFT → SUBMITTED → UNDER_REVIEW → APPROVED / REVISION_REQUIRED), append-only history, stale-version guard, bulk approve | ✅ | |
| Digital signature (upload or draw), embedded in the PDF of approved RPHs | ✅ / 🔌 | Storage and embedding are tested. The final PDF needs the live server. |
| AI: RPH generator, reflection generator (grounding check flags invented numbers), quality checker (suggestions only), teaching-assistant chat | 🔌 | Needs a Gemini API key. Prompts, JSON validation, retry/backoff, quota, feature toggles and logging are all tested with mocked Gemini responses. |
| Reports: 8 types, CSV export | ✅ | |
| Reports: PDF and Excel export | 🔌 | Excel goes through a temporary Google Sheet and the Drive export endpoint, so it needs the live server. |
| In-app notifications, announcements, daily reminders | ✅ | |
| E-mail notifications (MailApp) | 🔌 | Off by default (`notifications.emailEnabled`). |
| E-mail to teachers whose RPH for the **current week** are incomplete (not created, draft, or returned): *Pemantauan Guru → E-mel guru belum lengkap RPH* shows a preview, you pick the teachers and send; one e-mail per teacher lists the classes; optional weekly automatic run | ✅ / 🔌 | Selection, scope (only teachers you monitor), e-mail content and audit log are tested with a mocked MailApp. Real delivery needs the live server and the `script.send_mail` consent. The automatic run is off by default (`notifications.weeklyEmailEnabled`; day/hour settings) and its trigger is `weeklyIncompleteEmailJob`. |
| Time-driven triggers (daily reminder, weekly backup, weekly incomplete-RPH e-mail) | 🔌 | Install from *Konfigurasi Sistem → Pasang tugasan*. |
| Backup (Drive copy) / restore with a safety backup; review history and audit log are never overwritten | ✅ / 🔌 | Logic is tested with mocks. The real Drive copy needs the live server. |
| Audit trail (append-only, secrets redacted) | ✅ | |
| Responsive UI at desktop (1440), tablet (820) and mobile (390) | ✅ | Screenshot smoke test, no horizontal overflow. |

**No fake data in production.** Every figure is computed from the database. Demo data exists only in the local dev server (`--demo`) and is clearly marked "Demo". Simulated AI answers (`--fake-ai`) are labelled `[SIMULASI]` and are never part of the deployed code.

---

## 2. Architecture

```
Browser (HTML5 / CSS / vanilla JS, Chart.js, Lucide)
   │  google.script.run.api(JSON)      ← the single entry point
   ▼
Code.gs  api() → Router.gs (route table: permission per action)
   │             └─ Auth.resolve(token) → Auth.assert(permission)
   ▼
Services: Auth · Users/Scope · MasterData · Timetable/Scheduler · Calendar · Compliance · RPH/Materials
          Review · Dashboard/Monitoring · Reports · AI (Gemini) · Notify/Announcements · Admin/Backup · Audit · Settings · Files (Drive)
   ▼
DatabaseService (DB): header-mapped Google Sheets, typed (de)serialisation, LockService, batch I/O
```

- **Security model**
  - Every request carries a session token. The server re-validates the user and their status on every call.
  - Permissions are checked per route, and services also apply record-level checks (ownership, review scope, workflow state).
  - Frontend button-hiding is cosmetic only.
- **API key**
  - Lives only in Script Properties and is sent in the `x-goog-api-key` header from the server.
  - It never appears in HTML, JS, logs or audit entries.
- **XSS**
  - All UI rendering goes through an auto-escaping `html` tagged template.
  - Report and PDF HTML is escaped server-side.
- **Spreadsheet formula injection**: neutralised on write.

### Repository layout

```
src/                     ← pushed to Apps Script by clasp (rootDir)
  appsscript.json        manifest (timezone, V8, scopes, Drive v3, web app)
  Config.js              constants, roles, permissions, settings, SCHEMA (loads first)
  Code.js                doGet, include, api, editor helpers, trigger jobs
  backend/*.js           services (see above)
  frontend/index.html    shell + includes
  frontend/login.html    auth templates
  frontend/css/*.html    styles
  frontend/js/*.html     app core + one file per module
tests/                   GAS emulator, backend test suites, UI smoke test
tools/                   local dev server, demo seed, simulated AI
docs/                    configuration, database, testing checklist
```

---

## 3. Local development (no Google account needed)

Requires Node 18+. Chromium and Playwright are needed for the UI test.

```bash
npm install
```

```bash
npm test                 # 240 backend tests (all 12 phases) in the GAS emulator
npm run dashboard        # live testing & performance audit dashboard → http://localhost:4173 (docs/TEST_DASHBOARD.md)
```

```bash
npm run ui-test          # starts the dev server with demo data and runs an 83-check browser smoke test + screenshots
```

```bash
node tools/devserver.js --demo --fake-ai --port 8080
```

Then open http://localhost:8080. Demo accounts (password `Demo1234`):

| E-mail | Role |
|---|---|
| admin@demo.sekolah.my | Super Admin |
| pk@demo.sekolah.my | PK Pentadbiran |
| kamal@demo.sekolah.my | Ketua Panitia |
| aminah@demo.sekolah.my | Teacher |

Without `--demo`, the dev server starts empty and shows the first-run setup screen, just like a fresh deployment.

---

## 4. Deploying

See **[DEPLOYMENT.md](DEPLOYMENT.md)**. In short:

1. Create a Google Sheet.
2. Push `src/` with clasp.
3. Set `SPREADSHEET_ID`.
4. Run `initializeDatabase`.
5. Deploy the web app.
6. Open it and create the Super Admin.
7. Add the Gemini key in *Konfigurasi AI*.

---

## 5. Known limitations

These are inherent to Apps Script and Sheets, with mitigations in DEVELOPMENT_PLAN.md.

- **Execution time**: 6 minutes per call. Bulk operations are bounded (for example, RPH generation is limited to 120 days per call, and bulk approve to 100 records).
- **Throughput**: Sheets is not a high-concurrency database. Writes are serialised with `LockService`, which suits a single school of up to about 150 staff. Archive each academic year to keep sheets small (see docs/DATABASE.md).
- **Quotas**: `google.script.run` payloads are limited to roughly 50 MB, and uploads are capped at 10 MB in this app. MailApp and UrlFetch have daily quotas.
- **Native date pickers**: these follow the browser's locale. All dates rendered by the app itself use DD/MM/YYYY.
