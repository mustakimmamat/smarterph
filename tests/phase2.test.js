/** Phase 2 – teacher module: timetable, calendar, expected-RPH calculation, scheduling, RPH editor. */
'use strict';
const { suite, test, eq, ok, okRes, errRes } = require('./harness');
const { setupSchool } = require('./fixtures');

const env = setupSchool();
const { call, tokens, ids, ctx } = env;
const U = ctx.Utils;
const today = U.today();
// A fully past week (2 weeks ago), week starts Sunday (Terengganu: Ahad–Khamis)
const W = U.weekRange(U.addDays(today, -14), 0);
const SUN = W.from, MON = U.addDays(W.from, 1), TUE = U.addDays(W.from, 2), WED = U.addDays(W.from, 3), FRI = U.addDays(W.from, 5);
let rphA, rphPendingWed;

suite('Phase 2 · Timetable management', () => {
  test('teacher adds manual sessions', () => {
    okRes(call('timetable.saveSession', { dayOfWeek: 0, startTime: '07:30', endTime: '08:30', subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId }, tokens.guru1));
    okRes(call('timetable.saveSession', { dayOfWeek: 1, startTime: '08:00', endTime: '09:00', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId }, tokens.guru1));
    const d = okRes(call('timetable.saveSession', { dayOfWeek: 'Rabu', startTime: '10.20', endTime: '11:20', subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId }, tokens.guru1));
    eq(d.sessions.length, 3);
    eq(d.sessions[2].day, 'Rabu');
    eq(d.sessions[2].startTime, '10:20');
  });
  test('overlapping session rejected', () => {
    errRes(call('timetable.saveSession', { dayOfWeek: 0, startTime: '08:00', endTime: '09:00', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId }, tokens.guru1), 'CONFLICT');
  });
  test('invalid time / end before start rejected', () => {
    errRes(call('timetable.saveSession', { dayOfWeek: 2, startTime: '25:00', endTime: '26:00', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId }, tokens.guru1), 'VALIDATION');
    errRes(call('timetable.saveSession', { dayOfWeek: 2, startTime: '09:00', endTime: '08:00', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId }, tokens.guru1), 'VALIDATION');
  });
  test("teacher cannot edit another teacher's timetable; admin can", () => {
    errRes(call('timetable.saveSession', { teacherId: env.users.guru2.teacherId || 'x', dayOfWeek: 2, startTime: '09:00', endTime: '10:00', subjectId: ids.sBM.subjectId, classId: ids.c4b.classId }, tokens.guru1));
    const g2 = okRes(call('users.teacherOptions', {}, tokens.admin)).find(t => t.name === 'Cikgu Badrul');
    const d = okRes(call('timetable.saveSession', { teacherId: g2.teacherId, dayOfWeek: 2, startTime: '09:00', endTime: '10:00', subjectId: ids.sBM.subjectId, classId: ids.c4b.classId }, tokens.admin));
    eq(d.sessions.length, 1);
    const n = okRes(call('notifications.list', {}, tokens.guru2));
    ok(n.rows.some(x => x.type === 'TIMETABLE'), 'teacher notified of timetable change');
  });
  test('CSV upload (list format) parses and matches master data, nothing saved yet', () => {
    const csv = 'Hari,Masa Mula,Masa Tamat,Subjek,Kelas\nIsnin,7:30,8:30,Bahasa Melayu,4 Ibnu Sina\nSelasa,10.20,11.20,BM,4 Al-Biruni\nRabu,08:00,09:00,Sejarah,5 Unknown\n';
    const d = okRes(call('timetable.upload', { file: { name: 'jadual.csv', mimeType: 'text/csv', base64: Buffer.from(csv).toString('base64') } }, tokens.guru2));
    eq(d.format, 'LIST'); eq(d.rows.length, 3);
    eq(d.rows[0].subjectId, ids.sBM.subjectId); eq(d.rows[0].classId, ids.c4b.classId); eq(d.rows[0].startTime, '07:30');
    eq(d.rows[1].subjectId, ids.sBM.subjectId, 'matched by code');
    ok(d.rows[2].warnings.length === 2, 'unknown subject & class flagged for verification');
    ok(d.fileId, 'file stored in Drive');
    eq(okRes(call('timetable.get', {}, tokens.guru2)).sessions.length, 1, 'not saved before verification');
  });
  test('CSV upload (grid format) merges double periods', () => {
    const csv = 'Hari,07:30-08:00,08:00-08:30,08:30-09:00\nIsnin,BM 4 Ibnu Sina,BM 4 Ibnu Sina,\nKhamis,,Bahasa Melayu / 4 Al-Biruni,REHAT\n';
    const d = okRes(call('timetable.upload', { file: { name: 'grid.csv', mimeType: 'text/csv', base64: Buffer.from(csv).toString('base64') } }, tokens.guru2));
    eq(d.format, 'GRID'); eq(d.rows.length, 2);
    eq([d.rows[0].startTime, d.rows[0].endTime], ['07:30', '08:30']);
    eq(d.rows[1].classId, ids.c4a.classId);
  });
  test('verified sessions saved as new timetable; previous archived', () => {
    const r = okRes(call('timetable.saveExtracted', { sourceType: 'CSV', effectiveFrom: U.addDays(today, -60), sessions: [
      { dayOfWeek: 1, startTime: '07:30', endTime: '08:30', subjectId: ids.sBM.subjectId, classId: ids.c4b.classId },
      { dayOfWeek: 4, startTime: '08:00', endTime: '08:30', subjectId: ids.sBM.subjectId, classId: ids.c4a.classId }] }, tokens.guru2));
    eq(r.added, 2);
    const d = okRes(call('timetable.get', {}, tokens.guru2));
    eq(d.sessions.length, 2); eq(d.history.length, 2);
    ok(d.history.some(h => h.status === 'ARCHIVED'));
  });
  test('saveExtracted rejects overlapping rows', () => {
    errRes(call('timetable.saveExtracted', { sessions: [
      { dayOfWeek: 1, startTime: '07:30', endTime: '08:30', subjectId: ids.sBM.subjectId, classId: ids.c4b.classId },
      { dayOfWeek: 1, startTime: '08:00', endTime: '09:00', subjectId: ids.sBM.subjectId, classId: ids.c4a.classId }] }, tokens.guru2), 'CONFLICT');
  });
});

