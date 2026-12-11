/** Phase 9 – weekly review: one queue row per teacher-week, review the whole week in one decision. */
'use strict';
const { suite, test, eq, ok, okRes, errRes } = require('./harness');
const { setupSchool } = require('./fixtures');

const env = setupSchool();
const { call, tokens, ids, ctx } = env;
const U = ctx.Utils;
const PW = U.weekRange(U.addDays(U.today(), -7), 0); // last week: every slot is due
const tid = okRes(call('auth.session', {}, tokens.guru1)).user.teacherId;

// guru1 teaches 12 classes a week (Sun–Thu)
[[0, '07:30', ids.c4a], [0, '09:00', ids.c4b], [0, '11:00', ids.c4a], [1, '07:30', ids.c4a], [1, '09:00', ids.c4b], [2, '07:30', ids.c4a],
  [2, '09:00', ids.c4b], [3, '07:30', ids.c4a], [3, '09:00', ids.c4b], [4, '07:30', ids.c4a], [4, '09:00', ids.c4b], [4, '11:00', ids.c4a]]
  .forEach(([d, a, c]) => okRes(call('timetable.saveSession', { dayOfWeek: d, startTime: a, endTime: a.replace(/^(\d\d)/, (h) => String(+h + 1).padStart(2, '0')), subjectId: ids.sFizik.subjectId, classId: c.classId }, tokens.guru1)));

let week;

suite('Phase 9 · Weekly review queue', () => {
  test('teacher generates, fills and submits the whole week', () => {
    okRes(call('rph.generate', { from: PW.from, to: PW.to }, tokens.guru1));
    const mine = okRes(call('rph.list', { from: PW.from, to: PW.to }, tokens.guru1)).rows;
    eq(mine.length, 12);
    const items = mine.map((r, i) => ({ rphId: r.rphId, data: { topic: 'Topik ' + i, objectives: 'O', contentStandard: 'SK', learningStandard: 'SP', successCriteria: 'K', activities: 'A' } }));
    ok(okRes(call('rph.saveMany', { items }, tokens.guru1)).results.every((x) => x.ok));
    eq(okRes(call('rph.submitMany', { from: PW.from, to: PW.to }, tokens.guru1)).submitted.length, 12);
  });
  test('reviewer notification links straight to the week page', () => {
    const n = okRes(call('notifications.list', {}, tokens.kp)).rows.find((x) => x.type === 'RPH_SUBMITTED' || /menghantar 12 RPH/.test(x.message));
    ok(n, 'notified'); eq(n.link, '#/review-week/' + tid + '/' + PW.from);
  });
  test('12 RPH of one teacher-week become ONE queue row', () => {
    const q = okRes(call('review.weekQueue', {}, tokens.kp));
    const rows = q.rows.filter((g) => g.teacherId === tid);
    eq(rows.length, 1); eq(rows[0].count, 12); eq(rows[0].submitted, 12); eq(rows[0].from, PW.from);
    ok(rows[0].classes.includes('4 Al-Biruni') && rows[0].subjects === 'Fizik');
    eq(q.canApprove, true);
    errRes(call('review.weekQueue', {}, tokens.guru2), 'FORBIDDEN');
  });
});

