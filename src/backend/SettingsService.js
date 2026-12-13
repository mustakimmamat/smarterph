/**
 * SettingsService.js – typed system settings with CacheService caching.
 */
var Settings = (function () {
  var CACHE_KEY = 'settings_v1';
  var _memo = null;

  function cast(type, v) {
    if (type === 'number') { var n = Number(v); return isNaN(n) ? null : n; }
    if (type === 'boolean') return v === true || String(v).toLowerCase() === 'true';
    if (type === 'json') return Utils.parseJson(v, null);
    return v === null || v === undefined ? '' : String(v);
  }

  function loadAll() {
    if (_memo) return _memo;
    var cache = CacheService.getScriptCache();
    var cached = cache.get(CACHE_KEY);
    if (cached) { _memo = JSON.parse(cached); return _memo; }
    var map = {};
    DEFAULT_SETTINGS.forEach(function (d) { map[d[0]] = cast(d[2], d[1]); });
    try {
      DB.all('SYSTEM_SETTINGS').forEach(function (r) { map[r.settingKey] = cast(r.type || 'string', r.value); });
    } catch (e) { /* DB not initialised yet: defaults */ }
    _memo = map;
    try { cache.put(CACHE_KEY, JSON.stringify(map), 600); } catch (e) { /* too large: skip */ }
    return map;
  }

  function typeOf(key) {
    for (var i = 0; i < DEFAULT_SETTINGS.length; i++) if (DEFAULT_SETTINGS[i][0] === key) return DEFAULT_SETTINGS[i][2];
    return 'string';
  }

  return {
    get: function (key) { var all = loadAll(); return all[key]; },
    all: function () { return loadAll(); },

    invalidate: function () { _memo = null; CacheService.getScriptCache().remove(CACHE_KEY); },

    workingDays: function () { return Utils.csv(loadAll()['academic.workingDays']).map(Number); },

    /** Settings visible to every signed-in user (no secrets). */
    publicSettings: function () {
      var a = loadAll();
      return {
        schoolName: a['school.name'], schoolAddress: a['school.address'], schoolCode: a['school.code'],
        academicYear: a['academic.year'], workingDays: Settings.workingDays(),
        weekStartDay: a['academic.weekStartDay'], week1Start: a['academic.week1Start'] || '', totalWeeks: a['academic.totalWeeks'], periods: a['academic.periods'] || [],
        requiredFields: Utils.csv(a['rph.requiredFields']).filter(function (f) { return RPH_RETIRED_FIELDS.indexOf(f) === -1; }), autoSaveSeconds: a['rph.autoSaveSeconds'],
        aiEnabled: a['ai.enabled'], aiFeatures: a['ai.features'] || {}, hasLogo: !!a['school.logoFileId'],
        timezone: APP.TZ, version: APP.VERSION
      };
    },

    /** Full list for the admin page. */
    list: function () {
      var a = loadAll();
      var stored = {};
      try { DB.all('SYSTEM_SETTINGS').forEach(function (r) { stored[r.settingKey] = r; }); } catch (e) { /* ignore */ }
      return DEFAULT_SETTINGS.map(function (d) {
        return { key: d[0], value: a[d[0]], type: d[2], category: d[3], description: d[4],
          updatedAt: stored[d[0]] ? stored[d[0]].updatedAt : '', updatedBy: stored[d[0]] ? stored[d[0]].updatedBy : '' };
      });
    },

    /** Updates settings (only known keys). */
    update: function (p, ctx) {
      var values = p.values || {};
      var keys = Object.keys(values).filter(function (k) { return DEFAULT_SETTINGS.some(function (d) { return d[0] === k; }); });
      if (!keys.length) throw new AppError('Tiada tetapan sah untuk dikemas kini.', 'VALIDATION');
      var before = loadAll();
      var changes = {};
      DB.withLock(function () {
        keys.forEach(function (k) {
          var type = typeOf(k);
          var raw = values[k];
          var str = type === 'json' ? (typeof raw === 'string' ? raw : JSON.stringify(raw)) : String(raw === null || raw === undefined ? '' : raw);
          if (type === 'json' && Utils.parseJson(str, undefined) === undefined) throw new AppError('JSON tidak sah untuk ' + k, 'VALIDATION');
          if (type === 'number' && str !== '' && isNaN(Number(str))) throw new AppError('Nombor tidak sah untuk ' + k, 'VALIDATION');
          if (k === 'academic.week1Start' && str && !Utils.isDate(str)) throw new AppError('Tarikh Minggu 1 tidak sah.', 'VALIDATION');
          if (k === 'academic.totalWeeks' && !(Number(str) >= 1 && Number(str) <= 60)) throw new AppError('Bilangan minggu mesti 1–60.', 'VALIDATION');
          if (k === 'academic.workingDays' && !Utils.csv(str).every(function (x) { return /^[0-6]$/.test(x); })) throw new AppError('Hari persekolahan tidak sah.', 'VALIDATION');
          str = Utils.clean(str, 20000);
          var existing = DB.get('SYSTEM_SETTINGS', k);
          var def = DEFAULT_SETTINGS.filter(function (d) { return d[0] === k; })[0];
          if (existing) DB.update('SYSTEM_SETTINGS', k, { value: str, updatedBy: ctx.user.userId });
          else DB.insert('SYSTEM_SETTINGS', { settingKey: k, value: str, type: type, category: def[3], description: def[4], updatedBy: ctx.user.userId, updatedAt: Utils.now() });
          changes[k] = { from: k === 'ai.systemPrompt' ? '(teks)' : before[k], to: k === 'ai.systemPrompt' ? '(teks)' : str };
        });
      });
      Settings.invalidate();
      Audit.log(ctx, 'SETTINGS_UPDATE', 'SYSTEM_SETTINGS', keys.join(','), changes);
      return Settings.list();
    },

    /** Seeds missing setting rows; never overwrites. */
    seed: function () {
      var added = 0;
      DB.withLock(function () {
        var existing = Utils.indexBy(DB.all('SYSTEM_SETTINGS'), 'settingKey');
        var rows = DEFAULT_SETTINGS.filter(function (d) { return !existing[d[0]]; }).map(function (d) {
          return { settingKey: d[0], value: d[1], type: d[2], category: d[3], description: d[4], updatedBy: 'SYSTEM', updatedAt: Utils.now() };
        });
        DB.insertMany('SYSTEM_SETTINGS', rows);
        added = rows.length;
      });
      Settings.invalidate();
      return added;
    }
  };
})();
