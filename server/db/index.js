'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const config = require('../config');
const { nowStamp } = require('../utils/dates');

let db = null;
let openDbPath = null;

// Keep the main database file reasonably current in WAL mode (256 pages ~= 1 MiB
// with 4 KiB pages) instead of leaving all data only in a growing -wal file for
// long-running sessions with fewer than the default 1000 dirty pages.
const WAL_AUTOCHECKPOINT_PAGES = 256;
const WAL_JOURNAL_SIZE_LIMIT_BYTES = 4 * 1024 * 1024;
const CHECKPOINT_MODES = new Set(['PASSIVE', 'FULL', 'RESTART', 'TRUNCATE']);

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

function fileSizeOrNull(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Opening (or creating) a 0-byte main database file when a non-empty -wal exists
 * makes SQLite treat the WAL as stale and try to delete it (pagerOpenWalIfPresent),
 * even from a SQLITE_OPEN_READONLY connection. If another process holds -wal
 * open on Windows that delete fails with SQLITE_IOERR_DELETE ("disk I/O error");
 * if nothing holds -wal open, the WAL and all uncheckpointed data are deleted.
 */
function assertSafeOpenTarget(dbPath) {
  const target = path.resolve(dbPath);
  const mainSize = fileSizeOrNull(target);
  const walSize = fileSizeOrNull(target + '-wal');
  const hasNonEmptyWal = walSize !== null && walSize > 32; // 32-byte WAL header alone has no frames
  if (!hasNonEmptyWal) return;
  if (mainSize === null) {
    throw new Error(
      'Refusing to create a new database at ' + target + ' because a non-empty write-ahead log already exists at ' +
      target + '-wal (' + walSize + ' bytes). Creating an empty main file there would cause SQLite to delete that WAL. ' +
      'Preserve ' + target + '* together and restore a verified backup or recover the WAL safely before starting.'
    );
  }
  if (mainSize === 0) {
    throw new Error(
      'Refusing to open a 0-byte database file at ' + target + ' while a non-empty write-ahead log exists at ' +
      target + '-wal (' + walSize + ' bytes). SQLite treats a 0-byte main file as empty and tries to delete the WAL, ' +
      'which causes "disk I/O error" if the WAL is open elsewhere or data loss if it is not. ' +
      'Preserve ' + target + ', ' + target + '-wal and ' + target + '-shm together in a separate folder, ' +
      'and restore a verified backup (npm run restore:backup -- <file>) with the server stopped.'
    );
  }
}

function checkpointDatabase(instance, mode) {
  const target = instance || getDb();
  const checkpointMode = String(mode || 'TRUNCATE').toUpperCase();
  if (!CHECKPOINT_MODES.has(checkpointMode)) throw new Error('Unsupported checkpoint mode: ' + mode);
  const rows = target.pragma('wal_checkpoint(' + checkpointMode + ')');
  return Array.isArray(rows) && rows[0] ? rows[0] : { busy: 0, log: 0, checkpointed: 0 };
}

function openDatabase(dbPath) {
  const target = path.resolve(dbPath || config.dbPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(config.backupDir, { recursive: true });
  assertSafeOpenTarget(target);
  const instance = new Database(target);
  try {
    instance.pragma('busy_timeout = 10000');
    instance.pragma('journal_mode = WAL');
    instance.pragma('synchronous = NORMAL');
    instance.pragma('foreign_keys = ON');
    instance.pragma('temp_store = MEMORY');
    instance.pragma('wal_autocheckpoint = ' + WAL_AUTOCHECKPOINT_PAGES);
    instance.pragma('journal_size_limit = ' + WAL_JOURNAL_SIZE_LIMIT_BYTES);
    return instance;
  } catch (error) {
    try { instance.close(); } catch (closeError) { /* ignore cleanup failure */ }
    throw error;
  }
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
  const target = path.resolve(dbPath || config.dbPath);
  if (db && db.open) {
    if (openDbPath === target) return db;
    closeDatabase();
  }
  const instance = openDatabase(target);
  try {
    migrate(instance);
    checkpointDatabase(instance, 'TRUNCATE');
  } catch (error) {
    try { instance.close(); } catch (closeError) { /* ignore cleanup failure */ }
    throw error;
  }
  db = instance;
  openDbPath = target;
  return db;
}

function getDb() {
  if (!db || !db.open) throw new Error('Database is not open.');
  return db;
}

/**
 * Convert a database file (typically a freshly written SQLite backup copy) into
 * a standalone single-file database in rollback (DELETE) journal mode. SQLite
 * itself checkpoints and removes the -wal and -shm sidecars on switch/close, so
 * no sidecar files are manually deleted and read-only opens create none.
 */
function makeStandaloneDatabase(filePath) {
  const target = path.resolve(filePath);
  assertSafeOpenTarget(target);
  const copy = new Database(target);
  let integrity = 'failed';
  try {
    copy.pragma('busy_timeout = 10000');
    checkpointDatabase(copy, 'TRUNCATE');
    const mode = String(copy.pragma('journal_mode = DELETE', { simple: true }) || '').toLowerCase();
    if (mode !== 'delete') {
      throw new Error('Could not make database file standalone (journal_mode=' + mode + '): ' + target);
    }
    const result = copy.prepare('PRAGMA integrity_check').get();
    integrity = String(result && result.integrity_check || '').toLowerCase() === 'ok' ? 'ok' : 'failed';
  } finally {
    copy.close();
  }
  return integrity;
}

/**
 * Verify that no other process currently has the target database open, without
 * modifying, deleting or truncating the database or any WAL/SHM file.
 */
function assertDatabaseNotInUse(dbPath) {
  const target = path.resolve(dbPath);
  if (!fs.existsSync(target)) return;
  assertSafeOpenTarget(target);
  // SQLite on Windows opens files with FILE_SHARE_READ | FILE_SHARE_WRITE (no
  // FILE_SHARE_DELETE), so a same-path rename fails while any handle is open.
  try {
    fs.renameSync(target, target);
  } catch (error) {
    if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) {
      throw new Error(
        'Database is currently open in another process (' + target + '). ' +
        'Stop the SRM server and close any database tools on this file before restoring.'
      );
    }
    throw error;
  }
  const probe = new Database(target, { timeout: 250, fileMustExist: true });
  let inTransaction = false;
  try {
    probe.exec('BEGIN IMMEDIATE;');
    inTransaction = true;
  } catch (error) {
    if (String(error.code || '').startsWith('SQLITE_BUSY')) {
      throw new Error(
        'Database is locked by another process (' + target + '). Stop the SRM server before restoring.'
      );
    }
    throw error;
  } finally {
    if (inTransaction) {
      try { probe.exec('ROLLBACK;'); } catch (error) { /* best effort */ }
    }
    probe.close();
  }
}

function closeDatabase() {
  const current = db;
  db = null;
  openDbPath = null;
  if (current && current.open) {
    try { checkpointDatabase(current, 'TRUNCATE'); } catch (error) { /* best effort */ }
    current.close();
  }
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
  checkpointDatabase, assertSafeOpenTarget, assertDatabaseNotInUse, makeStandaloneDatabase,
  WAL_AUTOCHECKPOINT_PAGES,
  id, settingsMap, audit, SETTINGS_DEFAULTS, ROLE_PERMISSIONS
};
