/**
 * DSKPService.js – Dokumen Standard Kurikulum dan Pentaksiran per subject + form (tingkatan).
 *
 * The school loads each DSKP once (Excel/CSV parsed directly, PDF/image/Word read by Gemini) and verifies
 * the rows before saving. The system ships NO curriculum content of its own. Teachers then pick
 * Tema/Tajuk → Standard Kandungan → Standard Pembelajaran from dropdowns in the RPH editor.
 * When a subject/form has no DSKP yet, the options fall back to the school's RPT rows (marked as such).
 *
 * Managed by: Super Admin / admin.masterdata (all subjects), the head of the subject's panel,
 * a Ketua Panitia of that panel or a Ketua Bidang of its department (server-side check).
 */
var DSKP = (function () {
  var MAX_ITEMS = 600;
  var HEAD = {
    theme: /^(tema|bidang|bidang pembelajaran|modul|komponen)\b/,
    topic: /^(tajuk|topik|unit|bab)\b/,
    contentStandard: /standard\s*kandungan|^sk\b|content standard/,
    learningStandard: /standard\s*pembelajaran|^sp\b|learning standard/
  };

  /** "2.1.1 Menerangkan …\n2.1.2 …" → separate SP lines. A line without a leading code continues the previous one. */
  function splitStandards(text) {
    var out = [];
    String(text || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(String).forEach(function (l) {
      if (!out.length || /^\(?[0-9]+(\.[0-9]+)+\)?\s/.test(l) || /^[•\-•]\s*/.test(l)) out.push(l.replace(/^[•\-•]\s*/, ''));
      else out[out.length - 1] += ' ' + l;
    });
    return out;
  }

  /** Table rows → flat items (one per SP). Blank theme/topic/SK cells inherit the row above (merged cells). */
  function parseTable(rows) {
    rows = (rows || []).filter(function (r) { return r && r.some(function (c) { return String(c).trim(); }); });
    var hi = -1, map = null;
    for (var i = 0; i < Math.min(rows.length, 15) && hi < 0; i++) {
      var m = {};
      rows[i].forEach(function (c, j) {
        var t = String(c).trim().toLowerCase();
        Object.keys(HEAD).forEach(function (k) { if (m[k] === undefined && HEAD[k].test(t)) m[k] = j; });
      });
      if (m.contentStandard !== undefined && m.learningStandard !== undefined) { hi = i; map = m; }
    }
    if (hi < 0) return [];
    var out = [], last = { theme: '', topic: '', contentStandard: '' };
    rows.slice(hi + 1).forEach(function (r) {
      var cell = function (k) { return map[k] === undefined ? '' : String(r[map[k]] === undefined || r[map[k]] === null ? '' : r[map[k]]).trim(); };
      var theme = cell('theme') || last.theme, topic = cell('topic') || last.topic, sk = cell('contentStandard') || last.contentStandard;
      if (cell('theme') && !cell('topic')) topic = '';
      last = { theme: theme, topic: topic, contentStandard: sk };
      splitStandards(cell('learningStandard')).forEach(function (sp) { out.push({ theme: theme, topic: topic, contentStandard: sk, learningStandard: sp }); });
    });
    return out;
  }

  function clean(list, lenient) {
    if (!Array.isArray(list)) throw new AppError('Tiada baris DSKP.', 'VALIDATION');
    if (lenient) list = list.slice(0, MAX_ITEMS);
    if (list.length > MAX_ITEMS) throw new AppError('Terlalu banyak baris DSKP (maks ' + MAX_ITEMS + ').', 'VALIDATION');
    return list.map(function (e, i) {
      var o = { theme: Utils.clean(e.theme, 300), topic: Utils.clean(e.topic, 300), contentStandard: Utils.clean(e.contentStandard, 1000), learningStandard: Utils.clean(e.learningStandard, 1500) };
      if (!o.contentStandard || !o.learningStandard) {
        if (lenient) return null;
        throw new AppError('Baris ' + (i + 1) + ': Standard Kandungan dan Standard Pembelajaran wajib diisi.', 'VALIDATION');
      }
      return o;
    }).filter(Boolean);
  }

  /** May ctx manage the DSKP of this subject? */
  function canManage(ctx, subject) {
    if (!subject) return false;
    if (ctx.perms.indexOf('*') > -1 || Auth.can(ctx, 'admin.masterdata')) return true;
    var panel = subject.panelId ? DB.get('SUBJECT_PANELS', subject.panelId) : null;
    if (!panel) return false;
    if (panel.headUserId === ctx.user.userId) return true;
    if (!ctx.teacher) return false;
    if (ctx.user.roleId === 'KETUA_PANITIA' && ctx.teacher.panelId === panel.panelId) return true;
    if (ctx.user.roleId === 'KETUA_BIDANG' && panel.departmentId && ctx.teacher.departmentId === panel.departmentId) return true;
    var dep = panel.departmentId ? DB.get('DEPARTMENTS', panel.departmentId) : null;
    return !!(dep && dep.headUserId === ctx.user.userId);
  }

  function assertManage(ctx, subject) {
    if (!subject) throw new AppError('Sila pilih subjek.', 'VALIDATION');
    if (!canManage(ctx, subject)) throw new AppError('Hanya Ketua Panitia / Ketua Bidang subjek ini atau pentadbir boleh mengurus DSKP ' + subject.name + '.', 'FORBIDDEN');
  }

  function formOf(v) {
    var f = Number(v);
    if (!(f >= 1 && f <= 6 && Math.floor(f) === f)) throw new AppError('Sila pilih tingkatan (1–6).', 'VALIDATION');
    return f;
  }

  /** Flat items → [{topic, theme, sks:[{sk, sps:[]}]}] keeping the original order. */
  function tree(items) {
    var topics = [], byTopic = {};
    items.forEach(function (it) {
      var tkey = (it.theme || '') + '|' + (it.topic || '');
      var t = byTopic[tkey];
      if (!t) { t = byTopic[tkey] = { theme: it.theme || '', topic: it.topic || '', sks: [], bySk: {} }; topics.push(t); }
      var sk = t.bySk[it.contentStandard];
      if (!sk) { sk = t.bySk[it.contentStandard] = { sk: it.contentStandard, sps: [] }; t.sks.push(sk); }
      if (it.learningStandard && sk.sps.indexOf(it.learningStandard) === -1) sk.sps.push(it.learningStandard);
    });
    return topics.map(function (t) { delete t.bySk; return t; });
  }

  /** RPT rows of subject + form → flat items (fallback when no DSKP has been loaded). */
  function rptItems(subjectId, form) {
    var docs = DB.all('RPT_DOCUMENTS', function (d) { return d.subjectId === subjectId && Number(d.form) === form; });
    if (!docs.length) return [];
    var ids = Utils.indexBy(docs.map(function (d) { return { id: d.rptId }; }), 'id');
    var out = [];
    DB.all('RPT_ENTRIES', function (e) { return ids[e.rptId]; }).sort(function (a, b) { return a.weekFrom - b.weekFrom; }).forEach(function (e) {
      var sks = splitStandards(e.contentStandard), sps = splitStandards(e.learningStandard);
      if (!sks.length) return;
      sps.forEach(function (sp) {
        var code = (sp.match(/^\(?([0-9]+(\.[0-9]+)+)/) || [])[1] || '';
        var sk = sks.filter(function (k) { var c = (k.match(/^\(?([0-9]+(\.[0-9]+)*)/) || [])[1]; return c && code.indexOf(c + '.') === 0; })[0] || sks[0];
        out.push({ theme: e.theme || '', topic: e.topic || '', contentStandard: sk, learningStandard: sp });
      });
      if (!sps.length) sks.forEach(function (sk) { out.push({ theme: e.theme || '', topic: e.topic || '', contentStandard: sk, learningStandard: '' }); });
    });
    return out;
  }

  var api = {
    parseTable: parseTable, splitStandards: splitStandards, canManage: canManage,

    list: function (p, ctx) {
      var subjects = Utils.indexBy(DB.all('SUBJECTS'), 'subjectId');
      var users = Utils.indexBy(DB.all('USERS'), 'userId');
      var sets = DB.all('DSKP_SETS').map(function (d) {
        var sub = subjects[d.subjectId];
        return { setId: d.setId, subjectId: d.subjectId, subjectName: sub ? sub.name : '?', form: d.form, title: d.title || '', itemCount: d.itemCount || 0,
          fileName: d.fileName || '', sourceType: d.sourceType || '', updatedAt: d.updatedAt || d.createdAt, updatedByName: users[d.updatedBy] ? users[d.updatedBy].name : '',
          canManage: canManage(ctx, sub) };
      }).sort(function (a, b) { return a.subjectName.localeCompare(b.subjectName) || a.form - b.form; });
      var manageable = Object.keys(subjects).map(function (k) { return subjects[k]; }).filter(function (s) { return s.status !== 'INACTIVE' && canManage(ctx, s); })
        .map(function (s) { return { subjectId: s.subjectId, name: s.name }; }).sort(function (a, b) { return a.name.localeCompare(b.name); });
      return { sets: sets, manageable: manageable };
    },

    get: function (p, ctx) {
      var d = DB.get('DSKP_SETS', p.setId);
      if (!d) throw new AppError('DSKP tidak dijumpai.', 'NOT_FOUND');
      var sub = DB.get('SUBJECTS', d.subjectId);
      return { setId: d.setId, subjectId: d.subjectId, subjectName: sub ? sub.name : '', form: d.form, title: d.title || '', fileName: d.fileName || '',
        canManage: canManage(ctx, sub),
        items: DB.all('DSKP_ITEMS', function (x) { return x.setId === d.setId; }).sort(function (a, b) { return a.seq - b.seq; })
          .map(function (x) { return Utils.pick(x, ['theme', 'topic', 'contentStandard', 'learningStandard']); }) };
    },

    /** Reads a DSKP file into candidate rows for verification (nothing saved). */
    upload: function (p, ctx) {
      var subject = DB.get('SUBJECTS', p.subjectId);
      assertManage(ctx, subject);
      var form = formOf(p.form);
      var file = p.file || {};
      var name = String(file.name || '').toLowerCase(), mime = String(file.mimeType || '');
      var saved = Files.save(file, 'DSKP', 'rpt');
      var items, sourceType, aiUsed = false;
      if (/\.csv$/.test(name) || mime === 'text/csv') {
        sourceType = 'CSV'; items = parseTable(Utilities.parseCsv(saved.blob.getDataAsString('UTF-8').replace(/^﻿/, '')));
      } else if (/\.xlsx?$/.test(name) || mime.indexOf('spreadsheet') > -1 || mime === 'application/vnd.ms-excel') {
        sourceType = 'XLSX'; items = parseTable(Timetable.readSpreadsheetBlob(saved.blob));
      } else {
        var hint = { subject: subject.name, form: form };
        if (/\.docx$/.test(name) || mime.indexOf('wordprocessingml') > -1) { sourceType = 'DOCX'; items = AI.extractDskp(Object.assign(hint, { text: RPT.docxText(saved.blob) }), ctx).items; }
        else { sourceType = mime === 'application/pdf' ? 'PDF' : 'IMAGE'; items = AI.extractDskp(Object.assign(hint, { base64: file.base64, mimeType: mime }), ctx).items; }
        aiUsed = true;
      }
      items = clean(items, true);
      if (!items.length) {
        throw new AppError(aiUsed ? 'AI tidak menemui Standard Kandungan / Standard Pembelajaran dalam fail ini. Cuba fail yang lebih jelas atau isi secara manual.'
          : 'Lajur DSKP tidak dikenal pasti. Gunakan tajuk lajur: Tema, Tajuk, Standard Kandungan, Standard Pembelajaran.', 'PARSE_FAILED');
      }
      Audit.log(ctx, 'DSKP_UPLOAD', 'SUBJECTS', subject.subjectId, { form: form, fileId: saved.fileId, sourceType: sourceType, rows: items.length });
      return { fileId: saved.fileId, fileName: saved.name, sourceType: sourceType, aiUsed: aiUsed, items: items };
    },

    /** Saves verified rows: one DSKP per subject + form; saving again replaces its rows. */
    save: function (p, ctx) {
      var subject = DB.get('SUBJECTS', p.subjectId);
      assertManage(ctx, subject);
      var form = formOf(p.form);
      var items = clean(p.items);
      if (!items.length) throw new AppError('Tiada baris DSKP untuk disimpan.', 'VALIDATION');
      var set;
      DB.withLock(function () {
        var existing = DB.find('DSKP_SETS', function (d) { return d.subjectId === subject.subjectId && Number(d.form) === form; });
        var data = { subjectId: subject.subjectId, form: form, title: Utils.clean(p.title, 150) || ('DSKP ' + subject.name + ' Tingkatan ' + form), itemCount: items.length, updatedBy: ctx.user.userId };
        if (p.fileId) { data.fileId = String(p.fileId); data.fileName = Utils.clean(p.fileName, 150); data.sourceType = Utils.clean(p.sourceType, 10); }
        if (existing) {
          set = DB.update('DSKP_SETS', existing.setId, data);
          var old = DB.all('DSKP_ITEMS', function (x) { return x.setId === existing.setId; }).map(function (x) { return x.itemId; });
          if (old.length) DB.removeMany('DSKP_ITEMS', old);
        } else {
          set = DB.insert('DSKP_SETS', data);
        }
        var now = Utils.now();
        DB.insertMany('DSKP_ITEMS', items.map(function (it, i) { return Object.assign({ setId: set.setId, seq: i + 1, createdAt: now }, it); }));
      });
      Audit.log(ctx, 'DSKP_SAVE', 'DSKP_SETS', set.setId, { subjectId: subject.subjectId, form: form, rows: items.length });
      return api.get({ setId: set.setId }, ctx);
    },

    remove: function (p, ctx) {
      var d = DB.get('DSKP_SETS', p.setId);
      if (!d) throw new AppError('DSKP tidak dijumpai.', 'NOT_FOUND');
      assertManage(ctx, DB.get('SUBJECTS', d.subjectId));
      DB.withLock(function () {
        var ids = DB.all('DSKP_ITEMS', function (x) { return x.setId === d.setId; }).map(function (x) { return x.itemId; });
        if (ids.length) DB.removeMany('DSKP_ITEMS', ids);
        DB.remove('DSKP_SETS', d.setId);
      });
      Audit.log(ctx, 'DSKP_DELETE', 'DSKP_SETS', d.setId, { subjectId: d.subjectId, form: d.form });
      return true;
    },

    /**
     * Dropdown options for the RPH editor: p.subjectId + (p.classId | p.form).
     * Returns {source: 'DSKP'|'RPT'|null, subjectName, form, topics:[{theme, topic, sks:[{sk, sps}]}]}.
     */
    options: function (p, ctx) {
      var subject = DB.get('SUBJECTS', p.subjectId);
      if (!subject) throw new AppError('Subjek tidak sah.', 'VALIDATION');
      var cls = p.classId ? DB.get('CLASSES', p.classId) : null;
      var form = Number(cls ? cls.form : p.form) || null;
      var out = { source: null, subjectId: subject.subjectId, subjectName: subject.name, form: form, topics: [], canManage: canManage(ctx, subject) };
      if (!form) return out;
      var set = DB.find('DSKP_SETS', function (d) { return d.subjectId === subject.subjectId && Number(d.form) === form; });
      var items = set ? DB.all('DSKP_ITEMS', function (x) { return x.setId === set.setId; }).sort(function (a, b) { return a.seq - b.seq; }) : [];
      if (items.length) out.source = 'DSKP';
      else { items = rptItems(subject.subjectId, form); if (items.length) out.source = 'RPT'; }
      out.topics = tree(items);
      return out;
    }
  };
  return api;
})();
