/**
 * TimetableService.js – smart timetable management and automatic RPH scheduling.
 *
 * Upload flow (nothing is saved until the user verifies):
 *   upload()        → store file in Drive → parse (CSV/XLSX tabular or grid; image/PDF via Gemini)
 *                   → return candidate sessions with matched subject/class IDs + warnings
 *   saveExtracted() → validate verified sessions → create timetable (archive previous) → sessions
 */
var Timetable = (function () {
  var DAY_ALIASES = {
    0: ['ahad', 'ahd', 'sun', 'sunday', 'minggu'], 1: ['isnin', 'isn', 'mon', 'monday'], 2: ['selasa', 'sel', 'tue', 'tues', 'tuesday'],
    3: ['rabu', 'rab', 'wed', 'wednesday'], 4: ['khamis', 'kha', 'kham', 'thu', 'thur', 'thursday'],
    5: ['jumaat', 'jum', 'jumat', 'fri', 'friday'], 6: ['sabtu', 'sab', 'sat', 'saturday']
  };

  function parseDay(v) {
    if (v === null || v === undefined || v === '') return null;
    if (/^[0-6]$/.test(String(v).trim())) return Number(v);
    var s = String(v).trim().toLowerCase().replace(/[^a-z]/g, '');
    for (var d in DAY_ALIASES) if (DAY_ALIASES[d].indexOf(s) > -1) return Number(d);
    return null;
  }

  /** Normalises "7.30", "0730", "7:30 am", "13:00" → "HH:mm". */
  function parseTime(v) {
    if (v === null || v === undefined || v === '') return '';
    if (Object.prototype.toString.call(v) === '[object Date]') return Utils.toTimeStr(v);
    if (typeof v === 'number' && v < 1) { var mins = Math.round(v * 1440); return ('0' + Math.floor(mins / 60)).slice(-2) + ':' + ('0' + mins % 60).slice(-2); }
    var s = String(v).trim().toLowerCase();
    var m = s.match(/^(\d{1,2})[:.]?(\d{2})\s*(am|pm|pg|ptg)?$/);
    if (!m) return '';
    var h = Number(m[1]), mi = Number(m[2]);
    if ((m[3] === 'pm' || m[3] === 'ptg') && h < 12) h += 12;
    if (h > 23 || mi > 59) return '';
    return ('0' + h).slice(-2) + ':' + ('0' + mi).slice(-2);
  }

  function parseRange(v) {
    var m = String(v || '').match(/(\d{1,2}[:.]?\d{2})\s*(?:am|pm)?\s*[-–—to]+\s*(\d{1,2}[:.]?\d{2})/i);
    return m ? { start: parseTime(m[1]), end: parseTime(m[2]) } : null;
  }

  function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }

  function matcher() {
    var subjects = DB.all('SUBJECTS', function (s) { return s.status !== 'INACTIVE'; });
    var classes = DB.all('CLASSES', function (c) { return c.status !== 'INACTIVE'; });
    return {
      subject: function (text) {
        var n = norm(text); if (!n) return null;
        var hit = subjects.filter(function (s) { return norm(s.code) === n || norm(s.name) === n; })[0];
        if (hit) return hit;
        var cands = subjects.filter(function (s) { return n.indexOf(norm(s.name)) > -1 || (norm(s.code).length >= 2 && new RegExp('(^|[^a-z0-9])' + s.code.toLowerCase().replace(/[^a-z0-9]/g, '') + '([^a-z0-9]|$)').test(String(text).toLowerCase())); });
        cands.sort(function (a, b) { return norm(b.name).length - norm(a.name).length; });
        return cands[0] || null;
      },
      klass: function (text) {
        var n = norm(text); if (!n) return null;
        var hit = classes.filter(function (c) { return norm(c.name) === n; })[0];
        if (hit) return hit;
        var cands = classes.filter(function (c) { return n.indexOf(norm(c.name)) > -1; });
        cands.sort(function (a, b) { return norm(b.name).length - norm(a.name).length; });
        return cands[0] || null;
      }
    };
  }

  function resolveTeacher(p, ctx) {
    var own = ctx.teacher ? ctx.teacher.teacherId : null;
    var tid = p.teacherId || own;
    if (!tid) throw new AppError('Akaun anda belum dipautkan kepada profil guru.', 'NO_TEACHER_PROFILE');
    if (tid !== own) Auth.assert(ctx, 'admin.timetables');
    var t = DB.get('TEACHERS', tid);
    if (!t) throw new AppError('Guru tidak dijumpai.', 'NOT_FOUND');
    return t;
  }

  function activeTimetable(teacherId, ctx, create) {
    var tt = DB.find('TIMETABLES', function (t) { return t.teacherId === teacherId && t.status === 'ACTIVE'; });
    if (!tt && create) {
      tt = DB.insert('TIMETABLES', { teacherId: teacherId, title: 'Jadual Waktu ' + Settings.get('academic.year'), effectiveFrom: '', sourceType: 'MANUAL', status: 'ACTIVE', createdBy: ctx.user.userId });
    }
    return tt;
  }

  function validateSession(s, m) {
    var dow = parseDay(s.dayOfWeek);
    var st = parseTime(s.startTime), et = parseTime(s.endTime);
    if (dow === null) throw new AppError('Hari tidak sah.', 'VALIDATION');
    if (!Utils.isTime(st) || !Utils.isTime(et)) throw new AppError('Masa tidak sah (format 24 jam HH:mm).', 'VALIDATION');
    if (Utils.timeToMinutes(et) <= Utils.timeToMinutes(st)) throw new AppError('Masa tamat mesti selepas masa mula.', 'VALIDATION');
    if (Utils.timeToMinutes(et) - Utils.timeToMinutes(st) > 240) throw new AppError('Tempoh sesi terlalu panjang (maks 4 jam).', 'VALIDATION');
    if (!DB.get('SUBJECTS', s.subjectId)) throw new AppError('Subjek tidak sah.', 'VALIDATION');
    if (!DB.get('CLASSES', s.classId)) throw new AppError('Kelas tidak sah.', 'VALIDATION');
    return { dayOfWeek: dow, startTime: st, endTime: et, subjectId: s.subjectId, classId: s.classId, room: Utils.clean(s.room, 40) };
  }

  function overlaps(a, b) {
    return a.dayOfWeek === b.dayOfWeek && Utils.timeToMinutes(a.startTime) < Utils.timeToMinutes(b.endTime) && Utils.timeToMinutes(b.startTime) < Utils.timeToMinutes(a.endTime);
  }

  /** Converts a 2-D table into candidate sessions. Supports list format and grid format. */
  function parseTable(rows, m) {
    rows = rows.filter(function (r) { return r && r.some(function (c) { return String(c).trim() !== ''; }); });
    if (!rows.length) return { rows: [], format: 'EMPTY' };
    // ---- list format: header row with day/start/end/subject/class columns ----
    for (var h = 0; h < Math.min(rows.length, 5); h++) {
      var hdr = rows[h].map(function (c) { return String(c).trim().toLowerCase(); });
      var find = function (keys) { for (var i = 0; i < hdr.length; i++) for (var k = 0; k < keys.length; k++) if (hdr[i].indexOf(keys[k]) > -1) return i; return -1; };
      var iDay = find(['hari', 'day']), iSub = find(['subjek', 'mata pelajaran', 'subject', 'matapelajaran']), iCls = find(['kelas', 'class']);
      var iStart = find(['mula', 'start', 'dari']), iEnd = find(['tamat', 'end', 'hingga', 'akhir']), iTime = find(['masa', 'time', 'waktu']);
      var iRoom = find(['bilik', 'room', 'lokasi']);
      if (iDay > -1 && iSub > -1 && iCls > -1 && (iStart > -1 || iTime > -1)) {
        var out = rows.slice(h + 1).map(function (r) {
          var range = iStart > -1 ? { start: parseTime(r[iStart]), end: iEnd > -1 ? parseTime(r[iEnd]) : '' } : (parseRange(r[iTime]) || { start: '', end: '' });
          return candidate(parseDay(r[iDay]), range.start, range.end, String(r[iSub] || ''), String(r[iCls] || ''), iRoom > -1 ? r[iRoom] : '', m);
        });
        return { rows: out, format: 'LIST' };
      }
    }
    // ---- grid format: a header row of time ranges, rows starting with a day name ----
    for (var g = 0; g < Math.min(rows.length, 6); g++) {
      var ranges = rows[g].map(parseRange);
      if (ranges.filter(Boolean).length >= 2) {
        var result = [];
        rows.slice(g + 1).forEach(function (r) {
          var dow = parseDay(r[0]);
          if (dow === null) return;
          var prev = null;
          for (var c = 1; c < r.length; c++) {
            var cell = String(r[c] || '').trim();
            if (!cell || !ranges[c] || /rehat|recess|^-+$/i.test(cell)) { prev = null; continue; }
            if (prev && prev.raw === cell && prev.endTime === ranges[c].start) { prev.endTime = ranges[c].end; continue; } // double period
            var parts = cell.split(/\n|\/|\|/);
            var subj = m.subject(cell), cls = m.klass(cell);
            prev = candidate(dow, ranges[c].start, ranges[c].end, subj ? subj.name : parts[0], cls ? cls.name : (parts[1] || cell), '', m);
            prev.raw = cell;
            result.push(prev);
          }
        });
        result.forEach(function (x) { delete x.raw; });
        return { rows: result, format: 'GRID' };
      }
    }
    return { rows: [], format: 'UNKNOWN' };
  }

  function candidate(dow, start, end, subjectText, classText, room, m) {
    var subj = m.subject(subjectText), cls = m.klass(classText);
    var warnings = [];
    if (dow === null) warnings.push('Hari tidak dikenal pasti');
    if (!Utils.isTime(start) || !Utils.isTime(end)) warnings.push('Masa tidak lengkap');
    if (!subj) warnings.push('Subjek "' + subjectText + '" tiada dalam data induk');
    if (!cls) warnings.push('Kelas "' + classText + '" tiada dalam data induk');
    return { dayOfWeek: dow, day: dow === null ? '' : DAYS_MS[dow], startTime: start, endTime: end, subjectText: String(subjectText).trim(),
      classText: String(classText).trim(), subjectId: subj ? subj.subjectId : '', classId: cls ? cls.classId : '', room: room ? String(room) : '', warnings: warnings };
  }

  /** Reads an XLSX/XLS blob by converting it to a temporary Google Sheet (Drive advanced service). */
  function readSpreadsheetBlob(blob) {
    if (typeof Drive === 'undefined' || !Drive.Files) {
      throw new AppError('Import Excel memerlukan perkhidmatan lanjutan "Drive API". Aktifkan dalam editor, atau muat naik CSV.', 'DRIVE_API_DISABLED');
    }
    var meta = { name: 'tmp-timetable-' + Date.now(), mimeType: 'application/vnd.google-apps.spreadsheet' };
    var file = Drive.Files.create(meta, blob);
    try {
      return SpreadsheetApp.openById(file.id).getSheets()[0].getDataRange().getValues();
    } finally {
      try { DriveApp.getFileById(file.id).setTrashed(true); } catch (e) { /* ignore */ }
    }
  }

  var api = {
    parseTable: parseTable, parseDay: parseDay, parseTime: parseTime, readSpreadsheetBlob: readSpreadsheetBlob,

    get: function (p, ctx) {
      var teacher = resolveTeacher(p || {}, ctx);
      var subjects = Utils.indexBy(DB.all('SUBJECTS'), 'subjectId');
      var classes = Utils.indexBy(DB.all('CLASSES'), 'classId');
      var tt = activeTimetable(teacher.teacherId, ctx, false);
      var sessions = DB.all('TIMETABLE_SESSIONS', function (s) { return s.teacherId === teacher.teacherId && s.status === 'ACTIVE' && (!tt || s.timetableId === tt.timetableId); });
      sessions.forEach(function (s) {
        s.day = DAYS_MS[s.dayOfWeek];
        s.subjectName = subjects[s.subjectId] ? subjects[s.subjectId].name : '?';
        s.subjectCode = subjects[s.subjectId] ? subjects[s.subjectId].code : '';
        s.className = classes[s.classId] ? classes[s.classId].name : '?';
      });
      sessions.sort(function (a, b) { return a.dayOfWeek - b.dayOfWeek || (a.startTime < b.startTime ? -1 : 1); });
      var user = DB.get('USERS', teacher.userId);
      var history = DB.all('TIMETABLES', function (t) { return t.teacherId === teacher.teacherId; }).sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
      return { teacherId: teacher.teacherId, teacherName: user ? user.name : '', timetable: tt, sessions: sessions, history: history,
        weeklyPeriods: sessions.length, workingDays: Settings.workingDays(), periods: Settings.get('academic.periods') || [] };
    },

    saveSession: function (p, ctx) {
      var teacher = resolveTeacher(p, ctx);
      var data = validateSession(p, null);
      var warning = null;
      DB.withLock(function () {
        var tt = activeTimetable(teacher.teacherId, ctx, true);
        var mine = DB.all('TIMETABLE_SESSIONS', function (s) { return s.teacherId === teacher.teacherId && s.status === 'ACTIVE' && s.timetableId === tt.timetableId && s.sessionId !== p.sessionId; });
        var clash = mine.filter(function (s) { return overlaps(s, data); })[0];
        if (clash) throw new AppError('Sesi bertindih dengan sesi sedia ada pada ' + DAYS_MS[clash.dayOfWeek] + ' ' + clash.startTime + '–' + clash.endTime + '.', 'CONFLICT');
        var classClash = DB.find('TIMETABLE_SESSIONS', function (s) { return s.status === 'ACTIVE' && s.teacherId !== teacher.teacherId && s.classId === data.classId && overlaps(s, data); });
        if (classClash) warning = 'Perhatian: kelas ini juga dijadualkan dengan guru lain pada masa yang bertindih.';
        if (p.sessionId) {
          var before = DB.get('TIMETABLE_SESSIONS', p.sessionId);
          if (!before || before.teacherId !== teacher.teacherId) throw new AppError('Sesi tidak dijumpai.', 'NOT_FOUND');
          DB.update('TIMETABLE_SESSIONS', p.sessionId, data);
          Audit.log(ctx, 'TIMETABLE_SESSION_UPDATE', 'TIMETABLE_SESSIONS', p.sessionId, Audit.diff(before, data, Object.keys(data)));
        } else {
          data.teacherId = teacher.teacherId; data.timetableId = tt.timetableId; data.status = 'ACTIVE';
          var row = DB.insert('TIMETABLE_SESSIONS', data);
          Audit.log(ctx, 'TIMETABLE_SESSION_CREATE', 'TIMETABLE_SESSIONS', row.sessionId, data);
        }
      });
      api.notifyChange_(teacher, ctx);
      var res = api.get({ teacherId: teacher.teacherId }, ctx);
      res.warning = warning;
      return res;
    },

    deleteSession: function (p, ctx) {
      var s = DB.get('TIMETABLE_SESSIONS', p.sessionId);
      if (!s) throw new AppError('Sesi tidak dijumpai.', 'NOT_FOUND');
      var teacher = resolveTeacher({ teacherId: s.teacherId }, ctx);
      var today = Utils.today();
      var removedRph = 0;
      DB.withLock(function () {
        DB.update('TIMETABLE_SESSIONS', s.sessionId, { status: 'INACTIVE' });
        // Remove future, still-empty PENDING RPH generated from this session.
        var pending = DB.all('RPH_RECORDS', function (r) { return r.sessionId === s.sessionId && r.status === 'PENDING' && r.date >= today && !r.topic; });
        if (pending.length) removedRph = DB.removeMany('RPH_RECORDS', pending.map(function (r) { return r.rphId; }));
      });
      Audit.log(ctx, 'TIMETABLE_SESSION_DELETE', 'TIMETABLE_SESSIONS', s.sessionId, { dayOfWeek: s.dayOfWeek, startTime: s.startTime, removedPendingRph: removedRph });
      api.notifyChange_(teacher, ctx);
      return api.get({ teacherId: teacher.teacherId }, ctx);
    },

    notifyChange_: function (teacher, ctx) {
      if (ctx.teacher && ctx.teacher.teacherId === teacher.teacherId) return;
      Notify.send(teacher.userId, 'TIMETABLE', 'Jadual waktu dikemas kini', 'Jadual waktu anda telah dikemas kini oleh ' + ctx.user.name + '.', '#/timetable');
    },

    /** Uploads a timetable file and returns candidate sessions for human verification. */
    upload: function (p, ctx) {
      var teacher = resolveTeacher(p, ctx);
      var file = p.file || {};
      var name = String(file.name || '').toLowerCase();
      var mime = String(file.mimeType || '');
      var saved = Files.save(file, 'Timetables', 'timetable');
      var m = matcher();
      var parsed, sourceType;
      if (/\.csv$/.test(name) || mime === 'text/csv') {
        sourceType = 'CSV';
        parsed = parseTable(Utilities.parseCsv(saved.blob.getDataAsString('UTF-8').replace(/^﻿/, '')), m);
      } else if (/\.xlsx?$/.test(name) || mime.indexOf('spreadsheet') > -1 || mime === 'application/vnd.ms-excel') {
        sourceType = 'XLSX';
        parsed = parseTable(readSpreadsheetBlob(saved.blob), m);
      } else if (mime === 'application/pdf' || mime.indexOf('image/') === 0) {
        sourceType = mime === 'application/pdf' ? 'PDF' : 'IMAGE';
        var teacherUser = DB.get('USERS', teacher.userId);
        var ai = AI.extractTimetable({ base64: file.base64, mimeType: mime, teacherName: teacherUser ? teacherUser.name : '' }, ctx);
        parsed = { rows: ai.sessions.map(function (s) { return candidate(parseDay(s.day), parseTime(s.startTime), parseTime(s.endTime), s.subject, s.className, s.room || '', m); }), format: 'AI', teacherDetected: ai.teacher };
      } else {
        throw new AppError('Format fail tidak disokong. Gunakan imej, PDF, CSV atau Excel.', 'VALIDATION');
      }
      if (!parsed.rows.length && (sourceType === 'CSV' || sourceType === 'XLSX')) {
        throw new AppError('Format jadual tidak dikenal pasti. Gunakan lajur: Hari, Masa Mula, Masa Tamat, Subjek, Kelas (atau grid hari × waktu).', 'PARSE_FAILED');
      }
      Audit.log(ctx, 'TIMETABLE_UPLOAD', 'TEACHERS', teacher.teacherId, { fileId: saved.fileId, sourceType: sourceType, candidates: parsed.rows.length });
      return { fileId: saved.fileId, fileName: saved.name, sourceType: sourceType, format: parsed.format, teacherDetected: parsed.teacherDetected || '', rows: parsed.rows };
    },

    /** Saves human-verified sessions as a (new) timetable. */
    saveExtracted: function (p, ctx) {
      var teacher = resolveTeacher(p, ctx);
      var list = Array.isArray(p.sessions) ? p.sessions : [];
      if (!list.length) throw new AppError('Tiada sesi untuk disimpan.', 'VALIDATION');
      if (list.length > 80) throw new AppError('Terlalu banyak sesi (maks 80 seminggu).', 'VALIDATION');
      var clean = list.map(function (s, i) {
        try { return validateSession(s); } catch (e) { throw new AppError('Baris ' + (i + 1) + ': ' + e.message, 'VALIDATION'); }
      });
      for (var i = 0; i < clean.length; i++) for (var j = i + 1; j < clean.length; j++) {
        if (overlaps(clean[i], clean[j])) throw new AppError('Baris ' + (i + 1) + ' dan ' + (j + 1) + ' bertindih masa.', 'CONFLICT');
      }
      var effectiveFrom = Utils.isDate(p.effectiveFrom) ? p.effectiveFrom : Utils.today();
      var result = { added: 0, skipped: 0, timetableId: '' };
      DB.withLock(function () {
        var current = activeTimetable(teacher.teacherId, ctx, false);
        var tt;
        if (p.replaceExisting !== false || !current) {
          if (current) {
            var effTo = Utils.addDays(effectiveFrom, -1);
            DB.update('TIMETABLES', current.timetableId, { status: 'ARCHIVED', effectiveTo: current.effectiveFrom && effTo < current.effectiveFrom ? current.effectiveFrom : effTo });
            // Future PENDING (empty) RPH from the old timetable are no longer valid.
            var stale = DB.all('RPH_RECORDS', function (r) { return r.teacherId === teacher.teacherId && r.status === 'PENDING' && r.date >= effectiveFrom && !r.topic; });
            if (stale.length) DB.removeMany('RPH_RECORDS', stale.map(function (r) { return r.rphId; }));
          }
          tt = DB.insert('TIMETABLES', { teacherId: teacher.teacherId, title: Utils.clean(p.title, 120) || ('Jadual Waktu ' + Utils.displayDate(effectiveFrom)),
            effectiveFrom: effectiveFrom, sourceType: p.sourceType || 'MANUAL', sourceFileId: p.sourceFileId || '', status: 'ACTIVE', createdBy: ctx.user.userId });
        } else {
          tt = current;
        }
        var existing = DB.all('TIMETABLE_SESSIONS', function (s) { return s.timetableId === tt.timetableId && s.status === 'ACTIVE'; });
        var toInsert = clean.filter(function (s) {
          var dup = existing.some(function (e) { return overlaps(e, s); });
          if (dup) result.skipped++;
          return !dup;
        }).map(function (s) { s.teacherId = teacher.teacherId; s.timetableId = tt.timetableId; s.status = 'ACTIVE'; return s; });
        DB.insertMany('TIMETABLE_SESSIONS', toInsert);
        result.added = toInsert.length;
        result.timetableId = tt.timetableId;
      });
      Audit.log(ctx, 'TIMETABLE_SAVE', 'TIMETABLES', result.timetableId, { teacherId: teacher.teacherId, added: result.added, skipped: result.skipped, sourceType: p.sourceType });
      api.notifyChange_(teacher, ctx);
      return result;
    },

    /** Admin overview: every teacher with timetable status. */
    overview: function (p, ctx) {
      var dir = Utils.indexBy(Users.directory(), 'teacherId');
      var sessions = Utils.groupBy(DB.all('TIMETABLE_SESSIONS', function (s) { return s.status === 'ACTIVE'; }), 'teacherId');
      var tts = DB.all('TIMETABLES', function (t) { return t.status === 'ACTIVE'; });
      var ttBy = Utils.indexBy(tts, 'teacherId');
      return DB.all('TEACHERS', function (t) { return t.isActive !== false; }).map(function (t) {
        var u = dir[t.teacherId] || {};
        var tt = ttBy[t.teacherId];
        var count = (sessions[t.teacherId] || []).filter(function (s) { return tt && s.timetableId === tt.timetableId; }).length;
        return { teacherId: t.teacherId, name: u.name || '?', departmentName: u.departmentName || '', sessions: count, hasTimetable: !!tt && count > 0, updatedAt: tt ? tt.updatedAt : '' };
      }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    }
  };
  return api;
})();

