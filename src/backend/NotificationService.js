/**
 * NotificationService.js – in-app notifications, optional e-mail, daily reminders, announcements.
 */
var Notify = {
  /** Sends one notification. Never throws (notifications must not break business actions). */
  send: function (userId, type, title, message, link) {
    return Notify.sendMany([userId], type, title, message, link);
  },

  sendMany: function (userIds, type, title, message, link) {
    try {
      var ids = (userIds || []).filter(function (v, i, a) { return v && a.indexOf(v) === i; });
      if (!ids.length) return 0;
      var now = Utils.now();
      DB.withLock(function () {
        DB.insertMany('NOTIFICATIONS', ids.map(function (id) {
          return { userId: id, type: type, title: Utils.clean(title, 200), message: Utils.clean(message, 1000), link: link || '', isRead: false, createdAt: now };
        }));
      });
      if (Settings.get('notifications.emailEnabled')) Notify.email_(ids, title, message);
      return ids.length;
    } catch (e) {
      console.error('Notify failed: ' + e.message);
      return 0;
    }
  },

  /** Optional e-mail delivery (MailApp quota: 100/day consumer, 1500/day Workspace). */
  email_: function (userIds, title, message) {
    try {
      var users = Utils.indexBy(DB.all('USERS'), 'userId');
      var school = Settings.get('school.name');
      userIds.forEach(function (id) {
        var u = users[id];
        if (!u || u.status !== 'ACTIVE' || !Utils.isEmail(u.email)) return;
        if (MailApp.getRemainingDailyQuota() < 5) return;
        MailApp.sendEmail({ to: u.email, subject: '[' + APP.NAME + '] ' + title,
          htmlBody: '<p>' + Utils.nl2br(message) + '</p><p style="color:#64748b;font-size:12px">' + Utils.escapeHtml(school) + ' – ' + APP.NAME + '</p>' });
      });
    } catch (e) { console.error('Email failed: ' + e.message); }
  },

  /** Web-app URL (for links in e-mails); empty when not deployed. */
  appLink_: function () {
    try { var url = ScriptApp.getService().getUrl(); return url ? '\n\nPautan sistem: ' + url : ''; } catch (e) { return ''; }
  },

  /**
   * Sends e-mail directly to addresses (independent of notifications.emailEnabled).
   * @return {{sent:number, failed:Array}} – never throws.
   */
  emailTo_: function (emails, subject, text, htmlBody) {
    var out = { sent: 0, failed: [] };
    (emails || []).forEach(function (to) {
      try {
        if (!Utils.isEmail(to)) { out.failed.push({ email: to, reason: 'E-mel tidak sah' }); return; }
        if (MailApp.getRemainingDailyQuota() < 1) { out.failed.push({ email: to, reason: 'Kuota e-mel harian habis' }); return; }
        MailApp.sendEmail({ to: to, subject: '[' + APP.NAME + '] ' + subject, body: text,
          htmlBody: htmlBody || ('<p>' + Utils.nl2br(text) + '</p><p style="color:#64748b;font-size:12px">' + Utils.escapeHtml(Settings.get('school.name')) + ' – ' + APP.NAME + '</p>') });
        out.sent++;
      } catch (e) { out.failed.push({ email: to, reason: String(e.message || e) }); }
    });
    return out;
  },

  /**
   * Teachers whose RPH for the current week (or the week of p.date) are not complete, and – unless
   * p.dryRun – e-mails each of them the list of outstanding classes.
   * "Not complete" = no RPH yet, still pending/draft, or returned for revision.
   * ctx = null when run by the time-driven job (all active teachers); otherwise limited to the caller's scope.
   * p.teacherIds (optional) restricts sending to the selected teachers.
   */
  weeklyIncomplete: function (p, ctx) {
    p = p || {};
    var date = Utils.isDate(p.date) ? p.date : Utils.today();
    var week = Utils.weekRange(date, Settings.get('academic.weekStartDay'));
    var scope = ctx ? Scope.teacherIds(ctx, { includeSelf: false }) : DB.all('TEACHERS', function (t) { return t.isActive !== false; }).map(function (t) { return t.teacherId; });
    var teachers = Utils.indexBy(DB.all('TEACHERS'), 'teacherId');
    var users = Utils.indexBy(DB.all('USERS'), 'userId');
    var classes = Utils.indexBy(DB.all('CLASSES'), 'classId');
    var subjects = Utils.indexBy(DB.all('SUBJECTS'), 'subjectId');
    var LABEL = { NONE: 'Belum dicipta', PENDING: 'Belum diisi', DRAFT: 'Draf (belum dihantar)', REVISION_REQUIRED: 'Dipulangkan untuk pembetulan' };
    var lastSent = {};
    DB.all('AUDIT_LOGS', function (a) { return a.action === 'RPH_WEEKLY_EMAIL' && a.details && a.details.weekFrom === week.from; }).forEach(function (a) {
      if (!lastSent[a.targetId] || a.timestamp > lastSent[a.targetId]) lastSent[a.targetId] = a.timestamp;
    });
    var slotMap = scope.length ? Compliance.slotsForTeachers(scope, week.from, week.to) : {};
    var rows = [];
    scope.forEach(function (tid) {
      var t = teachers[tid], u = t && users[t.userId];
      if (!u || u.status !== 'ACTIVE') return;
      var slots = slotMap[tid] || [];
      var open = slots.filter(function (x) { return LABEL[x.status]; });
      if (!open.length) return;
      rows.push({ teacherId: tid, userId: u.userId, name: u.name, email: u.email, hasEmail: Utils.isEmail(u.email),
        expected: slots.length, done: slots.length - open.length, outstanding: open.length,
        revision: open.filter(function (x) { return x.status === 'REVISION_REQUIRED'; }).length,
        lastEmailedAt: lastSent[tid] || '',
        items: open.map(function (x) {
          return { date: x.date, day: x.day, startTime: x.startTime, endTime: x.endTime, status: x.status, statusLabel: LABEL[x.status],
            className: classes[x.classId] ? classes[x.classId].name : '', subjectName: subjects[x.subjectId] ? subjects[x.subjectId].name : '' };
        }) });
    });
    rows.sort(function (a, b) { return b.outstanding - a.outstanding || a.name.localeCompare(b.name); });
    var result = { week: week, rows: rows, quota: null, sent: 0, failed: [], dryRun: !!p.dryRun };
    try { result.quota = MailApp.getRemainingDailyQuota(); } catch (e) { result.quota = null; }
    if (p.dryRun) return result;

    var pick = Array.isArray(p.teacherIds) && p.teacherIds.length ? p.teacherIds : null;
    var targets = rows.filter(function (r) { return !pick || pick.indexOf(r.teacherId) > -1; });
    if (ctx && !targets.length) throw new AppError('Tiada guru dipilih untuk dihantar e-mel.', 'VALIDATION');
    var school = Settings.get('school.name');
    var range = Utils.displayDate(week.from) + ' – ' + Utils.displayDate(week.to);
    var link = Notify.appLink_();
    targets.forEach(function (r) {
      var lines = r.items.map(function (i) { return '• ' + i.day + ' ' + Utils.displayDate(i.date) + ', ' + i.startTime + '–' + i.endTime + ' – ' + (i.subjectName || '-') + ' (' + (i.className || '-') + '): ' + i.statusLabel; });
      var text = 'Salam ' + r.name + ',\n\nRekod sistem menunjukkan ' + r.outstanding + ' daripada ' + r.expected + ' RPH anda bagi minggu ' + range + ' belum lengkap:\n\n' +
        lines.join('\n') + '\n\nSila lengkapkan dan hantar RPH tersebut dalam sistem.' + link + '\n\n' + school + ' – ' + APP.NAME + '\n(E-mel ini dijana secara automatik.)';
      var htmlBody = '<p>Salam ' + Utils.escapeHtml(r.name) + ',</p><p>Rekod sistem menunjukkan <b>' + r.outstanding + '</b> daripada ' + r.expected + ' RPH anda bagi minggu <b>' + range + '</b> belum lengkap:</p>' +
        '<table style="border-collapse:collapse;font-size:13px"><tr style="background:#f1f5f9"><th style="padding:6px 10px;text-align:left">Hari / Tarikh</th><th style="padding:6px 10px;text-align:left">Masa</th><th style="padding:6px 10px;text-align:left">Subjek</th><th style="padding:6px 10px;text-align:left">Kelas</th><th style="padding:6px 10px;text-align:left">Status</th></tr>' +
        r.items.map(function (i) { return '<tr><td style="padding:6px 10px;border-top:1px solid #e2e8f0">' + Utils.escapeHtml(i.day + ', ' + Utils.displayDate(i.date)) + '</td><td style="padding:6px 10px;border-top:1px solid #e2e8f0">' + Utils.escapeHtml(i.startTime + '–' + i.endTime) + '</td><td style="padding:6px 10px;border-top:1px solid #e2e8f0">' + Utils.escapeHtml(i.subjectName || '-') + '</td><td style="padding:6px 10px;border-top:1px solid #e2e8f0">' + Utils.escapeHtml(i.className || '-') + '</td><td style="padding:6px 10px;border-top:1px solid #e2e8f0">' + Utils.escapeHtml(i.statusLabel) + '</td></tr>'; }).join('') +
        '</table><p>Sila lengkapkan dan hantar RPH tersebut dalam sistem.</p>' + (link ? '<p>' + Utils.nl2br(link.trim()) + '</p>' : '') +
        '<p style="color:#64748b;font-size:12px">' + Utils.escapeHtml(school) + ' – ' + APP.NAME + ' (e-mel automatik)</p>';
      var res = r.hasEmail ? Notify.emailTo_([r.email], 'RPH minggu ' + range + ' belum lengkap', text, htmlBody) : { sent: 0, failed: [{ email: r.email, reason: 'E-mel tidak sah' }] };
      if (res.sent) {
        result.sent++;
        Audit.log(ctx, 'RPH_WEEKLY_EMAIL', 'TEACHERS', r.teacherId, { weekFrom: week.from, outstanding: r.outstanding, email: r.email, by: ctx ? 'MANUAL' : 'SCHEDULED' });
      } else {
        result.failed.push({ teacherId: r.teacherId, name: r.name, reason: res.failed[0] ? res.failed[0].reason : 'Gagal' });
      }
      Notify.sendMany([r.userId], 'REMINDER', 'RPH minggu ini belum lengkap', r.outstanding + ' RPH bagi minggu ' + range + ' belum lengkap. Sila lengkapkan dan hantar.', '#/rph');
    });
    result.targets = targets.length;
    try { result.quota = MailApp.getRemainingDailyQuota(); } catch (e) { /* ignore */ }
    return result;
  },

  /** Time-driven job (weekly) – only when notifications.weeklyEmailEnabled = true. */
  weeklyIncompleteJob: function () {
    if (!Settings.get('notifications.weeklyEmailEnabled')) return 'disabled';
    var w = Utils.weekRange(Utils.today(), Settings.get('academic.weekStartDay'));
    if (!Calendar.teachingDays(w.from, w.to).length) return 'no teaching days';
    var r = Notify.weeklyIncomplete({ dryRun: false }, null);
    return 'sent ' + r.sent + ', failed ' + r.failed.length;
  },

  list: function (p, ctx) {
    var rows = DB.all('NOTIFICATIONS', function (n) { return n.userId === ctx.user.userId; });
    rows.sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
    var unread = rows.filter(function (n) { return !n.isRead; }).length;
    if (p && p.unreadOnly) rows = rows.filter(function (n) { return !n.isRead; });
    return { unread: unread, rows: rows.slice(0, Math.min(Utils.int(p && p.limit) || 50, 200)) };
  },

  markRead: function (p, ctx) {
    var ids = Array.isArray(p.ids) ? p.ids : [p.id];
    DB.withLock(function () {
      var mine = DB.all('NOTIFICATIONS', function (n) { return ids.indexOf(n.notificationId) > -1 && n.userId === ctx.user.userId && !n.isRead; });
      if (mine.length) DB.updateMany('NOTIFICATIONS', mine.map(function (n) { return { id: n.notificationId, patch: { isRead: true, readAt: Utils.now() } }; }));
    });
    return Notify.list({}, ctx);
  },

  markAllRead: function (p, ctx) {
    DB.withLock(function () {
      var mine = DB.all('NOTIFICATIONS', function (n) { return n.userId === ctx.user.userId && !n.isRead; });
      if (mine.length) DB.updateMany('NOTIFICATIONS', mine.map(function (n) { return { id: n.notificationId, patch: { isRead: true, readAt: Utils.now() } }; }));
    });
    return Notify.list({}, ctx);
  },

  /** All active users (optionally filtered by role ids). */
  activeUserIds: function (roleIds) {
    return DB.all('USERS', function (u) { return u.status === 'ACTIVE' && (!roleIds || !roleIds.length || roleIds.indexOf(u.roleId) > -1); })
      .map(function (u) { return u.userId; });
  },

  /**
   * Daily job: reminds teachers about RPH for the next teaching day that are not yet submitted,
   * and about past RPH still missing.
   */
  dailyReminders: function () {
    if (!Settings.get('notifications.reminderEnabled')) return 'disabled';
    var today = Utils.today();
    var next = Calendar.nextTeachingDay(today);
    var users = Utils.indexBy(DB.all('USERS'), 'userId');
    var sent = 0;
    DB.all('TEACHERS', function (t) { return t.isActive !== false; }).forEach(function (t) {
      var u = users[t.userId];
      if (!u || u.status !== 'ACTIVE') return;
      var slots = next ? Compliance.slotsForTeacher(t.teacherId, next, next) : [];
      var upcoming = slots.filter(function (s) { return RPH_SUBMITTED_SET.indexOf(s.status) === -1; });
      var weekFrom = Utils.addDays(today, -7);
      var missing = Compliance.slotsForTeacher(t.teacherId, weekFrom, Utils.addDays(today, -1)).filter(function (s) { return s.missing; });
      if (upcoming.length) {
        Notify.send(u.userId, 'REMINDER', 'Peringatan RPH ' + Utils.displayDate(next),
          'Anda mempunyai ' + upcoming.length + ' RPH untuk ' + DAYS_MS[Utils.dayOfWeek(next)] + ', ' + Utils.displayDate(next) + ' yang belum dihantar.', '#/rph?date=' + next);
        sent++;
      }
      if (missing.length) {
        Notify.send(u.userId, 'MISSING', 'RPH belum dihantar', missing.length + ' RPH bagi 7 hari lepas masih belum dihantar.', '#/rph?status=MISSING');
        sent++;
      }
    });
    return 'sent ' + sent;
  }
};

