/**
 * MasterDataService.js – departments, subject panels, subjects and classes (generic CRUD).
 */
var MasterData = (function () {
  var DEF = {
    DEPARTMENTS: { fields: { code: 20, name: 120, headUserId: 40, status: 10 }, required: ['code', 'name'], fk: { headUserId: 'USERS' } },
    SUBJECT_PANELS: { fields: { code: 20, name: 120, departmentId: 40, headUserId: 40, status: 10 }, required: ['code', 'name'], fk: { departmentId: 'DEPARTMENTS', headUserId: 'USERS' } },
    SUBJECTS: { fields: { code: 20, name: 120, panelId: 40, levels: 60, status: 10 }, required: ['code', 'name'], fk: { panelId: 'SUBJECT_PANELS' } },
    CLASSES: { fields: { name: 60, form: 2, year: 10, studentCount: 4, homeroomTeacherId: 40, status: 10 }, required: ['name'], fk: { homeroomTeacherId: 'TEACHERS' } }
  };
  /** Where each entity is referenced – used to block unsafe deletion. */
  var REFS = {
    DEPARTMENTS: [['TEACHERS', 'departmentId'], ['SUBJECT_PANELS', 'departmentId']],
    SUBJECT_PANELS: [['TEACHERS', 'panelId'], ['SUBJECTS', 'panelId']],
    SUBJECTS: [['TIMETABLE_SESSIONS', 'subjectId'], ['RPH_RECORDS', 'subjectId']],
    CLASSES: [['TIMETABLE_SESSIONS', 'classId'], ['RPH_RECORDS', 'classId']]
  };

  function def(table) {
    if (!DEF[table]) throw new AppError('Jenis data induk tidak sah.', 'VALIDATION');
    return DEF[table];
  }

  return {
    /** All master data in one call (for dropdowns). */
    all: function () {
      return {
        departments: DB.all('DEPARTMENTS').sort(function (a, b) { return a.name.localeCompare(b.name); }),
        panels: DB.all('SUBJECT_PANELS').sort(function (a, b) { return a.name.localeCompare(b.name); }),
        subjects: DB.all('SUBJECTS').sort(function (a, b) { return a.name.localeCompare(b.name); }),
        classes: DB.all('CLASSES').sort(function (a, b) { return (a.form || 0) - (b.form || 0) || a.name.localeCompare(b.name); })
      };
    },

    save: function (p, ctx) {
      var table = p.table;
      var d = def(table);
      var pk = SCHEMA[table].pk;
      var data = {};
      Object.keys(d.fields).forEach(function (f) {
        if (p.data[f] === undefined) return;
        var type = SCHEMA[table].columns.filter(function (c) { return c.name === f; })[0].type;
        data[f] = type === 'number' ? Utils.int(p.data[f], 0, 9999) : (type === 'csv' ? Utils.csv(p.data[f]) : Utils.clean(p.data[f], d.fields[f]));
      });
      Utils.require(data, d.required, { code: 'Kod', name: 'Nama' });
      Object.keys(d.fk).forEach(function (f) {
        if (data[f] && !DB.get(d.fk[f], data[f])) throw new AppError('Rujukan ' + f + ' tidak sah.', 'VALIDATION');
      });
      if (data.status && ['ACTIVE', 'INACTIVE'].indexOf(data.status) === -1) data.status = 'ACTIVE';
      var id = p.data[pk];
      var row;
      DB.withLock(function () {
        if (id) {
          var before = DB.get(table, id);
          if (!before) throw new AppError('Rekod tidak dijumpai.', 'NOT_FOUND');
          row = DB.update(table, id, data);
          Audit.log(ctx, 'MASTERDATA_UPDATE', table, id, Audit.diff(before, data, Object.keys(data)));
        } else {
          row = DB.insert(table, data);
          Audit.log(ctx, 'MASTERDATA_CREATE', table, row[pk], data);
        }
      });
      return row;
    },

    remove: function (p, ctx) {
      var table = p.table;
      def(table);
      var id = p.id;
      var refs = (REFS[table] || []).filter(function (r) {
        return !!DB.find(r[0], function (x) { return x[r[1]] === id; });
      });
      if (refs.length) throw new AppError('Rekod sedang digunakan (' + refs.map(function (r) { return r[0]; }).join(', ') + '). Tukar status kepada TIDAK AKTIF sebagai ganti.', 'IN_USE');
      DB.withLock(function () { DB.remove(table, id); });
      Audit.log(ctx, 'MASTERDATA_DELETE', table, id, null);
      return true;
    }
  };
})();
