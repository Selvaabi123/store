/**
 * SRM MEDICAL STORE - Inventory & Stock Management System
 * Backend: Google Apps Script / Google Sheets
 *
 * The transaction sheets are the source of truth. Stock_Balance is a derived
 * summary rebuilt from Item_Master opening stock + all valid receipts - issues.
 * Every write operation is authorized, validated and locked to protect stock.
 */

const APP_NAME = 'SRM MEDICAL STORE';
const APP_SUBTITLE = 'Inventory & Stock Management System';
const APP_VERSION = '1.0.0';
const TIMEZONE = 'Asia/Kolkata';
const DATE_PATTERN = 'dd-MM-yyyy';
const STAMP_PATTERN = 'dd-MM-yyyy HH:mm:ss';

const READ_ROLES = ['Admin', 'Store User', 'Viewer'];
const WRITE_ROLES = ['Admin', 'Store User'];
const ADMIN_ROLES = ['Admin'];

const SH = {
  ITEMS: 'Item_Master',
  DEPARTMENTS: 'Department_Master',
  SUPPLIERS: 'Supplier_Master',
  PI_HEADER: 'Purchase_Indent_Header',
  PI_ITEMS: 'Purchase_Indent_Items',
  RECEIVED_HEADER: 'Material_Received_Header',
  RECEIVED_ITEMS: 'Material_Received_Items',
  ISSUE_HEADER: 'Material_Issue_Header',
  ISSUE_ITEMS: 'Material_Issue_Items',
  STOCK: 'Stock_Balance',
  ALERTS: 'Stock_Alerts',
  ALERT_PI_LINKS: 'Stock_Alert_Purchase_Indents',
  USERS: 'Users',
  AUDIT: 'Audit_Log',
  SETTINGS: 'Settings',
  SUBMISSIONS: 'Submission_Log'
};

const HEADERS = {};
HEADERS[SH.ITEMS] = ['Item_ID', 'EDP_No', 'Item_Name', 'Category', 'Unit', 'Opening_Stock', 'Alert_Qty', 'Alert_Enabled', 'Active', 'Created_At', 'Updated_At'];
HEADERS[SH.DEPARTMENTS] = ['Department_ID', 'Department_Code', 'Department_Name', 'Contact_Person', 'Active', 'Created_At'];
HEADERS[SH.SUPPLIERS] = ['Supplier_ID', 'Supplier_Name', 'Contact_Person', 'Phone', 'Email', 'Address', 'Active', 'Created_At'];
HEADERS[SH.PI_HEADER] = ['Purchase_Indent_ID', 'Purchase_Indent_No', 'Purchase_Indent_Date', 'Remarks', 'Created_By', 'Created_At', 'Updated_At'];
HEADERS[SH.PI_ITEMS] = ['Purchase_Indent_Item_ID', 'Purchase_Indent_ID', 'EDP_No', 'Requested_Qty', 'Stock_At_Request', 'Remarks'];
HEADERS[SH.RECEIVED_HEADER] = ['Receipt_ID', 'Received_Date', 'PO_No', 'Invoice_No', 'Supplier_ID', 'Remarks', 'Created_By', 'Created_At', 'Updated_At'];
HEADERS[SH.RECEIVED_ITEMS] = ['Receipt_Item_ID', 'Receipt_ID', 'Purchase_Indent_Item_ID', 'EDP_No', 'Received_Qty'];
HEADERS[SH.ISSUE_HEADER] = ['Issue_ID', 'Indent_No', 'Indent_Issue_Date', 'Department_ID', 'Received_By', 'Remarks', 'Created_By', 'Created_At', 'Updated_At'];
HEADERS[SH.ISSUE_ITEMS] = ['Issue_Item_ID', 'Issue_ID', 'EDP_No', 'Available_Qty_Before', 'Issued_Qty', 'Balance_Qty_After'];
HEADERS[SH.STOCK] = ['EDP_No', 'Opening_Stock', 'Total_Received', 'Total_Issued', 'Available_Stock', 'Last_Received_Date', 'Last_Issued_Date', 'Updated_At'];
HEADERS[SH.ALERTS] = ['Alert_ID', 'EDP_No', 'Alert_Qty', 'Alert_Triggered_At', 'Purchase_Indent_Item_ID', 'Resolved_At'];
HEADERS[SH.ALERT_PI_LINKS] = ['Link_ID', 'Alert_ID', 'Purchase_Indent_ID', 'Purchase_Indent_No', 'Purchase_Indent_Date', 'Requested_Qty', 'Linked_At'];
HEADERS[SH.USERS] = ['User_ID', 'Name', 'Email', 'Role', 'Active', 'Created_At'];
HEADERS[SH.AUDIT] = ['Log_ID', 'User_Email', 'Action', 'Module', 'Record_ID', 'Old_Value', 'New_Value', 'Timestamp'];
HEADERS[SH.SETTINGS] = ['Setting_Key', 'Setting_Value'];
HEADERS[SH.SUBMISSIONS] = ['Submission_ID', 'Module', 'Record_ID', 'User_Email', 'Created_At'];

const SETTINGS_DEFAULTS = {
  COMPANY_NAME: APP_NAME,
  AUTO_EDP_ENABLED: 'true',
  ALLOW_AUTO_BOOTSTRAP: 'true',
  DEFAULT_PAGE_SIZE: '15',
  LOW_STOCK_NOTIFICATIONS: 'true',
  BACKUP_FOLDER_ID: ''
};

const CACHE_TTL = 180;
const DB_CACHE_KEY = 'srm_db_ready_v1';

/* --------------------------------------------------------------------------
 * Generic helpers
 * -------------------------------------------------------------------------- */

function clean_(value) {
  return value === null || value === undefined ? '' : String(value).trim();
}

function num_(value) {
  if (value === null || value === undefined || value === '') return 0;
  const n = Number(String(value).replace(/,/g, ''));
  return isFinite(n) ? n : 0;
}

function round3_(value) {
  return Math.round((num_(value) + Number.EPSILON) * 1000) / 1000;
}

function isTrue_(value) {
  if (value === true) return true;
  const s = clean_(value).toLowerCase();
  return s === 'true' || s === 'yes' || s === '1' || s === 'active';
}

function normKey_(value) {
  return clean_(value).toLowerCase().replace(/\s+/g, ' ');
}

function apiError_(code, message, data) {
  const err = new Error(message);
  err.code = code || 'ERROR';
  err.data = data || null;
  return err;
}

function ok_(data) {
  return { ok: true, data: data === undefined ? null : data };
}

function err_(error) {
  return {
    ok: false,
    error: error && error.message ? error.message : String(error),
    code: (error && error.code) || 'ERROR',
    data: (error && error.data) || null
  };
}

function requireText_(value, label) {
  const s = clean_(value);
  if (!s) throw apiError_('VALIDATION', label + ' is required.');
  return s;
}

function requirePositive_(value, label) {
  const n = num_(value);
  if (!isFinite(n) || n <= 0) throw apiError_('VALIDATION', label + ' must be greater than zero.');
  return round3_(n);
}

function requireNonNegative_(value, label) {
  const n = num_(value);
  if (!isFinite(n) || n < 0) throw apiError_('VALIDATION', label + ' cannot be negative.');
  return round3_(n);
}

function newId_() {
  return Utilities.getUuid();
}

function nowStamp_() {
  return Utilities.formatDate(new Date(), TIMEZONE, STAMP_PATTERN);
}

function todayStr_() {
  return Utilities.formatDate(new Date(), TIMEZONE, DATE_PATTERN);
}

function formatDate_(date) {
  return Utilities.formatDate(date, TIMEZONE, DATE_PATTERN);
}

function parseDate_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) return value;
  const s = clean_(value);
  let m = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (m) return validDate_(Number(m[3]), Number(m[2]), Number(m[1]));
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return validDate_(Number(m[1]), Number(m[2]), Number(m[3]));
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return validDate_(Number(m[3]), Number(m[2]), Number(m[1]));
  return null;
}

function validDate_(year, month, day) {
  const d = new Date(year, month - 1, day, 12, 0, 0);
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
  return d;
}

function normalizeDate_(value, label, required) {
  const s = clean_(value);
  if (!s) {
    if (required) throw apiError_('VALIDATION', label + ' is required.');
    return '';
  }
  const d = parseDate_(value);
  if (!d) throw apiError_('VALIDATION', label + ' is not a valid date. Use DD-MM-YYYY.');
  return formatDate_(d);
}

function dateKey_(value) {
  const d = parseDate_(value);
  return d ? Utilities.formatDate(d, TIMEZONE, 'yyyyMMdd') : '';
}

function monthKey_(value) {
  const d = parseDate_(value);
  return d ? Utilities.formatDate(d, TIMEZONE, 'yyyy-MM') : '';
}

function parseStamp_(value) {
  if (value instanceof Date && !isNaN(value.getTime())) return value.getTime();
  const s = clean_(value);
  const m = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    const d = validDate_(Number(m[3]), Number(m[2]), Number(m[1]));
    if (!d) return 0;
    d.setHours(Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0), 0);
    return d.getTime();
  }
  const parsed = Date.parse(s);
  return isNaN(parsed) ? 0 : parsed;
}

function monthLabel_(key) {
  const parts = String(key).split('-');
  if (parts.length !== 2) return key;
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return names[Number(parts[1]) - 1] + ' ' + parts[0].slice(2);
}

function monthList_(fromKey, toKey) {
  const out = [];
  if (!fromKey || !toKey) return out;
  let y = Number(fromKey.slice(0, 4));
  let m = Number(fromKey.slice(5, 7));
  const endY = Number(toKey.slice(0, 4));
  const endM = Number(toKey.slice(5, 7));
  let guard = 0;
  while ((y < endY || (y === endY && m <= endM)) && guard < 36) {
    out.push(y + '-' + String(m).padStart(2, '0'));
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    guard += 1;
  }
  return out;
}

function defaultRange_(from, to) {
  let f = normalizeDate_(from, 'From date', false);
  let t = normalizeDate_(to, 'To date', false);
  if (!t) t = todayStr_();
  if (!f) {
    const d = parseDate_(t);
    d.setMonth(d.getMonth() - 5);
    d.setDate(1);
    f = formatDate_(d);
  }
  if (dateKey_(f) > dateKey_(t)) {
    const tmp = f; f = t; t = tmp;
  }
  return { from: f, to: t };
}

function inRange_(dateValue, from, to) {
  const k = dateKey_(dateValue);
  if (!k) return false;
  if (from && k < dateKey_(from)) return false;
  if (to && k > dateKey_(to)) return false;
  return true;
}

function includesText_(haystack, needle) {
  const n = normKey_(needle);
  if (!n) return true;
  return normKey_(haystack).indexOf(n) !== -1;
}

function sortByDateDesc_(rows, key) {
  return rows.sort(function (a, b) {
    const ka = dateKey_(a[key]) || '';
    const kb = dateKey_(b[key]) || '';
    if (ka !== kb) return kb.localeCompare(ka);
    return (parseStamp_(b.Created_At) || b._row || 0) - (parseStamp_(a.Created_At) || a._row || 0);
  });
}

/* --------------------------------------------------------------------------
 * Response / authentication wrappers
 * -------------------------------------------------------------------------- */

function api_(roles, handler) {
  try {
    ensureSheets_();
    const user = getSessionUser_();
    requireRoles_(user, roles || READ_ROLES);
    const data = handler(user);
    return ok_(data);
  } catch (error) {
    try {
      Logger.log('API error: ' + (error && error.stack ? error.stack : error));
    } catch (ignored) {}
    return err_(error);
  }
}

function requireRoles_(user, allowed) {
  if (!user || !user.role || allowed.indexOf(user.role) === -1) {
    throw apiError_('FORBIDDEN', 'Your role (' + (user && user.role || 'none') + ') is not permitted to perform this action.');
  }
  return true;
}

function getSessionUser_() {
  const email = normKey_(Session.getActiveUser().getEmail());
  if (!email) {
    throw apiError_('AUTH_REQUIRED', 'Unable to identify your Google account. Sign in with an authorized Google account and try again.');
  }
  const users = readRows_(SH.USERS);
  let record = null;
  for (let i = 0; i < users.length; i++) {
    if (normKey_(users[i].Email) === email) { record = users[i]; break; }
  }
  if (!record && users.length === 0 && getSetting_('ALLOW_AUTO_BOOTSTRAP', 'true') !== 'false') {
    record = {
      User_ID: newId_(),
      Name: email.split('@')[0],
      Email: email,
      Role: 'Admin',
      Active: true,
      Created_At: nowStamp_()
    };
    appendObjects_(SH.USERS, [record]);
    invalidateCache_(['users']);
    audit_(email, 'BOOTSTRAP_ADMIN', 'Users', record.User_ID, '', 'First user registered as Administrator');
  }
  if (!record) {
    throw apiError_('FORBIDDEN', 'Your Google account (' + email + ') is not registered in the Users sheet. Ask an administrator to add you.');
  }
  if (!isTrue_(record.Active)) {
    throw apiError_('FORBIDDEN', 'This user account is inactive. Contact an administrator.');
  }
  if (['Admin', 'Store User', 'Viewer'].indexOf(record.Role) === -1) {
    throw apiError_('FORBIDDEN', 'This user has an invalid role. Contact an administrator.');
  }
  return {
    id: record.User_ID,
    name: clean_(record.Name) || email,
    email: email,
    role: record.Role,
    canWrite: record.Role === 'Admin' || record.Role === 'Store User',
    isAdmin: record.Role === 'Admin'
  };
}

function getCurrentUser() {
  try {
    ensureSheets_();
    const user = getSessionUser_();
    return ok_({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      canWrite: user.canWrite,
      isAdmin: user.isAdmin,
      appName: APP_NAME,
      appSubtitle: APP_SUBTITLE,
      version: APP_VERSION,
      timeZone: TIMEZONE
    });
  } catch (error) {
    return err_(error);
  }
}

function validateUserRole(allowedRoles) {
  try {
    ensureSheets_();
    const user = getSessionUser_();
    const roles = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
    const allowed = roles.indexOf(user.role) !== -1;
    if (!allowed) throw apiError_('FORBIDDEN', 'Role ' + user.role + ' is not allowed for this action.');
    return ok_({ allowed: true, role: user.role });
  } catch (error) {
    return err_(error);
  }
}

function bootstrapAdministrator() {
  // Run manually from the Apps Script editor after setting the deployment account.
  // It registers the account executing the script as the first administrator when
  // the Users sheet is empty. It never overwrites an existing administrator.
  try {
    ensureSheets_();
    const email = normKey_(Session.getActiveUser().getEmail());
    if (!email) throw apiError_('AUTH_REQUIRED', 'No Google account is available in this execution context.');
    const users = readRows_(SH.USERS);
    if (users.length > 0) {
      return ok_({ message: 'Users already exist. No bootstrap performed.', email: email });
    }
    appendObjects_(SH.USERS, [{
      User_ID: newId_(), Name: email.split('@')[0], Email: email, Role: 'Admin', Active: true, Created_At: nowStamp_()
    }]);
    invalidateCache_(['users']);
    return ok_({ message: 'Administrator created.', email: email });
  } catch (error) {
    return err_(error);
  }
}

/* --------------------------------------------------------------------------
 * Spreadsheet, sheet and row helpers
 * -------------------------------------------------------------------------- */

function getSpreadsheet_() {
  const props = PropertiesService.getScriptProperties();
  const existingId = clean_(props.getProperty('SPREADSHEET_ID'));
  if (existingId) {
    try {
      return SpreadsheetApp.openById(existingId);
    } catch (error) {
      throw apiError_('DATABASE', 'The configured spreadsheet could not be opened. Check the SPREADSHEET_ID script property.');
    }
  }
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) {
    props.setProperty('SPREADSHEET_ID', active.getId());
    return active;
  }
  const created = SpreadsheetApp.create(APP_NAME + ' Database');
  props.setProperty('SPREADSHEET_ID', created.getId());
  return created;
}

function getSheet_(sheetName) {
  const sheet = getSpreadsheet_().getSheetByName(sheetName);
  if (!sheet) throw apiError_('DATABASE', 'Sheet "' + sheetName + '" was not found. Run initialiseDatabase first.');
  return sheet;
}

function sheetHeaders_(sheet) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const values = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  return values.map(function (v) { return clean_(v); });
}

function readRows_(sheetName) {
  const sheet = getSheet_(sheetName);
  const values = sheet.getDataRange().getValues();
  if (!values || values.length < 2) return [];
  const headers = values[0].map(function (h) { return clean_(h); });
  const rows = [];
  for (let i = 1; i < values.length; i++) {
    const raw = values[i];
    let hasValue = false;
    for (let c = 0; c < raw.length; c++) {
      if (raw[c] !== '' && raw[c] !== null && raw[c] !== undefined) { hasValue = true; break; }
    }
    if (!hasValue) continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) obj[headers[c]] = raw[c];
    obj._row = i + 1;
    rows.push(obj);
  }
  return rows;
}

function appendObjects_(sheetName, objects) {
  if (!objects || !objects.length) return 0;
  const sheet = getSheet_(sheetName);
  const headers = sheetHeaders_(sheet);
  const matrix = objects.map(function (obj) {
    return headers.map(function (h) {
      const v = obj[h];
      return v === undefined || v === null ? '' : v;
    });
  });
  const start = sheet.getLastRow() + 1;
  sheet.getRange(start, 1, matrix.length, headers.length).setValues(matrix);
  return start;
}

function updateObjectRow_(sheetName, rowNumber, object) {
  const sheet = getSheet_(sheetName);
  const headers = sheetHeaders_(sheet);
  const row = headers.map(function (h) {
    const v = object[h];
    return v === undefined || v === null ? '' : v;
  });
  sheet.getRange(rowNumber, 1, 1, headers.length).setValues([row]);
}

function deleteSheetRows_(sheetName, startRow, count) {
  if (count <= 0) return;
  const sheet = getSheet_(sheetName);
  if (startRow > 1 && startRow <= sheet.getMaxRows()) sheet.deleteRows(startRow, count);
}

