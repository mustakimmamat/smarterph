/**
 * UserService.js – users, teacher profiles, roles/permissions, reviewer assignments and review scope.
 */
var Users = {
  /** Safe projection (never returns password fields). */
  safe: function (u) {
    if (!u) return null;
    return { userId: u.userId, email: u.email, name: u.name, roleId: u.roleId, status: u.status, phone: u.phone,
      hasSignature: !!u.signatureFileId, lastLoginAt: u.lastLoginAt, createdAt: u.createdAt, hasPassword: !!u.passwordHash };
  },

  /** Joined directory of users + teacher profiles (used by many modules). */
  directory: function () {
    var teachers = Utils.indexBy(DB.all('TEACHERS'), 'userId');
    var roles = Utils.indexBy(DB.all('ROLES'), 'roleId');
    var deps = Utils.indexBy(DB.all('DEPARTMENTS'), 'departmentId');
    var panels = Utils.indexBy(DB.all('SUBJECT_PANELS'), 'panelId');
    return DB.all('USERS').map(function (u) {
      var t = teachers[u.userId];
      var s = Users.safe(u);
      s.roleName = roles[u.roleId] ? roles[u.roleId].name : u.roleId;
      s.teacherId = t ? t.teacherId : null;
      s.staffNo = t ? t.staffNo : '';
      s.position = t ? t.position : '';
      s.departmentId = t ? t.departmentId : '';
      s.departmentName = t && deps[t.departmentId] ? deps[t.departmentId].name : '';
      s.panelId = t ? t.panelId : '';
      s.panelName = t && panels[t.panelId] ? panels[t.panelId].name : '';
      s.subjectIds = t ? t.subjectIds : [];
      s.isTeacher = !!t && t.isActive !== false;
      return s;
    });
  },

  list: function (p, ctx) {
    var rows = Users.directory();
    if (p && p.q) {
      var q = String(p.q).toLowerCase();
      rows = rows.filter(function (r) { return (r.name + ' ' + r.email + ' ' + r.staffNo).toLowerCase().indexOf(q) > -1; });
    }
    rows.sort(function (a, b) { return a.name.localeCompare(b.name); });
    return rows;
  },

  /** Minimal teacher list for dropdowns (scoped to what the caller may see). */
  teacherOptions: function (p, ctx) {
    var scope = Auth.can(ctx, ['admin.timetables', 'admin.users']) ? null : Scope.teacherIds(ctx, { includeSelf: true });
    return Users.directory().filter(function (u) {
      return u.teacherId && u.status === 'ACTIVE' && (!scope || scope.indexOf(u.teacherId) > -1);
    }).map(function (u) {
      return { teacherId: u.teacherId, userId: u.userId, name: u.name, departmentId: u.departmentId, panelId: u.panelId };
    }).sort(function (a, b) { return a.name.localeCompare(b.name); });
  },

  save: function (p, ctx) {
    var isNew = !p.userId;
    var email = String(p.email || '').trim().toLowerCase();
    Utils.require(p, ['name', 'email', 'roleId'], { name: 'Nama', email: 'E-mel', roleId: 'Peranan' });
    if (!Utils.isEmail(email)) throw new AppError('E-mel tidak sah.', 'VALIDATION');
    if (!DB.get('ROLES', p.roleId)) throw new AppError('Peranan tidak sah.', 'VALIDATION');
    if (p.roleId === 'SUPER_ADMIN' && ctx.user.roleId !== 'SUPER_ADMIN') throw new AppError('Hanya Super Admin boleh melantik Super Admin.', 'FORBIDDEN');
    if (p.password) Auth.validatePasswordStrength(p.password);
    ['departmentId', 'panelId'].forEach(function (k) {
      if (p[k] && !DB.get(k === 'departmentId' ? 'DEPARTMENTS' : 'SUBJECT_PANELS', p[k])) throw new AppError('Rujukan ' + k + ' tidak sah.', 'VALIDATION');
    });
    var result;
    DB.withLock(function () {
      var data = { email: email, name: Utils.clean(p.name, 120), roleId: p.roleId, phone: Utils.clean(p.phone, 30),
        status: ['INACTIVE', 'PENDING'].indexOf(p.status) > -1 ? p.status : 'ACTIVE' };
      if (p.password) { data.passwordSalt = Auth.newSalt(); data.passwordHash = Auth.hashPassword(p.password, data.passwordSalt); }
      var before = null;
      if (isNew) {
        data.createdBy = ctx.user.userId;
        result = DB.insert('USERS', data);
      } else {
        before = DB.get('USERS', p.userId);
        if (!before) throw new AppError('Pengguna tidak dijumpai.', 'NOT_FOUND');
        if (before.userId === ctx.user.userId && (data.status === 'INACTIVE' || data.roleId !== before.roleId)) {
          throw new AppError('Anda tidak boleh menukar peranan atau menyahaktifkan akaun sendiri.', 'FORBIDDEN');
        }
        if (before.roleId === 'SUPER_ADMIN' && data.roleId !== 'SUPER_ADMIN' && DB.where('USERS', { roleId: 'SUPER_ADMIN', status: 'ACTIVE' }).length <= 1) {
          throw new AppError('Sekurang-kurangnya seorang Super Admin aktif diperlukan.', 'VALIDATION');
        }
        result = DB.update('USERS', p.userId, data);
      }
      // Teacher profile
      var teacher = DB.find('TEACHERS', function (t) { return t.userId === result.userId; });
      var tData = { staffNo: Utils.clean(p.staffNo, 30), departmentId: p.departmentId || '', panelId: p.panelId || '',
        position: Utils.clean(p.position, 80), subjectIds: Utils.csv(p.subjectIds), isActive: p.isTeacher !== false };
      if (p.isTeacher !== false) {
        if (teacher) DB.update('TEACHERS', teacher.teacherId, tData);
        else { tData.userId = result.userId; DB.insert('TEACHERS', tData); }
      } else if (teacher) {
        DB.update('TEACHERS', teacher.teacherId, { isActive: false });
      }
      Audit.log(ctx, isNew ? 'USER_CREATE' : 'USER_UPDATE', 'USERS', result.userId,
        isNew ? { email: email, roleId: p.roleId } : Audit.diff(before, data, ['email', 'name', 'roleId', 'status', 'phone']));
    });
    return Users.safe(DB.get('USERS', result.userId));
  },

  setStatus: function (p, ctx) {
    var u = DB.get('USERS', p.userId);
    if (!u) throw new AppError('Pengguna tidak dijumpai.', 'NOT_FOUND');
    if (u.userId === ctx.user.userId) throw new AppError('Anda tidak boleh menyahaktifkan akaun sendiri.', 'FORBIDDEN');
    var status = p.status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE';
    DB.withLock(function () { DB.update('USERS', u.userId, { status: status }); });
    var wasPending = u.status === 'PENDING';
    Audit.log(ctx, wasPending ? (status === 'ACTIVE' ? 'USER_REGISTRATION_APPROVED' : 'USER_REGISTRATION_REJECTED') : (status === 'ACTIVE' ? 'USER_ACTIVATE' : 'USER_DEACTIVATE'), 'USERS', u.userId, { email: u.email });
    if (wasPending && status === 'ACTIVE') {
      // The user could not log in before, so tell them by e-mail as well as in-app.
      Notify.send(u.userId, 'USER', 'Akaun diluluskan', 'Akaun anda telah diluluskan. Selamat datang ke ' + APP.NAME + '.', '#/');
      Notify.emailTo_([u.email], 'Akaun anda telah diluluskan', 'Salam ' + u.name + ',\n\nPendaftaran akaun guru anda telah diluluskan. Anda kini boleh log masuk ke ' + APP.NAME + ' menggunakan e-mel dan kata laluan yang didaftarkan.' + Notify.appLink_());
    }
    return true;
  },

  resetPassword: function (p, ctx) {
    var u = DB.get('USERS', p.userId);
    if (!u) throw new AppError('Pengguna tidak dijumpai.', 'NOT_FOUND');
    Auth.validatePasswordStrength(p.password);
    var salt = Auth.newSalt();
    DB.withLock(function () { DB.update('USERS', u.userId, { passwordSalt: salt, passwordHash: Auth.hashPassword(p.password, salt) }); });
    Audit.log(ctx, 'USER_PASSWORD_RESET', 'USERS', u.userId, { email: u.email });
    return true;
  },

  /** Bulk import from CSV rows: name,email,roleId,staffNo,departmentCode,panelCode,password */
  importCsv: function (p, ctx) {
    var rows = Utilities.parseCsv(String(p.csv || ''));
    if (rows.length < 2) throw new AppError('CSV kosong atau tiada baris data.', 'VALIDATION');
    var header = rows[0].map(function (h) { return String(h).trim().toLowerCase(); });
    var idx = function (n) { return header.indexOf(n); };
    if (idx('email') < 0 || idx('name') < 0) throw new AppError('CSV mesti mempunyai lajur "name" dan "email".', 'VALIDATION');
    var deps = Utils.indexBy(DB.all('DEPARTMENTS'), 'code');
    var panels = Utils.indexBy(DB.all('SUBJECT_PANELS'), 'code');
    var existing = {};
    DB.all('USERS').forEach(function (u) { existing[String(u.email).toLowerCase()] = true; });
    var results = { created: 0, skipped: [] };
    rows.slice(1).forEach(function (r, i) {
      var email = String(r[idx('email')] || '').trim().toLowerCase();
      if (!email) return;
      if (existing[email]) { results.skipped.push({ row: i + 2, email: email, reason: 'Sudah wujud' }); return; }
      try {
        var dep = idx('departmentcode') > -1 ? deps[r[idx('departmentcode')]] : null;
        var pnl = idx('panelcode') > -1 ? panels[r[idx('panelcode')]] : null;
        Users.save({ name: r[idx('name')], email: email, roleId: (idx('roleid') > -1 && r[idx('roleid')]) || 'TEACHER',
          staffNo: idx('staffno') > -1 ? r[idx('staffno')] : '', departmentId: dep ? dep.departmentId : '',
          panelId: pnl ? pnl.panelId : '', password: idx('password') > -1 ? r[idx('password')] : '', isTeacher: true }, ctx);
        existing[email] = true;
        results.created++;
      } catch (e) {
        results.skipped.push({ row: i + 2, email: email, reason: e.message });
      }
    });
    return results;
  },

  /** Profile (self) update – limited fields. */
  updateProfile: function (p, ctx) {
    var data = { name: Utils.clean(p.name, 120) || ctx.user.name, phone: Utils.clean(p.phone, 30) };
    DB.withLock(function () { DB.update('USERS', ctx.user.userId, data); });
    Audit.log(ctx, 'PROFILE_UPDATE', 'USERS', ctx.user.userId, Audit.diff(ctx.user, data, ['name', 'phone']));
    return Auth.session({}, ctx);
  },

  /* ---------------- Roles & permissions ---------------- */

  roles: function () {
    var perms = Utils.groupBy(DB.all('PERMISSIONS'), 'roleId');
    var counts = Utils.groupBy(DB.all('USERS'), 'roleId');
    return {
      catalog: PERMISSION_CATALOG,
      roles: DB.all('ROLES').sort(function (a, b) { return (b.level || 0) - (a.level || 0); }).map(function (r) {
        r.permissions = r.roleId === 'SUPER_ADMIN' ? ['*'] : (perms[r.roleId] || []).map(function (x) { return x.permissionKey; });
        r.userCount = (counts[r.roleId] || []).length;
        return r;
      })
    };
  },

  saveRolePermissions: function (p, ctx) {
    var role = DB.get('ROLES', p.roleId);
    if (!role) throw new AppError('Peranan tidak dijumpai.', 'NOT_FOUND');
    if (role.roleId === 'SUPER_ADMIN') throw new AppError('Kebenaran Super Admin tidak boleh diubah.', 'FORBIDDEN');
    var wanted = (p.permissions || []).filter(function (k) { return PERMISSION_CATALOG[k]; });
    DB.withLock(function () {
      var current = DB.where('PERMISSIONS', { roleId: role.roleId });
      var have = current.map(function (x) { return x.permissionKey; });
      var toRemove = current.filter(function (x) { return wanted.indexOf(x.permissionKey) === -1; }).map(function (x) { return x.permissionId; });
      var toAdd = wanted.filter(function (k) { return have.indexOf(k) === -1; }).map(function (k) { return { roleId: role.roleId, permissionKey: k, createdAt: Utils.now() }; });
      if (toRemove.length) DB.removeMany('PERMISSIONS', toRemove);
      DB.insertMany('PERMISSIONS', toAdd);
      Audit.log(ctx, 'ROLE_PERMISSIONS_UPDATE', 'ROLES', role.roleId, { added: toAdd.map(function (x) { return x.permissionKey; }), removed: current.filter(function (x) { return toRemove.indexOf(x.permissionId) > -1; }).map(function (x) { return x.permissionKey; }) });
    });
    Auth.invalidatePermissions(role.roleId);
    return Users.roles();
  },

  /* ---------------- Reviewer assignments ---------------- */

  assignments: function () {
    var users = Utils.indexBy(DB.all('USERS'), 'userId');
    var teachers = Utils.indexBy(DB.all('TEACHERS'), 'teacherId');
    var deps = Utils.indexBy(DB.all('DEPARTMENTS'), 'departmentId');
    var panels = Utils.indexBy(DB.all('SUBJECT_PANELS'), 'panelId');
    return DB.all('REVIEWER_ASSIGNMENTS', function (a) { return a.status === 'ACTIVE'; }).map(function (a) {
      var label = 'Seluruh sekolah';
      if (a.scopeType === 'TEACHER') { var t = teachers[a.scopeId]; label = t && users[t.userId] ? users[t.userId].name : a.scopeId; }
      if (a.scopeType === 'DEPARTMENT') label = deps[a.scopeId] ? deps[a.scopeId].name : a.scopeId;
      if (a.scopeType === 'PANEL') label = panels[a.scopeId] ? panels[a.scopeId].name : a.scopeId;
      a.reviewerName = users[a.reviewerUserId] ? users[a.reviewerUserId].name : a.reviewerUserId;
      a.scopeLabel = label;
      return a;
    });
  },

  saveAssignment: function (p, ctx) {
    Utils.require(p, ['reviewerUserId', 'scopeType'], { reviewerUserId: 'Penyemak', scopeType: 'Jenis skop' });
    var reviewer = DB.get('USERS', p.reviewerUserId);
    if (!reviewer || reviewer.status !== 'ACTIVE') throw new AppError('Penyemak tidak sah.', 'VALIDATION');
    if (!Auth.can({ perms: Auth.permissionsFor(reviewer.roleId) }, 'review.rph')) throw new AppError('Peranan pengguna ini tiada kebenaran menyemak RPH. Tukar peranan kepada Penyemak atau lebih tinggi.', 'VALIDATION');
    var tableFor = { TEACHER: 'TEACHERS', DEPARTMENT: 'DEPARTMENTS', PANEL: 'SUBJECT_PANELS' };
    if (p.scopeType !== 'ALL' && !DB.get(tableFor[p.scopeType], p.scopeId)) throw new AppError('Skop tidak sah.', 'VALIDATION');
    var row;
    DB.withLock(function () {
      var dup = DB.find('REVIEWER_ASSIGNMENTS', function (a) { return a.status === 'ACTIVE' && a.reviewerUserId === p.reviewerUserId && a.scopeType === p.scopeType && (a.scopeId || '') === (p.scopeId || ''); });
      if (dup) throw new AppError('Lantikan ini sudah wujud.', 'DUPLICATE');
      row = DB.insert('REVIEWER_ASSIGNMENTS', { reviewerUserId: p.reviewerUserId, scopeType: p.scopeType, scopeId: p.scopeType === 'ALL' ? '' : p.scopeId, status: 'ACTIVE', createdBy: ctx.user.userId, createdAt: Utils.now() });
    });
    Audit.log(ctx, 'REVIEWER_ASSIGN', 'REVIEWER_ASSIGNMENTS', row.assignmentId, { reviewer: reviewer.email, scopeType: p.scopeType, scopeId: p.scopeId });
    Notify.send(reviewer.userId, 'ASSIGNMENT', 'Lantikan penyemak RPH', 'Anda telah dilantik sebagai penyemak RPH.', '#/review');
    return Users.assignments();
  },

  removeAssignment: function (p, ctx) {
    DB.withLock(function () { DB.update('REVIEWER_ASSIGNMENTS', p.assignmentId, { status: 'INACTIVE' }); });
    Audit.log(ctx, 'REVIEWER_UNASSIGN', 'REVIEWER_ASSIGNMENTS', p.assignmentId, null);
    return Users.assignments();
  }
};

