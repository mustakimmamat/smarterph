/** Canned Gemini-format responses for the local dev server (--fake-ai). Clearly marked as simulated. */
'use strict';
const wrap = (obj) => ({ code: 200, body: { candidates: [{ content: { parts: [{ text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 400, totalTokenCount: 600 } } });
function handler(url, params) {
  const p = JSON.parse(params.payload || '{}');
  const text = (p.contents && p.contents[0].parts.map((x) => x.text || '').join(' ')) || '';
  if (text.includes('"objectives"')) return wrap({ objectives: ['[SIMULASI] Pada akhir PdP, murid dapat menerangkan konsep utama.', 'Pada akhir PdP, murid dapat menyelesaikan 3 soalan berkaitan.'], successCriteria: ['Murid boleh menerangkan konsep dengan betul.', 'Murid boleh menjawab sekurang-kurangnya 2 daripada 3 soalan.'], setInduction: 'Guru menayangkan video pendek dan mengemukakan soalan rangsangan.', activities: [{ langkah: 'Perbincangan', masa: 15, aktiviti: 'Murid berbincang dalam kumpulan.' }, { langkah: 'Aktiviti', masa: 25, aktiviti: 'Murid menjalankan tugasan berstruktur.' }, { langkah: 'Pembentangan', masa: 10, aktiviti: 'Gallery Walk.' }], closure: 'Rumusan oleh murid; refleksi exit ticket.', strategies: ['Pembelajaran koperatif', 'Inkuiri'], materials: ['Video', 'Lembaran kerja'], pak21: ['Think-Pair-Share', 'Gallery Walk'], kbat: ['Menganalisis', 'Menilai'], emk: ['Kreativiti dan inovasi'], assessment: ['Pemerhatian', 'Lembaran kerja'], differentiation: { pemulihan: 'Lembaran kerja asas berpandu.', pengayaan: 'Soalan KBAT tambahan.' }, contentStandard: '', learningStandard: '' });
  if (text.includes('"reflection"')) return wrap({ reflection: '[SIMULASI] Objektif pembelajaran dicapai oleh majoriti murid. Murid yang belum menguasai akan dibimbing semula.', followUp: 'Latihan pengukuhan pada sesi berikutnya.' });
  if (text.includes('"items"')) return wrap({ summary: '[SIMULASI] RPH tersusun; beberapa aspek boleh diperkukuh.', score: 4, items: [{ aspect: 'Kejelasan objektif', rating: 'BAIK', comment: 'Objektif boleh diukur.', suggestion: 'Nyatakan kriteria kuantitatif.' }, { aspect: 'Peruntukan masa', rating: 'SEDERHANA', comment: 'Masa aktiviti padat.', suggestion: 'Kurangkan masa pembentangan.' }] });
  if (text.includes('"sessions"')) return wrap({ teacher: 'Demo', sessions: [{ day: 'Isnin', startTime: '07:30', endTime: '08:30', subject: 'Fizik', className: '4 Al-Biruni', room: '' }] });
  if (text.includes('"ok"')) return wrap({ ok: true, mesej: 'Sambungan berjaya (simulasi)' });
  return wrap('[SIMULASI] Berikut cadangan:\n1. Aktiviti Think-Pair-Share.\n2. Gallery Walk dengan kad soalan KBAT.\n3. Kuiz ringkas sebagai penutup.');
}
module.exports = { handler };