suite('Phase 2 · School calendar & expected RPH', () => {
  test('teacher cannot manage calendar', () => {
    errRes(call('calendar.save', { title: 'X', startDate: MON, category: 'PUBLIC_HOLIDAY' }, tokens.guru1), 'FORBIDDEN');
  });
  test('PK adds a public holiday (RPH not required by default)', () => {
    const e = okRes(call('calendar.save', { title: 'Cuti Umum Ujian', startDate: MON, endDate: MON, category: 'PUBLIC_HOLIDAY' }, tokens.pk));
    eq(e.rphRequired, false);
  });
  test('school activity keeps RPH required', () => {
    const e = okRes(call('calendar.save', { title: 'Hari Sukan', startDate: WED, category: 'SCHOOL_ACTIVITY' }, tokens.pk));
    eq(e.rphRequired, true);
  });
  test('invalid range rejected', () => {
    errRes(call('calendar.save', { title: 'X', startDate: WED, endDate: MON, category: 'NO_PDP' }, tokens.pk), 'VALIDATION');
  });
  test('teaching days exclude weekend (Fri/Sat) and no-RPH events', () => {
    const days = ctx.Calendar.teachingDays(W.from, W.to);
    ok(!days.includes(MON), 'holiday excluded');
    ok(!days.includes(FRI), 'Friday excluded (Terengganu weekend)');
    ok(days.includes(WED), 'school activity day still teaching');
    eq(days.length, 4);
  });
  test('expected RPH = actual sessions on teaching days (holiday excluded)', () => {
    const slots = ctx.Compliance.slotsForTeacher(env.users.guru1.teacherId || okRes(call('auth.session', {}, tokens.guru1)).user.teacherId, W.from, W.to);
    eq(slots.length, 2, 'Sun + Wed (Mon holiday)');
    ok(slots.every(s => s.due && s.missing), 'past slots without RPH are missing');
  });
  test('no-PdP day excludes sessions too', () => {
    const e = okRes(call('calendar.save', { title: 'Hari Tiada PdP', startDate: SUN, category: 'NO_PDP' }, tokens.pk));
    const tid = okRes(call('auth.session', {}, tokens.guru1)).user.teacherId;
    eq(ctx.Compliance.slotsForTeacher(tid, W.from, W.to).length, 1);
    okRes(call('calendar.remove', { eventId: e.eventId }, tokens.pk));
    eq(ctx.Compliance.slotsForTeacher(tid, W.from, W.to).length, 2);
  });
  test('teachers are notified of calendar changes', () => {
    ok(okRes(call('notifications.list', {}, tokens.guru1)).rows.some(n => n.type === 'CALENDAR'));
  });
});

