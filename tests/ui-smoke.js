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
  guru: ['dashboard', 'rph', 'rph-day', 'rph-calendar', 'timetable', 'ai', 'ai?t=refl', 'ai?t=quality', 'ai?t=chat', 'reflection', 'materials', 'calendar', 'my-reports', 'notifications', 'profile'],
  kp: ['m-dashboard', 'review', 'monitoring', 'departments', 'panels', 'review-history', 'approval', 'reports', 'reports?type=COMPLIANCE', 'reports?type=MISSING', 'reports?type=REVIEW', 'reports?type=PANEL'],
  pk: ['m-dashboard', 'school-calendar', 'announcements', 'reports?type=MONTHLY_SCHOOL', 'reports?type=DEPARTMENT', 'monitoring'],
  admin: ['users', 'roles', 'reviewers', 'admin-timetables', 'master/SUBJECTS', 'master/CLASSES', 'master/DEPARTMENTS', 'master/SUBJECT_PANELS', 'academic', 'settings', 'ai-config', 'audit', 'database', 'backup']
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
