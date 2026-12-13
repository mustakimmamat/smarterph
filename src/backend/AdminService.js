/**
 * AdminService.js – system administration: settings, database management, triggers, backup & recovery.
 */
var Admin = {
  /** Settings save. Users with only calendar.manage may change academic.* keys (academic configuration). */
  saveSettings: function (p, ctx) {
    var values = p.values || {};
    if (!Auth.can(ctx, 'admin.settings')) {
      var bad = Object.keys(values).filter(function (k) { return k.indexOf('academic.') !== 0; });
      if (bad.length) throw new AppError('Anda hanya boleh mengubah konfigurasi akademik.', 'FORBIDDEN');
    }
    if (values['ai.enabled'] !== undefined || Object.keys(values).some(function (k) { return k.indexOf('ai.') === 0; })) Auth.assert(ctx, 'admin.ai');
    var res = Settings.update({ values: values }, ctx);
    if (['notifications.reminderHour', 'notifications.weeklyEmailDay', 'notifications.weeklyEmailHour'].some(function (k) { return values[k] !== undefined; })) { try { Admin.installTriggers({}, ctx, true); } catch (e) { /* triggers optional */ } }
    return res;
  },

  dbStats: function () {
    var props = PropertiesService.getScriptProperties();
    var ss = DB.spreadsheet();
    return { spreadsheetId: ss.getId(), spreadsheetUrl: ss.getUrl ? ss.getUrl() : '', tables: DB.stats(),
      driveRootConfigured: !!props.getProperty(PROP.ROOT_FOLDER_ID), geminiConfigured: !!props.getProperty(PROP.GEMINI_API_KEY) };
  },

  initDatabase: function (p, ctx) {
    var r = initializeDatabase();
    Audit.log(ctx, 'DB_INIT', 'DATABASE', '', r);
    return r;
  },

  triggerStatus: function () {
    return ScriptApp.getProjectTriggers().map(function (t) { return { handler: t.getHandlerFunction(), id: t.getUniqueId() }; });
  },

  /** (Re)installs time-driven triggers for reminders and weekly backup. */
  installTriggers: function (p, ctx, silent) {
    var handlers = ['dailyReminderJob', 'weeklyBackupJob', 'weeklyIncompleteEmailJob'];
    ScriptApp.getProjectTriggers().forEach(function (t) { if (handlers.indexOf(t.getHandlerFunction()) > -1) ScriptApp.deleteTrigger(t); });
    var hour = Utils.int(Settings.get('notifications.reminderHour'), 0, 23);
    ScriptApp.newTrigger('dailyReminderJob').timeBased().everyDays(1).atHour(hour === null ? 15 : hour).inTimezone(APP.TZ).create();
    ScriptApp.newTrigger('weeklyBackupJob').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(2).inTimezone(APP.TZ).create();
    var WD = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
    var day = Utils.int(Settings.get('notifications.weeklyEmailDay'), 0, 6);
    var eHour = Utils.int(Settings.get('notifications.weeklyEmailHour'), 0, 23);
    ScriptApp.newTrigger('weeklyIncompleteEmailJob').timeBased().onWeekDay(ScriptApp.WeekDay[WD[day === null ? 3 : day]])
      .atHour(eHour === null ? 16 : eHour).inTimezone(APP.TZ).create();
    if (!silent) Audit.log(ctx, 'TRIGGERS_INSTALL', 'SYSTEM', '', { reminderHour: hour });
    return Admin.triggerStatus();
  }
};

/**
 * Backup – full copies of the database spreadsheet in Drive (Backups folder).
 * Restore never touches AUDIT_LOGS or RPH_REVIEWS (append-only history is preserved),
 * and always takes a safety backup first.
 */
var Backup = {
  PROTECTED: ['AUDIT_LOGS', 'RPH_REVIEWS'],

  create: function (p, ctx) {
    var ss = DB.spreadsheet();
    var name = 'Sandaran eRPH ' + Utilities.formatDate(new Date(), APP.TZ, 'yyyy-MM-dd HHmm') + (p && p.note ? ' – ' + Utils.clean(p.note, 60) : '');
    var copy = DriveApp.getFileById(ss.getId()).makeCopy(name, Files.folder('Backups'));
    Backup.prune_();
    Audit.log(ctx, 'BACKUP_CREATE', 'DATABASE', copy.getId(), { name: name });
    return { fileId: copy.getId(), name: name };
  },

  list: function () {
    var it = Files.folder('Backups').getFiles();
    var out = [];
    while (it.hasNext()) {
      var f = it.next();
      out.push({ fileId: f.getId(), name: f.getName(), createdAt: Utils.toDateTimeStr(f.getDateCreated()), url: f.getUrl() });
    }
    out.sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
    return { backups: out, retain: Settings.get('backup.retain'), autoEnabled: Settings.get('backup.enabled'), protectedTables: Backup.PROTECTED };
  },

  prune_: function () {
    var keep = Utils.int(Settings.get('backup.retain'), 1, 100) || 10;
    var list = Backup.list().backups;
    list.slice(keep).forEach(function (b) { Files.trash(b.fileId); });
  },

  /**
   * Restores selected tables from a backup.
   * @param p {fileId, tables?: string[], confirm: 'PULIH'}
   */
  restore: function (p, ctx) {
    if (p.confirm !== 'PULIH') throw new AppError('Taip PULIH untuk mengesahkan pemulihan.', 'VALIDATION');
    var isBackup = Backup.list().backups.some(function (b) { return b.fileId === p.fileId; });
    if (!isBackup) throw new AppError('Fail sandaran tidak sah.', 'VALIDATION');
    var tables = (p.tables && p.tables.length ? p.tables : Object.keys(SCHEMA)).filter(function (t) { return SCHEMA[t] && Backup.PROTECTED.indexOf(t) === -1; });
    var safety = Backup.create({ note: 'Sebelum pemulihan' }, ctx);
    var src = SpreadsheetApp.openById(p.fileId);
    var restored = {};
    DB.withLock(function () {
      tables.forEach(function (name) {
        var sh = src.getSheetByName(name);
        if (!sh || sh.getLastRow() < 1) return;
        var vals = sh.getDataRange().getValues();
        var headers = vals[0].map(String);
        var objs = vals.slice(1).filter(function (r) { return r.some(function (c) { return c !== '' && c !== null; }); }).map(function (r) {
          var o = {}; headers.forEach(function (h, i) { if (h) o[h] = r[i]; }); return o;
        });
        restored[name] = DB.replaceAll(name, objs);
      });
    });
    Settings.invalidate();
    Auth.invalidatePermissions();
    Audit.log(ctx, 'BACKUP_RESTORE', 'DATABASE', p.fileId, { tables: restored, safetyBackup: safety.fileId });
    return { restored: restored, safetyBackup: safety };
  }
};
