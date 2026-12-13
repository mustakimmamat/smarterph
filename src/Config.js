/**
 * Config.js – global constants, database schema, roles and default permissions.
 * SMART eRPH AI – SM Sains Setiu
 */

var APP = {
  NAME: 'SMART eRPH AI',
  SCHOOL: 'SM Sains Setiu',
  VERSION: '1.0.0',
  TZ: 'Asia/Kuala_Lumpur',
  LOCALE: 'ms-MY',
  MAX_UPLOAD_BYTES: 10 * 1024 * 1024,
  MAX_TEXT: 5000,
  MAX_GENERATE_DAYS: 120,
  ROOT_FOLDER_NAME: 'SMART eRPH AI - SM Sains Setiu'
};

/** Script Property keys (never sent to the client). */
var PROP = {
  SPREADSHEET_ID: 'SPREADSHEET_ID',
  GEMINI_API_KEY: 'GEMINI_API_KEY',
  ROOT_FOLDER_ID: 'ROOT_FOLDER_ID',
  FOLDER_PREFIX: 'FOLDER_'
};

var DAYS_MS = ['Ahad', 'Isnin', 'Selasa', 'Rabu', 'Khamis', 'Jumaat', 'Sabtu'];

/** RPH workflow statuses. PENDING = slot generated from timetable, not yet filled. */
var RPH_STATUS = {
  PENDING: 'PENDING',
  DRAFT: 'DRAFT',
  SUBMITTED: 'SUBMITTED',
  UNDER_REVIEW: 'UNDER_REVIEW',
  APPROVED: 'APPROVED',
  REVISION_REQUIRED: 'REVISION_REQUIRED'
};
/** Statuses that count as "submitted" for compliance. */
var RPH_SUBMITTED_SET = ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REVISION_REQUIRED'];
/** Statuses in which the teacher may edit the RPH. */
var RPH_EDITABLE_SET = ['PENDING', 'DRAFT', 'REVISION_REQUIRED'];

var CALENDAR_CATEGORIES = {
  PUBLIC_HOLIDAY: { label: 'Cuti Umum', rphRequired: false },
  SCHOOL_HOLIDAY: { label: 'Cuti Sekolah', rphRequired: false },
  REPLACEMENT_HOLIDAY: { label: 'Cuti Ganti', rphRequired: false },
  SPECIAL_HOLIDAY: { label: 'Cuti Peristiwa / Khas', rphRequired: false },
  EXAM_WEEK: { label: 'Minggu Peperiksaan', rphRequired: false },
  NO_PDP: { label: 'Hari Tiada PdP', rphRequired: false },
  SCHOOL_ACTIVITY: { label: 'Aktiviti Sekolah', rphRequired: true },
  COCURRICULAR: { label: 'Aktiviti Kokurikulum', rphRequired: true },
  SPECIAL_SCHEDULE: { label: 'Jadual Khas PdP', rphRequired: true }
};

/* ------------------------------------------------------------------ */
/* Permissions                                                         */
/* ------------------------------------------------------------------ */

var PERMISSION_CATALOG = {
  'teacher.dashboard': 'Papan pemuka guru',
  'rph.own': 'Urus RPH sendiri (cipta, sunting, hantar, cetak)',
  'rph.ai': 'Guna Pembantu AI',
  'timetable.own': 'Urus jadual waktu sendiri',
  'calendar.view': 'Lihat takwim sekolah',
  'materials.own': 'Urus bahan PdP sendiri',
  'reports.own': 'Laporan peribadi',
  'management.dashboard': 'Papan pemuka pengurusan',
  'review.rph': 'Semak RPH',
  'review.approve': 'Lulus / pulangkan RPH',
  'review.history': 'Sejarah semakan',
  'approval.sign': 'Tandatangan digital',
  'monitoring.view': 'Pemantauan guru/bidang/panitia (mengikut skop)',
  'scope.all': 'Skop seluruh sekolah',
  'calendar.manage': 'Urus takwim sekolah',
  'announcements.manage': 'Urus pengumuman',
  'reports.view': 'Laporan & analitik sekolah',
  'admin.users': 'Pengurusan pengguna',
  'admin.roles': 'Pengurusan peranan & kebenaran',
  'admin.reviewers': 'Lantikan penyemak',
  'admin.timetables': 'Urus jadual waktu semua guru',
  'admin.masterdata': 'Data induk (bidang, panitia, subjek, kelas)',
  'admin.settings': 'Konfigurasi sistem',
  'admin.ai': 'Konfigurasi AI',
  'admin.audit': 'Jejak audit',
  'admin.database': 'Pengurusan pangkalan data',
  'admin.backup': 'Sandaran & pemulihan'
};

