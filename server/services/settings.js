'use strict';

const config = require('../config');
const { getDb, settingsMap, audit } = require('../db');
const { text, fail } = require('../utils/validate');
const stock = require('./stock');

const ALLOWED = [
  'COMPANY_NAME',
  'DEFAULT_PAGE_SIZE',
  'AUTO_EDP_ENABLED',
  'LOW_STOCK_NOTIFICATIONS',
  'BACKUP_TIME',
  'BACKUP_RETENTION'
];

function getSettings() {
  const stored = settingsMap();
  const settings = Object.fromEntries(ALLOWED.filter((key) => key in stored).map((key) => [key, stored[key]]));
  return { settings, app: config.app };
}

function validTime(value) {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(String(value || ''));
}

function saveSettings(payload, actor) {
  const db = getDb();
  const entries = [];
  Object.entries(payload || {}).forEach(([key, value]) => {
    if (!ALLOWED.includes(key)) return;
    const stored = text(value, key, { max: 500 });
    if (key === 'DEFAULT_PAGE_SIZE' && !(Number(stored) >= 5 && Number(stored) <= 100)) {
      fail(400, 'VALIDATION', 'Default page size must be between 5 and 100.');
    }
    if (key === 'BACKUP_TIME' && !validTime(stored)) {
      fail(400, 'VALIDATION', 'Backup time must use HH:MM format.');
    }
    if (key === 'BACKUP_RETENTION' && !(Number.isInteger(Number(stored)) && Number(stored) >= 1 && Number(stored) <= 365)) {
      fail(400, 'VALIDATION', 'Backup retention must be between 1 and 365 days.');
    }
    entries.push([key, stored]);
  });
  const old = settingsMap(db);
  db.transaction(() => {
    const upsert = db.prepare(`INSERT INTO settings (setting_key, setting_value) VALUES (?, ?)
      ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value`);
    entries.forEach(([key, value]) => upsert.run(key, value));
    const changed = {};
    entries.forEach(([key, value]) => { if (old[key] !== value) changed[key] = value; });
    audit(db, { userEmail: actor.email, action: 'SETTINGS_UPDATED', module: 'Settings', recordId: '', newValue: changed });
  })();
  return getSettings();
}

function initializeDatabase(actor) {
  const db = getDb();
  const before = stock.getStockBalance();
  stock.recalculateStockInternal(db);
  const after = stock.getStockBalance();
  const activeAlerts = db.prepare("SELECT COUNT(*) AS count FROM stock_alerts WHERE resolved_at = ''").get().count;
  audit(db, { userEmail: actor.email, action: 'DATABASE_INITIALIZED', module: 'Database', recordId: '',
    newValue: { items: after.summary.items, alerts: activeAlerts } });
  return {
    message: 'Database verified. Derived stock and alerts are up to date.',
    items: after.summary.items,
    alerts: activeAlerts,
    before: before.summary
  };
}

function repairDatabase(actor) {
  const result = initializeDatabase(actor);
  getDb().prepare(`UPDATE audit_logs SET action = ? WHERE log_id = (SELECT log_id FROM audit_logs ORDER BY rowid DESC LIMIT 1)`)
    .run('DATABASE_REPAIRED');
  return { ...result, message: 'Derived stock and alerts were recalculated from receipts and issues.' };
}

function setupDailyBackup(payload, actor) {
  const p = payload || {};
  const settings = settingsMap();
  const time = validTime(p.BACKUP_TIME) ? String(p.BACKUP_TIME) : (validTime(settings.BACKUP_TIME) ? settings.BACKUP_TIME : config.backup.time);
  getDb().prepare(`INSERT INTO settings (setting_key, setting_value) VALUES ('BACKUP_TIME', ?)
    ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value`).run(time);
  audit(getDb(), { userEmail: actor.email, action: 'BACKUP_SCHEDULED', module: 'Database', recordId: '', newValue: { time } });
  return { message: config.backup.enabled ? 'Daily backup scheduled for ' + time + '.' : 'Automatic backups are disabled in the server configuration.', time, enabled: config.backup.enabled };
}

function getDataQualityReport(actor) {
  return stock.dataQualityReport(actor.email);
}

module.exports = { getSettings, saveSettings, initializeDatabase, repairDatabase, setupDailyBackup, getDataQualityReport };
