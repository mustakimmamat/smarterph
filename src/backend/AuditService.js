/**
 * AuditService.js – append-only audit trail. Failures never break the business action.
 */
var Audit = {
  /**
   * @param {Object|null} ctx  request context ({user}) or null for system actions
   * @param {string} action    e.g. 'RPH_SUBMIT'
   * @param {string} targetType
   * @param {string} targetId
   * @param {Object=} details  change details (no secrets!)
   */
  log: function (ctx, action, targetType, targetId, details) {
    try {
      var user = ctx && ctx.user ? ctx.user : null;
      DB.withLock(function () {
        DB.insert('AUDIT_LOGS', {
          timestamp: Utils.now(),
          userId: user ? user.userId : 'SYSTEM',
          userEmail: user ? user.email : '',
          action: action,
          targetType: targetType || '',
          targetId: targetId || '',
          details: details ? Audit.redact(details) : null
        });
      });
    } catch (e) {
      console.error('Audit log failed: ' + e.message);
    }
  },

  /** Removes sensitive keys from details. */
  redact: function (obj) {
    var out = {};
    Object.keys(obj).forEach(function (k) {
      if (/password|salt|hash|token|apikey|api_key|secret/i.test(k)) out[k] = '[REDACTED]';
      else {
        var v = obj[k];
        out[k] = typeof v === 'string' && v.length > 500 ? v.slice(0, 500) + '…' : v;
      }
    });
    return out;
  },

  /** Field-level diff helper for update audits. */
  diff: function (before, after, fields) {
    var changes = {};
    fields.forEach(function (f) {
      var a = before ? before[f] : undefined, b = after[f];
      if (b !== undefined && String(a === undefined || a === null ? '' : a) !== String(b === null ? '' : b)) {
        changes[f] = { from: typeof a === 'string' && a.length > 80 ? a.slice(0, 80) + '…' : a, to: typeof b === 'string' && b.length > 80 ? b.slice(0, 80) + '…' : b };
      }
    });
    return changes;
  },

  list: function (p, ctx) {
    p = p || {};
    var from = p.from || '', to = p.to || '';
    var q = String(p.q || '').toLowerCase();
    var rows = DB.all('AUDIT_LOGS', function (r) {
      var d = String(r.timestamp).slice(0, 10);
      if (from && d < from) return false;
      if (to && d > to) return false;
      if (p.action && r.action !== p.action) return false;
      if (p.userId && r.userId !== p.userId) return false;
      if (q && (r.action + ' ' + r.userEmail + ' ' + r.targetId + ' ' + JSON.stringify(r.details || '')).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    rows.sort(function (a, b) { return a.timestamp < b.timestamp ? 1 : -1; });
    var limit = Math.min(Utils.int(p.limit) || 300, 2000);
    return { total: rows.length, rows: rows.slice(0, limit) };
  }
};