/**
 * Scheduler – generates PENDING RPH records from actual teaching sessions.
 * Holidays / no-PdP days are excluded (via Compliance → Calendar). Duplicates are prevented by slotKey.
 */
var Scheduler = {
  generateForTeacher: function (p, ctx) {
    var from = Utils.isDate(p.from) ? p.from : Utils.weekRange(Utils.today(), Settings.get('academic.weekStartDay')).from;
    var to = Utils.isDate(p.to) ? p.to : Utils.addDays(from, 6);
    if (to < from) throw new AppError('Julat tarikh tidak sah.', 'VALIDATION');
    if (Utils.diffDays(from, to) > APP.MAX_GENERATE_DAYS) throw new AppError('Julat maksimum ' + APP.MAX_GENERATE_DAYS + ' hari bagi setiap penjanaan.', 'VALIDATION');
    var teacherIds;
    if (p.allTeachers) {
      Auth.assert(ctx, 'admin.timetables');
      teacherIds = DB.all('TEACHERS', function (t) { return t.isActive !== false; }).map(function (t) { return t.teacherId; });
    } else if (p.teacherId && (!ctx.teacher || p.teacherId !== ctx.teacher.teacherId)) {
      Auth.assert(ctx, 'admin.timetables');
      teacherIds = [p.teacherId];
    } else {
      teacherIds = [Auth.requireTeacher(ctx).teacherId];
    }
    var result = { created: 0, existing: 0, teachingDays: Calendar.teachingDays(from, to).length, from: from, to: to };
    DB.withLock(function () {
      var slotsBy = Compliance.slotsForTeachers(teacherIds, from, to);
      var existingKeys = {};
      DB.all('RPH_RECORDS', function (r) { return r.date >= from && r.date <= to; }).forEach(function (r) { existingKeys[r.slotKey] = true; });
      var classes = Utils.indexBy(DB.all('CLASSES'), 'classId');
      var rpt = RPT.resolver();
      var toCreate = [];
      teacherIds.forEach(function (tid) {
        (slotsBy[tid] || []).forEach(function (s) {
          if (s.rphId || existingKeys[s.slotKey]) { result.existing++; return; }
          existingKeys[s.slotKey] = true;
          toCreate.push({ teacherId: tid, sessionId: s.sessionId, slotKey: s.slotKey, date: s.date, day: s.day, startTime: s.startTime, endTime: s.endTime,
            subjectId: s.subjectId, classId: s.classId, status: RPH_STATUS.PENDING, versionNo: 0,
            studentsTotal: classes[s.classId] ? classes[s.classId].studentCount : null, createdBy: ctx.user.userId, updatedBy: ctx.user.userId });
          // Tajuk / Standard Kandungan / Standard Pembelajaran from the teacher's RPT for that school week (editable later)
          var fill = RPT.fillFor(toCreate[toCreate.length - 1], rpt(tid, s.subjectId, s.classId, s.date));
          if (fill) { Object.assign(toCreate[toCreate.length - 1], fill); result.fromRpt = (result.fromRpt || 0) + 1; }
        });
      });
      DB.insertMany('RPH_RECORDS', toCreate);
      result.created = toCreate.length;
      result.slots = result.created + result.existing;
    });
    // Explain an empty result so the teacher knows what to fix.
    if (!result.slots) {
      var hasSessions = DB.find('TIMETABLE_SESSIONS', function (s) { return s.status === 'ACTIVE' && teacherIds.indexOf(s.teacherId) > -1; });
      if (!hasSessions) result.reason = 'Jadual waktu anda masih kosong. Isi atau muat naik jadual waktu di menu Jadual Waktu dahulu.';
      else if (!result.teachingDays) result.reason = 'Tiada hari persekolahan dalam tempoh ini (cuti / hujung minggu / tiada PdP mengikut Takwim).';
      else result.reason = 'Tiada sesi PdP dalam jadual waktu yang berkuat kuasa bagi tempoh ini. Semak tarikh "berkuat kuasa" jadual waktu anda.';
    }
    Audit.log(ctx, 'RPH_GENERATE', 'RPH_RECORDS', '', { teachers: teacherIds.length, from: from, to: to, created: result.created });
    return result;
  }
};
