/** Phase 6 – notifications, reminders, announcements, audit, backup/recovery, security hardening. */
'use strict';
const { suite, test, eq, ok, okRes, errRes } = require('./harness');
const { setupSchool } = require('./fixtures');

const env = setupSchool();
const { call, tokens, ids, ctx, state } = env;
const U = ctx.Utils;

suite('Phase 6 · Notifications & announcements', () => {
  test('announcement published → targeted users notified', () => {
    okRes(call('announcements.save', { title: 'Mesyuarat Guru', content: 'Mesyuarat pada Isnin.', priority: 'HIGH', targetRoles: 'TEACHER' }, tokens.pk));
    ok(okRes(call('notifications.list', {}, tokens.guru1)).rows.some(n => n.type === 'ANNOUNCEMENT'));
    ok(!okRes(call('notifications.list', {}, tokens.kp)).rows.some(n => n.type === 'ANNOUNCEMENT'), 'non-target role not notified');
    eq(okRes(call('announcements.list', {}, tokens.guru1)).length, 1);
    eq(okRes(call('announcements.list', {}, tokens.kp)).length, 0);
  });
  test('teacher cannot publish announcements', () => {
    errRes(call('announcements.save', { title: 'x', content: 'y' }, tokens.guru1), 'FORBIDDEN');
  });
  test('unread count and mark-as-read (own notifications only)', () => {
    const n = okRes(call('notifications.list', {}, tokens.guru1));
    ok(n.unread >= 1);
    const other = okRes(call('notifications.list', {}, tokens.guru2)).rows[0];
    okRes(call('notifications.markRead', { id: other.notificationId }, tokens.guru1));
    ok(!ctx.DB.get('NOTIFICATIONS', other.notificationId).isRead, "cannot mark others' notifications");
    eq(okRes(call('notifications.markAllRead', {}, tokens.guru1)).unread, 0);
  });
  test('daily reminder job notifies teachers with unsubmitted upcoming RPH', () => {
    const next = ctx.Calendar.nextTeachingDay(U.today());
    okRes(call('timetable.saveSession', { dayOfWeek: U.dayOfWeek(next), startTime: '07:30', endTime: '08:30', subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId }, tokens.guru1));
    const res = ctx.dailyReminderJob();
    ok(/sent [1-9]/.test(res));
    ok(okRes(call('notifications.list', {}, tokens.guru1)).rows.some(n => n.type === 'REMINDER'));
  });
  test('optional e-mail delivery when enabled', () => {
    okRes(call('settings.save', { values: { 'notifications.emailEnabled': 'true' } }, tokens.admin));
    ctx.Notify.send(env.users.guru1.userId, 'TEST', 'Ujian', 'Mesej');
    ok(state.mails.some(m => m.to === 'aminah@sekolah.edu.my'));
  });
});

suite('Phase 6 · Settings, audit & administration', () => {
  test('settings validation', () => {
    errRes(call('settings.save', { values: { 'academic.workingDays': '1,2,9' } }, tokens.admin), 'VALIDATION');
    errRes(call('settings.save', { values: { 'academic.periods': '{bad json' } }, tokens.admin), 'VALIDATION');
    okRes(call('settings.save', { values: { 'school.name': 'SM Sains Setiu' } }, tokens.admin));
  });
  test('PK may only change academic settings', () => {
    okRes(call('settings.save', { values: { 'academic.workingDays': '0,1,2,3,4' } }, tokens.pk));
    errRes(call('settings.save', { values: { 'school.name': 'X' } }, tokens.pk), 'FORBIDDEN');
  });
  test('working-day change alters expected RPH immediately', () => {
    const W = U.weekRange(U.addDays(U.today(), -14), 0);
    const before = ctx.Calendar.teachingDays(W.from, W.to).length;
    okRes(call('settings.save', { values: { 'academic.workingDays': '1,2,3,4,5' } }, tokens.admin));
    eq(ctx.Calendar.teachingDays(W.from, W.to).length, before);
    ok(ctx.Calendar.teachingDays(W.from, W.to).includes(U.addDays(W.from, 5)), 'Friday now a teaching day');
    okRes(call('settings.save', { values: { 'academic.workingDays': '0,1,2,3,4' } }, tokens.admin));
  });
  test('audit trail filterable; covers config changes', () => {
    const a = okRes(call('audit.list', { action: 'SETTINGS_UPDATE' }, tokens.admin));
    ok(a.total >= 3);
  });
  test('database stats & integrity check', () => {
    const s = okRes(call('db.stats', {}, tokens.admin));
    eq(s.tables.length, 24); ok(s.tables.every(t => t.exists));
    eq(okRes(call('db.integrity', {}, tokens.admin)).length, 0);
  });
  test('triggers installed for reminders and backups', () => {
    const t = okRes(call('triggers.install', {}, tokens.admin));
    eq(t.map(x => x.handler).sort(), ['dailyReminderJob', 'weeklyBackupJob', 'weeklyIncompleteEmailJob']);
    eq(okRes(call('triggers.install', {}, tokens.admin)).length, 3, 'no duplicate triggers');
  });
});

