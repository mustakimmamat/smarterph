/** Phase 3 – management: review workflow, digital approval, scope, monitoring, management dashboard. */
'use strict';
const { suite, test, eq, ok, okRes, errRes } = require('./harness');
const { setupSchool } = require('./fixtures');

const env = setupSchool();
const { call, tokens, ids, ctx } = env;
const U = ctx.Utils;
const W = U.weekRange(U.addDays(U.today(), -14), 0);
const full = { topic: 'T', contentStandard: 'SK', learningStandard: 'SP', objectives: 'O', successCriteria: 'K', activities: 'A', assessment: 'P' };

function prepare(token, subjectId, classId, dows) {
  dows.forEach((d, i) => okRes(call('timetable.saveSession', { dayOfWeek: d, startTime: String(7 + i).padStart(2, '0') + ':30', endTime: String(8 + i).padStart(2, '0') + ':30', subjectId, classId }, token)));
  okRes(call('rph.generate', { from: W.from, to: W.to }, token));
  return okRes(call('rph.list', { from: W.from, to: W.to }, token)).rows;
}
const g1 = prepare(tokens.guru1, ids.sFizik.subjectId, ids.c4a.classId, [0, 1, 2, 3]); // 4 sessions
const g2 = prepare(tokens.guru2, ids.sBM.subjectId, ids.c4b.classId, [0, 2]);           // 2 sessions
const submit = (token, id) => { okRes(call('rph.save', { rphId: id, data: full }, token)); return okRes(call('rph.submit', { rphId: id }, token)); };
submit(tokens.guru1, g1[0].rphId); submit(tokens.guru1, g1[1].rphId); submit(tokens.guru1, g1[2].rphId);
submit(tokens.guru2, g2[0].rphId);

suite('Phase 3 · Review scope (server-side)', () => {
  test('KP Fizik sees only Fizik panel teachers', () => {
    const q = okRes(call('review.queue', {}, tokens.kp));
    eq(q.rows.length, 3); ok(q.rows.every(r => r.teacherName === 'Cikgu Aminah'));
  });
  test('PK (scope.all) sees all submissions', () => {
    eq(okRes(call('review.queue', {}, tokens.pk)).rows.length, 4);
  });
  test('REVIEWER without assignment sees nothing', () => {
    eq(okRes(call('review.queue', {}, tokens.reviewer)).rows.length, 0);
  });
  test('admin assigns reviewer to a teacher → scope widens', () => {
    const g2t = okRes(call('users.teacherOptions', {}, tokens.admin)).find(t => t.name === 'Cikgu Badrul');
    okRes(call('reviewers.save', { reviewerUserId: env.users.reviewer.userId, scopeType: 'TEACHER', scopeId: g2t.teacherId }, tokens.admin));
    const q = okRes(call('review.queue', {}, tokens.reviewer));
    eq(q.rows.length, 1); eq(q.rows[0].teacherName, 'Cikgu Badrul');
    errRes(call('reviewers.save', { reviewerUserId: env.users.reviewer.userId, scopeType: 'TEACHER', scopeId: g2t.teacherId }, tokens.admin), 'DUPLICATE');
  });
  test('cannot assign a plain teacher as reviewer', () => {
    errRes(call('reviewers.save', { reviewerUserId: env.users.guru1.userId, scopeType: 'ALL' }, tokens.admin), 'VALIDATION');
  });
  test('queue filters by teacher/subject/class', () => {
    const tid = okRes(call('auth.session', {}, tokens.guru2)).user.teacherId;
    eq(okRes(call('review.queue', { teacherId: tid }, tokens.pk)).rows.length, 1);
    eq(okRes(call('review.queue', { subjectId: ids.sFizik.subjectId }, tokens.pk)).rows.length, 3);
    eq(okRes(call('review.queue', { classId: ids.c4b.classId }, tokens.pk)).rows.length, 1);
  });
});

