/**
 * Utils.js – shared helpers: errors, ids, dates (timezone-safe), validation, sanitising.
 * Dates are stored as 'YYYY-MM-DD' strings, times as 'HH:mm', timestamps as 'YYYY-MM-DD HH:mm:ss'
 * (Asia/Kuala_Lumpur). Date arithmetic is done in UTC on date-only values to avoid DST/TZ drift.
 */

/** Application error with a machine code; message is safe to show to users (Bahasa Melayu). */
function AppError(message, code, details) {
  this.name = 'AppError';
  this.message = message;
  this.code = code || 'ERROR';
  this.details = details || null;
}
AppError.prototype = Object.create(Error.prototype);
AppError.prototype.constructor = AppError;

var Utils = {
  uid: function (prefix) {
    var raw = Utilities.getUuid().replace(/-/g, '').toUpperCase();
    return (prefix ? prefix + '-' : '') + raw.slice(0, 14);
  },

  token: function () {
    return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  },

  now: function () {
    return Utilities.formatDate(new Date(), APP.TZ, 'yyyy-MM-dd HH:mm:ss');
  },

  today: function () {
    return Utilities.formatDate(new Date(), APP.TZ, 'yyyy-MM-dd');
  },

  /** Normalises Date objects / strings coming from Sheets into 'YYYY-MM-DD'. */
  toDateStr: function (v) {
    if (v === null || v === undefined || v === '') return '';
    if (Object.prototype.toString.call(v) === '[object Date]') {
      return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, APP.TZ, 'yyyy-MM-dd');
    }
    var s = String(v).trim();
    var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); // DD/MM/YYYY
    if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
    return s;
  },

  toTimeStr: function (v) {
    if (v === null || v === undefined || v === '') return '';
    if (Object.prototype.toString.call(v) === '[object Date]') {
      return Utilities.formatDate(v, APP.TZ, 'HH:mm');
    }
    var m = String(v).trim().match(/^(\d{1,2})[:.](\d{2})/);
    return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : String(v).trim();
  },

  toDateTimeStr: function (v) {
    if (v === null || v === undefined || v === '') return '';
    if (Object.prototype.toString.call(v) === '[object Date]') {
      return Utilities.formatDate(v, APP.TZ, 'yyyy-MM-dd HH:mm:ss');
    }
    return String(v);
  },

  isDate: function (s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    var d = Utils.parseDate(s);
    return Utils.fmtDate(d) === s;
  },

  isTime: function (s) {
    return typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
  },

  /** 'YYYY-MM-DD' → Date at UTC midnight. */
  parseDate: function (s) {
    var p = String(s).split('-');
    return new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
  },

  /** UTC Date → 'YYYY-MM-DD'. */
  fmtDate: function (d) {
    return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
  },

  addDays: function (s, n) {
    var d = Utils.parseDate(s);
    d.setUTCDate(d.getUTCDate() + n);
    return Utils.fmtDate(d);
  },

  dayOfWeek: function (s) {
    return Utils.parseDate(s).getUTCDay();
  },

  dayName: function (s) {
    return DAYS_MS[Utils.dayOfWeek(s)];
  },

  diffDays: function (a, b) {
    return Math.round((Utils.parseDate(b) - Utils.parseDate(a)) / 86400000);
  },

  /** Inclusive list of 'YYYY-MM-DD' between from and to. */
  dateRange: function (from, to) {
    var out = [];
    if (!Utils.isDate(from) || !Utils.isDate(to) || from > to) return out;
    var cur = from;
    while (cur <= to) { out.push(cur); cur = Utils.addDays(cur, 1); }
    return out;
  },

  /** Week containing `s`, starting at weekStartDay (0 = Sunday). */
  weekRange: function (s, weekStartDay) {
    var start = weekStartDay === undefined ? 0 : Number(weekStartDay);
    var dow = Utils.dayOfWeek(s);
    var back = (dow - start + 7) % 7;
    var from = Utils.addDays(s, -back);
    return { from: from, to: Utils.addDays(from, 6) };
  },

  monthRange: function (s) {
    var p = s.split('-');
    var y = Number(p[0]), m = Number(p[1]);
    var last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: p[0] + '-' + p[1] + '-01', to: p[0] + '-' + p[1] + '-' + ('0' + last).slice(-2) };
  },

  timeToMinutes: function (t) {
    var p = String(t).split(':');
    return Number(p[0]) * 60 + Number(p[1]);
  },

  /** Trims, removes control characters (keeps newlines/tabs) and enforces a max length. */
  clean: function (v, maxLen) {
    if (v === null || v === undefined) return '';
    var s = String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
    var max = maxLen || APP.MAX_TEXT;
    return s.length > max ? s.slice(0, max) : s;
  },

  int: function (v, min, max) {
    if (v === '' || v === null || v === undefined) return null;
    var n = Math.floor(Number(v));
    if (isNaN(n)) return null;
    if (min !== undefined && n < min) n = min;
    if (max !== undefined && n > max) n = max;
    return n;
  },

  isEmail: function (s) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || ''));
  },

  escapeHtml: function (s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  },

  /** Escapes HTML and converts newlines to <br> – for PDF templates. */
  nl2br: function (s) {
    return Utils.escapeHtml(s).replace(/\n/g, '<br>');
  },

  displayDate: function (s) {
    if (!s) return '-';
    var d = Utils.toDateStr(s);
    var p = d.split('-');
    return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : d;
  },

  displayDateTime: function (s) {
    if (!s) return '-';
    var str = String(s);
    return Utils.displayDate(str.slice(0, 10)) + (str.length > 10 ? ' ' + str.slice(11, 16) : '');
  },

  require: function (obj, fields, labels) {
    var missing = [];
    fields.forEach(function (f) {
      var v = obj[f];
      if (v === undefined || v === null || String(v).trim() === '') missing.push(labels && labels[f] ? labels[f] : f);
    });
    if (missing.length) throw new AppError('Sila lengkapkan: ' + missing.join(', '), 'VALIDATION', { missing: missing });
  },

  parseJson: function (s, fallback) {
    if (s === null || s === undefined || s === '') return fallback;
    if (typeof s === 'object') return s;
    try { return JSON.parse(s); } catch (e) { return fallback; }
  },

  indexBy: function (rows, key) {
    var m = {};
    rows.forEach(function (r) { m[r[key]] = r; });
    return m;
  },

  groupBy: function (rows, key) {
    var m = {};
    rows.forEach(function (r) { (m[r[key]] = m[r[key]] || []).push(r); });
    return m;
  },

  pick: function (obj, keys) {
    var o = {};
    keys.forEach(function (k) { if (obj[k] !== undefined) o[k] = obj[k]; });
    return o;
  },

  /** Splits CSV-ish strings "a,b" into trimmed non-empty arrays. */
  csv: function (v) {
    if (Array.isArray(v)) return v.map(String).map(function (s) { return s.trim(); }).filter(String);
    if (v === null || v === undefined || v === '') return [];
    return String(v).split(',').map(function (s) { return s.trim(); }).filter(String);
  },

  pct: function (num, den) {
    if (!den) return null;
    return Math.round((num / den) * 1000) / 10;
  }
};
