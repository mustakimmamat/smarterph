# Database Design – SMART eRPH AI

Google Sheets is the database. It sits behind `DatabaseService.js` (`DB`), and no other module touches `SpreadsheetApp` directly.

## Conventions

| Aspect | Rule |
|---|---|
| One table = one sheet | The sheet name equals the table name. Row 1 holds the headers, and columns are looked up **by header name**, not position, so they can be reordered safely. |
| Primary keys | `PREFIX-` + 14 upper-case hex characters from a random UUID, generated in `Utils.uid` (e.g. `RPH-3F9A0C…`). They are never reused. |
| Types | `id`, `string`, `text`, `number`, `boolean`, `date` (`YYYY-MM-DD`), `time` (`HH:mm`), `datetime` (`YYYY-MM-DD HH:mm:ss`, Asia/Kuala_Lumpur), `json`, `csv`. All sheets are formatted as plain text (`@`) so Sheets never auto-converts dates or numbers. |
| Display | Dates are shown to users as DD/MM/YYYY and times in 24-hour format. They are stored as ISO strings so they sort correctly. |
| Formula injection | Any string starting with `= + - @` is stored with a leading `'`. |
| Concurrency | Every write runs inside `DB.withLock` (script lock, 20 s). Tables are re-read inside the lock, so validation (duplicates, workflow state) runs against fresh data. |
| Batch I/O | Each table is read with one `getValues()` and memoised for the execution. Multi-row writes use a single `setValues()`. |
| Foreign keys | Declared in the schema, checked by the services before writing, and audited by **Pangkalan Data → Semak Integriti** (`DB.integrityCheck`). |
| Unique keys | Enforced by `DB.insert/update` (table-level `unique`). Some are composite logical keys, e.g. RPH `slotKey`. |
| Append-only | `RPH_REVIEWS` and `AUDIT_LOGS` cannot be updated or deleted through `DB`. Backup restore never overwrites them. |
| Schema changes | `initializeDatabase()` / `DB.ensureSchema()` only **adds** missing sheets and columns. It never deletes or overwrites data. |
| Indexing | Sheets has no indexes. `DB` builds in-memory `byId` maps per execution, and services index by FK with `Utils.indexBy/groupBy`. Hot read paths (settings, permissions, sessions, logo) are cached in `CacheService`. |

## RPH slot key

An *expected RPH slot* = an active timetable session × a teaching day. Teaching days are working days minus calendar events whose `rphRequired=false`.
`slotKey = teacherId|date|startTime|classId`. It is unique per RPH record, which is what prevents duplicate RPH generation.

## Capacity guidance

| Table | Typical yearly volume (60 teachers, ~25 periods/week) | Notes |
|---|---|---|
| RPH_RECORDS | ~45,000 rows | Each sheet must stay under the 10M-cell spreadsheet limit. Archive past years into a separate spreadsheet at year end (Backup → copy). |
| RPH_VERSIONS | Throttled: at most one autosave version every 15 minutes per RPH | Prune old years after archiving. |
| AUDIT_LOGS | Grows continuously | Archive yearly. Never edit. |

## Tables

### USERS

PK: `userId` • unique: `email` (ID prefix `USR`)

| Column | Type | Constraints |
|---|---|---|
| userId | id | PK |
| email | string | required |
| name | string | required |
| roleId | string | required; FK → ROLES |
| passwordHash | string |  |
| passwordSalt | string |  |
| status | string | enum: ACTIVE, INACTIVE; default: "ACTIVE" |
| phone | string |  |
| signatureFileId | string |  |
| lastLoginAt | datetime |  |
| createdBy | string |  |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### ROLES

PK: `roleId`

| Column | Type | Constraints |
|---|---|---|
| roleId | id | PK |
| name | string | required |
| description | text |  |
| portal | string | enum: TEACHER, MANAGEMENT, ADMIN |
| level | number |  |
| isSystem | boolean |  |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### PERMISSIONS

PK: `permissionId` (ID prefix `PRM`)

| Column | Type | Constraints |
|---|---|---|
| permissionId | id | PK |
| roleId | string | required; FK → ROLES |
| permissionKey | string | required |
| createdAt | datetime |  |

### TEACHERS

PK: `teacherId` • unique: `userId` (ID prefix `TCH`)

| Column | Type | Constraints |
|---|---|---|
| teacherId | id | PK |
| userId | string | required; FK → USERS |
| staffNo | string |  |
| departmentId | string | FK → DEPARTMENTS |
| panelId | string | FK → SUBJECT_PANELS |
| position | string |  |
| subjectIds | csv |  |
| isActive | boolean | default: true |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### DEPARTMENTS

PK: `departmentId` • unique: `code` (ID prefix `DEP`)

| Column | Type | Constraints |
|---|---|---|
| departmentId | id | PK |
| code | string | required |
| name | string | required |
| headUserId | string | FK → USERS |
| status | string | default: "ACTIVE" |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### SUBJECT_PANELS

