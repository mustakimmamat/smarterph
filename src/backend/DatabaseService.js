/**
 * DatabaseService.js – the only module that touches SpreadsheetApp.
 *
 * - Header-mapped columns (column order in the sheet does not matter).
 * - Typed (de)serialisation according to SCHEMA.
 * - Per-execution memoisation: each table is read with ONE getValues() call per request.
 * - Batched writes; all writes must run inside DB.withLock().
 * - Formula-injection protection and plain-text formatting.
 *
 * To migrate to Firebase/Cloud SQL, re-implement this module with the same public API.
 */
var DB = (function () {
  var _ss = null;
  var _tables = {}; // name -> { sheet, headers, rows, byId }
  var _lockDepth = 0;
  var _lock = null;

  function spreadsheet() {
    if (_ss) return _ss;
    var id = PropertiesService.getScriptProperties().getProperty(PROP.SPREADSHEET_ID);
    if (id) {
      _ss = SpreadsheetApp.openById(id);
    } else {
      _ss = SpreadsheetApp.getActiveSpreadsheet();
      if (!_ss) throw new AppError('Pangkalan data belum dikonfigurasi. Tetapkan SPREADSHEET_ID dalam Script Properties.', 'DB_NOT_CONFIGURED');
    }
    return _ss;
  }

  function schemaOf(name) {
    var s = SCHEMA[name];
    if (!s) throw new AppError('Jadual tidak dikenali: ' + name, 'DB_UNKNOWN_TABLE');
    return s;
  }

  function colType(schema, colName) {
    for (var i = 0; i < schema.columns.length; i++) if (schema.columns[i].name === colName) return schema.columns[i].type;
    return 'string';
  }

  /* ---------- (de)serialisation ---------- */

  function deserialize(type, v) {
    switch (type) {
      case 'number':
        if (v === '' || v === null || v === undefined) return null;
        var n = Number(v); return isNaN(n) ? null : n;
      case 'boolean':
        return v === true || String(v).toUpperCase() === 'TRUE';
      case 'json':
        return Utils.parseJson(v, v === '' ? null : v);
      case 'csv':
        return Utils.csv(v);
      case 'date':
        return Utils.toDateStr(v);
      case 'time':
        return Utils.toTimeStr(v);
      case 'datetime':
        return Utils.toDateTimeStr(v);
      default:
        return v === null || v === undefined ? '' : String(v);
    }
  }

  function serialize(type, v) {
    if (v === null || v === undefined) return '';
    var out;
    switch (type) {
      case 'number': out = (v === '' || isNaN(Number(v))) ? '' : Number(v); break;
      case 'boolean': out = v === true || String(v).toUpperCase() === 'TRUE' ? 'TRUE' : 'FALSE'; break;
      case 'json': out = typeof v === 'string' ? v : JSON.stringify(v); break;
      case 'csv': out = Array.isArray(v) ? v.join(',') : String(v); break;
      default: out = String(v);
    }
    if (typeof out === 'string') {
      if (out.length > 49000) out = out.slice(0, 49000) + '…[dipotong]';
      // Prevent formula injection: Sheets would evaluate strings starting with these chars.
      if (/^[=+\-@]/.test(out)) out = "'" + out;
      // Keep dates, times and number-like text as text even in cells that are not formatted as
      // plain text (Sheets would turn "07:30" into a 1899 time value and "0123" into 123).
      else if (type !== 'boolean' && /^[0-9][0-9:\/.\- ]*$/.test(out)) out = "'" + out;
    }
    return out;
  }

  /**
   * Makes sure the sheet grid has at least `rows` rows and `cols` columns (a new sheet has 1000 × 26;
   * writing outside the grid fails). New rows/columns are formatted as plain text.
   */
  function ensureGrid(sheet, rows, cols) {
    var maxR = sheet.getMaxRows(), maxC = sheet.getMaxColumns();
    if (cols > maxC) {
      sheet.insertColumnsAfter(maxC, cols - maxC);
      try { sheet.getRange(1, maxC + 1, sheet.getMaxRows(), cols - maxC).setNumberFormat('@'); } catch (e) { /* cosmetic */ }
    }
    if (rows > maxR) {
      var add = rows - maxR + 500;
      sheet.insertRowsAfter(maxR, add);
      try { sheet.getRange(maxR + 1, 1, add, Math.max(cols, maxC)).setNumberFormat('@'); } catch (e) { /* values are also written as text */ }
    }
  }

  /* ---------- loading ---------- */

  function load(name) {
    if (_tables[name]) return _tables[name];
    var schema = schemaOf(name);
    var sheet = spreadsheet().getSheetByName(name);
    if (!sheet) throw new AppError('Helaian "' + name + '" tiada. Jalankan inisialisasi pangkalan data.', 'DB_SHEET_MISSING');
    var values = sheet.getLastRow() > 0 ? sheet.getDataRange().getValues() : [[]];
    var headers = (values[0] || []).map(function (h) { return String(h).trim(); });
    var types = headers.map(function (h) { return colType(schema, h); });
    var rows = [];
    var byId = {};
    for (var r = 1; r < values.length; r++) {
      var raw = values[r];
      var o = {};
      var empty = true;
      for (var c = 0; c < headers.length; c++) {
        if (!headers[c]) continue;
        if (raw[c] !== '' && raw[c] !== null) empty = false;
        o[headers[c]] = deserialize(types[c], raw[c]);
      }
      if (empty) continue;
      Object.defineProperty(o, '__row', { value: r + 1, enumerable: false, writable: true });
      rows.push(o);
      if (o[schema.pk]) byId[o[schema.pk]] = o;
    }
    _tables[name] = { sheet: sheet, headers: headers, rows: rows, byId: byId, schema: schema };
    return _tables[name];
  }

  function toRow(t, obj) {
    return t.headers.map(function (h) { return h ? serialize(colType(t.schema, h), obj[h]) : ''; });
  }

  function clone(o) {
    if (!o) return null;
    var c = {};
    for (var k in o) c[k] = Array.isArray(o[k]) ? o[k].slice() : o[k];
    return c;
  }

  function validateRequired(schema, obj) {
    var missing = [];
    schema.columns.forEach(function (c) {
      if (c.required && c.name !== schema.pk && (obj[c.name] === undefined || obj[c.name] === null || String(obj[c.name]).trim() === '')) missing.push(c.name);
      if (c.enum && obj[c.name] && c.enum.indexOf(obj[c.name]) === -1) throw new AppError('Nilai tidak sah untuk ' + c.name, 'VALIDATION');
    });
    if (missing.length) throw new AppError('Medan wajib tiada: ' + missing.join(', '), 'VALIDATION', { missing: missing });
  }

  function checkUnique(t, obj, ignoreId) {
    (t.schema.unique || []).forEach(function (field) {
      var val = String(obj[field] || '').toLowerCase();
      if (!val) return;
      var dup = t.rows.some(function (r) { return String(r[field] || '').toLowerCase() === val && r[t.schema.pk] !== ignoreId; });
      if (dup) throw new AppError('Rekod dengan ' + field + ' "' + obj[field] + '" sudah wujud.', 'DUPLICATE');
    });
  }

  function assertLocked() {
    if (_lockDepth === 0) throw new AppError('Operasi tulis mesti dalam DB.withLock()', 'DB_LOCK_REQUIRED');
  }

  function prepareNew(t, data) {
    var schema = t.schema;
    var now = Utils.now();
    var obj = {};
    schema.columns.forEach(function (c) {
      if (data[c.name] !== undefined) obj[c.name] = data[c.name];
      else if (c.default !== undefined) obj[c.name] = c.default;
    });
    if (!obj[schema.pk]) obj[schema.pk] = Utils.uid(schema.prefix);
    if (t.byId[obj[schema.pk]]) throw new AppError('ID rekod sudah wujud: ' + obj[schema.pk], 'DUPLICATE');
    if (t.headers.indexOf('createdAt') > -1 && !obj.createdAt) obj.createdAt = now;
    if (t.headers.indexOf('updatedAt') > -1 && !obj.updatedAt) obj.updatedAt = now;
    validateRequired(schema, obj);
    checkUnique(t, obj, null);
    return obj;
  }

  /* ---------- public API ---------- */
  var api = {
    spreadsheet: spreadsheet,

    /** Runs fn while holding the script lock (re-entrant). Reloads tables to see others' writes. */
    withLock: function (fn) {
      if (_lockDepth > 0) { _lockDepth++; try { return fn(); } finally { _lockDepth--; } }
      _lock = LockService.getScriptLock();
      if (!_lock.tryLock(20000)) throw new AppError('Sistem sibuk. Sila cuba sebentar lagi.', 'LOCK_TIMEOUT');
      _lockDepth = 1;
      _tables = {}; // fresh read inside the lock
      try { return fn(); } finally {
        _lockDepth = 0;
        try { SpreadsheetApp.flush(); } catch (e) { /* ignore */ }
        _lock.releaseLock();
      }
    },

    /** All rows (copies). Optional predicate. */
    all: function (name, pred) {
      var rows = load(name).rows;
      var out = [];
      for (var i = 0; i < rows.length; i++) if (!pred || pred(rows[i])) out.push(clone(rows[i]));
      return out;
    },

    /** Rows matching all key/value pairs in criteria (arrays = "in"). */
    where: function (name, criteria) {
      var keys = Object.keys(criteria || {});
      return api.all(name, function (r) {
        return keys.every(function (k) {
          var c = criteria[k];
          return Array.isArray(c) ? c.indexOf(r[k]) > -1 : r[k] === c;
        });
      });
    },

    find: function (name, pred) {
      var rows = load(name).rows;
      for (var i = 0; i < rows.length; i++) if (pred(rows[i])) return clone(rows[i]);
      return null;
    },

    get: function (name, id) {
      if (!id) return null;
      return clone(load(name).byId[id] || null);
    },

    count: function (name) { return load(name).rows.length; },

    insert: function (name, data) {
      return api.insertMany(name, [data])[0];
    },

    /** Batch insert – one setValues() call. */
    insertMany: function (name, list) {
      assertLocked();
      if (!list || !list.length) return [];
      var t = load(name);
      var objs = list.map(function (d) {
        var o = prepareNew(t, d);
        t.byId[o[t.schema.pk]] = o; // reserve id for duplicate checks within the batch
        return o;
      });
      var start = Math.max(t.sheet.getLastRow(), 1) + 1;
      ensureGrid(t.sheet, start + objs.length - 1, t.headers.length);
      t.sheet.getRange(start, 1, objs.length, t.headers.length).setValues(objs.map(function (o) { return toRow(t, o); }));
      objs.forEach(function (o, i) {
        Object.defineProperty(o, '__row', { value: start + i, enumerable: false, writable: true });
        t.rows.push(o);
      });
      return objs.map(clone);
    },

    update: function (name, id, patch) {
      return api.updateMany(name, [{ id: id, patch: patch }])[0];
    },

    /** Batch update. Large batches rewrite the table body in a single call. */
    updateMany: function (name, items) {
      assertLocked();
      var t = load(name);
      if (t.schema.appendOnly) throw new AppError('Jadual ' + name + ' tidak boleh diubah (append-only).', 'DB_APPEND_ONLY');
      var now = Utils.now();
      var changed = items.map(function (it) {
        var row = t.byId[it.id];
        if (!row) throw new AppError('Rekod tidak dijumpai: ' + it.id, 'NOT_FOUND');
        var next = clone(row);
        Object.keys(it.patch).forEach(function (k) { if (k !== t.schema.pk && k !== 'createdAt') next[k] = it.patch[k]; });
        if (t.headers.indexOf('updatedAt') > -1) next.updatedAt = now;
        validateRequired(t.schema, next);
        checkUnique(t, next, it.id);
        Object.keys(next).forEach(function (k) { row[k] = next[k]; });
        return row;
      });
      if (changed.length > 25) {
        var body = t.rows.map(function (r) { return toRow(t, r); });
        ensureGrid(t.sheet, body.length + 1, t.headers.length);
        if (body.length) t.sheet.getRange(2, 1, body.length, t.headers.length).setValues(body);
        t.rows.forEach(function (r, i) { r.__row = i + 2; });
      } else {
        changed.forEach(function (r) { t.sheet.getRange(r.__row, 1, 1, t.headers.length).setValues([toRow(t, r)]); });
      }
      return changed.map(clone);
    },

    remove: function (name, id) {
      return api.removeMany(name, [id]);
    },

    removeMany: function (name, ids) {
      assertLocked();
      var t = load(name);
      if (t.schema.appendOnly) throw new AppError('Jadual ' + name + ' tidak boleh dipadam (append-only).', 'DB_APPEND_ONLY');
      var rows = ids.map(function (id) { return t.byId[id]; }).filter(Boolean)
        .sort(function (a, b) { return b.__row - a.__row; });
      rows.forEach(function (r) { t.sheet.deleteRow(r.__row); });
      delete _tables[name]; // row numbers shifted
      return rows.length;
    },

    /** Clears memoised tables (e.g. after external changes). */
    reset: function () { _tables = {}; },

    /** Replaces the whole body of a table (used by restore). */
    replaceAll: function (name, objects) {
      assertLocked();
      var t = load(name);
      var lastRow = t.sheet.getLastRow();
      if (lastRow > 1) t.sheet.getRange(2, 1, lastRow - 1, t.headers.length).clearContent();
      ensureGrid(t.sheet, objects.length + 1, t.headers.length);
      if (objects.length) t.sheet.getRange(2, 1, objects.length, t.headers.length).setValues(objects.map(function (o) { return toRow(t, o); }));
      delete _tables[name];
      return objects.length;
    },

    /**
     * Creates missing sheets and missing header columns. Never deletes or rewrites existing data.
     * @return {{created:string[], columnsAdded:Object, ok:string[]}}
     */
    ensureSchema: function () {
      var ss = spreadsheet();
      var report = { created: [], columnsAdded: {}, ok: [] };
      Object.keys(SCHEMA).forEach(function (name) {
        var schema = SCHEMA[name];
        var wanted = schema.columns.map(function (c) { return c.name; });
        var sheet = ss.getSheetByName(name);
        if (!sheet) {
          sheet = ss.insertSheet(name);
          ensureGrid(sheet, 1, wanted.length);
          sheet.getRange(1, 1, 1, wanted.length).setValues([wanted]);
          report.created.push(name);
        } else {
          var lastCol = sheet.getLastColumn();
          var existing = lastCol > 0 ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
          var missing = wanted.filter(function (w) { return existing.indexOf(w) === -1; });
          if (missing.length) {
            ensureGrid(sheet, 1, existing.length + missing.length);
            sheet.getRange(1, existing.length + 1, 1, missing.length).setValues([missing]);
            report.columnsAdded[name] = missing;
          } else {
            report.ok.push(name);
          }
        }
        var width = Math.max(sheet.getLastColumn(), wanted.length);
        try {
          sheet.getRange(1, 1, sheet.getMaxRows(), width).setNumberFormat('@'); // plain text: no auto-conversion
          sheet.getRange(1, 1, 1, width).setFontWeight('bold').setBackground('#0B1F3A').setFontColor('#FFFFFF');
          sheet.setFrozenRows(1);
        } catch (e) { /* formatting is cosmetic */ }
      });
      _tables = {};
      return report;
    },

    /** Row counts per table – for the database management page. */
    stats: function () {
      var ss = spreadsheet();
      return Object.keys(SCHEMA).map(function (name) {
        var sh = ss.getSheetByName(name);
        return { table: name, exists: !!sh, rows: sh ? Math.max(sh.getLastRow() - 1, 0) : 0, columns: sh ? sh.getLastColumn() : 0 };
      });
    },

    /** Foreign-key integrity scan (read only). */
    integrityCheck: function () {
      var issues = [];
      Object.keys(SCHEMA).forEach(function (name) {
        var schema = SCHEMA[name];
        var fks = schema.columns.filter(function (c) { return c.fk; });
        if (!fks.length) return;
        var rows;
        try { rows = load(name).rows; } catch (e) { issues.push({ table: name, issue: e.message }); return; }
        fks.forEach(function (c) {
          var target;
          try { target = load(c.fk).byId; } catch (e) { return; }
          rows.forEach(function (r) {
            if (r[c.name] && !target[r[c.name]]) issues.push({ table: name, id: r[schema.pk], issue: c.name + ' → ' + c.fk + ' tidak wujud (' + r[c.name] + ')' });
          });
        });
      });
      return issues.slice(0, 500);
    }
  };
  return api;
})();
