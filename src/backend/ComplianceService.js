/**
 * ComplianceService.js – the single source of truth for "expected RPH".
 *
 * Expected RPH are derived from ACTUAL teaching sessions:
 *   for every teaching date in the period (working day, not a no-RPH calendar date)
 *   × every ACTIVE session of the teacher on that weekday whose timetable is effective on that date.
 * Each expected slot is matched to an RPH record by slotKey = teacherId|date|startTime|classId.
 *
 * Slot flags:
 *   submitted – status in SUBMITTED/UNDER_REVIEW/APPROVED/REVISION_REQUIRED
 *   due       – the deadline has passed (date + rph.deadlineDaysAfter < today)
 *   missing   – due and not submitted
 * Compliance % = submitted due slots / due slots.
 */
var Compliance = {
  slotKey: function (teacherId, date, startTime, classId) {
    return [teacherId, date, startTime, classId].join('|');
  },

  /** Active sessions grouped by teacherId, annotated with timetable effective dates. */
  sessionsByTeacher_: function (teacherIds) {
    var all = DB.all('TIMETABLES');
    var tts = Utils.indexBy(all, 'timetableId');
    // A teacher's FIRST timetable also covers the dates before it was entered, so RPH can be
    // generated for earlier weeks/months (e.g. a teacher who set up the system late).
    var first = {};
    all.forEach(function (t) {
      if (t.status !== 'ACTIVE' && !t.effectiveTo) return;
      var f = first[t.teacherId];
      if (!f || String(t.effectiveFrom || '') < String(f.effectiveFrom || '')) first[t.teacherId] = t;
    });
    var set = teacherIds ? Utils.indexBy(teacherIds.map(function (id) { return { id: id }; }), 'id') : null;
    var out = {};
    DB.all('TIMETABLE_SESSIONS', function (s) { return s.status === 'ACTIVE' && (!set || set[s.teacherId]); }).forEach(function (s) {
      var tt = tts[s.timetableId];
      if (tt && tt.status !== 'ACTIVE' && !tt.effectiveTo) return; // archived without an end date: ignore
      s.effFrom = tt && first[s.teacherId] !== tt ? tt.effectiveFrom : '';
      s.effTo = tt ? tt.effectiveTo : '';
      (out[s.teacherId] = out[s.teacherId] || []).push(s);
    });
    return out;
  },

  /**
   * Expected slots for many teachers in one pass (batch reads).
   * @return {Object} teacherId → slot[]
   */
  slotsForTeachers: function (teacherIds, from, to) {
    var today = Utils.today();
    var deadline = Number(Settings.get('rph.deadlineDaysAfter')) || 0;
    var days = Calendar.teachingDays(from, to);
    var sessions = Compliance.sessionsByTeacher_(teacherIds);
    var set = Utils.indexBy(teacherIds.map(function (id) { return { id: id }; }), 'id');
    var records = {};
    DB.all('RPH_RECORDS', function (r) { return set[r.teacherId] && r.date >= from && r.date <= to; }).forEach(function (r) {
      records[r.slotKey || Compliance.slotKey(r.teacherId, r.date, r.startTime, r.classId)] = r;
    });
    var out = {};
    teacherIds.forEach(function (tid) {
      var list = [];
      var byDay = Utils.groupBy(sessions[tid] || [], 'dayOfWeek');
      days.forEach(function (d) {
        (byDay[Utils.dayOfWeek(d)] || []).forEach(function (s) {
          if (s.effFrom && d < s.effFrom) return;
          if (s.effTo && d > s.effTo) return;
          var key = Compliance.slotKey(tid, d, s.startTime, s.classId);
          var rec = records[key];
          var status = rec ? rec.status : 'NONE';
          var submitted = RPH_SUBMITTED_SET.indexOf(status) > -1;
          var due = Utils.addDays(d, deadline) < today;
          list.push({ date: d, day: DAYS_MS[Utils.dayOfWeek(d)], sessionId: s.sessionId, startTime: s.startTime, endTime: s.endTime,
            subjectId: s.subjectId, classId: s.classId, slotKey: key, rphId: rec ? rec.rphId : null, status: status,
            submittedAt: rec ? rec.submittedAt : '', submitted: submitted, due: due, missing: due && !submitted });
        });
      });
      list.sort(function (a, b) { return a.date === b.date ? (a.startTime < b.startTime ? -1 : 1) : (a.date < b.date ? -1 : 1); });
      out[tid] = list;
    });
    return out;
  },

  slotsForTeacher: function (teacherId, from, to) {
    return Compliance.slotsForTeachers([teacherId], from, to)[teacherId] || [];
  },

  summarize: function (slots) {
    var s = { expected: slots.length, due: 0, submitted: 0, submittedDue: 0, approved: 0, pendingReview: 0, revision: 0, draft: 0, notStarted: 0, missing: 0, lastSubmittedAt: '' };
    slots.forEach(function (x) {
      if (x.due) s.due++;
      if (x.submitted) { s.submitted++; if (x.due) s.submittedDue++; }
      if (x.status === 'APPROVED') s.approved++;
      if (x.status === 'SUBMITTED' || x.status === 'UNDER_REVIEW') s.pendingReview++;
      if (x.status === 'REVISION_REQUIRED') s.revision++;
      if (x.status === 'DRAFT') s.draft++;
      if (x.status === 'NONE' || x.status === 'PENDING') s.notStarted++;
      if (x.missing) s.missing++;
      if (x.submittedAt && x.submittedAt > s.lastSubmittedAt) s.lastSubmittedAt = x.submittedAt;
    });
    s.compliance = Utils.pct(s.submittedDue, s.due);
    return s;
  }
};
