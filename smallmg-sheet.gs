/**
 * Small-CSP MG — opt-in + progress tracking and acceptance register. Built on the WIOM sheet tracker (one script, one spreadsheet, ONE TAB PER CREATIVE)
 *
 * Beacon from the HTML (references/sheet-tracker.js):
 *   ?flow=&event=&uid=&app=CSP|TECH&page=&screen=&lang=&oid=&x=&txt=&t=
 *   x = short structured extra (reason keys, answer); txt = free text the user typed
 *
 * THE OPEN-ID PARAMETER IS `oid`, NEVER `sid` — script.google.com reserves `sid`
 * and answers HTTP 400 before doGet runs (looks exactly like a permissions error).
 *
 * ADD A CREATIVE = add one entry to PAGES. Events are an allowlist per page:
 * an unknown page returns `bad-page`, an unknown event `bad-event`, so a typo
 * can't open a silent funnel. 'view' and 'screen' are sent automatically by the
 * tracker — keep them in every allowlist.
 *
 * SETUP
 *   1. New Google Sheet → Extensions → Apps Script → paste ALL of this → Save.
 *   2. Run `testWrite` once from the editor (grants auth, creates the tabs).
 *   3. Deploy → New deployment → Web app → Execute as: Me · Who has access: ANYONE.
 *      (wiom.in Workspace may block "Anyone" — then deploy from a personal Gmail.)
 *   4. Copy the /exec URL into SHEET_URL in the HTML.
 * REDEPLOY after any edit: Deploy → Manage deployments → ✏️ → Version: NEW VERSION.
 *   "New deployment" mints a DIFFERENT /exec URL and the live HTML keeps the old one.
 *
 * ?action=ping              → bound sheet, runs-as, tabs, can_write (does NOT log a row)
 * ?action=stats[&callback=] → per page / app / day counts, unique users; JSONP for dashboards
 */
var PAGES = {
  smallmg_optin:    { tab: 'OptIn',    events: { view: 1, screen: 1, accepted: 1, not_now: 1, callback: 1, reconsider: 1, close: 1, lang: 1, left_without_action: 1 } },
  smallmg_progress: { tab: 'Progress', events: { view: 1, screen: 1, lang: 1 } }
};
/* ── Small-CSP MG additions ──────────────────────────────────────────────────────
   Ops tab: Shamshul types one row per phone acceptance:
     csp_id | accepted_at (YYYY-MM-DD HH:MM, IST) | called_by | note
   ?action=register  → CSV csp_id,accepted_at,source — first app 'accepted' per CSP (server time) + Ops rows.
                       refresh.py reads this (secret ACCEPT_CSV_URL). The earliest acceptance per CSP wins there.
   ?action=callbacks → CSV of CSPs who asked for a call, with first ask time and whether they accepted since.
   ─────────────────────────────────────────────────────────────────────────────── */
var OPS_TAB = 'Ops';
var OPS_HEADER = ['csp_id', 'accepted_at (YYYY-MM-DD HH:MM IST)', 'called_by', 'note'];
function ops_(ss) {
  var sh = ss.getSheetByName(OPS_TAB);
  if (!sh) {
    sh = ss.insertSheet(OPS_TAB);
    sh.appendRow(OPS_HEADER);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, OPS_HEADER.length).setFontWeight('bold');
    sh.getRange('B:B').setNumberFormat('@');
  }
  return sh;
}
function ymd_(v, tz, fmt) {
  if (v && typeof v.getTime === 'function') return Utilities.formatDate(v, tz, fmt);
  return String(v || '').trim();
}
function firstEvents_(ss, event) {
  var tz = ss.getSpreadsheetTimeZone(), sh = ss.getSheetByName(PAGES.smallmg_optin.tab), out = {}, order = [];
  if (!sh || sh.getLastRow() < 2) return { map: out, order: order };
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();
  for (var i = 0; i < v.length; i++) {
    var uid = String(v[i][2] || '').trim().toLowerCase();
    if (String(v[i][4]) !== event || !uid || TEST_UIDS[uid]) continue;
    var when = ymd_(v[i][0], tz, 'yyyy-MM-dd') + ' ' + ymd_(v[i][1], tz, 'HH:mm').substring(0, 5);
    if (!out[uid]) { out[uid] = when; order.push(uid); }
  }
  return { map: out, order: order };
}
function csv_(rows) {
  var s = '';
  for (var i = 0; i < rows.length; i++) s += rows[i].join(',') + String.fromCharCode(10);
  return ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.CSV);
}
function register_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), tz = ss.getSpreadsheetTimeZone(), rows = [['csp_id', 'accepted_at', 'source']];
  var app = firstEvents_(ss, 'accepted');
  for (var i = 0; i < app.order.length; i++) rows.push([app.order[i], app.map[app.order[i]], 'app']);
  var sh = ops_(ss);
  if (sh.getLastRow() > 1) {
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
    for (var j = 0; j < v.length; j++) {
      var id = String(v[j][0] || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      var at = ymd_(v[j][1], tz, 'yyyy-MM-dd HH:mm');
      if (id && at && !TEST_UIDS[id]) rows.push([id, at.substring(0, 16), 'ops']);
    }
  }
  return csv_(rows);
}
function callbacks_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), rows = [['csp_id', 'asked_at', 'accepted_since']];
  var cb = firstEvents_(ss, 'callback'), acc = firstEvents_(ss, 'accepted');
  var sh = ops_(ss);
  if (sh.getLastRow() > 1) {
    var v = sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues();
    for (var j = 0; j < v.length; j++) {
      var id = String(v[j][0] || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      if (id && v[j][1]) acc.map[id] = 'ops';
    }
  }
  for (var i = 0; i < cb.order.length; i++) {
    var u = cb.order[i];
    rows.push([u, cb.map[u], acc.map[u] ? 'yes' : 'no']);
  }
  return csv_(rows);
}
var HEADER = ['date', 'time (IST)', 'uid', 'app', 'event', 'page', 'screen', 'lang', 'open_id', 't', 'extra', 'text'];
var TEST_UIDS = { a0a0b1: 1, unknown: 1 };   /* excluded from unique counts in stats */