function snapshotSheet_(sheetName) {
  const sheet = getSheet_(sheetName);
  return { sheet: sheet, values: sheet.getDataRange().getValues(), rows: sheet.getMaxRows() };
}

function restoreSheet_(snapshot) {
  const sheet = snapshot.sheet;
  const values = snapshot.values;
  if (!values || !values.length) {
    sheet.clearContents();
    return;
  }
  const currentRows = sheet.getMaxRows();
  if (currentRows > values.length) sheet.deleteRows(values.length + 1, currentRows - values.length);
  if (sheet.getMaxColumns() < values[0].length) sheet.insertColumnsAfter(sheet.getMaxColumns(), values[0].length - sheet.getMaxColumns());
  sheet.getRange(1, 1, values.length, values[0].length).setValues(values);
}

function withLock_(handler) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    throw apiError_('LOCK_TIMEOUT', 'Another user is saving a transaction. Please wait a moment and try again.');
  }
  try {
    return handler();
  } finally {
    lock.releaseLock();
  }
}

function ensureSheets_() {
  const cache = CacheService.getScriptCache();
  if (cache.get(DB_CACHE_KEY) === '1') return;
  const ss = getSpreadsheet_();
  const names = Object.keys(HEADERS);
  let changed = false;
  names.forEach(function (name) {
    let sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
      changed = true;
    }
    const headers = HEADERS[name];
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
      changed = true;
    } else {
      const existing = sheetHeaders_(sheet);
      const missing = headers.filter(function (h) { return existing.indexOf(h) === -1; });
      if (missing.length) {
        sheet.getRange(1, existing.length + 1, 1, missing.length).setValues([missing]);
        changed = true;
      }
    }
  });
  const settingsSheet = ss.getSheetByName(SH.SETTINGS);
  const settingsRows = readRows_(SH.SETTINGS);
  const keys = {};
  settingsRows.forEach(function (r) { keys[clean_(r.Setting_Key)] = true; });
  const additions = [];
  Object.keys(SETTINGS_DEFAULTS).forEach(function (k) {
    if (!keys[k]) additions.push({ Setting_Key: k, Setting_Value: SETTINGS_DEFAULTS[k] });
  });
  if (additions.length) {
    appendObjects_(SH.SETTINGS, additions);
    changed = true;
  }
  const defaultSheet = ss.getSheetByName('Sheet1');
  if (defaultSheet && ss.getSheets().length > 1) {
    // Keep a manually created blank Sheet1; do not delete user data automatically.
  }
  if (changed) {
    try { ss.setSpreadsheetTimeZone(TIMEZONE); } catch (ignored) {}
    cache.remove(DB_CACHE_KEY);
  }
  cache.put(DB_CACHE_KEY, '1', 300);
}

function initializeDatabase() {
  try {
    ensureSheets_();
    const user = getSessionUser_();
    requireRoles_(user, ADMIN_ROLES);
    const result = withLock_(function () {
      ensureSheets_();
      const summary = recalculateStockBalanceInternal_();
      audit_(user.email, 'INITIALIZE_DATABASE', 'Database', '', '', 'Database initialised / verified');
      const ss = getSpreadsheet_();
      return {
        spreadsheetId: ss.getId(),
        spreadsheetUrl: ss.getUrl(),
        items: summary.items,
        alerts: summary.alerts,
        message: 'Database is ready. Existing data was preserved.'
      };
    });
    invalidateCache_(['items', 'departments', 'suppliers', 'users', 'settings', 'stock']);
    return ok_(result);
  } catch (error) {
    return err_(error);
  }
}

/* --------------------------------------------------------------------------
 * Cache
 * -------------------------------------------------------------------------- */

function getCachedRows_(sheetName, key, ttl) {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'srm_' + key;
  const hit = cache.get(cacheKey);
  if (hit) {
    try { return JSON.parse(hit); } catch (ignored) {}
  }
  const rows = readRows_(sheetName).map(function (r) {
    const copy = {};
    Object.keys(r).forEach(function (k) { if (k !== '_row') copy[k] = r[k]; });
    return copy;
  });
  try {
    const payload = JSON.stringify(rows);
    if (payload.length < 95000) cache.put(cacheKey, payload, ttl || CACHE_TTL);
  } catch (ignored) {}
  return rows;
}

function invalidateCache_(keys) {
  const cache = CacheService.getScriptCache();
  (keys || []).forEach(function (k) { cache.remove('srm_' + k); });
  cache.remove(DB_CACHE_KEY);
}

/* --------------------------------------------------------------------------
 * Settings and audit
 * -------------------------------------------------------------------------- */

function readSettingsMap_() {
  const rows = readRows_(SH.SETTINGS);
  const map = {};
  rows.forEach(function (r) { map[clean_(r.Setting_Key)] = clean_(r.Setting_Value); });
  return map;
}

function getSetting_(key, fallback) {
  const cache = CacheService.getScriptCache();
  const cacheKey = 'srm_setting_' + key;
  const hit = cache.get(cacheKey);
  if (hit !== null && hit !== undefined) return hit;
  let value = fallback;
  try {
    const rows = readRows_(SH.SETTINGS);
    const found = rows.filter(function (r) { return clean_(r.Setting_Key) === key; })[0];
    if (found) value = clean_(found.Setting_Value);
    if (value === undefined || value === null) value = fallback;
    cache.put(cacheKey, String(value), 120);
  } catch (ignored) {}
  return value;
}

function setSetting_(key, value) {
  const rows = readRows_(SH.SETTINGS);
  const found = rows.filter(function (r) { return clean_(r.Setting_Key) === key; })[0];
  if (found) {
    found.Setting_Value = value;
    updateObjectRow_(SH.SETTINGS, found._row, found);
  } else {
    appendObjects_(SH.SETTINGS, [{ Setting_Key: key, Setting_Value: value }]);
  }
  CacheService.getScriptCache().remove('srm_setting_' + key);
}

function audit_(userEmail, action, moduleName, recordId, oldValue, newValue) {
  try {
    appendObjects_(SH.AUDIT, [{
      Log_ID: newId_(),
      User_Email: userEmail || '',
      Action: action || '',
      Module: moduleName || '',
      Record_ID: recordId || '',
      Old_Value: typeof oldValue === 'string' ? oldValue : JSON.stringify(oldValue || ''),
      New_Value: typeof newValue === 'string' ? newValue : JSON.stringify(newValue || ''),
      Timestamp: nowStamp_()
    }]);
  } catch (ignored) {
    // Audit logging must never break the business transaction.
  }
}

function writeAuditLog(entry) {
  try {
    ensureSheets_();
    const user = getSessionUser_();
    requireRoles_(user, ADMIN_ROLES);
    const e = entry || {};
    audit_(user.email, e.action || 'MANUAL', e.module || 'General', e.recordId || '', e.oldValue || '', e.newValue || '');
    return ok_({ logged: true });
  } catch (error) {
    return err_(error);
  }
}

function getAuditLogs(filters) {
  return api_(ADMIN_ROLES, function () {
    const f = filters || {};
    let rows = readRows_(SH.AUDIT).map(function (r) {
      return {
        Log_ID: r.Log_ID, User_Email: r.User_Email, Action: r.Action, Module: r.Module,
        Record_ID: r.Record_ID, Old_Value: r.Old_Value, New_Value: r.New_Value, Timestamp: r.Timestamp
      };
    });
    if (f.module) rows = rows.filter(function (r) { return includesText_(r.Module, f.module); });
    if (f.search) rows = rows.filter(function (r) { return includesText_(r.User_Email + ' ' + r.Action + ' ' + r.Module + ' ' + r.New_Value, f.search); });
    if (f.from || f.to) rows = rows.filter(function (r) { return inRange_(String(r.Timestamp).slice(0, 10), f.from, f.to); });
    rows.sort(function (a, b) { return parseStamp_(b.Timestamp) - parseStamp_(a.Timestamp); });
    return rows.slice(0, Number(f.limit) > 0 ? Number(f.limit) : 200);
  });
}

/* --------------------------------------------------------------------------
 * Stock engine (transaction-derived)
 * -------------------------------------------------------------------------- */

function computeStock_() {
  const items = readRows_(SH.ITEMS);
  const itemMap = {};
  items.forEach(function (it) { itemMap[clean_(it.EDP_No)] = it; });

  const receivedHeaders = readRows_(SH.RECEIVED_HEADER);
  const receivedMap = {};
  receivedHeaders.forEach(function (h) { receivedMap[clean_(h.Receipt_ID)] = h; });

  const receivedItems = readRows_(SH.RECEIVED_ITEMS);
  const issueHeaders = readRows_(SH.ISSUE_HEADER);
  const issueMap = {};
  issueHeaders.forEach(function (h) { issueMap[clean_(h.Issue_ID)] = h; });

  const issueItems = readRows_(SH.ISSUE_ITEMS);

  const stock = {};
  items.forEach(function (it) {
    const edp = clean_(it.EDP_No);
    stock[edp] = {
      EDP_No: edp,
      Opening_Stock: round3_(it.Opening_Stock),
      Total_Received: 0,
      Total_Issued: 0,
      Available_Stock: round3_(it.Opening_Stock),
      Last_Received_Date: '',
      Last_Issued_Date: '',
      _lastReceivedKey: '',
      _lastIssuedKey: ''
    };
  });

  receivedItems.forEach(function (ri) {
    const edp = clean_(ri.EDP_No);
    const s = stock[edp];
    if (!s) return;
    const qty = round3_(ri.Received_Qty);
    s.Total_Received = round3_(s.Total_Received + qty);
    const header = receivedMap[clean_(ri.Receipt_ID)];
    if (header) {
      const date = clean_(header.Received_Date);
      const key = dateKey_(date);
      if (key && key >= s._lastReceivedKey) {
        s._lastReceivedKey = key;
        s.Last_Received_Date = date;
      }
    }
  });

  issueItems.forEach(function (ii) {
    const edp = clean_(ii.EDP_No);
    const s = stock[edp];
    if (!s) return;
    const qty = round3_(ii.Issued_Qty);
    s.Total_Issued = round3_(s.Total_Issued + qty);
    const header = issueMap[clean_(ii.Issue_ID)];
    if (header) {
      const date = clean_(header.Indent_Issue_Date);
      const key = dateKey_(date);
      if (key && key >= s._lastIssuedKey) {
        s._lastIssuedKey = key;
        s.Last_Issued_Date = date;
      }
    }
  });

  Object.keys(stock).forEach(function (edp) {
    const s = stock[edp];
    s.Available_Stock = round3_(s.Opening_Stock + s.Total_Received - s.Total_Issued);
  });

  return {
    items: items,
    itemMap: itemMap,
    stock: stock,
    receivedHeaders: receivedHeaders,
    receivedMap: receivedMap,
    receivedItems: receivedItems,
    issueHeaders: issueHeaders,
    issueMap: issueMap,
    issueItems: issueItems
  };
}

function stockCondition_(available, alertQty, alertEnabled) {
  if (round3_(available) <= 0) return 'Out of Stock';
  if (isTrue_(alertEnabled) && num_(alertQty) > 0 && round3_(available) <= round3_(alertQty)) return 'Low Stock';
  return 'Sufficient Stock';
}

function buildStockRows_() {
  const data = computeStock_();
  return data.items.map(function (it) {
    const edp = clean_(it.EDP_No);
    const s = data.stock[edp] || {};
    const alertQty = round3_(it.Alert_Qty);
    const alertEnabled = isTrue_(it.Alert_Enabled);
    const available = round3_(s.Available_Stock);
    return {
      Item_ID: it.Item_ID,
      EDP_No: edp,
      Item_Name: clean_(it.Item_Name),
      Category: clean_(it.Category),
      Unit: clean_(it.Unit),
      Opening_Stock: round3_(it.Opening_Stock),
      Total_Received: round3_(s.Total_Received),
      Total_Issued: round3_(s.Total_Issued),
      Available_Stock: available,
      Alert_Qty: alertQty,
      Alert_Enabled: alertEnabled,
      Active: isTrue_(it.Active),
      Stock_Condition: stockCondition_(available, alertQty, alertEnabled),
      Last_Received_Date: s.Last_Received_Date || '',
      Last_Issued_Date: s.Last_Issued_Date || '',
      Created_At: it.Created_At,
      Updated_At: it.Updated_At
    };
  });
}

function recalculateStockBalanceInternal_() {
  const rows = buildStockRows_();
  const sheet = getSheet_(SH.STOCK);
  const now = nowStamp_();
  const output = rows.map(function (r) {
    return [r.EDP_No, r.Opening_Stock, r.Total_Received, r.Total_Issued, r.Available_Stock, r.Last_Received_Date, r.Last_Issued_Date, now];
  });
  sheet.clearContents();
  sheet.getRange(1, 1, 1, HEADERS[SH.STOCK].length).setValues([HEADERS[SH.STOCK]]);
  if (output.length) sheet.getRange(2, 1, output.length, HEADERS[SH.STOCK].length).setValues(output);
  const alertSummary = syncStockAlerts_(rows);
  invalidateCache_(['stock', 'items']);
  return { items: rows.length, alerts: alertSummary.active, resolved: alertSummary.resolved, created: alertSummary.created };
}

function recalculateStockBalance() {
  return api_(ADMIN_ROLES, function (user) {
    const result = withLock_(function () {
      const summary = recalculateStockBalanceInternal_();
      audit_(user.email, 'RECALCULATE_STOCK', 'Stock', '', '', JSON.stringify(summary));
      return summary;
    });
    return result;
  });
}

function syncStockAlerts_(rows) {
  const alerts = readRows_(SH.ALERTS);
  const byEdp = {};
  alerts.forEach(function (a) {
    const edp = clean_(a.EDP_No);
    if (!byEdp[edp]) byEdp[edp] = [];
    byEdp[edp].push(a);
  });
  let created = 0;
  let resolved = 0;
  let active = 0;
  const now = nowStamp_();

  rows.forEach(function (item) {
    const edp = item.EDP_No;
    const activeRows = (byEdp[edp] || []).filter(function (a) { return !clean_(a.Resolved_At); });
    activeRows.sort(function (a, b) { return parseStamp_(b.Alert_Triggered_At) - parseStamp_(a.Alert_Triggered_At); });
    const current = activeRows[0] || null;
    const needsAlert = item.Available_Stock <= 0 || item.Stock_Condition === 'Low Stock';

    if (needsAlert) {
      if (!current) {
        appendObjects_(SH.ALERTS, [{
          Alert_ID: newId_(),
          EDP_No: edp,
          Alert_Qty: item.Alert_Qty,
          Alert_Triggered_At: now,
          Purchase_Indent_Item_ID: '',
          Resolved_At: ''
        }]);
        created += 1;
        active += 1;
      } else {
        const nextQty = item.Stock_Condition === 'Out of Stock' && !item.Alert_Enabled ? current.Alert_Qty : item.Alert_Qty;
        if (num_(current.Alert_Qty) !== num_(nextQty)) {
          current.Alert_Qty = nextQty;
          updateObjectRow_(SH.ALERTS, current._row, current);
        }
        active += 1;
        for (let i = 1; i < activeRows.length; i++) {
          activeRows[i].Resolved_At = now;
          updateObjectRow_(SH.ALERTS, activeRows[i]._row, activeRows[i]);
          resolved += 1;
        }
      }
    } else {
      activeRows.forEach(function (a) {
        a.Resolved_At = now;
        updateObjectRow_(SH.ALERTS, a._row, a);
        resolved += 1;
      });
    }
  });

  // Close alerts for EDP numbers that are no longer in the item master.
  Object.keys(byEdp).forEach(function (edp) {
    if (rows.some(function (r) { return r.EDP_No === edp; })) return;
    byEdp[edp].forEach(function (a) {
      if (!clean_(a.Resolved_At)) {
        a.Resolved_At = now;
        updateObjectRow_(SH.ALERTS, a._row, a);
        resolved += 1;
      }
    });
  });

  invalidateCache_(['alerts']);
  return { active: active, created: created, resolved: resolved };
}

/* --------------------------------------------------------------------------
 * Item Master
 * -------------------------------------------------------------------------- */

function nextEdp_() {
  const items = readRows_(SH.ITEMS);
  let max = 5000;
  items.forEach(function (it) {
    const m = clean_(it.EDP_No).match(/(\d+)\s*$/);
    if (m) max = Math.max(max, Number(m[1]));
  });
  let candidate = max + 1;
  const existing = {};
  items.forEach(function (it) { existing[normKey_(it.EDP_No)] = true; });
  while (existing[normKey_('EDP/' + candidate)]) candidate += 1;
  return 'EDP/' + candidate;
}

function nextDocumentNumber_(prefix, sheetName, column, start) {
  const rows = readRows_(sheetName);
  let max = start - 1;
  rows.forEach(function (r) {
    const m = clean_(r[column]).match(/(\d+)\s*$/);
    if (m) max = Math.max(max, Number(m[1]));
  });
  return prefix + (max + 1);
}

function getNextNumbers() {
  return api_(READ_ROLES, function () {
    return {
      edpNo: nextEdp_(),
      purchaseIndentNo: nextDocumentNumber_('PI/', SH.PI_HEADER, 'Purchase_Indent_No', 1001),
      issueNo: nextDocumentNumber_('IND/', SH.ISSUE_HEADER, 'Indent_No', 1001)
    };
  });
}

function getItems(filters) {
  return api_(READ_ROLES, function () {
    const f = filters || {};
    let rows = buildStockRows_();
    if (f.search) {
      rows = rows.filter(function (r) {
        return includesText_(r.EDP_No + ' ' + r.Item_Name + ' ' + r.Category, f.search);
      });
    }
    if (f.category) rows = rows.filter(function (r) { return normKey_(r.Category) === normKey_(f.category); });
    if (f.condition) rows = rows.filter(function (r) { return r.Stock_Condition === f.condition; });
    if (f.active === true || f.active === 'true') rows = rows.filter(function (r) { return r.Active; });
    if (f.active === false || f.active === 'false') rows = rows.filter(function (r) { return !r.Active; });
    rows.sort(function (a, b) { return a.EDP_No.localeCompare(b.EDP_No, undefined, { numeric: true }); });
    return rows;
  });
}

