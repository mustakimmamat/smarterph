/**
 * Router.js – every client action, its required permission and its handler.
 *
 *  public: true   → no session needed
 *  perm: string | string[] → caller needs the permission (any of, for arrays). Checked in api().
 *  perm omitted (non-public) → any signed-in user.
 * Services perform additional record-level authorisation (ownership, review scope, workflow state).
 */
var ROUTES_ = null;
/** Built lazily so Apps Script file load order never matters. */
function getRoutes_() {
  if (ROUTES_) return ROUTES_;
  ROUTES_ = {
  /* ---- auth ---- */
  'auth.bootstrap': { public: true, handler: function () {
    var needs = Auth.needsSetup();
    return { needsSetup: needs, googleEmail: Auth.googleIdentity(), schoolName: needs ? APP.SCHOOL : Settings.get('school.name'), appName: APP.NAME, version: APP.VERSION };
  } },
  'auth.setup': { public: true, handler: function (p) { return Auth.setup(p); } },
  'auth.login': { public: true, handler: function (p) { return Auth.login(p); } },
  'auth.google': { public: true, handler: function () { return Auth.loginWithGoogle(); } },
  'auth.registerOptions': { public: true, handler: function () { return Auth.registerOptions(); } },
  'auth.register': { public: true, handler: function (p) { return Auth.register(p); } },
  'auth.session': { handler: Auth.session },
  'auth.logout': { handler: Auth.logout },
  'auth.changePassword': { handler: Auth.changePassword },
  'profile.update': { handler: Users.updateProfile },
  'profile.uploadSignature': { perm: 'approval.sign', handler: function (p, ctx) { return Files.uploadSignature(p, ctx); } },
  'profile.signature': { perm: 'approval.sign', handler: function (p, ctx) { return Files.signatureDataUri(ctx.user.userId); } },
  'school.logo': { handler: function () { return Files.logoDataUri(); } },

  /* ---- master data & users ---- */
  'master.all': { handler: MasterData.all },
  'master.save': { perm: 'admin.masterdata', handler: MasterData.save },
  'master.remove': { perm: 'admin.masterdata', handler: MasterData.remove },
  'users.list': { perm: ['admin.users', 'admin.reviewers', 'admin.masterdata'], handler: Users.list },
  'users.save': { perm: 'admin.users', handler: Users.save },
  'users.setStatus': { perm: 'admin.users', handler: Users.setStatus },
  'users.resetPassword': { perm: 'admin.users', handler: Users.resetPassword },
  'users.import': { perm: 'admin.users', handler: Users.importCsv },
  'users.teacherOptions': { perm: ['monitoring.view', 'review.rph', 'admin.timetables', 'admin.users', 'reports.view'], handler: Users.teacherOptions },
  'roles.list': { perm: ['admin.roles', 'admin.users'], handler: Users.roles },
  'roles.savePermissions': { perm: 'admin.roles', handler: Users.saveRolePermissions },
  'reviewers.list': { perm: 'admin.reviewers', handler: Users.assignments },
  'reviewers.save': { perm: 'admin.reviewers', handler: Users.saveAssignment },
  'reviewers.remove': { perm: 'admin.reviewers', handler: Users.removeAssignment },

  /* ---- dashboards ---- */
  'dashboard.teacher': { perm: 'teacher.dashboard', handler: function (p, ctx) { return Dashboard.teacher(p, ctx); } },
  'dashboard.management': { perm: 'management.dashboard', handler: function (p, ctx) { return Dashboard.management(p, ctx); } },

  /* ---- RPH ---- */
  'rph.list': { perm: 'rph.own', handler: function (p, ctx) { return RPH.list(p, ctx); } },
  'rph.get': { perm: ['rph.own', 'review.rph'], handler: function (p, ctx) { return RPH.get(p, ctx); } },
  'rph.save': { perm: 'rph.own', handler: function (p, ctx) { return RPH.save(p, ctx); } },
  'rph.submit': { perm: 'rph.own', handler: function (p, ctx) { return RPH.submit(p, ctx); } },
  'rph.delete': { perm: 'rph.own', handler: function (p, ctx) { return RPH.remove(p, ctx); } },
  'rph.deleteMany': { perm: 'rph.own', handler: function (p, ctx) { return RPH.removeMany(p, ctx); } },
  'rph.submitMany': { perm: 'rph.own', handler: function (p, ctx) { return RPH.submitMany(p, ctx); } },
  'rph.withdraw': { perm: 'rph.own', handler: function (p, ctx) { return RPH.withdraw(p, ctx); } },
  'rph.day': { perm: 'rph.own', handler: function (p, ctx) { return RPH.day(p, ctx); } },
  'rph.saveMany': { perm: 'rph.own', handler: function (p, ctx) { return RPH.saveMany(p, ctx); } },
  'rph.dayHtml': { perm: ['rph.own', 'review.rph'], handler: function (p, ctx) { return Reports.rphDayHtml(p, ctx); } },
  'rph.dayPdf': { perm: ['rph.own', 'review.rph'], handler: function (p, ctx) { return Reports.rphDayPdf(p, ctx); } },
  'rph.duplicate': { perm: 'rph.own', handler: function (p, ctx) { return RPH.duplicate(p, ctx); } },
  'rph.versions': { perm: ['rph.own', 'review.rph'], handler: function (p, ctx) { return RPH.versions(p, ctx); } },
  'rph.restoreVersion': { perm: 'rph.own', handler: function (p, ctx) { return RPH.restoreVersion(p, ctx); } },
  'rph.generate': { perm: 'rph.own', handler: function (p, ctx) { return Scheduler.generateForTeacher(p, ctx); } },
  'rph.saveReflection': { perm: 'rph.own', handler: function (p, ctx) { return RPH.saveReflection(p, ctx); } },
  'rph.pdf': { perm: ['rph.own', 'review.rph'], handler: function (p, ctx) { return Reports.rphPdf(p, ctx); } },
  'rph.printHtml': { perm: ['rph.own', 'review.rph'], handler: function (p, ctx) { return Reports.rphPrintHtml(p, ctx); } },

  /* ---- timetable ---- */
  'timetable.get': { perm: ['timetable.own', 'admin.timetables'], handler: function (p, ctx) { return Timetable.get(p, ctx); } },
  'timetable.saveSession': { perm: ['timetable.own', 'admin.timetables'], handler: function (p, ctx) { return Timetable.saveSession(p, ctx); } },
  'timetable.deleteSession': { perm: ['timetable.own', 'admin.timetables'], handler: function (p, ctx) { return Timetable.deleteSession(p, ctx); } },
  'timetable.upload': { perm: ['timetable.own', 'admin.timetables'], handler: function (p, ctx) { return Timetable.upload(p, ctx); } },
  'timetable.saveExtracted': { perm: ['timetable.own', 'admin.timetables'], handler: function (p, ctx) { return Timetable.saveExtracted(p, ctx); } },
  'timetable.overview': { perm: 'admin.timetables', handler: function (p, ctx) { return Timetable.overview(p, ctx); } },

  /* ---- calendar ---- */
  'calendar.list': { perm: 'calendar.view', handler: function (p, ctx) { return Calendar.list(p, ctx); } },
  'calendar.save': { perm: 'calendar.manage', handler: function (p, ctx) { return Calendar.save(p, ctx); } },
  'calendar.remove': { perm: 'calendar.manage', handler: function (p, ctx) { return Calendar.remove(p, ctx); } },

  /* ---- review ---- */
  'review.queue': { perm: 'review.rph', handler: function (p, ctx) { return Review.queue(p, ctx); } },
  'review.start': { perm: 'review.rph', handler: function (p, ctx) { return Review.start(p, ctx); } },
  'review.approve': { perm: 'review.approve', handler: function (p, ctx) { return Review.approve(p, ctx); } },
  'review.return': { perm: 'review.approve', handler: function (p, ctx) { return Review.returnForRevision(p, ctx); } },
  'review.comment': { perm: 'review.rph', handler: function (p, ctx) { return Review.comment(p, ctx); } },
  'review.history': { perm: ['review.history', 'rph.own'], handler: function (p, ctx) { return Review.history(p, ctx); } },
  'review.weekQueue': { perm: 'review.rph', handler: function (p, ctx) { return Review.weekQueue(p, ctx); } },
  'review.week': { perm: ['review.rph', 'rph.own'], handler: function (p, ctx) { return Review.week(p, ctx); } },
  'review.decideWeek': { perm: 'review.approve', handler: function (p, ctx) { return Review.decideWeek(p, ctx); } },
  'review.bulkApprove': { perm: 'review.approve', handler: function (p, ctx) { return Review.bulkApprove(p, ctx); } },

  /* ---- school weeks & RPT ---- */
  'academic.weeks': { handler: function () { return Weeks.api(); } },
  'dskp.list': { perm: ['admin.masterdata', 'review.rph'], handler: function (p, ctx) { return DSKP.list(p, ctx); } },
  'dskp.get': { perm: ['admin.masterdata', 'review.rph'], handler: function (p, ctx) { return DSKP.get(p, ctx); } },
  'dskp.upload': { perm: ['admin.masterdata', 'review.rph'], handler: function (p, ctx) { return DSKP.upload(p, ctx); } },
  'dskp.save': { perm: ['admin.masterdata', 'review.rph'], handler: function (p, ctx) { return DSKP.save(p, ctx); } },
  'dskp.remove': { perm: ['admin.masterdata', 'review.rph'], handler: function (p, ctx) { return DSKP.remove(p, ctx); } },
  'dskp.options': { perm: 'rph.own', handler: function (p, ctx) { return DSKP.options(p, ctx); } },
  'rpt.list': { perm: 'rph.own', handler: function (p, ctx) { return RPT.list(p, ctx); } },
  'rpt.get': { perm: 'rph.own', handler: function (p, ctx) { return RPT.get(p, ctx); } },
  'rpt.upload': { perm: 'rph.own', handler: function (p, ctx) { return RPT.upload(p, ctx); } },
  'rpt.save': { perm: 'rph.own', handler: function (p, ctx) { return RPT.save(p, ctx); } },
  'rpt.remove': { perm: 'rph.own', handler: function (p, ctx) { return RPT.remove(p, ctx); } },
  'rpt.suggest': { perm: 'rph.own', handler: function (p, ctx) { return RPT.suggest(p, ctx); } },

  /* ---- monitoring & reports ---- */
  'monitoring.teachers': { perm: 'monitoring.view', handler: function (p, ctx) { return Monitoring.teachers(p, ctx); } },
  'monitoring.incompletePreview': { perm: 'monitoring.view', handler: function (p, ctx) { return Notify.weeklyIncomplete(Object.assign({}, p, { dryRun: true }), ctx); } },
  'monitoring.emailIncomplete': { perm: 'monitoring.view', handler: function (p, ctx) { return Notify.weeklyIncomplete(Object.assign({}, p, { dryRun: false }), ctx); } },
  'monitoring.groups': { perm: 'monitoring.view', handler: function (p, ctx) { return Monitoring.groups(p, ctx); } },
  'reports.my': { perm: 'reports.own', handler: function (p, ctx) { return Reports.my(p, ctx); } },
  'reports.generate': { perm: 'reports.view', handler: function (p, ctx) { return Reports.generate(p, ctx); } },
  'reports.exportPdf': { perm: ['reports.view', 'reports.own'], handler: function (p, ctx) { return Reports.exportPdf(p, ctx); } },
  'reports.exportXlsx': { perm: ['reports.view', 'reports.own'], handler: function (p, ctx) { return Reports.exportXlsx(p, ctx); } },

  /* ---- announcements & notifications ---- */
  'announcements.list': { handler: function (p, ctx) { return Announcements.list(p, ctx); } },
  'announcements.save': { perm: 'announcements.manage', handler: function (p, ctx) { return Announcements.save(p, ctx); } },
  'announcements.remove': { perm: 'announcements.manage', handler: function (p, ctx) { return Announcements.remove(p, ctx); } },
  'notifications.list': { handler: function (p, ctx) { return Notify.list(p, ctx); } },
  'notifications.markRead': { handler: function (p, ctx) { return Notify.markRead(p, ctx); } },
  'notifications.markAllRead': { handler: function (p, ctx) { return Notify.markAllRead(p, ctx); } },

  /* ---- teaching materials ---- */
  'materials.list': { perm: 'materials.own', handler: function (p, ctx) { return Materials.list(p, ctx); } },
  'materials.save': { perm: 'materials.own', handler: function (p, ctx) { return Materials.save(p, ctx); } },
  'materials.remove': { perm: 'materials.own', handler: function (p, ctx) { return Materials.remove(p, ctx); } },
  'materials.download': { perm: ['materials.own', 'review.rph'], handler: function (p, ctx) { return Materials.download(p, ctx); } },

  /* ---- AI ---- */
  'ai.status': { handler: function (p, ctx) { return AI.status(p, ctx); } },
  'ai.generateRph': { perm: 'rph.ai', handler: function (p, ctx) { return AI.generateRph(p, ctx); } },
  'ai.generateDay': { perm: 'rph.ai', handler: function (p, ctx) { return AI.generateDay(p, ctx); } },
  'ai.reflection': { perm: 'rph.ai', handler: function (p, ctx) { return AI.reflection(p, ctx); } },
  'ai.quality': { perm: ['rph.ai', 'review.rph'], handler: function (p, ctx) { return AI.quality(p, ctx); } },
  'ai.chat': { perm: 'rph.ai', handler: function (p, ctx) { return AI.chat(p, ctx); } },
  'ai.config': { perm: 'admin.ai', handler: function (p, ctx) { return AI.config(p, ctx); } },
  'ai.saveConfig': { perm: 'admin.ai', handler: function (p, ctx) { return AI.saveConfig(p, ctx); } },
  'ai.test': { perm: 'admin.ai', handler: function (p, ctx) { return AI.testConnection(p, ctx); } },
  'ai.models': { perm: 'admin.ai', handler: function (p, ctx) { return AI.listModels(p, ctx); } },
  'ai.logs': { perm: 'admin.ai', handler: function (p, ctx) { return AI.logs(p, ctx); } },

  /* ---- administration ---- */
  'settings.list': { perm: 'admin.settings', handler: function (p, ctx) { return Settings.list(p, ctx); } },
  'settings.save': { perm: ['admin.settings', 'calendar.manage'], handler: function (p, ctx) { return Admin.saveSettings(p, ctx); } },
  'settings.uploadLogo': { perm: 'admin.settings', handler: function (p, ctx) { return Files.uploadLogo(p, ctx); } },
  'audit.list': { perm: 'admin.audit', handler: function (p, ctx) { return Audit.list(p, ctx); } },
  'db.stats': { perm: 'admin.database', handler: function (p, ctx) { return Admin.dbStats(p, ctx); } },
  'db.init': { perm: 'admin.database', handler: function (p, ctx) { return Admin.initDatabase(p, ctx); } },
  'db.integrity': { perm: 'admin.database', handler: function (p, ctx) { return DB.integrityCheck(); } },
  'backup.list': { perm: 'admin.backup', handler: function (p, ctx) { return Backup.list(p, ctx); } },
  'backup.create': { perm: 'admin.backup', handler: function (p, ctx) { return Backup.create(p, ctx); } },
  'backup.restore': { perm: 'admin.backup', handler: function (p, ctx) { return Backup.restore(p, ctx); } },
  'triggers.status': { perm: ['admin.backup', 'admin.settings'], handler: function (p, ctx) { return Admin.triggerStatus(p, ctx); } },
  'triggers.install': { perm: ['admin.backup', 'admin.settings'], handler: function (p, ctx) { return Admin.installTriggers(p, ctx); } }
  };
  return ROUTES_;
}