function out_(body, cb) {
  if (cb) return ContentService.createTextOutput(cb + '(' + body + ')').setMimeType(ContentService.MimeType.JAVASCRIPT);
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}
function tab_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(HEADER);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, HEADER.length).setFontWeight('bold');
  }
  return sh;
}

function doGet(e) {
 try {
  var p = (e && e.parameter) || {};
  var action = String(p.action || '');
  var cb = p.callback ? String(p.callback).replace(/[^\w.$]/g, '') : '';

  if (action === 'register') return register_();
  if (action === 'callbacks') return callbacks_();

  if (action === 'ping') {
    var o = { ok: true, pages: {} }, k;
    for (k in PAGES) if (PAGES.hasOwnProperty(k)) o.pages[k] = PAGES[k].tab;
    try {
      var s0 = SpreadsheetApp.getActiveSpreadsheet();
      o.bound_to = s0.getName(); o.file_id = s0.getId(); o.tabs = [];
      var all = s0.getSheets();
      for (var z = 0; z < all.length; z++) o.tabs.push(all[z].getName());
    } catch (e0) { o.ok = false; o.read_error = String(e0 && e0.message || e0); }
    try { o.runs_as = Session.getEffectiveUser().getEmail(); } catch (e1) { o.runs_as = 'unknown'; }
    try { tab_(SpreadsheetApp.getActiveSpreadsheet(), '_ping').getRange(2, 1).setValue(new Date()); o.can_write = true; }
    catch (e2) { o.can_write = false; o.write_error = String(e2 && e2.message || e2); }
    return out_(JSON.stringify(o), cb);
  }

  if (action === 'stats') {
    var ss0 = SpreadsheetApp.getActiveSpreadsheet();
    var res = { updated: new Date().toISOString(), by_page: {} };
    for (var pg in PAGES) if (PAGES.hasOwnProperty(pg)) {
      var b = { rows: 0, events: {}, users_by_event: {}, users: 0, by_app: {}, by_day: {} };
      var seenU = {}, seenE = {}, seenD = {};
      var sh0 = ss0.getSheetByName(PAGES[pg].tab);
      if (sh0 && sh0.getLastRow() > 1) {
        var v = sh0.getRange(2, 1, sh0.getLastRow() - 1, 5).getValues();
        for (var i = 0; i < v.length; i++) {
          var d = v[i][0];
          var ds = (d && typeof d.getTime === 'function') ? Utilities.formatDate(d, 'Asia/Kolkata', 'yyyy-MM-dd') : String(d);
          var id = String(v[i][2] || ''), ap = String(v[i][3] || 'CSP'), ev = String(v[i][4] || '');
          if (!ev) continue;
          b.rows++;
          b.events[ev] = (b.events[ev] || 0) + 1;
          if (!b.by_app[ap]) b.by_app[ap] = {};
          b.by_app[ap][ev] = (b.by_app[ap][ev] || 0) + 1;
          if (!b.by_day[ds]) b.by_day[ds] = {};
          if (!b.by_day[ds][ev]) b.by_day[ds][ev] = { events: 0, users: 0 };
          b.by_day[ds][ev].events++;
          if (!id || TEST_UIDS[id]) continue;
          if (!seenU[id]) { seenU[id] = 1; b.users++; }
          if (!seenE[ev + '|' + id]) { seenE[ev + '|' + id] = 1; b.users_by_event[ev] = (b.users_by_event[ev] || 0) + 1; }
          if (!seenD[ds + '|' + ev + '|' + id]) { seenD[ds + '|' + ev + '|' + id] = 1; b.by_day[ds][ev].users++; }
        }
      }
      res.by_page[pg] = b;
    }
    return out_(JSON.stringify(res), cb);
  }

  var page = String(p.page || '').trim().toLowerCase();
  if (!PAGES.hasOwnProperty(page)) return ContentService.createTextOutput('bad-page');
  var event = String(p.event || '').trim().toLowerCase();
  if (!PAGES[page].events.hasOwnProperty(event)) return ContentService.createTextOutput('bad-event');

  var uid = String(p.uid || p.cspId || p.csp_id || '').trim().substring(0, 80) || 'unknown';
  var app = String(p.app || 'CSP').trim().toUpperCase();
  if (app !== 'CSP' && app !== 'TECH') app = 'CSP';
  var screen = String(p.screen || '').trim().substring(0, 40);
  var oid = String(p.oid || p.sid || '').trim().substring(0, 40);
  var stamp = String(p.t || '').trim().substring(0, 20);
  var lang = String(p.lang || '').trim().substring(0, 8);
  var extra = String(p.x || '').trim().substring(0, 300);
  var text = String(p.txt || '').substring(0, 500);
  if (/^[=+@-]/.test(text)) text = "'" + text;   /* typed text never runs as a formula */
  if (/^[=+@-]/.test(extra)) extra = "'" + extra;

  var lock = LockService.getScriptLock();
  try { lock.waitLock(5000); } catch (eL) {}
  try {
    var sh = tab_(SpreadsheetApp.getActiveSpreadsheet(), PAGES[page].tab);
    /* replay guard: drop only an exact retried beacon (same oid+event+t), never a repeat view */
    if (oid && stamp && sh.getLastRow() > 1) {
      var n = Math.min(sh.getLastRow() - 1, 300);
      var tail = sh.getRange(sh.getLastRow() - n + 1, 5, n, 6).getValues(); /* event,page,screen,lang,oid,t */
      for (var j = tail.length - 1; j >= 0; j--) {
        if (String(tail[j][4]) === oid && String(tail[j][0]) === event && String(tail[j][5]) === stamp) {
          return ContentService.createTextOutput('ok-replay');
        }
      }
    }
    var now = new Date();
    sh.appendRow([
      Utilities.formatDate(now, 'Asia/Kolkata', 'yyyy-MM-dd'),
      Utilities.formatDate(now, 'Asia/Kolkata', 'HH:mm:ss'),
      uid, app, event, page, screen, lang, oid, stamp, extra, text
    ]);
  } finally { try { lock.releaseLock(); } catch (eR) {} }
  return ContentService.createTextOutput('ok');

 } catch (err) {
  /* never fall through to Google's generic "unable to open the file" page */
  return ContentService.createTextOutput('err: ' + String((err && err.message) || err));
 }
}

/** Run from the editor: triggers the auth prompt, creates every tab, logs the real error if any. */
function testWrite() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Logger.log('bound to : %s', ss ? ss.getName() : 'NOTHING — script is not bound to a spreadsheet');
  try { Logger.log('runs as  : %s', Session.getEffectiveUser().getEmail()); } catch (e) {}
  for (var k in PAGES) if (PAGES.hasOwnProperty(k)) { tab_(ss, PAGES[k].tab); Logger.log('tab ok: %s', PAGES[k].tab); }
  ops_(ss); Logger.log('tab ok: %s', OPS_TAB);
  Logger.log('WRITE OK');
}

/** Delete test rows: deleteRows_('OptIn', 'a0a0b1') — run from the editor. */
function deleteRows_(tabName, uid) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
  if (!sh || sh.getLastRow() < 2) return;
  var v = sh.getRange(2, 3, sh.getLastRow() - 1, 1).getValues();
  for (var i = v.length - 1; i >= 0; i--) if (String(v[i][0]) === uid) sh.deleteRow(i + 2);
}
