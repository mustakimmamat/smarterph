/** Canned Gemini-format responses for the local dev server (--fake-ai). Clearly marked as simulated. */
'use strict';
const wrap = (obj) => ({ code: 200, body: { candidates: [{ content: { parts: [{ text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 400, totalTokenCount: 600 } } });
function handler(url, params) {
  if (/\/models\?/.test(url)) return { code: 200, body: { models: [{ name: 'models/gemini-flash-latest', displayName: '[SIMULASI] Gemini Flash Latest', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-flash-lite-latest', displayName: '[SIMULASI] Gemini Flash-Lite Latest', supportedGenerationMethods: ['generateContent'] }] } };
  const p = JSON.parse(params.payload || '{}');
  const text = (p.contents && p.contents[0].parts.map((x) => x.text || '').join(' ')) || '';
  const many = text.match(/TEPAT (\d+) objek/);
  if (many) return wrap({ rph: Array.from({ length: +many[1] }, (_, i) => ({ kelas: i + 1, objectives: ['[SIMULASI] Pada akhir PdP, murid dapat menerangkan konsep utama kelas ' + (i + 1) + '.'], setInduction: 'Soalan rangsangan.', activities: [{ langkah: 'Perbincangan', masa: 20, aktiviti: 'Murid berbincang dalam kumpulan.' }, { langkah: 'Pembentangan', masa: 20, aktiviti: 'Gallery Walk.' }], closure: 'Rumusan.', contentStandard: '', learningStandard: '' })) });
  if (text.includes('"items"') && text.includes('standardKandungan')) {
    const it = (tj, sk, sp) => ({ tema: tj.includes('Cahaya') ? '[SIMULASI] Tema 3: Cahaya' : '[SIMULASI] Tema 2: Gelombang', tajuk: tj, standardKandungan: sk, standardPembelajaran: sp });
    return wrap({ items: [
      it('[SIMULASI] 5.0 Gelombang', '5.1 Asas Gelombang', '5.1.1 Memerihalkan gelombang'),
      it('[SIMULASI] 5.0 Gelombang', '5.1 Asas Gelombang', '5.1.2 Membandingkan gelombang melintang dan membujur'),
      it('[SIMULASI] 5.0 Gelombang', '5.2 Pelembapan dan Resonans', '5.2.1 Menerangkan pelembapan'),
      it('[SIMULASI] 5.0 Gelombang', '5.2 Pelembapan dan Resonans', '5.2.2 Menerangkan resonans'),
      it('[SIMULASI] 6.0 Cahaya', '6.1 Pembiasan Cahaya', '6.1.1 Menerangkan pembiasan cahaya')] });
  }
  if (text.includes('"entries"') && text.includes('standardKandungan')) {
    const wk = (a, b, tj, sk, sp) => ({ mingguMula: a, mingguAkhir: b, tema: '[SIMULASI] Tema contoh', tajuk: tj, standardKandungan: sk, standardPembelajaran: sp });
    return wrap({ entries: [
      wk(38, 39, '[SIMULASI] 5.0 Gelombang', '5.1 Asas Gelombang', '5.1.1 Memerihalkan gelombang\n5.1.2 Membandingkan gelombang melintang dan membujur'),
      wk(40, 40, '[SIMULASI] 5.0 Gelombang', '5.2 Pelembapan dan Resonans', '5.2.1 Menerangkan pelembapan\n5.2.2 Menerangkan resonans'),
      wk(41, 42, '[SIMULASI] 5.0 Gelombang', '5.3 Pantulan Gelombang', '5.3.1 Menerangkan pantulan gelombang')] });
  }
  if (text.includes('"objectives"')) return wrap({ objectives: ['[SIMULASI] Pada akhir PdP, murid dapat menerangkan konsep utama.', 'Pada akhir PdP, murid dapat menyelesaikan 3 soalan berkaitan.'], setInduction: 'Guru menayangkan video pendek dan mengemukakan soalan rangsangan.', activities: [{ langkah: 'Perbincangan', masa: 15, aktiviti: 'Murid berbincang dalam kumpulan.' }, { langkah: 'Aktiviti', masa: 25, aktiviti: 'Murid menjalankan tugasan berstruktur.' }, { langkah: 'Pembentangan', masa: 10, aktiviti: 'Gallery Walk.' }], closure: 'Rumusan oleh murid; refleksi exit ticket.', strategies: ['Pembelajaran koperatif', 'Inkuiri'], materials: ['Video', 'Lembaran kerja'], pak21: ['Think-Pair-Share', 'Gallery Walk'], kbat: ['Menganalisis', 'Menilai'], emk: ['Kreativiti dan inovasi'], assessment: ['Pemerhatian', 'Lembaran kerja'], differentiation: { pemulihan: 'Lembaran kerja asas berpandu.', pengayaan: 'Soalan KBAT tambahan.' }, contentStandard: '', learningStandard: '' });
  if (text.includes('"reflection"')) return wrap({ reflection: '[SIMULASI] Objektif pembelajaran dicapai oleh majoriti murid. Murid yang belum menguasai akan dibimbing semula.', followUp: 'Latihan pengukuhan pada sesi berikutnya.' });
  if (text.includes('"items"')) return wrap({ summary: '[SIMULASI] RPH tersusun; beberapa aspek boleh diperkukuh.', score: 4, items: [{ aspect: 'Kejelasan objektif', rating: 'BAIK', comment: 'Objektif boleh diukur.', suggestion: 'Nyatakan kriteria kuantitatif.' }, { aspect: 'Peruntukan masa', rating: 'SEDERHANA', comment: 'Masa aktiviti padat.', suggestion: 'Kurangkan masa pembentangan.' }] });
  if (text.includes('"sessions"')) return wrap({ teacher: 'Demo', sessions: [{ day: 'Isnin', startTime: '07:30', endTime: '08:30', subject: 'Fizik', className: '4 Al-Biruni', room: '' }] });
  if (text.includes('"ok"')) return wrap({ ok: true, mesej: 'Sambungan berjaya (simulasi)' });
  return wrap('[SIMULASI] Berikut cadangan:\n1. Aktiviti Think-Pair-Share.\n2. Gallery Walk dengan kad soalan KBAT.\n3. Kuiz ringkas sebagai penutup.');
}
module.exports = { handler };