suite('Phase 9 · Review one teacher-week', () => {
  test('opening the week returns every RPH and marks them under review', () => {
    week = okRes(call('review.week', { teacherId: tid, from: U.addDays(PW.from, 3), start: true }, tokens.kp));
    eq(week.from, PW.from); eq(week.rows.length, 12); eq(week.summary.expected, 12); eq(week.notSubmitted.length, 0);
    ok(week.canReview && week.canApprove && !week.isOwn);
    ok(week.rows.every((r) => r.status === 'UNDER_REVIEW' && r.reviewable && r.subjectName === 'Fizik' && !('signatureFileId' in r)));
    eq(week.rows[0].topic.indexOf('Topik'), 0);
  });
  test('scope: teacher outside scope refused; owner sees own week read-only', () => {
    errRes(call('review.week', { teacherId: tid, from: PW.from }, tokens.guru2), 'FORBIDDEN');
    const own = okRes(call('review.week', { teacherId: tid, from: PW.from, start: true }, tokens.guru1));
    ok(own.isOwn && !own.canReview && !own.canApprove);
    errRes(call('review.decideWeek', { approveIds: [week.rows[0].rphId] }, tokens.guru1), 'FORBIDDEN');
  });
  test('return needs a note', () => {
    const res = okRes(call('review.decideWeek', { returnItems: [{ rphId: week.rows[0].rphId, comments: '' }] }, tokens.kp));
    eq(res.returned.length, 0); eq(res.failed.length, 1);
    errRes(call('review.decideWeek', {}, tokens.kp), 'VALIDATION');
  });
  test('one decision approves 10 and returns 2; teacher gets ONE notification', () => {
    const before = okRes(call('notifications.list', {}, tokens.guru1)).rows.length;
    const approveIds = week.rows.slice(2).map((r) => r.rphId);
    const returnItems = [{ rphId: week.rows[0].rphId, comments: 'Objektif perlu SMART' }, { rphId: week.rows[1].rphId, comments: 'Tambah aktiviti' }];
    const res = okRes(call('review.decideWeek', { approveIds, returnItems, comments: 'Secara keseluruhan baik' }, tokens.kp));
    eq(res.approved.length, 10); eq(res.returned.length, 2); eq(res.failed.length, 0);
    const notes = okRes(call('notifications.list', {}, tokens.guru1)).rows;
    eq(notes.length - before, 1, 'single summary notification');
    ok(/10 diluluskan, 2 perlu pembetulan/.test(notes[0].message));
    const after = okRes(call('review.week', { teacherId: tid, from: PW.from }, tokens.kp));
    eq(after.rows.filter((r) => r.status === 'APPROVED').length, 10);
    const ret = after.rows.find((r) => r.rphId === week.rows[0].rphId);
    eq(ret.status, 'REVISION_REQUIRED');
    ok(ret.reviews[0].comments.includes('Objektif perlu SMART') && ret.reviews[0].comments.includes('Secara keseluruhan baik'));
    eq(after.summary.approved, 10); eq(after.summary.revision, 2);
  });
  test('each RPH keeps its own append-only review records', () => {
    const h = okRes(call('review.history', { from: U.addDays(U.today(), -1), to: U.today(), teacherId: tid }, tokens.kp)).rows;
    eq(h.filter((v) => v.action === 'APPROVED').length, 10);
    eq(h.filter((v) => v.action === 'REVISION_REQUIRED').length, 2);
    eq(h.filter((v) => v.action === 'UNDER_REVIEW').length, 12);
  });
  test('approved ones cannot be decided again; queue row now shows the result', () => {
    const res = okRes(call('review.decideWeek', { approveIds: [week.rows[5].rphId] }, tokens.kp));
    eq(res.approved.length, 0); eq(res.failed.length, 1);
    const g = okRes(call('review.weekQueue', { status: 'APPROVED' }, tokens.kp)).rows.find((x) => x.teacherId === tid);
    eq(g.count, 10);
  });
  test('the whole week prints as one document', () => {
    const h = okRes(call('rph.dayHtml', { teacherId: tid, from: PW.from, to: PW.to }, tokens.kp)).html;
    ok(h.includes('Mingguan') && h.includes('12 kelas') && h.includes('Topik 11') && h.includes('Khamis'));
    errRes(call('rph.dayHtml', { teacherId: tid, from: PW.from, to: U.addDays(PW.from, 9) }, tokens.kp), 'VALIDATION');
    errRes(call('rph.dayHtml', { teacherId: tid, from: PW.from, to: PW.to }, tokens.guru2), 'FORBIDDEN');
  });
});
