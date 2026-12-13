/**
 * RPTService.js – Rancangan Pengajaran Tahunan (yearly teaching plan).
 *
 * A teacher uploads the RPT of a subject + form (tingkatan) for a year. The file is read
 * (CSV/Excel directly, PDF/image/Word through Gemini) into week rows:
 *   Minggu (from–to) • Tema • Tajuk • Standard Kandungan • Standard Pembelajaran
 * The teacher verifies/edits the rows before they are saved. Afterwards the Tajuk, Standard Kandungan and
 * Standard Pembelajaran of each RPH are filled automatically from the row of the RPH's school week
 * (see Weeks in CalendarService.js) – only into EMPTY fields, never over what the teacher wrote.
 */
var RPT = (function () {
  var FILL = { topic: 'topic', contentStandard: 'contentStandard', learningStandard: 'learningStandard' };
  var MAX_ENTRIES = 120;

  /* ---------- parsing ---------- */

  var HEAD = {
    week: /^(minggu|week|mgg|m)\b/,
    theme: /^(tema|bidang|bidang pembelajaran|modul|unit)\b/,
    topic: /^(tajuk|topik|kandungan tajuk|unit\s*\/\s*tajuk)\b/,
    contentStandard: /standard\s*kandungan|^sk\b|content standard/,
    learningStandard: /standard\s*pembelajaran|^sp\b|learning standard/,
    notes: /^(catatan|nota|cadangan aktiviti|aktiviti|notes?)\b/
  };

  /** "1", "1-2", "M3 – M4", "Minggu 5 hingga 6" → {from, to}; null when no number. */
  function parseWeeks(v) {
    var nums = String(v === null || v === undefined ? '' : v).match(/\d+/g);
    if (!nums) return null;
    var a = Number(nums[0]), b = nums.length > 1 ? Number(nums[1]) : a;
    if (b < a) b = a;
    if (a < 1 || a > 60 || b > 60) return null;
    return { from: a, to: b };
  }

  /** Rows (2-D array) with a header row → entries. Rows without a week inherit the previous week (merged cells). */
  function parseTable(rows) {
    rows = (rows || []).filter(function (r) { return r && r.some(function (c) { return String(c).trim(); }); });
    var hi = -1, map = null;
    for (var i = 0; i < Math.min(rows.length, 15) && hi < 0; i++) {
      var m = {};
      rows[i].forEach(function (c, j) {
        var t = String(c).trim().toLowerCase();
        Object.keys(HEAD).forEach(function (k) { if (m[k] === undefined && HEAD[k].test(t)) m[k] = j; });
      });
      if (m.week !== undefined && (m.contentStandard !== undefined || m.learningStandard !== undefined || m.topic !== undefined)) { hi = i; map = m; }
    }
    if (hi < 0) return [];
    var out = [], last = null;
    rows.slice(hi + 1).forEach(function (r) {
      var cell = function (k) { return map[k] === undefined ? '' : String(r[map[k]] === undefined || r[map[k]] === null ? '' : r[map[k]]).trim(); };
      var w = parseWeeks(cell('week'));
      var e = { theme: cell('theme'), topic: cell('topic'), contentStandard: cell('contentStandard'), learningStandard: cell('learningStandard'), notes: cell('notes') };
      if (!w && last && (e.contentStandard || e.learningStandard || e.topic)) {
        // continuation row of the previous week (merged "Minggu" cell)
        ['theme', 'topic', 'contentStandard', 'learningStandard', 'notes'].forEach(function (k) { if (e[k]) last[k] = last[k] ? last[k] + '\n' + e[k] : e[k]; });
        return;
      }
      if (!w) return;
      e.weekFrom = w.from; e.weekTo = w.to;
      out.push(e); last = e;
    });
    return out;
  }

  /** Cleans/validates entries (from a file or the verification table). */
  function clean(list, lenient) {
    if (!Array.isArray(list)) throw new AppError('Tiada baris RPT.', 'VALIDATION');
    if (lenient) list = list.slice(0, MAX_ENTRIES);
    if (list.length > MAX_ENTRIES) throw new AppError('Terlalu banyak baris RPT (maks ' + MAX_ENTRIES + ').', 'VALIDATION');
    return list.map(function (e, i) {
      var a = Utils.int(e.weekFrom, 0, 60), b = Utils.int(e.weekTo, 0, 60);
      if (!a && lenient) return null;
      if (!a) throw new AppError('Baris ' + (i + 1) + ': nombor minggu tidak sah.', 'VALIDATION');
      if (!b || b < a) b = a;
      return { weekFrom: a, weekTo: b, theme: Utils.clean(e.theme, 500), topic: Utils.clean(e.topic, 300),
        contentStandard: Utils.clean(e.contentStandard, 3000), learningStandard: Utils.clean(e.learningStandard, 5000), notes: Utils.clean(e.notes, 2000) };
    }).filter(function (e) { return e && (e.topic || e.contentStandard || e.learningStandard || e.theme); })
      .sort(function (x, y) { return x.weekFrom - y.weekFrom || x.weekTo - y.weekTo; });
  }

  /** Word (.docx) → plain text through a temporary Google Doc (needs the Drive advanced service). */
  function docxText(blob) {
    if (typeof Drive === 'undefined' || !Drive.Files) {
      throw new AppError('Fail Word memerlukan perkhidmatan lanjutan "Drive API". Simpan RPT sebagai PDF atau Excel, kemudian muat naik semula.', 'DRIVE_API_DISABLED');
    }
    var file = Drive.Files.create({ name: 'tmp-rpt-' + Date.now(), mimeType: 'application/vnd.google-apps.document' }, blob);
    try {
      var res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + file.id + '/export?mimeType=text%2Fplain',
        { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) throw new AppError('Fail Word tidak dapat dibaca (HTTP ' + res.getResponseCode() + '). Simpan sebagai PDF dan cuba lagi.', 'PARSE_FAILED');
      return res.getContentText().slice(0, 200000);
    } finally { try { DriveApp.getFileById(file.id).setTrashed(true); } catch (e) { /* ignore */ } }
  }

  function ownDoc(rptId, ctx) {
    var d = DB.get('RPT_DOCUMENTS', rptId);
    if (!d) throw new AppError('RPT tidak dijumpai.', 'NOT_FOUND');
    var teacher = ctx.teacher;
    if (!(teacher && d.teacherId === teacher.teacherId) && ctx.perms.indexOf('*') === -1) throw new AppError('RPT ini bukan milik anda.', 'FORBIDDEN');
    return d;
  }

  function decorateDoc(d, subjects, users, teachers) {
    var t = teachers[d.teacherId], u = t ? users[t.userId] : null;
    return { rptId: d.rptId, teacherId: d.teacherId, teacherName: u ? u.name : '', subjectId: d.subjectId, subjectName: subjects[d.subjectId] ? subjects[d.subjectId].name : '',
      form: d.form, year: d.year, title: d.title || '', fileName: d.fileName || '', sourceType: d.sourceType || '', entryCount: d.entryCount || 0, updatedAt: d.updatedAt, createdAt: d.createdAt };
  }

  /**
   * Resolver: (teacherId, subjectId, classId, date) → {week, entry, rptId, shared, ownerName} | null.
   * The teacher's own RPT is preferred; otherwise an RPT of the same subject/form/year uploaded by
   * another teacher (one RPT per panel is common) is used and marked as shared.
   */
  function resolver() {
    var docs = DB.all('RPT_DOCUMENTS');
    if (!docs.length) return function () { return null; };
    var classes = Utils.indexBy(DB.all('CLASSES'), 'classId');
    var entries = Utils.groupBy(DB.all('RPT_ENTRIES'), 'rptId');
    var users = Utils.indexBy(DB.all('USERS'), 'userId'), teachers = Utils.indexBy(DB.all('TEACHERS'), 'teacherId');
    var sess = String(Settings.get('academic.year') || '').trim();
    return function (teacherId, subjectId, classId, date) {
      var cls = classes[classId];
      var w = Weeks.of(date);
      if (!cls || !cls.form || !w || !w.no) return null;
      // The RPH is inside the configured session (it has a week number), so the RPT of that session applies:
      // RPT "Tahun" = academic.year (e.g. "2026" or "2025/2026"); the calendar year of the date is also accepted.
      var years = [sess, String(date).slice(0, 4)];
      var cand = docs.filter(function (d) { return d.subjectId === subjectId && Number(d.form) === Number(cls.form) && years.indexOf(String(d.year)) > -1; })
        .sort(function (a, b) { return (a.teacherId === teacherId ? 0 : 1) - (b.teacherId === teacherId ? 0 : 1) || (a.updatedAt < b.updatedAt ? 1 : -1); });
      for (var i = 0; i < cand.length; i++) {
        var hit = (entries[cand[i].rptId] || []).filter(function (e) { return Number(e.weekFrom) <= w.no && Number(e.weekTo) >= w.no; });
        if (hit.length) {
          var t = teachers[cand[i].teacherId], u = t ? users[t.userId] : null;
          var join = function (k) { return hit.map(function (e) { return String(e[k] || '').trim(); }).filter(String).filter(function (v, j, a) { return a.indexOf(v) === j; }).join('\n'); };
          return { week: w.no, rptId: cand[i].rptId, shared: cand[i].teacherId !== teacherId, ownerName: u ? u.name : '',
            entry: { topic: join('topic'), contentStandard: join('contentStandard'), learningStandard: join('learningStandard'), theme: join('theme') } };
        }
      }
      return null;
    };
  }

  /** Values to write into an RPH record: only fields that are empty there. */
  function fillFor(rec, hit) {
    if (!hit) return null;
    var patch = {};
    Object.keys(FILL).forEach(function (k) {
      var v = hit.entry[FILL[k]];
      if (v && !String(rec[k] || '').trim()) patch[k] = k === 'topic' ? Utils.clean(v.split('\n')[0], 300) : v;
    });
    return Object.keys(patch).length ? patch : null;
  }

  var api = {
    parseTable: parseTable, parseWeeks: parseWeeks, resolver: resolver, fillFor: fillFor, docxText: docxText,

    list: function (p, ctx) {
      var teacher = Auth.requireTeacher(ctx);
      var subjects = Utils.indexBy(DB.all('SUBJECTS'), 'subjectId');
      var users = Utils.indexBy(DB.all('USERS'), 'userId'), teachers = Utils.indexBy(DB.all('TEACHERS'), 'teacherId');
      var all = DB.all('RPT_DOCUMENTS');
      var mine = all.filter(function (d) { return d.teacherId === teacher.teacherId; });
      // RPT shared by colleagues for the subjects this teacher teaches (read-only, used when no own RPT exists)
      var mySubjects = {};
      DB.all('TIMETABLE_SESSIONS', function (s) { return s.status === 'ACTIVE' && s.teacherId === teacher.teacherId; }).forEach(function (s) { mySubjects[s.subjectId] = true; });
      var shared = all.filter(function (d) { return d.teacherId !== teacher.teacherId && mySubjects[d.subjectId]; });
      var dec = function (d) { return decorateDoc(d, subjects, users, teachers); };
      var sort = function (a, b) { return b.year.localeCompare(a.year) || a.subjectName.localeCompare(b.subjectName) || a.form - b.form; };
      return { mine: mine.map(dec).sort(sort), shared: shared.map(dec).sort(sort), weeks: Weeks.api() };
    },

    get: function (p, ctx) {
      var d = DB.get('RPT_DOCUMENTS', p.rptId);
      if (!d) throw new AppError('RPT tidak dijumpai.', 'NOT_FOUND');
      Auth.requireTeacher(ctx);
      var subjects = Utils.indexBy(DB.all('SUBJECTS'), 'subjectId');
      var out = decorateDoc(d, subjects, Utils.indexBy(DB.all('USERS'), 'userId'), Utils.indexBy(DB.all('TEACHERS'), 'teacherId'));
      out.isOwner = !!ctx.teacher && d.teacherId === ctx.teacher.teacherId;
      out.entries = DB.all('RPT_ENTRIES', function (e) { return e.rptId === d.rptId; })
        .sort(function (a, b) { return a.weekFrom - b.weekFrom || a.weekTo - b.weekTo; })
        .map(function (e) { return Utils.pick(e, ['entryId', 'weekFrom', 'weekTo', 'theme', 'topic', 'contentStandard', 'learningStandard', 'notes']); });
      return out;
    },

    /** Reads an uploaded RPT file into candidate rows for verification. Nothing is written to the database. */
    upload: function (p, ctx) {
      var teacher = Auth.requireTeacher(ctx);
      var file = p.file || {};
      var name = String(file.name || '').toLowerCase();
      var mime = String(file.mimeType || '');
      var saved = Files.save(file, 'RPT', 'rpt');
      var entries, sourceType, aiUsed = false;
      if (/\.csv$/.test(name) || mime === 'text/csv') {
        sourceType = 'CSV';
        entries = parseTable(Utilities.parseCsv(saved.blob.getDataAsString('UTF-8').replace(/^﻿/, '')));
      } else if (/\.xlsx?$/.test(name) || mime.indexOf('spreadsheet') > -1 || mime === 'application/vnd.ms-excel') {
        sourceType = 'XLSX';
        entries = parseTable(Timetable.readSpreadsheetBlob(saved.blob));
      } else if (mime === 'application/pdf' || mime.indexOf('image/') === 0 || /\.docx$/.test(name) || mime.indexOf('wordprocessingml') > -1) {
        Auth.assert(ctx, 'rph.ai');
        var subject = DB.get('SUBJECTS', p.subjectId);
        var hint = { subject: subject ? subject.name : '', form: p.form };
        if (/\.docx$/.test(name) || mime.indexOf('wordprocessingml') > -1) {
          sourceType = 'DOCX';
          entries = AI.extractRpt(Object.assign(hint, { text: docxText(saved.blob) }), ctx).entries;
        } else {
          sourceType = mime === 'application/pdf' ? 'PDF' : 'IMAGE';
          entries = AI.extractRpt(Object.assign(hint, { base64: file.base64, mimeType: mime }), ctx).entries;
        }
        aiUsed = true;
      } else {
        throw new AppError('Format fail tidak disokong. Gunakan PDF, imej, Word, Excel atau CSV.', 'VALIDATION');
      }
      entries = clean(entries, true);
      if (!entries.length) {
        throw new AppError(aiUsed ? 'AI tidak menemui baris minggu / standard dalam fail ini. Cuba fail yang lebih jelas, atau isi jadual secara manual.'
          : 'Lajur RPT tidak dikenal pasti. Gunakan tajuk lajur: Minggu, Tema, Tajuk, Standard Kandungan, Standard Pembelajaran.', 'PARSE_FAILED');
      }
      Audit.log(ctx, 'RPT_UPLOAD', 'TEACHERS', teacher.teacherId, { fileId: saved.fileId, sourceType: sourceType, rows: entries.length });
      return { fileId: saved.fileId, fileName: saved.name, sourceType: sourceType, aiUsed: aiUsed, entries: entries };
    },

    /**
     * Saves verified rows. One RPT per teacher + subject + form + year: saving again replaces that RPT's rows.
     * Then fills empty Tajuk / SK / SP of the teacher's editable RPH (PENDING / DRAFT) of that subject and form.
     */
    save: function (p, ctx) {
      var teacher = Auth.requireTeacher(ctx);
      var subject = DB.get('SUBJECTS', p.subjectId);
      if (!subject) throw new AppError('Sila pilih subjek.', 'VALIDATION');
      var form = Number(p.form);
      if (!(form >= 1 && form <= 6 && Math.floor(form) === form)) throw new AppError('Sila pilih tingkatan (1–6).', 'VALIDATION');
      var year = String(p.year || '').trim();
      if (!/^\d{4}(\/\d{4})?$/.test(year)) throw new AppError('Tahun / sesi tidak sah (cth. 2026 atau 2025/2026).', 'VALIDATION');
      var entries = clean(p.entries);
      if (!entries.length) throw new AppError('Tiada baris RPT untuk disimpan.', 'VALIDATION');
      var doc;
      DB.withLock(function () {
        var existing = p.rptId ? ownDoc(p.rptId, ctx)
          : DB.find('RPT_DOCUMENTS', function (d) { return d.teacherId === teacher.teacherId && d.subjectId === subject.subjectId && Number(d.form) === form && String(d.year) === year; });
        var data = { subjectId: subject.subjectId, form: form, year: year, title: Utils.clean(p.title, 150) || ('RPT ' + subject.name + ' Tingkatan ' + form + ' ' + year), entryCount: entries.length };
        if (p.fileId) { data.fileId = String(p.fileId); data.fileName = Utils.clean(p.fileName, 150); data.sourceType = Utils.clean(p.sourceType, 10); }
        if (existing) {
          if (p.rptId && existing.teacherId !== teacher.teacherId) throw new AppError('RPT ini bukan milik anda.', 'FORBIDDEN');
          doc = DB.update('RPT_DOCUMENTS', existing.rptId, data);
          var old = DB.all('RPT_ENTRIES', function (e) { return e.rptId === existing.rptId; }).map(function (e) { return e.entryId; });
          if (old.length) DB.removeMany('RPT_ENTRIES', old);
        } else {
          data.teacherId = teacher.teacherId; data.createdBy = ctx.user.userId;
          doc = DB.insert('RPT_DOCUMENTS', data);
        }
        var now = Utils.now();
        DB.insertMany('RPT_ENTRIES', entries.map(function (e) { return Object.assign({ rptId: doc.rptId, createdAt: now }, e); }));
      });
      Audit.log(ctx, p.rptId ? 'RPT_UPDATE' : 'RPT_SAVE', 'RPT_DOCUMENTS', doc.rptId, { subjectId: subject.subjectId, form: form, year: year, rows: entries.length });
      var applied = p.apply === false ? 0 : api.applyToTeacher_(teacher.teacherId, ctx, { subjectId: subject.subjectId, form: form, year: year });
      var out = api.get({ rptId: doc.rptId }, ctx);
      out.applied = applied;
      return out;
    },

    remove: function (p, ctx) {
      var d = ownDoc(p.rptId, ctx);
      DB.withLock(function () {
        var ids = DB.all('RPT_ENTRIES', function (e) { return e.rptId === d.rptId; }).map(function (e) { return e.entryId; });
        if (ids.length) DB.removeMany('RPT_ENTRIES', ids);
        DB.remove('RPT_DOCUMENTS', d.rptId);
      });
      Audit.log(ctx, 'RPT_DELETE', 'RPT_DOCUMENTS', d.rptId, { subjectId: d.subjectId, form: d.form, year: d.year });
      return true;
    },

    /** Suggestion for one lesson (editor): {week, entry, shared, ownerName} or {week} when the RPT has nothing for that week. */
    suggest: function (p, ctx) {
      var teacher = Auth.requireTeacher(ctx);
      if (!Utils.isDate(p.date)) throw new AppError('Tarikh tidak sah.', 'VALIDATION');
      var w = Weeks.of(p.date);
      var hit = p.subjectId && p.classId ? resolver()(teacher.teacherId, p.subjectId, p.classId, p.date) : null;
      return hit || { week: w ? w.no : null, holiday: !!(w && w.holiday), entry: null };
    },

    /**
     * Writes RPT values into EMPTY Tajuk / SK / SP of a teacher's editable RPH (PENDING, DRAFT).
     * filter: {subjectId, form, year} (optional). Returns the number of records changed.
     */
    applyToTeacher_: function (teacherId, ctx, filter) {
      var resolve = resolver();
      var classes = Utils.indexBy(DB.all('CLASSES'), 'classId');
      var changed = 0;
      DB.withLock(function () {
        var recs = DB.all('RPH_RECORDS', function (r) {
          if (r.teacherId !== teacherId || ['PENDING', 'DRAFT'].indexOf(r.status) === -1) return false;
          if (filter && filter.subjectId && r.subjectId !== filter.subjectId) return false;
          if (filter && filter.form && (!classes[r.classId] || Number(classes[r.classId].form) !== filter.form)) return false;
          return !String(r.contentStandard || '').trim() || !String(r.learningStandard || '').trim() || !String(r.topic || '').trim();
        });
        var updates = [];
        recs.forEach(function (r) {
          var patch = fillFor(r, resolve(teacherId, r.subjectId, r.classId, r.date));
          if (patch) { patch.updatedBy = ctx ? ctx.user.userId : 'SYSTEM'; updates.push({ id: r.rphId, patch: patch }); }
        });
        if (updates.length) DB.updateMany('RPH_RECORDS', updates);
        changed = updates.length;
      });
      if (changed) Audit.log(ctx, 'RPT_APPLY', 'RPH_RECORDS', '', { teacherId: teacherId, records: changed });
      return changed;
    }
  };
  return api;
})();
