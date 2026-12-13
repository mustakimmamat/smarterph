/**
 * ReportService.js – report generation (data), professional HTML/PDF documents, XLSX export,
 * and printable RPH documents with reviewer signature.
 * Exports always regenerate data server-side (client-supplied report data is never trusted).
 */
var Reports = (function () {
  var TYPES = {
    WEEKLY_SCHOOL: 'Laporan RPH Mingguan Sekolah', MONTHLY_SCHOOL: 'Laporan RPH Bulanan Sekolah', TEACHER: 'Laporan RPH Individu Guru',
    DEPARTMENT: 'Laporan RPH Mengikut Bidang', PANEL: 'Laporan RPH Mengikut Panitia', REVIEW: 'Laporan Semakan RPH',
    MISSING: 'Laporan RPH Tidak Dihantar', COMPLIANCE: 'Laporan Pematuhan RPH'
  };
  var STATUS_MS = { NONE: 'Belum dijana', PENDING: 'Belum diisi', DRAFT: 'Draf', SUBMITTED: 'Dihantar', UNDER_REVIEW: 'Dalam semakan', APPROVED: 'Diluluskan', REVISION_REQUIRED: 'Perlu pembetulan' };

  function band(c) { return c === null || c === undefined ? '-' : c >= 90 ? 'Cemerlang' : c >= 75 ? 'Baik' : c >= 50 ? 'Sederhana' : 'Lemah'; }
  function pctStr(v) { return v === null || v === undefined ? '-' : v + '%'; }

  function periodFor(p) {
    if (p.type === 'WEEKLY_SCHOOL') return Dashboard.period_({ period: 'week', date: p.date });
    if (p.type === 'MONTHLY_SCHOOL') return Dashboard.period_({ period: 'month', date: p.date });
    return Dashboard.period_({ period: p.period || 'custom', date: p.date, from: p.from, to: p.to });
  }

  function summaryCards(s) {
    return [['Guru', s.totalTeachers], ['RPH dijangka', s.expected], ['Telah dihantar', s.submitted], ['Diluluskan', s.approved],
      ['Menunggu semakan', s.pendingReview], ['Perlu pembetulan', s.revision], ['Tidak dihantar', s.missing], ['Pematuhan', pctStr(s.compliance)]]
      .filter(function (x) { return x[1] !== undefined; }).map(function (x) { return { label: x[0], value: x[1] }; });
  }

  var TEACHER_COLS = [
    { key: 'name', label: 'Nama Guru' }, { key: 'departmentName', label: 'Bidang' }, { key: 'subjects', label: 'Subjek' },
    { key: 'expected', label: 'Dijangka', num: true }, { key: 'submitted', label: 'Dihantar', num: true }, { key: 'approved', label: 'Lulus', num: true },
    { key: 'missing', label: 'Tidak Dihantar', num: true }, { key: 'complianceStr', label: 'Pematuhan', num: true }, { key: 'lastSubmitted', label: 'Hantar Terakhir' }];

  function teacherRows(d) {
    var subj = Utils.indexBy(DB.all('SUBJECTS'), 'subjectId');
    var by = {};
    DB.all('TIMETABLE_SESSIONS', function (s) { return s.status === 'ACTIVE'; }).forEach(function (s) {
      (by[s.teacherId] = by[s.teacherId] || {})[subj[s.subjectId] ? subj[s.subjectId].code : '?'] = true;
    });
    return d.teachers.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).map(function (t) {
      t.subjects = Object.keys(by[t.teacherId] || {}).join(', ');
      t.complianceStr = pctStr(t.compliance);
      t.band = band(t.compliance);
      t.lastSubmitted = t.lastSubmittedAt ? Utils.displayDateTime(t.lastSubmittedAt) : '-';
      return t;
    });
  }

  /** Builds report data. All scoping uses the caller's review scope. */
  function build(p, ctx) {
    if (!TYPES[p.type]) throw new AppError('Jenis laporan tidak sah.', 'VALIDATION');
    var period = periodFor(p);
    var school = Settings.get('school.name');
    var rep = { type: p.type, title: TYPES[p.type], school: school, period: period, periodLabel: Utils.displayDate(period.from) + ' – ' + Utils.displayDate(period.to),
      generatedAt: Utils.now(), generatedBy: ctx.user.name, summary: [], columns: [], rows: [] };
    var mp = { period: 'custom', from: period.from, to: period.to };

    if (p.type === 'TEACHER') {
      if (!p.teacherId) throw new AppError('Sila pilih guru.', 'VALIDATION');
      var own = ctx.teacher && ctx.teacher.teacherId === p.teacherId;
      if (!own) Scope.assertTeacher(ctx, p.teacherId);
      return teacherReport(rep, p.teacherId, period);
    }
    var d = Dashboard.management(mp, ctx);
    rep.summary = summaryCards(d.summary);
    if (p.type === 'WEEKLY_SCHOOL' || p.type === 'MONTHLY_SCHOOL') {
      rep.columns = TEACHER_COLS; rep.rows = teacherRows(d);
      rep.charts = { departments: d.departments.map(function (x) { return { label: x.name, value: x.compliance }; }) };
    } else if (p.type === 'COMPLIANCE') {
      rep.columns = [{ key: 'rank', label: 'Bil', num: true }, { key: 'name', label: 'Nama Guru' }, { key: 'departmentName', label: 'Bidang' }, { key: 'panelName', label: 'Panitia' },
        { key: 'due', label: 'Perlu Dihantar', num: true }, { key: 'submitted', label: 'Dihantar', num: true }, { key: 'missing', label: 'Tidak Dihantar', num: true },
        { key: 'complianceStr', label: 'Pematuhan', num: true }, { key: 'band', label: 'Tahap' }];
      rep.rows = teacherRows(d).sort(function (a, b) { return (b.compliance === null ? -1 : b.compliance) - (a.compliance === null ? -1 : a.compliance); })
        .map(function (r, i) { r.rank = i + 1; return r; });
      var bands = {}; rep.rows.forEach(function (r) { bands[r.band] = (bands[r.band] || 0) + 1; });
      rep.summary = rep.summary.concat(['Cemerlang', 'Baik', 'Sederhana', 'Lemah'].map(function (b) { return { label: 'Tahap ' + b, value: bands[b] || 0 }; }));
    } else if (p.type === 'DEPARTMENT' || p.type === 'PANEL') {
      var list = p.type === 'DEPARTMENT' ? d.departments : d.panels;
      rep.columns = [{ key: 'name', label: p.type === 'DEPARTMENT' ? 'Bidang' : 'Panitia' }, { key: 'teachers', label: 'Guru', num: true }, { key: 'expected', label: 'Dijangka', num: true },
        { key: 'submitted', label: 'Dihantar', num: true }, { key: 'approved', label: 'Lulus', num: true }, { key: 'missing', label: 'Tidak Dihantar', num: true }, { key: 'complianceStr', label: 'Pematuhan', num: true }, { key: 'band', label: 'Tahap' }];
      rep.rows = list.map(function (g) { g.complianceStr = pctStr(g.compliance); g.band = band(g.compliance); return g; });
    } else if (p.type === 'REVIEW') {
      var h = Review.history({ from: period.from, to: period.to, limit: 2000 }, ctx).rows.filter(function (v) { return ['APPROVED', 'REVISION_REQUIRED', 'COMMENT', 'UNDER_REVIEW'].indexOf(v.action) > -1; });
      var ACT = { APPROVED: 'Diluluskan', REVISION_REQUIRED: 'Dipulangkan', COMMENT: 'Ulasan', UNDER_REVIEW: 'Mula semak' };
      rep.columns = [{ key: 'when', label: 'Tarikh Semakan' }, { key: 'reviewerName', label: 'Penyemak' }, { key: 'teacherName', label: 'Guru' }, { key: 'subjectName', label: 'Subjek' },
        { key: 'className', label: 'Kelas' }, { key: 'rphDateStr', label: 'Tarikh RPH' }, { key: 'actionStr', label: 'Tindakan' }, { key: 'comments', label: 'Ulasan' }];
      rep.rows = h.map(function (v) { v.when = Utils.displayDateTime(v.createdAt); v.rphDateStr = Utils.displayDate(v.rphDate); v.actionStr = ACT[v.action] || v.action; return v; });
      var byRev = {};
      h.forEach(function (v) { var x = byRev[v.reviewerName] = byRev[v.reviewerName] || { a: 0, r: 0 }; if (v.action === 'APPROVED') x.a++; if (v.action === 'REVISION_REQUIRED') x.r++; });
      rep.summary = [{ label: 'Diluluskan', value: d.reviewStats.approved }, { label: 'Dipulangkan', value: d.reviewStats.revision }, { label: 'Ulasan', value: d.reviewStats.comments },
        { label: 'Menunggu semakan', value: d.summary.pendingReview }];
      rep.reviewers = Object.keys(byRev).map(function (k) { return { name: k, approved: byRev[k].a, returned: byRev[k].r }; });
    } else if (p.type === 'MISSING') {
      var ids = d.teachers.map(function (t) { return t.teacherId; });
      var slots = Compliance.slotsForTeachers(ids, period.from, period.to);
      var names = Utils.indexBy(d.teachers, 'teacherId');
      var subjects = Utils.indexBy(DB.all('SUBJECTS'), 'subjectId'), classes = Utils.indexBy(DB.all('CLASSES'), 'classId');
      rep.columns = [{ key: 'name', label: 'Nama Guru' }, { key: 'departmentName', label: 'Bidang' }, { key: 'dateStr', label: 'Tarikh' }, { key: 'day', label: 'Hari' },
        { key: 'time', label: 'Masa' }, { key: 'subjectName', label: 'Subjek' }, { key: 'className', label: 'Kelas' }, { key: 'statusStr', label: 'Status' }];
      ids.forEach(function (id) {
        (slots[id] || []).filter(function (s) { return s.missing; }).forEach(function (s) {
          rep.rows.push({ teacherId: id, name: names[id].name, departmentName: names[id].departmentName, date: s.date, dateStr: Utils.displayDate(s.date), day: s.day,
            time: s.startTime + '–' + s.endTime, subjectName: subjects[s.subjectId] ? subjects[s.subjectId].name : '', className: classes[s.classId] ? classes[s.classId].name : '', statusStr: STATUS_MS[s.status] || s.status });
        });
      });
      rep.rows.sort(function (a, b) { return a.name.localeCompare(b.name) || (a.date < b.date ? -1 : 1); });
    }
    return rep;
  }

  function teacherReport(rep, teacherId, period) {
    var t = DB.get('TEACHERS', teacherId);
    var u = t ? DB.get('USERS', t.userId) : null;
    var dep = t && t.departmentId ? DB.get('DEPARTMENTS', t.departmentId) : null;
    var slots = Compliance.slotsForTeacher(teacherId, period.from, period.to);
    var sm = Compliance.summarize(slots);
    var subjects = Utils.indexBy(DB.all('SUBJECTS'), 'subjectId'), classes = Utils.indexBy(DB.all('CLASSES'), 'classId');
    var recs = Utils.indexBy(DB.all('RPH_RECORDS', function (r) { return r.teacherId === teacherId && r.date >= period.from && r.date <= period.to; }), 'rphId');
    rep.title = TYPES.TEACHER;
    rep.subject = { name: u ? u.name : '', department: dep ? dep.name : '', staffNo: t ? t.staffNo : '' };
    rep.summary = [{ label: 'RPH dijangka', value: sm.expected }, { label: 'Telah dihantar', value: sm.submitted }, { label: 'Diluluskan', value: sm.approved },
      { label: 'Perlu pembetulan', value: sm.revision }, { label: 'Tidak dihantar', value: sm.missing }, { label: 'Pematuhan', value: pctStr(sm.compliance) }];
    rep.columns = [{ key: 'dateStr', label: 'Tarikh' }, { key: 'day', label: 'Hari' }, { key: 'time', label: 'Masa' }, { key: 'subjectName', label: 'Subjek' },
      { key: 'className', label: 'Kelas' }, { key: 'topic', label: 'Tajuk' }, { key: 'statusStr', label: 'Status' }, { key: 'submitted', label: 'Tarikh Hantar' }];
    rep.rows = slots.map(function (s) {
      var r = s.rphId ? recs[s.rphId] : null;
      return { date: s.date, dateStr: Utils.displayDate(s.date), day: s.day, time: s.startTime + '–' + s.endTime, subjectName: subjects[s.subjectId] ? subjects[s.subjectId].name : '',
        className: classes[s.classId] ? classes[s.classId].name : '', topic: r ? r.topic : '', statusStr: (STATUS_MS[s.status] || s.status) + (s.missing ? ' (lewat)' : ''),
        submitted: s.submittedAt ? Utils.displayDateTime(s.submittedAt) : '-', status: s.status, missing: s.missing };
    });
    return rep;
  }

  /* ---------------- HTML templates ---------------- */

  var CSS = '<style>@page{size:A4;margin:14mm}body{font-family:Arial,Helvetica,sans-serif;color:#0f172a;font-size:10.5px}' +
    '.hdr{display:flex;align-items:center;border-bottom:3px solid #0B1F3A;padding-bottom:8px;margin-bottom:12px}.hdr img{height:58px;margin-right:12px}' +
    '.hdr h1{font-size:16px;margin:0;color:#0B1F3A}.hdr p{margin:2px 0;color:#475569}.title{font-size:14px;font-weight:bold;text-align:center;margin:8px 0 2px;text-transform:uppercase}' +
    '.meta{text-align:center;color:#475569;margin-bottom:10px}table{width:100%;border-collapse:collapse;margin:6px 0}th{background:#0B1F3A;color:#fff;text-align:left;padding:5px;font-size:10px}' +
    'td{border:1px solid #cbd5e1;padding:4px 5px;vertical-align:top}tr:nth-child(even) td{background:#f8fafc}.num{text-align:right}' +
    '.cards td{border:1px solid #cbd5e1;text-align:center;padding:6px}.cards b{display:block;font-size:15px;color:#0B1F3A}.sig{margin-top:28px;width:100%}.sig td{border:none;width:50%;padding-top:30px}' +
    '.line{border-top:1px solid #0f172a;width:70%;margin-top:40px;padding-top:4px}.foot{margin-top:16px;color:#94a3b8;font-size:9px;text-align:center}' +
    '.kv td:first-child{width:28%;background:#f1f5f9;font-weight:bold}.section{background:#e2e8f0;font-weight:bold;padding:5px;margin-top:8px}.badge{font-weight:bold}</style>';

  function header() {
    var logo = Files.logoDataUri().dataUri;
    return '<div class="hdr">' + (logo ? '<img src="' + logo + '">' : '') + '<div><h1>' + Utils.escapeHtml(Settings.get('school.name')) + '</h1><p>' +
      Utils.escapeHtml(Settings.get('school.address')) + '</p><p>Sesi Akademik ' + Utils.escapeHtml(Settings.get('academic.year')) + '</p></div></div>';
  }

  function footer() {
    return '<div class="foot">' + Utils.escapeHtml(Settings.get('pdf.footerText')) + ' • Dijana ' + Utils.displayDateTime(Utils.now()) + '</div>';
  }

  function reportHtml(rep) {
    var h = '<html><head><meta charset="utf-8">' + CSS + '</head><body>' + header();
    h += '<div class="title">' + Utils.escapeHtml(rep.title) + '</div><div class="meta">Tempoh: ' + Utils.escapeHtml(rep.periodLabel) + ' • Dijana: ' + Utils.displayDateTime(rep.generatedAt) + ' oleh ' + Utils.escapeHtml(rep.generatedBy) + '</div>';
    if (rep.subject) h += '<table class="kv"><tr><td>Nama Guru</td><td>' + Utils.escapeHtml(rep.subject.name) + '</td></tr><tr><td>Bidang</td><td>' + Utils.escapeHtml(rep.subject.department || '-') + '</td></tr></table>';
    if (rep.summary.length) {
      h += '<table class="cards"><tr>';
      rep.summary.forEach(function (c, i) { if (i && i % 4 === 0) h += '</tr><tr>'; h += '<td><b>' + Utils.escapeHtml(c.value) + '</b>' + Utils.escapeHtml(c.label) + '</td>'; });
      h += '</tr></table>';
    }
    if (rep.reviewers && rep.reviewers.length) {
      h += '<div class="section">Ringkasan mengikut penyemak</div><table><tr><th>Penyemak</th><th>Diluluskan</th><th>Dipulangkan</th></tr>';
      rep.reviewers.forEach(function (r) { h += '<tr><td>' + Utils.escapeHtml(r.name) + '</td><td class="num">' + r.approved + '</td><td class="num">' + r.returned + '</td></tr>'; });
      h += '</table>';
    }
    h += '<table><tr><th>Bil</th>' + rep.columns.map(function (c) { return '<th>' + Utils.escapeHtml(c.label) + '</th>'; }).join('') + '</tr>';
    if (!rep.rows.length) h += '<tr><td colspan="' + (rep.columns.length + 1) + '" style="text-align:center">Tiada rekod bagi tempoh ini.</td></tr>';
    rep.rows.forEach(function (r, i) {
      h += '<tr><td class="num">' + (i + 1) + '</td>' + rep.columns.map(function (c) { return '<td' + (c.num ? ' class="num"' : '') + '>' + Utils.escapeHtml(r[c.key] === null || r[c.key] === undefined ? '-' : r[c.key]) + '</td>'; }).join('') + '</tr>';
    });
    h += '</table><table class="sig"><tr><td>Disediakan oleh:<div class="line">' + Utils.escapeHtml(rep.generatedBy) + '</div></td>' +
      '<td>Disahkan oleh:<div class="line">Pengetua / Penolong Kanan<br>' + Utils.escapeHtml(rep.school) + '</div></td></tr></table>' + footer() + '</body></html>';
    return h;
  }

  function dayRecords(p, ctx) {
    var from = p.date, to = p.date;
    if (!p.date && Utils.isDate(p.from)) { from = p.from; to = Utils.isDate(p.to) ? p.to : Utils.addDays(p.from, 6); }
    if (!Utils.isDate(from) || !Utils.isDate(to) || to < from || Utils.diffDays(from, to) > 6) throw new AppError('Tarikh tidak sah (maksimum seminggu).', 'VALIDATION');
    var tid = p.teacherId || (ctx.teacher ? ctx.teacher.teacherId : null);
    if (!tid) throw new AppError('Akaun anda belum dipautkan kepada profil guru.', 'NO_TEACHER_PROFILE');
    if (!ctx.teacher || tid !== ctx.teacher.teacherId) { Auth.assert(ctx, 'review.rph'); if (ctx.perms.indexOf('*') === -1) Scope.assertTeacher(ctx, tid); }
    var ids = DB.all('RPH_RECORDS', function (r) { return r.teacherId === tid && r.date >= from && r.date <= to && (!p.submittedOnly || RPH_SUBMITTED_SET.indexOf(r.status) > -1); })
      .sort(function (a, b) { return a.date === b.date ? (a.startTime < b.startTime ? -1 : 1) : (a.date < b.date ? -1 : 1); }).map(function (r) { return r.rphId; });
    var rows = ids.map(function (id) { return RPH.get({ rphId: id }, ctx); });
    var t = DB.get('TEACHERS', tid), u = t ? DB.get('USERS', t.userId) : null;
    return { date: from, to: to, teacherName: u ? u.name : '', rows: rows };
  }

  function dayHtml(d) {
    var row = function (label, val) { return '<tr><td>' + Utils.escapeHtml(label) + '</td><td>' + (val ? Utils.nl2br(val) : '-') + '</td></tr>'; };
    var h = '<html><head><meta charset="utf-8"><title>RPH Harian ' + Utils.escapeHtml(d.date) + '</title>' + CSS +
      '<style>.cls{border:1px solid #cbd5e1;border-radius:6px;padding:8px 10px;margin:10px 0;page-break-inside:avoid}.cls h3{margin:0 0 6px;font-size:12px}</style></head><body>' + header();
    var multi = d.to && d.to !== d.date;
    h += '<div class="title">Rancangan Pengajaran Harian' + (multi ? ' – Mingguan' : '') + '</div><div class="meta">' +
      (multi ? Utils.displayDate(d.date) + ' – ' + Utils.displayDate(d.to) : Utils.escapeHtml(Utils.dayName(d.date)) + ', ' + Utils.displayDate(d.date)) +
      (Weeks.no(d.date) ? ' • Minggu ' + Weeks.no(d.date) : '') +
      ' • Guru: ' + Utils.escapeHtml(d.teacherName) + ' • ' + d.rows.length + ' kelas</div>';
    if (!d.rows.length) h += '<p>Tiada RPH bagi tarikh ini.</p>';
    var lastDate = '';
    d.rows.forEach(function (r, i) {
      if (multi && r.date !== lastDate) { lastDate = r.date; h += '<div class="section">' + Utils.escapeHtml(Utils.dayName(r.date)) + ', ' + Utils.displayDate(r.date) + '</div>'; }
      var ach = r.studentsTotal !== null && r.studentsTotal !== undefined && r.studentsTotal !== '' ? (r.studentsAchieved === null ? '-' : r.studentsAchieved) + ' / ' + r.studentsTotal + ' murid menguasai objektif' : '';
      h += '<div class="cls"><h3>' + (i + 1) + '. ' + Utils.escapeHtml(r.startTime + '–' + r.endTime + ' • ' + r.subjectName + ' • ' + r.className) +
        ' <span class="badge">' + Utils.escapeHtml(STATUS_MS[r.status] || r.status) + '</span></h3><table class="kv">' +
        row('Tajuk', r.topic) + row(RPH_FIELD_LABELS.contentStandard, r.contentStandard) + row(RPH_FIELD_LABELS.learningStandard, r.learningStandard) +
        row(RPH_FIELD_LABELS.objectives, r.objectives) + row(RPH_FIELD_LABELS.successCriteria, r.successCriteria) + row(RPH_FIELD_LABELS.setInduction, r.setInduction) +
        row(RPH_FIELD_LABELS.activities, r.activities) + row(RPH_FIELD_LABELS.closure, r.closure) + row('Pencapaian', ach) +
        row(RPH_FIELD_LABELS.reflection, r.reflection) + row(RPH_FIELD_LABELS.followUp, r.followUp) +
        (r.status === 'APPROVED' ? row('Disemak oleh', r.reviewerName + ' (' + Utils.displayDateTime(r.reviewedAt) + ')') : '') + '</table></div>';
    });
    h += '<table class="sig"><tr><td>Disediakan oleh:<div class="line">' + Utils.escapeHtml(d.teacherName) + '</div></td><td>Disemak oleh:<div class="line">&nbsp;</div></td></tr></table>' + footer() + '</body></html>';
    return h;
  }

  function rphHtml(r) {
    var row = function (label, val) { return '<tr><td>' + Utils.escapeHtml(label) + '</td><td>' + (val ? Utils.nl2br(val) : '-') + '</td></tr>'; };
    var h = '<html><head><meta charset="utf-8"><title>RPH ' + Utils.escapeHtml(r.rphId) + '</title>' + CSS + '</head><body>' + header();
    h += '<div class="title">Rancangan Pengajaran Harian</div><div class="meta">ID: ' + Utils.escapeHtml(r.rphId) + ' • Versi ' + (r.versionNo || 1) + ' • Status: <span class="badge">' + Utils.escapeHtml(STATUS_MS[r.status] || r.status) + '</span></div>';
    h += '<table class="kv">' + row('Guru', r.teacherName) + row('Tarikh / Hari', Utils.displayDate(r.date) + ' (' + r.day + ')' + (r.week ? ' • Minggu ' + r.week : '')) + row('Masa', r.startTime + ' – ' + r.endTime) +
      row('Subjek', r.subjectName) + row('Kelas', r.className) + row('Tajuk', r.topic) + '</table>';
    h += '<div class="section">Standard & Objektif</div><table class="kv">' + row(RPH_FIELD_LABELS.contentStandard, r.contentStandard) + row(RPH_FIELD_LABELS.learningStandard, r.learningStandard) +
      row(RPH_FIELD_LABELS.objectives, r.objectives) + row(RPH_FIELD_LABELS.successCriteria, r.successCriteria) + '</table>';
    h += '<div class="section">Aktiviti PdP</div><table class="kv">' + row(RPH_FIELD_LABELS.setInduction, r.setInduction) + row(RPH_FIELD_LABELS.activities, r.activities) + row(RPH_FIELD_LABELS.closure, r.closure) + '</table>';
    var ach = r.studentsTotal !== null && r.studentsTotal !== undefined && r.studentsTotal !== '' ? (r.studentsAchieved === null ? '-' : r.studentsAchieved) + ' / ' + r.studentsTotal + ' murid menguasai objektif' + (r.studentsNotAchieved ? '; ' + r.studentsNotAchieved + ' belum menguasai' : '') : '';
    h += '<div class="section">Refleksi</div><table class="kv">' + row('Pencapaian', ach) + row(RPH_FIELD_LABELS.reflection, r.reflection) + row(RPH_FIELD_LABELS.followUp, r.followUp) + '</table>';
    var sig = (r.status === 'APPROVED' && r.signatureFileId && Settings.get('pdf.showSignature')) ? Files.dataUri(r.signatureFileId) : '';
    h += '<table class="sig"><tr><td>Disediakan oleh:<div class="line">' + Utils.escapeHtml(r.teacherName) + '<br>Dihantar: ' + Utils.displayDateTime(r.submittedAt) + '</div></td><td>' +
      (r.status === 'APPROVED' ? 'Disemak & diluluskan oleh:' + (sig ? '<br><img src="' + sig + '" style="height:48px;margin-top:6px">' : '') +
        '<div class="line" style="margin-top:' + (sig ? '4px' : '40px') + '">' + Utils.escapeHtml(r.reviewerName) + '<br>' + Utils.displayDateTime(r.reviewedAt) +
        (r.reviewComments ? '<br>Ulasan: ' + Utils.escapeHtml(r.reviewComments) : '') + '</div>' : 'Semakan:<div class="line">' + Utils.escapeHtml(STATUS_MS[r.status] || r.status) + '</div>') +
      '</td></tr></table>' + footer() + '</body></html>';
    return h;
  }

  function toPdf(html, filename) {
    var blob = Utilities.newBlob(html, 'text/html', filename + '.html').getAs('application/pdf').setName(filename + '.pdf');
    return { filename: filename + '.pdf', mimeType: 'application/pdf', base64: Utilities.base64Encode(blob.getBytes()) };
  }

  function safeName(s) { return String(s).replace(/[^A-Za-z0-9_\-]+/g, '_').slice(0, 80); }

  return {
    TYPES: TYPES,
    build: build,

    my: function (p, ctx) {
      var teacher = Auth.requireTeacher(ctx);
      var period = Dashboard.period_({ period: p.period || 'month', date: p.date, from: p.from, to: p.to });
      var rep = teacherReport({ type: 'TEACHER', school: Settings.get('school.name'), period: period, periodLabel: Utils.displayDate(period.from) + ' – ' + Utils.displayDate(period.to),
        generatedAt: Utils.now(), generatedBy: ctx.user.name, summary: [], columns: [], rows: [] }, teacher.teacherId, period);
      var bySubject = {};
      rep.rows.forEach(function (r) {
        var k = r.subjectName + ' • ' + r.className;
        var x = bySubject[k] = bySubject[k] || { label: k, expected: 0, submitted: 0, approved: 0 };
        x.expected++; if (['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REVISION_REQUIRED'].indexOf(r.status) > -1) x.submitted++; if (r.status === 'APPROVED') x.approved++;
      });
      rep.bySubject = Object.keys(bySubject).map(function (k) { return bySubject[k]; });
      return rep;
    },

    generate: function (p, ctx) { return build(p, ctx); },

    exportPdf: function (p, ctx) {
      var rep = p.type === 'MY' ? this.my(p, ctx) : build(p, ctx);
      Audit.log(ctx, 'REPORT_EXPORT', 'REPORT', rep.type, { format: 'PDF', from: rep.period.from, to: rep.period.to });
      return toPdf(reportHtml(rep), safeName(rep.title + '_' + rep.period.from + '_' + rep.period.to));
    },

    /** XLSX via a temporary Google Sheet exported through the Drive export endpoint. */
    exportXlsx: function (p, ctx) {
      var rep = p.type === 'MY' ? this.my(p, ctx) : build(p, ctx);
      var tmp = SpreadsheetApp.create('tmp-report-' + Date.now());
      try {
        var sh = tmp.getSheets()[0];
        var values = [[rep.school], [rep.title], ['Tempoh: ' + rep.periodLabel], ['Dijana: ' + Utils.displayDateTime(rep.generatedAt) + ' oleh ' + rep.generatedBy], ['']];
        rep.summary.forEach(function (s) { values.push([s.label, String(s.value)]); });
        values.push(['']);
        values.push(['Bil'].concat(rep.columns.map(function (c) { return c.label; })));
        rep.rows.forEach(function (r, i) { values.push([i + 1].concat(rep.columns.map(function (c) { return r[c.key] === null || r[c.key] === undefined ? '' : String(r[c.key]); }))); });
        var width = Math.max.apply(null, values.map(function (v) { return v.length; }));
        values = values.map(function (v) { while (v.length < width) v.push(''); return v; });
        sh.getRange(1, 1, values.length, width).setValues(values);
        SpreadsheetApp.flush();
        var res = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + tmp.getId() + '/export?format=xlsx', { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
        if (res.getResponseCode() !== 200) throw new AppError('Eksport Excel gagal (HTTP ' + res.getResponseCode() + '). Gunakan CSV.', 'EXPORT_FAILED');
        Audit.log(ctx, 'REPORT_EXPORT', 'REPORT', rep.type, { format: 'XLSX', from: rep.period.from, to: rep.period.to });
        return { filename: safeName(rep.title + '_' + rep.period.from) + '.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', base64: Utilities.base64Encode(res.getBlob().getBytes()) };
      } finally {
        try { DriveApp.getFileById(tmp.getId()).setTrashed(true); } catch (e) { /* ignore */ }
      }
    },

    /** One printable page for a teacher's whole day (all classes). Reviewers may print teachers in scope. */
    rphDayHtml: function (p, ctx) { return { html: dayHtml(dayRecords(p, ctx)) }; },

    rphDayPdf: function (p, ctx) {
      var d = dayRecords(p, ctx);
      Audit.log(ctx, 'RPH_EXPORT_PDF', 'RPH_RECORDS', '', { from: d.date, to: d.to, count: d.rows.length });
      return toPdf(dayHtml(d), safeName('RPH_' + d.date + (d.to !== d.date ? '_' + d.to : '') + '_' + d.teacherName));
    },

    rphPdf: function (p, ctx) {
      var r = RPH.get(p, ctx);
      Audit.log(ctx, 'RPH_EXPORT_PDF', 'RPH_RECORDS', r.rphId, null);
      return toPdf(rphHtml(r), safeName('RPH_' + r.date + '_' + r.className + '_' + r.subjectCode));
    },

    rphPrintHtml: function (p, ctx) {
      var ids = Array.isArray(p.rphIds) ? p.rphIds.slice(0, 40) : [p.rphId];
      var docs = ids.map(function (id) { return rphHtml(RPH.get({ rphId: id }, ctx)); });
      if (docs.length === 1) return { html: docs[0] };
      // Combine several RPH into one printable document with page breaks.
      var bodies = docs.map(function (d) { return d.replace(/^[\s\S]*<body>/, '').replace(/<\/body>[\s\S]*$/, ''); });
      return { html: '<html><head><meta charset="utf-8">' + CSS + '</head><body>' + bodies.join('<div style="page-break-after:always"></div>') + '</body></html>' };
    },

    reportHtml: reportHtml,
    rphHtml: rphHtml
  };
})();
