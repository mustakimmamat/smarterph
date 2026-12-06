# Deployment Guide – SMART eRPH AI

Time required: about 30 minutes. You need a school Google Workspace account (for example DELIMa `@moe-dl.edu.my`) that will **own** the system. Use a dedicated admin or service account, not a personal teacher account, so ownership survives staff transfers.

> **Why the owner matters.** The web app runs *as the deploying account* (`executeAs: USER_DEPLOYING`). Only that account needs access to the database spreadsheet and Drive folders. **Do not share the spreadsheet with teachers.** All access goes through the app, which enforces permissions.

---

## 0. Before you start (check with your Workspace administrator)

| Requirement | Why |
|---|---|
| Apps Script allowed for the account | Required to run the app |
| Web apps can be deployed to "Anyone within *domain*" | Google sign-in identifies users via `Session.getActiveUser()`, which only works within the same Workspace domain |
| External requests (UrlFetch) allowed to `generativelanguage.googleapis.com` | Gemini AI (optional – the system works without AI) |
| Drive API advanced service allowed | Excel timetable upload (optional) |

---

## 1. Create the database spreadsheet

1. Log in to Google Drive as the owner account.
2. Create a new Google Sheet named e.g. **`eRPH Database – SM Sains Setiu`**. Leave it empty – the system creates all 22 sheets.
3. Copy the spreadsheet ID from the URL: `https://docs.google.com/spreadsheets/d/<THIS_PART>/edit`.

## 2. Upload the code

### Option A – clasp (recommended)

```bash
npm install -g @google/clasp
```

```bash
clasp login
```

Create a project, either bound to the sheet (recommended) or standalone:

```bash
clasp create --type sheets --title "SMART eRPH AI" --rootDir src
```

or, to use an existing script:

```bash
cp .clasp.json.example .clasp.json   # then paste your scriptId
```

```bash
clasp push
```

`clasp create` writes `.clasp.json`. Make sure it contains `"rootDir": "src"`, and add the `filePushOrder` from `.clasp.json.example` so `Config.js` loads first. Answer **Yes** when clasp asks to overwrite the manifest: `src/appsscript.json` is the correct manifest.

### Option B – manual copy (no Node.js)

1. Open the sheet and go to **Extensions → Apps Script**.
2. Go to **Project Settings** and tick **Show "appsscript.json" manifest file in editor**. Replace its contents with `src/appsscript.json`.
3. For every file under `src/`, create a file with **the same path-like name and no extension**. The editor adds `.gs` or `.html`.

   | Repository file | Create in editor as |
   |---|---|
   | `src/Config.js` | Script `Config` – **must be the first script file**. Use ⋮ → *Move file up* if needed. |
   | `src/Code.js` | Script `Code` |
   | `src/backend/Utils.js` | Script `backend/Utils` |
   | … every other `src/backend/*.js` | Script `backend/<Name>` |
   | `src/frontend/index.html` | HTML `frontend/index` |
   | `src/frontend/login.html` | HTML `frontend/login` |
   | `src/frontend/css/main.html` | HTML `frontend/css/main` |
   | `src/frontend/js/app.html` | HTML `frontend/js/app` |
   | … every other `src/frontend/**.html` | HTML with the same path without `.html` |

4. Paste each file's content and save.

## 3. Enable the Drive advanced service

The manifest already declares it. If the editor shows an error, open **Services (+)**, add **Drive API**, and select version **v3** with identifier **Drive**.

## 4. Configure and initialise

1. In the Apps Script editor, open `Code.gs`. Choose the function **`setSpreadsheetId`**, temporarily edit the call, or run it from a scratch function:

   ```js
   function _setup() { setSpreadsheetId('PASTE_SPREADSHEET_ID'); }
   ```

   Run `_setup`, accept the authorisation prompt (scopes are listed in `appsscript.json`), then delete `_setup`.

   *If the script is bound to the sheet, this step is optional (the bound sheet is used), but setting it explicitly is safer.*