suite('Phase 2 · Automatic RPH scheduling', () => {
  test('generates pending RPH for actual sessions only', () => {
    const r = okRes(call('rph.generate', { from: W.from, to: W.to }, tokens.guru1));
    eq(r.created, 2); eq(r.teachingDays, 4);
  });
  test('re-running never creates duplicates', () => {
    const r = okRes(call('rph.generate', { from: W.from, to: W.to }, tokens.guru1));
    eq(r.created, 0); eq(r.existing, 2);
  });
  test('range limit enforced', () => {
    errRes(call('rph.generate', { from: W.from, to: U.addDays(W.from, 200) }, tokens.guru1), 'VALIDATION');
  });
  test('teacher cannot generate for all teachers', () => {
    errRes(call('rph.generate', { allTeachers: true, from: W.from, to: W.to }, tokens.guru1), 'FORBIDDEN');
  });
  test('list shows pending slots with prefilled date/class/subject', () => {
    const l = okRes(call('rph.list', { from: W.from, to: W.to }, tokens.guru1));
    eq(l.rows.length, 2);
    ok(l.rows.every(r => r.status === 'PENDING' && r.subjectName === 'Fizik'));
    rphPendingWed = l.rows.find(r => r.date === WED).rphId;
    rphA = l.rows.find(r => r.date === SUN).rphId;
  });
});

