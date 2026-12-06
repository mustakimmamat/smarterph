/**
 * gas-mocks.js – minimal in-memory emulation of the Google Apps Script services used by the backend,
 * so the real backend source can run under Node for automated tests and the local dev server.
 * Not a full emulator: only the API surface the project uses.
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function fmtDate(date, tz, pattern) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(date).reduce((o, p) => (o[p.type] = p.value, o), {});
  return pattern.replace(/'([^']*)'/g, '\u0001$1\u0001').split('\u0001').map((seg, i) => i % 2 ? seg :
    seg.replace(/yyyy/g, parts.year).replace(/MM/g, parts.month).replace(/dd/g, parts.day)
      .replace(/HH/g, parts.hour).replace(/mm/g, parts.minute).replace(/ss/g, parts.second)).join('');
}

class Range {
  constructor(sheet, row, col, nr, nc) { Object.assign(this, { sheet, row, col, nr, nc }); }
  getValues() {
    const out = [];
    for (let r = 0; r < this.nr; r++) {
      const line = [];
      for (let c = 0; c < this.nc; c++) { const v = (this.sheet.data[this.row - 1 + r] || [])[this.col - 1 + c]; line.push(v === undefined ? '' : v); }
      out.push(line);
    }
    return out;
  }
  setValues(vals) {
    if (vals.length !== this.nr || vals.some(r => r.length !== this.nc)) throw new Error(`Range dims mismatch ${vals.length}x${vals[0] && vals[0].length} vs ${this.nr}x${this.nc}`);
    vals.forEach((line, r) => line.forEach((v, c) => {
      const R = this.row - 1 + r, C = this.col - 1 + c;
      while (this.sheet.data.length <= R) this.sheet.data.push([]);
      // Sheets strips a leading apostrophe (text marker)
      this.sheet.data[R][C] = typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v;
    }));
    this.sheet.ss.writes++;
    return this;
  }
  clearContent() { for (let r = 0; r < this.nr; r++) for (let c = 0; c < this.nc; c++) { const line = this.sheet.data[this.row - 1 + r]; if (line) line[this.col - 1 + c] = ''; } return this; }
  setNumberFormat() { return this; } setFontWeight() { return this; } setBackground() { return this; } setFontColor() { return this; }
}

class Sheet {
  constructor(ss, name) { this.ss = ss; this.name = name; this.data = []; }
  getName() { return this.name; }
  getLastRow() { let n = this.data.length; while (n > 0 && !(this.data[n - 1] || []).some(v => v !== '' && v !== undefined && v !== null)) n--; return n; }
  getLastColumn() { return this.data.reduce((m, r) => { let n = r.length; while (n > 0 && (r[n - 1] === '' || r[n - 1] === undefined)) n--; return Math.max(m, n); }, 0); }
  getMaxRows() { return Math.max(this.data.length, 1000); }
  getMaxColumns() { return Math.max(this.getLastColumn(), 26); }
  getRange(row, col, nr, nc) { this.ss.reads++; return new Range(this, row, col, nr || 1, nc || 1); }
  getDataRange() { this.ss.reads++; return new Range(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1)); }
  deleteRow(r) { this.data.splice(r - 1, 1); }
  setFrozenRows() {}
  getSheetId() { return this.name; }
}

class Spreadsheet {
  constructor(id) { this.id = id; this.sheets = []; this.reads = 0; this.writes = 0; }
  getId() { return this.id; }
  getSheetByName(n) { return this.sheets.find(s => s.name === n) || null; }
  insertSheet(n) { const s = new Sheet(this, n); this.sheets.push(s); return s; }
  getSheets() { return this.sheets; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id; }
  toJSON() { return this.sheets.map(s => ({ name: s.name, data: s.data })); }
}

class Blob {
  constructor(bytes, mime, name) { this.bytes = Buffer.from(bytes || []); this.mime = mime; this.name = name; }
  getBytes() { return Array.from(this.bytes).map(b => (b > 127 ? b - 256 : b)); }
  getContentType() { return this.mime; }
  getName() { return this.name; }
  setName(n) { this.name = n; return this; }
  getDataAsString() { return this.bytes.toString('utf8'); }
  getAs(mime) { return new Blob(Buffer.from('%PDF-1.4 mock\n' + this.bytes.toString('utf8')), mime, (this.name || 'file').replace(/\.\w+$/, '') + '.pdf'); }
  copyBlob() { return new Blob(this.bytes, this.mime, this.name); }
}

function createGas(options = {}) {
  const state = {
    spreadsheets: {}, cache: new Map(), props: new Map(Object.entries(options.props || {})),
    drive: { files: {}, folders: {} }, mails: [], activeEmail: options.activeEmail || '', fetchHandler: options.fetchHandler || null,
    triggers: [], fetchLog: []
  };
  const ss = new Spreadsheet('SS_MAIN');
  state.spreadsheets[ss.id] = ss;
  state.props.set('SPREADSHEET_ID', ss.id);

  let idSeq = 0;
  const newId = (p) => p + '_' + (++idSeq).toString(36) + crypto.randomBytes(3).toString('hex');

  const makeFile = (blob, parent) => {
    const id = newId('FILE');
    const f = { id, blob, parent, trashed: false };
    state.drive.files[id] = f;
    return fileApi(f);
  };
  const fileApi = (f) => ({
    getId: () => f.id, getName: () => f.blob.name, getBlob: () => f.blob.copyBlob(), getSize: () => f.blob.bytes.length,
    setTrashed: (v) => { f.trashed = v; }, isTrashed: () => f.trashed, getUrl: () => 'https://drive.google.com/file/d/' + f.id,
    getDateCreated: () => new Date(), getMimeType: () => f.blob.mime,
    makeCopy: (name, folder) => {
      if (f.spreadsheetId) {
        const src = state.spreadsheets[f.spreadsheetId];
        const copy = new Spreadsheet(newId('SS'));
        src.sheets.forEach(s => { const n = copy.insertSheet(s.name); n.data = JSON.parse(JSON.stringify(s.data)); });
        state.spreadsheets[copy.id] = copy;
        const nf = { id: copy.id, blob: new Blob([], 'application/vnd.google-apps.spreadsheet', name), parent: folder && folder.getId(), trashed: false, spreadsheetId: copy.id, created: new Date() };
        state.drive.files[copy.id] = nf;
        return fileApi(nf);
      }
      return makeFile(f.blob.copyBlob().setName(name), folder && folder.getId());
    }
  });
  const folderApi = (fo) => ({
    getId: () => fo.id, getName: () => fo.name,
    createFolder: (n) => { const id = newId('FOLDER'); state.drive.folders[id] = { id, name: n, parent: fo.id }; return folderApi(state.drive.folders[id]); },
    createFile: (blob) => makeFile(blob, fo.id),
    getFiles: () => { const list = Object.values(state.drive.files).filter(f => f.parent === fo.id && !f.trashed); let i = 0; return { hasNext: () => i < list.length, next: () => fileApi(list[i++]) }; }
  });

  const gas = {
    console,
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      formatDate: (d, tz, p) => fmtDate(d, tz, p),
      computeDigest: (alg, str) => Array.from(crypto.createHash('sha256').update(String(str), 'utf8').digest()).map(b => (b > 127 ? b - 256 : b)),
      DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF-8' },
      base64Encode: (bytes) => Buffer.from(typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : bytes.map(b => b & 255)).toString('base64'),
      base64Decode: (s) => Array.from(Buffer.from(s, 'base64')).map(b => (b > 127 ? b - 256 : b)),
      newBlob: (data, mime, name) => new Blob(typeof data === 'string' ? Buffer.from(data, 'utf8') : (data || []).map(b => b & 255), mime, name),
      sleep: () => {},
      parseCsv: (text) => {
        const rows = []; let row = [], cur = '', q = false;
        for (let i = 0; i < text.length; i++) {
          const ch = text[i];
          if (q) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
          else if (ch === '"') q = true; else if (ch === ',') { row.push(cur); cur = ''; }
          else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
          else cur += ch;
        }
        if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
        return rows;
      }
    },
    SpreadsheetApp: {
      openById: (id) => { if (!state.spreadsheets[id]) throw new Error('Spreadsheet not found ' + id); return state.spreadsheets[id]; },
      getActiveSpreadsheet: () => ss,
      create: (name) => { const s = new Spreadsheet(newId('SS')); s.insertSheet('Sheet1'); state.spreadsheets[s.id] = s; state.drive.files[s.id] = { id: s.id, blob: new Blob([], 'sheet', name), spreadsheetId: s.id }; return s; },
      flush: () => {}
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (state.cache.has(k) ? state.cache.get(k) : null),
        put: (k, v) => { if (String(v).length > 100000) throw new Error('Cache value too large'); state.cache.set(k, String(v)); },
        remove: (k) => state.cache.delete(k),
        removeAll: (ks) => ks.forEach(k => state.cache.delete(k)),
        getAll: (ks) => ks.reduce((o, k) => (state.cache.has(k) && (o[k] = state.cache.get(k)), o), {}),
        putAll: (o) => Object.keys(o).forEach(k => state.cache.set(k, o[k]))
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (state.props.has(k) ? state.props.get(k) : null),
        setProperty: (k, v) => { state.props.set(k, String(v)); },
        deleteProperty: (k) => state.props.delete(k),
        getProperties: () => Object.fromEntries(state.props)
      })
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    Session: { getActiveUser: () => ({ getEmail: () => state.activeEmail }), getScriptTimeZone: () => 'Asia/Kuala_Lumpur' },
    UrlFetchApp: {
      fetch: (url, params) => {
        state.fetchLog.push({ url, params });
        if (!state.fetchHandler) throw new Error('No network in tests');
        const r = state.fetchHandler(url, params);
        return { getResponseCode: () => r.code || 200, getContentText: () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)), getBlob: () => new Blob(Buffer.from('xlsx'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'x.xlsx') };
      }
    },
    DriveApp: {
      createFolder: (n) => { const id = newId('FOLDER'); state.drive.folders[id] = { id, name: n }; return folderApi(state.drive.folders[id]); },
      getFolderById: (id) => { if (!state.drive.folders[id]) throw new Error('Folder not found'); return folderApi(state.drive.folders[id]); },
      getFileById: (id) => {
        if (state.spreadsheets[id] && !state.drive.files[id]) state.drive.files[id] = { id, blob: new Blob([], 'sheet', 'db'), spreadsheetId: id };
        if (!state.drive.files[id]) throw new Error('File not found ' + id);
        return fileApi(state.drive.files[id]);
      }
    },
    MailApp: { sendEmail: (o) => state.mails.push(o), getRemainingDailyQuota: () => 100 },
    ScriptApp: {
      getOAuthToken: () => 'mock-token',
      getProjectTriggers: () => state.triggers.map(t => ({ getHandlerFunction: () => t.fn, getUniqueId: () => t.id })),
      deleteTrigger: (t) => { state.triggers = state.triggers.filter(x => x.id !== t.getUniqueId()); },
      newTrigger: (fn) => { const t = { fn, id: newId('TRG') }; const b = { timeBased: () => b, everyDays: () => b, everyWeeks: () => b, atHour: () => b, onWeekDay: () => b, inTimezone: () => b, create: () => { state.triggers.push(t); return t; } }; return b; },
      WeekDay: { SUNDAY: 'SUNDAY' }
    },
    CalendarApp: { getCalendarById: () => null },
    HtmlService: {}
  };
  return { gas, state, ss };
}

/** Loads all backend source files into a fresh VM context with the GAS mocks. */
function loadBackend(options = {}) {
  const { gas, state, ss } = createGas(options);
  const quietConsole = { log() {}, info() {}, warn() {}, error: (...a) => (options.verbose ? console.error(...a) : null) };
  const ctx = vm.createContext(Object.assign({}, gas, { console: options.console || quietConsole, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, isNaN, parseInt, parseFloat, encodeURIComponent, Intl }));
  const root = path.join(__dirname, '..', 'src');
  // Config.js first (as in .clasp.json filePushOrder); the rest in REVERSE order on purpose to prove
  // that no other file depends on load order.
  const files = ['Code.js'].concat(fs.readdirSync(path.join(root, 'backend')).filter(f => f.endsWith('.js')).sort().map(f => 'backend/' + f));
  ['Config.js'].concat(files.reverse()).forEach(f => vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f }));
  const call = (action, payload, token) => JSON.parse(ctx.api(JSON.stringify({ action, payload, token })));
  return { ctx, state, ss, call };
}

module.exports = { createGas, loadBackend, Blob, Spreadsheet };
