/**
 * DashboardService.js – teacher & management dashboards and monitoring tables.
 * Every number is computed from database records via Compliance (no hardcoded statistics).
 */
var Dashboard = {
  teacher: function (p, ctx) {
    var today = Utils.today();
    var week = Utils.weekRange(p.date || today, Settings.get('academic.weekStartDay'));
    var teacher = ctx.teacher;
    var lk = { subjects: Utils.indexBy(DB.all('SUBJECTS'), 'subjectId'), classes: Utils.indexBy(DB.all('CLASSES'), 'classId') };
    var name = function (s) {
      s.subjectName = lk.subjects[s.subjectId] ? lk.subjects[s.subjectId].name : '';
      s.className = lk.classes[s.classId] ? lk.classes[s.classId].name : '';
      return s;
    };
    var out = { week: week, today: today, todayIsTeachingDay: Calendar.isTeachingDay(today), hasTeacherProfile: !!teacher };
    var nonTeaching = Calendar.nonTeachingMap(today, today);
    out.todayNote = nonTeaching[today] ? nonTeaching[today].join(', ') : (Settings.workingDays().indexOf(Utils.dayOfWeek(today)) === -1 ? 'Hujung minggu' : '');
    if (teacher) {
      var slots = Compliance.slotsForTeacher(teacher.teacherId, week.from, week.to);
      out.summary = Compliance.summarize(slots);
      out.todaySlots = slots.filter(function (s) { return s.date === today; }).map(name);
      var next = Calendar.nextTeachingDay(today);
      var upcoming = next ? Compliance.slotsForTeacher(teacher.teacherId, next, next) : [];
      var nowHm = Utilities.formatDate(new Date(), APP.TZ, 'HH:mm');
      out.upcoming = out.todaySlots.filter(function (s) { return s.endTime > nowHm; }).concat(upcoming).slice(0, 8).map(name);
      out.nextTeachingDay = next;
      out.weekByDay = Calendar.teachingDays(week.from, week.to).map(function (d) {
        var ds = slots.filter(function (s) { return s.date === d; });
        return { date: d, day: DAYS_MS[Utils.dayOfWeek(d)], expected: ds.length, submitted: ds.filter(function (s) { return s.submitted; }).length, approved: ds.filter(function (s) { return s.status === 'APPROVED'; }).length };
      });
      var mine = DB.all('RPH_RECORDS', function (r) { return r.teacherId === teacher.teacherId && r.status !== 'PENDING'; });
      mine.sort(function (a, b) { return a.updatedAt < b.updatedAt ? 1 : -1; });
      out.recent = mine.slice(0, 6).map(function (r) { return name(Utils.pick(r, ['rphId', 'date', 'startTime', 'subjectId', 'classId', 'topic', 'status', 'updatedAt'])); });
      out.recentReviews = DB.all('RPH_REVIEWS', function (v) { return v.teacherId === teacher.teacherId && ['APPROVED', 'REVISION_REQUIRED', 'COMMENT'].indexOf(v.action) > -1; })
        .sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; }).slice(0, 5)
        .map(function (v) { return Utils.pick(v, ['reviewId', 'rphId', 'action', 'reviewerName', 'comments', 'createdAt']); });
      out.weeklyPeriods = DB.all('TIMETABLE_SESSIONS', function (s) { return s.teacherId === teacher.teacherId && s.status === 'ACTIVE'; }).length;
    }
    out.notifications = Notify.list({ limit: 5 }, ctx);
    out.events = Calendar.list({ from: today, to: Utils.addDays(today, 45) }).events.slice(0, 6);
    out.announcements = Announcements.list({}, ctx).slice(0, 3);
    return out;
  },

  /** Period helper: {period:'week'|'month'|'custom', date, from, to} */
  period_: function (p) {
    var today = Utils.today();
    if (p.period === 'custom' && Utils.isDate(p.from) && Utils.isDate(p.to)) {
      if (Utils.diffDays(p.from, p.to) > 370) throw new AppError('Tempoh maksimum 1 tahun.', 'VALIDATION');
      return { from: p.from, to: p.to };
    }
    if (p.period === 'month') return Utils.monthRange(p.date || today);
    return Utils.weekRange(p.date || today, Settings.get('academic.weekStartDay'));
  },

  management: function (p, ctx) {
    var period = Dashboard.period_(p);
    var today = Utils.today();
    var ids = Scope.teacherIds(ctx, { includeSelf: true });
    var dir = Utils.indexBy(Users.directory().filter(function (u) { return u.teacherId; }), 'teacherId');
    ids = ids.filter(function (id) { return dir[id] && dir[id].status === 'ACTIVE'; });
    var weekStart = Settings.get('academic.weekStartDay');

    // One batch computation covering: selected period, last 8 weeks, last 6 months.
    var w8from = Utils.addDays(Utils.weekRange(today, weekStart).from, -7 * 7);
    var m6 = Utils.parseDate(today); m6.setUTCMonth(m6.getUTCMonth() - 5); m6.setUTCDate(1);
    var m6from = Utils.fmtDate(m6);
    var from = [period.from, w8from, m6from].sort()[0];
    var to = [period.to, Utils.weekRange(today, weekStart).to].sort().reverse()[0];
    var all = Compliance.slotsForTeachers(ids, from, to);

    var inPeriod = function (s) { return s.date >= period.from && s.date <= period.to; };
    var periodSlots = [];
    var teacherRows = ids.map(function (id) {
      var ps = (all[id] || []).filter(inPeriod);
      periodSlots = periodSlots.concat(ps);
      var sm = Compliance.summarize(ps);
      var u = dir[id];
      return { teacherId: id, name: u.name, departmentId: u.departmentId, departmentName: u.departmentName, panelId: u.panelId, panelName: u.panelName,
        expected: sm.expected, due: sm.due, submitted: sm.submitted, approved: sm.approved, missing: sm.missing, revision: sm.revision,
        pendingReview: sm.pendingReview, compliance: sm.compliance, lastSubmittedAt: sm.lastSubmittedAt };
    });
    var summary = Compliance.summarize(periodSlots);
    summary.totalTeachers = ids.length;
    summary.activeTeachers = teacherRows.filter(function (t) { return t.expected > 0; }).length;

    // Weekly trend (8 weeks)
    var weekly = [];
    for (var i = 7; i >= 0; i--) {
      var wf = Utils.addDays(Utils.weekRange(today, weekStart).from, -7 * i), wt = Utils.addDays(wf, 6);
      weekly.push(Dashboard.bucket_(all, ids, wf, wt, 'Mg ' + Utils.displayDate(wf).slice(0, 5)));
    }
    // Monthly trend (6 months)
    var monthly = [];
    var MONTHS = ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ogo', 'Sep', 'Okt', 'Nov', 'Dis'];
    for (var m = 0; m < 6; m++) {
      var d = Utils.parseDate(m6from); d.setUTCMonth(d.getUTCMonth() + m);
      var mr = Utils.monthRange(Utils.fmtDate(d));
      monthly.push(Dashboard.bucket_(all, ids, mr.from, mr.to > to ? to : mr.to, MONTHS[d.getUTCMonth()] + ' ' + String(d.getUTCFullYear()).slice(2)));
    }

    var groupStats = function (key, nameKey) {
      var g = {};
      teacherRows.forEach(function (t) {
        var k = t[key] || '-';
        var x = g[k] = g[k] || { id: k, name: t[nameKey] || 'Tiada', teachers: 0, expected: 0, due: 0, submitted: 0, submittedDue: 0, approved: 0, missing: 0 };
        var ps = (all[t.teacherId] || []).filter(inPeriod);
        var sm = Compliance.summarize(ps);
        x.teachers++; x.expected += sm.expected; x.due += sm.due; x.submitted += sm.submitted; x.submittedDue += sm.submittedDue; x.approved += sm.approved; x.missing += sm.missing;
      });
      return Object.keys(g).map(function (k) { g[k].compliance = Utils.pct(g[k].submittedDue, g[k].due); return g[k]; })
        .sort(function (a, b) { return (b.compliance || 0) - (a.compliance || 0); });
    };

    // Review statistics in period (from append-only history)
    var set = Utils.indexBy(ids.map(function (id) { return { id: id }; }), 'id');
    var reviews = DB.all('RPH_REVIEWS', function (v) { var d = String(v.createdAt).slice(0, 10); return set[v.teacherId] && d >= period.from && d <= period.to; });
    var reviewStats = { approved: 0, revision: 0, comments: 0 };
    reviews.forEach(function (v) { if (v.action === 'APPROVED') reviewStats.approved++; if (v.action === 'REVISION_REQUIRED') reviewStats.revision++; if (v.action === 'COMMENT') reviewStats.comments++; });

    // Pending review ageing (all pending in scope, regardless of period)
    var aging = { '0-1 hari': 0, '2-3 hari': 0, '4-7 hari': 0, '> 7 hari': 0 };
    DB.all('RPH_RECORDS', function (r) { return set[r.teacherId] && (r.status === 'SUBMITTED' || r.status === 'UNDER_REVIEW'); }).forEach(function (r) {
      var dd = r.submittedAt ? Utils.diffDays(String(r.submittedAt).slice(0, 10), today) : 0;
      aging[dd <= 1 ? '0-1 hari' : dd <= 3 ? '2-3 hari' : dd <= 7 ? '4-7 hari' : '> 7 hari']++;
    });

    teacherRows.sort(function (a, b) { return (a.compliance === null ? 101 : a.compliance) - (b.compliance === null ? 101 : b.compliance); });
    return { period: period, summary: summary, weekly: weekly, monthly: monthly, departments: groupStats('departmentId', 'departmentName'),
      panels: groupStats('panelId', 'panelName'), teachers: teacherRows, reviewStats: reviewStats, pendingAging: aging,
      scopeAll: Auth.can(ctx, 'scope.all') };
  },

  bucket_: function (all, ids, from, to, label) {
    var b = { label: label, from: from, to: to, expected: 0, submitted: 0, approved: 0, missing: 0 };
    ids.forEach(function (id) {
      (all[id] || []).forEach(function (s) {
        if (s.date < from || s.date > to) return;
        b.expected++; if (s.submitted) b.submitted++; if (s.status === 'APPROVED') b.approved++; if (s.missing) b.missing++;
      });
    });
    b.compliance = Utils.pct(b.submitted, b.expected);
    return b;
  }
};