var BASE_TEACHER_PERMS = ['teacher.dashboard', 'rph.own', 'rph.ai', 'timetable.own', 'calendar.view', 'materials.own', 'reports.own'];
var REVIEW_PERMS = ['management.dashboard', 'review.rph', 'review.approve', 'review.history', 'approval.sign', 'monitoring.view', 'reports.view'];
var LEADER_PERMS = REVIEW_PERMS.concat(['scope.all', 'calendar.manage', 'announcements.manage']);

var DEFAULT_ROLES = [
  { roleId: 'SUPER_ADMIN', name: 'Super Admin', portal: 'ADMIN', level: 100, perms: ['*'] },
  { roleId: 'PRINCIPAL', name: 'Pengetua', portal: 'MANAGEMENT', level: 90, perms: BASE_TEACHER_PERMS.concat(LEADER_PERMS) },
  { roleId: 'PK_PENTADBIRAN', name: 'PK Pentadbiran', portal: 'MANAGEMENT', level: 80, perms: BASE_TEACHER_PERMS.concat(LEADER_PERMS) },
  { roleId: 'PK_HEM', name: 'PK HEM', portal: 'MANAGEMENT', level: 80, perms: BASE_TEACHER_PERMS.concat(LEADER_PERMS) },
  { roleId: 'PK_KOKURIKULUM', name: 'PK Kokurikulum', portal: 'MANAGEMENT', level: 80, perms: BASE_TEACHER_PERMS.concat(LEADER_PERMS) },
  { roleId: 'KETUA_BIDANG', name: 'Ketua Bidang', portal: 'MANAGEMENT', level: 60, perms: BASE_TEACHER_PERMS.concat(REVIEW_PERMS) },
  { roleId: 'KETUA_PANITIA', name: 'Ketua Panitia', portal: 'MANAGEMENT', level: 50, perms: BASE_TEACHER_PERMS.concat(REVIEW_PERMS) },
  { roleId: 'REVIEWER', name: 'Penyemak', portal: 'MANAGEMENT', level: 40, perms: BASE_TEACHER_PERMS.concat(REVIEW_PERMS) },
  { roleId: 'TEACHER', name: 'Guru', portal: 'TEACHER', level: 10, perms: BASE_TEACHER_PERMS }
];

/* ------------------------------------------------------------------ */
/* System settings defaults                                            */
/* ------------------------------------------------------------------ */

