/** Phase 5 – reporting: weekly/monthly totals, teacher compliance, department stats, exports. */
'use strict';
const { suite, test, eq, ok, okRes, errRes } = require('./harness');
const { env, W } = require('./phase3.test'); // reuses the populated school from Phase 3
const { call, tokens, ctx } = env;
const p = { period: 'custom', from: W.from, to: W.to };

suite('Phase 5 · Reports', () => {
  test('weekly school report totals equal dashboard totals', () => {
    const r = okRes(call('reports.generate', { type: 'WEEKLY_SCHOOL', date: W.from }, tokens.pk));
    const d = okRes(call('dashboard.management', p, tokens.pk));
    eq(r.period, { from: W.from, to: W.to });
    const card = (l) => r.summary.find(s => s.label === l).value;
    eq(card('RPH dijangka'), d.summary.expected);
    eq(card('Telah dihantar'), d.summary.submitted);
    eq(r.rows.reduce((a, x) => a + x.expected, 0), d.summary.expected, 'row sum = total');
  });
  test('monthly report covers the calendar month', () => {
    const r = okRes(call('reports.generate', { type: 'MONTHLY_SCHOOL', date: W.from }, tokens.pk));
    eq(r.period, ctx.Utils.monthRange(W.from));
    ok(r.rows.reduce((a, x) => a + x.expected, 0) >= 7);
  });
  test('teacher compliance report ranks & bands', () => {
    const r = okRes(call('reports.generate', Object.assign({ type: 'COMPLIANCE' }, p), tokens.pk));
    const aminah = r.rows.find(x => x.name === 'Cikgu Aminah');
    eq(aminah.compliance, 75); eq(aminah.band, 'Baik');
    eq(r.rows[0].rank, 1);
    ok(r.rows[0].compliance >= r.rows[r.rows.length - 1].compliance || r.rows[r.rows.length - 1].compliance === null);
  });
  test('department statistics', () => {
    const r = okRes(call('reports.generate', Object.assign({ type: 'DEPARTMENT' }, p), tokens.pk));
    const b = r.rows.find(x => x.name === 'Bahasa');
    eq([b.expected, b.submitted, b.missing, b.compliance], [2, 1, 1, 50]);
  });
  test('missing RPH report lists exact slots', () => {
    const r = okRes(call('reports.generate', Object.assign({ type: 'MISSING' }, p), tokens.pk));
    eq(r.rows.length, 2);
    ok(r.rows.every(x => x.dateStr.includes('/')), 'DD/MM/YYYY');
  });
  test('review report counts approvals/returns', () => {
    const r = okRes(call('reports.generate', { type: 'REVIEW', period: 'custom', from: ctx.Utils.today(), to: ctx.Utils.today() }, tokens.pk));
    const card = (l) => r.summary.find(s => s.label === l).value;
    eq(card('Diluluskan'), 3); eq(card('Dipulangkan'), 1);
  });
  test('individual teacher report (scope enforced)', () => {
    const tid = okRes(call('auth.session', {}, tokens.guru2)).user.teacherId;
    const r = okRes(call('reports.generate', Object.assign({ type: 'TEACHER', teacherId: tid }, p), tokens.pk));
    eq(r.rows.length, 2);
    errRes(call('reports.generate', Object.assign({ type: 'TEACHER', teacherId: tid }, p), tokens.kp), 'FORBIDDEN');
  });
  test('teacher personal report', () => {
    const r = okRes(call('reports.my', p, tokens.guru1));
    eq(r.summary.find(s => s.label === 'Pematuhan').value, '75%');
    eq(r.bySubject.length, 1);
  });
  test('teacher cannot generate school reports', () => {
    errRes(call('reports.generate', { type: 'WEEKLY_SCHOOL' }, tokens.guru1), 'FORBIDDEN');
  });
  test('PDF export: school header, escaped content, signature section', () => {
    const r = okRes(call('reports.exportPdf', Object.assign({ type: 'COMPLIANCE' }, p), tokens.pk));
    eq(r.mimeType, 'application/pdf'); ok(r.filename.endsWith('.pdf'));
    const html = Buffer.from(r.base64, 'base64').toString('utf8');
    ok(html.includes('SM Sains Setiu') && html.includes('Disahkan oleh') && html.includes('Laporan Pematuhan RPH'));
  });
  test('XLSX export through temporary spreadsheet', () => {
    env.state.fetchHandler = (url) => (url.includes('/export?format=xlsx') ? { code: 200, body: 'x' } : { code: 500, body: '' });
    const r = okRes(call('reports.exportXlsx', Object.assign({ type: 'WEEKLY_SCHOOL', date: W.from }), tokens.pk));
    ok(r.filename.endsWith('.xlsx'));
    ok(Object.values(env.state.drive.files).some(f => f.trashed && f.spreadsheetId), 'temp sheet trashed');
  });
  test('RPH PDF includes reviewer signature after approval; escapes HTML', () => {
    const rec = ctx.DB.all('RPH_RECORDS').find(r => r.status === 'APPROVED' && r.signatureFileId);
    ctx.DB.withLock(() => ctx.DB.update('RPH_RECORDS', rec.rphId, { topic: '<script>alert(1)</script>' }));
    const html = ctx.Reports.rphHtml(ctx.RPH.get({ rphId: rec.rphId }, ctx.Auth.resolve(tokens.guru1)));
    ok(!html.includes('<script>alert'), 'escaped'); ok(html.includes('&lt;script&gt;'));
    ok(html.includes('data:image/png;base64'), 'signature embedded');
    ok(html.includes('Disemak &amp; diluluskan oleh') || html.includes('Disemak & diluluskan oleh'));
    okRes(call('rph.pdf', { rphId: rec.rphId }, tokens.guru1));
    errRes(call('rph.pdf', { rphId: rec.rphId }, tokens.guru2), 'FORBIDDEN');
  });
});
