/**
 * DEMONSTRATION data for the local dev server only (never used by the Apps Script deployment).
 * All people are fictitious ("Demo"). Login: admin@demo.sekolah.my / Demo1234, guru: aminah@demo.sekolah.my / Demo1234
 */
'use strict';
function seed(env) {
  const { call, ctx } = env;
  const ok = (r, w) => { if (!r.ok) throw new Error(w + ': ' + JSON.stringify(r.error)); return r.data; };
  ok(call('auth.setup', { name: 'Pentadbir Demo', email: 'admin@demo.sekolah.my', password: 'Demo1234' }), 'setup');
  const A = ok(call('auth.login', { email: 'admin@demo.sekolah.my', password: 'Demo1234' }), 'login').token;
  const M = (table, data) => ok(call('master.save', { table, data }, A), table);
  const dep = { S: M('DEPARTMENTS', { code: 'SAINS', name: 'Sains & Matematik' }), B: M('DEPARTMENTS', { code: 'BAHASA', name: 'Bahasa' }), K: M('DEPARTMENTS', { code: 'KEMANUSIAAN', name: 'Kemanusiaan' }) };
  const pnl = {
    FIZ: M('SUBJECT_PANELS', { code: 'FIZ', name: 'Panitia Fizik', departmentId: dep.S.departmentId }),
    KIM: M('SUBJECT_PANELS', { code: 'KIM', name: 'Panitia Kimia', departmentId: dep.S.departmentId }),
    MT: M('SUBJECT_PANELS', { code: 'MT', name: 'Panitia Matematik', departmentId: dep.S.departmentId }),
    BM: M('SUBJECT_PANELS', { code: 'BM', name: 'Panitia Bahasa Melayu', departmentId: dep.B.departmentId }),
    BI: M('SUBJECT_PANELS', { code: 'BI', name: 'Panitia Bahasa Inggeris', departmentId: dep.B.departmentId }),
    SEJ: M('SUBJECT_PANELS', { code: 'SEJ', name: 'Panitia Sejarah', departmentId: dep.K.departmentId })
  };
  const sub = {
    FIZ: M('SUBJECTS', { code: 'FIZ', name: 'Fizik', panelId: pnl.FIZ.panelId }), KIM: M('SUBJECTS', { code: 'KIM', name: 'Kimia', panelId: pnl.KIM.panelId }),
    MT: M('SUBJECTS', { code: 'MT', name: 'Matematik', panelId: pnl.MT.panelId }), MTT: M('SUBJECTS', { code: 'MTT', name: 'Matematik Tambahan', panelId: pnl.MT.panelId }),
    BM: M('SUBJECTS', { code: 'BM', name: 'Bahasa Melayu', panelId: pnl.BM.panelId }), BI: M('SUBJECTS', { code: 'BI', name: 'Bahasa Inggeris', panelId: pnl.BI.panelId }),
    SEJ: M('SUBJECTS', { code: 'SEJ', name: 'Sejarah', panelId: pnl.SEJ.panelId })
  };
  const cls = ['4 Al-Biruni', '4 Ibnu Sina', '4 Al-Khawarizmi', '5 Al-Biruni', '5 Ibnu Sina'].map((n, i) => M('CLASSES', { name: n, form: Number(n[0]), studentCount: 28 + i }));
  const U = (name, email, roleId, d, p) => ok(call('users.save', { name, email, roleId, password: 'Demo1234', isTeacher: true, departmentId: d ? d.departmentId : '', panelId: p ? p.panelId : '' }, A), email);
  const people = [
    U('Cikgu Demo Aminah', 'aminah@demo.sekolah.my', 'TEACHER', dep.S, pnl.FIZ), U('Cikgu Demo Badrul', 'badrul@demo.sekolah.my', 'TEACHER', dep.B, pnl.BM),
    U('Cikgu Demo Chong', 'chong@demo.sekolah.my', 'TEACHER', dep.S, pnl.MT), U('Cikgu Demo Devi', 'devi@demo.sekolah.my', 'TEACHER', dep.B, pnl.BI),
    U('Cikgu Demo Faizal', 'faizal@demo.sekolah.my', 'TEACHER', dep.K, pnl.SEJ), U('Cikgu Demo Kamal', 'kamal@demo.sekolah.my', 'KETUA_PANITIA', dep.S, pnl.FIZ),
    U('Puan Demo Pentadbiran', 'pk@demo.sekolah.my', 'PK_PENTADBIRAN', dep.K, null)
  ];
  const tok = {}; people.forEach((p) => { tok[p.email] = ok(call('auth.login', { email: p.email, password: 'Demo1234' }), 'login').token; });
  const plan = {
    'aminah@demo.sekolah.my': [[0, '07:30', '08:30', 'FIZ', 0], [1, '08:30', '09:30', 'FIZ', 1], [2, '10:20', '11:20', 'FIZ', 0], [3, '07:30', '08:30', 'FIZ', 3], [4, '11:20', '12:20', 'FIZ', 4]],
    'badrul@demo.sekolah.my': [[0, '08:30', '09:30', 'BM', 1], [1, '07:30', '08:30', 'BM', 2], [3, '10:20', '11:20', 'BM', 1], [4, '07:30', '08:30', 'BM', 2]],
    'chong@demo.sekolah.my': [[0, '10:20', '11:20', 'MT', 2], [2, '07:30', '08:30', 'MTT', 3], [3, '08:30', '09:30', 'MT', 0], [4, '10:20', '11:20', 'MTT', 4]],
    'devi@demo.sekolah.my': [[1, '10:20', '11:20', 'BI', 0], [2, '08:30', '09:30', 'BI', 1], [4, '08:30', '09:30', 'BI', 2]],
    'faizal@demo.sekolah.my': [[0, '11:20', '12:20', 'SEJ', 3], [2, '11:20', '12:20', 'SEJ', 4], [3, '11:20', '12:20', 'SEJ', 0]],
    'kamal@demo.sekolah.my': [[1, '11:20', '12:20', 'FIZ', 2], [3, '12:20', '13:20', 'FIZ', 4]]
  };
  const today = ctx.Utils.today();
  const from = ctx.Utils.addDays(ctx.Utils.weekRange(today, 0).from, -21), to = ctx.Utils.weekRange(today, 0).to;
  // Demo school weeks: the current week is Minggu 40 (the real date of week 1 is set by the admin in Konfigurasi Akademik)
  ok(call('settings.save', { values: { 'academic.week1Start': ctx.Utils.addDays(ctx.Utils.weekRange(today, 0).from, -7 * 39), 'academic.totalWeeks': 43 } }, A), 'weeks');
  ok(call('calendar.save', { title: 'Cuti Peristiwa (Demo)', startDate: ctx.Utils.addDays(from, 9), category: 'SPECIAL_HOLIDAY', description: 'Contoh cuti untuk demonstrasi' }, tok['pk@demo.sekolah.my']), 'cal');
  ok(call('calendar.save', { title: 'Hari Kokurikulum (Demo)', startDate: ctx.Utils.addDays(today, 3), category: 'COCURRICULAR' }, tok['pk@demo.sekolah.my']), 'cal2');
  ok(call('calendar.save', { title: 'Peperiksaan Akhir Tahun (Demo)', startDate: ctx.Utils.addDays(today, 15), endDate: ctx.Utils.addDays(today, 19), category: 'EXAM_WEEK' }, tok['pk@demo.sekolah.my']), 'cal3');
  ok(call('announcements.save', { title: 'Mesyuarat Panitia (Demo)', content: 'Semua guru diminta melengkapkan RPH minggu ini sebelum Khamis.', priority: 'HIGH' }, tok['pk@demo.sekolah.my']), 'ann');
  let rnd = 7; const r = () => ((rnd = (rnd * 9301 + 49297) % 233280) / 233280);
  const topics = { FIZ: 'Daya dan Gerakan', MT: 'Fungsi Kuadratik', MTT: 'Janjang', BM: 'Karangan Fakta', BI: 'Reading Comprehension', SEJ: 'Kemerdekaan Negara', KIM: 'Jirim' };
  Object.keys(plan).forEach((email) => {
    plan[email].forEach(([d, s, e, sc, c]) => ok(call('timetable.saveSession', { dayOfWeek: d, startTime: s, endTime: e, subjectId: sub[sc].subjectId, classId: cls[c].classId }, tok[email]), 'tt'));
    ok(call('rph.generate', { from, to }, tok[email]), 'gen');
    const rows = ok(call('rph.list', { from, to }, tok[email]), 'list').rows.filter((x) => x.rphId);
    rows.forEach((x) => {
      if (x.date > today) return;
      const roll = r();
      if (roll < 0.15) return; // leave missing
      const code = sub[Object.keys(sub).find((k) => sub[k].subjectId === x.subjectId)].code;
      ok(call('rph.save', { rphId: x.rphId, data: { topic: topics[code], contentStandard: '1.1 Standard kandungan contoh', learningStandard: '1.1.1 Standard pembelajaran contoh', objectives: '1. Pada akhir PdP, murid dapat menerangkan konsep utama.', successCriteria: '1. Murid boleh memberi dua contoh.', activities: 'Langkah 1: Perbincangan berkumpulan.\nLangkah 2: Pembentangan.', assessment: 'Lembaran kerja', pak21: '• Think-Pair-Share' } }, tok[email]), 'save');
      if (roll < 0.25) return; // draft
      ok(call('rph.submit', { rphId: x.rphId }, tok[email]), 'submit');
    });
  });
  const pk = tok['pk@demo.sekolah.my'];
  ok(call('review.queue', {}, pk), 'q').rows.forEach((x, i) => {
    if (i % 3 === 0) return;
    if (i % 7 === 0) ok(call('review.return', { rphId: x.rphId, comments: 'Sila perincikan kriteria kejayaan.' }, pk), 'ret');
    else ok(call('review.approve', { rphId: x.rphId, comments: 'Baik.' }, pk), 'appr');
  });
  console.log('Demo seeded. Logins (password Demo1234): admin@demo.sekolah.my, pk@demo.sekolah.my, kamal@demo.sekolah.my (KP), aminah@demo.sekolah.my (guru)');
}
module.exports = { seed };