suite('Phase 2 · RPH editor & workflow (teacher side)', () => {
  const full = { topic: 'Daya dan Gerakan', contentStandard: '2.1 Gerakan linear', learningStandard: '2.1.1 Mentafsir jenis gerakan linear', objectives: '1. Pada akhir PdP, murid dapat menerangkan gerakan linear.',
    successCriteria: '1. Murid boleh memberi contoh gerakan linear.', activities: 'Langkah 1: ...', assessment: 'Lembaran kerja' };
  test('save draft (PENDING → DRAFT) creates a version', () => {
    const r = okRes(call('rph.save', { rphId: rphA, data: { topic: 'Daya dan Gerakan' } }, tokens.guru1));
    eq(r.status, 'DRAFT'); ok(r.versionNo >= 1); ok(r.missingRequired.length > 0);
  });
  test('submit incomplete RPH is blocked with list of missing fields', () => {
    const e = errRes(call('rph.submit', { rphId: rphA }, tokens.guru1), 'INCOMPLETE');
    ok(e.details.missing.includes('Standard Kandungan'));
  });
  test('student numbers validated', () => {
    errRes(call('rph.save', { rphId: rphA, data: { studentsTotal: 30, studentsAchieved: 31 } }, tokens.guru1), 'VALIDATION');
    const r = okRes(call('rph.save', { rphId: rphA, data: { studentsTotal: 30, studentsAchieved: 25 } }, tokens.guru1));
    eq(okRes(call('rph.get', { rphId: r.rphId }, tokens.guru1)).studentsNotAchieved, 5);
  });
  test('complete RPH can be submitted', () => {
    okRes(call('rph.save', { rphId: rphA, data: full }, tokens.guru1));
    const s = okRes(call('rph.submit', { rphId: rphA }, tokens.guru1));
    eq(s.status, 'SUBMITTED');
  });
  test('duplicate submission prevented', () => {
    errRes(call('rph.submit', { rphId: rphA }, tokens.guru1), 'ALREADY_SUBMITTED');
  });
  test('submitted RPH is locked for editing and deletion', () => {
    errRes(call('rph.save', { rphId: rphA, data: { topic: 'Ubah' } }, tokens.guru1), 'NOT_EDITABLE');
    errRes(call('rph.delete', { rphId: rphA }, tokens.guru1), 'NOT_DELETABLE');
  });
  test('reviewer (KP Fizik) notified of submission', () => {
    ok(okRes(call('notifications.list', {}, tokens.kp)).rows.some(n => n.type === 'RPH_SUBMITTED'));
  });
  test('other teacher cannot read or modify the RPH', () => {
    errRes(call('rph.get', { rphId: rphA }, tokens.guru2), 'FORBIDDEN');
    errRes(call('rph.save', { rphId: rphPendingWed, data: { topic: 'x' } }, tokens.guru2), 'FORBIDDEN');
  });
  test('creating an RPH for an occupied slot is rejected', () => {
    errRes(call('rph.save', { data: { date: SUN, startTime: '07:30', endTime: '08:30', subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId, topic: 'x' } }, tokens.guru1), 'DUPLICATE');
  });
  test('ad-hoc RPH (replacement class) can be created', () => {
    const r = okRes(call('rph.save', { data: { date: TUE, startTime: '11:00', endTime: '12:00', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId, topic: 'Kelas ganti' } }, tokens.guru1));
    eq(r.status, 'DRAFT');
    okRes(call('rph.delete', { rphId: r.rphId }, tokens.guru1));
    errRes(call('rph.get', { rphId: r.rphId }, tokens.guru1), 'NOT_FOUND');
  });
  test('copy RPH content into another slot (copy to another class/day)', () => {
    const r = okRes(call('rph.duplicate', { sourceId: rphA, targetRphIds: [rphPendingWed] }, tokens.guru1));
    eq(r.updated, [rphPendingWed]);
    const t = okRes(call('rph.get', { rphId: rphPendingWed }, tokens.guru1));
    eq(t.topic, 'Daya dan Gerakan'); eq(t.status, 'DRAFT'); eq(t.reflection, '');
  });
  test('copy to new target creates a separate draft', () => {
    const r = okRes(call('rph.duplicate', { sourceId: rphA, newTargets: [{ date: TUE, startTime: '11:00', endTime: '12:00', classId: ids.c4b.classId }] }, tokens.guru1));
    eq(r.created.length, 1);
  });
  test('copy does not overwrite content unless asked', () => {
    const r = okRes(call('rph.duplicate', { sourceId: rphA, targetRphIds: [rphPendingWed] }, tokens.guru1));
    eq(r.skipped.length, 1);
  });
  test('version history kept and restorable', () => {
    okRes(call('rph.save', { rphId: rphPendingWed, data: { topic: 'Tajuk diubah' } }, tokens.guru1));
    const v = okRes(call('rph.versions', { rphId: rphPendingWed }, tokens.guru1));
    ok(v.length >= 2);
    const old = v.find(x => x.snapshot.topic === 'Daya dan Gerakan');
    okRes(call('rph.restoreVersion', { versionId: old.versionId }, tokens.guru1));
    eq(okRes(call('rph.get', { rphId: rphPendingWed }, tokens.guru1)).topic, 'Daya dan Gerakan');
  });
  test('reflection can be saved even after submission and is logged', () => {
    const r = okRes(call('rph.saveReflection', { rphId: rphA, reflection: '25 daripada 30 murid menguasai objektif.', studentsTotal: 30, studentsAchieved: 25, followUp: 'Latihan tambahan' }, tokens.guru1));
    eq(r.status, 'SUBMITTED');
    eq(ctx.DB.all('RPH_REFLECTIONS').length, 1);
  });
  test('list filters: status, subject, search, MISSING', () => {
    eq(okRes(call('rph.list', { from: W.from, to: W.to, status: 'SUBMITTED' }, tokens.guru1)).rows.length, 1);
    eq(okRes(call('rph.list', { from: W.from, to: W.to, q: 'daya' }, tokens.guru1)).rows.length, 3);
    eq(okRes(call('rph.list', { from: W.from, to: W.to, status: 'MISSING' }, tokens.guru1)).rows.length, 1, 'Wed draft is missing');
  });
  test('teacher dashboard reflects real records', () => {
    const d = okRes(call('dashboard.teacher', { date: W.from }, tokens.guru1));
    eq(d.summary.expected, 2); eq(d.summary.submitted, 1); eq(d.summary.missing, 1); eq(d.summary.compliance, 50);
    eq(d.weekByDay.length, 4);
  });
  test('teaching materials: link saved, invalid link rejected', () => {
    errRes(call('materials.save', { title: 'Video', link: 'javascript:alert(1)' }, tokens.guru1), 'VALIDATION');
    okRes(call('materials.save', { title: 'Video gerakan', link: 'https://youtube.com/x', rphId: rphA }, tokens.guru1));
    const f = okRes(call('materials.save', { title: 'Nota', file: { name: 'nota.pdf', mimeType: 'application/pdf', base64: Buffer.from('pdf').toString('base64') } }, tokens.guru1));
    ok(f.fileId);
    errRes(call('materials.save', { title: 'Virus', file: { name: 'x.exe', mimeType: 'application/octet-stream', base64: 'AA==' } }, tokens.guru1), 'VALIDATION');
    eq(okRes(call('materials.list', {}, tokens.guru1)).length, 2);
    eq(okRes(call('materials.download', { materialId: f.materialId }, tokens.guru1)).name, 'nota.pdf');
    errRes(call('materials.download', { materialId: f.materialId }, tokens.guru2), 'FORBIDDEN');
  });
});

module.exports = { env, W };