function addItem(payload) {
  return api_(ADMIN_ROLES, function (user) {
    return withLock_(function () {
      const p = payload || {};
      const edp = clean_(p.edpNo) || (getSetting_('AUTO_EDP_ENABLED', 'true') !== 'false' ? nextEdp_() : '');
      if (!edp) throw apiError_('VALIDATION', 'EDP Number is required.');
      const itemName = requireText_(p.itemName, 'Item name');
      const category = requireText_(p.category, 'Category');
      const unit = requireText_(p.unit, 'Unit of measurement');
      const opening = requireNonNegative_(p.openingStock, 'Opening stock');
      const alertQty = requireNonNegative_(p.alertQty, 'Minimum alert quantity');
      const active = p.active === false || p.active === 'false' ? false : true;

      const items = readRows_(SH.ITEMS);
      if (items.some(function (it) { return normKey_(it.EDP_No) === normKey_(edp); })) {
        throw apiError_('DUPLICATE', 'EDP Number ' + edp + ' already exists.');
      }
      const now = nowStamp_();
      const record = {
        Item_ID: newId_(),
        EDP_No: edp,
        Item_Name: itemName,
        Category: category,
        Unit: unit,
        Opening_Stock: opening,
        Alert_Qty: alertQty,
        Alert_Enabled: p.alertEnabled === false || p.alertEnabled === 'false' ? false : true,
        Active: active,
        Created_At: now,
        Updated_At: now
      };
      appendObjects_(SH.ITEMS, [record]);
      recalculateStockBalanceInternal_();
      invalidateCache_(['items', 'stock']);
      audit_(user.email, 'ADD_ITEM', 'Item Master', record.Item_ID, '', JSON.stringify(record));
      return { itemId: record.Item_ID, edpNo: edp };
    });
  });
}

function updateItem(itemId, payload) {
  return api_(ADMIN_ROLES, function (user) {
    return withLock_(function () {
      const id = requireText_(itemId, 'Item ID');
      const items = readRows_(SH.ITEMS);
      const existing = items.filter(function (it) { return clean_(it.Item_ID) === id; })[0];
      if (!existing) throw apiError_('NOT_FOUND', 'Item not found. Refresh the page and try again.');
      const p = payload || {};
      const newEdp = requireText_(p.edpNo || existing.EDP_No, 'EDP Number');
      const itemName = requireText_(p.itemName !== undefined ? p.itemName : existing.Item_Name, 'Item name');
      const category = requireText_(p.category !== undefined ? p.category : existing.Category, 'Category');
      const unit = requireText_(p.unit !== undefined ? p.unit : existing.Unit, 'Unit of measurement');
      const opening = requireNonNegative_(p.openingStock !== undefined ? p.openingStock : existing.Opening_Stock, 'Opening stock');
      const alertQty = requireNonNegative_(p.alertQty !== undefined ? p.alertQty : existing.Alert_Qty, 'Minimum alert quantity');
      const active = p.active !== undefined ? (p.active === true || p.active === 'true') : isTrue_(existing.Active);
      const alertEnabled = p.alertEnabled !== undefined ? (p.alertEnabled === true || p.alertEnabled === 'true') : isTrue_(existing.Alert_Enabled);

      const duplicate = items.filter(function (it) {
        return clean_(it.Item_ID) !== id && normKey_(it.EDP_No) === normKey_(newEdp);
      });
      if (duplicate.length) throw apiError_('DUPLICATE', 'EDP Number ' + newEdp + ' already exists.');

      const oldEdp = clean_(existing.EDP_No);
      if (normKey_(newEdp) !== normKey_(oldEdp)) {
        const used = transactionReferencesEdp_(oldEdp);
        if (used) throw apiError_('LOCKED', 'The EDP number cannot be changed because transactions already exist for ' + oldEdp + '.');
      }
      const oldAudit = JSON.stringify({
        EDP_No: oldEdp, Item_Name: clean_(existing.Item_Name), Category: clean_(existing.Category),
        Unit: clean_(existing.Unit), Opening_Stock: round3_(existing.Opening_Stock),
        Alert_Qty: round3_(existing.Alert_Qty), Alert_Enabled: isTrue_(existing.Alert_Enabled),
        Active: isTrue_(existing.Active)
      });

      const snapshot = snapshotSheet_(SH.ITEMS);
      try {
        existing.EDP_No = newEdp;
        existing.Item_Name = itemName;
        existing.Category = category;
        existing.Unit = unit;
        existing.Opening_Stock = opening;
        existing.Alert_Qty = alertQty;
        existing.Alert_Enabled = alertEnabled;
        existing.Active = active;
        existing.Updated_At = nowStamp_();
        updateObjectRow_(SH.ITEMS, existing._row, existing);
        recalculateStockBalanceInternal_();
      } catch (error) {
        restoreSheet_(snapshot);
        recalculateStockBalanceInternal_();
        throw error;
      }
      invalidateCache_(['items', 'stock', 'alerts']);
      audit_(user.email, 'UPDATE_ITEM', 'Item Master', id, oldAudit, JSON.stringify(existing));
      return { itemId: id, edpNo: newEdp };
    });
  });
}

function transactionReferencesEdp_(edp) {
  const key = normKey_(edp);
  const sources = [SH.PI_ITEMS, SH.RECEIVED_ITEMS, SH.ISSUE_ITEMS];
  for (let i = 0; i < sources.length; i++) {
    const rows = readRows_(sources[i]);
    for (let j = 0; j < rows.length; j++) {
      if (normKey_(rows[j].EDP_No) === key) return true;
    }
  }
  return false;
}

function importItems(rows) {
  return api_(ADMIN_ROLES, function (user) {
    if (!Array.isArray(rows) || !rows.length) throw apiError_('VALIDATION', 'No item rows were supplied.');
    if (rows.length > 2000) throw apiError_('VALIDATION', 'Import is limited to 2000 rows at a time.');
    return withLock_(function () {
      const items = readRows_(SH.ITEMS);
      const seen = {};
      items.forEach(function (it) { seen[normKey_(it.EDP_No)] = true; });
      const valid = [];
      const errors = [];
      const now = nowStamp_();
      rows.forEach(function (raw, index) {
        const rowNo = index + 1;
        try {
          const p = raw || {};
          const edp = clean_(p.edpNo !== undefined ? p.edpNo : p.EDP_No) || nextEdpForImport_(seen);
          const itemName = clean_(p.itemName !== undefined ? p.itemName : p.Item_Name);
          const category = clean_(p.category !== undefined ? p.category : p.Category) || 'General';
          const unit = clean_(p.unit !== undefined ? p.unit : p.Unit) || 'Pcs';
          if (!edp) throw new Error('EDP Number is required.');
          if (!itemName) throw new Error('Item Name is required.');
          if (seen[normKey_(edp)]) throw new Error('Duplicate EDP Number ' + edp + '.');
          const opening = p.openingStock !== undefined ? p.openingStock : (p.Opening_Stock !== undefined ? p.Opening_Stock : 0);
          const alertQty = p.alertQty !== undefined ? p.alertQty : (p.Alert_Qty !== undefined ? p.Alert_Qty : 0);
          if (num_(opening) < 0 || num_(alertQty) < 0) throw new Error('Opening stock and alert quantity cannot be negative.');
          seen[normKey_(edp)] = true;
          valid.push({
            Item_ID: newId_(),
            EDP_No: edp,
            Item_Name: itemName,
            Category: category,
            Unit: unit,
            Opening_Stock: round3_(opening),
            Alert_Qty: round3_(alertQty),
            Alert_Enabled: p.alertEnabled === false || p.alertEnabled === 'false' ? false : true,
            Active: p.active === false || p.active === 'false' ? false : true,
            Created_At: now,
            Updated_At: now
          });
        } catch (e) {
          errors.push({ row: rowNo, message: e.message || String(e) });
        }
      });
      if (!valid.length) throw apiError_('VALIDATION', 'No valid rows were found. ' + errors.map(function (e) { return 'Row ' + e.row + ': ' + e.message; }).join(' | '));
      appendObjects_(SH.ITEMS, valid);
      recalculateStockBalanceInternal_();
      invalidateCache_(['items', 'stock']);
      audit_(user.email, 'IMPORT_ITEMS', 'Item Master', '', '', valid.length + ' items imported');
      return { inserted: valid.length, skipped: errors.length, errors: errors };
    });
  });
}

function nextEdpForImport_(seen) {
  let max = 5000;
  Object.keys(seen).forEach(function (k) {
    const m = k.match(/(\d+)\s*$/);
    if (m) max = Math.max(max, Number(m[1]));
  });
  let n = max + 1;
  while (seen[normKey_('EDP/' + n)]) n += 1;
  return 'EDP/' + n;
}

/* --------------------------------------------------------------------------
 * Department Master
 * -------------------------------------------------------------------------- */

function getDepartments(filters) {
  return api_(READ_ROLES, function () {
    const f = filters || {};
    let rows = getCachedRows_(SH.DEPARTMENTS, 'departments');
    if (f.search) rows = rows.filter(function (r) { return includesText_(r.Department_Name + ' ' + r.Department_Code + ' ' + r.Contact_Person, f.search); });
    if (f.active === true || f.active === 'true') rows = rows.filter(function (r) { return isTrue_(r.Active); });
    rows = rows.map(function (r) {
      return {
        Department_ID: r.Department_ID,
        Department_Code: clean_(r.Department_Code),
        Department_Name: clean_(r.Department_Name),
        Contact_Person: clean_(r.Contact_Person),
        Active: isTrue_(r.Active),
        Created_At: r.Created_At
      };
    });
    rows.sort(function (a, b) { return a.Department_Name.localeCompare(b.Department_Name); });
    return rows;
  });
}

function addDepartment(payload) {
  return api_(ADMIN_ROLES, function (user) {
    return withLock_(function () {
      const p = payload || {};
      const name = requireText_(p.name, 'Department name');
      const code = requireText_(p.code, 'Department code');
      const contact = clean_(p.contactPerson);
      const rows = readRows_(SH.DEPARTMENTS);
      if (rows.some(function (r) { return normKey_(r.Department_Name) === normKey_(name); })) throw apiError_('DUPLICATE', 'Department name already exists.');
      if (rows.some(function (r) { return normKey_(r.Department_Code) === normKey_(code); })) throw apiError_('DUPLICATE', 'Department code already exists.');
      const record = {
        Department_ID: newId_(), Department_Code: code, Department_Name: name,
        Contact_Person: contact, Active: p.active === false || p.active === 'false' ? false : true, Created_At: nowStamp_()
      };
      appendObjects_(SH.DEPARTMENTS, [record]);
      invalidateCache_(['departments']);
      audit_(user.email, 'ADD_DEPARTMENT', 'Department Master', record.Department_ID, '', JSON.stringify(record));
      return { departmentId: record.Department_ID };
    });
  });
}

function updateDepartment(departmentId, payload) {
  return api_(ADMIN_ROLES, function (user) {
    return withLock_(function () {
      const id = requireText_(departmentId, 'Department ID');
      const rows = readRows_(SH.DEPARTMENTS);
      const existing = rows.filter(function (r) { return clean_(r.Department_ID) === id; })[0];
      if (!existing) throw apiError_('NOT_FOUND', 'Department not found.');
      const p = payload || {};
      const name = requireText_(p.name !== undefined ? p.name : existing.Department_Name, 'Department name');
      const code = requireText_(p.code !== undefined ? p.code : existing.Department_Code, 'Department code');
      if (rows.some(function (r) { return clean_(r.Department_ID) !== id && normKey_(r.Department_Name) === normKey_(name); })) throw apiError_('DUPLICATE', 'Department name already exists.');
      if (rows.some(function (r) { return clean_(r.Department_ID) !== id && normKey_(r.Department_Code) === normKey_(code); })) throw apiError_('DUPLICATE', 'Department code already exists.');
      const old = JSON.stringify(existing);
      existing.Department_Name = name;
      existing.Department_Code = code;
      existing.Contact_Person = p.contactPerson !== undefined ? clean_(p.contactPerson) : clean_(existing.Contact_Person);
      existing.Active = p.active !== undefined ? (p.active === true || p.active === 'true') : isTrue_(existing.Active);
      updateObjectRow_(SH.DEPARTMENTS, existing._row, existing);
      invalidateCache_(['departments']);
      audit_(user.email, 'UPDATE_DEPARTMENT', 'Department Master', id, old, JSON.stringify(existing));
      return { departmentId: id };
    });
  });
}

/* --------------------------------------------------------------------------
 * Supplier Master
 * -------------------------------------------------------------------------- */

function getSuppliers(filters) {
  return api_(READ_ROLES, function () {
    const f = filters || {};
    let rows = getCachedRows_(SH.SUPPLIERS, 'suppliers');
    if (f.search) rows = rows.filter(function (r) { return includesText_(r.Supplier_Name + ' ' + r.Contact_Person + ' ' + r.Phone + ' ' + r.Email, f.search); });
    if (f.active === true || f.active === 'true') rows = rows.filter(function (r) { return isTrue_(r.Active); });
    rows = rows.map(function (r) {
      return {
        Supplier_ID: r.Supplier_ID,
        Supplier_Name: clean_(r.Supplier_Name),
        Contact_Person: clean_(r.Contact_Person),
        Phone: clean_(r.Phone),
        Email: clean_(r.Email),
        Address: clean_(r.Address),
        Active: isTrue_(r.Active),
        Created_At: r.Created_At
      };
    });
    rows.sort(function (a, b) { return a.Supplier_Name.localeCompare(b.Supplier_Name); });
    return rows;
  });
}

function addSupplier(payload) {
  return api_(ADMIN_ROLES, function (user) {
    return withLock_(function () {
      const p = payload || {};
      const name = requireText_(p.name, 'Supplier name');
      const rows = readRows_(SH.SUPPLIERS);
      if (rows.some(function (r) { return normKey_(r.Supplier_Name) === normKey_(name); })) throw apiError_('DUPLICATE', 'Supplier name already exists.');
      const record = {
        Supplier_ID: newId_(), Supplier_Name: name,
        Contact_Person: clean_(p.contactPerson), Phone: clean_(p.phone),
        Email: clean_(p.email), Address: clean_(p.address),
        Active: p.active === false || p.active === 'false' ? false : true,
        Created_At: nowStamp_()
      };
      appendObjects_(SH.SUPPLIERS, [record]);
      invalidateCache_(['suppliers']);
      audit_(user.email, 'ADD_SUPPLIER', 'Supplier Master', record.Supplier_ID, '', JSON.stringify(record));
      return { supplierId: record.Supplier_ID };
    });
  });
}

function updateSupplier(supplierId, payload) {
  return api_(ADMIN_ROLES, function (user) {
    return withLock_(function () {
      const id = requireText_(supplierId, 'Supplier ID');
      const rows = readRows_(SH.SUPPLIERS);
      const existing = rows.filter(function (r) { return clean_(r.Supplier_ID) === id; })[0];
      if (!existing) throw apiError_('NOT_FOUND', 'Supplier not found.');
      const p = payload || {};
      const name = requireText_(p.name !== undefined ? p.name : existing.Supplier_Name, 'Supplier name');
      if (rows.some(function (r) { return clean_(r.Supplier_ID) !== id && normKey_(r.Supplier_Name) === normKey_(name); })) throw apiError_('DUPLICATE', 'Supplier name already exists.');
      const old = JSON.stringify(existing);
      existing.Supplier_Name = name;
      existing.Contact_Person = p.contactPerson !== undefined ? clean_(p.contactPerson) : clean_(existing.Contact_Person);
      existing.Phone = p.phone !== undefined ? clean_(p.phone) : clean_(existing.Phone);
      existing.Email = p.email !== undefined ? clean_(p.email) : clean_(existing.Email);
      existing.Address = p.address !== undefined ? clean_(p.address) : clean_(existing.Address);
      existing.Active = p.active !== undefined ? (p.active === true || p.active === 'true') : isTrue_(existing.Active);
      updateObjectRow_(SH.SUPPLIERS, existing._row, existing);
      invalidateCache_(['suppliers']);
      audit_(user.email, 'UPDATE_SUPPLIER', 'Supplier Master', id, old, JSON.stringify(existing));
      return { supplierId: id };
    });
  });
}

/* --------------------------------------------------------------------------
 * Purchase Indent
 * -------------------------------------------------------------------------- */

function activeAlertMap_() {
  const alerts = readRows_(SH.ALERTS).filter(function (a) { return !clean_(a.Resolved_At); });
  const map = {};
  alerts.forEach(function (a) {
    const edp = clean_(a.EDP_No);
    if (!map[edp] || parseStamp_(a.Alert_Triggered_At) > parseStamp_(map[edp].Alert_Triggered_At)) map[edp] = a;
  });
  return map;
}

function receivedByPurchaseIndentItem_() {
  const receivedItems = readRows_(SH.RECEIVED_ITEMS);
  const headers = readRows_(SH.RECEIVED_HEADER);
  const headerMap = {};
  headers.forEach(function (h) { headerMap[clean_(h.Receipt_ID)] = h; });
  const map = {};
  receivedItems.forEach(function (ri) {
    const id = clean_(ri.Purchase_Indent_Item_ID);
    if (!id) return;
    if (!map[id]) map[id] = { qty: 0, lastDate: '', lastPo: '', invoices: [] };
    map[id].qty = round3_(map[id].qty + num_(ri.Received_Qty));
    const h = headerMap[clean_(ri.Receipt_ID)];
    if (h) {
      const dk = dateKey_(h.Received_Date);
      if (dk && dk >= dateKey_(map[id].lastDate)) {
        map[id].lastDate = clean_(h.Received_Date);
        map[id].lastPo = clean_(h.PO_No);
      }
      map[id].invoices.push({ invoiceNo: clean_(h.Invoice_No), poNo: clean_(h.PO_No), date: clean_(h.Received_Date), qty: round3_(ri.Received_Qty) });
    }
  });
  return map;
}