/**
 * Dispatches one request. Always returns {ok, data} or {ok:false, error:{code,message}}.
 * Unexpected errors are logged server-side and returned as a generic message (no stack traces).
 */
function routeRequest_(req) {
  var started = Date.now();
  var action = req && req.action;
  try {
    var route = Object.prototype.hasOwnProperty.call(getRoutes_(), action) ? getRoutes_()[action] : null;
    if (!route) throw new AppError('Tindakan tidak dikenali.', 'UNKNOWN_ACTION');
    autoUpgradeSchema_();
    var ctx = null;
    if (!route.public) {
      ctx = Auth.resolve(req.token);
      if (route.perm) Auth.assert(ctx, route.perm);
    }
    var payload = req.payload && typeof req.payload === 'object' ? req.payload : {};
    var data = route.handler(payload, ctx);
    return { ok: true, data: data === undefined ? null : data, ms: Date.now() - started };
  } catch (e) {
    if (e instanceof AppError || e.name === 'AppError') {
      return { ok: false, error: { code: e.code, message: e.message, details: e.details || null } };
    }
    console.error('[' + action + '] ' + (e && e.stack ? e.stack : e));
    return { ok: false, error: { code: 'SERVER_ERROR', message: 'Ralat pelayan berlaku. Sila cuba lagi atau hubungi pentadbir sistem.' } };
  }
}

/**
 * After a new version adds tables/columns (e.g. RPT_DOCUMENTS), creates them automatically on the first
 * request instead of failing with "Helaian … tiada". Runs once per schema change (signature in Script
 * Properties, checked through the script cache). Never removes or rewrites data.
 */
function autoUpgradeSchema_() {
  try {
    var sig = Object.keys(SCHEMA).map(function (t) { return t + ':' + SCHEMA[t].columns.map(function (c) { return c.name; }).join(','); }).join(';');
    var h = 5381; for (var i = 0; i < sig.length; i++) h = ((h * 33) ^ sig.charCodeAt(i)) >>> 0;
    var key = 'SCHEMA_SIG', want = String(h);
    var cache = CacheService.getScriptCache();
    if (cache.get(key) === want) return;
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty(key) !== want) {
      try { DB.count('USERS'); } catch (e) { return; } // not set up yet – first-run setup creates the schema
      DB.withLock(function () { DB.ensureSchema(); });
      props.setProperty(key, want);
    }
    cache.put(key, want, 21600);
  } catch (e) { console.error('autoUpgradeSchema_: ' + e.message); }
}
