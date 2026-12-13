# Environment Configuration Guide – SMART eRPH AI

There are three configuration layers:

1. **Script Properties**, for secrets and environment-specific IDs. They are stored by Apps Script, never in code, and never sent to the browser.
2. **System settings**, stored in the `SYSTEM_SETTINGS` sheet and edited in the UI. Every change is validated and audited.
3. **Roles and permissions**, stored in `ROLES` and `PERMISSIONS` and edited in the UI. They are enforced server-side.

## 1. Script Properties

You can view them in **Apps Script editor → Project Settings → Script Properties**.

| Property | Required | Set by | Description |
|---|---|---|---|
| `SPREADSHEET_ID` | Yes, unless the script is bound to the sheet | `setSpreadsheetId(id)` in the editor | The database spreadsheet. |
| `GEMINI_API_KEY` | For AI features | UI: *Super Admin → Konfigurasi AI*, or `setGeminiApiKey(key)` | The Google Gemini API key from Google AI Studio. The UI only ever shows `••••` plus the last 4 characters. |
| `ROOT_FOLDER_ID` | Automatic | `initializeDatabase()` | The Drive root folder `SMART eRPH AI - SM Sains Setiu`. |
| `FOLDER_TIMETABLES`, `FOLDER_MATERIALS`, `FOLDER_SIGNATURES`, `FOLDER_REPORTS`, `FOLDER_BACKUPS`, `FOLDER_LOGOS` | Automatic | First use | IDs of the subfolders. Delete a property to make the system create a fresh folder. |

**Rules**
- Never put the API key in any `.js` or `.html` file, the spreadsheet, or a commit.
- Rotate the key from *Konfigurasi AI* (paste the new key, then save). The rotation is audited as `AI_KEY_UPDATE`, without the key value.
- Restrict the key in Google Cloud Console to the *Generative Language API*.

## 2. Manifest (`src/appsscript.json`)

| Field | Value | Notes |
|---|---|---|
| `timeZone` | `Asia/Kuala_Lumpur` | All server dates, trigger times and timestamps use this timezone. |
| `runtimeVersion` | `V8` | |
| `webapp.executeAs` | `USER_DEPLOYING` | The app owns the data. Users never need sheet access. |
| `webapp.access` | `DOMAIN` | Needed for Google sign-in. Change it only if you understand the impact (see DEPLOYMENT §5). |
| Advanced services | Drive v3 | Used only for Excel timetable conversion. |
| `oauthScopes` | spreadsheets, drive, script.external_request, script.scriptapp, script.send_mail, userinfo.email, calendar | The minimum set used by the code. If you will never use Calendar sync, remove the `calendar` scope. |

## 3. Integrations