PK: `panelId` • unique: `code` (ID prefix `PNL`)

| Column | Type | Constraints |
|---|---|---|
| panelId | id | PK |
| code | string | required |
| name | string | required |
| departmentId | string | FK → DEPARTMENTS |
| headUserId | string | FK → USERS |
| status | string | default: "ACTIVE" |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### SUBJECTS

PK: `subjectId` • unique: `code` (ID prefix `SUB`)

| Column | Type | Constraints |
|---|---|---|
| subjectId | id | PK |
| code | string | required |
| name | string | required |
| panelId | string | FK → SUBJECT_PANELS |
| levels | csv |  |
| status | string | default: "ACTIVE" |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### CLASSES

PK: `classId` • unique: `name` (ID prefix `CLS`)

| Column | Type | Constraints |
|---|---|---|
| classId | id | PK |
| name | string | required |
| form | number |  |
| year | string |  |
| studentCount | number |  |
| homeroomTeacherId | string | FK → TEACHERS |
| status | string | default: "ACTIVE" |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### TIMETABLES

PK: `timetableId` (ID prefix `TT`)

| Column | Type | Constraints |
|---|---|---|
| timetableId | id | PK |
| teacherId | string | required; FK → TEACHERS |
| title | string |  |
| effectiveFrom | date |  |
| effectiveTo | date |  |
| sourceType | string | default: "MANUAL" |
| sourceFileId | string |  |
| status | string | default: "ACTIVE" |
| createdBy | string |  |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### TIMETABLE_SESSIONS

PK: `sessionId` (ID prefix `SES`)

| Column | Type | Constraints |
|---|---|---|
| sessionId | id | PK |
| timetableId | string | FK → TIMETABLES |
| teacherId | string | required; FK → TEACHERS |
| dayOfWeek | number | required |
| startTime | time | required |
| endTime | time | required |
| subjectId | string | required; FK → SUBJECTS |
| classId | string | required; FK → CLASSES |
| room | string |  |
| status | string | default: "ACTIVE" |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### RPH_RECORDS

PK: `rphId` (ID prefix `RPH`)

| Column | Type | Constraints |
|---|---|---|
| rphId | id | PK |
| teacherId | string | required; FK → TEACHERS |
| sessionId | string | FK → TIMETABLE_SESSIONS |
| slotKey | string |  |
| date | date | required |
| day | string |  |
| startTime | time |  |
| endTime | time |  |
| subjectId | string | FK → SUBJECTS |
| classId | string | FK → CLASSES |
| topic | text |  |
| contentStandard | text |  |
| learningStandard | text |  |
| objectives | text |  |
| successCriteria | text | Retired from the template (kept for older records) |
| setInduction | text |  |
| activities | text |  |
| closure | text |  |
| materials | text | Retired from the template (kept for older records) |
| strategies | text | Retired from the template (kept for older records) |
| pak21 | text | Retired from the template (kept for older records) |
| kbat | text | Retired from the template (kept for older records) |
| emk | text | Retired from the template (kept for older records) |
| assessment | text | Retired from the template (kept for older records) |
| differentiation | text | Retired from the template (kept for older records) |
| reflection | text |  |
| studentsTotal | number |  |
| studentsAchieved | number |  |
| studentsNotAchieved | number |  |
| followUp | text |  |
| status | string | default: "DRAFT" |
| submittedAt | datetime |  |
| reviewerId | string | FK → USERS |
| reviewerName | string |  |
| reviewedAt | datetime |  |
| reviewComments | text |  |
| signatureFileId | string |  |
| versionNo | number | default: 0 |
| aiAssisted | boolean | default: false |
| createdBy | string |  |
| updatedBy | string |  |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### RPH_VERSIONS

PK: `versionId` (ID prefix `VER`)

| Column | Type | Constraints |
|---|---|---|
| versionId | id | PK |
| rphId | string | required; FK → RPH_RECORDS |
| versionNo | number |  |
| snapshot | json |  |
| changeNote | string |  |
| createdBy | string |  |
| createdAt | datetime |  |

### RPH_REVIEWS

PK: `reviewId` (ID prefix `REV`) • **append-only** (no update/delete)

| Column | Type | Constraints |
|---|---|---|
| reviewId | id | PK |
| rphId | string | required; FK → RPH_RECORDS |
| teacherId | string | FK → TEACHERS |
| reviewerId | string | FK → USERS |
| reviewerName | string |  |
| action | string | required |
| fromStatus | string |  |
| toStatus | string |  |
| comments | text |  |
| signatureFileId | string |  |
| rphVersionNo | number |  |
| createdAt | datetime |  |

### RPH_REFLECTIONS

PK: `reflectionId` (ID prefix `RFL`)