suite('Phase 3 · Review workflow & digital approval', () => {
  const [a, b, c] = [g1[0].rphId, g1[1].rphId, g1[2].rphId];
  test('teacher cannot approve (route permission)', () => {
    errRes(call('review.approve', { rphId: a }, tokens.guru2), 'FORBIDDEN');
  });
  test('out-of-scope reviewer cannot approve or read', () => {
    errRes(call('review.approve', { rphId: a }, tokens.reviewer), 'FORBIDDEN');
    errRes(call('rph.get', { rphId: a }, tokens.reviewer), 'FORBIDDEN');
  });
  test('reviewer can read full RPH in scope with review permissions', () => {
    const r = okRes(call('rph.get', { rphId: a }, tokens.kp));
    ok(r.permissions.canApprove && !r.permissions.canEdit);
  });
  test('start review → UNDER_REVIEW (idempotent)', () => {
    eq(okRes(call('review.start', { rphId: a }, tokens.kp)).status, 'UNDER_REVIEW');
    eq(okRes(call('review.start', { rphId: a }, tokens.kp)).status, 'UNDER_REVIEW');
  });
  test('signature upload stored in Drive and used on approval', () => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
    okRes(call('profile.uploadSignature', { name: 'sig.png', mimeType: 'image/png', base64: png }, tokens.kp));
    errRes(call('profile.uploadSignature', { name: 'sig.png', mimeType: 'image/png', base64: png }, tokens.guru1), 'FORBIDDEN');
  });
  test('approve with comment + signature', () => {
    eq(okRes(call('review.approve', { rphId: a, comments: 'Baik' }, tokens.kp)).status, 'APPROVED');
    const r = okRes(call('rph.get', { rphId: a }, tokens.guru1));
    eq(r.reviewerName, 'Cikgu Kamal (KP Fizik)'); ok(r.signatureFileId, 'signature attached'); ok(r.reviewedAt);
  });
  test('cannot approve twice', () => {
    errRes(call('review.approve', { rphId: a }, tokens.kp), 'INVALID_STATE');
  });
  test('return for correction requires a comment', () => {
    errRes(call('review.return', { rphId: b, comments: '' }, tokens.kp), 'VALIDATION');
    eq(okRes(call('review.return', { rphId: b, comments: 'Objektif kurang jelas' }, tokens.kp)).status, 'REVISION_REQUIRED');
  });
  test('teacher notified for approval and correction', () => {
    const n = okRes(call('notifications.list', {}, tokens.guru1)).rows.map(x => x.type);
    ok(n.includes('RPH_APPROVED') && n.includes('RPH_REVISION'));
  });
  test('teacher edits & resubmits returned RPH', () => {
    okRes(call('rph.save', { rphId: b, data: { objectives: 'Objektif diperbaiki' } }, tokens.guru1));
    eq(okRes(call('rph.submit', { rphId: b }, tokens.guru1)).status, 'SUBMITTED');
  });
  test('stale approval blocked when teacher changed the RPH', () => {
    const r = okRes(call('rph.get', { rphId: c }, tokens.kp));
    errRes(call('review.approve', { rphId: c, expectedVersion: r.versionNo - 1 }, tokens.kp), 'STALE');
  });
  test('comment without status change', () => {
    okRes(call('review.comment', { rphId: c, comments: 'Sila tambah BBM' }, tokens.kp));
    eq(okRes(call('rph.get', { rphId: c }, tokens.guru1)).status, 'SUBMITTED');
  });
  test('reviewer cannot review own RPH', () => {
    okRes(call('timetable.saveSession', { dayOfWeek: 0, startTime: '12:00', endTime: '13:00', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId }, tokens.kp));
    const own = okRes(call('rph.save', { data: Object.assign({ date: W.from, startTime: '12:00', endTime: '13:00', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId }, full) }, tokens.kp));
    okRes(call('rph.submit', { rphId: own.rphId }, tokens.kp));
    errRes(call('review.approve', { rphId: own.rphId }, tokens.kp), 'FORBIDDEN');
    const mine = okRes(call('review.queue', {}, tokens.kp)).rows.find(r => r.rphId === own.rphId);
    ok(mine && mine.isOwn, 'own RPH is listed (marked as own) but cannot be approved');
  });
  test('review history is append-only and complete', () => {
    const h = okRes(call('review.history', { rphId: b }, tokens.kp)).rows.map(r => r.action);
    eq(h.slice().reverse(), ['SUBMITTED', 'REVISION_REQUIRED', 'RESUBMITTED']);
    let code = '';
    try { ctx.DB.withLock(() => ctx.DB.update('RPH_REVIEWS', ctx.DB.all('RPH_REVIEWS')[0].reviewId, { comments: 'x' })); } catch (e) { code = e.code; }
    eq(code, 'DB_APPEND_ONLY');
    try { ctx.DB.withLock(() => ctx.DB.remove('RPH_REVIEWS', ctx.DB.all('RPH_REVIEWS')[0].reviewId)); } catch (e) { code = e.code; }
    eq(code, 'DB_APPEND_ONLY');
  });
  test('teacher sees history of own RPH only', () => {
    const h = okRes(call('review.history', {}, tokens.guru2)).rows;
    ok(h.length >= 1 && h.every(r => r.teacherName === 'Cikgu Badrul'));
  });
  test('bulk approve respects scope', () => {
    const r = okRes(call('review.bulkApprove', { rphIds: [b, c, g2[0].rphId] }, tokens.kp));
    eq(r.approved, 2); eq(r.failed.length, 1);
  });
});