/** Monitoring tables (teacher / department / panel). */
var Monitoring = {
  teachers: function (p, ctx) {
    var d = Dashboard.management(p, ctx);
    var rows = d.teachers;
    if (p.departmentId) rows = rows.filter(function (r) { return r.departmentId === p.departmentId; });
    if (p.panelId) rows = rows.filter(function (r) { return r.panelId === p.panelId; });
    if (p.q) { var q = String(p.q).toLowerCase(); rows = rows.filter(function (r) { return r.name.toLowerCase().indexOf(q) > -1; }); }
    // subject list per teacher (from active sessions)
    var subj = Utils.indexBy(DB.all('SUBJECTS'), 'subjectId');
    var bySubj = {};
    DB.all('TIMETABLE_SESSIONS', function (s) { return s.status === 'ACTIVE'; }).forEach(function (s) {
      bySubj[s.teacherId] = bySubj[s.teacherId] || {};
      if (subj[s.subjectId]) bySubj[s.teacherId][subj[s.subjectId].code || subj[s.subjectId].name] = true;
    });
    rows.forEach(function (r) { r.subjects = Object.keys(bySubj[r.teacherId] || {}).join(', '); });
    return { period: d.period, rows: rows, summary: d.summary };
  },

  /** p.groupBy = 'department' | 'panel' */
  groups: function (p, ctx) {
    var d = Dashboard.management(p, ctx);
    var groups = p.groupBy === 'panel' ? d.panels : d.departments;
    var key = p.groupBy === 'panel' ? 'panelId' : 'departmentId';
    groups.forEach(function (g) { g.members = d.teachers.filter(function (t) { return (t[key] || '-') === g.id; }); });
    return { period: d.period, rows: groups, summary: d.summary };
  }
};