function purchaseIndentSummaryRow_(header, items, receivedMap, stockMap, itemMap) {
  let requested = 0;
  let received = 0;
  let hasReceived = false;
  const lines = items.map(function (it) {
    const rec = receivedMap[clean_(it.Purchase_Indent_Item_ID)] || { qty: 0, lastDate: '', lastPo: '', invoices: [] };
    requested = round3_(requested + num_(it.Requested_Qty));
    received = round3_(received + num_(rec.qty));
    if (num_(rec.qty) > 0) hasReceived = true;
    const master = itemMap[clean_(it.EDP_No)] || {};
    return {
      Purchase_Indent_Item_ID: clean_(it.Purchase_Indent_Item_ID),
      EDP_No: clean_(it.EDP_No),
      Item_Name: clean_(master.Item_Name),
      Unit: clean_(master.Unit),
      Category: clean_(master.Category),
      Requested_Qty: round3_(it.Requested_Qty),
      Stock_At_Request: round3_(it.Stock_At_Request),
      Available_Stock: stockMap[clean_(it.EDP_No)] ? stockMap[clean_(it.EDP_No)].Available_Stock : 0,
      Received_Qty: round3_(rec.qty),
      Last_Received_Date: rec.lastDate || '',
      Last_PO_No: rec.lastPo || '',
      Invoices: rec.invoices,
      Remarks: clean_(it.Remarks)
    };
  });
  return {
    Purchase_Indent_ID: clean_(header.Purchase_Indent_ID),
    Purchase_Indent_No: clean_(header.Purchase_Indent_No),
    Purchase_Indent_Date: clean_(header.Purchase_Indent_Date),
    Remarks: clean_(header.Remarks),
    Created_By: clean_(header.Created_By),
    Created_At: header.Created_At,
    Updated_At: header.Updated_At,
    Item_Count: lines.length,
    Requested_Qty: requested,
    Received_Qty: received,
    Has_Received: hasReceived,
    Items: lines
  };
}

function buildPurchaseIndentDetails_(idOrNo) {
  const key = clean_(idOrNo);
  const headers = readRows_(SH.PI_HEADER);
  const header = headers.filter(function (h) {
    return clean_(h.Purchase_Indent_ID) === key || normKey_(h.Purchase_Indent_No) === normKey_(key);
  })[0];
  if (!header) throw apiError_('NOT_FOUND', 'Purchase indent not found.');
  const items = readRows_(SH.PI_ITEMS).filter(function (i) { return clean_(i.Purchase_Indent_ID) === clean_(header.Purchase_Indent_ID); });
  const stockRows = buildStockRows_();
  const stockMap = {};
  const itemMap = {};
  stockRows.forEach(function (r) { stockMap[r.EDP_No] = r; itemMap[r.EDP_No] = r; });
  const summary = purchaseIndentSummaryRow_(header, items, receivedByPurchaseIndentItem_(), stockMap, itemMap);
  const links = readRows_(SH.ALERT_PI_LINKS).filter(function (l) { return clean_(l.Purchase_Indent_ID) === clean_(header.Purchase_Indent_ID); });
  summary.Alert_Links = links;
  return summary;
}

function getPurchaseIndents(filters) {
  return api_(READ_ROLES, function () {
    const f = filters || {};
    const headers = readRows_(SH.PI_HEADER);
    const allItems = readRows_(SH.PI_ITEMS);
    const itemsByPi = {};
    allItems.forEach(function (i) {
      const id = clean_(i.Purchase_Indent_ID);
      if (!itemsByPi[id]) itemsByPi[id] = [];
      itemsByPi[id].push(i);
    });
    const receivedMap = receivedByPurchaseIndentItem_();
    const stockRows = buildStockRows_();
    const stockMap = {};
    const itemMap = {};
    stockRows.forEach(function (r) { stockMap[r.EDP_No] = r; itemMap[r.EDP_No] = r; });

    let rows = headers.map(function (h) {
      return purchaseIndentSummaryRow_(h, itemsByPi[clean_(h.Purchase_Indent_ID)] || [], receivedMap, stockMap, itemMap);
    });
    if (f.from || f.to) rows = rows.filter(function (r) { return inRange_(r.Purchase_Indent_Date, f.from, f.to); });
    if (f.purchaseIndentNo) rows = rows.filter(function (r) { return includesText_(r.Purchase_Indent_No, f.purchaseIndentNo); });
    if (f.search) {
      rows = rows.filter(function (r) {
        if (includesText_(r.Purchase_Indent_No + ' ' + r.Remarks + ' ' + r.Created_By, f.search)) return true;
        return r.Items.some(function (i) { return includesText_(i.EDP_No + ' ' + i.Item_Name, f.search); });
      });
    }
    if (f.edpNo) rows = rows.filter(function (r) { return r.Items.some(function (i) { return normKey_(i.EDP_No) === normKey_(f.edpNo); }); });
    if (f.itemName) rows = rows.filter(function (r) { return r.Items.some(function (i) { return includesText_(i.Item_Name, f.itemName); }); });
    sortByDateDesc_(rows, 'Purchase_Indent_Date');
    return rows;
  });
}

function getPurchaseIndentDetails(purchaseIndentIdOrNo) {
  return api_(READ_ROLES, function () {
    return buildPurchaseIndentDetails_(purchaseIndentIdOrNo);
  });
}

function createPurchaseIndent(payload) {
  return api_(WRITE_ROLES, function (user) {
    return withLock_(function () {
      const p = payload || {};
      const date = normalizeDate_(p.date, 'Purchase indent date', true);
      const remarks = clean_(p.remarks);
      const rawItems = Array.isArray(p.items) ? p.items : [];
      if (!rawItems.length) throw apiError_('VALIDATION', 'Add at least one item to the purchase indent.');

      const stockRows = buildStockRows_();
      const itemMap = {};
      stockRows.forEach(function (r) { itemMap[r.EDP_No] = r; });
      const consolidated = consolidateRequestItems_(rawItems, itemMap);
      const alertMap = activeAlertMap_();
      const links = readRows_(SH.ALERT_PI_LINKS);
      const warnings = [];
      consolidated.forEach(function (line) {
        const alert = alertMap[line.EDP_No];
        if (!alert) return;
        const existing = links.filter(function (l) { return clean_(l.Alert_ID) === clean_(alert.Alert_ID); });
        if (existing.length) {
          warnings.push({
            edpNo: line.EDP_No,
            itemName: line.Item_Name,
            alertId: clean_(alert.Alert_ID),
            existingLinks: existing.map(function (l) {
              return {
                Purchase_Indent_No: clean_(l.Purchase_Indent_No),
                Purchase_Indent_Date: clean_(l.Purchase_Indent_Date),
                Requested_Qty: round3_(l.Requested_Qty)
              };
            })
          });
        }
      });
      if (warnings.length && !p.confirmMultiple) {
        return { needsConfirmation: true, warnings: warnings };
      }

      let indentNo = clean_(p.purchaseIndentNo);
      if (indentNo) {
        const headersCheck = readRows_(SH.PI_HEADER);
        if (headersCheck.some(function (h) { return normKey_(h.Purchase_Indent_No) === normKey_(indentNo); })) {
          throw apiError_('DUPLICATE', 'Purchase indent number ' + indentNo + ' already exists.');
        }
      } else {
        indentNo = nextDocumentNumber_('PI/', SH.PI_HEADER, 'Purchase_Indent_No', 1001);
      }

      const now = nowStamp_();
      const header = {
        Purchase_Indent_ID: newId_(),
        Purchase_Indent_No: indentNo,
        Purchase_Indent_Date: date,
        Remarks: remarks,
        Created_By: user.name || user.email,
        Created_At: now,
        Updated_At: now
      };
      const itemRecords = consolidated.map(function (line) {
        return {
          Purchase_Indent_Item_ID: newId_(),
          Purchase_Indent_ID: header.Purchase_Indent_ID,
          EDP_No: line.EDP_No,
          Requested_Qty: line.Requested_Qty,
          Stock_At_Request: line.Stock_At_Request,
          Remarks: line.Remarks
        };
      });

      let headerStart = 0;
      let itemStart = 0;
      let linkStart = 0;
      let linkCount = 0;
      try {
        headerStart = appendObjects_(SH.PI_HEADER, [header]);
        itemStart = appendObjects_(SH.PI_ITEMS, itemRecords);
        const linkRows = [];
        consolidated.forEach(function (line) {
          const alert = alertMap[line.EDP_No];
          if (!alert) return;
          linkRows.push({
            Link_ID: newId_(),
            Alert_ID: alert.Alert_ID,
            Purchase_Indent_ID: header.Purchase_Indent_ID,
            Purchase_Indent_No: indentNo,
            Purchase_Indent_Date: date,
            Requested_Qty: line.Requested_Qty,
            Linked_At: now
          });
        });
        linkCount = linkRows.length;
        if (linkRows.length) linkStart = appendObjects_(SH.ALERT_PI_LINKS, linkRows);
      } catch (error) {
        if (linkStart) deleteSheetRows_(SH.ALERT_PI_LINKS, linkStart, linkCount);
        if (itemStart) deleteSheetRows_(SH.PI_ITEMS, itemStart, itemRecords.length);
        if (headerStart) deleteSheetRows_(SH.PI_HEADER, headerStart, 1);
        throw error;
      }
      audit_(user.email, 'CREATE_PURCHASE_INDENT', 'Purchase Indent', header.Purchase_Indent_ID, '', JSON.stringify({ header: header, items: itemRecords }));
      return buildPurchaseIndentDetails_(header.Purchase_Indent_ID);
    });
  });
}

function consolidateRequestItems_(rawItems, itemMap) {
  const order = [];
  const map = {};
  rawItems.forEach(function (raw, index) {
    const p = raw || {};
    const edp = requireText_(p.edpNo, 'EDP Number in line ' + (index + 1));
    const item = itemMap[edp] || itemMap[Object.keys(itemMap).filter(function (k) { return normKey_(k) === normKey_(edp); })[0]];
    if (!item) throw apiError_('VALIDATION', 'EDP Number ' + edp + ' was not found in Item Master.');
    if (!item.Active) throw apiError_('VALIDATION', 'Item ' + item.EDP_No + ' is inactive and cannot be added to a new purchase indent.');
    const qty = requirePositive_(p.requestedQty, 'Requested quantity for ' + item.Item_Name);
    if (!map[item.EDP_No]) {
      map[item.EDP_No] = {
        EDP_No: item.EDP_No,
        Item_Name: item.Item_Name,
        Unit: item.Unit,
        Requested_Qty: 0,
        Stock_At_Request: item.Available_Stock,
        Remarks: clean_(p.remarks),
        Alert_Qty: item.Alert_Qty
      };
      order.push(item.EDP_No);
    } else {
      const extra = clean_(p.remarks);
      if (extra && map[item.EDP_No].Remarks.indexOf(extra) === -1) {
        map[item.EDP_No].Remarks = (map[item.EDP_No].Remarks ? map[item.EDP_No].Remarks + '; ' : '') + extra;
      }
    }
    map[item.EDP_No].Requested_Qty = round3_(map[item.EDP_No].Requested_Qty + qty);
  });
  return order.map(function (edp) { return map[edp]; });
}

function updatePurchaseIndent(purchaseIndentId, payload) {
  return api_(WRITE_ROLES, function (user) {
    return withLock_(function () {
      const id = requireText_(purchaseIndentId, 'Purchase indent ID');
      const p = payload || {};
      const headers = readRows_(SH.PI_HEADER);
      const header = headers.filter(function (h) { return clean_(h.Purchase_Indent_ID) === id; })[0];
      if (!header) throw apiError_('NOT_FOUND', 'Purchase indent not found.');
      const existingItems = readRows_(SH.PI_ITEMS).filter(function (i) { return clean_(i.Purchase_Indent_ID) === id; });
      const oldAudit = JSON.stringify({ header: header, items: existingItems });
      const receivedMap = receivedByPurchaseIndentItem_();
      const stockRows = buildStockRows_();
      const itemMap = {};
      stockRows.forEach(function (r) { itemMap[r.EDP_No] = r; });

      const newNo = clean_(p.purchaseIndentNo) || clean_(header.Purchase_Indent_No);
      if (headers.some(function (h) { return clean_(h.Purchase_Indent_ID) !== id && normKey_(h.Purchase_Indent_No) === normKey_(newNo); })) {
        throw apiError_('DUPLICATE', 'Purchase indent number ' + newNo + ' already exists.');
      }
      const date = normalizeDate_(p.date, 'Purchase indent date', true);
      const remarks = p.remarks !== undefined ? clean_(p.remarks) : clean_(header.Remarks);
      const rawItems = Array.isArray(p.items) ? p.items : [];
      if (!rawItems.length) throw apiError_('VALIDATION', 'A purchase indent must contain at least one item.');

      const existingById = {};
      existingItems.forEach(function (i) { existingById[clean_(i.Purchase_Indent_Item_ID)] = i; });
      const seenEdp = {};
      const toUpdate = [];
      const toInsert = [];
      const keepIds = {};

      rawItems.forEach(function (raw, index) {
        const line = raw || {};
        const lineId = clean_(line.purchaseIndentItemId);
        const edp = requireText_(line.edpNo, 'EDP Number in line ' + (index + 1));
        const master = itemMap[edp];
        if (!master) throw apiError_('VALIDATION', 'EDP Number ' + edp + ' was not found in Item Master.');
        if (seenEdp[normKey_(edp)]) throw apiError_('VALIDATION', 'Duplicate item ' + edp + ' in the purchase indent. Combine the quantities into one row.');
        seenEdp[normKey_(edp)] = true;
        const qty = requirePositive_(line.requestedQty, 'Requested quantity for ' + master.Item_Name);
        if (lineId && existingById[lineId]) {
          const old = existingById[lineId];
          if (normKey_(old.EDP_No) !== normKey_(edp)) {
            throw apiError_('LOCKED', 'An existing purchase indent line cannot change its item. Remove the line and add a fresh line instead.');
          }
          old.EDP_No = edp;
          old.Requested_Qty = qty;
          old.Remarks = clean_(line.remarks);
          if (!old.Stock_At_Request) old.Stock_At_Request = master.Available_Stock;
          toUpdate.push(old);
          keepIds[lineId] = true;
        } else {
          toInsert.push({
            Purchase_Indent_Item_ID: newId_(),
            Purchase_Indent_ID: id,
            EDP_No: edp,
            Requested_Qty: qty,
            Stock_At_Request: master.Available_Stock,
            Remarks: clean_(line.remarks)
          });
        }
      });

      const toDelete = existingItems.filter(function (i) {
        if (keepIds[clean_(i.Purchase_Indent_Item_ID)]) return false;
        const rec = receivedMap[clean_(i.Purchase_Indent_Item_ID)];
        if (rec && num_(rec.qty) > 0) {
          throw apiError_('LOCKED', 'Item ' + i.EDP_No + ' has received quantity and cannot be removed from the purchase indent.');
        }
        return true;
      });

      const snapHeader = snapshotSheet_(SH.PI_HEADER);
      const snapItems = snapshotSheet_(SH.PI_ITEMS);
      const snapLinks = snapshotSheet_(SH.ALERT_PI_LINKS);
      try {
        header.Purchase_Indent_No = newNo;
        header.Purchase_Indent_Date = date;
        header.Remarks = remarks;
        header.Updated_At = nowStamp_();
        updateObjectRow_(SH.PI_HEADER, header._row, header);
        toUpdate.forEach(function (i) { updateObjectRow_(SH.PI_ITEMS, i._row, i); });
        if (toInsert.length) appendObjects_(SH.PI_ITEMS, toInsert);

        const deletedItemIds = {};
        toDelete.forEach(function (i) { deletedItemIds[clean_(i.Purchase_Indent_Item_ID)] = true; });
        toDelete.slice().sort(function (a, b) { return b._row - a._row; }).forEach(function (i) {
          deleteSheetRows_(SH.PI_ITEMS, i._row, 1);
        });

        const slowLinks = readRows_(SH.ALERT_PI_LINKS).filter(function (l) { return clean_(l.Purchase_Indent_ID) === id; });
        const linksToDelete = slowLinks.filter(function (l) { return deletedItemIds[clean_(l.Purchase_Indent_Item_ID)]; });
        linksToDelete.sort(function (a, b) { return b._row - a._row; }).forEach(function (l) {
          deleteSheetRows_(SH.ALERT_PI_LINKS, l._row, 1);
        });
        slowLinks.forEach(function (l) {
          if (deletedItemIds[clean_(l.Purchase_Indent_Item_ID)]) return;
          const changed = toUpdate.filter(function (i) { return clean_(i.Purchase_Indent_Item_ID) === clean_(l.Purchase_Indent_Item_ID); })[0];
          if (changed) {
            l.Requested_Qty = changed.Requested_Qty;
            l.Purchase_Indent_No = newNo;
            l.Purchase_Indent_Date = date;
            updateObjectRow_(SH.ALERT_PI_LINKS, l._row, l);
          }
        });
      } catch (error) {
        restoreSheet_(snapHeader);
        restoreSheet_(snapItems);
        restoreSheet_(snapLinks);
        throw error;
      }
      audit_(user.email, 'UPDATE_PURCHASE_INDENT', 'Purchase Indent', id, oldAudit, JSON.stringify({ header: header, updated: toUpdate, inserted: toInsert.length, deleted: toDelete.length }));
      return buildPurchaseIndentDetails_(id);
    });
  });
}

/* --------------------------------------------------------------------------
 * Material Received
 * -------------------------------------------------------------------------- */

