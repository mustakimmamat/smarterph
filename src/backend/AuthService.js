/**
 * AuthService.js – authentication (Google identity + password fallback), sessions and RBAC.
 *
 * Sessions: random 256-bit token → CacheService ('S_' + token), max 6 h (CacheService limit).
 * Every API call re-loads the user from USERS so deactivation / role changes apply immediately.
 */
var Auth = (function () {
  var PBKDF_ROUNDS = 300;
  var _permMemo = {};

  function bytesToHex(bytes) {
    return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
  }

  function hash(password, salt) {
    var h = salt + '|' + password;
    for (var i = 0; i < PBKDF_ROUNDS; i++) {
      h = bytesToHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h + '|' + salt, Utilities.Charset.UTF_8));
    }
    return h;
  }

  function safeEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    var diff = 0;
    for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }

  function cache() { return CacheService.getScriptCache(); }

  function sessionTtl() {
    var hours = Number(Settings.get('security.sessionHours')) || 6;
    return Math.min(Math.max(hours, 1), 6) * 3600;
  }

  function publicUser(u, teacher, role) {
    return {
      userId: u.userId, email: u.email, name: u.name, roleId: u.roleId, roleName: role ? role.name : u.roleId,
      portal: role ? role.portal : 'TEACHER', phone: u.phone, hasSignature: !!u.signatureFileId,
      teacherId: teacher ? teacher.teacherId : null, departmentId: teacher ? teacher.departmentId : null,
      panelId: teacher ? teacher.panelId : null, lastLoginAt: u.lastLoginAt
    };
  }

  function createSession(user, method) {
    var token = Utils.token();
    cache().put('S_' + token, JSON.stringify({ userId: user.userId, method: method, at: Utils.now() }), sessionTtl());
    DB.withLock(function () { DB.update('USERS', user.userId, { lastLoginAt: Utils.now() }); });
    return token;
  }

  function throttleKey(email) { return 'LA_' + String(email).toLowerCase(); }

  var api = {
    hashPassword: hash,

    newSalt: function () { return Utils.token().slice(0, 32); },

    validatePasswordStrength: function (pw) {
      if (!pw || String(pw).length < 8) throw new AppError('Kata laluan mesti sekurang-kurangnya 8 aksara.', 'WEAK_PASSWORD');
      if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw new AppError('Kata laluan mesti mengandungi huruf dan nombor.', 'WEAK_PASSWORD');
    },

    /** Returns true when no users exist yet (first-run setup). */
    needsSetup: function () {
      try { return DB.count('USERS') === 0; } catch (e) { return true; }
    },

    /** Password login. */
    login: function (p) {
      var email = String(p.email || '').trim().toLowerCase();
      var password = String(p.password || '');
      if (!Utils.isEmail(email) || !password) throw new AppError('E-mel atau kata laluan tidak sah.', 'INVALID_CREDENTIALS');
      var maxAttempts = Number(Settings.get('security.maxLoginAttempts')) || 5;
      var attempts = Number(cache().get(throttleKey(email)) || 0);
      if (attempts >= maxAttempts) throw new AppError('Terlalu banyak cubaan log masuk. Cuba lagi selepas 15 minit.', 'TOO_MANY_ATTEMPTS');

      var user = DB.find('USERS', function (u) { return String(u.email).toLowerCase() === email; });
      var ok = user && user.passwordHash && user.passwordSalt && safeEqual(hash(password, user.passwordSalt), user.passwordHash);
      if (!ok || user.status !== 'ACTIVE') {
        cache().put(throttleKey(email), String(attempts + 1), 900);
        Audit.log(user ? { user: user } : null, 'LOGIN_FAILED', 'USERS', user ? user.userId : '', { email: email, reason: !user ? 'unknown' : (user.status !== 'ACTIVE' ? 'inactive' : 'bad_password') });
        throw new AppError(user && ok && user.status !== 'ACTIVE' ? 'Akaun anda tidak aktif. Hubungi pentadbir sistem.' : 'E-mel atau kata laluan tidak sah.', 'INVALID_CREDENTIALS');
      }
      cache().remove(throttleKey(email));
      var token = createSession(user, 'PASSWORD');
      Audit.log({ user: user }, 'LOGIN', 'USERS', user.userId, { method: 'PASSWORD' });
      return api.sessionPayload(token, user.userId);
    },

    /** Google identity login (requires "Execute as me" + same-domain access, see DEPLOYMENT.md). */
    loginWithGoogle: function () {
      var email = '';
      try { email = String(Session.getActiveUser().getEmail() || '').toLowerCase(); } catch (e) { email = ''; }
      if (!email) throw new AppError('Identiti Google tidak dapat dikesan. Gunakan akaun domain sekolah atau log masuk dengan kata laluan.', 'GOOGLE_IDENTITY_UNAVAILABLE');
      var user = DB.find('USERS', function (u) { return String(u.email).toLowerCase() === email; });
      if (!user) {
        Audit.log(null, 'LOGIN_FAILED', 'USERS', '', { email: email, method: 'GOOGLE', reason: 'not_registered' });
        throw new AppError('Akaun ' + email + ' tidak berdaftar dalam sistem. Hubungi pentadbir sistem.', 'NOT_REGISTERED');
      }
      if (user.status !== 'ACTIVE') throw new AppError('Akaun anda tidak aktif. Hubungi pentadbir sistem.', 'INACTIVE');
      var token = createSession(user, 'GOOGLE');
      Audit.log({ user: user }, 'LOGIN', 'USERS', user.userId, { method: 'GOOGLE' });
      return api.sessionPayload(token, user.userId);
    },

    /** Email of the Google account viewing the app, if detectable (for the login screen hint). */
    googleIdentity: function () {
      try { return String(Session.getActiveUser().getEmail() || ''); } catch (e) { return ''; }
    },

    logout: function (p, ctx) {
      if (ctx && ctx.token) cache().remove('S_' + ctx.token);
      Audit.log(ctx, 'LOGOUT', 'USERS', ctx.user.userId, null);
      return true;
    },

    /** Resolves a token into a request context. Throws UNAUTHENTICATED when invalid. */
    resolve: function (token) {
      if (!token || typeof token !== 'string' || token.length < 32) throw new AppError('Sesi tamat. Sila log masuk semula.', 'UNAUTHENTICATED');
      var raw = cache().get('S_' + token);
      if (!raw) throw new AppError('Sesi tamat. Sila log masuk semula.', 'UNAUTHENTICATED');
      var sess = JSON.parse(raw);
      var user = DB.get('USERS', sess.userId);
      if (!user || user.status !== 'ACTIVE') {
        cache().remove('S_' + token);
        throw new AppError('Akaun tidak aktif atau telah dipadam.', 'UNAUTHENTICATED');
      }
      var teacher = DB.find('TEACHERS', function (t) { return t.userId === user.userId; });
      return { token: token, user: user, teacher: teacher, perms: api.permissionsFor(user.roleId) };
    },

    sessionPayload: function (token, userId) {
      var ctx = api.resolve(token);
      var role = DB.get('ROLES', ctx.user.roleId);
      return {
        token: token,
        user: publicUser(ctx.user, ctx.teacher, role),
        permissions: ctx.perms,
        settings: Settings.publicSettings()
      };
    },

    session: function (p, ctx) {
      return api.sessionPayload(ctx.token, ctx.user.userId);
    },

    /** Permission keys for a role (cached 10 min). SUPER_ADMIN always ['*']. */
    permissionsFor: function (roleId) {
      if (roleId === 'SUPER_ADMIN') return ['*'];
      if (_permMemo[roleId]) return _permMemo[roleId];
      var key = 'PERM_' + roleId;
      var cached = cache().get(key);
      if (cached) { _permMemo[roleId] = JSON.parse(cached); return _permMemo[roleId]; }
      var perms = DB.where('PERMISSIONS', { roleId: roleId }).map(function (p) { return p.permissionKey; });
      _permMemo[roleId] = perms;
      cache().put(key, JSON.stringify(perms), 600);
      return perms;
    },

    invalidatePermissions: function (roleId) {
      _permMemo = {};
      if (roleId) cache().remove('PERM_' + roleId);
      else cache().removeAll(DEFAULT_ROLES.map(function (r) { return 'PERM_' + r.roleId; }).concat(DB.all('ROLES').map(function (r) { return 'PERM_' + r.roleId; })));
    },

    /** True when ctx has the permission (or any of an array of permissions). */
    can: function (ctx, perm) {
      if (!ctx || !ctx.perms) return false;
      if (ctx.perms.indexOf('*') > -1) return true;
      var list = Array.isArray(perm) ? perm : [perm];
      return list.some(function (p) { return ctx.perms.indexOf(p) > -1; });
    },

    assert: function (ctx, perm) {
      if (!api.can(ctx, perm)) throw new AppError('Anda tidak mempunyai kebenaran untuk tindakan ini.', 'FORBIDDEN');
    },

    /** Teacher record of the caller, or error. */
    requireTeacher: function (ctx) {
      if (!ctx.teacher) throw new AppError('Akaun anda belum dipautkan kepada profil guru. Hubungi pentadbir sistem.', 'NO_TEACHER_PROFILE');
      return ctx.teacher;
    },

    changePassword: function (p, ctx) {
      var user = DB.get('USERS', ctx.user.userId);
      if (user.passwordHash && !safeEqual(hash(String(p.currentPassword || ''), user.passwordSalt), user.passwordHash)) {
        throw new AppError('Kata laluan semasa tidak betul.', 'INVALID_CREDENTIALS');
      }
      api.validatePasswordStrength(p.newPassword);
      var salt = api.newSalt();
      DB.withLock(function () { DB.update('USERS', user.userId, { passwordSalt: salt, passwordHash: hash(p.newPassword, salt) }); });
      Audit.log(ctx, 'PASSWORD_CHANGE', 'USERS', user.userId, null);
      return true;
    },

    /** Seeds default roles and their permissions when missing. Never overwrites. */
    seedRoles: function () {
      var added = { roles: 0, permissions: 0 };
      DB.withLock(function () {
        var roles = Utils.indexBy(DB.all('ROLES'), 'roleId');
        var newRoles = DEFAULT_ROLES.filter(function (r) { return !roles[r.roleId]; });
        DB.insertMany('ROLES', newRoles.map(function (r) {
          return { roleId: r.roleId, name: r.name, portal: r.portal, level: r.level, isSystem: true, description: '' };
        }));
        var perms = [];
        newRoles.forEach(function (r) {
          r.perms.forEach(function (k) { if (k !== '*') perms.push({ roleId: r.roleId, permissionKey: k, createdAt: Utils.now() }); });
        });
        DB.insertMany('PERMISSIONS', perms);
        added.roles = newRoles.length; added.permissions = perms.length;
      });
      return added;
    },

    /**
     * First-run setup: initialise DB and create the first SUPER_ADMIN. Only allowed when USERS is empty.
     */
    setup: function (p) {
      var report = DB.ensureSchema();
      if (DB.count('USERS') > 0) throw new AppError('Sistem telah dikonfigurasi.', 'ALREADY_SETUP');
      Utils.require(p, ['name', 'email', 'password'], { name: 'Nama', email: 'E-mel', password: 'Kata laluan' });
      var email = String(p.email).trim().toLowerCase();
      if (!Utils.isEmail(email)) throw new AppError('E-mel tidak sah.', 'VALIDATION');
      api.validatePasswordStrength(p.password);
      api.seedRoles();
      Settings.seed();
      var salt = api.newSalt();
      var user;
      DB.withLock(function () {
        if (DB.count('USERS') > 0) throw new AppError('Sistem telah dikonfigurasi.', 'ALREADY_SETUP');
        user = DB.insert('USERS', { email: email, name: Utils.clean(p.name, 120), roleId: 'SUPER_ADMIN', passwordSalt: salt, passwordHash: hash(p.password, salt), status: 'ACTIVE', createdBy: 'SETUP' });
        if (p.isTeacher) DB.insert('TEACHERS', { userId: user.userId, isActive: true });
      });
      Audit.log({ user: user }, 'SYSTEM_SETUP', 'USERS', user.userId, { sheetsCreated: report.created.length });
      return { ok: true };
    }
  };
  return api;
})();
