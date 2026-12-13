/**
 * Code.js – Web App entry points, HTML include mechanism, client API endpoint,
 * editor-run utilities and time-driven jobs.
 */

/** Serves the single-page application. */
function doGet(e) {
  var tpl = HtmlService.createTemplateFromFile('frontend/index');
  tpl.appName = APP.NAME;
  tpl.version = APP.VERSION;
  return tpl.evaluate()
    .setTitle(APP.NAME + ' – ' + APP.SCHOOL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=5')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

/** Template include: <?!= include('frontend/css/main') ?> */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/**
 * Single client endpoint: google.script.run.api(JSON.stringify({action, payload, token})).
 * Returns a JSON string to avoid google.script.run serialisation quirks (Dates, undefined).
 */
function api(requestJson) {
  var req;
  try { req = typeof requestJson === 'string' ? JSON.parse(requestJson) : requestJson; }
  catch (e) { return JSON.stringify({ ok: false, error: { code: 'BAD_REQUEST', message: 'Permintaan tidak sah.' } }); }
  return JSON.stringify(routeRequest_(req));
}

/* ------------------------------------------------------------------ */
/* Run these from the Apps Script editor                               */
/* ------------------------------------------------------------------ */

/** Creates missing sheets/columns and seeds reference data. Safe to run repeatedly. */
function initializeDatabase() {
  var report = DB.ensureSchema();
  var roles = Auth.seedRoles();
  var settings = Settings.seed();
  Files.ensureFolders();
  var summary = { sheetsCreated: report.created, columnsAdded: report.columnsAdded, rolesAdded: roles.roles, permissionsAdded: roles.permissions, settingsAdded: settings };
  console.log(JSON.stringify(summary, null, 2));
  return summary;
}

/** Stores the Gemini key in Script Properties from the editor: setGeminiApiKey('AIza...') */
function setGeminiApiKey(key) {
  if (!key) throw new Error('Kunci diperlukan');
  PropertiesService.getScriptProperties().setProperty(PROP.GEMINI_API_KEY, String(key).trim());
  return 'Kunci Gemini disimpan dalam Script Properties.';
}

/** Binds the app to a spreadsheet (when the script is standalone). */
function setSpreadsheetId(id) {
  SpreadsheetApp.openById(id); // throws if not accessible
  PropertiesService.getScriptProperties().setProperty(PROP.SPREADSHEET_ID, id);
  return 'SPREADSHEET_ID disimpan.';
}

/* ------------------------------------------------------------------ */
/* Time-driven jobs (installed from Admin → Sandaran / Tetapan)         */
/* ------------------------------------------------------------------ */

function dailyReminderJob() {
  try { return Notify.dailyReminders(); } catch (e) { console.error('dailyReminderJob: ' + e.message); }
}

/** Weekly e-mail to teachers whose RPH for the current week are incomplete (notifications.weeklyEmailEnabled). */
function weeklyIncompleteEmailJob() {
  try { return Notify.weeklyIncompleteJob(); } catch (e) { console.error('weeklyIncompleteEmailJob: ' + e.message); }
}

function weeklyBackupJob() {
  try {
    if (!Settings.get('backup.enabled')) return 'disabled';
    return Backup.create({ note: 'Automatik mingguan' }, null);
  } catch (e) { console.error('weeklyBackupJob: ' + e.message); }
}