function saveMaterialReceived(payload) {
  return api_(WRITE_ROLES, function (user) {
    return withLock_(function () {
      const p = payload || {};
      const submissionId = clean_(p.submissionId);
      if (submissionId) {
        const prior = readRows_(SH.SUBMISSIONS).filter(function (s) { return clean_(s.Submission_ID) === submissionId; })[0];
        if (prior) return { receiptId: clean_(prior.Record_ID), duplicateSubmission: true, message: 'This receipt was already saved.' };
      }

      const date = normalizeDate_(p.receivedDate, 'Material received date', true);
      const poNo = requireText_(p.poNo, 'PO Number');
      const invoiceNo = requireText_(p.invoiceNo, 'Invoice Number');
      const supplierId = requireText_(p.supplierId, 'Supplier');
      const remarks = clean_(p.remarks);

      const suppliers = readRows_(SH.SUPPLIERS);
      const supplier = suppliers.filter(function (s) { return clean_(s.Supplier_ID) === supplierId; })[0];
      if (!supplier) throw apiError_('VALIDATION', 'The selected supplier was not found.');
      if (!isTrue_(supplier.Active)) throw apiError_('VALIDATION', 'The selected supplier is inactive.');

      const existingHeaders = readRows_(SH.RECEIVED_HEADER);
      const duplicateInvoice = existingHeaders.filter(function (h) {
        return normKey_(h.Supplier_ID) === normKey_(supplierId) && normKey_(h.Invoice_No) === normKey_(invoiceNo);
      })[0];
      if (duplicateInvoice) {
        throw apiError_('DUPLICATE', 'Invoice ' + invoiceNo + ' is already recorded for this supplier (PO ' + clean_(duplicateInvoice.PO_No) + ', ' + clean_(duplicateInvoice.Received_Date) + '). Check the invoice before saving.');
      }

      const stockRows = buildStockRows_();
      const itemMap = {};
      stockRows.forEach(function (r) { itemMap[r.EDP_No] = r; });
      const piItems = readRows_(SH.PI_ITEMS);
      const piItemMap = {};
      piItems.forEach(function (i) { piItemMap[clean_(i.Purchase_Indent_Item_ID)] = i; });

      let linkedPiItemMapByEdp = {};
      if (clean_(p.purchaseIndentId)) {
        piItems.forEach(function (i) {
          if (clean_(i.Purchase_Indent_ID) === clean_(p.purchaseIndentId)) linkedPiItemMapByEdp[clean_(i.EDP_No)] = i;
        });
      }

      const rawItems = Array.isArray(p.items) ? p.items : [];
      if (!rawItems.length) throw apiError_('VALIDATION', 'Add at least one received item.');

      const consolidated = [];
      const seen = {};
      rawItems.forEach(function (raw, index) {
        const line = raw || {};
        const edp = requireText_(line.edpNo, 'EDP Number in line ' + (index + 1));
        const master = itemMap[edp];
        if (!master) throw apiError_('VALIDATION', 'EDP Number ' + edp + ' was not found in Item Master.');
        const qty = requirePositive_(line.receivedQty, 'Received quantity for ' + master.Item_Name);
        let piItemId = clean_(line.purchaseIndentItemId);
        if (!piItemId && linkedPiItemMapByEdp[master.EDP_No]) piItemId = clean_(linkedPiItemMapByEdp[master.EDP_No].Purchase_Indent_Item_ID);
        if (piItemId) {
          const piItem = piItemMap[piItemId];
          if (!piItem) throw apiError_('VALIDATION', 'The linked purchase indent line was not found.');
          if (normKey_(piItem.EDP_No) !== normKey_(master.EDP_No)) throw apiError_('VALIDATION', 'The linked purchase indent line does not match item ' + master.EDP_No + '.');
        }
        const key = normKey_(master.EDP_No);
        if (seen[key]) {
          seen[key].Received_Qty = round3_(seen[key].Received_Qty + qty);
          if (piItemId && !seen[key].Purchase_Indent_Item_ID) seen[key].Purchase_Indent_Item_ID = piItemId;
        } else {
          const rec = {
            EDP_No: master.EDP_No,
            Item_Name: master.Item_Name,
            Unit: master.Unit,
            Received_Qty: qty,
            Purchase_Indent_Item_ID: piItemId || ''
          };
          seen[key] = rec;
          consolidated.push(rec);
        }
      });

      const now = nowStamp_();
      const header = {
        Receipt_ID: newId_(),
        Received_Date: date,
        PO_No: poNo,
        Invoice_No: invoiceNo,
        Supplier_ID: supplierId,
        Remarks: remarks,
        Created_By: user.name || user.email,
        Created_At: now,
        Updated_At: now
      };
      const itemRecords = consolidated.map(function (line) {
        return {
          Receipt_Item_ID: newId_(),
          Receipt_ID: header.Receipt_ID,
          Purchase_Indent_Item_ID: line.Purchase_Indent_Item_ID || '',
          EDP_No: line.EDP_No,
          Received_Qty: line.Received_Qty
        };
      });

      let headerStart = 0;
      let itemStart = 0;
      let submissionStart = 0;
      try {
        headerStart = appendObjects_(SH.RECEIVED_HEADER, [header]);
        itemStart = appendObjects_(SH.RECEIVED_ITEMS, itemRecords);
        recalculateStockBalanceInternal_();
        if (submissionId) submissionStart = appendObjects_(SH.SUBMISSIONS, [{ Submission_ID: submissionId, Module: 'Material Received', Record_ID: header.Receipt_ID, User_Email: user.email, Created_At: now }]);
      } catch (error) {
        if (submissionStart) deleteSheetRows_(SH.SUBMISSIONS, submissionStart, 1);
        if (itemStart) deleteSheetRows_(SH.RECEIVED_ITEMS, itemStart, itemRecords.length);
        if (headerStart) deleteSheetRows_(SH.RECEIVED_HEADER, headerStart, 1);
        try { recalculateStockBalanceInternal_(); } catch (ignored) {}
        throw error;
      }
      invalidateCache_(['stock', 'items', 'alerts']);
      audit_(user.email, 'MATERIAL_RECEIVED', 'Material Received', header.Receipt_ID, '', JSON.stringify({ header: header, items: itemRecords }));
      return {
        receiptId: header.Receipt_ID,
        receiptNo: header.Invoice_No,
        poNo: header.PO_No,
        duplicateSubmission: false,
        items: itemRecords
      };
    });
  });
}

function getMaterialReceivedHistory(filters) {
  return api_(READ_ROLES, function () {
    const f = filters || {};
    const data = computeStock_();
    const suppliers = getCachedRows_(SH.SUPPLIERS, 'suppliers');
    const supplierMap = {};
    suppliers.forEach(function (s) { supplierMap[clean_(s.Supplier_ID)] = s; });
    const piItems = readRows_(SH.PI_ITEMS);
    const piItemMap = {};
    piItems.forEach(function (i) { piItemMap[clean_(i.Purchase_Indent_Item_ID)] = i; });
    const piHeaders = readRows_(SH.PI_HEADER);
    const piHeaderMap = {};
    piHeaders.forEach(function (h) { piHeaderMap[clean_(h.Purchase_Indent_ID)] = h; });

    let rows = data.receivedItems.map(function (ri) {
      const h = data.receivedMap[clean_(ri.Receipt_ID)] || {};
      const master = data.itemMap[clean_(ri.EDP_No)] || {};
      const supplier = supplierMap[clean_(h.Supplier_ID)] || {};
      const piItem = piItemMap[clean_(ri.Purchase_Indent_Item_ID)] || {};
      const piHeader = piHeaderMap[clean_(piItem.Purchase_Indent_ID)] || {};
      return {
        Receipt_ID: clean_(h.Receipt_ID),
        Receipt_Item_ID: clean_(ri.Receipt_Item_ID),
        Received_Date: clean_(h.Received_Date),
        PO_No: clean_(h.PO_No),
        Invoice_No: clean_(h.Invoice_No),
        Supplier_ID: clean_(h.Supplier_ID),
        Supplier_Name: clean_(supplier.Supplier_Name),
        EDP_No: clean_(ri.EDP_No),
        Item_Name: clean_(master.Item_Name),
        Category: clean_(master.Category),
        Unit: clean_(master.Unit),
        Received_Qty: round3_(ri.Received_Qty),
        Purchase_Indent_No: clean_(piHeader.Purchase_Indent_No),
        Purchase_Indent_Date: clean_(piHeader.Purchase_Indent_Date),
        Remarks: clean_(h.Remarks),
        Created_By: clean_(h.Created_By),
        Created_At: h.Created_At
      };
    });
    if (f.from || f.to) rows = rows.filter(function (r) { return inRange_(r.Received_Date, f.from, f.to); });
    if (f.poNo) rows = rows.filter(function (r) { return includesText_(r.PO_No, f.poNo); });
    if (f.invoiceNo) rows = rows.filter(function (r) { return includesText_(r.Invoice_No, f.invoiceNo); });
    if (f.supplierId) rows = rows.filter(function (r) { return clean_(r.Supplier_ID) === clean_(f.supplierId); });
    if (f.edpNo) rows = rows.filter(function (r) { return normKey_(r.EDP_No) === normKey_(f.edpNo); });
    if (f.itemName) rows = rows.filter(function (r) { return includesText_(r.Item_Name, f.itemName); });
    if (f.search) rows = rows.filter(function (r) { return includesText_(r.PO_No + ' ' + r.Invoice_No + ' ' + r.Supplier_Name + ' ' + r.EDP_No + ' ' + r.Item_Name, f.search); });
    sortByDateDesc_(rows, 'Received_Date');
    return rows;
  });
}

function getPOWiseReceivedReport(filters) {
  return api_(READ_ROLES, function () {
    const f = filters || {};
    const data = computeStock_();
    const suppliers = getCachedRows_(SH.SUPPLIERS, 'suppliers');
    const supplierMap = {};
    suppliers.forEach(function (s) { supplierMap[clean_(s.Supplier_ID)] = s; });
    const piItems = readRows_(SH.PI_ITEMS);
    const piItemMap = {};
    piItems.forEach(function (i) { piItemMap[clean_(i.Purchase_Indent_Item_ID)] = i; });
    const piHeaders = readRows_(SH.PI_HEADER);
    const piHeaderMap = {};
    piHeaders.forEach(function (h) { piHeaderMap[clean_(h.Purchase_Indent_ID)] = h; });

    const groups = {};
    data.receivedItems.forEach(function (ri) {
      const h = data.receivedMap[clean_(ri.Receipt_ID)];
      if (!h) return;
      if ((f.from || f.to) && !inRange_(h.Received_Date, f.from, f.to)) return;
      if (f.poNo && !includesText_(h.PO_No, f.poNo)) return;
      if (f.edpNo && normKey_(h.EDP_No) !== normKey_(f.edpNo) && normKey_(ri.EDP_No) !== normKey_(f.edpNo)) return;
      if (f.supplierId && clean_(h.Supplier_ID) !== clean_(f.supplierId)) return;
      const edp = clean_(ri.EDP_No);
      const master = data.itemMap[edp] || {};
      if (f.itemName && !includesText_(master.Item_Name, f.itemName)) return;
      const key = normKey_(h.PO_No) + '||' + normKey_(edp);
      if (!groups[key]) {
        groups[key] = {
          PO_No: clean_(h.PO_No),
          EDP_No: edp,
          Item_Name: clean_(master.Item_Name),
          Category: clean_(master.Category),
          Unit: clean_(master.Unit),
          Total_Received: 0,
          Invoice_Count: 0,
          First_Received_Date: '',
          Last_Received_Date: '',
          _firstKey: '',
          _lastKey: '',
          _invoices: {},
          _suppliers: {},
          _pis: {}
        };
      }
      const g = groups[key];
      g.Total_Received = round3_(g.Total_Received + num_(ri.Received_Qty));
      g._invoices[normKey_(h.Invoice_No)] = true;
      const supplier = supplierMap[clean_(h.Supplier_ID)] || {};
      if (supplier.Supplier_Name) g._suppliers[clean_(supplier.Supplier_Name)] = true;
      const piItem = piItemMap[clean_(ri.Purchase_Indent_Item_ID)];
      if (piItem) {
        const piHeader = piHeaderMap[clean_(piItem.Purchase_Indent_ID)];
        if (piHeader) g._pis[clean_(piHeader.Purchase_Indent_No)] = true;
      }
      const dk = dateKey_(h.Received_Date);
      if (dk && (!g._firstKey || dk < g._firstKey)) { g._firstKey = dk; g.First_Received_Date = clean_(h.Received_Date); }
      if (dk && (!g._lastKey || dk > g._lastKey)) { g._lastKey = dk; g.Last_Received_Date = clean_(h.Received_Date); }
    });

    const rows = Object.keys(groups).map(function (key) {
      const g = groups[key];
      return {
        PO_No: g.PO_No,
        EDP_No: g.EDP_No,
        Item_Name: g.Item_Name,
        Category: g.Category,
        Unit: g.Unit,
        Total_Received: g.Total_Received,
        Invoice_Count: Object.keys(g._invoices).length,
        First_Received_Date: g.First_Received_Date,
        Last_Received_Date: g.Last_Received_Date,
        Suppliers: Object.keys(g._suppliers).join(', '),
        Purchase_Indents: Object.keys(g._pis).join(', ')
      };
    });
    rows.sort(function (a, b) {
      const c = a.PO_No.localeCompare(b.PO_No, undefined, { numeric: true });
      return c !== 0 ? c : a.EDP_No.localeCompare(b.EDP_No, undefined, { numeric: true });
    });
    return rows;
  });
}

function getPODetails(poNo) {
  return api_(READ_ROLES, function () {
    const target = requireText_(poNo, 'PO Number');
    const data = computeStock_();
    const suppliers = getCachedRows_(SH.SUPPLIERS, 'suppliers');
    const supplierMap = {};
    suppliers.forEach(function (s) { supplierMap[clean_(s.Supplier_ID)] = s; });
    const piItems = readRows_(SH.PI_ITEMS);
    const piItemMap = {};
    piItems.forEach(function (i) { piItemMap[clean_(i.Purchase_Indent_Item_ID)] = i; });
    const piHeaders = readRows_(SH.PI_HEADER);
    const piHeaderMap = {};
    piHeaders.forEach(function (h) { piHeaderMap[clean_(h.Purchase_Indent_ID)] = h; });

    const headers = data.receivedHeaders.filter(function (h) { return normKey_(h.PO_No) === normKey_(target); });
    if (!headers.length) throw apiError_('NOT_FOUND', 'No material receipts were found for PO ' + target + '.');
    headers.sort(function (a, b) { return dateKey_(a.Received_Date).localeCompare(dateKey_(b.Received_Date)); });

    const receipts = headers.map(function (h) {
      const supplier = supplierMap[clean_(h.Supplier_ID)] || {};
      const items = data.receivedItems.filter(function (ri) { return clean_(ri.Receipt_ID) === clean_(h.Receipt_ID); }).map(function (ri) {
        const master = data.itemMap[clean_(ri.EDP_No)] || {};
        const piItem = piItemMap[clean_(ri.Purchase_Indent_Item_ID)] || {};
        const piHeader = piHeaderMap[clean_(piItem.Purchase_Indent_ID)] || {};
        return {
          EDP_No: clean_(ri.EDP_No),
          Item_Name: clean_(master.Item_Name),
          Unit: clean_(master.Unit),
          Received_Qty: round3_(ri.Received_Qty),
          Purchase_Indent_No: clean_(piHeader.Purchase_Indent_No)
        };
      });
      return {
        Receipt_ID: clean_(h.Receipt_ID),
        Received_Date: clean_(h.Received_Date),
        Invoice_No: clean_(h.Invoice_No),
        Supplier_Name: clean_(supplier.Supplier_Name),
        Remarks: clean_(h.Remarks),
        Created_By: clean_(h.Created_By),
        Items: items,
        Total_Qty: round3_(items.reduce(function (sum, i) { return sum + i.Received_Qty; }, 0))
      };
    });

    const totalsMap = {};
    receipts.forEach(function (r) {
      r.Items.forEach(function (i) {
        if (!totalsMap[i.EDP_No]) {
          totalsMap[i.EDP_No] = { EDP_No: i.EDP_No, Item_Name: i.Item_Name, Unit: i.Unit, Received_Qty: 0, Invoice_Count: 0 };
        }
        totalsMap[i.EDP_No].Received_Qty = round3_(totalsMap[i.EDP_No].Received_Qty + i.Received_Qty);
      });
    });
    receipts.forEach(function (r) {
      const seen = {};
      r.Items.forEach(function (i) { seen[i.EDP_No] = true; });
      Object.keys(seen).forEach(function (edp) { if (totalsMap[edp]) totalsMap[edp].Invoice_Count += 1; });
    });
    const totals = Object.keys(totalsMap).map(function (k) { return totalsMap[k]; });
    totals.sort(function (a, b) { return a.EDP_No.localeCompare(b.EDP_No, undefined, { numeric: true }); });

    return { PO_No: target, Receipts: receipts, Totals: totals, Invoice_Count: receipts.length };
  });
}

/* --------------------------------------------------------------------------
 * Material Issue
 * -------------------------------------------------------------------------- */