/** Announcements published by management. */
var Announcements = {
  list: function (p, ctx) {
    var today = Utils.today();
    var manage = Auth.can(ctx, 'announcements.manage');
    var users = Utils.indexBy(DB.all('USERS'), 'userId');
    var rows = DB.all('ANNOUNCEMENTS', function (a) {
      if (manage && p && p.all) return true;
      if (a.status !== 'PUBLISHED') return false;
      if (a.expiresAt && a.expiresAt < today) return false;
      var roles = a.targetRoles || [];
      return !roles.length || roles.indexOf('ALL') > -1 || roles.indexOf(ctx.user.roleId) > -1;
    });
    rows.forEach(function (a) { a.createdByName = users[a.createdBy] ? users[a.createdBy].name : ''; });
    rows.sort(function (a, b) { return (a.priority === 'HIGH' ? 0 : 1) - (b.priority === 'HIGH' ? 0 : 1) || (a.publishedAt < b.publishedAt ? 1 : -1); });
    return rows;
  },

  save: function (p, ctx) {
    var data = { title: Utils.clean(p.title, 200), content: Utils.clean(p.content, 5000),
      priority: p.priority === 'HIGH' ? 'HIGH' : 'NORMAL', targetRoles: Utils.csv(p.targetRoles),
      status: ['DRAFT', 'PUBLISHED', 'ARCHIVED'].indexOf(p.status) > -1 ? p.status : 'PUBLISHED',
      expiresAt: Utils.isDate(p.expiresAt) ? p.expiresAt : '' };
    Utils.require(data, ['title', 'content'], { title: 'Tajuk', content: 'Kandungan' });
    var row, wasPublished = false;
    DB.withLock(function () {
      if (p.announcementId) {
        var before = DB.get('ANNOUNCEMENTS', p.announcementId);
        if (!before) throw new AppError('Pengumuman tidak dijumpai.', 'NOT_FOUND');
        wasPublished = before.status === 'PUBLISHED';
        if (data.status === 'PUBLISHED' && !before.publishedAt) data.publishedAt = Utils.now();
        row = DB.update('ANNOUNCEMENTS', p.announcementId, data);
      } else {
        data.createdBy = ctx.user.userId;
        if (data.status === 'PUBLISHED') data.publishedAt = Utils.now();
        row = DB.insert('ANNOUNCEMENTS', data);
      }
    });
    Audit.log(ctx, p.announcementId ? 'ANNOUNCEMENT_UPDATE' : 'ANNOUNCEMENT_CREATE', 'ANNOUNCEMENTS', row.announcementId, { title: data.title, status: data.status });
    if (row.status === 'PUBLISHED' && !wasPublished) {
      var targets = data.targetRoles.indexOf('ALL') > -1 ? [] : data.targetRoles;
      Notify.sendMany(Notify.activeUserIds(targets).filter(function (id) { return id !== ctx.user.userId; }), 'ANNOUNCEMENT', 'Pengumuman: ' + data.title, data.content.slice(0, 200), '#/announcements');
    }
    return row;
  },

  remove: function (p, ctx) {
    DB.withLock(function () { DB.update('ANNOUNCEMENTS', p.announcementId, { status: 'ARCHIVED' }); });
    Audit.log(ctx, 'ANNOUNCEMENT_ARCHIVE', 'ANNOUNCEMENTS', p.announcementId, null);
    return true;
  }
};