/**
 * Scope – which teachers a user may monitor/review. Enforced server-side by Review/Monitoring/Report.
 * Rules (union):
 *  - 'scope.all' permission → every active teacher
 *  - department head (DEPARTMENTS.headUserId) or KETUA_BIDANG role → teachers of that department
 *  - panel head (SUBJECT_PANELS.headUserId) or KETUA_PANITIA role → teachers of that panel
 *  - explicit REVIEWER_ASSIGNMENTS (TEACHER / DEPARTMENT / PANEL / ALL)
 * A user never reviews his/her own RPH.
 */
var Scope = {
  /**
   * Teachers the caller may review / monitor. The caller's own teacher profile is excluded
   * (no self-review) unless opts.includeSelf – used for lists, dashboards and reports so a
   * manager who also teaches (e.g. Super Admin) still sees their own RPH there.
   */
  teacherIds: function (ctx, opts) {
    var teachers = DB.all('TEACHERS', function (t) { return t.isActive !== false; });
    var self = ctx.teacher ? ctx.teacher.teacherId : null;
    var all = Auth.can(ctx, 'scope.all');
    var deps = {}, panels = {}, ids = {};
    if (!all) {
      DB.all('DEPARTMENTS', function (d) { return d.headUserId === ctx.user.userId; }).forEach(function (d) { deps[d.departmentId] = true; });
      DB.all('SUBJECT_PANELS', function (pn) { return pn.headUserId === ctx.user.userId; }).forEach(function (pn) { panels[pn.panelId] = true; });
      if (ctx.teacher && ctx.user.roleId === 'KETUA_BIDANG' && ctx.teacher.departmentId) deps[ctx.teacher.departmentId] = true;
      if (ctx.teacher && ctx.user.roleId === 'KETUA_PANITIA' && ctx.teacher.panelId) panels[ctx.teacher.panelId] = true;
      DB.all('REVIEWER_ASSIGNMENTS', function (a) { return a.status === 'ACTIVE' && a.reviewerUserId === ctx.user.userId; }).forEach(function (a) {
        if (a.scopeType === 'ALL') all = true;
        if (a.scopeType === 'DEPARTMENT') deps[a.scopeId] = true;
        if (a.scopeType === 'PANEL') panels[a.scopeId] = true;
        if (a.scopeType === 'TEACHER') ids[a.scopeId] = true;
      });
    }
    var withSelf = opts && opts.includeSelf && Auth.can(ctx, ['review.rph', 'monitoring.view', 'reports.view']);
    return teachers.filter(function (t) {
      if (t.teacherId === self) return !!withSelf;
      return all || ids[t.teacherId] || deps[t.departmentId] || panels[t.panelId];
    }).map(function (t) { return t.teacherId; });
  },

  /** Throws unless ctx may review/monitor the teacher. */
  assertTeacher: function (ctx, teacherId) {
    if (Scope.teacherIds(ctx).indexOf(teacherId) === -1) throw new AppError('Guru ini di luar skop semakan anda.', 'FORBIDDEN');
  },

  /** Users (ids) who can review the given teacher – used for submission notifications. */
  reviewersOf: function (teacherId) {
    var teacher = DB.get('TEACHERS', teacherId);
    if (!teacher) return [];
    var out = {};
    DB.all('USERS', function (u) { return u.status === 'ACTIVE'; }).forEach(function (u) {
      var perms = Auth.permissionsFor(u.roleId);
      if (perms.indexOf('*') > -1 && u.roleId === 'SUPER_ADMIN') return; // admins are not notified for each RPH
      if (perms.indexOf('review.rph') === -1) return;
      var ctx = { user: u, perms: perms, teacher: DB.find('TEACHERS', function (t) { return t.userId === u.userId; }) };
      if (perms.indexOf('scope.all') > -1 && ['PRINCIPAL'].indexOf(u.roleId) > -1) return; // principal sees dashboard, not per-RPH pings
      if (Scope.teacherIds(ctx).indexOf(teacherId) > -1) out[u.userId] = true;
    });
    return Object.keys(out);
  }
};
