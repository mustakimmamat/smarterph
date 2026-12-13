#!/usr/bin/env node
/**
 * UI smoke test (Playwright + local dev server with DEMO data and simulated AI).
 * Logs in as each demo role, opens every page the role may see, and fails on:
 *  - uncaught page errors / console errors
 *  - the in-app error state (".state.error")
 * Also exercises key workflows (RPH edit+submit, review approve, AI generate) and takes screenshots
 * at desktop / tablet / mobile widths into tests/screenshots/.
 *
 *   node tests/ui-smoke.js            (starts its own dev server on a free port)
 */
'use strict';
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { chromium } = require('playwright');

const PORT = 8000 + Math.floor(Math.random() * 900);
const BASE = `http://localhost:${PORT}/`;
const SHOTS = path.join(__dirname, 'screenshots');
fs.mkdirSync(SHOTS, { recursive: true });

const ACCOUNTS = {
  guru: 'aminah@demo.sekolah.my', kp: 'kamal@demo.sekolah.my', pk: 'pk@demo.sekolah.my', admin: 'admin@demo.sekolah.my'
};
const PAGES = {
  guru: ['dashboard', 'rph', 'rph-day', 'rph-calendar', 'timetable', 'rpt', 'ai', 'ai?t=refl', 'ai?t=quality', 'ai?t=chat', 'reflection', 'materials', 'calendar', 'my-reports', 'notifications', 'profile'],
  kp: ['m-dashboard', 'review', 'monitoring', 'departments', 'panels', 'review-history', 'approval', 'dskp', 'reports', 'reports?type=COMPLIANCE', 'reports?type=MISSING', 'reports?type=REVIEW', 'reports?type=PANEL'],
  pk: ['m-dashboard', 'school-calendar', 'announcements', 'reports?type=MONTHLY_SCHOOL', 'reports?type=DEPARTMENT', 'monitoring'],
  admin: ['users', 'roles', 'reviewers', 'admin-timetables', 'master/SUBJECTS', 'master/CLASSES', 'dskp', 'master/DEPARTMENTS', 'master/SUBJECT_PANELS', 'academic', 'settings', 'ai-config', 'audit', 'database', 'backup']
};

let failures = 0, passes = 0;
const ok = (name) => { passes++; console.log('  ✓ ' + name); };
const fail = (name, why) => { failures++; console.log('  ✗ ' + name + '\n      ' + why); };

async function waitIdle(page) {
  await page.waitForTimeout(150);
  await page.waitForFunction(() => !document.querySelector('#view .skeleton') && !document.querySelector('.spinner'), null, { timeout: 15000 }).catch(() => {});
}

async function login(page, email) {
  await page.goto(BASE);
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(BASE);
  await page.waitForSelector('#li-email', { timeout: 15000 });
  await page.fill('#li-email', email);
  await page.fill('#li-pass', 'Demo1234');
  await page.click('#form-login button[type=submit]');
  await page.waitForSelector('#view', { timeout: 15000 });
  await waitIdle(page);
}

async function visit(page, errors, route, label) {
  errors.length = 0;
  await page.evaluate((r) => { location.hash = '#/' + r; }, route);
  await page.waitForTimeout(100);
  await waitIdle(page);
  const state = await page.evaluate(() => {
    const e = document.querySelector('#view .state.error');
    const denied = document.querySelector('#view .state h3');
    return { error: e ? e.innerText : '', denied: denied && /Akses tidak dibenarkan/.test(denied.innerText), len: document.querySelector('#view').innerText.length };
  });
  if (errors.length) return fail(label, errors.join(' | '));
  if (state.error) return fail(label, 'error state: ' + state.error.replace(/\s+/g, ' '));
  if (state.denied) return fail(label, 'access denied');
  if (state.len < 20) return fail(label, 'page appears empty');
  ok(label);
}

