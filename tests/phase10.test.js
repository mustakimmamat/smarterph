/** Phase 10 – teacher self-registration (with admin approval) and weekly e-mail to teachers with incomplete RPH. */
'use strict';
const { suite, test, eq, ok, okRes, errRes } = require('./harness');
const { setupSchool } = require('./fixtures');

const env = setupSchool();
const { call, tokens, ids, ctx, state, users } = env;
const U = ctx.Utils;
const PW = U.weekRange(U.addDays(U.today(), -7), 0); // a full past week (Sun–Sat)
const reg = { name: 'Cikgu Farah', email: 'farah@sekolah.edu.my', password: 'Farah1234', confirmPassword: 'Farah1234' };

suite('Phase 10 · Teacher self-registration', () => {
  test('registration options are public and expose no personal data', () => {
    const o = okRes(call('auth.registerOptions', {}));
    eq(o.enabled, true); eq(o.approval, true);
    ok(Array.isArray(o.departments) && o.departments.length > 0);
    ok(!JSON.stringify(o).includes('@'), 'no e-mails leaked');
  });
  test('validates input (weak password, mismatch, bad e-mail, unknown department)', () => {
    errRes(call('auth.register', Object.assign({}, reg, { email: 'x1@sekolah.edu.my', password: 'abc', confirmPassword: 'abc' })), 'WEAK_PASSWORD');
    errRes(call('auth.register', Object.assign({}, reg, { email: 'x2@sekolah.edu.my', confirmPassword: 'Lain1234' })), 'VALIDATION');
    errRes(call('auth.register', Object.assign({}, reg, { email: 'bukan-emel' })), 'VALIDATION');
    errRes(call('auth.register', Object.assign({}, reg, { email: 'x3@sekolah.edu.my', departmentId: 'DEP-NOPE' })), 'VALIDATION');
  });
  test('an existing account is never overwritten', () => {
    const before = ctx.DB.find('USERS', (u) => u.email === 'aminah@sekolah.edu.my');
    errRes(call('auth.register', Object.assign({}, reg, { email: 'AMINAH@sekolah.edu.my' })), 'DUPLICATE');
    const after = ctx.DB.find('USERS', (u) => u.email === 'aminah@sekolah.edu.my');
    eq(after.passwordHash, before.passwordHash); eq(after.name, before.name);
  });
  test('registers a PENDING teacher with a teacher profile; admin is notified', () => {
    const r = okRes(call('auth.register', Object.assign({}, reg, { departmentId: ids.depSains.departmentId, panelId: ids.pFizik.panelId, roleId: 'SUPER_ADMIN' })));
    eq(r.status, 'PENDING');
    const u = ctx.DB.find('USERS', (x) => x.email === reg.email);
    eq(u.roleId, 'TEACHER', 'role cannot be chosen by the registrant'); eq(u.status, 'PENDING'); eq(u.createdBy, 'SELF_REGISTER');
    ok(!JSON.stringify(r).includes(u.passwordHash), 'no hash in response');
    const t = ctx.DB.find('TEACHERS', (x) => x.userId === u.userId);
    ok(t && t.isActive !== false); eq(t.panelId, ids.pFizik.panelId);
    const n = okRes(call('notifications.list', {}, tokens.admin)).rows;
    ok(n.some((x) => /menunggu kelulusan/.test(x.title) && x.link === '#/users?status=PENDING'));
  });
  test('a pending account cannot log in', () => {
    const e = errRes(call('auth.login', { email: reg.email, password: reg.password }), 'PENDING_APPROVAL');
    ok(/kelulusan/.test(e.message));
  });
  test('only admins can approve; approval activates the account and e-mails the teacher', () => {
    const u = ctx.DB.find('USERS', (x) => x.email === reg.email);
    errRes(call('users.setStatus', { userId: u.userId, status: 'ACTIVE' }, tokens.guru1), 'FORBIDDEN');
    const mails = state.mails.length;
    okRes(call('users.setStatus', { userId: u.userId, status: 'ACTIVE' }, tokens.admin));
    eq(ctx.DB.get('USERS', u.userId).status, 'ACTIVE');
    const m = state.mails.slice(mails).find((x) => x.to === reg.email);
    ok(m && /diluluskan/.test(m.subject));
    okRes(call('auth.login', { email: reg.email, password: reg.password }));
    ok(ctx.DB.all('AUDIT_LOGS', (a) => a.action === 'USER_REGISTRATION_APPROVED' && a.targetId === u.userId).length === 1);
  });
  test('rejecting keeps the record (INACTIVE) and blocks login', () => {
    okRes(call('auth.register', { name: 'Cikgu Ditolak', email: 'tolak@sekolah.edu.my', password: 'Tolak1234' }));
    const u = ctx.DB.find('USERS', (x) => x.email === 'tolak@sekolah.edu.my');
    okRes(call('users.setStatus', { userId: u.userId, status: 'INACTIVE' }, tokens.admin));
    eq(ctx.DB.get('USERS', u.userId).status, 'INACTIVE');
    errRes(call('auth.login', { email: 'tolak@sekolah.edu.my', password: 'Tolak1234' }), 'INVALID_CREDENTIALS');
  });
  test('e-mail domain restriction and disabling self-registration are enforced on the server', () => {
    okRes(call('settings.save', { values: { 'auth.allowedEmailDomains': 'moe-dl.edu.my' } }, tokens.admin));
    eq(okRes(call('auth.registerOptions', {})).domains[0], 'moe-dl.edu.my');
    errRes(call('auth.register', Object.assign({}, reg, { email: 'luar@gmail.com' })), 'VALIDATION');
    okRes(call('auth.register', Object.assign({}, reg, { name: 'Cikgu DELIMa', email: 'g-1@moe-dl.edu.my' })));
    okRes(call('settings.save', { values: { 'auth.selfRegister': false, 'auth.allowedEmailDomains': '' } }, tokens.admin));
    eq(okRes(call('auth.registerOptions', {})).enabled, false);
    errRes(call('auth.register', Object.assign({}, reg, { email: 'baru@sekolah.edu.my' })), 'REGISTRATION_DISABLED');
    okRes(call('settings.save', { values: { 'auth.selfRegister': true } }, tokens.admin));
  });
  test('without approval the account is ACTIVE immediately', () => {
    okRes(call('settings.save', { values: { 'auth.registrationApproval': false } }, tokens.admin));
    eq(okRes(call('auth.register', { name: 'Cikgu Terus', email: 'terus@sekolah.edu.my', password: 'Terus1234' })).status, 'ACTIVE');
    okRes(call('auth.login', { email: 'terus@sekolah.edu.my', password: 'Terus1234' }));
    okRes(call('settings.save', { values: { 'auth.registrationApproval': true } }, tokens.admin));
  });
  test('registration is throttled per e-mail', () => {
    const p = { name: 'Cikgu Spam', email: 'spam@sekolah.edu.my', password: 'x' };
    for (let i = 0; i < 3; i++) errRes(call('auth.register', p), 'WEAK_PASSWORD');
    errRes(call('auth.register', p), 'TOO_MANY_ATTEMPTS');
  });
});

