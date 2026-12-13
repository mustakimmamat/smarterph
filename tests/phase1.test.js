/** Phase 1 – foundation: database init, setup, authentication, RBAC, audit, router. */
'use strict';
const { suite, test, eq, ok, okRes, errRes } = require('./harness');
const { loadBackend } = require('./gas-mocks');
const { setupSchool } = require('./fixtures');

suite('Phase 1 · Database initialisation', () => {
  const env = loadBackend();
  test('creates all 26 sheets with headers', () => {
    const r = env.ctx.initializeDatabase();
    eq(r.sheetsCreated.length, 26);
    const users = env.ss.getSheetByName('USERS');
    ok(users.data[0].includes('email') && users.data[0].includes('passwordHash'));
  });
  test('seeds roles, permissions and settings once', () => {
    eq(env.ss.getSheetByName('ROLES').getLastRow() - 1, 9);
    ok(env.ss.getSheetByName('PERMISSIONS').getLastRow() > 40);
    const again = env.ctx.initializeDatabase();
    eq(again.sheetsCreated.length, 0); eq(again.rolesAdded, 0); eq(again.settingsAdded, 0);
  });
  test('re-initialisation never overwrites data and adds missing columns', () => {
    const sh = env.ss.getSheetByName('SUBJECTS');
    sh.data.push(['SUB-X', 'XX', 'Subjek Ujian']);
    sh.data[0] = sh.data[0].filter(h => h !== 'levels'); // simulate an older schema
    const r = env.ctx.initializeDatabase();
    eq(r.columnsAdded.SUBJECTS, ['levels']);
    eq(sh.data[1][2], 'Subjek Ujian');
  });
  test('formula injection is neutralised', () => {
    env.ctx.DB.withLock(() => env.ctx.DB.insert('ANNOUNCEMENTS', { title: '=IMPORTXML("http://x")', content: '-hello', createdBy: 'x' }));
    env.ctx.DB.reset();
    const a = env.ctx.DB.all('ANNOUNCEMENTS')[0];
    eq(a.title, '=IMPORTXML("http://x")', 'value round-trips as text');
  });
  test('writes outside a lock are rejected', () => {
    let msg = '';
    try { env.ctx.DB.insert('CLASSES', { name: 'X' }); } catch (e) { msg = e.code; }
    eq(msg, 'DB_LOCK_REQUIRED');
  });
});

suite('Phase 1 · First-run setup & authentication', () => {
  const env = loadBackend();
  test('bootstrap reports setup needed on empty system', () => {
    eq(okRes(env.call('auth.bootstrap')).needsSetup, true);
  });
  test('setup rejects weak password', () => {
    errRes(env.call('auth.setup', { name: 'A', email: 'a@b.my', password: 'short' }), 'WEAK_PASSWORD');
  });
  test('setup creates first super admin', () => {
    okRes(env.call('auth.setup', { name: 'Admin', email: 'Admin@Sekolah.edu.my', password: 'Admin1234' }));
    eq(okRes(env.call('auth.bootstrap')).needsSetup, false);
  });
  test('setup cannot be run twice', () => {
    errRes(env.call('auth.setup', { name: 'Hacker', email: 'h@x.my', password: 'Hack12345' }), 'ALREADY_SETUP');
  });
  test('valid login (case-insensitive email) returns token, user, permissions', () => {
    const d = okRes(env.call('auth.login', { email: 'admin@sekolah.edu.my', password: 'Admin1234' }));
    ok(d.token.length >= 64); eq(d.user.roleId, 'SUPER_ADMIN'); eq(d.permissions, ['*']);
    ok(!('passwordHash' in d.user), 'password hash never sent');
  });
  test('invalid password rejected', () => {
    errRes(env.call('auth.login', { email: 'admin@sekolah.edu.my', password: 'wrong' }), 'INVALID_CREDENTIALS');
  });
  test('unknown email rejected with same message', () => {
    const e = errRes(env.call('auth.login', { email: 'nobody@sekolah.edu.my', password: 'Admin1234' }), 'INVALID_CREDENTIALS');
    eq(e.message, 'E-mel atau kata laluan tidak sah.');
  });
  test('login throttled after max attempts', () => {
    for (let i = 0; i < 4; i++) env.call('auth.login', { email: 'admin@sekolah.edu.my', password: 'bad' });
    errRes(env.call('auth.login', { email: 'admin@sekolah.edu.my', password: 'Admin1234' }), 'TOO_MANY_ATTEMPTS');
    env.state.cache.clear();
  });
  test('Google login works for registered domain account', () => {
    env.state.activeEmail = 'admin@sekolah.edu.my';
    const d = okRes(env.call('auth.google'));
    eq(d.user.email, 'admin@sekolah.edu.my');
  });
  test('Google login rejects unregistered account', () => {
    env.state.activeEmail = 'stranger@gmail.com';
    errRes(env.call('auth.google'), 'NOT_REGISTERED');
  });
  test('Google login reports missing identity', () => {
    env.state.activeEmail = '';
    errRes(env.call('auth.google'), 'GOOGLE_IDENTITY_UNAVAILABLE');
  });
  test('protected route without token → UNAUTHENTICATED', () => {
    errRes(env.call('users.list', {}), 'UNAUTHENTICATED');
    errRes(env.call('users.list', {}, 'x'.repeat(64)), 'UNAUTHENTICATED');
  });
  test('logout invalidates the session', () => {
    const t = okRes(env.call('auth.login', { email: 'admin@sekolah.edu.my', password: 'Admin1234' })).token;
    okRes(env.call('auth.session', {}, t));
    okRes(env.call('auth.logout', {}, t));
    errRes(env.call('auth.session', {}, t), 'UNAUTHENTICATED');
  });
  test('unknown action rejected', () => {
    errRes(env.call('nope.nothing'), 'UNKNOWN_ACTION');
  });
});

