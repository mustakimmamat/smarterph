/**
 * RPHService.js – lesson plan (RPH) CRUD, validation, submission, versioning, copying, reflection
 * and teaching materials.
 *
 * Workflow: PENDING/DRAFT → SUBMITTED → UNDER_REVIEW → APPROVED | REVISION_REQUIRED → (resubmit)
 */
var RPH = (function () {
  var CONTENT_FIELDS = Object.keys(RPH_EDITABLE_FIELDS);
  var NUMBER_FIELDS = ['studentsTotal', 'studentsAchieved', 'studentsNotAchieved'];
  var VERSION_MIN_GAP_MIN = 15;

  function lookups() {
    return { subjects: Utils.indexBy(DB.all('SUBJECTS'), 'subjectId'), classes: Utils.indexBy(DB.all('CLASSES'), 'classId') };
  }

  function decorate(r, lk) {
    r.subjectName = lk.subjects[r.subjectId] ? lk.subjects[r.subjectId].name : '';
    r.subjectCode = lk.subjects[r.subjectId] ? lk.subjects[r.subjectId].code : '';
    r.className = lk.classes[r.classId] ? lk.classes[r.classId].name : '';
    r.day = r.day || (r.date ? Utils.dayName(r.date) : '');
    r.week = r.date ? Weeks.no(r.date) : null;
    return r;
  }

  /** Loads a record and checks the caller may read it. Returns {rec, isOwner, canReview}. */
  function access(rphId, ctx) {
    var rec = DB.get('RPH_RECORDS', rphId);
    if (!rec) throw new AppError('RPH tidak dijumpai.', 'NOT_FOUND');
    var isOwner = !!ctx.teacher && rec.teacherId === ctx.teacher.teacherId;
    var canReview = !isOwner && Auth.can(ctx, 'review.rph') && Scope.teacherIds(ctx).indexOf(rec.teacherId) > -1;
    var isAdmin = ctx.perms.indexOf('*') > -1;
    if (!isOwner && !canReview && !isAdmin) throw new AppError('Anda tidak dibenarkan mengakses RPH ini.', 'FORBIDDEN');
    return { rec: rec, isOwner: isOwner, canReview: canReview || (isAdmin && !isOwner) };
  }

  function owned(rphId, ctx) {
    var a = access(rphId, ctx);
    if (!a.isOwner) throw new AppError('Hanya guru pemilik boleh mengubah RPH ini.', 'FORBIDDEN');
    return a.rec;
  }

  /** Sanitises the editable content fields of a payload. */
  function cleanContent(data) {
    var out = {};
    CONTENT_FIELDS.forEach(function (f) { if (data[f] !== undefined) out[f] = Utils.clean(data[f], RPH_EDITABLE_FIELDS[f]); });
    NUMBER_FIELDS.forEach(function (f) { if (data[f] !== undefined) out[f] = Utils.int(data[f], 0, 500); });
    return out;
  }

  function validateNumbers(r) {
    var t = r.studentsTotal, a = r.studentsAchieved, n = r.studentsNotAchieved;
    if (t !== null && t !== undefined && a !== null && a !== undefined) {
      if (a > t) throw new AppError('Bilangan murid menguasai melebihi jumlah murid.', 'VALIDATION');
      if (n === null || n === undefined || n === '') r.studentsNotAchieved = t - a;
      else if (a + n > t) throw new AppError('Jumlah murid menguasai dan belum menguasai melebihi jumlah murid.', 'VALIDATION');
    }
  }

  function snapshot(r) {
    var s = Utils.pick(r, ['date', 'startTime', 'endTime', 'subjectId', 'classId', 'status'].concat(CONTENT_FIELDS, NUMBER_FIELDS));
    return s;
  }

  function contentChanged(before, after) {
    return CONTENT_FIELDS.concat(NUMBER_FIELDS, ['date', 'startTime', 'endTime', 'classId', 'subjectId']).some(function (f) {
      return String(before[f] === null || before[f] === undefined ? '' : before[f]) !== String(after[f] === null || after[f] === undefined ? '' : after[f]);
    });
  }

  /** Appends a version when content changed (autosaves are throttled). Must run inside lock. */
  function addVersion(rec, ctx, note, force) {
    var last = DB.all('RPH_VERSIONS', function (v) { return v.rphId === rec.rphId; }).sort(function (a, b) { return b.versionNo - a.versionNo; })[0];
    if (!force && last && note === 'Auto-simpan') {
      var mins = (new Date(Utils.now().replace(' ', 'T')) - new Date(String(last.createdAt).replace(' ', 'T'))) / 60000;
      if (mins < VERSION_MIN_GAP_MIN) return rec.versionNo || 0;
    }
    var no = (last ? last.versionNo : 0) + 1;
    DB.insert('RPH_VERSIONS', { rphId: rec.rphId, versionNo: no, snapshot: snapshot(rec), changeNote: note || 'Disimpan', createdBy: ctx.user.userId, createdAt: Utils.now() });
    return no;
  }

  function missingRequired(r) {
    var req = Utils.csv(Settings.get('rph.requiredFields')).filter(function (f) { return RPH_RETIRED_FIELDS.indexOf(f) === -1; });
    var missing = req.filter(function (f) { return !r[f] || String(r[f]).trim() === ''; }).map(function (f) { return RPH_FIELD_LABELS[f] || f; });
    ['date', 'startTime', 'endTime', 'subjectId', 'classId'].forEach(function (f) { if (!r[f]) missing.push(f); });
    return missing;
  }

  function hasContent(r) {
    return CONTENT_FIELDS.some(function (f) { return r[f] && String(r[f]).trim() !== ''; });
  }

  /** Review actions a teacher creates on their own RPH (submitting / withdrawing). */
  var OWN_ACTIONS = ['SUBMITTED', 'RESUBMITTED', 'WITHDRAWN'];

  /**
   * A draft may be deleted when no reviewer has acted on it (only the teacher's own submit/withdraw
   * entries exist). Review history rows are never deleted.
   */
  function deletable(rec, reviews) {
    if (rec.status !== 'DRAFT' && rec.status !== 'PENDING') return false;
    return reviews.every(function (v) { return OWN_ACTIONS.indexOf(v.action) > -1; });
  }

  function reviewsOf(rphId) { return DB.all('RPH_REVIEWS', function (v) { return v.rphId === rphId; }); }

  /** Submits one record. Must run inside the lock. Returns the updated record. */
  function submitLocked(rphId, ctx, note) {
    var rec = owned(rphId, ctx);
    if (RPH_SUBMITTED_SET.indexOf(rec.status) > -1 && rec.status !== 'REVISION_REQUIRED') throw new AppError('RPH ini telah dihantar.', 'ALREADY_SUBMITTED');
    if (RPH_EDITABLE_SET.indexOf(rec.status) === -1) throw new AppError('RPH tidak boleh dihantar dalam status semasa.', 'INVALID_STATE');
    var missing = missingRequired(rec);
    if (missing.length) throw new AppError('RPH belum lengkap. Sila lengkapkan: ' + missing.join(', '), 'INCOMPLETE', { missing: missing });
    var maxAhead = Number(Settings.get('rph.allowSubmitFutureDays')) || 14;
    if (Utils.diffDays(Utils.today(), rec.date) > maxAhead) throw new AppError('RPH hanya boleh dihantar ' + maxAhead + ' hari sebelum tarikh PdP.', 'TOO_EARLY');
    var from = rec.status;
    var now = Utils.now();
    rec.status = RPH_STATUS.SUBMITTED;
    var v = addVersion(rec, ctx, from === 'REVISION_REQUIRED' ? 'Dihantar semula' : 'Dihantar', true);
    var result = DB.update('RPH_RECORDS', rec.rphId, { status: RPH_STATUS.SUBMITTED, submittedAt: now, versionNo: v, updatedBy: ctx.user.userId });
    DB.insert('RPH_REVIEWS', { rphId: rec.rphId, teacherId: rec.teacherId, reviewerId: ctx.user.userId, reviewerName: ctx.user.name,
      action: from === 'REVISION_REQUIRED' ? 'RESUBMITTED' : 'SUBMITTED', fromStatus: from, toStatus: RPH_STATUS.SUBMITTED, comments: Utils.clean(note, 500), rphVersionNo: v, createdAt: now });
    return result;
  }

  /** Resolves the records a bulk action applies to: explicit ids, or the teacher's RPH in [from, to]. */
  function bulkTargets(p, ctx, statuses) {
    var teacher = Auth.requireTeacher(ctx);
    if (Array.isArray(p.rphIds) && p.rphIds.length) {
      if (p.rphIds.length > 150) throw new AppError('Maksimum 150 RPH bagi setiap tindakan.', 'VALIDATION');
      return p.rphIds.map(function (id) { return DB.get('RPH_RECORDS', String(id)) || { rphId: String(id), missingRecord: true }; });
    }
    if (!Utils.isDate(p.from) || !Utils.isDate(p.to) || p.to < p.from) throw new AppError('Julat tarikh tidak sah.', 'VALIDATION');
    if (Utils.diffDays(p.from, p.to) > 31) throw new AppError('Julat maksimum 31 hari.', 'VALIDATION');
    return DB.all('RPH_RECORDS', function (r) { return r.teacherId === teacher.teacherId && r.date >= p.from && r.date <= p.to && (!statuses || statuses.indexOf(r.status) > -1); })
      .sort(function (a, b) { return a.date === b.date ? (a.startTime < b.startTime ? -1 : 1) : (a.date < b.date ? -1 : 1); });
  }

  function itemInfo(r, lk) {
    return { rphId: r.rphId, date: r.date || '', day: r.day || (r.date ? Utils.dayName(r.date) : ''), startTime: r.startTime || '', endTime: r.endTime || '',
      subjectName: lk.subjects[r.subjectId] ? lk.subjects[r.subjectId].name : '', className: lk.classes[r.classId] ? lk.classes[r.classId].name : '', topic: r.topic || '', status: r.status || '' };
  }

  var api = {
    CONTENT_FIELDS: CONTENT_FIELDS,
    missingRequired: missingRequired,

    /**
     * Teacher's RPH list with filters. Includes expected slots without a record (status NONE)
     * so teachers see what is still missing.
     */
    list: function (p, ctx) {
      var teacher = Auth.requireTeacher(ctx);
      var today = Utils.today();
      var range = p.view === 'week' ? Utils.weekRange(p.date || today, Settings.get('academic.weekStartDay')) : Utils.monthRange(p.date || today);
      var from = Utils.isDate(p.from) ? p.from : range.from;
      var to = Utils.isDate(p.to) ? p.to : range.to;
      if (Utils.diffDays(from, to) > 400) throw new AppError('Julat tarikh terlalu panjang.', 'VALIDATION');
      var lk = lookups();
      var slots = Compliance.slotsForTeacher(teacher.teacherId, from, to);
      var slotByKey = Utils.indexBy(slots, 'slotKey');
      var revBy = {};
      DB.all('RPH_REVIEWS', function (v) { return v.teacherId === teacher.teacherId; }).forEach(function (v) { (revBy[v.rphId] = revBy[v.rphId] || []).push(v); });
      var rows = DB.all('RPH_RECORDS', function (r) { return r.teacherId === teacher.teacherId && r.date >= from && r.date <= to; }).map(function (r) {
        var s = slotByKey[r.slotKey];
        var light = Utils.pick(r, ['rphId', 'date', 'day', 'startTime', 'endTime', 'subjectId', 'classId', 'topic', 'status', 'submittedAt', 'reviewerName', 'reviewedAt', 'versionNo', 'aiAssisted', 'updatedAt', 'reflection', 'sessionId', 'slotKey']);
        light.hasReflection = !!(r.reflection && r.reflection.trim());
        delete light.reflection;
        light.missing = s ? s.missing : false;
        light.expected = !!s;
        light.canDelete = deletable(r, revBy[r.rphId] || []);
        light.canWithdraw = r.status === RPH_STATUS.SUBMITTED;
        light.canSubmit = RPH_EDITABLE_SET.indexOf(r.status) > -1;
        return decorate(light, lk);
      });
      var withRecord = {};
      rows.forEach(function (r) { withRecord[r.slotKey] = true; });
      slots.filter(function (s) { return !withRecord[s.slotKey]; }).forEach(function (s) {
        rows.push(decorate({ rphId: null, date: s.date, day: s.day, startTime: s.startTime, endTime: s.endTime, subjectId: s.subjectId, classId: s.classId,
          sessionId: s.sessionId, slotKey: s.slotKey, topic: '', status: 'NONE', missing: s.missing, expected: true }, lk));
      });
      if (p.status === 'MISSING') rows = rows.filter(function (r) { return r.missing; });
      else if (p.status) rows = rows.filter(function (r) { return r.status === p.status; });
      if (p.subjectId) rows = rows.filter(function (r) { return r.subjectId === p.subjectId; });
      if (p.classId) rows = rows.filter(function (r) { return r.classId === p.classId; });
      if (p.q) { var q = String(p.q).toLowerCase(); rows = rows.filter(function (r) { return (r.topic + ' ' + r.subjectName + ' ' + r.className).toLowerCase().indexOf(q) > -1; }); }
      rows.sort(function (a, b) { return a.date === b.date ? (a.startTime < b.startTime ? -1 : 1) : (a.date < b.date ? -1 : 1); });
      return { from: from, to: to, rows: rows, summary: Compliance.summarize(slots) };
    },

    get: function (p, ctx) {
      var a = access(p.rphId, ctx);
      var lk = lookups();
      var r = decorate(a.rec, lk);
      var teacher = DB.get('TEACHERS', r.teacherId);
      var tu = teacher ? DB.get('USERS', teacher.userId) : null;
      r.teacherName = tu ? tu.name : '';
      r.reviews = DB.all('RPH_REVIEWS', function (v) { return v.rphId === r.rphId; }).sort(function (x, y) { return x.createdAt < y.createdAt ? 1 : -1; });
      r.materialsFiles = DB.all('TEACHING_MATERIALS', function (m) { return m.rphId === r.rphId; }).map(function (m) { return Utils.pick(m, ['materialId', 'title', 'fileName', 'link', 'mimeType']); });
      r.permissions = {
        isOwner: a.isOwner,
        canEdit: a.isOwner && RPH_EDITABLE_SET.indexOf(r.status) > -1,
        canEditReflection: a.isOwner,
        canSubmit: a.isOwner && RPH_EDITABLE_SET.indexOf(r.status) > -1,
        canDelete: a.isOwner && deletable(r, r.reviews),
        canWithdraw: a.isOwner && r.status === RPH_STATUS.SUBMITTED,
        canReview: a.canReview && ['SUBMITTED', 'UNDER_REVIEW'].indexOf(r.status) > -1 && Auth.can(ctx, 'review.rph'),
        canApprove: a.canReview && ['SUBMITTED', 'UNDER_REVIEW'].indexOf(r.status) > -1 && Auth.can(ctx, 'review.approve')
      };
      r.missingRequired = missingRequired(r);
      if (a.isOwner && r.permissions.canEdit) { try { r.rpt = RPT.resolver()(r.teacherId, r.subjectId, r.classId, r.date); } catch (e) { r.rpt = null; } }
      return r;
    },

    /**
     * Daily RPH: all of the teacher's RPH on one date (one per class), with full content, so the
     * day can be edited, generated with AI, submitted and printed as one page. Slots from the
     * timetable without a record are generated first (p.generate !== false).
     */
    day: function (p, ctx) {
      var teacher = Auth.requireTeacher(ctx);
      if (!Utils.isDate(p.date)) throw new AppError('Tarikh tidak sah.', 'VALIDATION');
      var gen = null;
      var pendingSlots = Compliance.slotsForTeacher(teacher.teacherId, p.date, p.date).filter(function (x) { return !x.rphId; }).length;
      if (p.generate !== false && pendingSlots) gen = Scheduler.generateForTeacher({ from: p.date, to: p.date }, ctx);
      var lk = lookups();
      var revBy = {};
      DB.all('RPH_REVIEWS', function (v) { return v.teacherId === teacher.teacherId; }).forEach(function (v) { (revBy[v.rphId] = revBy[v.rphId] || []).push(v); });
      var slots = Utils.indexBy(Compliance.slotsForTeacher(teacher.teacherId, p.date, p.date), 'slotKey');
      var rows = DB.all('RPH_RECORDS', function (r) { return r.teacherId === teacher.teacherId && r.date === p.date; })
        .sort(function (a, b) { return a.startTime < b.startTime ? -1 : 1; })
        .map(function (r0) {
          var r = decorate(JSON.parse(JSON.stringify(r0)), lk);
          var reviews = (revBy[r.rphId] || []).sort(function (x, y) { return x.createdAt < y.createdAt ? 1 : -1; });
          var last = reviews.filter(function (v) { return ['REVISION_REQUIRED', 'APPROVED', 'COMMENT'].indexOf(v.action) > -1; })[0];
          r.lastReview = last ? Utils.pick(last, ['action', 'reviewerName', 'comments', 'createdAt']) : null;
          r.missing = slots[r.slotKey] ? slots[r.slotKey].missing : false;
          r.permissions = { canEdit: RPH_EDITABLE_SET.indexOf(r.status) > -1, canSubmit: RPH_EDITABLE_SET.indexOf(r.status) > -1,
            canWithdraw: r.status === RPH_STATUS.SUBMITTED, canDelete: deletable(r, reviews) };
          r.missingRequired = missingRequired(r);
          return r;
        });
      var reason = '';
      if (!rows.length) {
        if (!Calendar.isTeachingDay(p.date)) reason = 'Bukan hari persekolahan (cuti / hujung minggu / tiada PdP mengikut Takwim).';
        else if (!DB.find('TIMETABLE_SESSIONS', function (x) { return x.status === 'ACTIVE' && x.teacherId === teacher.teacherId; })) reason = 'Jadual waktu anda masih kosong. Isi Jadual Waktu dahulu.';
        else reason = 'Tiada kelas dalam jadual waktu anda pada hari ini.';
      }
      return { date: p.date, day: Utils.dayName(p.date), week: Weeks.no(p.date), teachingDay: Calendar.isTeachingDay(p.date), rows: rows, generated: gen ? gen.created : 0, reason: reason };
    },

    /**
     * Saves several RPH in one request (daily page). Editable records are saved as drafts;
     * for records that are no longer editable only the reflection part is saved.
     */
    saveMany: function (p, ctx) {
      var items = (p.items || []).slice(0, 20);
      var REFL = ['reflection', 'followUp', 'studentsTotal', 'studentsAchieved', 'studentsNotAchieved'];
      return { results: items.map(function (it) {
        try {
          var rec = owned(it.rphId, ctx);
          var data = it.data || {};
          if (RPH_EDITABLE_SET.indexOf(rec.status) > -1) {
            var r = api.save({ rphId: it.rphId, data: data, autosave: !!p.autosave, changeNote: p.changeNote }, ctx);
            return { rphId: it.rphId, ok: true, status: r.status, versionNo: r.versionNo, missingRequired: r.missingRequired };
          }
          var changed = REFL.some(function (f) { return data[f] !== undefined && String(data[f] === null ? '' : data[f]) !== String(rec[f] === null || rec[f] === undefined ? '' : rec[f]); });
          if (!changed) return { rphId: it.rphId, ok: true, status: rec.status, unchanged: true };
          if (!String(data.reflection || '').trim()) return { rphId: it.rphId, ok: false, error: 'RPH ini telah dihantar; hanya refleksi boleh dikemas kini (isi refleksi).' };
          var rr = api.saveReflection({ rphId: it.rphId, reflection: data.reflection, followUp: data.followUp, studentsTotal: data.studentsTotal, studentsAchieved: data.studentsAchieved, studentsNotAchieved: data.studentsNotAchieved }, ctx);
          return { rphId: it.rphId, ok: true, status: rr.status, versionNo: rr.versionNo };
        } catch (e) { return { rphId: it.rphId, ok: false, error: e.message, code: e.code }; }
      }) };
    },

    /** Create or update (draft / autosave). */
    save: function (p, ctx) {
      var teacher = Auth.requireTeacher(ctx);
      var data = p.data || {};
      var content = cleanContent(data);
      var meta = {};
      if (data.date !== undefined) meta.date = Utils.toDateStr(data.date);
      if (data.startTime !== undefined) meta.startTime = Utils.toTimeStr(data.startTime);
      if (data.endTime !== undefined) meta.endTime = Utils.toTimeStr(data.endTime);
      if (data.subjectId !== undefined) meta.subjectId = data.subjectId;
      if (data.classId !== undefined) meta.classId = data.classId;
      var note = p.autosave ? 'Auto-simpan' : (Utils.clean(p.changeNote, 200) || 'Disimpan');
      var saved;
      DB.withLock(function () {
        var before = p.rphId ? owned(p.rphId, ctx) : null;
        if (before && RPH_EDITABLE_SET.indexOf(before.status) === -1) throw new AppError('RPH berstatus ' + before.status + ' tidak boleh disunting.', 'NOT_EDITABLE');
        var next = before ? JSON.parse(JSON.stringify(before)) : { teacherId: teacher.teacherId, status: RPH_STATUS.DRAFT, versionNo: 0, createdBy: ctx.user.userId };
        Object.keys(meta).forEach(function (k) { next[k] = meta[k]; });
        Object.keys(content).forEach(function (k) { next[k] = content[k]; });
        if (data.aiAssisted) next.aiAssisted = true;
        // Validate scheduling fields
        if (!Utils.isDate(next.date)) throw new AppError('Tarikh tidak sah.', 'VALIDATION');
        if (!Utils.isTime(next.startTime) || !Utils.isTime(next.endTime)) throw new AppError('Masa tidak sah.', 'VALIDATION');
        if (Utils.timeToMinutes(next.endTime) <= Utils.timeToMinutes(next.startTime)) throw new AppError('Masa tamat mesti selepas masa mula.', 'VALIDATION');
        if (!next.subjectId || !DB.get('SUBJECTS', next.subjectId)) throw new AppError('Sila pilih subjek yang sah.', 'VALIDATION');
        if (!next.classId || !DB.get('CLASSES', next.classId)) throw new AppError('Sila pilih kelas yang sah.', 'VALIDATION');
        validateNumbers(next);
        next.day = Utils.dayName(next.date);
        next.slotKey = Compliance.slotKey(teacher.teacherId, next.date, next.startTime, next.classId);
        var dup = DB.find('RPH_RECORDS', function (r) { return r.slotKey === next.slotKey && r.rphId !== (before ? before.rphId : ''); });
        if (dup) throw new AppError('RPH untuk kelas dan masa ini sudah wujud (' + Utils.displayDate(next.date) + ' ' + next.startTime + ').', 'DUPLICATE', { rphId: dup.rphId });
        if (next.status === RPH_STATUS.PENDING && hasContent(next)) next.status = RPH_STATUS.DRAFT;
        next.updatedBy = ctx.user.userId;
        if (before) {
          if (!contentChanged(before, next)) { saved = before; return; }
          next.versionNo = addVersion(next, ctx, note, false);
          saved = DB.update('RPH_RECORDS', before.rphId, next);
          if (!p.autosave) Audit.log(ctx, 'RPH_UPDATE', 'RPH_RECORDS', before.rphId, Audit.diff(before, next, ['date', 'startTime', 'classId', 'subjectId', 'topic', 'status']));
        } else {
          saved = DB.insert('RPH_RECORDS', next);
          var v = addVersion(saved, ctx, 'Dicipta', true);
          saved = DB.update('RPH_RECORDS', saved.rphId, { versionNo: v });
          Audit.log(ctx, 'RPH_CREATE', 'RPH_RECORDS', saved.rphId, { date: saved.date, classId: saved.classId, subjectId: saved.subjectId });
        }
      });
      return { rphId: saved.rphId, status: saved.status, versionNo: saved.versionNo, updatedAt: saved.updatedAt, missingRequired: missingRequired(saved) };
    },

    /** Submits for review. Protected against duplicate submissions (state re-checked inside the lock). */
    submit: function (p, ctx) {
      var result;
      DB.withLock(function () { result = submitLocked(p.rphId, ctx, p.note); });
      Audit.log(ctx, 'RPH_SUBMIT', 'RPH_RECORDS', result.rphId, { date: result.date, versionNo: result.versionNo });
      var reviewers = Scope.reviewersOf(result.teacherId);
      var lk = lookups(); decorate(result, lk);
      Notify.sendMany(reviewers, 'RPH_SUBMITTED', 'RPH baharu untuk disemak',
        ctx.user.name + ' menghantar RPH ' + result.subjectName + ' (' + result.className + ') bagi ' + Utils.displayDate(result.date) + '.', '#/review/' + result.rphId);
      return { rphId: result.rphId, status: result.status, submittedAt: result.submittedAt };
    },

    /**
     * Bulk / weekly submission. p.rphIds, or p.from + p.to (e.g. Sunday–Thursday) for all of the
     * teacher's editable RPH in that range. Each record is validated on its own: complete ones are
     * submitted, the rest are reported with the reason. p.dryRun only checks (nothing is written).
     * Reviewers get one notification for the whole batch.
     */
    submitMany: function (p, ctx) {
      var teacher = Auth.requireTeacher(ctx);
      var lk = lookups();
      var targets = bulkTargets(p, ctx, RPH_EDITABLE_SET);
      var maxAhead = Number(Settings.get('rph.allowSubmitFutureDays')) || 14;
      var out = { submitted: [], ready: [], skipped: [], notGenerated: 0, dryRun: !!p.dryRun };
      if (!p.rphIds && p.from) {
        out.notGenerated = Compliance.slotsForTeacher(teacher.teacherId, p.from, p.to).filter(function (s) { return !s.rphId; }).length;
      }
      targets.forEach(function (r) {
        var info = itemInfo(r, lk);
        if (r.missingRecord) { info.reason = 'RPH tidak dijumpai.'; out.skipped.push(info); return; }
        if (p.dryRun) {
          try {
            if (r.teacherId !== teacher.teacherId) throw new AppError('Bukan RPH anda.', 'FORBIDDEN');
            if (RPH_EDITABLE_SET.indexOf(r.status) === -1) throw new AppError('Telah dihantar.', 'ALREADY_SUBMITTED');
            var missing = missingRequired(r);
            if (missing.length) { info.missing = missing; throw new AppError('Belum lengkap: ' + missing.join(', '), 'INCOMPLETE'); }
            if (Utils.diffDays(Utils.today(), r.date) > maxAhead) throw new AppError('Terlalu awal (had ' + maxAhead + ' hari).', 'TOO_EARLY');
            out.ready.push(info);
          } catch (e) { info.reason = e.message; out.skipped.push(info); }
          return;
        }
        try {
          var res;
          DB.withLock(function () { res = submitLocked(r.rphId, ctx, p.note); });
          info.status = res.status; out.submitted.push(info);
        } catch (e) { info.reason = e.message; if (e.details && e.details.missing) info.missing = e.details.missing; out.skipped.push(info); }
      });
      if (!p.dryRun && out.submitted.length) {
        var dates = out.submitted.map(function (x) { return x.date; }).sort();
        Audit.log(ctx, 'RPH_SUBMIT_BULK', 'RPH_RECORDS', '', { count: out.submitted.length, from: dates[0], to: dates[dates.length - 1], rphIds: out.submitted.map(function (x) { return x.rphId; }).slice(0, 60) });
        var range = dates[0] === dates[dates.length - 1] ? Utils.displayDate(dates[0]) : Utils.displayDate(dates[0]) + ' – ' + Utils.displayDate(dates[dates.length - 1]);
        Notify.sendMany(Scope.reviewersOf(teacher.teacherId), 'RPH_SUBMITTED', out.submitted.length + ' RPH baharu untuk disemak',
          ctx.user.name + ' menghantar ' + out.submitted.length + ' RPH bagi ' + range + '.', '#/review-week/' + teacher.teacherId + '/' + Utils.weekRange(dates[0], Settings.get('academic.weekStartDay')).from);
      }
      return out;
    },

    /**
     * Withdraws a submitted RPH the reviewer has not started (SUBMITTED → DRAFT) so the teacher can
     * edit or delete it. Accepts p.rphId or p.rphIds. A WITHDRAWN entry is appended to the history.
     */
    withdraw: function (p, ctx) {
      var ids = p.rphIds && p.rphIds.length ? p.rphIds.slice(0, 150) : [p.rphId];
      var out = { withdrawn: [], skipped: [] };
      ids.forEach(function (id) {
        try {
          DB.withLock(function () {
            var rec = owned(id, ctx);
            if (rec.status === RPH_STATUS.UNDER_REVIEW) throw new AppError('Penyemak sudah mula menyemak RPH ini.', 'INVALID_STATE');
            if (rec.status !== RPH_STATUS.SUBMITTED) throw new AppError('Hanya RPH berstatus "Dihantar" boleh ditarik balik.', 'INVALID_STATE');
            var now = Utils.now();
            rec.status = RPH_STATUS.DRAFT;
            var v = addVersion(rec, ctx, 'Ditarik balik', true);
            DB.update('RPH_RECORDS', rec.rphId, { status: RPH_STATUS.DRAFT, submittedAt: '', versionNo: v, updatedBy: ctx.user.userId });
            DB.insert('RPH_REVIEWS', { rphId: rec.rphId, teacherId: rec.teacherId, reviewerId: ctx.user.userId, reviewerName: ctx.user.name,
              action: 'WITHDRAWN', fromStatus: RPH_STATUS.SUBMITTED, toStatus: RPH_STATUS.DRAFT, comments: Utils.clean(p.note, 500), rphVersionNo: v, createdAt: now });
          });
          out.withdrawn.push(id);
        } catch (e) { if (!p.rphIds) throw e; out.skipped.push({ rphId: id, reason: e.message }); }
      });
      if (out.withdrawn.length) Audit.log(ctx, 'RPH_WITHDRAW', 'RPH_RECORDS', out.withdrawn.length === 1 ? out.withdrawn[0] : '', { count: out.withdrawn.length, rphIds: out.withdrawn.slice(0, 60) });
      return out;
    },

    /** Deletes an eligible draft (no reviewer action on it). Review history rows are kept. */
    remove: function (p, ctx) {
      var rec;
      DB.withLock(function () {
        rec = owned(p.rphId, ctx);
        if (rec.status !== 'DRAFT' && rec.status !== 'PENDING') throw new AppError('Hanya RPH draf boleh dipadam. Tarik balik RPH yang telah dihantar dahulu.', 'NOT_DELETABLE');
        if (!deletable(rec, reviewsOf(rec.rphId))) throw new AppError('RPH yang telah disemak oleh penyemak tidak boleh dipadam.', 'NOT_DELETABLE');
        var versions = DB.all('RPH_VERSIONS', function (v) { return v.rphId === rec.rphId; }).map(function (v) { return v.versionId; });
        if (versions.length) DB.removeMany('RPH_VERSIONS', versions);
        DB.remove('RPH_RECORDS', rec.rphId);
      });
      Audit.log(ctx, 'RPH_DELETE', 'RPH_RECORDS', rec.rphId, { date: rec.date, classId: rec.classId, topic: rec.topic });
      return true;
    },

    /** Bulk delete of eligible drafts; ineligible ones are reported, not deleted. */
    removeMany: function (p, ctx) {
      var ids = (p.rphIds || []).slice(0, 150);
      if (!ids.length) throw new AppError('Tiada RPH dipilih.', 'VALIDATION');
      var out = { deleted: [], skipped: [] };
      ids.forEach(function (id) {
        try { api.remove({ rphId: id }, ctx); out.deleted.push(id); } catch (e) { out.skipped.push({ rphId: id, reason: e.message }); }
      });
      return out;
    },

    /**
     * Copies content of an RPH into other slots.
     *  p.sourceId
     *  p.targetRphIds  – existing records (PENDING / empty DRAFT, or any editable with p.overwrite)
     *  p.newTargets    – [{date,startTime,endTime,classId,subjectId}] create new DRAFT records
     */
    duplicate: function (p, ctx) {
      var teacher = Auth.requireTeacher(ctx);
      var src = owned(p.sourceId, ctx);
      var fields = CONTENT_FIELDS.filter(function (f) { return ['reflection', 'followUp'].indexOf(f) === -1; });
      var copy = {}; fields.forEach(function (f) { copy[f] = src[f]; });
      var result = { updated: [], created: [], skipped: [] };
      (p.targetRphIds || []).forEach(function (id) {
        try {
          DB.withLock(function () {
            var t = owned(id, ctx);
            if (RPH_EDITABLE_SET.indexOf(t.status) === -1) throw new AppError('Status ' + t.status, 'NOT_EDITABLE');
            if (hasContent(t) && !p.overwrite) throw new AppError('Sudah mempunyai kandungan', 'HAS_CONTENT');
            var patch = JSON.parse(JSON.stringify(copy));
            patch.status = t.status === 'PENDING' ? 'DRAFT' : t.status;
            patch.aiAssisted = !!src.aiAssisted;
            var merged = Object.assign({}, t, patch);
            patch.versionNo = addVersion(merged, ctx, 'Disalin daripada ' + src.rphId, true);
            DB.update('RPH_RECORDS', id, patch);
          });
          result.updated.push(id);
        } catch (e) { result.skipped.push({ id: id, reason: e.message }); }
      });
      (p.newTargets || []).forEach(function (t, i) {
        try {
          var data = Object.assign({}, copy, { date: t.date, startTime: t.startTime || src.startTime, endTime: t.endTime || src.endTime, classId: t.classId || src.classId, subjectId: t.subjectId || src.subjectId, aiAssisted: src.aiAssisted });
          var r = api.save({ data: data, changeNote: 'Disalin daripada ' + src.rphId }, ctx);
          result.created.push(r.rphId);
        } catch (e) { result.skipped.push({ index: i, reason: e.message }); }
      });
      Audit.log(ctx, 'RPH_DUPLICATE', 'RPH_RECORDS', src.rphId, { updated: result.updated.length, created: result.created.length });
      return result;
    },

    versions: function (p, ctx) {
      access(p.rphId, ctx);
      var users = Utils.indexBy(DB.all('USERS'), 'userId');
      return DB.all('RPH_VERSIONS', function (v) { return v.rphId === p.rphId; }).sort(function (a, b) { return b.versionNo - a.versionNo; }).map(function (v) {
        v.createdByName = users[v.createdBy] ? users[v.createdBy].name : v.createdBy;
        return v;
      });
    },

    restoreVersion: function (p, ctx) {
      var ver = DB.get('RPH_VERSIONS', p.versionId);
      if (!ver) throw new AppError('Versi tidak dijumpai.', 'NOT_FOUND');
      var snap = ver.snapshot || {};
      var data = {};
      CONTENT_FIELDS.concat(NUMBER_FIELDS).forEach(function (f) { if (snap[f] !== undefined) data[f] = snap[f]; });
      return api.save({ rphId: ver.rphId, data: data, changeNote: 'Dipulihkan daripada versi ' + ver.versionNo }, ctx);
    },

    /**
     * Saves the teaching reflection (allowed in any status: reflection is written after teaching,
     * often after approval). The raw teacher input and AI draft are kept in RPH_REFLECTIONS.
     */
    saveReflection: function (p, ctx) {
      var out;
      DB.withLock(function () {
        var rec = owned(p.rphId, ctx);
        var patch = {
          reflection: Utils.clean(p.reflection, RPH_EDITABLE_FIELDS.reflection),
          followUp: Utils.clean(p.followUp, RPH_EDITABLE_FIELDS.followUp),
          studentsTotal: Utils.int(p.studentsTotal, 0, 500),
          studentsAchieved: Utils.int(p.studentsAchieved, 0, 500),
          studentsNotAchieved: Utils.int(p.studentsNotAchieved, 0, 500)
        };
        if (!patch.reflection) throw new AppError('Sila isi refleksi.', 'VALIDATION');
        var merged = Object.assign({}, rec, patch);
        validateNumbers(merged);
        patch.studentsNotAchieved = merged.studentsNotAchieved;
        if (rec.status === 'PENDING') patch.status = 'DRAFT';
        patch.versionNo = addVersion(merged, ctx, 'Refleksi dikemas kini', true);
        patch.updatedBy = ctx.user.userId;
        if (p.aiAssisted) patch.aiAssisted = true;
        out = DB.update('RPH_RECORDS', rec.rphId, patch);
        DB.insert('RPH_REFLECTIONS', { rphId: rec.rphId, teacherId: rec.teacherId, inputNotes: Utils.clean(p.inputNotes, 3000),
          studentsTotal: patch.studentsTotal, studentsAchieved: patch.studentsAchieved, generatedText: Utils.clean(p.generatedText, 3000),
          finalText: patch.reflection, aiAssisted: !!p.aiAssisted, warnings: Utils.clean(p.warnings, 1000), createdAt: Utils.now() });
      });
      Audit.log(ctx, 'RPH_REFLECTION', 'RPH_RECORDS', out.rphId, { aiAssisted: !!p.aiAssisted });
      return { rphId: out.rphId, status: out.status, versionNo: out.versionNo };
    }
  };
  return api;
})();