var DEFAULT_SETTINGS = [
  ['school.name', 'SM Sains Setiu', 'string', 'school', 'Nama sekolah'],
  ['school.code', '', 'string', 'school', 'Kod sekolah'],
  ['school.address', 'Setiu, Terengganu Darul Iman', 'string', 'school', 'Alamat sekolah'],
  ['school.logoFileId', '', 'string', 'school', 'ID fail logo (Google Drive)'],
  ['academic.year', String(new Date().getFullYear()), 'string', 'academic', 'Sesi / tahun akademik'],
  ['academic.workingDays', '0,1,2,3,4', 'string', 'academic', 'Hari persekolahan (0=Ahad ... 6=Sabtu). Terengganu: Ahad–Khamis'],
  ['academic.weekStartDay', '0', 'number', 'academic', 'Hari pertama minggu (0=Ahad)'],
  ['academic.week1Start', '', 'string', 'academic', 'Tarikh mula Minggu 1 sesi persekolahan (YYYY-MM-DD)'],
  ['academic.totalWeeks', '43', 'number', 'academic', 'Bilangan minggu persekolahan dalam sesi'],
  ['academic.periods', JSON.stringify([
    ['07:30', '08:00'], ['08:00', '08:30'], ['08:30', '09:00'], ['09:00', '09:30'], ['09:30', '10:00'],
    ['10:20', '10:50'], ['10:50', '11:20'], ['11:20', '11:50'], ['11:50', '12:20'], ['12:20', '12:50'],
    ['12:50', '13:20'], ['13:20', '13:50'], ['14:00', '14:30'], ['14:30', '15:00']
  ]), 'json', 'academic', 'Waktu PdP (mula, tamat)'],
  ['rph.deadlineDaysAfter', '0', 'number', 'rph', 'RPH dikira "tidak dihantar" jika belum dihantar N hari selepas tarikh PdP'],
  ['rph.requiredFields', 'topic,contentStandard,learningStandard,objectives,activities', 'string', 'rph', 'Medan wajib sebelum hantar'],
  ['rph.autoSaveSeconds', '30', 'number', 'rph', 'Selang auto-simpan (saat)'],
  ['rph.allowSubmitFutureDays', '14', 'number', 'rph', 'Had hari hadapan RPH boleh dihantar'],
  ['ai.enabled', 'true', 'boolean', 'ai', 'Aktifkan ciri AI'],
  ['ai.model', 'gemini-flash-latest', 'string', 'ai', 'Model Gemini'],
  ['ai.temperature', '0.6', 'number', 'ai', 'Temperature'],
  ['ai.maxOutputTokens', '8192', 'number', 'ai', 'Had token output'],
  ['ai.dailyLimitPerUser', '60', 'number', 'ai', 'Had permintaan AI sehari bagi setiap pengguna'],
  ['ai.features', JSON.stringify({ rph: true, reflection: true, quality: true, chat: true, timetable: true, rpt: true, dskp: true }), 'json', 'ai', 'Ciri AI aktif'],
  ['ai.systemPrompt', 'Anda ialah pembantu pedagogi untuk guru sekolah menengah di Malaysia (KSSM). Gunakan Bahasa Melayu Malaysia yang standard, profesional dan ringkas. Patuhi DSKP KSSM, elemen PAK21, KBAT dan EMK. Jangan reka fakta, data murid atau peristiwa yang tidak diberikan.', 'string', 'ai', 'Arahan sistem AI'],
  ['notifications.emailEnabled', 'false', 'boolean', 'notifications', 'Hantar e-mel notifikasi'],
  ['notifications.reminderEnabled', 'true', 'boolean', 'notifications', 'Peringatan RPH harian'],
  ['notifications.reminderHour', '15', 'number', 'notifications', 'Jam peringatan harian (0–23)'],
  ['notifications.weeklyEmailEnabled', 'false', 'boolean', 'notifications', 'E-mel automatik mingguan kepada guru yang belum lengkap RPH (pencetus masa)'],
  ['notifications.weeklyEmailDay', '3', 'number', 'notifications', 'Hari e-mel mingguan RPH belum lengkap (0=Ahad … 6=Sabtu)'],
  ['notifications.weeklyEmailHour', '16', 'number', 'notifications', 'Jam e-mel mingguan RPH belum lengkap (0–23)'],
  ['pdf.showSignature', 'true', 'boolean', 'pdf', 'Papar tandatangan penyemak dalam PDF'],
  ['pdf.footerText', 'Dokumen ini dijana oleh SMART eRPH AI – SM Sains Setiu', 'string', 'pdf', 'Teks kaki PDF'],
  ['backup.enabled', 'false', 'boolean', 'backup', 'Sandaran automatik mingguan'],
  ['backup.retain', '10', 'number', 'backup', 'Bilangan sandaran disimpan'],
  ['security.sessionHours', '6', 'number', 'security', 'Tempoh sesi (jam, maks 6)'],
  ['security.maxLoginAttempts', '5', 'number', 'security', 'Cubaan log masuk maksimum / 15 minit'],
  ['auth.selfRegister', 'true', 'boolean', 'security', 'Benarkan guru mendaftar akaun sendiri'],
  ['auth.registrationApproval', 'true', 'boolean', 'security', 'Akaun daftar sendiri perlu diluluskan pentadbir sebelum boleh log masuk'],
  ['auth.allowedEmailDomains', '', 'string', 'security', 'Domain e-mel dibenarkan untuk pendaftaran (cth: moe-dl.edu.my; kosong = semua)'],
  ['calendar.syncEnabled', 'false', 'boolean', 'integrations', 'Segerak takwim ke Google Calendar'],
  ['calendar.googleCalendarId', '', 'string', 'integrations', 'ID Google Calendar sekolah']
];