suite('Phase 3 · Monitoring & management dashboard', () => {
  const p = { period: 'custom', from: W.from, to: W.to };
  test('management dashboard totals come from records', () => {
    const d = okRes(call('dashboard.management', p, tokens.pk));
    // guru1: 4 expected (3 submitted, 2 approved... a,b,c approved), guru2: 2 expected (1 submitted), kp: 1 expected (submitted)
    eq(d.summary.totalTeachers, 5, 'incl. reviewer and the PK herself (teacher profiles without sessions)');
    eq(d.summary.activeTeachers, 3, 'teachers with sessions in period');
    eq(d.summary.expected, 7);
    eq(d.summary.submitted, 5);
    eq(d.summary.approved, 3);
    eq(d.summary.missing, 2);
    eq(d.summary.compliance, Math.round(5 / 7 * 1000) / 10);
    eq(d.weekly.length, 8); eq(d.monthly.length, 6);
  });
  test('department compliance computed per department', () => {
    const d = okRes(call('dashboard.management', p, tokens.pk));
    const sains = d.departments.find(x => x.name === 'Sains & Matematik');
    eq([sains.expected, sains.submitted], [5, 4]);
  });
  test('KP dashboard limited to own scope', () => {
    const d = okRes(call('dashboard.management', p, tokens.kp));
    eq(d.summary.totalTeachers, 2, 'Aminah + KP himself'); ok(d.teachers.every(t => ['Cikgu Aminah', 'Cikgu Kamal (KP Fizik)'].includes(t.name)));
  });
  test('monitoring table filters and includes subjects', () => {
    const m = okRes(call('monitoring.teachers', Object.assign({ q: 'aminah' }, p), tokens.pk));
    eq(m.rows.length, 1); eq(m.rows[0].compliance, 75); eq(m.rows[0].subjects, 'FIZ');
    const g = okRes(call('monitoring.groups', Object.assign({ groupBy: 'panel' }, p), tokens.pk));
    ok(g.rows.find(x => x.name === 'Panitia Fizik').members.length === 2);
  });
  test('teacher cannot access monitoring', () => {
    errRes(call('monitoring.teachers', p, tokens.guru1), 'FORBIDDEN');
  });
});

module.exports = { env, W };