(async () => {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'tools', 'devserver.js'), '--demo', '--fake-ai', '--port', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; }); server.stderr.on('data', (d) => { serverLog += d; });
  for (let i = 0; i < 60 && !/dev server/.test(serverLog); i++) await new Promise((r) => setTimeout(r, 250));

  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push('console: ' + m.text()); });
    page.on('dialog', (d) => d.dismiss());

    for (const role of Object.keys(PAGES)) {
      console.log(`\n[${role}] ${ACCOUNTS[role]}`);
      await login(page, ACCOUNTS[role]);
      ok('login');
      for (const r of PAGES[role]) await visit(page, errors, r, r);
    }

    /* ---------- workflow: teacher fills and submits an RPH using AI ---------- */
    console.log('\n[workflow] guru: AI generate + save + submit');
    await login(page, ACCOUNTS.guru);
    errors.length = 0;
    await page.evaluate(() => { location.hash = '#/rph'; });
    await waitIdle(page);
    const rows = await page.$$('#view tbody tr.clickable');
    let rowLink = null;
    for (const r of rows) { const t = await r.innerText(); if (/Belum diisi|Draf/.test(t)) { rowLink = r; break; } }
    if (!rowLink) fail('open RPH from list', 'no editable (Belum diisi / Draf) RPH rows in list this week');
    else {
      await rowLink.click();
      await page.waitForSelector('#btn-ai-gen', { timeout: 10000 }).catch(() => {});
      await waitIdle(page);
      const canEdit = await page.$('#btn-ai-gen');
      if (!canEdit) fail('editor opens', 'AI button not found (record may not be editable)');
      else {
        ok('editor opens');
        await page.fill('form [name=topic]', 'Daya dan Gerakan');
        await page.click('#btn-ai-gen');
        await page.waitForSelector('.modal [data-gen]');
        await page.click('.modal [data-gen]');
        await page.waitForSelector('.modal [data-over]', { timeout: 15000 });
        await page.screenshot({ path: path.join(SHOTS, 'ai-generate-desktop.png') });
        await page.click('.modal [data-over]');
        await page.waitForSelector('.modal [data-ok]'); await page.click('.modal [data-ok]');
        await page.waitForTimeout(800);
        const filled = await page.$eval('form [name=objectives]', (e) => e.value.length);
        filled > 10 ? ok('AI suggestions applied to editor') : fail('AI suggestions applied', 'objectives empty');
        // The simulated AI leaves the curriculum standards empty (they come from the DSKP, not from AI) and the
        // demo RPH of the current week may not have them: fill the required standards like a teacher would.
        for (const [name, val] of [['contentStandard', '2.1 Daya'], ['learningStandard', '2.1.1 Menerangkan daya']]) {
          const el = await page.$(`form [name=${name}]`);
          if (el && !(await el.inputValue()).trim()) await el.fill(val);
        }
        const submit = await page.$('#btn-submit');
        if (submit) {
          await submit.click();
          const confirmBtn = await page.waitForSelector('.modal [data-ok]', { timeout: 5000 }).catch(() => null);
          if (confirmBtn) await confirmBtn.click();
          await page.waitForTimeout(1200); await waitIdle(page);
          const status = await page.evaluate(() => document.querySelector('#view').innerText);
          /Dihantar|Dalam semakan/.test(status) ? ok('RPH submitted') : fail('RPH submitted', 'status text not found' + (errors.length ? ': ' + errors.join(' | ') : ''));
        } else fail('submit button', 'not found');
      }
    }

    /* ---------- workflow: KP reviews and approves ---------- */
    console.log('\n[workflow] kp: review + approve');
    await login(page, ACCOUNTS.kp);
    errors.length = 0;
    await page.evaluate(() => { location.hash = '#/review'; });
    await waitIdle(page);
    const qrow = await page.$('#view tbody tr.clickable');
    if (!qrow) fail('weekly review queue has items', 'empty queue');
    else {
      await qrow.click(); await waitIdle(page);
      const hash = await page.evaluate(() => location.hash);
      /^#\/review-week\/[^/]+\/\d{4}-\d{2}-\d{2}$/.test(hash) ? ok('queue row opens the teacher week (' + hash + ')') : fail('week page', hash);
      await page.screenshot({ path: path.join(SHOTS, 'review-week-desktop.png') });
      const cards = await page.$$('.wk-card .wk-dec');
      const sub = await page.$('#submit');
      if (!cards.length || !sub) fail('week decision controls', `cards=${cards.length} submit=${!!sub}`);
      else {
        ok(`week page lists ${cards.length} reviewable RPH`);
        if (cards.length > 1) {
          await page.click('.wk-card .wk-dec input[value=return]');
          await page.fill('.wk-card .wk-note textarea', 'Sila perincikan objektif.');
        }
        await page.fill('#cm', 'Baik. Teruskan.');
        await sub.click(); await page.click('.modal [data-ok]');
        await page.waitForTimeout(1200); await waitIdle(page);
        const left = (await page.$$('.wk-card .wk-dec')).length;
        errors.length ? fail('week decision', errors.join(' | ')) : left === 0 ? ok('week decided in one action') : fail('week decision', left + ' still pending');
      }
      await page.evaluate(() => { location.hash = '#/review'; }); await waitIdle(page);
      await page.click('#mode [data-mode=list]'); await waitIdle(page);
      (await page.$('#view tbody tr')) ? ok('individual list view still available') : fail('list view', 'no rows');
    }

    /* ---------- Apps Script iframe: navigation must stay inside the sandboxed frame ---------- */
    console.log('\n[iframe] navigation inside a cross-origin sandboxed frame (as served by Apps Script)');
    {
      const fp = await ctx.newPage();
      const ferr = [];
      fp.on('pageerror', (e) => ferr.push(e.message));
      await fp.goto(BASE + 'frame');
      const f = fp.frameLocator('#sandboxFrame');
      await f.locator('#li-email').fill(ACCOUNTS.kp); await f.locator('#li-pass').fill('Demo1234');
      await f.locator('#form-login button[type=submit]').click();
      await f.locator('#nav a').first().waitFor({ timeout: 15000 });
      const check = async (label, act, expectTitle) => {
        await act(); await fp.waitForTimeout(1200);
        const inFrame = !!(await fp.$('#sandboxFrame')) && /\/frame$/.test(fp.url());
        const title = inFrame ? await f.locator('#page-title').textContent().catch(() => '') : '';
        const len = inFrame ? (await f.locator('#view').innerText().catch(() => '')).length : 0;
        if (!inFrame) fail(label, 'top window navigated away from the app: ' + fp.url());
        else if (expectTitle && title !== expectTitle) fail(label, `page title "${title}", expected "${expectTitle}"`);
        else if (len < 20) fail(label, 'blank page');
        else ok(label);
        return inFrame;
      };
      const navs = [['Semakan RPH', 'Semakan RPH'], ['Pemantauan Guru', 'Pemantauan Guru'], ['Laporan & Analitik', 'Laporan & Analitik']];
      let alive = true;
      for (const [link, title] of navs) if (alive) alive = await check('sidebar link: ' + link, () => f.locator('#nav a', { hasText: link }).click(), title);
      if (alive) alive = await check('portal tab: Guru', () => f.locator('[data-portal="TEACHER"]').click(), 'Papan Pemuka Guru');
      if (alive) alive = await check('sidebar link: Jadual Waktu', () => f.locator('#nav a', { hasText: 'Jadual Waktu' }).click(), 'Jadual Waktu');
      if (alive) alive = await check('in-page tab: Senarai Sesi', () => f.locator('.tabs [data-t="list"]').click(), 'Jadual Waktu');
      if (alive) alive = await check('in-page link to another page', async () => { await f.locator('#nav a', { hasText: 'Takwim Sekolah' }).click(); }, 'Takwim Sekolah');
      if (alive) alive = await check('portal tab: Pengurusan', () => f.locator('[data-portal="MANAGEMENT"]').click(), 'Papan Pemuka Pengurusan');
      if (ferr.length) fail('iframe page errors', ferr.join(' | '));
      await fp.close();
    }

    /* ---------- strict browser privacy: sessionStorage throws inside the Apps Script iframe ---------- */
    console.log('\n[startup] browser blocks storage in the iframe (strict cookie policy)');
    {
      const sctx = await browser.newContext({ viewport: { width: 1366, height: 860 } });
      await sctx.addInitScript(() => { Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('Access is denied for this document.', 'SecurityError'); } }); });
      const sp = await sctx.newPage();
      await sp.goto(BASE + 'frame');
      const f = sp.frameLocator('#sandboxFrame');
      const shown = await f.locator('#li-email').waitFor({ timeout: 10000 }).then(() => true).catch(() => false);
      if (!shown) fail('login page appears (no endless spinner)', 'still on: ' + (await f.locator('#app').innerText().catch(() => '')).slice(0, 120));
      else {
        ok('login page appears (no endless spinner)');
        await f.locator('#li-email').fill(ACCOUNTS.guru); await f.locator('#li-pass').fill('Demo1234');
        await f.locator('#form-login button[type=submit]').click();
        const inApp = await f.locator('#nav a').first().waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
        inApp ? ok('login works without storage') : fail('login works without storage', 'did not reach the app');
        if (inApp) {
          await f.locator('#nav a', { hasText: 'RPH Saya' }).click(); await sp.waitForTimeout(1200);
          (await f.locator('#page-title').textContent()) === 'RPH Saya' ? ok('navigation works without storage') : fail('navigation works without storage', 'page did not change');
        }
      }
      await sctx.close();
    }

    /* ---------- workflow: RPT upload (AI) → SK/SP filled in the RPH of that school week ---------- */
    console.log('\n[workflow] guru: RPT upload + automatic SK/SP');
    {
      await login(page, ACCOUNTS.guru);
      errors.length = 0;
      await page.evaluate(() => { location.hash = '#/rpt'; }); await waitIdle(page);
      const info = await page.$eval('#view .alert', (e) => e.innerText).catch(() => '');
      /Minggu semasa: Minggu 40/.test(info) ? ok('current school week shown (Minggu 40)') : fail('current school week shown', info.slice(0, 120));
      await page.click('#up');
      await page.waitForSelector('.modal #r-sub');
      const fiz = await page.$$eval('.modal #r-sub option', (os) => (os.find((o) => o.textContent === 'Fizik') || {}).value);
      await page.selectOption('.modal #r-sub', fiz); await page.selectOption('.modal #r-form', '4');
      await page.setInputFiles('.modal #file', { name: 'RPT-Fizik-T4.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 demo') });
      const rows = await page.waitForSelector('.modal .rpt-tbl tbody tr', { timeout: 20000 }).then(() => page.$$eval('.modal .rpt-tbl tbody tr', (r) => r.length)).catch(() => 0);
      rows === 3 ? ok('AI rows shown for verification (3 weeks)') : fail('AI rows shown for verification', rows + ' rows');
      if (rows) {
        await page.fill('.modal .rpt-tbl tbody tr:nth-child(2) [data-k="learningStandard"]', '5.2.1 Menerangkan pelembapan\n5.2.2 Menerangkan resonans\n5.2.3 Contoh resonans (suntingan guru)');
        await page.waitForTimeout(400); await page.screenshot({ path: path.join(SHOTS, 'rpt-verify-desktop.png') });
        await page.click('.modal [data-ok]');
        const t = await page.waitForSelector('.toast', { timeout: 10000 }).then((e) => e.innerText()).catch(() => '');
        /RPT disimpan/.test(t) ? ok('RPT saved: ' + t.trim()) : fail('RPT saved', t || 'no toast');
        await waitIdle(page);
        (await page.$$eval('#mine tbody tr', (r) => r.length).catch(() => 0)) === 1 ? ok('RPT listed under "RPT saya"') : fail('RPT listed', 'not in table');
        await page.screenshot({ path: path.join(SHOTS, 'rpt-desktop.png') });
        await page.evaluate(() => { location.hash = '#/rph'; }); await waitIdle(page);
        const target = await page.$$eval('#view tbody tr.clickable', (trs) => trs.findIndex((tr) => /M40/.test(tr.innerText) && /4 (Al-Biruni|Ibnu Sina)/.test(tr.innerText) && /Belum diisi|Draf/.test(tr.innerText)));
        if (target < 0) fail('editable form-4 RPH in Minggu 40', 'none in list');
        else {
          ok('RPH list shows school week (M40)');
          await (await page.$$('#view tbody tr.clickable'))[target].click();
          await page.waitForSelector('#rph-form', { timeout: 10000 }); await waitIdle(page);
          await page.waitForFunction(() => /RPT Minggu 40/.test((document.querySelector('#rpt-box') || {}).innerText || ''), null, { timeout: 8000 }).catch(() => {});
          const box = await page.$eval('#rpt-box', (e) => e.innerText).catch(() => '');
          const sk = await page.$eval('form [name=contentStandard]', (e) => e.value);
          const sp = await page.$eval('form [name=learningStandard]', (e) => e.value);
          /RPT Minggu 40/.test(box) ? ok('editor: "diambil daripada RPT Minggu 40"') : fail('editor RPT banner', box || 'empty');
          sk === '5.2 Pelembapan dan Resonans' && /suntingan guru/.test(sp) ? ok("SK & SP filled from RPT (with the teacher's edit)") : fail('SK & SP filled', JSON.stringify({ sk, sp }));
          const head = await page.$eval('.page-head p', (e) => e.innerText);
          /Minggu 40/.test(head) ? ok('editor header shows Minggu 40') : fail('editor header week', head);
          await page.fill('form [name=contentStandard]', '5.2 Pelembapan (disunting)');
          await page.click('#btn-save'); await page.waitForTimeout(800);
          await page.screenshot({ path: path.join(SHOTS, 'rph-editor-rpt-desktop.png') });
          await page.evaluate(() => location.reload()); await page.waitForSelector('#rph-form', { timeout: 15000 }); await waitIdle(page); await page.waitForTimeout(600);
          (await page.$eval('form [name=contentStandard]', (e) => e.value)) === '5.2 Pelembapan (disunting)' ? ok('teacher edit kept after reload (not overwritten by RPT)') : fail('teacher edit kept', 'overwritten');
        }
      }
      if (errors.length) fail('RPT workflow errors', errors.join(' | '));
      await login(page, ACCOUNTS.admin);
      await page.evaluate(() => { location.hash = '#/academic'; }); await waitIdle(page);
      await page.waitForFunction(() => /Minggu 43/.test((document.querySelector('#weeks') || {}).innerText || ''), null, { timeout: 8000 }).catch(() => {});
      /Minggu 1[\s\S]*Minggu 43/.test(await page.$eval('#weeks', (e) => e.innerText).catch(() => '')) ? ok('academic config lists Minggu 1 … 43') : fail('academic week list', 'missing');
      await page.$eval('#weeks', (e) => e.scrollIntoView()); await page.screenshot({ path: path.join(SHOTS, 'academic-weeks-desktop.png') });
    }

    /* ---------- workflow: KP uploads DSKP → teacher picks Tajuk / SK / SP from dropdowns ---------- */
    console.log('\n[workflow] KP: DSKP upload → guru: DSKP dropdowns in RPH');
    {
      await login(page, ACCOUNTS.kp);
      errors.length = 0;
      await page.evaluate(() => { location.hash = '#/dskp'; }); await waitIdle(page);
      (await page.$('#sidebar a[href="#/dskp"]')) ? ok('KP sees "DSKP Subjek" in the menu') : fail('DSKP nav item', 'missing');
      await page.click('#up');
      await page.waitForSelector('.modal #d-sub');
      const subs = await page.$$eval('.modal #d-sub option', (os) => os.filter((o) => o.value).map((o) => o.textContent));
      subs.length === 1 && subs[0] === 'Fizik' ? ok('KP Fizik can only choose Fizik') : fail('KP subject list', subs.join(','));
      await page.selectOption('.modal #d-sub', { label: 'Fizik' }); await page.selectOption('.modal #d-form', '4');
      await page.setInputFiles('.modal #file', { name: 'DSKP-Fizik-T4.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 demo') });
      const rows = await page.waitForSelector('.modal .rpt-tbl tbody tr', { timeout: 20000 }).then(() => page.$$eval('.modal .rpt-tbl tbody tr', (r) => r.length)).catch(() => 0);
      rows === 5 ? ok('AI read 5 SP for verification') : fail('DSKP rows for verification', rows + ' rows');
      await page.waitForTimeout(400); await page.screenshot({ path: path.join(SHOTS, 'dskp-verify-desktop.png') });
      await page.click('.modal [data-ok]');
      const t = await page.waitForSelector('.toast', { timeout: 10000 }).then((e) => e.innerText()).catch(() => '');
      /DSKP disimpan/.test(t) ? ok('DSKP saved: ' + t.trim()) : fail('DSKP saved', t || 'no toast');
      await waitIdle(page);
      (await page.$$eval('#tbl tbody tr', (r) => r.length).catch(() => 0)) === 1 ? ok('DSKP listed') : fail('DSKP listed', 'not in table');
      await page.screenshot({ path: path.join(SHOTS, 'dskp-desktop.png') });
      if (errors.length) fail('DSKP upload errors', errors.join(' | '));

      await login(page, ACCOUNTS.guru);
      errors.length = 0;
      await page.evaluate(() => { location.hash = '#/rph'; }); await waitIdle(page);
      const target = await page.$$eval('#view tbody tr.clickable', (trs) => trs.findIndex((tr) => /Fizik/.test(tr.innerText) && /4 (Al-Biruni|Ibnu Sina)/.test(tr.innerText) && /Belum diisi|Draf/.test(tr.innerText)));
      if (target < 0) fail('editable Fizik form-4 RPH', 'none in list');
      else {
        await (await page.$$('#view tbody tr.clickable'))[target].click();
        await page.waitForSelector('#rph-form', { timeout: 10000 }); await waitIdle(page);
        const sel = await page.waitForSelector('#dskp-box select[data-dk="t"]', { timeout: 8000 }).catch(() => null);
        if (!sel) fail('DSKP dropdowns in editor', await page.$eval('#dskp-box', (e) => e.innerText).catch(() => 'no box'));
        else {
          const opts = await page.$$eval('#dskp-box select[data-dk="t"] option', (os) => os.map((o) => o.textContent));
          opts.length === 3 ? ok('Tajuk dropdown lists 2 topics from DSKP') : fail('Tajuk options', opts.join(' | '));
          await page.selectOption('#dskp-box select[data-dk="t"]', '1');
          await page.waitForTimeout(200);
          const v = await page.evaluate(() => ({ topic: document.querySelector('form [name=topic]').value, sk: document.querySelector('form [name=contentStandard]').value }));
          /6\.0 Cahaya/.test(v.topic) && v.sk === '6.1 Pembiasan Cahaya' ? ok('Tajuk + single SK written into RPH') : fail('Tajuk/SK written', JSON.stringify(v));
          await page.selectOption('#dskp-box select[data-dk="p"]', '0');
          const sp = await page.$eval('form [name=learningStandard]', (e) => e.value);
          sp === '6.1.1 Menerangkan pembiasan cahaya' ? ok('SP written into RPH') : fail('SP written', sp);
          /Belum disimpan/.test(await page.$eval('#save-state', (e) => e.innerText)) ? ok('choice marks the RPH unsaved (autosave picks it up)') : fail('dirty after DSKP choice', 'not dirty');
          await page.$eval('#dskp-box', (e) => e.scrollIntoView({ block: 'center' })); await page.waitForTimeout(300);
          await page.screenshot({ path: path.join(SHOTS, 'rph-editor-dskp-desktop.png') });
          await page.click('#btn-save'); await page.waitForTimeout(800);
          const date = await page.$eval('form [name=date]', (e) => e.value);
          await page.evaluate((d) => { location.hash = '#/rph-day/' + d; }, date); await waitIdle(page);
          const n = await page.waitForSelector('.day-card .dskp-picker', { timeout: 8000 }).then(() => page.$$eval('.day-card .dskp-picker', (x) => x.length)).catch(() => 0);
          n ? ok('daily page cards show DSKP dropdowns (' + n + ')') : fail('daily DSKP dropdowns', 'none');
          const none = await page.$$eval('.day-card .dskp-none', (x) => x.map((e) => e.innerText)).catch(() => []);
          none.every((t) => /DSKP belum dimuat naik/.test(t)) ? ok('subjects without DSKP say so (' + none.length + ')') : fail('no-DSKP note', none.join(' | '));
          await page.screenshot({ path: path.join(SHOTS, 'rph-day-dskp-desktop.png') });
        }
      }
      if (errors.length) fail('DSKP picker errors', errors.join(' | '));
    }

    /* ---------- workflow: teacher self-registration → admin approval → login ---------- */
    console.log('\n[workflow] self-registration + approval');
    {
      const rc = await browser.newContext({ viewport: { width: 1366, height: 860 } });
      const rp = await rc.newPage();
      const rerr = [];
      rp.on('pageerror', (e) => rerr.push(e.message));
      await rp.goto(BASE);
      await rp.waitForSelector('#li-email', { timeout: 15000 });
      const link = await rp.waitForSelector('#reg-link-wrap:not(.hidden) #reg-link', { timeout: 10000 }).catch(() => null);
      if (!link) fail('login page shows "Daftar akaun"', 'link not visible');
      else {
        ok('login page shows "Daftar akaun"');
        await link.click();
        await rp.waitForSelector('#form-register');
        await rp.waitForFunction(() => document.querySelectorAll('#rg-dep option').length > 1, null, { timeout: 10000 }).catch(() => {});
        const email = `ui-${Date.now()}@demo.sekolah.my`;
        await rp.fill('#rg-name', 'Cikgu Ujian UI'); await rp.fill('#rg-email', email);
        await rp.selectOption('#rg-dep', { index: 1 }).catch(() => {});
        await rp.fill('#rg-pass', 'Ujian1234'); await rp.fill('#rg-pass2', 'Lain1234');
        await rp.click('#form-register button[type=submit]');
        (await rp.$('#rg-pass2')) && (await rp.$eval('#rg-pass2', (e) => e.closest('.field').classList.contains('invalid'))) ? ok('password mismatch caught on the form') : fail('password mismatch caught', 'not flagged');
        await rp.fill('#rg-pass2', 'Ujian1234');
        await rp.click('#form-register button[type=submit]');
        const msg = await rp.waitForSelector('#register-ok:not(.hidden)', { timeout: 10000 }).then((e) => e.innerText()).catch(() => '');
        /diluluskan|kelulusan/.test(msg) ? ok('registration submitted (awaiting approval)') : fail('registration submitted', 'no success message: ' + msg);
        await rp.screenshot({ path: path.join(SHOTS, 'register-desktop.png') });
        await rp.click('#back-login');
        await rp.fill('#li-email', email); await rp.fill('#li-pass', 'Ujian1234');
        await rp.click('#form-login button[type=submit]');
        const err = await rp.waitForSelector('#login-error:not(.hidden)', { timeout: 10000 }).then((e) => e.innerText()).catch(() => '');
        /kelulusan/.test(err) ? ok('pending account cannot log in') : fail('pending account cannot log in', err || 'no error shown');
        // admin approves
        await login(page, ACCOUNTS.admin);
        (await page.$('#btn-notif')) ? fail('notification bell removed', 'still in topbar') : ok('notification bell removed from topbar');
        await page.evaluate(() => { location.hash = '#/users'; }); await waitIdle(page);
        const approve = await page.$(`#pending-reg [data-pending] [data-approve]`);
        if (!approve) fail('pending registration listed for admin', 'no pending card');
        else {
          ok('pending registration listed for admin');
          await page.screenshot({ path: path.join(SHOTS, 'users-pending-desktop.png') });
          const row = await page.$$eval('#pending-reg [data-pending]', (els, em) => { const r = els.find((x) => x.innerText.includes(em)); return r ? r.dataset.pending : null; }, email);
          await page.click(`[data-approve="${row}"]`);
          await page.waitForTimeout(1200); await waitIdle(page);
          await rp.fill('#li-email', email); await rp.fill('#li-pass', 'Ujian1234');
          await rp.click('#form-login button[type=submit]');
          const inApp = await rp.waitForSelector('#nav a', { timeout: 15000 }).then(() => true).catch(() => false);
          inApp ? ok('approved teacher can log in') : fail('approved teacher can log in', 'did not reach the app');
        }
      }
      if (rerr.length) fail('registration page errors', rerr.join(' | '));
      await rc.close();
    }

    /* ---------- workflow: e-mail teachers with incomplete RPH this week ---------- */
    console.log('\n[workflow] kp: e-mail teachers with incomplete RPH');
    {
      await login(page, ACCOUNTS.kp);
      errors.length = 0;
      await page.evaluate(() => { location.hash = '#/monitoring'; }); await waitIdle(page);
      await page.click('#mail-incomplete');
      await page.waitForFunction(() => { const b = document.querySelector('#ie-body'); return b && !b.querySelector('.skeleton,.spinner') && b.innerText.length > 20; }, null, { timeout: 15000 }).catch(() => {});
      const txt = await page.$eval('#ie-body', (e) => e.innerText).catch(() => '');
      const n = await page.$$eval('.ie-t:checked', (e) => e.length).catch(() => 0);
      if (/telah melengkapkan RPH/.test(txt)) ok('preview: everyone complete (nothing to send)');
      else if (!n) fail('incomplete-RPH preview', 'no teachers listed: ' + txt.slice(0, 120));
      else {
        ok(`preview lists ${n} teacher(s) with incomplete RPH`);
        await page.waitForTimeout(500); await page.screenshot({ path: path.join(SHOTS, 'email-incomplete-desktop.png') });
        await page.click('.modal [data-send]');
        await page.waitForSelector('.modal [data-ok]'); await page.click('.modal:last-of-type [data-ok]');
        const toast = await page.waitForSelector('.toast', { timeout: 10000 }).then((e) => e.innerText()).catch(() => '');
        /e-mel peringatan dihantar/.test(toast) ? ok('e-mails sent: ' + toast.trim()) : fail('e-mails sent', toast || 'no toast');
      }
      if (errors.length) fail('monitoring e-mail errors', errors.join(' | '));
    }

    /* ---------- responsive screenshots ---------- */
    console.log('\n[responsive] screenshots');
    const sizes = { desktop: { width: 1440, height: 900 }, tablet: { width: 820, height: 1180 }, mobile: { width: 390, height: 844 } };
    const shots = [['guru', 'dashboard'], ['guru', 'rph'], ['guru', 'timetable'], ['kp', 'm-dashboard'], ['kp', 'review'], ['admin', 'users']];
    for (const [sz, vp] of Object.entries(sizes)) {
      const c2 = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 });
      const p2 = await c2.newPage();
      const errs = [];
      p2.on('pageerror', (e) => errs.push(e.message));
      let current = '';
      for (const [role, route] of shots) {
        if (current !== role) { await login(p2, ACCOUNTS[role]); current = role; }
        await p2.evaluate((r) => { location.hash = '#/' + r; }, route);
        await waitIdle(p2); await p2.waitForTimeout(400);
        const overflow = await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        await p2.screenshot({ path: path.join(SHOTS, `${route}-${sz}.png`), fullPage: false });
        overflow > 2 ? fail(`${route} @${sz}`, `horizontal page overflow ${overflow}px`) : ok(`${route} @${sz}`);
      }
      if (errs.length) fail(`page errors @${sz}`, errs.join(' | '));
      await c2.close();
    }
  } catch (e) {
    fail('unexpected', e.stack || String(e));
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(`\n${passes} passed, ${failures} failed. Screenshots: ${SHOTS}`);
  process.exit(failures ? 1 : 0);
})();
