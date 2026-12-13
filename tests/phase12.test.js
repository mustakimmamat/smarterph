/** Phase 12 – Kriteria Kejayaan retired; DSKP per subject/form → Tajuk / SK / SP dropdown options in the RPH editor. */
'use strict';
const { suite, test, eq, ok, okRes, errRes } = require('./harness');
const { setupSchool } = require('./fixtures');

let nextAi = null;
const gemini = (obj) => ({ code: 200, body: { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } } });
const env = setupSchool({ fetchHandler: (url, params) => (typeof nextAi === 'function' ? nextAi(url, params) : nextAi) });
const { call, tokens, ids, ctx } = env;
const file = (name, mimeType, text) => ({ name, mimeType, base64: Buffer.from(text).toString('base64') });

suite('Phase 12 · Kriteria Kejayaan removed from RPH', () => {
  test('not editable, not required, not in AI output', () => {
    ok(String(ctx.Settings.get('rph.requiredFields')).indexOf('successCriteria') === -1, 'not required by default');
    ctx.Settings.update({ values: { 'rph.requiredFields': 'topic,successCriteria,objectives' } }, { user: { userId: 'SYSTEM' }, perms: ['*'] });
    ok(ctx.Settings.publicSettings().requiredFields.indexOf('successCriteria') === -1, 'old setting value is filtered');
    const rph = okRes(call('rph.save', { data: { date: ctx.Utils.today(), startTime: '07:30', endTime: '08:30', subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId, topic: 'x', successCriteria: 'tidak disimpan' } }, tokens.guru1));
    eq(ctx.DB.get('RPH_RECORDS', rph.rphId).successCriteria || '', '', 'field ignored on save');
    ctx.Settings.update({ values: { 'rph.requiredFields': 'topic,contentStandard,learningStandard,objectives,activities' } }, { user: { userId: 'SYSTEM' }, perms: ['*'] });
  });
});

suite('Phase 12 · DSKP upload and management', () => {
  const csv = [
    'DSKP FIZIK TINGKATAN 4',
    'Tema,Tajuk,Standard Kandungan,Standard Pembelajaran',
    'Tema 2: Gelombang,5.0 Gelombang,5.1 Asas Gelombang,"5.1.1 Memerihalkan gelombang\n5.1.2 Membandingkan gelombang melintang\ndan membujur"',
    ',,5.2 Pelembapan dan Resonans,5.2.1 Menerangkan pelembapan',
    ',,,5.2.2 Menerangkan resonans',
    'Tema 3: Cahaya,6.0 Cahaya,6.1 Pembiasan Cahaya,6.1.1 Menerangkan pembiasan'
  ].join('\n');
  let up, setId;
  test('CSV parsed into one row per SP; merged cells inherit; nothing saved before verification', () => {
    up = okRes(call('dskp.upload', { subjectId: ids.sFizik.subjectId, form: 4, file: file('dskp.csv', 'text/csv', csv) }, tokens.kp));
    eq(up.sourceType, 'CSV'); eq(up.aiUsed, false); eq(up.items.length, 5);
    eq(up.items[1].learningStandard, '5.1.2 Membandingkan gelombang melintang dan membujur', 'continuation line joined');
    eq(up.items[3].contentStandard, '5.2 Pelembapan dan Resonans', 'blank SK inherits');
    eq(up.items[3].topic, '5.0 Gelombang', 'blank topic inherits');
    eq(up.items[4].theme, 'Tema 3: Cahaya');
    eq(ctx.DB.count('DSKP_SETS'), 0);
    errRes(call('dskp.upload', { subjectId: ids.sFizik.subjectId, form: 4, file: file('x.csv', 'text/csv', 'a,b\n1,2') }, tokens.kp), 'PARSE_FAILED');
  });
  test('only admin / the subject\'s Ketua Panitia may manage (server side)', () => {
    errRes(call('dskp.list', {}, tokens.guru1), 'FORBIDDEN');
    errRes(call('dskp.save', { subjectId: ids.sFizik.subjectId, form: 4, items: up.items }, tokens.guru1), 'FORBIDDEN');
    errRes(call('dskp.save', { subjectId: ids.sFizik.subjectId, form: 4, items: up.items }, tokens.pk), 'FORBIDDEN');
    errRes(call('dskp.save', { subjectId: ids.sBM.subjectId, form: 4, items: up.items }, tokens.kp), 'FORBIDDEN');
    const l = okRes(call('dskp.list', {}, tokens.kp));
    eq(l.manageable.map((s) => s.subjectId), [ids.sFizik.subjectId], 'KP Fizik manages Fizik only');
    ok(okRes(call('dskp.list', {}, tokens.admin)).manageable.length >= 2, 'admin manages all');
  });
  test('validation: form 1–6, SK and SP required', () => {
    errRes(call('dskp.save', { subjectId: ids.sFizik.subjectId, form: 9, items: up.items }, tokens.kp), 'VALIDATION');
    errRes(call('dskp.save', { subjectId: ids.sFizik.subjectId, form: 4, items: [{ contentStandard: '5.1 x' }] }, tokens.kp), 'VALIDATION');
    errRes(call('dskp.save', { subjectId: ids.sFizik.subjectId, form: 4, items: [] }, tokens.kp), 'VALIDATION');
  });
  test('save; saving the same subject/form again replaces its rows', () => {
    const s = okRes(call('dskp.save', { subjectId: ids.sFizik.subjectId, form: 4, fileId: up.fileId, fileName: up.fileName, sourceType: up.sourceType, items: up.items }, tokens.kp));
    setId = s.setId; eq(s.items.length, 5);
    const s2 = okRes(call('dskp.save', { subjectId: ids.sFizik.subjectId, form: 4, items: up.items.slice(0, 4) }, tokens.admin));
    eq(s2.setId, setId); eq(ctx.DB.count('DSKP_SETS'), 1); eq(ctx.DB.count('DSKP_ITEMS'), 4);
    okRes(call('dskp.save', { subjectId: ids.sFizik.subjectId, form: 4, items: up.items }, tokens.kp));
    ok(ctx.DB.all('AUDIT_LOGS', (a) => a.action === 'DSKP_SAVE').length >= 3, 'audited');
  });
  test('PDF DSKP is read by AI and returned for verification', () => {
    nextAi = (url, params) => {
      const p = JSON.parse(params.payload);
      ok(p.contents[0].parts.some((x) => x.inline_data && x.inline_data.mime_type === 'application/pdf'), 'file sent inline');
      return gemini({ items: [{ tema: 'Tema 1', tajuk: '1.0 Pengukuran', standardKandungan: '1.1 Kuantiti Fizik', standardPembelajaran: '1.1.1 Menerangkan kuantiti asas' }, { tema: 'x', standardKandungan: '' }] });
    };
    okRes(call('ai.saveConfig', { apiKey: 'AIzaSyD-EXAMPLE-KEY-1234567890' }, tokens.admin));
    const d = okRes(call('dskp.upload', { subjectId: ids.sFizik.subjectId, form: 5, file: file('dskp.pdf', 'application/pdf', '%PDF-1.4') }, tokens.kp));
    eq(d.aiUsed, true); eq(d.sourceType, 'PDF'); eq(d.items.length, 1, 'rows without SK/SP dropped');
    eq(ctx.DB.all('DSKP_SETS', (x) => Number(x.form) === 5).length, 0, 'not saved yet');
    okRes(call('ai.saveConfig', { features: { rph: true, reflection: true, quality: true, chat: true, timetable: true, rpt: true, dskp: false } }, tokens.admin));
    errRes(call('dskp.upload', { subjectId: ids.sFizik.subjectId, form: 5, file: file('dskp.pdf', 'application/pdf', '%PDF') }, tokens.kp), 'AI_DISABLED');
    okRes(call('ai.saveConfig', { features: { rph: true, reflection: true, quality: true, chat: true, timetable: true, rpt: true, dskp: true } }, tokens.admin));
  });
});

