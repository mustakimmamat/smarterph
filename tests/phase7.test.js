/** Phase 7 – weekly RPH workflow: generate a week from the timetable, bulk submit, withdraw, edit, delete; simplified template. */
'use strict';
const { suite, test, eq, ok, okRes, errRes } = require('./harness');
const { setupSchool } = require('./fixtures');

const env = setupSchool();
const { call, tokens, ids, ctx } = env;
const U = ctx.Utils;
const W = U.weekRange(U.today(), 0); // this week, Sunday–Saturday
const full = { topic: 'Gerakan Linear', contentStandard: '2.1', learningStandard: '2.1.1', objectives: 'O', successCriteria: 'K', activities: 'A' };
const sessions = [0, 1, 2, 3, 4].map((d) => okRes(call('timetable.saveSession', { dayOfWeek: d, startTime: '07:30', endTime: '08:30', subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId }, tokens.guru1)));
let rows = [];
const list = () => okRes(call('rph.list', { from: W.from, to: W.to }, tokens.guru1)).rows;
const byId = (id) => list().find((r) => r.rphId === id);

suite('Phase 7 · Generate a week of RPH from the timetable', () => {
  test('one RPH per timetable session, Sunday–Thursday', () => {
    eq(sessions.length, 5);
    const r = okRes(call('rph.generate', { from: W.from, to: W.to }, tokens.guru1));
    eq(r.created, 5); eq(r.teachingDays, 5);
    rows = list();
    eq(rows.length, 5);
    eq(rows.map((x) => x.day).join(','), 'Ahad,Isnin,Selasa,Rabu,Khamis');
    ok(rows.every((x) => x.status === 'PENDING' && x.canDelete && x.canSubmit && !x.canWithdraw));
  });
  test('generated RPH can be edited and deleted', () => {
    okRes(call('rph.save', { rphId: rows[4].rphId, data: { topic: 'Ubah' } }, tokens.guru1));
    okRes(call('rph.delete', { rphId: rows[4].rphId }, tokens.guru1));
    eq(list().filter((x) => x.rphId).length, 4);
    eq(okRes(call('rph.generate', { from: W.from, to: W.to }, tokens.guru1)).created, 1, 'regenerated after delete');
    rows = list();
  });
});

suite('Phase 7 · Weekly (bulk) submission', () => {
  test('dry run lists what is ready and what is incomplete, writes nothing', () => {
    rows.slice(0, 4).forEach((r) => okRes(call('rph.save', { rphId: r.rphId, data: full }, tokens.guru1)));
    okRes(call('rph.save', { rphId: rows[4].rphId, data: { topic: 'Separuh siap' } }, tokens.guru1));
    const d = okRes(call('rph.submitMany', { from: W.from, to: W.to, dryRun: true }, tokens.guru1));
    eq(d.ready.length, 4); eq(d.skipped.length, 1); eq(d.notGenerated, 0);
    ok(d.skipped[0].missing.includes('Standard Kandungan'));
    ok(list().every((x) => x.status === 'DRAFT'), 'nothing submitted on dry run');
  });
  test('assessment is no longer required to submit', () => {
    ok(!okRes(call('rph.get', { rphId: rows[0].rphId }, tokens.guru1)).missingRequired.length);
  });
  test('submit the whole week at once: complete ones sent, incomplete reported', () => {
    const before = okRes(call('notifications.list', {}, tokens.kp)).rows.length;
    const r = okRes(call('rph.submitMany', { from: W.from, to: W.to }, tokens.guru1));
    eq(r.submitted.length, 4); eq(r.skipped.length, 1);
    ok(r.skipped[0].reason.includes('belum lengkap'));
    const st = list();
    eq(st.filter((x) => x.status === 'SUBMITTED').length, 4);
    const notes = okRes(call('notifications.list', {}, tokens.kp)).rows;
    eq(notes.length - before, 1, 'one notification for the batch');
    ok(notes.some((n) => n.title.startsWith('4 RPH')));
    eq(okRes(call('review.queue', {}, tokens.kp)).rows.length, 4);
  });
  test('submitting again does not duplicate', () => {
    const r = okRes(call('rph.submitMany', { from: W.from, to: W.to }, tokens.guru1));
    eq(r.submitted.length, 0);
  });
  test('selected RPH can be submitted by id; other teachers cannot', () => {
    okRes(call('rph.save', { rphId: rows[4].rphId, data: full }, tokens.guru1));
    const bad = okRes(call('rph.submitMany', { rphIds: [rows[4].rphId] }, tokens.guru2));
    eq(bad.submitted.length, 0); eq(bad.skipped.length, 1);
    eq(okRes(call('rph.submitMany', { rphIds: [rows[4].rphId] }, tokens.guru1)).submitted.length, 1);
  });
  test('range limit enforced', () => {
    errRes(call('rph.submitMany', { from: W.from, to: U.addDays(W.from, 60) }, tokens.guru1), 'VALIDATION');
  });
});