suite('Phase 10 · E-mail to teachers with incomplete RPH this week', () => {
  const tid = okRes(call('auth.session', {}, tokens.guru1)).user.teacherId;
  // guru1: 4 classes in the week (Sun, Mon, Tue, Wed)
  [0, 1, 2, 3].forEach((d) => okRes(call('timetable.saveSession', { dayOfWeek: d, startTime: '07:30', endTime: '08:30', subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId }, tokens.guru1)));

  test('preview lists outstanding classes per teacher without sending', () => {
    okRes(call('rph.generate', { from: PW.from, to: PW.to }, tokens.guru1));
    const rows = okRes(call('rph.list', { from: PW.from, to: PW.to }, tokens.guru1)).rows;
    eq(rows.length, 4);
    // submit one, leave one as draft
    okRes(call('rph.save', { rphId: rows[0].rphId, data: { topic: 'T', objectives: 'O', contentStandard: 'SK', learningStandard: 'SP', successCriteria: 'K', activities: 'A' } }, tokens.guru1));
    okRes(call('rph.submit', { rphId: rows[0].rphId }, tokens.guru1));
    const mails = state.mails.length;
    const d = okRes(call('monitoring.incompletePreview', { date: PW.from }, tokens.kp));
    eq(d.week.from, PW.from); eq(d.dryRun, true);
    eq(state.mails.length, mails, 'preview sends nothing');
    const r = d.rows.find((x) => x.teacherId === tid);
    ok(r, 'guru1 listed'); eq(r.expected, 4); eq(r.outstanding, 3); eq(r.items.length, 3);
    ok(r.items.every((i) => i.className === '4 Al-Biruni' && i.statusLabel));
  });
  test('scope: KP Fizik does not see teachers outside the panel; teachers are refused', () => {
    const g2 = okRes(call('auth.session', {}, tokens.guru2)).user.teacherId;
    okRes(call('timetable.saveSession', { dayOfWeek: 1, startTime: '10:00', endTime: '11:00', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId }, tokens.guru2));
    ok(!okRes(call('monitoring.incompletePreview', { date: PW.from }, tokens.kp)).rows.some((x) => x.teacherId === g2));
    ok(okRes(call('monitoring.incompletePreview', { date: PW.from }, tokens.pk)).rows.some((x) => x.teacherId === g2));
    errRes(call('monitoring.incompletePreview', {}, tokens.guru1), 'FORBIDDEN');
    errRes(call('monitoring.emailIncomplete', {}, tokens.guru1), 'FORBIDDEN');
  });
  test('sends one e-mail per selected teacher listing the outstanding classes, audited', () => {
    const mails = state.mails.length;
    const r = okRes(call('monitoring.emailIncomplete', { date: PW.from, teacherIds: [tid] }, tokens.kp));
    eq(r.sent, 1); eq(r.failed.length, 0);
    const sent = state.mails.slice(mails);
    eq(sent.length, 1); eq(sent[0].to, users.guru1.email);
    ok(/belum lengkap/.test(sent[0].subject));
    ok(/3<\/b> daripada 4/.test(sent[0].htmlBody) && sent[0].htmlBody.includes('4 Al-Biruni'));
    ok(sent[0].body.includes('https://script.google.com/macros/s/MOCK/exec'), 'app link included');
    const a = ctx.DB.all('AUDIT_LOGS', (x) => x.action === 'RPH_WEEKLY_EMAIL' && x.targetId === tid);
    eq(a.length, 1); eq(a[0].details.weekFrom, PW.from);
    ok(okRes(call('notifications.list', {}, tokens.guru1)).rows.some((n) => /belum lengkap/.test(n.title)));
    ok(okRes(call('monitoring.incompletePreview', { date: PW.from }, tokens.kp)).rows.find((x) => x.teacherId === tid).lastEmailedAt, 'last sent shown');
  });
  test('teachers outside scope are ignored even if requested', () => {
    const g2 = okRes(call('auth.session', {}, tokens.guru2)).user.teacherId;
    errRes(call('monitoring.emailIncomplete', { date: PW.from, teacherIds: [g2] }, tokens.kp), 'VALIDATION');
  });
  test('complete teachers are not e-mailed', () => {
    const rows = okRes(call('rph.list', { from: PW.from, to: PW.to }, tokens.guru1)).rows.filter((r) => r.status !== 'SUBMITTED');
    rows.forEach((r) => okRes(call('rph.save', { rphId: r.rphId, data: { topic: 'T', objectives: 'O', contentStandard: 'SK', learningStandard: 'SP', successCriteria: 'K', activities: 'A' } }, tokens.guru1)));
    okRes(call('rph.submitMany', { from: PW.from, to: PW.to }, tokens.guru1));
    ok(!okRes(call('monitoring.incompletePreview', { date: PW.from }, tokens.kp)).rows.some((x) => x.teacherId === tid));
  });
  test('scheduled job is off by default and installs a weekly trigger', () => {
    eq(ctx.weeklyIncompleteEmailJob(), 'disabled');
    okRes(call('triggers.install', {}, tokens.admin));
    ok(okRes(call('triggers.status', {}, tokens.admin)).some((t) => t.handler === 'weeklyIncompleteEmailJob'));
  });
  test('scheduled job e-mails all active teachers with incomplete RPH when enabled', () => {
    okRes(call('settings.save', { values: { 'notifications.weeklyEmailEnabled': true } }, tokens.admin));
    const mails = state.mails.length;
    const res = ctx.weeklyIncompleteEmailJob();
    ok(/^sent \d+|^no teaching days/.test(res), res);
    ok(state.mails.length >= mails);
  });
});