/* ------------------------------------------------------------------ */
/* Database schema                                                     */
/* type: id | string | text | number | boolean | date | time | datetime | json | csv */
/* ------------------------------------------------------------------ */

function col_(name, type, opts) {
  var c = { name: name, type: type || 'string' };
  if (opts) for (var k in opts) c[k] = opts[k];
  return c;
}
var R_ = { required: true };
var TS_ = [col_('createdAt', 'datetime'), col_('updatedAt', 'datetime')];

var SCHEMA = {
  USERS: { pk: 'userId', prefix: 'USR', unique: ['email'], columns: [
    col_('userId', 'id'), col_('email', 'string', R_), col_('name', 'string', R_),
    col_('roleId', 'string', { required: true, fk: 'ROLES' }), col_('passwordHash'), col_('passwordSalt'),
    col_('status', 'string', { default: 'ACTIVE', enum: ['ACTIVE', 'INACTIVE', 'PENDING'] }), col_('phone'),
    col_('signatureFileId'), col_('lastLoginAt', 'datetime'), col_('createdBy')].concat(TS_) },
  ROLES: { pk: 'roleId', columns: [
    col_('roleId', 'id'), col_('name', 'string', R_), col_('description', 'text'),
    col_('portal', 'string', { enum: ['TEACHER', 'MANAGEMENT', 'ADMIN'] }), col_('level', 'number'),
    col_('isSystem', 'boolean')].concat(TS_) },
  PERMISSIONS: { pk: 'permissionId', prefix: 'PRM', columns: [
    col_('permissionId', 'id'), col_('roleId', 'string', { required: true, fk: 'ROLES' }),
    col_('permissionKey', 'string', R_), col_('createdAt', 'datetime')] },
  TEACHERS: { pk: 'teacherId', prefix: 'TCH', unique: ['userId'], columns: [
    col_('teacherId', 'id'), col_('userId', 'string', { required: true, fk: 'USERS' }), col_('staffNo'),
    col_('departmentId', 'string', { fk: 'DEPARTMENTS' }), col_('panelId', 'string', { fk: 'SUBJECT_PANELS' }),
    col_('position'), col_('subjectIds', 'csv'), col_('isActive', 'boolean', { default: true })].concat(TS_) },
  DEPARTMENTS: { pk: 'departmentId', prefix: 'DEP', unique: ['code'], columns: [
    col_('departmentId', 'id'), col_('code', 'string', R_), col_('name', 'string', R_),
    col_('headUserId', 'string', { fk: 'USERS' }), col_('status', 'string', { default: 'ACTIVE' })].concat(TS_) },
  SUBJECT_PANELS: { pk: 'panelId', prefix: 'PNL', unique: ['code'], columns: [
    col_('panelId', 'id'), col_('code', 'string', R_), col_('name', 'string', R_),
    col_('departmentId', 'string', { fk: 'DEPARTMENTS' }), col_('headUserId', 'string', { fk: 'USERS' }),
    col_('status', 'string', { default: 'ACTIVE' })].concat(TS_) },
  SUBJECTS: { pk: 'subjectId', prefix: 'SUB', unique: ['code'], columns: [
    col_('subjectId', 'id'), col_('code', 'string', R_), col_('name', 'string', R_),
    col_('panelId', 'string', { fk: 'SUBJECT_PANELS' }), col_('levels', 'csv'),
    col_('status', 'string', { default: 'ACTIVE' })].concat(TS_) },
  CLASSES: { pk: 'classId', prefix: 'CLS', unique: ['name'], columns: [
    col_('classId', 'id'), col_('name', 'string', R_), col_('form', 'number'), col_('year', 'string'),
    col_('studentCount', 'number'), col_('homeroomTeacherId', 'string', { fk: 'TEACHERS' }),
    col_('status', 'string', { default: 'ACTIVE' })].concat(TS_) },
  TIMETABLES: { pk: 'timetableId', prefix: 'TT', columns: [
    col_('timetableId', 'id'), col_('teacherId', 'string', { required: true, fk: 'TEACHERS' }), col_('title'),
    col_('effectiveFrom', 'date'), col_('effectiveTo', 'date'),
    col_('sourceType', 'string', { default: 'MANUAL' }), col_('sourceFileId'),
    col_('status', 'string', { default: 'ACTIVE' }), col_('createdBy')].concat(TS_) },
  TIMETABLE_SESSIONS: { pk: 'sessionId', prefix: 'SES', columns: [
    col_('sessionId', 'id'), col_('timetableId', 'string', { fk: 'TIMETABLES' }),
    col_('teacherId', 'string', { required: true, fk: 'TEACHERS' }), col_('dayOfWeek', 'number', R_),
    col_('startTime', 'time', R_), col_('endTime', 'time', R_),
    col_('subjectId', 'string', { required: true, fk: 'SUBJECTS' }), col_('classId', 'string', { required: true, fk: 'CLASSES' }),
    col_('room'), col_('status', 'string', { default: 'ACTIVE' })].concat(TS_) },
  RPH_RECORDS: { pk: 'rphId', prefix: 'RPH', columns: [
    col_('rphId', 'id'), col_('teacherId', 'string', { required: true, fk: 'TEACHERS' }),
    col_('sessionId', 'string', { fk: 'TIMETABLE_SESSIONS' }), col_('slotKey'),
    col_('date', 'date', R_), col_('day'), col_('startTime', 'time'), col_('endTime', 'time'),
    col_('subjectId', 'string', { fk: 'SUBJECTS' }), col_('classId', 'string', { fk: 'CLASSES' }),
    col_('topic', 'text'), col_('contentStandard', 'text'), col_('learningStandard', 'text'),
    col_('objectives', 'text'), col_('successCriteria', 'text'), col_('setInduction', 'text'),
    col_('activities', 'text'), col_('closure', 'text'), col_('materials', 'text'), col_('strategies', 'text'),
    col_('pak21', 'text'), col_('kbat', 'text'), col_('emk', 'text'), col_('assessment', 'text'),
    col_('differentiation', 'text'), col_('reflection', 'text'), col_('studentsTotal', 'number'),
    col_('studentsAchieved', 'number'), col_('studentsNotAchieved', 'number'), col_('followUp', 'text'),
    col_('status', 'string', { default: 'DRAFT' }), col_('submittedAt', 'datetime'),
    col_('reviewerId', 'string', { fk: 'USERS' }), col_('reviewerName'), col_('reviewedAt', 'datetime'),
    col_('reviewComments', 'text'), col_('signatureFileId'), col_('versionNo', 'number', { default: 0 }),
    col_('aiAssisted', 'boolean', { default: false }), col_('createdBy'), col_('updatedBy')].concat(TS_) },
  RPH_VERSIONS: { pk: 'versionId', prefix: 'VER', columns: [
    col_('versionId', 'id'), col_('rphId', 'string', { required: true, fk: 'RPH_RECORDS' }),
    col_('versionNo', 'number'), col_('snapshot', 'json'), col_('changeNote'), col_('createdBy'),
    col_('createdAt', 'datetime')] },
  RPH_REVIEWS: { pk: 'reviewId', prefix: 'REV', appendOnly: true, columns: [
    col_('reviewId', 'id'), col_('rphId', 'string', { required: true, fk: 'RPH_RECORDS' }),
    col_('teacherId', 'string', { fk: 'TEACHERS' }), col_('reviewerId', 'string', { fk: 'USERS' }),
    col_('reviewerName'), col_('action', 'string', R_), col_('fromStatus'), col_('toStatus'),
    col_('comments', 'text'), col_('signatureFileId'), col_('rphVersionNo', 'number'), col_('createdAt', 'datetime')] },
  RPH_REFLECTIONS: { pk: 'reflectionId', prefix: 'RFL', columns: [
    col_('reflectionId', 'id'), col_('rphId', 'string', { required: true, fk: 'RPH_RECORDS' }),
    col_('teacherId', 'string', { fk: 'TEACHERS' }), col_('inputNotes', 'text'), col_('studentsTotal', 'number'),
    col_('studentsAchieved', 'number'), col_('generatedText', 'text'), col_('finalText', 'text'),
    col_('aiAssisted', 'boolean'), col_('warnings', 'text'), col_('createdAt', 'datetime')] },
  SCHOOL_CALENDAR: { pk: 'eventId', prefix: 'CAL', columns: [
    col_('eventId', 'id'), col_('title', 'string', R_), col_('startDate', 'date', R_), col_('endDate', 'date', R_),
    col_('category', 'string', R_), col_('description', 'text'), col_('rphRequired', 'boolean', { default: false }),
    col_('googleEventId'), col_('createdBy')].concat(TS_) },
  NOTIFICATIONS: { pk: 'notificationId', prefix: 'NTF', columns: [
    col_('notificationId', 'id'), col_('userId', 'string', { required: true, fk: 'USERS' }), col_('type'),
    col_('title', 'string', R_), col_('message', 'text'), col_('link'), col_('isRead', 'boolean', { default: false }),
    col_('createdAt', 'datetime'), col_('readAt', 'datetime')] },
  ANNOUNCEMENTS: { pk: 'announcementId', prefix: 'ANN', columns: [
    col_('announcementId', 'id'), col_('title', 'string', R_), col_('content', 'text', R_),
    col_('priority', 'string', { default: 'NORMAL' }), col_('targetRoles', 'csv'),
    col_('status', 'string', { default: 'PUBLISHED' }), col_('publishedAt', 'datetime'), col_('expiresAt', 'date'),
    col_('createdBy')].concat(TS_) },
  RPT_DOCUMENTS: { pk: 'rptId', prefix: 'RPT', columns: [
    col_('rptId', 'id'), col_('teacherId', 'string', { required: true, fk: 'TEACHERS' }),
    col_('subjectId', 'string', { required: true, fk: 'SUBJECTS' }), col_('form', 'number', R_), col_('year', 'string', R_),
    col_('title'), col_('fileId'), col_('fileName'), col_('sourceType'), col_('entryCount', 'number'), col_('createdBy')].concat(TS_) },
  RPT_ENTRIES: { pk: 'entryId', prefix: 'RPE', columns: [
    col_('entryId', 'id'), col_('rptId', 'string', { required: true, fk: 'RPT_DOCUMENTS' }),
    col_('weekFrom', 'number', R_), col_('weekTo', 'number', R_), col_('theme', 'text'), col_('topic', 'text'),
    col_('contentStandard', 'text'), col_('learningStandard', 'text'), col_('notes', 'text'), col_('createdAt', 'datetime')] },
  DSKP_SETS: { pk: 'setId', prefix: 'DSK', columns: [
    col_('setId', 'id'), col_('subjectId', 'string', { required: true, fk: 'SUBJECTS' }), col_('form', 'number', R_),
    col_('title'), col_('fileId'), col_('fileName'), col_('sourceType'), col_('itemCount', 'number'), col_('updatedBy')].concat(TS_) },
  DSKP_ITEMS: { pk: 'itemId', prefix: 'DSI', columns: [
    col_('itemId', 'id'), col_('setId', 'string', { required: true, fk: 'DSKP_SETS' }), col_('theme', 'text'), col_('topic', 'text'),
    col_('contentStandard', 'text', R_), col_('learningStandard', 'text'), col_('seq', 'number'), col_('createdAt', 'datetime')] },
  TEACHING_MATERIALS: { pk: 'materialId', prefix: 'MAT', columns: [
    col_('materialId', 'id'), col_('teacherId', 'string', { required: true, fk: 'TEACHERS' }),
    col_('title', 'string', R_), col_('description', 'text'), col_('subjectId', 'string', { fk: 'SUBJECTS' }),
    col_('classId', 'string', { fk: 'CLASSES' }), col_('rphId', 'string', { fk: 'RPH_RECORDS' }),
    col_('fileId'), col_('fileName'), col_('mimeType'), col_('fileSize', 'number'), col_('link')].concat(TS_) },
  AI_GENERATION_LOGS: { pk: 'logId', prefix: 'AIL', columns: [
    col_('logId', 'id'), col_('userId', 'string', { fk: 'USERS' }), col_('feature'), col_('model'),
    col_('status'), col_('promptTokens', 'number'), col_('outputTokens', 'number'), col_('totalTokens', 'number'),
    col_('latencyMs', 'number'), col_('attempts', 'number'), col_('errorMessage'), col_('createdAt', 'datetime')] },
  AUDIT_LOGS: { pk: 'logId', prefix: 'AUD', appendOnly: true, columns: [
    col_('logId', 'id'), col_('timestamp', 'datetime'), col_('userId'), col_('userEmail'), col_('action', 'string', R_),
    col_('targetType'), col_('targetId'), col_('details', 'json')] },
  SYSTEM_SETTINGS: { pk: 'settingKey', columns: [
    col_('settingKey', 'id'), col_('value', 'text'), col_('type'), col_('category'), col_('description'),
    col_('updatedBy'), col_('updatedAt', 'datetime')] },
  REVIEWER_ASSIGNMENTS: { pk: 'assignmentId', prefix: 'RVA', columns: [
    col_('assignmentId', 'id'), col_('reviewerUserId', 'string', { required: true, fk: 'USERS' }),
    col_('scopeType', 'string', { required: true, enum: ['TEACHER', 'DEPARTMENT', 'PANEL', 'ALL'] }),
    col_('scopeId'), col_('status', 'string', { default: 'ACTIVE' }), col_('createdBy'), col_('createdAt', 'datetime')] }
};

