/** Phase 8 – daily RPH page (all classes of one day), AI for the whole day, Super Admin who also teaches. */
'use strict';
const { suite, test, eq, ok, okRes, errRes } = require('./harness');
const { setupSchool } = require('./fixtures');

let nextResponse = null;
const env = setupSchool({ fetchHandler: (url, params) => (typeof nextResponse === 'function' ? nextResponse(url, params) : nextResponse) });
const { call, tokens, ids, ctx, state } = env;
const U = ctx.Utils;
const W = U.weekRange(U.today(), 0);
const SUN = W.from;
const gemini = (obj) => ({ code: 200, body: { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] }, finishReason: 'STOP' }], usageMetadata: { totalTokenCount: 900 } } });
const one = (k, topic) => ({ kelas: k, objectives: ['Pada akhir PdP, murid dapat ' + topic], successCriteria: ['Murid boleh ' + topic], setInduction: 'Video', activities: [{ langkah: 'A', masa: 30, aktiviti: 'x' }], closure: 'Rumusan', contentStandard: '1.' + k, learningStandard: '1.' + k + '.1' });

// three classes on Sunday
[['07:30', '08:30', ids.c4a], ['09:00', '10:00', ids.c4b], ['11:00', '12:00', ids.c4a]].forEach(([a, b, c]) =>
  okRes(call('timetable.saveSession', { dayOfWeek: 0, startTime: a, endTime: b, subjectId: ids.sFizik.subjectId, classId: c.classId }, tokens.guru1)));
let day;

suite('Phase 8 · Daily RPH page', () => {
  test('opening the day generates its RPH and returns all classes in time order', () => {
    day = okRes(call('rph.day', { date: SUN }, tokens.guru1));
    eq(day.rows.length, 3); eq(day.generated, 3); eq(day.day, 'Ahad');
    eq(day.rows.map((r) => r.startTime).join(','), '07:30,09:00,11:00');
    ok(day.rows.every((r) => r.permissions.canEdit && r.subjectName === 'Fizik'));
    eq(okRes(call('rph.day', { date: SUN }, tokens.guru1)).generated, 0, 'no duplicates on reopen');
  });
  test('day without classes explains why', () => {
    const d = okRes(call('rph.day', { date: U.addDays(SUN, 5) }, tokens.guru1)); // Friday
    eq(d.rows.length, 0); ok(d.reason.includes('Bukan hari persekolahan'));
    const m = okRes(call('rph.day', { date: U.addDays(SUN, 1) }, tokens.guru1)); // Monday, no classes
    ok(m.reason.includes('Tiada kelas'));
  });
  test('save all classes in one request', () => {
    const items = day.rows.map((r, i) => ({ rphId: r.rphId, data: { topic: 'Topik ' + i, objectives: 'O', contentStandard: 'SK', learningStandard: 'SP', successCriteria: 'K', activities: 'A' } }));
    const res = okRes(call('rph.saveMany', { items }, tokens.guru1));
    ok(res.results.every((x) => x.ok && x.status === 'DRAFT' && !x.missingRequired.length));
    eq(okRes(call('rph.day', { date: SUN }, tokens.guru1)).rows[2].topic, 'Topik 2');
  });
  test('other teachers cannot save into these RPH', () => {
    const res = okRes(call('rph.saveMany', { items: [{ rphId: day.rows[0].rphId, data: { topic: 'X' } }] }, tokens.guru2));
    ok(!res.results[0].ok);
    errRes(call('rph.day', { date: SUN }, tokens.admin), 'NO_TEACHER_PROFILE');
  });
  test('submit the day; afterwards only the reflection can be saved', () => {
    eq(okRes(call('rph.submitMany', { rphIds: day.rows.map((r) => r.rphId) }, tokens.guru1)).submitted.length, 3);
    const res = okRes(call('rph.saveMany', { items: [{ rphId: day.rows[0].rphId, data: { topic: 'Ubah', reflection: '25 murid menguasai.', studentsTotal: 30, studentsAchieved: 25 } }] }, tokens.guru1));
    ok(res.results[0].ok);
    const g = okRes(call('rph.get', { rphId: day.rows[0].rphId }, tokens.guru1));
    eq(g.topic, 'Topik 0', 'content locked'); eq(g.reflection, '25 murid menguasai.'); eq(g.studentsNotAchieved, 5);
  });
  test('one printable page for the whole day; reviewer may print a teacher in scope', () => {
    const h = okRes(call('rph.dayHtml', { date: SUN }, tokens.guru1)).html;
    ok(h.includes('3 kelas') && h.includes('Topik 0') && h.includes('Topik 2') && h.includes('4 Ibnu Sina'));
    const tid = okRes(call('auth.session', {}, tokens.guru1)).user.teacherId;
    ok(okRes(call('rph.dayHtml', { date: SUN, teacherId: tid }, tokens.kp)).html.includes('Topik 1'));
    errRes(call('rph.dayHtml', { date: SUN, teacherId: tid }, tokens.guru2), 'FORBIDDEN');
  });
});