| Integration | Default | How to enable | Verify |
|---|---|---|---|
| **Gemini AI** | On, but inactive until a key exists | Add the key in *Konfigurasi AI*. Choose the model (default `gemini-flash-latest`, Google's alias that always points at the current Flash model; press **Senarai model** to see every model your key can use), temperature, maximum output tokens, per-user daily limit, per-feature toggles and system prompt. | Press **Uji Sambungan**. Usage and errors appear in *Log Penggunaan AI*. |
| **E-mail notifications** (MailApp) | Off | *Konfigurasi Sistem → Notifikasi → Hantar e-mel notifikasi = Ya* | Return an RPH for revision and check the teacher's inbox. MailApp has a daily quota (Workspace: about 1,500/day), and the system stops sending when fewer than 5 remain. |
| **Daily RPH reminder** | Setting on, trigger not installed | Set *Jam peringatan harian*, then *Konfigurasi Sistem → Pasang tugasan*. | The trigger list shows `dailyReminderJob`. |
| **Weekly e-mail: incomplete RPH** | Off | Manual: *Pemantauan Guru → E-mel guru belum lengkap RPH* (needs only MailApp consent). Automatic: *E-mel automatik mingguan … = Ya*, choose the day (`0`=Sunday … `6`=Saturday, default `3` Wednesday) and hour (default 16), then *Pasang tugasan*. | The trigger list shows `weeklyIncompleteEmailJob`. Each e-mail sent is recorded in *Jejak Audit* as `RPH_WEEKLY_EMAIL`. |
| **RPT reader (AI)** | On (feature `rpt`) | *Konfigurasi AI → Ciri aktif → Pembaca RPT*. PDF and images go to Gemini. Word (.docx) is first converted with the **Drive advanced service** (already declared). Excel/CSV need no AI. | Upload an RPT in *RPT Saya*; the rows appear for verification. |
| **DSKP** | Empty (no content bundled) | *DSKP Subjek* (menu under *Pengurusan* and *Super Admin → Data Induk*): choose subject + tingkatan, upload Excel/CSV (columns *Tema, Tajuk, Standard Kandungan, Standard Pembelajaran*; blank cells inherit the row above; several SP in one cell on separate lines) or PDF / image / Word (read by Gemini, feature `dskp`, *Pembaca DSKP*). Check the rows, then *Sahkan & Simpan*. Only the Super Admin or the subject's Ketua Panitia / Ketua Bidang can save. | Open an RPH of that subject and form: *Pilih daripada DSKP* shows the Tajuk list. |
| **Teacher self-registration** | On, with approval | *Konfigurasi Sistem → Keselamatan*: `auth.selfRegister` (on/off), `auth.registrationApproval` (admin must approve), `auth.allowedEmailDomains` (e.g. `moe-dl.edu.my`; empty = any domain). | Register from the login page; the account appears under *Pengurusan Pengguna → Pendaftaran Menunggu Kelulusan*. |
| **Weekly backup** | Off | *Sandaran automatik mingguan = Ya*, then *Pasang tugasan*. The job runs Sunday at 02:00 and keeps the newest `backup.retain` copies. | The trigger list shows `weeklyBackupJob`. |
| **Google Calendar sync** | Off | Set `calendar.syncEnabled = Ya` and `calendar.googleCalendarId` (the school calendar's ID, which the owner account must be able to edit). | Add a calendar event and check Google Calendar. Sync failures are logged and never block saving. |
| **School logo** | None | *Konfigurasi Sistem → Muat naik logo* (PNG or JPEG, 2 MB maximum) | The logo appears in the sidebar, reports and PDFs. |

## 4. Academic configuration (UI: *Konfigurasi Akademik*)

- **Working days**: default Sunday–Thursday (`0,1,2,3,4`), as for Terengganu. Other states use `1,2,3,4,5`.
- **School weeks (Minggu 1 … N)**: set *Tarikh mula Minggu 1* (first school day of the session) and *Bilangan minggu persekolahan* (default 43). The card *Minggu Persekolahan* previews every week. A week is skipped (not numbered) only when all its working days fall inside a **Cuti Sekolah** event in the school calendar, so add the term holidays there. Public holidays and exam weeks do not remove a week.
- **Session label**: *Sesi / tahun akademik* may be `2026` or a cross-year session such as `2025/2026`. Teachers use the same label as the RPT *Tahun / sesi* so the RPT matches the RPH of that session.
- **PdP periods**: the time slots offered by the timetable editor and used for grid detection in CSV imports.
- **Grace period**: `rph.deadlineDaysAfter`. An RPH counts as *not submitted* when it is still unsubmitted N days after the lesson date. With 0, the deadline is the end of the lesson day.
- **Required fields**: `rph.requiredFields`, the fields that must be filled before submitting. Fields of the removed "Elemen, Bahan & Pentaksiran" section (materials, strategies, pak21, kbat, emk, assessment, differentiation) are ignored even if still listed.
- **Expected RPH** = active timetable sessions × teaching days. Teaching days are working days minus calendar events whose *RPH diperlukan* = No. This is computed live from the data.

## 5. Review scope rules

These are implemented in `Scope.teacherIds`.

| Who | Can review |
|---|---|
| A role with `scope.all` (Principal, PKs, Super Admin by default) | Every teacher |
| `KETUA_BIDANG` | Teachers in their own department, plus any explicit assignments |
| `KETUA_PANITIA` | Teachers in their own panel, plus any explicit assignments |
| The head user recorded on a department or panel (master data) | That department's or panel's teachers |
| Any user given an assignment in *Lantikan Penyemak* (needs `review.rph`) | The assigned school / department / panel / teacher |
| Anyone | **Never** their own RPH |

`review.rph` allows viewing and commenting. `review.approve` is additionally required to approve or return an RPH.

## 6. Reference tables (generated from `src/Config.js`)

### System settings (SYSTEM_SETTINGS)

| Key | Default | Type | Description |
|---|---|---|---|
| `school.name` | `SM Sains Setiu` | string | Nama sekolah |
| `school.code` | `` | string | Kod sekolah |
| `school.address` | `Setiu, Terengganu Darul Iman` | string | Alamat sekolah |
| `school.logoFileId` | `` | string | ID fail logo (Google Drive) |
| `academic.year` | `2026` | string | Sesi / tahun akademik |
| `academic.workingDays` | `0,1,2,3,4` | string | Hari persekolahan (0=Ahad ... 6=Sabtu). Terengganu: Ahad–Khamis |
| `academic.weekStartDay` | `0` | number | Hari pertama minggu (0=Ahad) |
| `academic.periods` | `[["07:30","08:00"],["08:00","08:30"],["08:30","09:00"],["…` | json | Waktu PdP (mula, tamat) |
| `rph.deadlineDaysAfter` | `0` | number | RPH dikira "tidak dihantar" jika belum dihantar N hari selepas tarikh PdP |
| `rph.requiredFields` | `topic,contentStandard,learningStandard,objectives,success…` | string | Medan wajib sebelum hantar |
| `rph.autoSaveSeconds` | `30` | number | Selang auto-simpan (saat) |
| `rph.allowSubmitFutureDays` | `14` | number | Had hari hadapan RPH boleh dihantar |
| `ai.enabled` | `true` | boolean | Aktifkan ciri AI |
| `ai.model` | `gemini-flash-latest` | string | Model Gemini |
| `ai.temperature` | `0.6` | number | Temperature |
| `ai.maxOutputTokens` | `8192` | number | Had token output |
| `ai.dailyLimitPerUser` | `60` | number | Had permintaan AI sehari bagi setiap pengguna |
| `ai.features` | `{"rph":true,"reflection":true,"quality":true,"chat":true,…` | json | Ciri AI aktif |
| `ai.systemPrompt` | `Anda ialah pembantu pedagogi untuk guru sekolah menengah …` | string | Arahan sistem AI |
| `notifications.emailEnabled` | `false` | boolean | Hantar e-mel notifikasi |
| `notifications.reminderEnabled` | `true` | boolean | Peringatan RPH harian |
| `notifications.reminderHour` | `15` | number | Jam peringatan harian (0–23) |
| `pdf.showSignature` | `true` | boolean | Papar tandatangan penyemak dalam PDF |
| `pdf.footerText` | `Dokumen ini dijana oleh SMART eRPH AI – SM Sains Setiu` | string | Teks kaki PDF |
| `backup.enabled` | `false` | boolean | Sandaran automatik mingguan |
| `backup.retain` | `10` | number | Bilangan sandaran disimpan |
| `security.sessionHours` | `6` | number | Tempoh sesi (jam, maks 6) |
| `security.maxLoginAttempts` | `5` | number | Cubaan log masuk maksimum / 15 minit |
| `calendar.syncEnabled` | `false` | boolean | Segerak takwim ke Google Calendar |
| `calendar.googleCalendarId` | `` | string | ID Google Calendar sekolah |

### Calendar categories

| Code | Label | RPH required by default |
|---|---|---|
| `PUBLIC_HOLIDAY` | Cuti Umum | No (excluded from expected RPH) |
| `SCHOOL_HOLIDAY` | Cuti Sekolah | No (excluded from expected RPH) |
| `REPLACEMENT_HOLIDAY` | Cuti Ganti | No (excluded from expected RPH) |
| `SPECIAL_HOLIDAY` | Cuti Peristiwa / Khas | No (excluded from expected RPH) |
| `EXAM_WEEK` | Minggu Peperiksaan | No (excluded from expected RPH) |
| `NO_PDP` | Hari Tiada PdP | No (excluded from expected RPH) |
| `SCHOOL_ACTIVITY` | Aktiviti Sekolah | Yes |
| `COCURRICULAR` | Aktiviti Kokurikulum | Yes |
| `SPECIAL_SCHEDULE` | Jadual Khas PdP | Yes |

### Default roles and permissions

| Permission | SUPER_ADMIN | PRINCIPAL | PK_PENTADBIRAN | PK_HEM | PK_KOKURIKULUM | KETUA_BIDANG | KETUA_PANITIA | REVIEWER | TEACHER |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `teacher.dashboard` – Papan pemuka guru | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `rph.own` – Urus RPH sendiri (cipta, sunting, hantar, cetak) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `rph.ai` – Guna Pembantu AI | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `timetable.own` – Urus jadual waktu sendiri | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `calendar.view` – Lihat takwim sekolah | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `materials.own` – Urus bahan PdP sendiri | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `reports.own` – Laporan peribadi | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `management.dashboard` – Papan pemuka pengurusan | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| `review.rph` – Semak RPH | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| `review.approve` – Lulus / pulangkan RPH | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| `review.history` – Sejarah semakan | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| `approval.sign` – Tandatangan digital | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| `monitoring.view` – Pemantauan guru/bidang/panitia (mengikut skop) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| `scope.all` – Skop seluruh sekolah | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |  |
| `calendar.manage` – Urus takwim sekolah | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |  |
| `announcements.manage` – Urus pengumuman | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |  |
| `reports.view` – Laporan & analitik sekolah | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |
| `admin.users` – Pengurusan pengguna | ✓ |  |  |  |  |  |  |  |  |
| `admin.roles` – Pengurusan peranan & kebenaran | ✓ |  |  |  |  |  |  |  |  |
| `admin.reviewers` – Lantikan penyemak | ✓ |  |  |  |  |  |  |  |  |
| `admin.timetables` – Urus jadual waktu semua guru | ✓ |  |  |  |  |  |  |  |  |
| `admin.masterdata` – Data induk (bidang, panitia, subjek, kelas) | ✓ |  |  |  |  |  |  |  |  |
| `admin.settings` – Konfigurasi sistem | ✓ |  |  |  |  |  |  |  |  |
| `admin.ai` – Konfigurasi AI | ✓ |  |  |  |  |  |  |  |  |
| `admin.audit` – Jejak audit | ✓ |  |  |  |  |  |  |  |  |
| `admin.database` – Pengurusan pangkalan data | ✓ |  |  |  |  |  |  |  |  |
| `admin.backup` – Sandaran & pemulihan | ✓ |  |  |  |  |  |  |  |  |

| Role ID | Name | Default portal |
|---|---|---|
| `SUPER_ADMIN` | Super Admin | ADMIN |
| `PRINCIPAL` | Pengetua | MANAGEMENT |
| `PK_PENTADBIRAN` | PK Pentadbiran | MANAGEMENT |
| `PK_HEM` | PK HEM | MANAGEMENT |
| `PK_KOKURIKULUM` | PK Kokurikulum | MANAGEMENT |
| `KETUA_BIDANG` | Ketua Bidang | MANAGEMENT |
| `KETUA_PANITIA` | Ketua Panitia | MANAGEMENT |
| `REVIEWER` | Penyemak | MANAGEMENT |
| `TEACHER` | Guru | TEACHER |

## Troubleshooting Gemini (Konfigurasi AI → Uji Sambungan)

When a test fails, the box under the settings shows a Malay explanation followed by Google's own message in `[Google: …]`. Only administrators see the Google text; teachers see the explanation only.

| Message | Cause | Fix |
|---|---|---|
| *Format kunci API tidak sah* | Something other than the key was pasted. | Copy only the key (it starts with `AIza…`) from https://aistudio.google.com/apikey. Surrounding spaces and quotes are removed automatically. |
| *Kunci API Gemini tidak sah* | The key is wrong, was deleted, or belongs to another service. | Create a new key in Google AI Studio and save it. |
| *Generative Language API belum diaktifkan* | The key comes from a Cloud project where the API is off. | Create the key in Google AI Studio, or enable "Generative Language API" in that project. |
| *Kunci API ini disekat oleh sekatan kunci* | The key is restricted to certain websites, IP addresses or APIs. | In Cloud Console → Credentials, set Application restrictions to **None** and allow the Generative Language API. Apps Script calls from Google's servers, not from the school's website. |
| *Model AI "…" tidak tersedia* | The model was retired (for example `gemini-2.5-flash`, shut down December 2026). | The system already retries automatically with `gemini-flash-latest`. Set the Model field to `gemini-flash-latest` (or pick one from **Senarai model**) and press **Simpan**. |
| *Kuota Gemini API … habis* | The free-tier limit per minute or per day was reached. | Wait, or enable billing in AI Studio. |
| *AI kehabisan had token* | The model's "thinking" used up the whole output budget. | Raise **Had token output** (8192 or more). |
| *Apps Script tidak dibenarkan menghubungi Gemini* | The Workspace admin blocks outside connections (UrlFetch). | Ask the Google Workspace admin to allow `generativelanguage.googleapis.com`. |

For more detail, open Apps Script → **Executions**, and the *Log Penggunaan AI* table (failed calls record Google's message there).