suite('Phase 1 · Role-based access control (server-side)', () => {
  const env = setupSchool();
  const { call, tokens, users } = env;
  test('teacher cannot access admin routes', () => {
    errRes(call('users.list', {}, tokens.guru1), 'FORBIDDEN');
    errRes(call('users.save', { name: 'X', email: 'x@x.my', roleId: 'SUPER_ADMIN' }, tokens.guru1), 'FORBIDDEN');
    errRes(call('settings.save', { values: { 'school.name': 'Hack' } }, tokens.guru1), 'FORBIDDEN');
    errRes(call('audit.list', {}, tokens.guru1), 'FORBIDDEN');
    errRes(call('dashboard.management', {}, tokens.guru1), 'FORBIDDEN');
  });
  test('teacher can access teacher routes', () => {
    okRes(call('dashboard.teacher', {}, tokens.guru1));
    okRes(call('master.all', {}, tokens.guru1));
  });
  test('reviewer/KP has management dashboard but not admin', () => {
    okRes(call('dashboard.management', {}, tokens.kp));
    errRes(call('users.list', {}, tokens.kp), 'FORBIDDEN');
  });
  test('deactivated user is locked out immediately (existing session too)', () => {
    okRes(call('users.setStatus', { userId: users.guru2.userId, status: 'INACTIVE' }, tokens.admin));
    errRes(call('dashboard.teacher', {}, tokens.guru2), 'UNAUTHENTICATED');
    errRes(call('auth.login', { email: 'badrul@sekolah.edu.my', password: 'Guru12345' }), 'INVALID_CREDENTIALS');
    okRes(call('users.setStatus', { userId: users.guru2.userId, status: 'ACTIVE' }, tokens.admin));
  });
  test('admin cannot deactivate self', () => {
    const me = okRes(call('auth.session', {}, tokens.admin)).user.userId;
    errRes(call('users.setStatus', { userId: me, status: 'INACTIVE' }, tokens.admin), 'FORBIDDEN');
  });
  test('permission changes take effect without re-login', () => {
    const roles = okRes(call('roles.list', {}, tokens.admin)).roles;
    const teacherRole = roles.find(r => r.roleId === 'TEACHER');
    okRes(call('roles.savePermissions', { roleId: 'TEACHER', permissions: teacherRole.permissions.filter(p => p !== 'teacher.dashboard') }, tokens.admin));
    errRes(call('dashboard.teacher', {}, tokens.guru1), 'FORBIDDEN');
    okRes(call('roles.savePermissions', { roleId: 'TEACHER', permissions: teacherRole.permissions }, tokens.admin));
    okRes(call('dashboard.teacher', {}, tokens.guru1));
  });
  test('super admin permissions are immutable', () => {
    errRes(call('roles.savePermissions', { roleId: 'SUPER_ADMIN', permissions: [] }, tokens.admin), 'FORBIDDEN');
  });
  test('duplicate e-mail rejected', () => {
    errRes(call('users.save', { name: 'Dup', email: 'AMINAH@sekolah.edu.my', roleId: 'TEACHER' }, tokens.admin), 'DUPLICATE');
  });
  test('user list never exposes password data', () => {
    const list = okRes(call('users.list', {}, tokens.admin));
    ok(list.length === 6);
    ok(list.every(u => !('passwordHash' in u) && !('passwordSalt' in u)));
  });
  test('change own password', () => {
    errRes(call('auth.changePassword', { currentPassword: 'wrong', newPassword: 'Baru12345' }, tokens.guru1), 'INVALID_CREDENTIALS');
    okRes(call('auth.changePassword', { currentPassword: 'Guru12345', newPassword: 'Baru12345' }, tokens.guru1));
    okRes(call('auth.login', { email: 'aminah@sekolah.edu.my', password: 'Baru12345' }));
  });
  test('audit trail records logins and user changes', () => {
    const logs = okRes(call('audit.list', { limit: 500 }, tokens.admin)).rows;
    const actions = new Set(logs.map(l => l.action));
    ['SYSTEM_SETUP', 'LOGIN', 'USER_CREATE', 'USER_DEACTIVATE', 'ROLE_PERMISSIONS_UPDATE', 'PASSWORD_CHANGE', 'MASTERDATA_CREATE'].forEach(a => ok(actions.has(a), 'missing audit ' + a));
    ok(!JSON.stringify(logs).includes('Guru12345'), 'no plaintext password in audit');
  });
});
