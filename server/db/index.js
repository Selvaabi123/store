'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const config = require('../config');
const { nowStamp } = require('../utils/dates');

let db = null;

const SETTINGS_DEFAULTS = {
  COMPANY_NAME: config.app.name,
  AUTO_EDP_ENABLED: 'true',
  DEFAULT_PAGE_SIZE: String(config.defaultPageSize),
  LOW_STOCK_NOTIFICATIONS: 'true',
  BACKUP_TIME: config.backup.time,
  BACKUP_RETENTION: String(config.backup.retention)
};

const PERMISSIONS = {
  'dashboard.read': 'View dashboard',
  'items.read': 'View item master and stock',
  'items.write': 'Create and edit items',
  'masters.write': 'Manage departments and suppliers',
  'transactions.write': 'Create indents, receipts and issues',
  'reports.read': 'View and export reports',
  'alerts.write': 'Adjust stock alert thresholds',
  'users.manage': 'Manage users and roles',
  'settings.manage': 'Manage application settings',
  'backup.manage': 'Manage backups and database maintenance',
  'audit.read': 'View audit logs'
};

const ROLE_PERMISSIONS = {
  Admin: Object.keys(PERMISSIONS),
  'Store User': ['dashboard.read', 'items.read', 'transactions.write', 'reports.read', 'alerts.write'],
  Viewer: ['dashboard.read', 'items.read', 'reports.read']
};

function openDatabase(dbPath) {
  const target = dbPath || config.dbPath;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(config.backupDir, { recursive: true });
  const instance = new Database(target);
  instance.pragma('journal_mode = WAL');
  instance.pragma('synchronous = NORMAL');
  instance.pragma('foreign_keys = ON');
  instance.pragma('busy_timeout = 10000');
  instance.pragma('temp_store = MEMORY');
  return instance;
}

function migrate(instance) {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  instance.exec(schema);
  const insertMigration = instance.prepare('INSERT OR IGNORE INTO migrations (version, name, applied_at) VALUES (?, ?, ?)');
  insertMigration.run(1, 'initial-relational-schema', nowStamp());

  const insertRole = instance.prepare('INSERT OR IGNORE INTO roles (name, description) VALUES (?, ?)');
  const insertPermission = instance.prepare('INSERT OR IGNORE INTO permissions (name, description) VALUES (?, ?)');
  const insertRolePermission = instance.prepare('INSERT OR IGNORE INTO role_permissions (role, permission) VALUES (?, ?)');
  const insertSetting = instance.prepare('INSERT OR IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)');

  instance.transaction(() => {
    Object.keys(ROLE_PERMISSIONS).forEach((name) => insertRole.run(name, name + ' access level'));
    Object.entries(PERMISSIONS).forEach(([name, description]) => insertPermission.run(name, description));
    Object.entries(ROLE_PERMISSIONS).forEach(([name, permissions]) => {
      permissions.forEach((permission) => insertRolePermission.run(name, permission));
    });
    Object.entries(SETTINGS_DEFAULTS).forEach(([key, value]) => insertSetting.run(key, value));
  })();
}

function initialize(dbPath) {
  if (db && db.open) return db;
  db = openDatabase(dbPath);
  migrate(db);
  return db;
}

function getDb() {
  if (!db || !db.open) throw new Error('Database is not open.');
  return db;
}

function closeDatabase() {
  if (db && db.open) {
    try { db.pragma('wal_checkpoint(TRUNCATE)'); } catch (error) { /* best effort */ }
    db.close();
  }
  db = null;
}

function reopenDatabase(dbPath) {
  closeDatabase();
  return initialize(dbPath);
}

function id(prefix) {
  return (prefix || 'id') + '_' + crypto.randomUUID().replace(/-/g, '');
}

function settingsMap(instance) {
  const rows = (instance || getDb()).prepare('SELECT setting_key, setting_value FROM settings').all();
  return rows.reduce((map, row) => { map[row.setting_key] = row.setting_value; return map; }, {});
}

function audit(instance, entry) {
  const values = {
    log_id: id('log'),
    user_email: entry.userEmail || '',
    action: entry.action || 'UNKNOWN',
    module: entry.module || 'General',
    record_id: entry.recordId || '',
    old_value: entry.oldValue === undefined || entry.oldValue === null ? '' : JSON.stringify(entry.oldValue),
    new_value: entry.newValue === undefined || entry.newValue === null ? '' : JSON.stringify(entry.newValue),
    timestamp: nowStamp()
  };
  (instance || getDb()).prepare(`INSERT INTO audit_logs
    (log_id, user_email, action, module, record_id, old_value, new_value, timestamp)
    VALUES (@log_id, @user_email, @action, @module, @record_id, @old_value, @new_value, @timestamp)`).run(values);
}

module.exports = {
  initialize, getDb, closeDatabase, reopenDatabase, migrate,
  id, settingsMap, audit, SETTINGS_DEFAULTS, ROLE_PERMISSIONS
};