suite('Phase 12 · DSKP dropdown options for teachers', () => {
  test('tree Tajuk → SK → SP for the class form', () => {
    const o = okRes(call('dskp.options', { subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId }, tokens.guru1));
    eq(o.source, 'DSKP'); eq(o.form, 4); eq(o.canManage, false);
    eq(o.topics.map((t) => t.topic), ['5.0 Gelombang', '6.0 Cahaya']);
    eq(o.topics[0].sks.map((k) => k.sk), ['5.1 Asas Gelombang', '5.2 Pelembapan dan Resonans']);
    eq(o.topics[0].sks[1].sps, ['5.2.1 Menerangkan pelembapan', '5.2.2 Menerangkan resonans']);
  });
  test('no DSKP → falls back to RPT rows; nothing → empty', () => {
    const none = okRes(call('dskp.options', { subjectId: ids.sBM.subjectId, classId: ids.c4a.classId }, tokens.guru1));
    eq(none.source, null); eq(none.topics.length, 0);
    okRes(call('rpt.save', { subjectId: ids.sBM.subjectId, form: 4, year: String(ctx.Settings.get('academic.year') || new Date().getFullYear()),
      entries: [{ weekFrom: 1, weekTo: 2, topic: 'Unit 1', contentStandard: '1.1 Mendengar\n1.2 Bertutur', learningStandard: '1.1.1 Mendengar arahan\n1.2.1 Bertutur sopan' }] }, tokens.guru1));
    const r = okRes(call('dskp.options', { subjectId: ids.sBM.subjectId, classId: ids.c4a.classId }, tokens.guru1));
    eq(r.source, 'RPT');
    eq(r.topics[0].sks.map((k) => [k.sk, k.sps]), [['1.1 Mendengar', ['1.1.1 Mendengar arahan']], ['1.2 Bertutur', ['1.2.1 Bertutur sopan']]], 'SP matched to SK by code');
  });
  test('options need rph.own; delete keeps RPH text', () => {
    const base = ['teacher.dashboard', 'timetable.own', 'calendar.view', 'materials.own', 'reports.own'];
    okRes(call('roles.savePermissions', { roleId: 'TEACHER', permissions: base }, tokens.admin));
    errRes(call('dskp.options', { subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId }, tokens.guru1), 'FORBIDDEN');
    okRes(call('roles.savePermissions', { roleId: 'TEACHER', permissions: base.concat(['rph.own', 'rph.ai']) }, tokens.admin));
    const setId = ctx.DB.find('DSKP_SETS', () => true).setId;
    errRes(call('dskp.remove', { setId }, tokens.pk), 'FORBIDDEN');
    okRes(call('dskp.remove', { setId }, tokens.kp));
    eq(ctx.DB.all('DSKP_ITEMS', (x) => x.setId === setId).length, 0);
    eq(okRes(call('dskp.options', { subjectId: ids.sFizik.subjectId, classId: ids.c4a.classId }, tokens.guru1)).source, null);
  });
});
