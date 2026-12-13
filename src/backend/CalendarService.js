/**
 * CalendarService.js – school academic calendar and teaching-day logic.
 * A date is a teaching day when it is a configured working day AND not covered by any calendar
 * event whose rphRequired = false (holidays, exam weeks, no-PdP days ...).
 */
var Calendar = {
  list: function (p, ctx) {
    p = p || {};
    var from = Utils.isDate(p.from) ? p.from : '0000-01-01';
    var to = Utils.isDate(p.to) ? p.to : '9999-12-31';
    var users = Utils.indexBy(DB.all('USERS'), 'userId');
    var rows = DB.all('SCHOOL_CALENDAR', function (e) { return e.startDate <= to && e.endDate >= from; });
    rows.forEach(function (e) {
      e.categoryLabel = CALENDAR_CATEGORIES[e.category] ? CALENDAR_CATEGORIES[e.category].label : e.category;
      e.createdByName = users[e.createdBy] ? users[e.createdBy].name : '';
    });
    rows.sort(function (a, b) { return a.startDate < b.startDate ? -1 : 1; });
    return { events: rows, categories: CALENDAR_CATEGORIES, workingDays: Settings.workingDays() };
  },

  save: function (p, ctx) {
    var data = { title: Utils.clean(p.title, 200), startDate: Utils.toDateStr(p.startDate), endDate: Utils.toDateStr(p.endDate || p.startDate),
      category: p.category, description: Utils.clean(p.description, 2000) };
    Utils.require(data, ['title', 'startDate', 'category'], { title: 'Nama acara', startDate: 'Tarikh mula', category: 'Kategori' });
    if (!Utils.isDate(data.startDate) || !Utils.isDate(data.endDate)) throw new AppError('Tarikh tidak sah.', 'VALIDATION');
    if (data.endDate < data.startDate) throw new AppError('Tarikh tamat mesti selepas tarikh mula.', 'VALIDATION');
    if (Utils.diffDays(data.startDate, data.endDate) > 366) throw new AppError('Tempoh acara terlalu panjang (maks 1 tahun).', 'VALIDATION');
    if (!CALENDAR_CATEGORIES[data.category]) throw new AppError('Kategori tidak sah.', 'VALIDATION');
    data.rphRequired = p.rphRequired === undefined || p.rphRequired === null || p.rphRequired === ''
      ? CALENDAR_CATEGORIES[data.category].rphRequired : (p.rphRequired === true || String(p.rphRequired) === 'true');
    var row, before = null;
    DB.withLock(function () {
      if (p.eventId) {
        before = DB.get('SCHOOL_CALENDAR', p.eventId);
        if (!before) throw new AppError('Acara tidak dijumpai.', 'NOT_FOUND');
        row = DB.update('SCHOOL_CALENDAR', p.eventId, data);
      } else {
        data.createdBy = ctx.user.userId;
        row = DB.insert('SCHOOL_CALENDAR', data);
      }
    });
    Audit.log(ctx, p.eventId ? 'CALENDAR_UPDATE' : 'CALENDAR_CREATE', 'SCHOOL_CALENDAR', row.eventId,
      p.eventId ? Audit.diff(before, data, ['title', 'startDate', 'endDate', 'category', 'rphRequired']) : data);
    Calendar.syncGoogle_(row);
    var range = Utils.displayDate(data.startDate) + (data.endDate !== data.startDate ? ' – ' + Utils.displayDate(data.endDate) : '');
    Notify.sendMany(Notify.activeUserIds().filter(function (id) { return id !== ctx.user.userId; }), 'CALENDAR',
      (p.eventId ? 'Takwim dikemas kini: ' : 'Takwim baharu: ') + data.title,
      CALENDAR_CATEGORIES[data.category].label + ' • ' + range + (data.rphRequired ? '' : ' • RPH tidak diperlukan'), '#/calendar');
    return row;
  },

  remove: function (p, ctx) {
    var ev = DB.get('SCHOOL_CALENDAR', p.eventId);
    if (!ev) throw new AppError('Acara tidak dijumpai.', 'NOT_FOUND');
    DB.withLock(function () { DB.remove('SCHOOL_CALENDAR', ev.eventId); });
    Audit.log(ctx, 'CALENDAR_DELETE', 'SCHOOL_CALENDAR', ev.eventId, { title: ev.title, startDate: ev.startDate, endDate: ev.endDate });
    if (ev.googleEventId) Calendar.deleteGoogle_(ev.googleEventId);
    return true;
  },

  /** Map date → [event titles] of dates where RPH is NOT required, within [from, to]. */
  nonTeachingMap: function (from, to) {
    var map = {};
    DB.all('SCHOOL_CALENDAR', function (e) { return !e.rphRequired && e.startDate <= to && e.endDate >= from; }).forEach(function (e) {
      var s = e.startDate < from ? from : e.startDate;
      var t = e.endDate > to ? to : e.endDate;
      Utils.dateRange(s, t).forEach(function (d) { (map[d] = map[d] || []).push(e.title); });
    });
    return map;
  },

  /** Teaching dates within [from, to]. */
  teachingDays: function (from, to) {
    var wd = Settings.workingDays();
    var off = Calendar.nonTeachingMap(from, to);
    return Utils.dateRange(from, to).filter(function (d) { return wd.indexOf(Utils.dayOfWeek(d)) > -1 && !off[d]; });
  },

  isTeachingDay: function (d) { return Calendar.teachingDays(d, d).length === 1; },

  nextTeachingDay: function (afterDate) {
    var days = Calendar.teachingDays(Utils.addDays(afterDate, 1), Utils.addDays(afterDate, 30));
    return days.length ? days[0] : null;
  },

  /* ---------- optional Google Calendar sync (setting calendar.syncEnabled) ---------- */
  syncGoogle_: function (ev) {
    try {
      if (!Settings.get('calendar.syncEnabled')) return;
      var calId = Settings.get('calendar.googleCalendarId');
      var cal = calId ? CalendarApp.getCalendarById(calId) : null;
      if (!cal) return;
      var start = new Date(ev.startDate + 'T00:00:00+08:00');
      var end = new Date(Utils.addDays(ev.endDate, 1) + 'T00:00:00+08:00');
      var gev = ev.googleEventId ? cal.getEventById(ev.googleEventId) : null;
      if (gev) { gev.setTitle(ev.title); gev.setAllDayDates(start, end); gev.setDescription(ev.description || ''); }
      else {
        gev = cal.createAllDayEvent(ev.title, start, end, { description: ev.description || '' });
        DB.withLock(function () { DB.update('SCHOOL_CALENDAR', ev.eventId, { googleEventId: gev.getId() }); });
      }
    } catch (e) { console.error('Calendar sync failed: ' + e.message); }
  },

  deleteGoogle_: function (googleEventId) {
    try {
      if (!Settings.get('calendar.syncEnabled')) return;
      var cal = CalendarApp.getCalendarById(Settings.get('calendar.googleCalendarId'));
      var gev = cal && cal.getEventById(googleEventId);
      if (gev) gev.deleteEvent();
    } catch (e) { console.error('Calendar delete sync failed: ' + e.message); }
  }
};