function saveMaterialIssue(payload) {
  return api_(WRITE_ROLES, function (user) {
    return withLock_(function () {
      const p = payload || {};
      const submissionId = clean_(p.submissionId);
      if (submissionId) {
        const prior = readRows_(SH.SUBMISSIONS).filter(function (s) { return clean_(s.Submission_ID) === submissionId; })[0];
        if (prior) return { issueId: clean_(prior.Record_ID), duplicateSubmission: true, message: 'This material issue was already saved.' };
      }

      const date = normalizeDate_(p.issueDate, 'Indent issue date', true);
      const indentNo = requireText_(p.indentNo, 'Indent Number');
      const departmentId = requireText_(p.departmentId, 'Department');
      const receivedBy = requireText_(p.receivedBy, 'Received By');
      const remarks = clean_(p.remarks);

      const departments = readRows_(SH.DEPARTMENTS);
      const department = departments.filter(function (d) { return clean_(d.Department_ID) === departmentId; })[0];
      if (!department) throw apiError_('VALIDATION', 'The selected department was not found.');
      if (!isTrue_(department.Active)) throw apiError_('VALIDATION', 'The selected department is inactive.');

      const existingHeaders = readRows_(SH.ISSUE_HEADER);
      if (existingHeaders.some(function (h) { return normKey_(h.Indent_No) === normKey_(indentNo); })) {
        throw apiError_('DUPLICATE', 'Indent Number ' + indentNo + ' already exists. Use a unique indent number or open the existing issue.');
      }

      const stockRows = buildStockRows_();
      const stockMap = {};
      stockRows.forEach(function (r) { stockMap[r.EDP_No] = r; });
      const rawItems = Array.isArray(p.items) ? p.items : [];
      if (!rawItems.length) throw apiError_('VALIDATION', 'Add at least one issued item.');

      const consolidated = [];
      const seen = {};
      rawItems.forEach(function (raw, index) {
        const line = raw || {};
        const edp = requireText_(line.edpNo, 'EDP Number in line ' + (index + 1));
        const master = stockMap[edp];
        if (!master) throw apiError_('VALIDATION', 'EDP Number ' + edp + ' was not found in Item Master.');
        if (!master.Active) throw apiError_('VALIDATION', 'Item ' + edp + ' is inactive and cannot be issued.');
        const qty = requirePositive_(line.issuedQty, 'Issued quantity for ' + master.Item_Name);
        const key = normKey_(edp);
        if (seen[key]) {
          seen[key].Issued_Qty = round3_(seen[key].Issued_Qty + qty);
        } else {
          seen[key] = { EDP_No: master.EDP_No, Item_Name: master.Item_Name, Unit: master.Unit, Issued_Qty: qty, Available: master.Available_Stock };
          consolidated.push(seen[key]);
        }
      });

      // Re-read stock immediately before writing; the lock guarantees this state
      // cannot be changed by another store user until the save completes.
      const freshStockRows = buildStockRows_();
      const freshMap = {};
      freshStockRows.forEach(function (r) { freshMap[r.EDP_No] = r; });
      consolidated.forEach(function (line) {
        const fresh = freshMap[line.EDP_No];
        if (!fresh) throw apiError_('VALIDATION', 'Item ' + line.EDP_No + ' was not found.');
        if (line.Issued_Qty > fresh.Available_Stock) {
          throw apiError_('INSUFFICIENT_STOCK', 'Insufficient stock for ' + line.Item_Name + ' (' + line.EDP_No + '). Available: ' + fresh.Available_Stock + ' ' + line.Unit + ', requested: ' + line.Issued_Qty + ' ' + line.Unit + '.');
        }
        line.Available_Before = fresh.Available_Stock;
        line.Balance_After = round3_(fresh.Available_Stock - line.Issued_Qty);
      });

      const now = nowStamp_();
      const header = {
        Issue_ID: newId_(),
        Indent_No: indentNo,
        Indent_Issue_Date: date,
        Department_ID: departmentId,
        Received_By: receivedBy,
        Remarks: remarks,
        Created_By: user.name || user.email,
        Created_At: now,
        Updated_At: now
      };
      const itemRecords = consolidated.map(function (line) {
        return {
          Issue_Item_ID: newId_(),
          Issue_ID: header.Issue_ID,
          EDP_No: line.EDP_No,
          Available_Qty_Before: line.Available_Before,
          Issued_Qty: line.Issued_Qty,
          Balance_Qty_After: line.Balance_After
        };
      });

      let headerStart = 0;
      let itemStart = 0;
      let submissionStart = 0;
      try {
        headerStart = appendObjects_(SH.ISSUE_HEADER, [header]);
        itemStart = appendObjects_(SH.ISSUE_ITEMS, itemRecords);
        recalculateStockBalanceInternal_();
        if (submissionId) submissionStart = appendObjects_(SH.SUBMISSIONS, [{ Submission_ID: submissionId, Module: 'Material Issue', Record_ID: header.Issue_ID, User_Email: user.email, Created_At: now }]);
      } catch (error) {
        if (submissionStart) deleteSheetRows_(SH.SUBMISSIONS, submissionStart, 1);
        if (itemStart) deleteSheetRows_(SH.ISSUE_ITEMS, itemStart, itemRecords.length);
        if (headerStart) deleteSheetRows_(SH.ISSUE_HEADER, headerStart, 1);
        try { recalculateStockBalanceInternal_(); } catch (ignored) {}
        throw error;
      }
      invalidateCache_(['stock', 'items', 'alerts']);
      audit_(user.email, 'MATERIAL_ISSUE', 'Material Issue', header.Issue_ID, '', JSON.stringify({ header: header, items: itemRecords }));
      return {
        issueId: header.Issue_ID,
        indentNo: indentNo,
        department: clean_(department.Department_Name),
        duplicateSubmission: false,
        items: itemRecords
      };
    });
  });
}

function getMaterialIssueHistory(filters) {
  return api_(READ_ROLES, function () {
    const f = filters || {};
    const data = computeStock_();
    const departments = getCachedRows_(SH.DEPARTMENTS, 'departments');
    const deptMap = {};
    departments.forEach(function (d) { deptMap[clean_(d.Department_ID)] = d; });
    let rows = data.issueItems.map(function (ii) {
      const h = data.issueMap[clean_(ii.Issue_ID)] || {};
      const master = data.itemMap[clean_(ii.EDP_No)] || {};
      const dept = deptMap[clean_(h.Department_ID)] || {};
      return {
        Issue_ID: clean_(h.Issue_ID),
        Issue_Item_ID: clean_(ii.Issue_Item_ID),
        Indent_Issue_Date: clean_(h.Indent_Issue_Date),
        Indent_No: clean_(h.Indent_No),
        Department_ID: clean_(h.Department_ID),
        Department_Name: clean_(dept.Department_Name),
        EDP_No: clean_(ii.EDP_No),
        Item_Name: clean_(master.Item_Name),
        Category: clean_(master.Category),
        Unit: clean_(master.Unit),
        Available_Qty_Before: round3_(ii.Available_Qty_Before),
        Issued_Qty: round3_(ii.Issued_Qty),
        Balance_Qty_After: round3_(ii.Balance_Qty_After),
        Received_By: clean_(h.Received_By),
        Remarks: clean_(h.Remarks),
        Created_By: clean_(h.Created_By),
        Created_At: h.Created_At
      };
    });
    if (f.from || f.to) rows = rows.filter(function (r) { return inRange_(r.Indent_Issue_Date, f.from, f.to); });
    if (f.departmentId) rows = rows.filter(function (r) { return clean_(r.Department_ID) === clean_(f.departmentId); });
    if (f.indentNo) rows = rows.filter(function (r) { return includesText_(r.Indent_No, f.indentNo); });
    if (f.edpNo) rows = rows.filter(function (r) { return normKey_(r.EDP_No) === normKey_(f.edpNo); });
    if (f.itemName) rows = rows.filter(function (r) { return includesText_(r.Item_Name, f.itemName); });
    if (f.search) rows = rows.filter(function (r) { return includesText_(r.Indent_No + ' ' + r.Department_Name + ' ' + r.EDP_No + ' ' + r.Item_Name + ' ' + r.Received_By, f.search); });
    sortByDateDesc_(rows, 'Indent_Issue_Date');
    return rows;
  });
}

/* --------------------------------------------------------------------------
 * Stock Balance and item ledger
 * -------------------------------------------------------------------------- */

function getStockBalance(filters) {
  return api_(READ_ROLES, function () {
    const f = filters || {};
    let rows = buildStockRows_();
    if (f.search) rows = rows.filter(function (r) { return includesText_(r.EDP_No + ' ' + r.Item_Name + ' ' + r.Category, f.search); });
    if (f.category) rows = rows.filter(function (r) { return normKey_(r.Category) === normKey_(f.category); });
    if (f.condition) rows = rows.filter(function (r) { return r.Stock_Condition === f.condition; });
    if (f.unit) rows = rows.filter(function (r) { return normKey_(r.Unit) === normKey_(f.unit); });
    if (f.active === true || f.active === 'true') rows = rows.filter(function (r) { return r.Active; });
    rows.sort(function (a, b) { return a.EDP_No.localeCompare(b.EDP_No, undefined, { numeric: true }); });
    return {
      rows: rows,
      summary: {
        items: rows.length,
        sufficient: rows.filter(function (r) { return r.Stock_Condition === 'Sufficient Stock'; }).length,
        low: rows.filter(function (r) { return r.Stock_Condition === 'Low Stock'; }).length,
        out: rows.filter(function (r) { return r.Stock_Condition === 'Out of Stock'; }).length
      }
    };
  });
}

function getItemTransactionHistory(edpNo, from, to) {
  return api_(READ_ROLES, function () {
    const edp = requireText_(edpNo, 'EDP Number');
    const data = computeStock_();
    const master = data.itemMap[edp];
    if (!master) throw apiError_('NOT_FOUND', 'EDP Number ' + edp + ' was not found.');

    const suppliers = getCachedRows_(SH.SUPPLIERS, 'suppliers');
    const supplierMap = {};
    suppliers.forEach(function (s) { supplierMap[clean_(s.Supplier_ID)] = s; });
    const departments = getCachedRows_(SH.DEPARTMENTS, 'departments');
    const deptMap = {};
    departments.forEach(function (d) { deptMap[clean_(d.Department_ID)] = d; });

    const entries = [];
    data.receivedItems.forEach(function (ri) {
      if (normKey_(ri.EDP_No) !== normKey_(edp)) return;
      const h = data.receivedMap[clean_(ri.Receipt_ID)];
      if (!h) return;
      const supplier = supplierMap[clean_(h.Supplier_ID)] || {};
      entries.push({
        Date: clean_(h.Received_Date),
        Type: 'Material Received',
        Reference: clean_(h.Invoice_No),
        Secondary: clean_(h.PO_No),
        Party: clean_(supplier.Supplier_Name),
        Received_Qty: round3_(ri.Received_Qty),
        Issued_Qty: 0,
        Created_At: h.Created_At,
        _order: parseStamp_(h.Created_At) || (ri._row || 0)
      });
    });
    data.issueItems.forEach(function (ii) {
      if (normKey_(ii.EDP_No) !== normKey_(edp)) return;
      const h = data.issueMap[clean_(ii.Issue_ID)];
      if (!h) return;
      const dept = deptMap[clean_(h.Department_ID)] || {};
      entries.push({
        Date: clean_(h.Indent_Issue_Date),
        Type: 'Material Issue',
        Reference: clean_(h.Indent_No),
        Secondary: '',
        Party: clean_(dept.Department_Name),
        Received_Qty: 0,
        Issued_Qty: round3_(ii.Issued_Qty),
        Created_At: h.Created_At,
        _order: parseStamp_(h.Created_At) || (ii._row || 0)
      });
    });

    entries.sort(function (a, b) {
      const ka = dateKey_(a.Date);
      const kb = dateKey_(b.Date);
      if (ka !== kb) return ka.localeCompare(kb);
      return (a._order || 0) - (b._order || 0);
    });

    const openingStock = round3_(master.Opening_Stock);
    let running = openingStock;
    entries.forEach(function (e) {
      running = round3_(running + e.Received_Qty - e.Issued_Qty);
      e.Running_Balance = running;
    });

    const startKey = from ? dateKey_(from) : '';
    const endKey = to ? dateKey_(to) : '';
    let openingBalance = openingStock;
    entries.forEach(function (e) {
      if (startKey && dateKey_(e.Date) < startKey) openingBalance = e.Running_Balance;
    });
    let rows = entries.filter(function (e) { return inRange_(e.Date, from, to); });
    rows = rows.map(function (e) {
      return {
        Date: e.Date, Type: e.Type, Reference: e.Reference, Secondary: e.Secondary,
        Party: e.Party, Received_Qty: e.Received_Qty, Issued_Qty: e.Issued_Qty,
        Running_Balance: e.Running_Balance
      };
    });
    const closingBalance = rows.length ? rows[rows.length - 1].Running_Balance : openingBalance;
    return {
      EDP_No: edp,
      Item_Name: clean_(master.Item_Name),
      Category: clean_(master.Category),
      Unit: clean_(master.Unit),
      Opening_Stock: openingStock,
      Opening_Balance: openingBalance,
      Closing_Balance: closingBalance,
      Rows: rows
    };
  });
}

/* --------------------------------------------------------------------------
 * Reports
 * -------------------------------------------------------------------------- */

function getDepartmentWiseReport(filters) {
  return api_(READ_ROLES, function () {
    const f = filters || {};
    const data = computeStock_();
    const departments = getCachedRows_(SH.DEPARTMENTS, 'departments');
    const deptMap = {};
    departments.forEach(function (d) { deptMap[clean_(d.Department_ID)] = d; });

    let detailed = data.issueItems.map(function (ii) {
      const h = data.issueMap[clean_(ii.Issue_ID)] || {};
      const master = data.itemMap[clean_(ii.EDP_No)] || {};
      const dept = deptMap[clean_(h.Department_ID)] || {};
      return {
        Indent_Issue_Date: clean_(h.Indent_Issue_Date),
        Indent_No: clean_(h.Indent_No),
        Department_ID: clean_(h.Department_ID),
        Department_Name: clean_(dept.Department_Name),
        EDP_No: clean_(ii.EDP_No),
        Item_Name: clean_(master.Item_Name),
        Category: clean_(master.Category),
        Unit: clean_(master.Unit),
        Issued_Qty: round3_(ii.Issued_Qty),
        Received_By: clean_(h.Received_By),
        Remarks: clean_(h.Remarks),
        Created_At: h.Created_At
      };
    });
    if (f.from || f.to) detailed = detailed.filter(function (r) { return inRange_(r.Indent_Issue_Date, f.from, f.to); });
    if (f.departmentId) detailed = detailed.filter(function (r) { return clean_(r.Department_ID) === clean_(f.departmentId); });
    if (f.edpNo) detailed = detailed.filter(function (r) { return normKey_(r.EDP_No) === normKey_(f.edpNo); });
    if (f.itemName) detailed = detailed.filter(function (r) { return includesText_(r.Item_Name, f.itemName); });
    if (f.indentNo) detailed = detailed.filter(function (r) { return includesText_(r.Indent_No, f.indentNo); });
    if (f.category) detailed = detailed.filter(function (r) { return normKey_(r.Category) === normKey_(f.category); });
    sortByDateDesc_(detailed, 'Indent_Issue_Date');

    const groups = {};
    detailed.forEach(function (r) {
      const key = clean_(r.Department_ID) + '||' + normKey_(r.EDP_No);
      if (!groups[key]) {
        groups[key] = {
          Department_ID: r.Department_ID,
          Department_Name: r.Department_Name,
          EDP_No: r.EDP_No,
          Item_Name: r.Item_Name,
          Category: r.Category,
          Unit: r.Unit,
          Total_Issued: 0,
          Indent_Count: 0,
          _indents: {},
          First_Issue_Date: '',
          Last_Issue_Date: '',
          _firstKey: '',
          _lastKey: ''
        };
      }
      const g = groups[key];
      g.Total_Issued = round3_(g.Total_Issued + r.Issued_Qty);
      g._indents[normKey_(r.Indent_No)] = true;
      const dk = dateKey_(r.Indent_Issue_Date);
      if (dk && (!g._firstKey || dk < g._firstKey)) { g._firstKey = dk; g.First_Issue_Date = r.Indent_Issue_Date; }
      if (dk && (!g._lastKey || dk > g._lastKey)) { g._lastKey = dk; g.Last_Issue_Date = r.Indent_Issue_Date; }
    });
    const summary = Object.keys(groups).map(function (k) {
      const g = groups[k];
      return {
        Department_ID: g.Department_ID,
        Department_Name: g.Department_Name,
        EDP_No: g.EDP_No,
        Item_Name: g.Item_Name,
        Category: g.Category,
        Unit: g.Unit,
        Total_Issued: g.Total_Issued,
        Indent_Count: Object.keys(g._indents).length,
        First_Issue_Date: g.First_Issue_Date,
        Last_Issue_Date: g.Last_Issue_Date
      };
    });
    summary.sort(function (a, b) {
      const d = a.Department_Name.localeCompare(b.Department_Name);
      return d !== 0 ? d : a.EDP_No.localeCompare(b.EDP_No, undefined, { numeric: true });
    });

    return {
      detailed: detailed,
      summary: summary,
      totals: {
        entries: detailed.length,
        departments: Object.keys(detailed.reduce(function (acc, r) { acc[r.Department_ID] = true; return acc; }, {})).length,
        items: Object.keys(detailed.reduce(function (acc, r) { acc[r.EDP_No] = true; return acc; }, {})).length
      }
    };
  });
}