/** RPH fields editable by the teacher, with max lengths. */
var RPH_EDITABLE_FIELDS = {
  topic: 300, contentStandard: 2000, learningStandard: 2000, objectives: 2000,
  setInduction: 3000, activities: 6000, closure: 3000, reflection: 3000, followUp: 2000
};
/**
 * Fields of the former "Elemen, Bahan & Pentaksiran" section, and "Kriteria Kejayaan" (successCriteria).
 * They are no longer part of the RPH
 * template (not shown, edited, printed, generated or required). The sheet columns are kept so data in
 * older records is not destroyed.
 */
var RPH_RETIRED_FIELDS = ['materials', 'strategies', 'pak21', 'kbat', 'emk', 'assessment', 'differentiation', 'successCriteria'];

var RPH_FIELD_LABELS = {
  topic: 'Tajuk', contentStandard: 'Standard Kandungan', learningStandard: 'Standard Pembelajaran',
  objectives: 'Objektif Pembelajaran', successCriteria: 'Kriteria Kejayaan', setInduction: 'Set Induksi',
  activities: 'Aktiviti PdP', closure: 'Penutup', materials: 'Bahan Bantu Mengajar (BBM)',
  strategies: 'Strategi PdP', pak21: 'Elemen PAK21', kbat: 'Elemen KBAT', emk: 'Elemen Merentas Kurikulum (EMK)',
  assessment: 'Kaedah Pentaksiran', differentiation: 'Pembelajaran Terbeza', reflection: 'Refleksi',
  followUp: 'Tindakan Susulan', studentsTotal: 'Bilangan Murid', studentsAchieved: 'Murid Menguasai Objektif',
  studentsNotAchieved: 'Murid Belum Menguasai'
};
