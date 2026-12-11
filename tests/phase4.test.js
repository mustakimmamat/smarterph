/** Phase 4 – Gemini AI integration (network mocked: responses simulate the real Gemini REST format). */
'use strict';
const { suite, test, eq, ok, okRes, errRes } = require('./harness');
const { setupSchool } = require('./fixtures');

let nextResponse = null;
const gemini = (obj, extra) => ({ code: 200, body: Object.assign({ candidates: [{ content: { parts: [{ text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 300, totalTokenCount: 420 } }, extra || {}) });
const env = setupSchool({ fetchHandler: (url, params) => (typeof nextResponse === 'function' ? nextResponse(url, params) : nextResponse) });
const { call, tokens, ctx, state } = env;

const RPH_JSON = { objectives: ['Pada akhir PdP, murid dapat menerangkan gerakan linear.'], successCriteria: ['Murid boleh memberi 2 contoh.'], setInduction: 'Tayang video.',
  activities: [{ langkah: 'Perbincangan', masa: 20, aktiviti: 'Murid berbincang.' }, { langkah: 'Eksperimen', masa: 30, aktiviti: 'Troli.' }], closure: 'Rumusan.',
  strategies: ['Inkuiri'], materials: ['Troli'], pak21: ['Think-Pair-Share'], kbat: ['Menganalisis'], emk: ['Sains & Teknologi'], assessment: ['Pemerhatian'],
  differentiation: { pemulihan: 'Lembaran asas', pengayaan: 'Soalan KBAT' }, contentStandard: '2.1', learningStandard: '2.1.1' };

suite('Phase 4 · AI configuration & security', () => {
  test('AI unavailable until key configured (clear message)', () => {
    errRes(call('ai.generateRph', { subject: 'Fizik', topic: 'Gerakan' }, tokens.guru1), 'AI_NOT_CONFIGURED');
  });
  test('only admin can configure; key validated and never returned', () => {
    errRes(call('ai.saveConfig', { apiKey: 'AIzaSyD-EXAMPLE-KEY-1234567890' }, tokens.guru1), 'FORBIDDEN');
    errRes(call('ai.saveConfig', { apiKey: 'bad key!' }, tokens.admin), 'VALIDATION');
    const c = okRes(call('ai.saveConfig', { apiKey: 'AIzaSyD-EXAMPLE-KEY-1234567890', model: 'gemini-flash-latest' }, tokens.admin));
    ok(c.configured); eq(c.keyHint, '••••7890');
    ok(!JSON.stringify(c).includes('AIzaSyD-EXAMPLE'), 'key not exposed');
    ok(!JSON.stringify(okRes(call('auth.session', {}, tokens.guru1))).includes('AIzaSyD'), 'key not in session payload');
  });
  test('key sent in header (not URL) to Gemini', () => {
    nextResponse = gemini(RPH_JSON);
    okRes(call('ai.generateRph', { subject: 'Fizik', topic: 'Gerakan', duration: 60 }, tokens.guru1));
    const last = state.fetchLog[state.fetchLog.length - 1];
    ok(!last.url.includes('AIza'), 'key not in URL');
    eq(last.params.headers['x-goog-api-key'], 'AIzaSyD-EXAMPLE-KEY-1234567890');
    eq(JSON.parse(last.params.payload).generationConfig.responseMimeType, 'application/json');
  });
  test('usage logged without prompt content', () => {
    const logs = ctx.DB.all('AI_GENERATION_LOGS');
    ok(logs.length >= 1); eq(logs[logs.length - 1].totalTokens, 420);
    ok(!JSON.stringify(logs).includes('Gerakan'), 'no prompt text in logs');
  });
});

suite('Phase 4 · AI RPH generator', () => {
  test('valid JSON mapped to editable fields', () => {
    nextResponse = gemini(RPH_JSON);
    const r = okRes(call('ai.generateRph', { subject: 'Fizik', className: '4 Al-Biruni', topic: 'Gerakan', duration: 60 }, tokens.guru1));
    ok(r.fields.objectives.startsWith('1. Pada akhir PdP'));
    ok(r.fields.activities.includes('Langkah 2 – Eksperimen (30 minit)'));
    ok(!('differentiation' in r.fields) && !('assessment' in r.fields) && !('pak21' in r.fields), 'retired template fields not generated');
    const prompt = JSON.parse(state.fetchLog[state.fetchLog.length - 1].params.payload).contents[0].parts[0].text;
    ok(!prompt.includes('pak21') && !prompt.includes('assessment'), 'prompt does not ask for retired fields');
    eq(r.warnings.length, 0);
  });
  test('time allocation warning when activities exceed duration', () => {
    nextResponse = gemini(Object.assign({}, RPH_JSON, { activities: [{ langkah: 'A', masa: 50, aktiviti: 'x' }, { langkah: 'B', masa: 40, aktiviti: 'y' }] }));
    const r = okRes(call('ai.generateRph', { subject: 'Fizik', topic: 'Gerakan', duration: 60 }, tokens.guru1));
    ok(r.warnings[0].includes('90 minit'));
  });
  test('JSON wrapped in code fences is accepted', () => {
    nextResponse = gemini('```json\n' + JSON.stringify(RPH_JSON) + '\n```');
    okRes(call('ai.generateRph', { subject: 'Fizik', topic: 'Gerakan' }, tokens.guru1));
  });
  test('invalid JSON rejected', () => {
    nextResponse = gemini('Maaf, saya tidak pasti.');
    errRes(call('ai.generateRph', { subject: 'Fizik', topic: 'Gerakan' }, tokens.guru1), 'AI_INVALID_JSON');
  });
  test('incomplete JSON (missing required keys) rejected', () => {
    nextResponse = gemini({ objectives: ['x'] });
    const e = errRes(call('ai.generateRph', { subject: 'Fizik', topic: 'Gerakan' }, tokens.guru1), 'AI_INVALID_RESPONSE');
    ok(e.details.missing.includes('activities'));
  });
  test('truncated response (MAX_TOKENS) rejected', () => {
    nextResponse = { code: 200, body: { candidates: [{ content: { parts: [{ text: '{"objectives":["a"' }] }, finishReason: 'MAX_TOKENS' }] } };
    errRes(call('ai.generateRph', { subject: 'Fizik', topic: 'Gerakan' }, tokens.guru1), 'AI_TRUNCATED');
  });
  test('safety block handled', () => {
    nextResponse = { code: 200, body: { candidates: [{ finishReason: 'SAFETY' }] } };
    errRes(call('ai.generateRph', { subject: 'Fizik', topic: 'Gerakan' }, tokens.guru1), 'AI_EMPTY');
  });
  test('API errors: retries 503 then succeeds', () => {
    let n = 0;
    nextResponse = () => (++n < 3 ? { code: 503, body: { error: { message: 'overloaded' } } } : gemini(RPH_JSON));
    okRes(call('ai.generateRph', { subject: 'Fizik', topic: 'Gerakan' }, tokens.guru1));
    eq(n, 3);
  });
  test('API errors: 400 not retried, friendly message', () => {
    let n = 0;
    nextResponse = () => { n++; return { code: 400, body: { error: { message: 'API key not valid' } } }; };
    const e = errRes(call('ai.generateRph', { subject: 'Fizik', topic: 'Gerakan' }, tokens.guru1), 'AI_API_ERROR');
    eq(n, 1); ok(!e.message.includes('API key not valid'), 'raw provider error not shown to teachers');
    ok(e.message.includes('Kunci API Gemini tidak sah'), 'clear explanation for invalid key');
  });
  test('admin sees Google detail; retired model falls back to alias', () => {
    okRes(call('ai.saveConfig', { model: 'gemini-2.5-flash' }, tokens.admin));
    const urls = [];
    nextResponse = (url) => { urls.push(url); return url.includes('gemini-2.5-flash') ? { code: 404, body: { error: { message: 'models/gemini-2.5-flash is no longer available' } } } : gemini({ ok: true, mesej: 'Sambungan berjaya' }); };
    const r = okRes(call('ai.test', {}, tokens.admin));
    ok(r.ok); eq(r.model, 'gemini-flash-latest'); eq(r.fallbackFrom, 'gemini-2.5-flash'); eq(urls.length, 2);
    ok(urls[1].includes('/models/gemini-flash-latest:generateContent'));
    nextResponse = () => ({ code: 400, body: { error: { message: 'API key not valid. Please pass a valid API key.' } } });
    const e = errRes(call('ai.test', {}, tokens.admin), 'AI_API_ERROR');
    ok(e.message.includes('[Google: API key not valid'), 'admin sees provider detail');
    ok(!e.message.includes('AIza'), 'key never in message');
    okRes(call('ai.saveConfig', { model: 'gemini-flash-latest' }, tokens.admin));
  });
  test('thinking-only response (MAX_TOKENS, no text) explained; token floor applied', () => {
    nextResponse = { code: 200, body: { candidates: [{ content: { role: 'model' }, finishReason: 'MAX_TOKENS' }], usageMetadata: { totalTokenCount: 100 } } };
    const e = errRes(call('ai.test', {}, tokens.admin), 'AI_TRUNCATED');
    ok(e.message.includes('Had token output'));
    const cfg = JSON.parse(state.fetchLog[state.fetchLog.length - 1].params.payload).generationConfig;
    ok(cfg.maxOutputTokens >= 8192, 'json calls get >= 8192 tokens');
    ok(!cfg.thinkingConfig, 'no thinkingConfig sent');
  });
  test('pasted key cleaned; list models filtered', () => {
    okRes(call('ai.saveConfig', { apiKey: '  "AIzaSyD-EXAMPLE-KEY-1234567890"\n' }, tokens.admin));
    nextResponse = (url, params) => { ok(!url.includes('AIza')); eq(params.headers['x-goog-api-key'], 'AIzaSyD-EXAMPLE-KEY-1234567890'); return { code: 200, body: { models: [
      { name: 'models/gemini-flash-latest', displayName: 'Gemini Flash Latest', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent', 'countTokens'] }] } }; };
    const m = okRes(call('ai.models', {}, tokens.admin));
    eq(m.models.map((x) => x.id).join(','), 'gemini-flash-latest,gemini-3.5-flash');
    errRes(call('ai.models', {}, tokens.guru1), 'FORBIDDEN');
  });
  test('network failure handled', () => {
    nextResponse = () => { throw new Error('DNS'); };
    errRes(call('ai.generateRph', { subject: 'Fizik', topic: 'Gerakan' }, tokens.guru1), 'AI_API_ERROR');
  });
  test('required inputs validated', () => {
    errRes(call('ai.generateRph', { subject: 'Fizik' }, tokens.guru1), 'VALIDATION');
  });
});

suite('Phase 4 · AI reflection (grounded in teacher input)', () => {
  test('reflection generated from actual numbers', () => {
    nextResponse = gemini({ reflection: '25 daripada 30 murid menguasai objektif. 5 murid memerlukan bimbingan.', followUp: 'Latihan pengukuhan.' });
    const r = okRes(call('ai.reflection', { studentsTotal: 30, studentsAchieved: 25, notes: 'Murid aktif semasa eksperimen' }, tokens.guru1));
    eq(r.warnings.length, 0); eq(r.studentsNotAchieved, 5);
    const prompt = JSON.parse(state.fetchLog[state.fetchLog.length - 1].params.payload).contents[0].parts[0].text;
    ok(prompt.includes('Jangan reka'), 'anti-fabrication instruction present');
  });
  test('fabricated numbers flagged', () => {
    nextResponse = gemini({ reflection: '28 murid menguasai dan 3 murid cemerlang dalam kuiz.', followUp: '' });
    const r = okRes(call('ai.reflection', { studentsTotal: 30, studentsAchieved: 25 }, tokens.guru1));
    ok(r.warnings[0].includes('28') && r.warnings[0].includes('3'));
  });
  test('invalid input rejected before calling AI', () => {
    const before = state.fetchLog.length;
    errRes(call('ai.reflection', { studentsTotal: 20, studentsAchieved: 25 }, tokens.guru1), 'VALIDATION');
    eq(state.fetchLog.length, before);
  });
});

suite('Phase 4 · AI quality checker, assistant & timetable OCR', () => {
  test('quality checker returns suggestions (normalised), not approval', () => {
    nextResponse = gemini({ summary: 'Baik', score: 7, items: [{ aspect: 'Kejelasan objektif', rating: 'HEBAT', comment: 'ok', suggestion: 'Gunakan kata kerja boleh ukur' }] });
    const r = okRes(call('ai.quality', { data: { topic: 'X', objectives: 'Y' } }, tokens.guru1));
    eq(r.score, 5); eq(r.items[0].rating, 'SEDERHANA'); ok(r.disclaimer.includes('bukan keputusan'));
  });
  test('assistant chat returns text', () => {
    nextResponse = gemini('1. Soalan KBAT: ...');
    const r = okRes(call('ai.chat', { mode: 'kbat', context: { subject: 'Fizik', topic: 'Gerakan' } }, tokens.guru1));
    ok(r.reply.startsWith('1.'));
  });
  test('timetable image extraction → verification candidates', () => {
    nextResponse = gemini({ teacher: 'Cikgu Aminah', sessions: [{ day: 'Isnin', startTime: '7.30', endTime: '08:30', subject: 'Fizik', className: '4 Al-Biruni', room: 'Makmal' }] });
    const r = okRes(call('timetable.upload', { file: { name: 'jadual.png', mimeType: 'image/png', base64: Buffer.from('img').toString('base64') } }, tokens.guru1));
    eq(r.format, 'AI'); eq(r.rows[0].dayOfWeek, 1); eq(r.rows[0].startTime, '07:30'); ok(r.rows[0].subjectId && r.rows[0].classId);
    const payload = JSON.parse(state.fetchLog[state.fetchLog.length - 1].params.payload);
    ok(payload.contents[0].parts[0].inline_data.mime_type === 'image/png', 'image sent inline');
  });
  test('feature toggle disables a feature', () => {
    okRes(call('ai.saveConfig', { features: { rph: true, reflection: true, quality: true, chat: false, timetable: true } }, tokens.admin));
    errRes(call('ai.chat', { message: 'hi' }, tokens.guru1), 'AI_DISABLED');
  });
  test('daily per-user quota enforced', () => {
    okRes(call('ai.saveConfig', { dailyLimitPerUser: 1 }, tokens.admin));
    errRes(call('ai.reflection', { studentsTotal: 30, studentsAchieved: 25 }, tokens.guru1), 'AI_QUOTA');
  });
  test('AI logs & usage summary for admin', () => {
    const l = okRes(call('ai.logs', {}, tokens.admin));
    ok(l.summary.today.requests > 5 && l.summary.today.errors >= 1);
    errRes(call('ai.logs', {}, tokens.guru1), 'FORBIDDEN');
  });
});