2. Run **`initializeDatabase`**. The execution log shows the sheets, roles, permissions and settings it created, and the Drive folder structure (`SMART eRPH AI - SM Sains Setiu/Timetables, Materials, Signatures, Reports, Backups, Logos`) is created. Running it again is safe: it only adds what is missing.
3. *(Optional, can also be done later in the UI)* Store the Gemini key:

   ```js
   function _key() { setGeminiApiKey('PASTE_KEY'); }
   ```

   Run it, then **delete the function so the key does not remain in the source.**

## 5. Deploy the web app

1. Go to **Deploy → New deployment → Select type: Web app**.
2. **Execute as:** *Me (owner account)*.
3. **Who has access:** *Anyone within <your domain>*. This is required for Google sign-in and keeps the app internal.
4. Click **Deploy** and copy the **Web app URL** (`…/exec`).

> Using *Anyone* (public) also works with password login only, but Google sign-in will not identify users and the app becomes reachable from outside the school. This is not recommended.

## 6. First run

1. Open the web app URL. Because no users exist yet, the **first-run setup** screen appears.
2. Enter the Super Admin's name, e-mail and password (minimum 8 characters, with letters and digits), and tick whether the Super Admin also teaches. The setup screen is refused permanently once any account exists. The school name and address are set afterwards in *Konfigurasi Sistem*.
3. Log in as Super Admin and work through the following:
   1. **Data Induk**: add departments (Bidang), subject panels (Panitia) with their heads, subjects and classes.
   2. **Konfigurasi Akademik**: set the academic year, working days (Terengganu: Sunday–Thursday, the default), PdP periods and required RPH fields.
   3. **Takwim Sekolah** (from the management portal): add public and school holidays, exam weeks and no-PdP days. Each category has a default *RPH diperlukan* value.
   4. **Pengurusan Pengguna**: add staff one by one or via **Import CSV**. Use each person's Google/DELIMa e-mail so Google sign-in works. Assign roles.
   5. **Lantikan Penyemak** *(optional)*: add extra review scopes. Ketua Bidang and Ketua Panitia automatically review their own department or panel.
   6. **Konfigurasi AI**: paste the Gemini API key, then press **Uji Sambungan**.
   7. **Konfigurasi Sistem**: upload the school logo, set the reminder hour, enable weekly backup if wanted, then press **Pasang tugasan** to install the daily reminder and weekly backup triggers.
4. Teachers log in and either upload or enter their timetable (**Jadual Waktu**), then press **Jana RPH dari Jadual** (or an admin generates RPH for everyone under *Jadual Waktu Guru*).

## 7. Updating to a new version

```bash
clasp push
```

Then go to **Deploy → Manage deployments → ✎ Edit → Version: New version → Deploy**. This keeps the same URL. Run `initializeDatabase` once after any update that adds tables or columns. It never removes or overwrites data.

Before every update, create a backup from **Sandaran & Pemulihan → Cipta Sandaran Sekarang**.

## 8. Post-deployment verification

Work through **[docs/TESTING_CHECKLIST.md](docs/TESTING_CHECKLIST.md) → Part B (live verification)**. It covers the features that cannot be tested outside Google's servers: PDF, Excel export, Drive uploads, Gemini, e-mail, triggers, Google sign-in and Calendar sync.

## 9. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| "Pangkalan data belum dikonfigurasi" | `SPREADSHEET_ID` is not set (step 4.1). |
| Google sign-in says the identity cannot be detected | The deployment is not "within domain", the user is outside the domain, or they use a personal Gmail. Use password login, or fix the deployment access. |
| "Akaun … tidak berdaftar" | That e-mail has not been added under *Pengurusan Pengguna*. |
| AI: "Kunci API Gemini belum dikonfigurasi" | Add the key in *Konfigurasi AI*. |
| AI: HTTP 403 or blocked | The Workspace admin blocks external requests, or the key is restricted. Check the key in Google AI Studio. |
| Excel timetable upload fails | The Drive advanced service is not enabled (step 3). CSV still works. |
| "Sistem sibuk" | A lock wait of more than 20 s because of heavy concurrent writes. Retry. |
| Triggers do not run | Reinstall them from *Konfigurasi Sistem → Pasang tugasan*. Because the web app executes as the owner, triggers are always installed under the owner account. Check *Executions* in the Apps Script editor for errors. |