suite('Phase 8 · AI for all classes of the day in one request', () => {
  test('needs a key; then one call returns an RPH per class', () => {
    const items = [{ key: 'a', subject: 'Fizik', className: '4 Al-Biruni', topic: 'Daya', duration: 60 }, { key: 'b', subject: 'Fizik', className: '4 Ibnu Sina', topic: 'Momentum', duration: 60 }, { key: 'c', subject: 'Fizik', className: '4 Al-Biruni', topic: 'Tekanan', duration: 60 }];
    errRes(call('ai.generateDay', { items }, tokens.guru1), 'AI_NOT_CONFIGURED');
    okRes(call('ai.saveConfig', { apiKey: 'AIzaSyD-EXAMPLE-KEY-1234567890' }, tokens.admin));
    const before = state.fetchLog.length;
    nextResponse = gemini({ rph: [one(1, 'daya'), one(2, 'momentum'), one(3, 'tekanan')] });
    const r = okRes(call('ai.generateDay', { items }, tokens.guru1));
    eq(state.fetchLog.length - before, 1, 'single request');
    eq(r.items.map((x) => x.key).join(','), 'a,b,c');
    ok(r.items[1].fields.objectives.includes('momentum') && r.items[2].fields.contentStandard === '1.3');
    const prompt = JSON.parse(state.fetchLog[state.fetchLog.length - 1].params.payload).contents[0].parts[0].text;
    ok(prompt.includes('Kelas 3') && prompt.includes('Momentum') && prompt.includes('TEPAT 3'));
  });
  test('matched by class number even if the order differs; a bad item does not fail the others', () => {
    nextResponse = gemini({ rph: [one(2, 'dua'), { kelas: 1, objectives: [] }] });
    const r = okRes(call('ai.generateDay', { items: [{ key: 'x', subject: 'Fizik', topic: 'A' }, { key: 'y', subject: 'Fizik', topic: 'B' }] }, tokens.guru1));
    ok(r.items[0].error, 'class 1 incomplete'); ok(r.items[1].fields.objectives.includes('dua'));
  });
  test('validation: topic required, max 8 classes', () => {
    errRes(call('ai.generateDay', { items: [{ subject: 'Fizik', topic: '' }] }, tokens.guru1), 'VALIDATION');
    errRes(call('ai.generateDay', { items: new Array(9).fill({ subject: 'F', topic: 'T' }) }, tokens.guru1), 'VALIDATION');
  });
});

suite('Phase 8 · Super Admin who also teaches', () => {
  let adminT, rphId;
  test('admin marked as teacher can generate and submit RPH', () => {
    const me = okRes(call('users.list', {}, tokens.admin));
    const u = (me.rows || me).find((x) => x.email === 'admin@sekolah.edu.my');
    okRes(call('users.save', Object.assign({}, u, { isTeacher: true, departmentId: ids.depSains.departmentId }), tokens.admin));
    adminT = env.login('admin@sekolah.edu.my', 'Admin1234');
    okRes(call('timetable.saveSession', { dayOfWeek: 0, startTime: '13:00', endTime: '14:00', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId }, adminT));
    const d = okRes(call('rph.day', { date: SUN }, adminT));
    eq(d.rows.length, 1); rphId = d.rows[0].rphId;
    okRes(call('rph.save', { rphId, data: { topic: 'T', contentStandard: 'SK', learningStandard: 'SP', objectives: 'O', successCriteria: 'K', activities: 'A' } }, adminT));
    okRes(call('rph.submit', { rphId }, adminT));
  });
  test("the admin's RPH appears in the management tab (marked as own) and on the dashboard", () => {
    const q = okRes(call('review.queue', {}, adminT)).rows.find((r) => r.rphId === rphId);
    ok(q && q.isOwn);
    errRes(call('review.approve', { rphId }, adminT), 'FORBIDDEN');
    const dash = okRes(call('dashboard.management', { period: 'week', date: SUN }, adminT));
    ok(dash.teachers.some((t) => t.name === 'Pentadbir Sistem' && t.expected === 1 && t.submitted === 1));
  });
  test('other reviewers (PK) see it, are notified and can approve it', () => {
    ok(okRes(call('review.queue', {}, tokens.pk)).rows.some((r) => r.rphId === rphId && !r.isOwn));
    ok(okRes(call('notifications.list', {}, tokens.pk)).rows.some((n) => n.message.includes('Pentadbir Sistem')));
    okRes(call('review.approve', { rphId }, tokens.pk));
    eq(okRes(call('rph.get', { rphId }, adminT)).status, 'APPROVED');
  });
});
