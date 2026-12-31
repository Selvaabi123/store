'use strict';

const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { getDb, id, audit, settingsMap, assertSafeOpenTarget, makeStandaloneDatabase } = require('../db');
const { formatTimestamp } = require('../utils/dates');
const { fail } = require('../utils/validate');

function mapBackup(row) {
  return {
    Backup_ID: row.backup_id,
    backupId: row.backup_id,
    name: row.filename,
    filename: row.filename,
    filePath: row.file_path,
    folder: path.dirname(row.file_path),
    created: formatTimestamp(row.created_at),
    sizeBytes: Number(row.size_bytes || 0),
    integrity: row.integrity,
    verifiedAt: row.verified_at ? formatTimestamp(row.verified_at) : ''
  };
}

async function createBackup(actor, options = {}) {
  const db = getDb();
  fs.mkdirSync(config.backupDir, { recursive: true });
  const stamp = new Date();
  const filename = 'srm_' + stamp.getFullYear() + String(stamp.getMonth() + 1).padStart(2, '0') +
    String(stamp.getDate()).padStart(2, '0') + '_' + String(stamp.getHours()).padStart(2, '0') +
    String(stamp.getMinutes()).padStart(2, '0') + String(stamp.getSeconds()).padStart(2, '0') + '_' +
    id('bak').slice(-8) + '.db';
  const filePath = path.join(config.backupDir, filename);
  await db.backup(filePath);
  // Finalize via SQLite so the backup is a standalone file in DELETE journal mode
  // (SQLite itself checkpoints and closes/removes -wal and -shm, and future
  // read-only opens never recreate sidecars). Never delete sidecars manually.
  const standaloneIntegrity = makeStandaloneDatabase(filePath);
  fs.chmodSync(filePath, 0o600);
  const integrity = standaloneIntegrity === 'ok' ? 'verified' : 'failed';
  const sizeBytes = fs.statSync(filePath).size;
  const backupId = id('bku');
  const createdAt = stamp.toISOString().slice(0, 19).replace('T', ' ');
  db.prepare(`INSERT INTO backups (backup_id, filename, file_path, size_bytes, integrity, created_at, verified_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(backupId, filename, filePath, sizeBytes, integrity, createdAt, integrity === 'verified' ? createdAt : '');
  if (options.scheduled && integrity === 'verified') {
    db.prepare('INSERT INTO scheduled_backups (backup_id) VALUES (?)').run(backupId);
    try { pruneScheduledBackups(); } catch (error) { console.error('[backup retention]', error.message); }
  }
  audit(db, { userEmail: actor.email, action: 'BACKUP_CREATED', module: 'Database', recordId: backupId,
    newValue: { filename, sizeBytes, integrity } });
  return { backupId, name: filename, filename, filePath, folder: path.dirname(filePath), created: formatTimestamp(createdAt), integrity, sizeBytes };
}

function pruneScheduledBackups(now = new Date()) {
  const db = getDb();
  const configured = Number(settingsMap().BACKUP_RETENTION || config.backup.retention);
  const days = Number.isInteger(configured) && configured >= 1 && configured <= 365 ? configured : config.backup.retention;
  const cutoff = new Date(now.getTime() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const rows = db.prepare(`SELECT b.* FROM backups b JOIN scheduled_backups s ON s.backup_id = b.backup_id
    WHERE b.created_at < ? AND b.integrity = 'verified'`).all(cutoff);
  for (const row of rows) {
    // Preserve manual, pre-existing, missing and unexpected files.
    if (!/^srm_\d{8}_\d{6}_[a-f0-9]{8}\.db$/.test(row.filename) || !fs.existsSync(row.file_path)) continue;
    const directory = fs.realpathSync(config.backupDir);
    const file = fs.realpathSync(row.file_path);
    if (path.dirname(file) !== directory || path.basename(file) !== row.filename) continue;
    try { assertSafeOpenTarget(file); } catch (error) { continue; }
    fs.unlinkSync(file);
    db.prepare('DELETE FROM backups WHERE backup_id = ?').run(row.backup_id);
  }
}

function listBackups() {
  return getDb().prepare('SELECT * FROM backups ORDER BY created_at DESC').all().map(mapBackup);
}

function verifyBackup(backupId) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM backups WHERE backup_id = ? OR filename = ?').get(backupId, backupId);
  if (!row) fail(404, 'NOT_FOUND', 'Backup not found.');
  if (!fs.existsSync(row.file_path)) fail(404, 'NOT_FOUND', 'Backup file is missing.');
  assertSafeOpenTarget(row.file_path);
  const Database = require('better-sqlite3');
  const check = new Database(row.file_path, { readonly: true });
  let result;
  try {
    result = check.prepare('PRAGMA integrity_check').get();
  } finally {
    check.close();
  }
  const integrity = String(result && result.integrity_check || '').toLowerCase() === 'ok' ? 'verified' : 'failed';
  const verifiedAt = new Date().toISOString().slice(0, 19).replace('T', ' ');
  db.prepare('UPDATE backups SET integrity = ?, verified_at = ?, size_bytes = ? WHERE backup_id = ?')
    .run(integrity, verifiedAt, fs.statSync(row.file_path).size, row.backup_id);
  return { ...mapBackup({ ...row, integrity, verified_at: verifiedAt }), ok: integrity === 'verified' };
}

module.exports = { createBackup, listBackups, verifyBackup, pruneScheduledBackups };
