/**
 * AIService.js – Google Gemini integration (server-side only).
 *
 * - API key lives in Script Properties (GEMINI_API_KEY); never sent to the client or logged.
 * - Structured JSON output (responseMimeType=application/json) + strict validation before use.
 * - Retry with exponential backoff for 429/5xx, per-user daily quota, token usage logging
 *   (AI_GENERATION_LOGS stores counts/latency only – never prompts or student data).
 * - AI output is a suggestion: it is returned to the editor; the teacher reviews before saving.
 */
var AI = (function () {
  var ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models/';
  var RETRY_CODES = [429, 500, 502, 503, 504];
  /** Google-maintained alias that always points to the current Flash model (never retired). */
  var DEFAULT_MODEL = 'gemini-flash-latest';
  /** Thinking models count reasoning tokens against maxOutputTokens: keep a safe floor. */
  var MIN_OUTPUT_TOKENS = { json: 8192, text: 4096 };

  /** Cleans a pasted key: trims spaces, newlines and surrounding quotes. */
  function cleanKey(k) { return String(k || '').replace(/[\s\u200B-\u200D\uFEFF]+/g, '').replace(/^["'`]+|["'`]+$/g, ''); }

  /**
   * Turns a Gemini HTTP error into a clear Malay message. Google's own message is appended so the
   * administrator can see the real cause (it never contains the key).
   */
  function explain(code, detail, model, showDetail) {
    var d = String(detail || '');
    var msg;
    if (code === 0 && /permission|not allowed|dibenarkan|UrlFetch/i.test(d)) msg = 'Apps Script tidak dibenarkan menghubungi Gemini. Minta pentadbir Google Workspace membenarkan sambungan luar (UrlFetch) ke generativelanguage.googleapis.com.';
    else if (code === 0) msg = 'Perkhidmatan AI tidak dapat dihubungi (rangkaian).';
    else if (/API key not valid|API_KEY_INVALID|invalid api key/i.test(d)) msg = 'Kunci API Gemini tidak sah. Salin semula kunci dari Google AI Studio (aistudio.google.com/apikey) dan simpan dalam Konfigurasi AI.';
    else if (/expired/i.test(d)) msg = 'Kunci API Gemini telah tamat tempoh. Cipta kunci baharu di Google AI Studio.';
    else if (/has not been used|is disabled|SERVICE_DISABLED|not been enabled/i.test(d)) msg = 'Generative Language API belum diaktifkan untuk projek kunci ini. Cipta kunci melalui Google AI Studio atau aktifkan API dalam Google Cloud Console.';
    else if (/API_KEY_SERVICE_BLOCKED|blocked|referer|IP address/i.test(d)) msg = 'Kunci API ini disekat oleh sekatan kunci (API/HTTP referrer/IP). Dalam Google Cloud Console, benarkan "Generative Language API" dan buang sekatan referrer/IP (Apps Script memanggil dari pelayan Google).';
    else if (/location is not supported|FAILED_PRECONDITION/i.test(d)) msg = 'Gemini API tidak tersedia untuk lokasi/akaun ini. Semak akaun Google AI Studio.';
    else if (code === 404 || /not found|no longer available|is not supported for generateContent/i.test(d)) msg = 'Model AI "' + model + '" tidak tersedia (mungkin telah ditamatkan oleh Google). Tekan "Senarai model" dalam Konfigurasi AI dan pilih model lain, atau guna ' + DEFAULT_MODEL + '.';
    else if (code === 429 && /quota|billing|RESOURCE_EXHAUSTED/i.test(d)) msg = 'Kuota Gemini API untuk kunci ini telah habis (had percuma harian/minit). Cuba lagi kemudian atau semak pelan bil di Google AI Studio.';
    else if (code === 429) msg = 'Perkhidmatan AI sibuk atau had kuota API dicapai. Cuba sebentar lagi.';
    else if (code === 400 || code === 403) msg = 'Permintaan AI ditolak oleh Google.';
    else if (code === 401) msg = 'Pengesahan kunci API gagal.';
    else msg = 'Perkhidmatan AI tidak dapat dihubungi. Sila cuba lagi.';
    // Google's raw text is shown only to administrators (it never contains the key).
    if (!showDetail) return msg + (code === 429 || code === 0 ? '' : ' Maklumkan kepada pentadbir sistem.');
    return msg + (d ? ' [Google: ' + d.slice(0, 240) + ']' : '');
  }

  function fetchModel(model, payload) {
    var res = null, code = 0, lastErr = '', attempts = 0;
    while (attempts < 3) {
      attempts++;
      try {
        res = UrlFetchApp.fetch(ENDPOINT + encodeURIComponent(model) + ':generateContent', {
          method: 'post', contentType: 'application/json', payload: JSON.stringify(payload),
          headers: { 'x-goog-api-key': key() }, muteHttpExceptions: true
        });
        code = res.getResponseCode();
      } catch (e) { code = 0; lastErr = e.message; }
      if (code === 200) break;
      if (code && RETRY_CODES.indexOf(code) === -1) break;
      if (attempts < 3) Utilities.sleep(1000 * Math.pow(2, attempts - 1));
    }
    var detail = lastErr;
    if (code !== 200 && res) { try { detail = JSON.parse(res.getContentText()).error.message || detail; } catch (e) { detail = detail || String(res.getContentText()).slice(0, 240); } }
    return { res: res, code: code, detail: detail, attempts: attempts };
  }

  function key() { return PropertiesService.getScriptProperties().getProperty(PROP.GEMINI_API_KEY); }

  function features() { return Settings.get('ai.features') || {}; }

  function ensureAvailable(feature, ctx) {
    if (!Settings.get('ai.enabled')) throw new AppError('Ciri AI dinyahaktifkan oleh pentadbir.', 'AI_DISABLED');
    if (feature && features()[feature] === false) throw new AppError('Ciri AI ini dinyahaktifkan oleh pentadbir.', 'AI_DISABLED');
    if (!key()) throw new AppError('Kunci API Gemini belum dikonfigurasi. Hubungi pentadbir sistem (Super Admin → Konfigurasi AI).', 'AI_NOT_CONFIGURED');
    if (ctx) {
      var limit = Number(Settings.get('ai.dailyLimitPerUser')) || 60;
      var today = Utils.today();
      var used = DB.all('AI_GENERATION_LOGS', function (l) { return l.userId === ctx.user.userId && String(l.createdAt).slice(0, 10) === today; }).length;
      if (used >= limit) throw new AppError('Had penggunaan AI harian (' + limit + ') telah dicapai. Cuba lagi esok.', 'AI_QUOTA');
    }
  }

  function log(ctx, feature, model, status, usage, latency, attempts, err) {
    try {
      DB.withLock(function () {
        DB.insert('AI_GENERATION_LOGS', { userId: ctx ? ctx.user.userId : 'SYSTEM', feature: feature, model: model, status: status,
          promptTokens: usage.promptTokenCount || 0, outputTokens: usage.candidatesTokenCount || 0, totalTokens: usage.totalTokenCount || 0,
          latencyMs: latency, attempts: attempts, errorMessage: err ? String(err).slice(0, 300) : '', createdAt: Utils.now() });
      });
    } catch (e) { console.error('AI log failed: ' + e.message); }
  }

  /**
   * Low-level Gemini call.
   * @param {Object} o {feature, parts, json, temperature, maxTokens, system}
   * @return {{text:string, usage:Object, model:string}}
   */
  function call(o, ctx) {
    ensureAvailable(o.feature, ctx);
    var model = Utils.clean(Settings.get('ai.model'), 60) || DEFAULT_MODEL;
    var floor = o.json ? MIN_OUTPUT_TOKENS.json : MIN_OUTPUT_TOKENS.text;
    var payload = {
      systemInstruction: { parts: [{ text: (o.system || Settings.get('ai.systemPrompt') || '') }] },
      contents: [{ role: 'user', parts: o.parts }],
      generationConfig: {
        temperature: o.temperature !== undefined ? o.temperature : (Number(Settings.get('ai.temperature')) || 0.6),
        maxOutputTokens: Math.max(o.maxTokens || Number(Settings.get('ai.maxOutputTokens')) || 0, floor),
        responseMimeType: o.json ? 'application/json' : 'text/plain'
      }
    };
    var started = Date.now();
    var r = fetchModel(model, payload);
    var attempts = r.attempts, fallbackFrom = null;
    // Configured model retired or unknown → fall back once to the always-current alias.
    if ((r.code === 404 || (r.code === 400 && /not found|not supported for generateContent|no longer available/i.test(r.detail))) && model !== DEFAULT_MODEL) {
      log(ctx, o.feature, model, 'ERROR', {}, Date.now() - started, attempts, 'HTTP ' + r.code + ' ' + r.detail + ' → fallback ' + DEFAULT_MODEL);
      fallbackFrom = model; model = DEFAULT_MODEL;
      r = fetchModel(model, payload); attempts += r.attempts;
    }
    var res = r.res, code = r.code;
    var latency = Date.now() - started;
    if (code !== 200) {
      log(ctx, o.feature, model, 'ERROR', {}, latency, attempts, 'HTTP ' + code + ' ' + r.detail);
      var admin = o.showDetail || (ctx && Auth.can(ctx, 'admin.ai'));
      throw new AppError(explain(code, r.detail, model, admin), 'AI_API_ERROR', { httpCode: code });
    }
    var body = JSON.parse(res.getContentText());
    var cand = body.candidates && body.candidates[0];
    var usage = body.usageMetadata || {};
    var textParts = cand && cand.content && cand.content.parts ? cand.content.parts.filter(function (p) { return p.text && !p.thought; }) : [];
    if (!textParts.length) {
      var reason = (cand && cand.finishReason) || (body.promptFeedback && body.promptFeedback.blockReason) || 'EMPTY';
      log(ctx, o.feature, model, 'INVALID', usage, latency, attempts, 'No content: ' + reason);
      throw new AppError(reason === 'SAFETY' || reason === 'PROHIBITED_CONTENT' ? 'Respons AI disekat oleh penapis keselamatan. Ubah suai input.'
        : reason === 'MAX_TOKENS' ? 'AI kehabisan had token sebelum menjawab. Naikkan "Had token output" dalam Konfigurasi AI (cth. 8192 atau lebih).'
        : 'AI tidak memberikan respons (' + reason + '). Sila cuba lagi.', reason === 'MAX_TOKENS' ? 'AI_TRUNCATED' : 'AI_EMPTY');
    }
    var text = textParts.map(function (p) { return p.text; }).join('');
    if (cand.finishReason === 'MAX_TOKENS' && o.json) {
      log(ctx, o.feature, model, 'INVALID', usage, latency, attempts, 'MAX_TOKENS');
      throw new AppError('Respons AI terpotong (had token). Ringkaskan input atau naikkan had token.', 'AI_TRUNCATED');
    }
    log(ctx, o.feature, model, 'SUCCESS', usage, latency, attempts, '');
    return { text: text, usage: { prompt: usage.promptTokenCount || 0, output: usage.candidatesTokenCount || 0, total: usage.totalTokenCount || 0 }, model: model, fallbackFrom: fallbackFrom };
  }

  /** Extracts and parses JSON from model text (tolerates ``` fences / surrounding prose). */
  function parseJson(text) {
    var s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    try { return JSON.parse(s); } catch (e) { /* try to extract */ }
    var a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a > -1 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch (e2) { /* fallthrough */ } }
    throw new AppError('Respons AI bukan JSON yang sah. Sila cuba lagi.', 'AI_INVALID_JSON');
  }

  /**
   * Validates an object against a simple spec: {field: 'string'|'array'|'number'|'object'}.
   * Missing required fields → AI_INVALID_RESPONSE. Strings are trimmed, arrays cleaned.
   */
  function validate(obj, spec, optional) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new AppError('Struktur respons AI tidak sah.', 'AI_INVALID_RESPONSE');
    var out = {}, missing = [];
    Object.keys(spec).forEach(function (k) {
      var v = obj[k], t = spec[k];
      var isOpt = optional && optional.indexOf(k) > -1;
      if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) { if (!isOpt) missing.push(k); out[k] = t === 'array' ? [] : (t === 'number' ? null : ''); return; }
      if (t === 'string') out[k] = Utils.clean(typeof v === 'string' ? v : (Array.isArray(v) ? v.join('\n') : JSON.stringify(v)), 6000);
      else if (t === 'number') { var n = Number(v); if (isNaN(n)) missing.push(k); out[k] = n; }
      else if (t === 'array') out[k] = (Array.isArray(v) ? v : [v]).map(function (x) { return typeof x === 'string' ? Utils.clean(x, 2000) : x; }).filter(function (x) { return x !== '' && x !== null; });
      else out[k] = v;
    });
    if (missing.length) throw new AppError('Respons AI tidak lengkap (' + missing.join(', ') + '). Sila jana semula.', 'AI_INVALID_RESPONSE', { missing: missing });
    return out;
  }

  var RPH_JSON_SHAPE = '{"objectives":[string], "setInduction":string, "activities":[{"langkah":string,"masa":number,"aktiviti":string}], "closure":string, "contentStandard":string, "learningStandard":string}';
  var RPH_RULES = 'objektif bermula "Pada akhir PdP, murid dapat ..." dan boleh diukur; aktiviti berpusatkan murid; gunakan istilah DSKP.';

  function lessonBrief(p, duration) {
    return ['Subjek: ' + s(p.subject, 100), 'Kelas/Tingkatan: ' + (s(p.className, 60) || '-'), 'Tajuk: ' + s(p.topic, 300),
      'Tempoh: ' + duration + ' minit', 'Standard Kandungan: ' + (s(p.contentStandard) || '(tidak diberi – cadangkan yang sesuai)'),
      'Standard Pembelajaran: ' + (s(p.learningStandard) || '(tidak diberi – cadangkan yang sesuai)')].join('\n');
  }

  /** Validates one generated RPH object and maps it to editor-ready text fields. */
  function mapRph(raw, p, duration) {
    var o = validate(raw, { objectives: 'array', setInduction: 'string', activities: 'array', closure: 'string',
      contentStandard: 'string', learningStandard: 'string' }, ['contentStandard', 'learningStandard']);
    var warnings = [];
    var total = 0;
    var steps = o.activities.map(function (a, i) {
      if (typeof a === 'string') return (i + 1) + '. ' + a;
      var m = Number(a.masa) || 0; total += m;
      return 'Langkah ' + (i + 1) + (a.langkah ? ' – ' + Utils.clean(a.langkah, 200) : '') + (m ? ' (' + m + ' minit)' : '') + '\n' + Utils.clean(a.aktiviti || '', 2000);
    });
    if (total > duration) warnings.push('Jumlah masa aktiviti (' + total + ' minit) melebihi tempoh PdP (' + duration + ' minit). Sila semak peruntukan masa.');
    return {
      fields: {
        contentStandard: p.contentStandard ? s(p.contentStandard, 2000) : o.contentStandard,
        learningStandard: p.learningStandard ? s(p.learningStandard, 2000) : o.learningStandard,
        objectives: numbered(o.objectives), setInduction: o.setInduction,
        activities: steps.join('\n\n'), closure: o.closure
      },
      warnings: warnings
    };
  }

  function numbered(arr) { return arr.map(function (x, i) { return (i + 1) + '. ' + (typeof x === 'string' ? x : JSON.stringify(x)); }).join('\n'); }

  function s(v, max) { return Utils.clean(v, max || 1500); }

  var api = {
    parseJson: parseJson, validate: validate,

    status: function () {
      return { enabled: !!Settings.get('ai.enabled'), configured: !!key(), features: features(), model: Settings.get('ai.model') };
    },

    /** AI RPH generator. Returns editor-ready text fields + warnings. */
    generateRph: function (p, ctx) {
      Utils.require(p, ['subject', 'topic'], { subject: 'Subjek', topic: 'Tajuk' });
      var duration = Utils.int(p.duration, 20, 240) || 60;
      var prompt = [
        'Hasilkan Rancangan Pengajaran Harian (RPH) KSSM dalam Bahasa Melayu Malaysia.',
        lessonBrief(p, duration),
        'Tahap murid: ' + (s(p.studentLevel, 100) || 'sederhana'), 'Arahan tambahan guru: ' + (s(p.instructions, 1000) || '-'),
        '',
        'Pulangkan JSON SAHAJA dengan kunci berikut:',
        RPH_JSON_SHAPE,
        'Peraturan: ' + RPH_RULES + ' Jumlah "masa" set induksi + aktiviti + penutup tidak melebihi ' + duration + ' minit.'
      ].join('\n');
      var r = call({ feature: 'rph', parts: [{ text: prompt }], json: true }, ctx);
      var out = mapRph(parseJson(r.text), p, duration);
      return { fields: out.fields, warnings: out.warnings, usage: r.usage, model: r.model };
    },

    /**
     * Daily RPH: generates the RPH of several classes (e.g. all classes on one day) in ONE request.
     * p.items: [{key, subject, className, topic, duration, contentStandard, learningStandard}] (max 8).
     * Returns {items:[{key, fields, warnings, error}]} – one failed item does not fail the others.
     */
    generateDay: function (p, ctx) {
      var items = (Array.isArray(p.items) ? p.items : []).slice(0, 9);
      if (!items.length) throw new AppError('Tiada kelas dipilih.', 'VALIDATION');
      if (items.length > 8) throw new AppError('Maksimum 8 kelas bagi setiap penjanaan.', 'VALIDATION');
      items.forEach(function (it, i) {
        if (!s(it.subject, 100) || !s(it.topic, 300)) throw new AppError('Kelas ' + (i + 1) + ': subjek dan tajuk wajib diisi.', 'VALIDATION');
      });
      var prompt = [
        'Hasilkan ' + items.length + ' Rancangan Pengajaran Harian (RPH) KSSM dalam Bahasa Melayu Malaysia, satu bagi setiap kelas di bawah (guru yang sama, hari yang sama).',
        'Tahap murid: ' + (s(p.studentLevel, 100) || 'sederhana'), 'Arahan tambahan guru: ' + (s(p.instructions, 1000) || '-'), ''
      ].concat(items.map(function (it, i) {
        return '### Kelas ' + (i + 1) + '\n' + lessonBrief(it, Utils.int(it.duration, 20, 240) || 60);
      })).concat([
        '',
        'Pulangkan JSON SAHAJA: {"rph":[ ... ]} dengan TEPAT ' + items.length + ' objek mengikut susunan kelas di atas. Setiap objek ada kunci "kelas" (nombor kelas) dan kunci berikut:',
        RPH_JSON_SHAPE,
        'Peraturan: ' + RPH_RULES + ' Jumlah "masa" setiap RPH tidak melebihi tempoh kelas tersebut. Jika dua kelas mempunyai subjek dan tajuk yang sama, sesuaikan aktiviti dengan kelas masing-masing.'
      ]).join('\n');
      var r = call({ feature: 'rph', parts: [{ text: prompt }], json: true, maxTokens: Math.min(8192 * items.length, 32768) }, ctx);
      var o = parseJson(r.text);
      var list = Array.isArray(o) ? o : (o && Array.isArray(o.rph) ? o.rph : null);
      if (!list) throw new AppError('Struktur respons AI tidak sah.', 'AI_INVALID_RESPONSE');
      var out = items.map(function (it, i) {
        var src = list.filter(function (x) { return x && Number(x.kelas) === i + 1; })[0] || list[i];
        try {
          var m = mapRph(src, it, Utils.int(it.duration, 20, 240) || 60);
          return { key: it.key, fields: m.fields, warnings: m.warnings };
        } catch (e) { return { key: it.key, error: e.message }; }
      });
      if (out.every(function (x) { return x.error; })) throw new AppError(out[0].error, 'AI_INVALID_RESPONSE');
      return { items: out, usage: r.usage, model: r.model };
    },

    /**
     * Reflection generator – grounded strictly in teacher input. Flags any number in the output
     * that the teacher did not provide (possible fabrication).
     */
    reflection: function (p, ctx) {
      var total = Utils.int(p.studentsTotal, 0, 500), achieved = Utils.int(p.studentsAchieved, 0, 500);
      if (total === null || achieved === null) throw new AppError('Sila isi jumlah murid dan bilangan murid yang menguasai objektif.', 'VALIDATION');
      if (achieved > total) throw new AppError('Bilangan murid menguasai melebihi jumlah murid.', 'VALIDATION');
      var notes = s(p.notes, 2000);
      var rec = null;
      if (p.rphId) { rec = RPH.get({ rphId: p.rphId }, ctx); }
      var context = rec ? ['Subjek: ' + rec.subjectName, 'Kelas: ' + rec.className, 'Tajuk: ' + (rec.topic || '-'), 'Objektif: ' + (rec.objectives || '-')].join('\n') : 'Tajuk: ' + (s(p.topic, 300) || '-');
      var prompt = [
        'Tulis refleksi PdP guru (80–150 patah perkataan) dalam Bahasa Melayu yang profesional, berdasarkan FAKTA di bawah SAHAJA.',
        context, 'Jumlah murid: ' + total, 'Murid menguasai objektif: ' + achieved, 'Murid belum menguasai: ' + (total - achieved),
        'Catatan pemerhatian guru: ' + (notes || '(tiada)'),
        '',
        'PENTING: Jangan reka peristiwa, nama murid, peratusan atau angka lain yang tidak diberikan. Jika maklumat tidak mencukupi, kekal umum.',
        'Pulangkan JSON SAHAJA: {"reflection": string, "followUp": string}  (followUp = tindakan susulan yang munasabah untuk murid belum menguasai).'
      ].join('\n');
      var r = call({ feature: 'reflection', parts: [{ text: prompt }], json: true, temperature: 0.4 }, ctx);
      var o = validate(parseJson(r.text), { reflection: 'string', followUp: 'string' }, ['followUp']);
      // Grounding check: every number in the output must come from the input.
      var allowed = {};
      [total, achieved, total - achieved].forEach(function (n) { allowed[String(n)] = true; });
      (notes + ' ' + context).replace(/\d+/g, function (n) { allowed[String(Number(n))] = true; return n; });
      if (total) allowed[String(Math.round(achieved / total * 100))] = true;
      var unknown = [];
      (o.reflection + ' ' + o.followUp).replace(/\d+/g, function (n) { if (!allowed[String(Number(n))] && unknown.indexOf(n) === -1) unknown.push(n); return n; });
      var warnings = unknown.length ? ['Refleksi AI menyebut angka yang tidak anda berikan (' + unknown.join(', ') + '). Semak dan buang jika tidak tepat.'] : [];
      return { reflection: o.reflection, followUp: o.followUp, warnings: warnings, studentsNotAchieved: total - achieved, usage: r.usage };
    },

    /** Quality checker – returns suggestions only (never approves). */
    quality: function (p, ctx) {
      var r0 = p.rphId ? RPH.get({ rphId: p.rphId }, ctx) : (p.data || {});
      var fields = ['topic', 'contentStandard', 'learningStandard', 'objectives', 'setInduction', 'activities', 'closure', 'reflection'];
      var body = fields.map(function (f) { return (RPH_FIELD_LABELS[f] || f) + ': ' + (s(r0[f], 2500) || '(kosong)'); }).join('\n');
      var dur = r0.startTime && r0.endTime ? (Utils.timeToMinutes(r0.endTime) - Utils.timeToMinutes(r0.startTime)) : null;
      var prompt = [
        'Analisis kualiti RPH berikut' + (dur ? ' (tempoh ' + dur + ' minit)' : '') + '. Beri cadangan penambahbaikan yang spesifik, bukan kelulusan.',
        body, '',
        'Nilai aspek: Kejelasan objektif; Penjajaran SP–objektif; Penjajaran objektif–aktiviti; Kesesuaian aktiviti; Peruntukan masa; Kualiti refleksi.',
        'Pulangkan JSON SAHAJA: {"summary": string, "score": number (1-5), "items":[{"aspect":string,"rating":"BAIK"|"SEDERHANA"|"PERLU_PENAMBAHBAIKAN","comment":string,"suggestion":string}]}'
      ].join('\n');
      var r = call({ feature: 'quality', parts: [{ text: prompt }], json: true, temperature: 0.3 }, ctx);
      var o = validate(parseJson(r.text), { summary: 'string', score: 'number', items: 'array' });
      var ratings = ['BAIK', 'SEDERHANA', 'PERLU_PENAMBAHBAIKAN'];
      o.items = o.items.filter(function (i) { return i && typeof i === 'object' && i.aspect; }).map(function (i) {
        return { aspect: Utils.clean(i.aspect, 100), rating: ratings.indexOf(i.rating) > -1 ? i.rating : 'SEDERHANA', comment: Utils.clean(i.comment, 800), suggestion: Utils.clean(i.suggestion, 800) };
      });
      if (!o.items.length) throw new AppError('Respons AI tidak lengkap. Sila cuba lagi.', 'AI_INVALID_RESPONSE');
      o.score = Math.max(1, Math.min(5, Math.round(o.score)));
      o.disclaimer = 'Cadangan AI sahaja – bukan keputusan kelulusan. Penyemak dan guru membuat penilaian akhir.';
      o.usage = r.usage;
      return o;
    },

    /** Teaching assistant chat (plain text). */
    chat: function (p, ctx) {
      var MODES = {
        activities: 'Cadangkan aktiviti PdP yang menarik dan berpusatkan murid.', kbat: 'Cadangkan soalan KBAT (aras mengaplikasi, menganalisis, menilai, mencipta) beserta skema ringkas.',
        pak21: 'Cadangkan aktiviti PAK21 (cth. Gallery Walk, Think-Pair-Share, Round Table) dengan langkah pelaksanaan.', remedial: 'Cadangkan aktiviti pemulihan untuk murid lemah.',
        enrichment: 'Cadangkan aktiviti pengayaan untuk murid cemerlang.', differentiate: 'Adaptasikan aktiviti untuk murid berkebolehan berbeza (rendah, sederhana, tinggi).',
        materials: 'Cadangkan bahan bantu mengajar (BBM) yang praktikal dan mudah disediakan.', free: ''
      };
      var mode = MODES[p.mode] !== undefined ? p.mode : 'free';
      var message = s(p.message, 2000);
      if (!message && mode === 'free') throw new AppError('Sila taip soalan anda.', 'VALIDATION');
      var c = p.context || {};
      var history = (Array.isArray(p.history) ? p.history : []).slice(-6).map(function (h) {
        return (h.role === 'ai' ? 'Pembantu: ' : 'Guru: ') + s(h.text, 1500);
      }).join('\n');
      var prompt = [
        MODES[mode], 'Konteks – Subjek: ' + (s(c.subject, 100) || '-') + '; Kelas: ' + (s(c.className, 60) || '-') + '; Tajuk: ' + (s(c.topic, 300) || '-'),
        history ? 'Perbualan terdahulu:\n' + history : '', 'Soalan guru: ' + (message || '(ikut arahan di atas)'),
        'Jawab dengan ringkas dan tersusun (gunakan senarai bernombor / tajuk kecil). Bahasa Melayu Malaysia.'
      ].filter(String).join('\n');
      var r = call({ feature: 'chat', parts: [{ text: prompt }], json: false, temperature: 0.7, maxTokens: 2048 }, ctx);
      var reply = Utils.clean(r.text, 8000);
      if (!reply) throw new AppError('AI tidak memberikan jawapan. Cuba lagi.', 'AI_EMPTY');
      return { reply: reply, usage: r.usage };
    },

    /** OCR/AI timetable extraction from image or PDF (result must be human-verified). */
    extractTimetable: function (p, ctx) {
      var mime = String(p.mimeType || '');
      if (!/^image\/(png|jpe?g|webp)$/.test(mime) && mime !== 'application/pdf') throw new AppError('Jenis fail tidak disokong untuk pengekstrakan AI.', 'VALIDATION');
      var prompt = [
        'Ini ialah jadual waktu mengajar guru sekolah menengah Malaysia' + (p.teacherName ? ' (guru: ' + s(p.teacherName, 100) + ')' : '') + '.',
        'Ekstrak SETIAP sesi mengajar. Gabungkan waktu berturut-turut bagi subjek & kelas yang sama. Abaikan rehat/perhimpunan.',
        'Masa dalam format 24 jam HH:mm. Hari dalam Bahasa Melayu (Ahad, Isnin, Selasa, Rabu, Khamis, Jumaat, Sabtu).',
        'Pulangkan JSON SAHAJA: {"teacher": string, "sessions":[{"day":string,"startTime":string,"endTime":string,"subject":string,"className":string,"room":string}]}',
        'Jangan teka – jika sel tidak jelas, tetap masukkan dengan nilai yang dibaca.'
      ].join('\n');
      var r = call({ feature: 'timetable', parts: [{ inline_data: { mime_type: mime, data: String(p.base64).replace(/^data:[^,]+,/, '') } }, { text: prompt }], json: true, temperature: 0.1, maxTokens: 8192 }, ctx);
      var o = validate(parseJson(r.text), { teacher: 'string', sessions: 'array' }, ['teacher']);
      o.sessions = o.sessions.filter(function (x) { return x && typeof x === 'object'; }).slice(0, 80).map(function (x) {
        return { day: Utils.clean(x.day, 20), startTime: Utils.clean(x.startTime, 10), endTime: Utils.clean(x.endTime, 10), subject: Utils.clean(x.subject, 100), className: Utils.clean(x.className, 60), room: Utils.clean(x.room, 40) };
      });
      if (!o.sessions.length) throw new AppError('Tiada sesi dikesan dalam fail. Cuba imej yang lebih jelas atau masukkan secara manual.', 'AI_NO_DATA');
      return o;
    },

    /**
     * Reads an RPT (Rancangan Pengajaran Tahunan) – PDF/image (inline) or extracted text – into week rows.
     * The result must be verified by the teacher before it is saved.
     */
    extractRpt: function (p, ctx) {
      var parts = [];
      if (p.text) parts.push({ text: 'Kandungan dokumen RPT:\n' + String(p.text).slice(0, 150000) });
      else {
        var mime = String(p.mimeType || '');
        if (!/^image\/(png|jpe?g|webp)$/.test(mime) && mime !== 'application/pdf') throw new AppError('Jenis fail tidak disokong untuk pengekstrakan AI.', 'VALIDATION');
        parts.push({ inline_data: { mime_type: mime, data: String(p.base64).replace(/^data:[^,]+,/, '') } });
      }
      var prompt = [
        'Ini ialah Rancangan Pengajaran Tahunan (RPT) KSSM sekolah menengah Malaysia' + (p.subject ? ' bagi subjek ' + s(p.subject, 100) : '') + (p.form ? ', Tingkatan ' + s(p.form, 5) : '') + '.',
        'Ekstrak SETIAP baris minggu. Bagi setiap baris berikan: minggu mula & minggu akhir (nombor; "M1-M2" → 1 dan 2; satu minggu → sama), tema/bidang, tajuk/unit,',
        'Standard Kandungan (kod + pernyataan, cth. "2.1 Daya") dan Standard Pembelajaran (setiap SP pada baris baharu dengan kod, cth. "2.1.1 Menerangkan ...").',
        'Salin teks seperti dalam dokumen – JANGAN reka, ringkaskan atau tambah standard. Abaikan minggu cuti / peperiksaan yang tiada standard.',
        'Pulangkan JSON SAHAJA: {"entries":[{"mingguMula":number,"mingguAkhir":number,"tema":string,"tajuk":string,"standardKandungan":string,"standardPembelajaran":string}]}'
      ].join('\n');
      parts.push({ text: prompt });
      var r = call({ feature: 'rpt', parts: parts, json: true, temperature: 0.1, maxTokens: 32768 }, ctx);
      var o = validate(parseJson(r.text), { entries: 'array' });
      var entries = o.entries.filter(function (x) { return x && typeof x === 'object'; }).map(function (x) {
        var w = RPT.parseWeeks(String(x.mingguMula || '') + '-' + String(x.mingguAkhir || x.mingguMula || ''));
        return { weekFrom: w ? w.from : null, weekTo: w ? w.to : null, theme: Utils.clean(x.tema, 500), topic: Utils.clean(x.tajuk, 300),
          contentStandard: Utils.clean(x.standardKandungan, 3000), learningStandard: Utils.clean(x.standardPembelajaran, 5000) };
      });
      if (!entries.length) throw new AppError('Tiada baris minggu dikesan dalam RPT. Cuba fail yang lebih jelas atau isi secara manual.', 'AI_NO_DATA');
      return { entries: entries, usage: r.usage };
    },

    /** DSKP (PDF / image / Word text) → [{theme, topic, contentStandard, learningStandard}] – one item per SP. */
    extractDskp: function (p, ctx) {
      var parts = [];
      if (p.text) parts.push({ text: 'Kandungan dokumen DSKP:\n' + String(p.text).slice(0, 150000) });
      else {
        var mime = String(p.mimeType || '');
        if (!/^image\/(png|jpe?g|webp)$/.test(mime) && mime !== 'application/pdf') throw new AppError('Jenis fail tidak disokong untuk pengekstrakan AI.', 'VALIDATION');
        parts.push({ inline_data: { mime_type: mime, data: String(p.base64).replace(/^data:[^,]+,/, '') } });
      }
      var prompt = [
        'Ini ialah Dokumen Standard Kurikulum dan Pentaksiran (DSKP) KSSM' + (p.subject ? ' bagi subjek ' + s(p.subject, 100) : '') + (p.form ? ', Tingkatan ' + s(p.form, 5) : '') + '.',
        'Ekstrak SEMUA Standard Pembelajaran. Bagi setiap Standard Pembelajaran (SP) berikan tema/bidang pembelajaran, tajuk/unit,',
        'Standard Kandungan induknya (kod + pernyataan, cth. "2.1 Daya") dan SP itu sendiri (kod + pernyataan, cth. "2.1.1 Menerangkan maksud daya").',
        'Satu objek bagi setiap SP. Salin teks seperti dalam dokumen – JANGAN reka, ringkaskan atau tambah standard. Abaikan Standard Prestasi dan nota guru.',
        'Pulangkan JSON SAHAJA: {"items":[{"tema":string,"tajuk":string,"standardKandungan":string,"standardPembelajaran":string}]}'
      ].join('\n');
      parts.push({ text: prompt });
      var r = call({ feature: 'dskp', parts: parts, json: true, temperature: 0.1, maxTokens: 32768 }, ctx);
      var o = validate(parseJson(r.text), { items: 'array' });
      var items = o.items.filter(function (x) { return x && typeof x === 'object'; }).map(function (x) {
        return { theme: Utils.clean(x.tema, 300), topic: Utils.clean(x.tajuk, 300), contentStandard: Utils.clean(x.standardKandungan, 1000), learningStandard: Utils.clean(x.standardPembelajaran, 1500) };
      }).filter(function (x) { return x.contentStandard && x.learningStandard; });
      if (!items.length) throw new AppError('Tiada Standard Kandungan / Standard Pembelajaran dikesan dalam DSKP. Cuba fail yang lebih jelas atau isi secara manual.', 'AI_NO_DATA');
      return { items: items, usage: r.usage };
    },

    /* ---------------- administration ---------------- */

    config: function () {
      var k = key();
      return { configured: !!k, keyHint: k ? '••••' + k.slice(-4) : '', enabled: !!Settings.get('ai.enabled'), model: Settings.get('ai.model'), defaultModel: DEFAULT_MODEL,
        temperature: Settings.get('ai.temperature'), maxOutputTokens: Settings.get('ai.maxOutputTokens'), dailyLimitPerUser: Settings.get('ai.dailyLimitPerUser'),
        features: features(), systemPrompt: Settings.get('ai.systemPrompt') };
    },

    saveConfig: function (p, ctx) {
      if (p.apiKey) {
        var k = cleanKey(p.apiKey);
        if (!/^[A-Za-z0-9_.\-]{20,300}$/.test(k)) throw new AppError('Format kunci API tidak sah. Salin hanya kunci (cth. bermula "AIza…") dari Google AI Studio, tanpa ruang atau teks lain.', 'VALIDATION');
        PropertiesService.getScriptProperties().setProperty(PROP.GEMINI_API_KEY, k);
        Audit.log(ctx, 'AI_KEY_UPDATE', 'SCRIPT_PROPERTIES', 'GEMINI_API_KEY', { keyHint: '••••' + k.slice(-4) });
      }
      if (p.removeKey) {
        PropertiesService.getScriptProperties().deleteProperty(PROP.GEMINI_API_KEY);
        Audit.log(ctx, 'AI_KEY_REMOVE', 'SCRIPT_PROPERTIES', 'GEMINI_API_KEY', null);
      }
      var values = {};
      ['enabled', 'model', 'temperature', 'maxOutputTokens', 'dailyLimitPerUser', 'systemPrompt', 'features'].forEach(function (f) {
        if (p[f] !== undefined) values['ai.' + f] = p[f];
      });
      if (values['ai.model'] !== undefined && !/^[a-z0-9.\-]{3,60}$/i.test(String(values['ai.model']))) throw new AppError('Nama model tidak sah.', 'VALIDATION');
      if (Object.keys(values).length) Settings.update({ values: values }, ctx);
      return api.config();
    },

    testConnection: function (p, ctx) {
      var r = call({ feature: null, parts: [{ text: 'Balas dengan JSON {"ok": true, "mesej": "Sambungan berjaya"}' }], json: true, maxTokens: 2048, temperature: 0, showDetail: true }, null);
      var o = parseJson(r.text);
      return { ok: o.ok === true, message: o.mesej || 'OK', model: r.model, fallbackFrom: r.fallbackFrom, usage: r.usage };
    },

    /** Models this key may use for generateContent (from Google's ListModels). */
    listModels: function () {
      if (!key()) throw new AppError('Simpan kunci API dahulu.', 'AI_NOT_CONFIGURED');
      var res, code = 0, detail = '';
      try {
        res = UrlFetchApp.fetch(ENDPOINT.replace(/\/$/, '') + '?pageSize=1000', { method: 'get', headers: { 'x-goog-api-key': key() }, muteHttpExceptions: true });
        code = res.getResponseCode();
      } catch (e) { detail = e.message; }
      if (code !== 200) {
        if (res) { try { detail = JSON.parse(res.getContentText()).error.message; } catch (e) { detail = String(res.getContentText()).slice(0, 240); } }
        throw new AppError(explain(code, detail, '', true), 'AI_API_ERROR', { httpCode: code });
      }
      var models = (JSON.parse(res.getContentText()).models || []).filter(function (m) {
        return (m.supportedGenerationMethods || []).indexOf('generateContent') > -1 && /gemini/i.test(m.name) && !/embedding|aqa|imagen|tts|image|audio|live|robotics|computer-use/i.test(m.name);
      }).map(function (m) {
        var id = String(m.name).replace(/^models\//, '');
        return { id: id, name: m.displayName || id, description: Utils.clean(m.description || '', 200), outputTokenLimit: m.outputTokenLimit || null, preview: /preview|exp/i.test(id), alias: /latest/i.test(id) };
      });
      models.sort(function (a, b) { return (b.alias - a.alias) || (a.preview - b.preview) || (b.id < a.id ? -1 : 1); });
      return { models: models, defaultModel: DEFAULT_MODEL };
    },

    logs: function (p) {
      var today = Utils.today(), month = today.slice(0, 7);
      var users = Utils.indexBy(DB.all('USERS'), 'userId');
      var rows = DB.all('AI_GENERATION_LOGS').sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
      var agg = { today: { requests: 0, tokens: 0, errors: 0 }, month: { requests: 0, tokens: 0, errors: 0 }, byFeature: {} };
      rows.forEach(function (l) {
        var d = String(l.createdAt);
        [['today', d.slice(0, 10) === today], ['month', d.slice(0, 7) === month]].forEach(function (x) {
          if (!x[1]) return;
          agg[x[0]].requests++; agg[x[0]].tokens += l.totalTokens || 0; if (l.status !== 'SUCCESS') agg[x[0]].errors++;
        });
        if (d.slice(0, 7) === month) agg.byFeature[l.feature || 'test'] = (agg.byFeature[l.feature || 'test'] || 0) + 1;
      });
      return { summary: agg, rows: rows.slice(0, 200).map(function (l) { l.userName = users[l.userId] ? users[l.userId].name : l.userId; return l; }) };
    }
  };
  return api;
})();