function exportReport(payload) {
  return api_(READ_ROLES, function (user) {
    const p = payload || {};
    const headers = Array.isArray(p.headers) ? p.headers : [];
    const rows = Array.isArray(p.rows) ? p.rows : [];
    if (!headers.length) throw apiError_('VALIDATION', 'Export columns are required.');
    const escape = function (v) {
      const s = v === null || v === undefined ? '' : String(v);
      return '"' + s.replace(/"/g, '""') + '"';
    };
    const lines = [headers.map(escape).join(',')];
    rows.forEach(function (row) {
      lines.push(headers.map(function (h) { return escape(row[h]); }).join(','));
    });
    const filename = clean_(p.filename) || ('SRM_Report_' + Utilities.formatDate(new Date(), TIMEZONE, 'yyyyMMdd_HHmmss') + '.csv');
    audit_(user.email, 'EXPORT_REPORT', 'Reports', filename, '', rows.length + ' rows');
    return { filename: filename, content: lines.join('\r\n'), mimeType: 'text/csv' };
  });
}

function getDashboardData(filters) {
  return api_(READ_ROLES, function () {
    const f = filters || {};
    const range = defaultRange_(f.from, f.to);
    const from = range.from;
    const to = range.to;
    const data = computeStock_();
    const stockRows = buildStockRows_();
    const alerts = activeAlertMap_();
    const links = readRows_(SH.ALERT_PI_LINKS);
    const departments = getCachedRows_(SH.DEPARTMENTS, 'departments');
    const deptMap = {};
    departments.forEach(function (d) { deptMap[clean_(d.Department_ID)] = d; });
    const suppliers = getCachedRows_(SH.SUPPLIERS, 'suppliers');
    const supplierMap = {};
    suppliers.forEach(function (s) { supplierMap[clean_(s.Supplier_ID)] = s; });

    const today = todayStr_();
    const lowRows = stockRows.filter(function (r) { return r.Stock_Condition === 'Low Stock'; });
    const outRows = stockRows.filter(function (r) { return r.Stock_Condition === 'Out of Stock'; });
    const lowWithoutPi = stockRows.filter(function (r) {
      if (r.Stock_Condition !== 'Low Stock') return false;
      const alert = alerts[r.EDP_No];
      if (!alert) return true;
      return !links.some(function (l) { return clean_(l.Alert_ID) === clean_(alert.Alert_ID); });
    }).length;

    const todayReceived = data.receivedHeaders.filter(function (h) { return dateKey_(h.Received_Date) === dateKey_(today); }).length;
    const todayIssued = data.issueHeaders.filter(function (h) { return dateKey_(h.Indent_Issue_Date) === dateKey_(today); }).length;

    const months = monthList_(
      Utilities.formatDate(parseDate_(from), TIMEZONE, 'yyyy-MM'),
      Utilities.formatDate(parseDate_(to), TIMEZONE, 'yyyy-MM')
    );
    const monthReceived = {};
    const monthIssued = {};
    months.forEach(function (m) { monthReceived[m] = 0; monthIssued[m] = 0; });
    data.receivedHeaders.forEach(function (h) {
      if (!inRange_(h.Received_Date, from, to)) return;
      const k = monthKey_(h.Received_Date);
      if (monthReceived[k] !== undefined) monthReceived[k] += 1;
    });
    data.issueHeaders.forEach(function (h) {
      if (!inRange_(h.Indent_Issue_Date, from, to)) return;
      const k = monthKey_(h.Indent_Issue_Date);
      if (monthIssued[k] !== undefined) monthIssued[k] += 1;
    });

    const deptCounts = {};
    data.issueHeaders.forEach(function (h) {
      if (!inRange_(h.Indent_Issue_Date, from, to)) return;
      const dept = deptMap[clean_(h.Department_ID)] || {};
      const name = clean_(dept.Department_Name) || 'Unspecified';
      deptCounts[name] = (deptCounts[name] || 0) + 1;
    });
    const departmentActivity = Object.keys(deptCounts).map(function (name) { return { department: name, entries: deptCounts[name] }; })
      .sort(function (a, b) { return b.entries - a.entries; });

    const itemIssued = {};
    data.issueItems.forEach(function (ii) {
      const h = data.issueMap[clean_(ii.Issue_ID)];
      if (!h || !inRange_(h.Indent_Issue_Date, from, to)) return;
      const edp = clean_(ii.EDP_No);
      const master = data.itemMap[edp] || {};
      if (!itemIssued[edp]) itemIssued[edp] = { EDP_No: edp, Item_Name: clean_(master.Item_Name), Unit: clean_(master.Unit), Issued_Qty: 0, Entries: 0 };
      itemIssued[edp].Issued_Qty = round3_(itemIssued[edp].Issued_Qty + num_(ii.Issued_Qty));
      itemIssued[edp].Entries += 1;
    });
    const mostIssued = Object.keys(itemIssued).map(function (k) { return itemIssued[k]; })
      .sort(function (a, b) { return b.Issued_Qty - a.Issued_Qty; }).slice(0, 8);

    const recentPi = readRows_(SH.PI_HEADER).map(function (h) {
      return { Purchase_Indent_ID: clean_(h.Purchase_Indent_ID), Purchase_Indent_No: clean_(h.Purchase_Indent_No), Purchase_Indent_Date: clean_(h.Purchase_Indent_Date), Created_By: clean_(h.Created_By) };
    });
    sortByDateDesc_(recentPi, 'Purchase_Indent_Date');

    const recentReceived = data.receivedHeaders.map(function (h) {
      const supplier = supplierMap[clean_(h.Supplier_ID)] || {};
      return { Receipt_ID: clean_(h.Receipt_ID), Received_Date: clean_(h.Received_Date), PO_No: clean_(h.PO_No), Invoice_No: clean_(h.Invoice_No), Supplier_Name: clean_(supplier.Supplier_Name), Created_By: clean_(h.Created_By), Created_At: h.Created_At };
    });
    sortByDateDesc_(recentReceived, 'Received_Date');

    const recentIssued = data.issueHeaders.map(function (h) {
      const dept = deptMap[clean_(h.Department_ID)] || {};
      return { Issue_ID: clean_(h.Issue_ID), Indent_Issue_Date: clean_(h.Indent_Issue_Date), Indent_No: clean_(h.Indent_No), Department_Name: clean_(dept.Department_Name), Received_By: clean_(h.Received_By), Created_By: clean_(h.Created_By), Created_At: h.Created_At };
    });
    sortByDateDesc_(recentIssued, 'Indent_Issue_Date');

    const recentAlerts = stockRows.filter(function (r) { return r.Stock_Condition !== 'Sufficient Stock'; })
      .sort(function (a, b) { return a.Available_Stock - b.Available_Stock; }).slice(0, 6)
      .map(function (r) {
        return { EDP_No: r.EDP_No, Item_Name: r.Item_Name, Available_Stock: r.Available_Stock, Alert_Qty: r.Alert_Qty, Unit: r.Unit, Stock_Condition: r.Stock_Condition, Has_Purchase_Indent: !!alerts[r.EDP_No] && links.some(function (l) { return clean_(l.Alert_ID) === clean_(alerts[r.EDP_No].Alert_ID); }) };
      });

    return {
      range: { from: from, to: to },
      cards: {
        totalItems: stockRows.length,
        availableStockItems: stockRows.filter(function (r) { return r.Available_Stock > 0; }).length,
        totalPurchaseIndents: readRows_(SH.PI_HEADER).length,
        todayReceivedEntries: todayReceived,
        todayIssueEntries: todayIssued,
        lowStockItems: lowRows.length,
        outOfStockItems: outRows.length,
        lowStockWithoutPurchaseIndent: lowWithoutPi
      },
      charts: {
        monthly: months.map(function (m) { return { month: m, label: monthLabel_(m), received: monthReceived[m] || 0, issued: monthIssued[m] || 0 }; }),
        departmentActivity: departmentActivity,
        stockDistribution: [
          { label: 'Sufficient Stock', value: stockRows.filter(function (r) { return r.Stock_Condition === 'Sufficient Stock'; }).length },
          { label: 'Low Stock', value: lowRows.length },
          { label: 'Out of Stock', value: outRows.length }
        ],
        mostIssued: mostIssued
      },
      recent: {
        purchaseIndents: recentPi.slice(0, 6),
        materialReceived: recentReceived.slice(0, 6),
        materialIssues: recentIssued.slice(0, 6),
        alerts: recentAlerts
      }
    };
  });
}

/* --------------------------------------------------------------------------
 * Stock alerts
 * -------------------------------------------------------------------------- */

function getStockAlerts(filters) {
  return api_(READ_ROLES, function () {
    const f = filters || {};
    const data = computeStock_();
    const stockRows = buildStockRows_();
    const stockMap = {};
    stockRows.forEach(function (r) { stockMap[r.EDP_No] = r; });
    const alerts = readRows_(SH.ALERTS).filter(function (a) { return !clean_(a.Resolved_At); });
    const links = readRows_(SH.ALERT_PI_LINKS);
    const receivedMap = receivedByPurchaseIndentItem_();
    const piItems = readRows_(SH.PI_ITEMS);
    const piHeaders = readRows_(SH.PI_HEADER);
    const piHeaderMap = {};
    piHeaders.forEach(function (h) { piHeaderMap[clean_(h.Purchase_Indent_ID)] = h; });
    const latestReceipt = {};
    data.receivedItems.forEach(function (ri) {
      const h = data.receivedMap[clean_(ri.Receipt_ID)];
      if (!h) return;
      const edp = clean_(ri.EDP_No);
      const dk = dateKey_(h.Received_Date);
      if (!latestReceipt[edp] || dk > latestReceipt[edp]._key) {
        latestReceipt[edp] = { _key: dk, poNo: clean_(h.PO_No), date: clean_(h.Received_Date), invoiceNo: clean_(h.Invoice_No) };
      }
    });

    let rows = alerts.map(function (alert) {
      const edp = clean_(alert.EDP_No);
      const stock = stockMap[edp];
      if (!stock) return null;
      const alertLinks = links.filter(function (l) { return clean_(l.Alert_ID) === clean_(alert.Alert_ID); });
      const purchaseIndents = alertLinks.map(function (l) {
        const piHeader = piHeaderMap[clean_(l.Purchase_Indent_ID)] || {};
        const lines = piItems.filter(function (i) { return clean_(i.Purchase_Indent_ID) === clean_(l.Purchase_Indent_ID) && normKey_(i.EDP_No) === normKey_(edp); });
        let requested = num_(l.Requested_Qty);
        let linkedReceived = 0;
        let lastReceivedDate = '';
        let lastPoNo = '';
        let invoices = [];
        lines.forEach(function (line) {
          if (!requested) requested = num_(line.Requested_Qty);
          const rec = receivedMap[clean_(line.Purchase_Indent_Item_ID)];
          if (rec) {
            linkedReceived = round3_(linkedReceived + num_(rec.qty));
            if (dateKey_(rec.lastDate) >= dateKey_(lastReceivedDate)) {
              lastReceivedDate = rec.lastDate;
              lastPoNo = rec.lastPo;
            }
            invoices = invoices.concat(rec.invoices || []);
          }
        });
        return {
          Link_ID: clean_(l.Link_ID),
          Purchase_Indent_ID: clean_(l.Purchase_Indent_ID),
          Purchase_Indent_No: clean_(l.Purchase_Indent_No) || clean_(piHeader.Purchase_Indent_No),
          Purchase_Indent_Date: clean_(l.Purchase_Indent_Date) || clean_(piHeader.Purchase_Indent_Date),
          Requested_Qty: round3_(requested),
          Linked_Received_Qty: linkedReceived,
          Last_Received_Date: lastReceivedDate,
          Last_PO_No: lastPoNo,
          Invoices: invoices
        };
      });
      const latest = latestReceipt[edp] || null;
      return {
        Alert_ID: clean_(alert.Alert_ID),
        EDP_No: edp,
        Item_Name: stock.Item_Name,
        Category: stock.Category,
        Unit: stock.Unit,
        Available_Stock: stock.Available_Stock,
        Alert_Qty: stock.Alert_Qty,
        Alert_Enabled: stock.Alert_Enabled,
        Stock_Condition: stock.Stock_Condition,
        Alert_Triggered_At: alert.Alert_Triggered_At,
        Purchase_Indents: purchaseIndents,
        Has_Purchase_Indent: purchaseIndents.length > 0,
        Purchase_Indent_Status: purchaseIndents.length > 0 ? 'Raised' : 'Purchase Indent Not Raised',
        Last_Received_Date: stock.Last_Received_Date,
        Last_PO_No: latest ? latest.poNo : '',
        Last_Invoice_No: latest ? latest.invoiceNo : ''
      };
    }).filter(function (r) { return !!r; });

    if (f.search) rows = rows.filter(function (r) { return includesText_(r.EDP_No + ' ' + r.Item_Name + ' ' + r.Category, f.search); });
    if (f.condition) rows = rows.filter(function (r) { return r.Stock_Condition === f.condition; });
    if (f.hasPurchaseIndent === true || f.hasPurchaseIndent === 'true') rows = rows.filter(function (r) { return r.Has_Purchase_Indent; });
    if (f.hasPurchaseIndent === false || f.hasPurchaseIndent === 'false') rows = rows.filter(function (r) { return !r.Has_Purchase_Indent; });
    rows.sort(function (a, b) {
      const order = { 'Out of Stock': 0, 'Low Stock': 1 };
      const oa = order[a.Stock_Condition] === undefined ? 2 : order[a.Stock_Condition];
      const ob = order[b.Stock_Condition] === undefined ? 2 : order[b.Stock_Condition];
      if (oa !== ob) return oa - ob;
      return a.Available_Stock - b.Available_Stock;
    });
    return {
      rows: rows,
      counts: {
        total: rows.length,
        low: rows.filter(function (r) { return r.Stock_Condition === 'Low Stock'; }).length,
        out: rows.filter(function (r) { return r.Stock_Condition === 'Out of Stock'; }).length,
        withPurchaseIndent: rows.filter(function (r) { return r.Has_Purchase_Indent; }).length,
        withoutPurchaseIndent: rows.filter(function (r) { return !r.Has_Purchase_Indent; }).length
      }
    };
  });
}

function updateStockAlertQuantity(edpNo, alertQty, alertEnabled) {
  return api_(WRITE_ROLES, function (user) {
    return withLock_(function () {
      const edp = requireText_(edpNo, 'EDP Number');
      const qty = requireNonNegative_(alertQty, 'Minimum alert quantity');
      const items = readRows_(SH.ITEMS);
      const item = items.filter(function (it) { return normKey_(it.EDP_No) === normKey_(edp); })[0];
      if (!item) throw apiError_('NOT_FOUND', 'Item ' + edp + ' was not found.');
      const old = { Alert_Qty: item.Alert_Qty, Alert_Enabled: item.Alert_Enabled };
      item.Alert_Qty = qty;
      item.Alert_Enabled = alertEnabled === false || alertEnabled === 'false' ? false : true;
      item.Updated_At = nowStamp_();
      updateObjectRow_(SH.ITEMS, item._row, item);
      recalculateStockBalanceInternal_();
      invalidateCache_(['items', 'stock', 'alerts']);
      audit_(user.email, 'UPDATE_STOCK_ALERT', 'Stock Alerts', clean_(item.Item_ID), JSON.stringify(old), JSON.stringify({ Alert_Qty: item.Alert_Qty, Alert_Enabled: item.Alert_Enabled }));
      return { edpNo: item.EDP_No, alertQty: item.Alert_Qty, alertEnabled: isTrue_(item.Alert_Enabled) };
    });
  });
}

/* --------------------------------------------------------------------------
 * Users and settings
 * -------------------------------------------------------------------------- */

function getUsers() {
  return api_(ADMIN_ROLES, function () {
    return readRows_(SH.USERS).map(function (u) {
      return {
        User_ID: clean_(u.User_ID),
        Name: clean_(u.Name),
        Email: clean_(u.Email),
        Role: clean_(u.Role),
        Active: isTrue_(u.Active),
        Created_At: u.Created_At
      };
    }).sort(function (a, b) { return a.Name.localeCompare(b.Name); });
  });
}

function addUser(payload) {
  return api_(ADMIN_ROLES, function (user) {
    return withLock_(function () {
      const p = payload || {};
      const name = requireText_(p.name, 'User name');
      const email = normKey_(p.email);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw apiError_('VALIDATION', 'Enter a valid email address.');
      const role = requireText_(p.role, 'Role');
      if (['Admin', 'Store User', 'Viewer'].indexOf(role) === -1) throw apiError_('VALIDATION', 'Invalid role.');
      const users = readRows_(SH.USERS);
      if (users.some(function (u) { return normKey_(u.Email) === email; })) throw apiError_('DUPLICATE', 'This email address is already registered.');
      const record = {
        User_ID: newId_(), Name: name, Email: email, Role: role,
        Active: p.active === false || p.active === 'false' ? false : true,
        Created_At: nowStamp_()
      };
      appendObjects_(SH.USERS, [record]);
      invalidateCache_(['users']);
      audit_(user.email, 'ADD_USER', 'Users', record.User_ID, '', JSON.stringify(record));
      return { userId: record.User_ID };
    });
  });
}

function updateUser(userId, payload) {
  return api_(ADMIN_ROLES, function (user) {
    return withLock_(function () {
      const id = requireText_(userId, 'User ID');
      const users = readRows_(SH.USERS);
      const existing = users.filter(function (u) { return clean_(u.User_ID) === id; })[0];
      if (!existing) throw apiError_('NOT_FOUND', 'User not found.');
      const p = payload || {};
      const name = requireText_(p.name !== undefined ? p.name : existing.Name, 'User name');
      const role = requireText_(p.role !== undefined ? p.role : existing.Role, 'Role');
      if (['Admin', 'Store User', 'Viewer'].indexOf(role) === -1) throw apiError_('VALIDATION', 'Invalid role.');
      const active = p.active !== undefined ? (p.active === true || p.active === 'true') : isTrue_(existing.Active);

      const otherActiveAdmins = users.filter(function (u) {
        return clean_(u.User_ID) !== id && isTrue_(u.Active) && clean_(u.Role) === 'Admin';
      });
      if (!otherActiveAdmins.length && (clean_(existing.Role) === 'Admin') && (!active || role !== 'Admin')) {
        throw apiError_('LOCKED', 'At least one active Administrator must remain.');
      }
      if (clean_(existing.User_ID) === clean_(user.id) && (!active || role !== 'Admin')) {
        throw apiError_('LOCKED', 'You cannot remove your own active Administrator access.');
      }
      const old = JSON.stringify(existing);
      existing.Name = name;
      existing.Role = role;
      existing.Active = active;
      updateObjectRow_(SH.USERS, existing._row, existing);
      invalidateCache_(['users']);
      audit_(user.email, 'UPDATE_USER', 'Users', id, old, JSON.stringify(existing));
      return { userId: id };
    });
  });
}

function getSettings() {
  return api_(READ_ROLES, function () {
    const map = readSettingsMap_();
    const safe = {};
    Object.keys(SETTINGS_DEFAULTS).forEach(function (k) {
      safe[k] = map[k] !== undefined ? map[k] : SETTINGS_DEFAULTS[k];
    });
    return { settings: safe, app: { name: APP_NAME, subtitle: APP_SUBTITLE, version: APP_VERSION, timeZone: TIMEZONE } };
  });
}

function saveSettings(payload) {
  return api_(ADMIN_ROLES, function (user) {
    return withLock_(function () {
      const p = payload || {};
      const allowed = ['COMPANY_NAME', 'AUTO_EDP_ENABLED', 'ALLOW_AUTO_BOOTSTRAP', 'DEFAULT_PAGE_SIZE', 'LOW_STOCK_NOTIFICATIONS', 'BACKUP_FOLDER_ID'];
      const old = readSettingsMap_();
      const changes = {};
      allowed.forEach(function (key) {
        if (p[key] === undefined) return;
        let value = clean_(p[key]);
        if (key === 'DEFAULT_PAGE_SIZE') {
          const n = Number(value);
          if (!isFinite(n) || n < 5 || n > 100) throw apiError_('VALIDATION', 'Default page size must be between 5 and 100.');
          value = String(Math.round(n));
        }
        if (['AUTO_EDP_ENABLED', 'ALLOW_AUTO_BOOTSTRAP', 'LOW_STOCK_NOTIFICATIONS'].indexOf(key) !== -1) {
          value = value === 'true' ? 'true' : 'false';
        }
        setSetting_(key, value);
        changes[key] = value;
      });
      audit_(user.email, 'SAVE_SETTINGS', 'Settings', '', JSON.stringify(old), JSON.stringify(changes));
      return { changes: changes };
    });
  });
}

/* --------------------------------------------------------------------------
 * Backup, repair and data quality
 * -------------------------------------------------------------------------- */

function getBackupFolder_() {
  const configured = clean_(getSetting_('BACKUP_FOLDER_ID', ''));
  if (configured) {
    try { return DriveApp.getFolderById(configured); } catch (ignored) {}
  }
  const folders = DriveApp.getFoldersByName(APP_NAME + ' Backups');
  if (folders.hasNext()) return folders.next();
  return DriveApp.createFolder(APP_NAME + ' Backups');
}

function makeDatabaseBackup_(userEmail) {
  const ss = getSpreadsheet_();
  const file = DriveApp.getFileById(ss.getId());
  const folder = getBackupFolder_();
  const stamp = Utilities.formatDate(new Date(), TIMEZONE, 'yyyyMMdd_HHmmss');
  const name = APP_NAME.replace(/\s+/g, '_') + '_Backup_' + stamp;
  const copy = file.makeCopy(name, folder);
  try {
    const files = folder.getFiles();
    const backups = [];
    while (files.hasNext()) {
      const f = files.next();
      if (f.getName().indexOf(APP_NAME.replace(/\s+/g, '_') + '_Backup_') === 0) backups.push(f);
    }
    backups.sort(function (a, b) { return b.getDateCreated().getTime() - a.getDateCreated().getTime(); });
    for (let i = 30; i < backups.length; i++) backups[i].setTrashed(true);
  } catch (ignored) {}
  audit_(userEmail || 'system', 'BACKUP_DATABASE', 'Database', copy.getId(), '', 'Backup created: ' + name);
  return { id: copy.getId(), name: name, url: copy.getUrl(), folder: folder.getName(), created: nowStamp_() };
}

function backupDatabase() {
  return api_(ADMIN_ROLES, function (user) {
    const result = makeDatabaseBackup_(user.email);
    return result;
  });
}

function scheduledBackup() {
  // Time-driven trigger target. Runs as the deployment owner.
  try {
    makeDatabaseBackup_('system-trigger');
    return ok_({ message: 'Scheduled backup complete.' });
  } catch (error) {
    return err_(error);
  }
}

function setupDailyBackup() {
  try {
    ensureSheets_();
    const user = getSessionUser_();
    requireRoles_(user, ADMIN_ROLES);
    const triggers = ScriptApp.getProjectTriggers();
    triggers.forEach(function (t) {
      if (t.getHandlerFunction() === 'scheduledBackup') ScriptApp.deleteTrigger(t);
    });
    ScriptApp.newTrigger('scheduledBackup').timeBased().atHour(23).nearMinute(30).everyDays(1).create();
    audit_(user.email, 'SETUP_BACKUP_TRIGGER', 'Database', '', '', 'Daily 23:30 Asia/Kolkata backup trigger created');
    return ok_({ message: 'Daily backup trigger created for 23:30 (Asia/Kolkata).' });
  } catch (error) {
    return err_(error);
  }
}

function repairDatabase() {
  return api_(ADMIN_ROLES, function (user) {
    const result = withLock_(function () {
      const summary = recalculateStockBalanceInternal_();
      invalidateCache_(['items', 'stock', 'alerts', 'departments', 'suppliers', 'users', 'settings']);
      audit_(user.email, 'REPAIR_DATABASE', 'Database', '', '', JSON.stringify(summary));
      return summary;
    });
    return { message: 'Stock summary and low-stock alerts rebuilt from transaction history.', summary: result };
  });
}

function getDataQualityReport() {
  return api_(ADMIN_ROLES, function () {
    const data = computeStock_();
    const issues = [];
    const invoiceMap = {};
    data.receivedHeaders.forEach(function (h) {
      const key = normKey_(h.Supplier_ID) + '||' + normKey_(h.Invoice_No);
      if (!invoiceMap[key]) invoiceMap[key] = [];
      invoiceMap[key].push(h);
    });
    Object.keys(invoiceMap).forEach(function (key) {
      if (invoiceMap[key].length > 1) {
        issues.push({
          severity: 'High',
          type: 'Duplicate supplier invoice',
          detail: invoiceMap[key][0].Invoice_No + ' is used ' + invoiceMap[key].length + ' times for the same supplier.',
          record: invoiceMap[key].map(function (h) { return h.Receipt_ID; }).join(', ')
        });
      }
    });
    const orphanReceived = data.receivedItems.filter(function (ri) { return !data.itemMap[clean_(ri.EDP_No)]; });
    if (orphanReceived.length) issues.push({ severity: 'High', type: 'Orphan received item', detail: orphanReceived.length + ' receipt line(s) reference an unknown EDP number.', record: '' });
    const orphanIssued = data.issueItems.filter(function (ii) { return !data.itemMap[clean_(ii.EDP_No)]; });
    if (orphanIssued.length) issues.push({ severity: 'High', type: 'Orphan issue item', detail: orphanIssued.length + ' issue line(s) reference an unknown EDP number.', record: '' });

    const stockRows = buildStockRows_();
    const negative = stockRows.filter(function (r) { return r.Available_Stock < 0; });
    negative.forEach(function (r) {
      issues.push({ severity: 'Critical', type: 'Negative stock balance', detail: r.Item_Name + ' (' + r.EDP_No + ') has balance ' + r.Available_Stock + ' ' + r.Unit + '.', record: r.EDP_No });
    });

    const piHeaderIds = {};
    readRows_(SH.PI_HEADER).forEach(function (h) { piHeaderIds[clean_(h.Purchase_Indent_ID)] = true; });
    const piItemIds = {};
    readRows_(SH.PI_ITEMS).forEach(function (i) { piItemIds[clean_(i.Purchase_Indent_Item_ID)] = true; });
    const orphanPiItems = readRows_(SH.PI_ITEMS).filter(function (i) { return !piHeaderIds[clean_(i.Purchase_Indent_ID)]; });
    if (orphanPiItems.length) issues.push({ severity: 'High', type: 'Orphan purchase indent line', detail: orphanPiItems.length + ' purchase indent line(s) have no header.', record: '' });
    const badPiLinks = data.receivedItems.filter(function (ri) {
      return clean_(ri.Purchase_Indent_Item_ID) && !piItemIds[clean_(ri.Purchase_Indent_Item_ID)];
    });
    if (badPiLinks.length) issues.push({ severity: 'Medium', type: 'Invalid purchase indent link', detail: badPiLinks.length + ' receipt line(s) link to a missing purchase indent line.', record: '' });

    return { checkedAt: nowStamp_(), issues: issues };
  });
}

/* --------------------------------------------------------------------------
 * Optional sample data (never run automatically)
 * -------------------------------------------------------------------------- */

function seedSampleData(confirmation) {
  return api_(ADMIN_ROLES, function (user) {
    if (clean_(confirmation) !== 'INSERT SAMPLE DATA') {
      throw apiError_('CONFIRMATION', 'To load sample data call seedSampleData("INSERT SAMPLE DATA") from the editor. This is optional and only works on an empty database.');
    }
    if (readRows_(SH.ITEMS).length > 0) throw apiError_('LOCKED', 'Sample data can only be inserted into an empty Item_Master. Production data is protected.');
    return withLock_(function () {
      const now = nowStamp_();
      const item = function (edp, name, cat, unit, opening, alert) {
        return { Item_ID: newId_(), EDP_No: edp, Item_Name: name, Category: cat, Unit: unit, Opening_Stock: opening, Alert_Qty: alert, Alert_Enabled: true, Active: true, Created_At: now, Updated_At: now };
      };
      const items = [
        item('EDP/5001', 'Surgical Gloves', 'Consumables', 'Box', 35, 50),
        item('EDP/5002', 'Syringe 5ml', 'Consumables', 'Pcs', 80, 100),
        item('EDP/5003', 'Face Mask', 'Consumables', 'Packet', 10, 100),
        item('EDP/5004', 'Cotton Roll', 'Consumables', 'Roll', 0, 20),
        item('EDP/5005', 'Paracetamol 500mg', 'Pharmacy', 'Bottle', 120, 30)
      ];
      const departments = [
        { Department_ID: newId_(), Department_Code: 'ICU', Department_Name: 'ICU', Contact_Person: 'Dr. Rao', Active: true, Created_At: now },
        { Department_ID: newId_(), Department_Code: 'OPD', Department_Name: 'OPD', Contact_Person: 'Sr. Meera', Active: true, Created_At: now },
        { Department_ID: newId_(), Department_Code: 'EMR', Department_Name: 'Emergency', Contact_Person: 'Dr. Singh', Active: true, Created_At: now },
        { Department_ID: newId_(), Department_Code: 'LAB', Department_Name: 'Laboratory', Contact_Person: 'Mr. Khan', Active: true, Created_At: now }
      ];
      const suppliers = [
        { Supplier_ID: newId_(), Supplier_Name: 'Medline Surgicals', Contact_Person: 'Arun', Phone: '9000000001', Email: 'arun@example.com', Address: 'Chennai', Active: true, Created_At: now },
        { Supplier_ID: newId_(), Supplier_Name: 'PharmaLink Distributors', Contact_Person: 'Priya', Phone: '9000000002', Email: 'priya@example.com', Address: 'Bengaluru', Active: true, Created_At: now }
      ];
      appendObjects_(SH.ITEMS, items);
      appendObjects_(SH.DEPARTMENTS, departments);
      appendObjects_(SH.SUPPLIERS, suppliers);

      const pi1Id = newId_();
      const pi2Id = newId_();
      const pi1Items = [
        { Purchase_Indent_Item_ID: newId_(), Purchase_Indent_ID: pi1Id, EDP_No: 'EDP/5001', Requested_Qty: 500, Stock_At_Request: 35, Remarks: '' },
        { Purchase_Indent_Item_ID: newId_(), Purchase_Indent_ID: pi1Id, EDP_No: 'EDP/5002', Requested_Qty: 1000, Stock_At_Request: 80, Remarks: '' },
        { Purchase_Indent_Item_ID: newId_(), Purchase_Indent_ID: pi1Id, EDP_No: 'EDP/5003', Requested_Qty: 200, Stock_At_Request: 10, Remarks: '' }
      ];
      const pi2Items = [
        { Purchase_Indent_Item_ID: newId_(), Purchase_Indent_ID: pi2Id, EDP_No: 'EDP/5002', Requested_Qty: 300, Stock_At_Request: 80, Remarks: '' }
      ];
      appendObjects_(SH.PI_HEADER, [
        { Purchase_Indent_ID: pi1Id, Purchase_Indent_No: 'PI/1001', Purchase_Indent_Date: '10-12-2026', Remarks: 'Sample low-stock replenishment', Created_By: user.name, Created_At: now, Updated_At: now },
        { Purchase_Indent_ID: pi2Id, Purchase_Indent_No: 'PI/1002', Purchase_Indent_Date: '09-12-2026', Remarks: 'Sample indent', Created_By: user.name, Created_At: now, Updated_At: now }
      ]);
      appendObjects_(SH.PI_ITEMS, pi1Items.concat(pi2Items));

      const r1 = newId_();
      const r2 = newId_();
      const r3 = newId_();
      const r4 = newId_();
      const receipts = [
        { Receipt_ID: r1, Received_Date: '15-12-2026', PO_No: 'PO/2001', Invoice_No: 'INV/3001', Supplier_ID: suppliers[0].Supplier_ID, Remarks: 'Sample receipt', Created_By: user.name, Created_At: now, Updated_At: now },
        { Receipt_ID: r2, Received_Date: '20-12-2026', PO_No: 'PO/2001', Invoice_No: 'INV/3002', Supplier_ID: suppliers[0].Supplier_ID, Remarks: 'Sample receipt', Created_By: user.name, Created_At: now, Updated_At: now },
        { Receipt_ID: r3, Received_Date: '25-12-2026', PO_No: 'PO/2002', Invoice_No: 'INV/3003', Supplier_ID: suppliers[1].Supplier_ID, Remarks: 'Sample receipt', Created_By: user.name, Created_At: now, Updated_At: now },
        { Receipt_ID: r4, Received_Date: '28-12-2026', PO_No: 'PO/2002', Invoice_No: 'INV/3004', Supplier_ID: suppliers[1].Supplier_ID, Remarks: 'Sample receipt', Created_By: user.name, Created_At: now, Updated_At: now }
      ];
      const glovePiLine = pi1Items[0].Purchase_Indent_Item_ID;
      const syringePiLine = pi1Items[1].Purchase_Indent_Item_ID;
      const maskPiLine = pi1Items[2].Purchase_Indent_Item_ID;
      appendObjects_(SH.RECEIVED_HEADER, receipts);
      appendObjects_(SH.RECEIVED_ITEMS, [
        { Receipt_Item_ID: newId_(), Receipt_ID: r1, Purchase_Indent_Item_ID: glovePiLine, EDP_No: 'EDP/5001', Received_Qty: 200 },
        { Receipt_Item_ID: newId_(), Receipt_ID: r1, Purchase_Indent_Item_ID: syringePiLine, EDP_No: 'EDP/5002', Received_Qty: 500 },
        { Receipt_Item_ID: newId_(), Receipt_ID: r1, Purchase_Indent_Item_ID: maskPiLine, EDP_No: 'EDP/5003', Received_Qty: 100 },
        { Receipt_Item_ID: newId_(), Receipt_ID: r2, Purchase_Indent_Item_ID: glovePiLine, EDP_No: 'EDP/5001', Received_Qty: 150 },
        { Receipt_Item_ID: newId_(), Receipt_ID: r3, Purchase_Indent_Item_ID: '', EDP_No: 'EDP/5001', Received_Qty: 150 },
        { Receipt_Item_ID: newId_(), Receipt_ID: r4, Purchase_Indent_Item_ID: '', EDP_No: 'EDP/5001', Received_Qty: 100 }
      ]);

      const i1 = newId_();
      const i2 = newId_();
      appendObjects_(SH.ISSUE_HEADER, [
        { Issue_ID: i1, Indent_No: 'IND/1001', Indent_Issue_Date: '10-12-2026', Department_ID: departments[0].Department_ID, Received_By: 'Dr. Rao', Remarks: 'Sample issue', Created_By: user.name, Created_At: now, Updated_At: now },
        { Issue_ID: i2, Indent_No: 'IND/1002', Indent_Issue_Date: '11-12-2026', Department_ID: departments[1].Department_ID, Received_By: 'Sr. Meera', Remarks: 'Sample issue', Created_By: user.name, Created_At: now, Updated_At: now }
      ]);
      appendObjects_(SH.ISSUE_ITEMS, [
        { Issue_Item_ID: newId_(), Issue_ID: i1, EDP_No: 'EDP/5001', Available_Qty_Before: 635, Issued_Qty: 100, Balance_Qty_After: 535 },
        { Issue_Item_ID: newId_(), Issue_ID: i1, EDP_No: 'EDP/5002', Available_Qty_Before: 580, Issued_Qty: 200, Balance_Qty_After: 380 },
        { Issue_Item_ID: newId_(), Issue_ID: i1, EDP_No: 'EDP/5003', Available_Qty_Before: 110, Issued_Qty: 50, Balance_Qty_After: 60 },
        { Issue_Item_ID: newId_(), Issue_ID: i2, EDP_No: 'EDP/5001', Available_Qty_Before: 535, Issued_Qty: 50, Balance_Qty_After: 485 }
      ]);

      recalculateStockBalanceInternal_();
      const activeMaskAlert = activeAlertMap_()['EDP/5003'];
      if (activeMaskAlert) {
        appendObjects_(SH.ALERT_PI_LINKS, [{
          Link_ID: newId_(), Alert_ID: activeMaskAlert.Alert_ID,
          Purchase_Indent_ID: pi1Id, Purchase_Indent_No: 'PI/1001',
          Purchase_Indent_Date: '10-12-2026', Requested_Qty: 200, Linked_At: now
        }]);
      }
      invalidateCache_(['items', 'departments', 'suppliers', 'stock', 'alerts', 'users']);
      audit_(user.email, 'SEED_SAMPLE_DATA', 'Database', '', '', 'Optional sample data inserted');
      return { message: 'Sample data inserted. Review it and clear the test spreadsheet before production use.', items: items.length, departments: departments.length, suppliers: suppliers.length };
    });
  });
}

/* --------------------------------------------------------------------------
 * Web app entry points
 * -------------------------------------------------------------------------- */

function doGet(e) {
  try { ensureSheets_(); } catch (error) { Logger.log('Initialisation warning: ' + error); }
  return HtmlService.createTemplateFromFile('INDEX')
    .evaluate()
    .setTitle(APP_NAME + ' | ' + APP_SUBTITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}



