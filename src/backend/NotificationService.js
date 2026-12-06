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