/**
 * School weeks ("Minggu 1" … "Minggu N") of the academic session.
 * Week 1 is the week containing academic.week1Start. A week is numbered only if at least one of its
 * working days is outside a "Cuti Sekolah" (SCHOOL_HOLIDAY) event in the school calendar; school-holiday
 * weeks are listed but not numbered. Numbering stops at academic.totalWeeks.
 */
var Weeks = (function () {
  var memo = { key: null, list: null };
  var MAX_SPAN = 70; // calendar weeks scanned (a session never spans more)

  function build() {
    var start = Settings.get('academic.week1Start');
    var total = Utils.int(Settings.get('academic.totalWeeks'), 1, 60) || 43;
    var ws = Settings.get('academic.weekStartDay');
    var wd = Settings.workingDays();
    if (!Utils.isDate(start)) return [];
    var hol = DB.all('SCHOOL_CALENDAR', function (e) { return e.category === 'SCHOOL_HOLIDAY'; });
    var key = [start, total, ws, wd.join(','), JSON.stringify(hol.map(function (e) { return [e.startDate, e.endDate]; }))].join('|');
    if (memo.key === key) return memo.list;
    var list = [], n = 0, from = Utils.weekRange(start, ws).from;
    for (var i = 0; i < MAX_SPAN && n < total; i++) {
      var to = Utils.addDays(from, 6);
      var work = Utils.dateRange(from, to).filter(function (d) { return wd.indexOf(Utils.dayOfWeek(d)) > -1; });
      var off = work.filter(function (d) { return hol.some(function (e) { return e.startDate <= d && e.endDate >= d; }); });
      var holiday = work.length > 0 && off.length === work.length;
      var names = holiday ? hol.filter(function (e) { return e.startDate <= to && e.endDate >= from; }).map(function (e) { return e.title; }) : [];
      list.push({ no: holiday ? null : ++n, from: from, to: to, holiday: holiday, label: holiday ? (names[0] || 'Cuti Sekolah') : 'Minggu ' + n });
      from = Utils.addDays(from, 7);
    }
    memo = { key: key, list: list };
    return list;
  }

  return {
    list: function () { return build(); },
    /** Week entry {no, from, to, holiday, label} containing `date`, or null (outside the session / not configured). */
    of: function (date) {
      if (!Utils.isDate(date)) return null;
      var l = build();
      for (var i = 0; i < l.length; i++) if (l[i].from <= date && l[i].to >= date) return l[i];
      return null;
    },
    /** Week number of `date` (null in holiday weeks or outside the session). */
    no: function (date) { var w = Weeks.of(date); return w ? w.no : null; },
    /** Date range of week number n. */
    range: function (n) { var l = build(); for (var i = 0; i < l.length; i++) if (l[i].no === Number(n)) return l[i]; return null; },
    /** Route: weeks of the session (for the week picker and the academic configuration preview). */
    api: function () {
      return { configured: Utils.isDate(Settings.get('academic.week1Start')), week1Start: Settings.get('academic.week1Start'),
        totalWeeks: Utils.int(Settings.get('academic.totalWeeks'), 1, 60) || 43, weeks: build(), current: Weeks.of(Utils.today()) };
    }
  };
})();