/** Teaching materials (BBM) – files in Drive or external links. */
var Materials = {
  list: function (p, ctx) {
    var teacher = Auth.requireTeacher(ctx);
    var subjects = Utils.indexBy(DB.all('SUBJECTS'), 'subjectId');
    var classes = Utils.indexBy(DB.all('CLASSES'), 'classId');
    return DB.all('TEACHING_MATERIALS', function (m) {
      return m.teacherId === teacher.teacherId && (!p.rphId || m.rphId === p.rphId) && (!p.subjectId || m.subjectId === p.subjectId);
    }).map(function (m) {
      m.subjectName = subjects[m.subjectId] ? subjects[m.subjectId].name : '';
      m.className = classes[m.classId] ? classes[m.classId].name : '';
      return m;
    }).sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
  },

  save: function (p, ctx) {
    var teacher = Auth.requireTeacher(ctx);
    var data = { title: Utils.clean(p.title, 200), description: Utils.clean(p.description, 1000), subjectId: p.subjectId || '',
      classId: p.classId || '', rphId: p.rphId || '', link: Utils.clean(p.link, 500) };
    Utils.require(data, ['title'], { title: 'Tajuk bahan' });
    if (data.link && !/^https?:\/\//i.test(data.link)) throw new AppError('Pautan mesti bermula dengan http:// atau https://', 'VALIDATION');
    if (data.rphId) { var r = DB.get('RPH_RECORDS', data.rphId); if (!r || r.teacherId !== teacher.teacherId) throw new AppError('RPH tidak sah.', 'VALIDATION'); }
    if (p.file && p.file.base64) {
      var f = Files.save(p.file, 'Materials', 'material');
      data.fileId = f.fileId; data.fileName = f.name; data.mimeType = f.mimeType; data.fileSize = f.size;
    }
    if (!data.fileId && !data.link && !p.materialId) throw new AppError('Sila muat naik fail atau masukkan pautan.', 'VALIDATION');
    var row;
    DB.withLock(function () {
      if (p.materialId) {
        var before = DB.get('TEACHING_MATERIALS', p.materialId);
        if (!before || before.teacherId !== teacher.teacherId) throw new AppError('Bahan tidak dijumpai.', 'NOT_FOUND');
        if (data.fileId && before.fileId) Files.trash(before.fileId);
        if (!data.fileId) { delete data.fileId; }
        row = DB.update('TEACHING_MATERIALS', p.materialId, data);
      } else {
        data.teacherId = teacher.teacherId;
        row = DB.insert('TEACHING_MATERIALS', data);
      }
    });
    Audit.log(ctx, p.materialId ? 'MATERIAL_UPDATE' : 'MATERIAL_CREATE', 'TEACHING_MATERIALS', row.materialId, { title: data.title });
    return row;
  },

  remove: function (p, ctx) {
    var teacher = Auth.requireTeacher(ctx);
    var m = DB.get('TEACHING_MATERIALS', p.materialId);
    if (!m || m.teacherId !== teacher.teacherId) throw new AppError('Bahan tidak dijumpai.', 'NOT_FOUND');
    DB.withLock(function () { DB.remove('TEACHING_MATERIALS', m.materialId); });
    if (m.fileId) Files.trash(m.fileId);
    Audit.log(ctx, 'MATERIAL_DELETE', 'TEACHING_MATERIALS', m.materialId, { title: m.title });
    return true;
  },

  download: function (p, ctx) {
    var m = DB.get('TEACHING_MATERIALS', p.materialId);
    if (!m) throw new AppError('Bahan tidak dijumpai.', 'NOT_FOUND');
    var own = ctx.teacher && m.teacherId === ctx.teacher.teacherId;
    if (!own) Scope.assertTeacher(ctx, m.teacherId);
    if (!m.fileId) return { link: m.link };
    return Files.base64(m.fileId);
  }
};
