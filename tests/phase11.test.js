/** Phase 11 – school week numbers (Minggu 1 … N) and RPT upload → automatic Standard Kandungan / Pembelajaran. */
'use strict';
const { suite, test, eq, ok, okRes, errRes } = require('./harness');
const { setupSchool } = require('./fixtures');

let nextAi = null;
const gemini = (obj) => ({ code: 200, body: { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } } });
const env = setupSchool({ fetchHandler: (url, params) => (typeof nextAi === 'function' ? nextAi(url, params) : nextAi) });
const { call, tokens, ids, ctx } = env;
const U = ctx.Utils;
const PW = U.weekRange(U.addDays(U.today(), -7), 0);          // last week (Sun–Sat)
const W1 = U.addDays(PW.from, -28);                              // week 1 starts 4 weeks earlier
const YEAR = PW.from.slice(0, 4);
const file = (name, mimeType, text) => ({ name, mimeType, base64: Buffer.from(text).toString('base64') });

suite('Phase 11 · Automatic schema upgrade on an existing deployment', () => {
  test('missing new sheets (RPT_DOCUMENTS / RPT_ENTRIES) are created on the first request', () => {
    const ss = env.ss;
    ss.sheets = ss.sheets.filter((x) => !/^RPT_/.test(x.name));
    env.state.props.delete('SCHEMA_SIG'); env.state.cache.delete('SCHEMA_SIG');
    const before = ctx.DB.count('USERS');
    okRes(call('rpt.list', {}, tokens.guru1));
    ok(ss.getSheetByName('RPT_DOCUMENTS') && ss.getSheetByName('RPT_ENTRIES'), 'sheets created');
    eq(ctx.DB.count('USERS'), before, 'data untouched');
  });
});

suite('Phase 11 · School week numbers', () => {
  test('not configured → no week numbers', () => {
    const w = okRes(call('academic.weeks', {}, tokens.guru1));
    eq(w.configured, false); eq(w.weeks.length, 0);
  });
  test('validates the settings', () => {
    errRes(call('settings.save', { values: { 'academic.week1Start': '31/12/2026' } }, tokens.admin), 'VALIDATION');
    errRes(call('settings.save', { values: { 'academic.totalWeeks': 0 } }, tokens.admin), 'VALIDATION');
  });
  test('weeks are numbered from week 1; school-holiday weeks are skipped; numbering stops at the total', () => {
    okRes(call('settings.save', { values: { 'academic.week1Start': W1, 'academic.totalWeeks': 6 } }, tokens.admin));
    // week 2 (W1+7 … W1+13) is a full school holiday
    okRes(call('calendar.save', { title: 'Cuti Penggal 1', startDate: U.addDays(W1, 7), endDate: U.addDays(W1, 13), category: 'SCHOOL_HOLIDAY' }, tokens.pk));
    const w = okRes(call('academic.weeks', {}, tokens.guru1));
    eq(w.configured, true);
    eq(w.weeks[0].no, 1); eq(w.weeks[0].from, W1);
    eq(w.weeks[1].no, null); eq(w.weeks[1].holiday, true); eq(w.weeks[1].label, 'Cuti Penggal 1');
    eq(w.weeks[2].no, 2);
    eq(w.weeks.filter((x) => x.no).length, 6, 'stops at totalWeeks');
    eq(ctx.Weeks.no(PW.from), 4, 'last week is Minggu 4');
    eq(ctx.Weeks.no(U.addDays(W1, -1)), null, 'before week 1');
    eq(ctx.Weeks.range(4).from, PW.from);
  });
  test('a public holiday does not remove a week', () => {
    okRes(call('calendar.save', { title: 'Cuti Umum', startDate: U.addDays(W1, 15), endDate: U.addDays(W1, 15), category: 'PUBLIC_HOLIDAY' }, tokens.pk));
    eq(ctx.Weeks.no(PW.from), 4);
  });
  test('RPH list, editor data and print show the week', () => {
    okRes(call('timetable.saveSession', { dayOfWeek: 1, startTime: '07:30', endTime: '08:30', subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId }, tokens.guru1));
    const rows = okRes(call('rph.list', { from: PW.from, to: PW.to }, tokens.guru1)).rows;
    ok(rows.length && rows.every((r) => r.week === 4));
    okRes(call('rph.generate', { from: PW.from, to: PW.to }, tokens.guru1));
    const r = okRes(call('rph.list', { from: PW.from, to: PW.to }, tokens.guru1)).rows[0];
    eq(okRes(call('rph.get', { rphId: r.rphId }, tokens.guru1)).week, 4);
    ok(okRes(call('rph.printHtml', { rphIds: [r.rphId] }, tokens.guru1)).html.includes('Minggu 4'));
  });
});