| Column | Type | Constraints |
|---|---|---|
| reflectionId | id | PK |
| rphId | string | required; FK → RPH_RECORDS |
| teacherId | string | FK → TEACHERS |
| inputNotes | text |  |
| studentsTotal | number |  |
| studentsAchieved | number |  |
| generatedText | text |  |
| finalText | text |  |
| aiAssisted | boolean |  |
| warnings | text |  |
| createdAt | datetime |  |

### SCHOOL_CALENDAR

PK: `eventId` (ID prefix `CAL`)

| Column | Type | Constraints |
|---|---|---|
| eventId | id | PK |
| title | string | required |
| startDate | date | required |
| endDate | date | required |
| category | string | required |
| description | text |  |
| rphRequired | boolean | default: false |
| googleEventId | string |  |
| createdBy | string |  |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### NOTIFICATIONS

PK: `notificationId` (ID prefix `NTF`)

| Column | Type | Constraints |
|---|---|---|
| notificationId | id | PK |
| userId | string | required; FK → USERS |
| type | string |  |
| title | string | required |
| message | text |  |
| link | string |  |
| isRead | boolean | default: false |
| createdAt | datetime |  |
| readAt | datetime |  |

### ANNOUNCEMENTS

PK: `announcementId` (ID prefix `ANN`)

| Column | Type | Constraints |
|---|---|---|
| announcementId | id | PK |
| title | string | required |
| content | text | required |
| priority | string | default: "NORMAL" |
| targetRoles | csv |  |
| status | string | default: "PUBLISHED" |
| publishedAt | datetime |  |
| expiresAt | date |  |
| createdBy | string |  |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### TEACHING_MATERIALS

PK: `materialId` (ID prefix `MAT`)

| Column | Type | Constraints |
|---|---|---|
| materialId | id | PK |
| teacherId | string | required; FK → TEACHERS |
| title | string | required |
| description | text |  |
| subjectId | string | FK → SUBJECTS |
| classId | string | FK → CLASSES |
| rphId | string | FK → RPH_RECORDS |
| fileId | string |  |
| fileName | string |  |
| mimeType | string |  |
| fileSize | number |  |
| link | string |  |
| createdAt | datetime |  |
| updatedAt | datetime |  |

### AI_GENERATION_LOGS

PK: `logId` (ID prefix `AIL`)

| Column | Type | Constraints |
|---|---|---|
| logId | id | PK |
| userId | string | FK → USERS |
| feature | string |  |
| model | string |  |
| status | string |  |
| promptTokens | number |  |
| outputTokens | number |  |
| totalTokens | number |  |
| latencyMs | number |  |
| attempts | number |  |
| errorMessage | string |  |
| createdAt | datetime |  |

### AUDIT_LOGS

PK: `logId` (ID prefix `AUD`) • **append-only** (no update/delete)

| Column | Type | Constraints |
|---|---|---|
| logId | id | PK |
| timestamp | datetime |  |
| userId | string |  |
| userEmail | string |  |
| action | string | required |
| targetType | string |  |
| targetId | string |  |
| details | json |  |

### SYSTEM_SETTINGS

PK: `settingKey`

| Column | Type | Constraints |
|---|---|---|
| settingKey | id | PK |
| value | text |  |
| type | string |  |
| category | string |  |
| description | string |  |
| updatedBy | string |  |
| updatedAt | datetime |  |

### REVIEWER_ASSIGNMENTS

PK: `assignmentId` (ID prefix `RVA`)

| Column | Type | Constraints |
|---|---|---|
| assignmentId | id | PK |
| reviewerUserId | string | required; FK → USERS |
| scopeType | string | required; enum: TEACHER, DEPARTMENT, PANEL, ALL |
| scopeId | string |  |
| status | string | default: "ACTIVE" |
| createdBy | string |  |
| createdAt | datetime |  |

### DSKP_SETS

One DSKP per subject + form (tingkatan). Saving again for the same subject/form replaces its rows. Managed by the Super Admin (`admin.masterdata`) or the subject's Ketua Panitia / Ketua Bidang.

| Column | Type | Notes |
|---|---|---|
| setId | id | prefix `DSK` |
| subjectId | string | required, FK → SUBJECTS |
| form | number | required, 1–6 |
| title | string |  |
| fileId / fileName / sourceType | string | Original upload in the Drive folder `DSKP` (CSV, XLSX, PDF, IMAGE, DOCX) |
| itemCount | number | number of Standard Pembelajaran |
| updatedBy | string | userId |
| createdAt / updatedAt | datetime |  |

### DSKP_ITEMS

One row per Standard Pembelajaran; feeds the Tajuk / SK / SP dropdowns in the RPH editor.

| Column | Type | Notes |
|---|---|---|
| itemId | id | prefix `DSI` |
| setId | string | required, FK → DSKP_SETS |
| theme | text | Tema / Bidang |
| topic | text | Tajuk / Unit |
| contentStandard | text | required |
| learningStandard | text |  |
| seq | number | original order |
| createdAt | datetime |  |
