/** Builds a realistic test school through the public API (same path the UI uses). */
'use strict';
const { loadBackend } = require('./gas-mocks');
const { okRes } = require('./harness');

function setupSchool(options = {}) {
  const env = loadBackend(options);
  const { call } = env;
  okRes(call('auth.setup', { name: 'Pentadbir Sistem', email: 'admin@sekolah.edu.my', password: 'Admin1234' }), 'setup');
  const admin = okRes(call('auth.login', { email: 'admin@sekolah.edu.my', password: 'Admin1234' }), 'admin login');
  const A = admin.token;
  const save = (table, data) => okRes(call('master.save', { table, data }, A), 'master ' + table);
  const depSains = save('DEPARTMENTS', { code: 'SAINS', name: 'Sains & Matematik' });
  const depBahasa = save('DEPARTMENTS', { code: 'BAHASA', name: 'Bahasa' });
  const pFizik = save('SUBJECT_PANELS', { code: 'FIZ', name: 'Panitia Fizik', departmentId: depSains.departmentId });
  const pBM = save('SUBJECT_PANELS', { code: 'BM', name: 'Panitia Bahasa Melayu', departmentId: depBahasa.departmentId });
  const sFizik = save('SUBJECTS', { code: 'FIZ', name: 'Fizik', panelId: pFizik.panelId });
  const sBM = save('SUBJECTS', { code: 'BM', name: 'Bahasa Melayu', panelId: pBM.panelId });
  const c4a = save('CLASSES', { name: '4 Al-Biruni', form: 4, studentCount: 30 });
  const c4b = save('CLASSES', { name: '4 Ibnu Sina', form: 4, studentCount: 28 });
  const mkUser = (u) => okRes(call('users.save', Object.assign({ password: 'Guru12345', isTeacher: true }, u), A), 'user ' + u.email);
  const users = {
    guru1: mkUser({ name: 'Cikgu Aminah', email: 'aminah@sekolah.edu.my', roleId: 'TEACHER', departmentId: depSains.departmentId, panelId: pFizik.panelId }),
    guru2: mkUser({ name: 'Cikgu Badrul', email: 'badrul@sekolah.edu.my', roleId: 'TEACHER', departmentId: depBahasa.departmentId, panelId: pBM.panelId }),
    kp: mkUser({ name: 'Cikgu Kamal (KP Fizik)', email: 'kamal@sekolah.edu.my', roleId: 'KETUA_PANITIA', departmentId: depSains.departmentId, panelId: pFizik.panelId }),
    pk: mkUser({ name: 'Puan Pentadbiran', email: 'pk@sekolah.edu.my', roleId: 'PK_PENTADBIRAN' }),
    reviewer: mkUser({ name: 'Encik Penyemak', email: 'penyemak@sekolah.edu.my', roleId: 'REVIEWER' })
  };
  const login = (email, pw) => okRes(call('auth.login', { email, password: pw || 'Guru12345' }), 'login ' + email).token;
  const tokens = { admin: A };
  Object.keys(users).forEach(k => { tokens[k] = login(users[k].email); });
  const ids = { depSains, depBahasa, pFizik, pBM, sFizik, sBM, c4a, c4b };
  return Object.assign(env, { tokens, users, ids, login });
}
module.exports = { setupSchool };