suite('Phase 11 · RPT → Standard Kandungan & Standard Pembelajaran', () => {
  const csv = [
    'RPT FIZIK TINGKATAN 4 ' + YEAR,
    'Minggu,Tema,Tajuk,Standard Kandungan,Standard Pembelajaran',
    '1-2,Daya,1.0 Pengukuran,1.1 Kuantiti Fizik,1.1.1 Menerangkan kuantiti fizik',
    ',,,,1.1.2 Menerangkan unit SI',
    '3,Daya,2.0 Daya dan Gerakan,2.1 Gerakan Linear,2.1.1 Mentakrifkan jarak dan sesaran',
    '4,Daya,2.0 Daya dan Gerakan,2.2 Graf Gerakan Linear,2.2.1 Mentafsir graf sesaran-masa',
    ',,,,2.2.2 Mentafsir graf halaju-masa',
    'CUTI,,,,'
  ].join('\n');
  let up, rptId, rphId;

  test('CSV upload is parsed into week rows (ranges, merged rows) without saving', () => {
    up = okRes(call('rpt.upload', { subjectId: ids.sFizik.subjectId, form: 4, file: file('rpt.csv', 'text/csv', csv) }, tokens.guru1));
    eq(up.sourceType, 'CSV'); eq(up.aiUsed, false); eq(up.entries.length, 3);
    eq([up.entries[0].weekFrom, up.entries[0].weekTo], [1, 2]);
    eq(up.entries[0].learningStandard, '1.1.1 Menerangkan kuantiti fizik\n1.1.2 Menerangkan unit SI');
    eq(up.entries[2].contentStandard, '2.2 Graf Gerakan Linear');
    eq(ctx.DB.count('RPT_DOCUMENTS'), 0, 'nothing saved before verification');
  });
  test('unrecognised columns and unsupported files are refused', () => {
    errRes(call('rpt.upload', { subjectId: ids.sFizik.subjectId, form: 4, file: file('x.csv', 'text/csv', 'a,b\n1,2') }, tokens.guru1), 'PARSE_FAILED');
    errRes(call('rpt.upload', { file: file('x.exe', 'application/octet-stream', 'MZ') }, tokens.guru1), 'VALIDATION');
  });
  test('saving validates input', () => {
    errRes(call('rpt.save', { subjectId: ids.sFizik.subjectId, form: 9, year: YEAR, entries: up.entries }, tokens.guru1), 'VALIDATION');
    errRes(call('rpt.save', { subjectId: ids.sFizik.subjectId, form: 4, year: YEAR, entries: [{ weekFrom: 'x', contentStandard: 'a' }] }, tokens.guru1), 'VALIDATION');
    errRes(call('rpt.save', { subjectId: ids.sFizik.subjectId, form: 4, year: YEAR, entries: [] }, tokens.guru1), 'VALIDATION');
  });
  test('saving the verified rows (with teacher edits) fills EMPTY SK/SP/Tajuk of existing RPH for that week', () => {
    rphId = okRes(call('rph.list', { from: PW.from, to: PW.to }, tokens.guru1)).rows[0].rphId;
    const entries = up.entries.map((e) => Object.assign({}, e));
    entries[2].learningStandard += '\n2.2.3 (disunting guru)';
    const saved = okRes(call('rpt.save', { subjectId: ids.sFizik.subjectId, form: 4, year: YEAR, fileId: up.fileId, fileName: up.fileName, sourceType: up.sourceType, entries }, tokens.guru1));
    rptId = saved.rptId;
    eq(saved.entries.length, 3); eq(saved.applied, 1);
    const r = okRes(call('rph.get', { rphId }, tokens.guru1));
    eq(r.contentStandard, '2.2 Graf Gerakan Linear');
    ok(r.learningStandard.includes('2.2.2 Mentafsir graf halaju-masa') && r.learningStandard.includes('(disunting guru)'));
    eq(r.topic, '2.0 Daya dan Gerakan');
    eq(r.rpt.week, 4); eq(r.rpt.shared, false);
  });
  test('the teacher can edit the filled values and they are never overwritten', () => {
    okRes(call('rph.save', { rphId, data: { contentStandard: 'SK saya sendiri', learningStandard: '' } }, tokens.guru1));
    okRes(call('rpt.save', { rptId, subjectId: ids.sFizik.subjectId, form: 4, year: YEAR, entries: up.entries }, tokens.guru1));
    const r = okRes(call('rph.get', { rphId }, tokens.guru1));
    eq(r.contentStandard, 'SK saya sendiri', 'teacher text kept');
    ok(r.learningStandard.startsWith('2.2.1'), 'empty field filled again');
    eq(ctx.DB.count('RPT_DOCUMENTS'), 1, 'same subject/form/year updates the same RPT');
  });
  test('newly generated RPH are filled automatically; other forms are not', () => {
    const c5 = okRes(call('master.save', { table: 'CLASSES', data: { name: '5 Al-Khawarizmi', form: 5, studentCount: 25 } }, tokens.admin));
    okRes(call('timetable.saveSession', { dayOfWeek: 2, startTime: '07:30', endTime: '08:30', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId }, tokens.guru1));
    okRes(call('timetable.saveSession', { dayOfWeek: 3, startTime: '07:30', endTime: '08:30', subjectId: ids.sFizik.subjectId, classId: c5.classId }, tokens.guru1));
    const g = okRes(call('rph.generate', { from: PW.from, to: PW.to }, tokens.guru1));
    eq(g.created, 2); eq(g.fromRpt, 1);
    const rows = okRes(call('rph.list', { from: PW.from, to: PW.to }, tokens.guru1)).rows;
    const r4 = ctx.DB.get('RPH_RECORDS', rows.find((x) => x.classId === ids.c4b.classId).rphId);
    const r5 = ctx.DB.get('RPH_RECORDS', rows.find((x) => x.classId === c5.classId).rphId);
    eq(r4.contentStandard, '2.2 Graf Gerakan Linear'); ok(!r5.contentStandard, 'form 5 untouched');
  });
  test('suggestion for any lesson (also for a new RPH)', () => {
    const s = okRes(call('rpt.suggest', { subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId, date: U.addDays(W1, 1) }, tokens.guru1));
    eq(s.week, 1); eq(s.entry.contentStandard, '1.1 Kuantiti Fizik');
    const hol = okRes(call('rpt.suggest', { subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId, date: U.addDays(W1, 8) }, tokens.guru1));
    eq(hol.entry, null); eq(hol.holiday, true);
  });
  test('a colleague teaching the same subject uses the shared RPT; only the owner can change it', () => {
    okRes(call('timetable.saveSession', { dayOfWeek: 4, startTime: '10:00', endTime: '11:00', subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId }, tokens.kp));
    const s = okRes(call('rpt.suggest', { subjectId: ids.sFizik.subjectId, classId: ids.c4b.classId, date: PW.from }, tokens.kp));
    eq(s.shared, true); eq(s.ownerName, 'Cikgu Aminah'); eq(s.entry.contentStandard, '2.2 Graf Gerakan Linear');
    const l = okRes(call('rpt.list', {}, tokens.kp));
    eq(l.mine.length, 0); eq(l.shared.length, 1);
    eq(okRes(call('rpt.get', { rptId }, tokens.kp)).isOwner, false);
    errRes(call('rpt.remove', { rptId }, tokens.kp), 'FORBIDDEN');
    errRes(call('rpt.save', { rptId, subjectId: ids.sFizik.subjectId, form: 4, year: YEAR, entries: up.entries }, tokens.kp), 'FORBIDDEN');
  });
  test('PDF / image RPT is read by AI (needs rph.ai), rows go to verification', () => {
    nextAi = (url, params) => {
      const p = JSON.parse(params.payload);
      ok(p.contents[0].parts.some((x) => x.inline_data && x.inline_data.mime_type === 'application/pdf'), 'file sent inline');
      return gemini({ entries: [{ mingguMula: 5, mingguAkhir: 6, tema: 'Daya', tajuk: '3.0 Kegravitian', standardKandungan: '3.1 Hukum Kegravitian Semesta Newton', standardPembelajaran: '3.1.1 Menerangkan hukum\n3.1.2 Menyelesaikan masalah' }, { mingguMula: 'cuti', tajuk: '' }] });
    };
    okRes(call('ai.saveConfig', { apiKey: 'AIzaSyD-EXAMPLE-KEY-1234567890' }, tokens.admin));
    const d = okRes(call('rpt.upload', { subjectId: ids.sFizik.subjectId, form: 4, file: file('rpt.pdf', 'application/pdf', '%PDF-1.4 test') }, tokens.guru1));
    eq(d.aiUsed, true); eq(d.sourceType, 'PDF'); eq(d.entries.length, 1, 'invalid rows dropped');
    eq([d.entries[0].weekFrom, d.entries[0].weekTo], [5, 6]);
    eq(d.entries[0].learningStandard, '3.1.1 Menerangkan hukum\n3.1.2 Menyelesaikan masalah');
    const base = ['teacher.dashboard', 'rph.own', 'timetable.own', 'calendar.view', 'materials.own', 'reports.own'];
    okRes(call('roles.savePermissions', { roleId: 'TEACHER', permissions: base }, tokens.admin));
    errRes(call('rpt.upload', { subjectId: ids.sFizik.subjectId, form: 4, file: file('rpt.pdf', 'application/pdf', '%PDF') }, tokens.guru2), 'FORBIDDEN');
    okRes(call('roles.savePermissions', { roleId: 'TEACHER', permissions: base.concat(['rph.ai']) }, tokens.admin));
  });
  test('the AI feature can be switched off by the admin', () => {
    okRes(call('ai.saveConfig', { features: { rph: true, reflection: true, quality: true, chat: true, timetable: true, rpt: false } }, tokens.admin));
    errRes(call('rpt.upload', { subjectId: ids.sFizik.subjectId, form: 4, file: file('rpt.pdf', 'application/pdf', '%PDF') }, tokens.guru1), 'AI_DISABLED');
  });
  test('session crossing two years (e.g. 2025/2026): RPT "Tahun" follows the academic session', () => {
    const sess = (+YEAR - 1) + '/' + YEAR;
    errRes(call('rpt.save', { subjectId: ids.sBM.subjectId, form: 4, year: '20255', entries: up.entries }, tokens.guru1), 'VALIDATION');
    okRes(call('settings.save', { values: { 'academic.year': sess } }, tokens.admin));
    okRes(call('rpt.save', { subjectId: ids.sBM.subjectId, form: 4, year: sess, entries: [{ weekFrom: 4, weekTo: 4, contentStandard: '3.1 Kemahiran membaca', learningStandard: '3.1.1 Membaca kuat' }] }, tokens.guru1));
    const s = okRes(call('rpt.suggest', { subjectId: ids.sBM.subjectId, classId: ids.c4a.classId, date: PW.from }, tokens.guru1));
    eq(s.entry && s.entry.contentStandard, '3.1 Kemahiran membaca');
    okRes(call('settings.save', { values: { 'academic.year': YEAR } }, tokens.admin));
  });
  test('owner deletes the RPT; RPH content already written stays', () => {
    okRes(call('rpt.remove', { rptId }, tokens.guru1));
    eq(ctx.DB.all('RPT_ENTRIES', (e) => e.rptId === rptId).length, 0);
    eq(okRes(call('rph.get', { rphId }, tokens.guru1)).contentStandard, 'SK saya sendiri');
    ok(ctx.DB.all('AUDIT_LOGS', (a) => a.action === 'RPT_DELETE').length === 1);
  });
});