suite('Phase 7 · Withdraw, edit and delete submitted RPH', () => {
  test('teacher withdraws a submitted RPH → draft, editable, history kept', () => {
    ok(byId(rows[0].rphId).canWithdraw);
    okRes(call('rph.withdraw', { rphId: rows[0].rphId }, tokens.guru1));
    const g = okRes(call('rph.get', { rphId: rows[0].rphId }, tokens.guru1));
    eq(g.status, 'DRAFT'); ok(g.permissions.canEdit && g.permissions.canDelete);
    eq(g.reviews[0].action, 'WITHDRAWN');
    okRes(call('rph.save', { rphId: rows[0].rphId, data: { topic: 'Disunting selepas tarik balik' } }, tokens.guru1));
    eq(okRes(call('rph.submit', { rphId: rows[0].rphId }, tokens.guru1)).status, 'SUBMITTED');
  });
  test('cannot withdraw once the reviewer has started', () => {
    okRes(call('review.start', { rphId: rows[1].rphId }, tokens.kp));
    errRes(call('rph.withdraw', { rphId: rows[1].rphId }, tokens.guru1), 'INVALID_STATE');
    ok(!byId(rows[1].rphId).canWithdraw);
  });
  test('other teachers cannot withdraw', () => {
    errRes(call('rph.withdraw', { rphId: rows[2].rphId }, tokens.guru2), 'FORBIDDEN');
  });
  test('bulk withdraw + bulk delete; review history rows are never deleted', () => {
    const w = okRes(call('rph.withdraw', { rphIds: [rows[2].rphId, rows[3].rphId, rows[1].rphId] }, tokens.guru1));
    eq(w.withdrawn.length, 2); eq(w.skipped.length, 1);
    const histBefore = ctx.DB.all('RPH_REVIEWS', (v) => v.rphId === rows[2].rphId).length;
    const d = okRes(call('rph.deleteMany', { rphIds: [rows[2].rphId, rows[3].rphId, rows[4].rphId] }, tokens.guru1));
    eq(d.deleted.length, 2); eq(d.skipped.length, 1, 'still-submitted RPH not deleted');
    ok(!ctx.DB.get('RPH_RECORDS', rows[2].rphId));
    eq(ctx.DB.all('RPH_REVIEWS', (v) => v.rphId === rows[2].rphId).length, histBefore);
    okRes(call('review.history', {}, tokens.kp));
  });
  test('RPH a reviewer has acted on cannot be deleted', () => {
    okRes(call('review.return', { rphId: rows[1].rphId, comments: 'Perbaiki objektif' }, tokens.kp));
    const g = okRes(call('rph.get', { rphId: rows[1].rphId }, tokens.guru1));
    eq(g.status, 'REVISION_REQUIRED'); ok(!g.permissions.canDelete);
    errRes(call('rph.delete', { rphId: rows[1].rphId }, tokens.guru1), 'NOT_DELETABLE');
  });
});

suite('Phase 7 · Template without "Elemen, Bahan & Pentaksiran"', () => {
  test('retired fields are not saved, printed or required', () => {
    okRes(call('rph.save', { rphId: rows[1].rphId, data: { pak21: 'X', topic: 'Baharu' } }, tokens.guru1));
    ok(!ctx.DB.get('RPH_RECORDS', rows[1].rphId).pak21, 'pak21 not stored');
    const h = okRes(call('rph.printHtml', { rphId: rows[1].rphId }, tokens.guru1)).html;
    ok(!h.includes('Elemen') && !h.includes('Pentaksiran') && h.includes('Aktiviti PdP'));
    okRes(call('settings.save', { values: { 'rph.requiredFields': 'topic,objectives,assessment,pak21' } }, tokens.admin));
    ok(!okRes(call('auth.session', {}, tokens.guru1)).settings.requiredFields.includes('assessment'));
    const g = okRes(call('rph.get', { rphId: rows[1].rphId }, tokens.guru1));
    ok(!g.missingRequired.some((m) => /Pentaksiran|PAK21/.test(m)));
  });
});