suite('Phase 6 · Backup & recovery', () => {
  let backupId;
  test('create backup copies the database to Drive', () => {
    backupId = okRes(call('backup.create', { note: 'Ujian' }, tokens.admin)).fileId;
    eq(okRes(call('backup.list', {}, tokens.admin)).backups.length, 1);
  });
  test('restore requires confirmation and preserves audit/review history', () => {
    errRes(call('backup.restore', { fileId: backupId }, tokens.admin), 'VALIDATION');
    okRes(call('master.save', { table: 'CLASSES', data: { name: '5 Selepas Sandaran', form: 5 } }, tokens.admin));
    const auditBefore = ctx.DB.count('AUDIT_LOGS');
    const r = okRes(call('backup.restore', { fileId: backupId, confirm: 'PULIH', tables: ['CLASSES', 'AUDIT_LOGS'] }, tokens.admin));
    eq(Object.keys(r.restored), ['CLASSES'], 'AUDIT_LOGS never restored');
    ok(!okRes(call('master.all', {}, tokens.admin)).classes.some(c => c.name === '5 Selepas Sandaran'));
    ok(ctx.DB.count('AUDIT_LOGS') > auditBefore, 'audit kept and extended');
    ok(r.safetyBackup.fileId, 'safety backup taken first');
  });
  test('restore rejects arbitrary file ids; teacher forbidden', () => {
    errRes(call('backup.restore', { fileId: 'SS_MAIN', confirm: 'PULIH' }, tokens.admin), 'VALIDATION');
    errRes(call('backup.create', {}, tokens.guru1), 'FORBIDDEN');
  });
});

suite('Phase 6 · Security hardening', () => {
  test('oversized upload rejected', () => {
    const big = Buffer.alloc(11 * 1024 * 1024).toString('base64');
    errRes(call('materials.save', { title: 'Besar', file: { name: 'a.pdf', mimeType: 'application/pdf', base64: big } }, tokens.guru1), 'VALIDATION');
  });
  test('text inputs length-limited and control chars stripped', () => {
    okRes(call('timetable.saveSession', { dayOfWeek: 1, startTime: '10:00', endTime: '11:00', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId }, tokens.guru1));
    const today = U.today();
    const r = okRes(call('rph.save', { data: { date: today, startTime: '13:00', endTime: '14:00', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId, topic: 'A\u0000B' + 'x'.repeat(1000) } }, tokens.guru1));
    const rec = okRes(call('rph.get', { rphId: r.rphId }, tokens.guru1));
    eq(rec.topic.length, 300); ok(!rec.topic.includes('\u0000'));
  });
  test('server errors are generic (no stack traces leaked)', () => {
    const orig = ctx.Calendar.list;
    ctx.Calendar.list = () => { throw new TypeError('secret internal detail'); };
    const e = errRes(call('calendar.list', {}, tokens.guru1), 'SERVER_ERROR');
    ok(!e.message.includes('secret'));
    ctx.Calendar.list = orig;
  });
  test('malformed request handled', () => {
    eq(JSON.parse(ctx.api('{not json')).error.code, 'BAD_REQUEST');
  });
  test('prototype keys cannot be used as actions', () => {
    errRes(call('constructor', {}), 'UNKNOWN_ACTION');
    errRes(call('__proto__', {}), 'UNKNOWN_ACTION');
  });
  test('non-admin cannot make himself SUPER_ADMIN through profile update', () => {
    okRes(call('profile.update', { name: 'Cikgu Aminah', roleId: 'SUPER_ADMIN' }, tokens.guru1));
    eq(okRes(call('auth.session', {}, tokens.guru1)).user.roleId, 'TEACHER');
  });
});