suite('Phase 7 · Generate for earlier weeks/months (late teachers)', () => {
  const env2 = setupSchool();
  const c2 = env2.call, t2 = env2.tokens, i2 = env2.ids, U2 = env2.ctx.Utils;
  const today = U2.today();
  const thisWeek = U2.weekRange(today, 0);
  const lastMonthStart = U2.addDays(U2.monthRange(today).from, -1).slice(0, 8) + '01';
  const lastMonth = U2.monthRange(lastMonthStart);
  test('empty timetable → clear reason instead of silent 0', () => {
    const r = okRes(c2('rph.generate', { from: thisWeek.from, to: thisWeek.to }, t2.guru1));
    eq(r.created, 0); ok(r.reason && r.reason.includes('Jadual waktu anda masih kosong'));
  });
  test('timetable uploaded today still generates this week, last week and last month', () => {
    okRes(c2('timetable.saveExtracted', { effectiveFrom: today, sessions: [0, 1, 2, 3, 4].map((d) => ({ dayOfWeek: d, startTime: '08:00', endTime: '09:00', subjectId: i2.sFizik.subjectId, classId: i2.c4a.classId })) }, t2.guru1));
    eq(okRes(c2('rph.generate', { from: thisWeek.from, to: thisWeek.to }, t2.guru1)).created, 5);
    eq(okRes(c2('rph.generate', { from: U2.addDays(thisWeek.from, -7), to: U2.addDays(thisWeek.to, -7) }, t2.guru1)).created, 5);
    const m = okRes(c2('rph.generate', { from: lastMonth.from, to: lastMonth.to }, t2.guru1));
    ok(m.created >= 15, 'a month of RPH for last month (' + m.created + ')');
    const late = okRes(c2('rph.list', { from: lastMonth.from, to: lastMonth.to }, t2.guru1)).rows;
    ok(late.every((r) => r.rphId && r.missing), 'past RPH are flagged late but can be filled');
  });
  test('late RPH can be filled and submitted as a week', () => {
    const w = { from: U2.addDays(thisWeek.from, -7), to: U2.addDays(thisWeek.to, -7) };
    okRes(c2('rph.list', w, t2.guru1)).rows.forEach((r) => okRes(c2('rph.save', { rphId: r.rphId, data: full }, t2.guru1)));
    eq(okRes(c2('rph.submitMany', w, t2.guru1)).submitted.length, 5);
  });
  test('a replacement timetable applies only from its start date', () => {
    const nextWeek = { from: U2.addDays(thisWeek.from, 7), to: U2.addDays(thisWeek.to, 7) };
    okRes(c2('timetable.saveExtracted', { effectiveFrom: nextWeek.from, sessions: [{ dayOfWeek: 1, startTime: '10:00', endTime: '11:00', subjectId: i2.sFizik.subjectId, classId: i2.c4b.classId }] }, t2.guru1));
    eq(okRes(c2('rph.generate', nextWeek, t2.guru1)).created, 1, 'new timetable next week');
    const tid = okRes(c2('auth.session', {}, t2.guru1)).user.teacherId;
    eq(env2.ctx.Compliance.slotsForTeacher(tid, U2.addDays(thisWeek.from, -7), U2.addDays(thisWeek.to, -7)).length, 5, 'old timetable still used for earlier weeks');
  });
});

suite('Phase 7 · Google Sheets grid limits & text values', () => {
  test('more than 1000 rows and more than 26 columns are written safely; times stay text', () => {
    const DB = env.ctx.DB, Uz = env.ctx.Utils;
    const tid = okRes(call('auth.session', {}, tokens.guru1)).user.teacherId;
    DB.withLock(() => {
      const list = [];
      for (let i = 0; i < 1200; i++) list.push({ teacherId: tid, date: Uz.addDays('2025-01-05', i % 300), startTime: '07:30', endTime: '08:30', subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId, status: 'PENDING', slotKey: 'x' + i, topic: '0123' });
      DB.insertMany('RPH_RECORDS', list);
    });
    DB.reset();
    const rowsBack = DB.all('RPH_RECORDS', (r) => String(r.slotKey).startsWith('x'));
    eq(rowsBack.length, 1200);
    ok(rowsBack.every((r) => r.startTime === '07:30' && r.endTime === '08:30' && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.topic === '0123'), 'values kept as text');
    DB.withLock(() => DB.removeMany('RPH_RECORDS', rowsBack.map((r) => r.rphId)));
  });
});
