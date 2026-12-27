'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../server/config');

const input = process.argv[2];

function verify(filePath) {
  const check = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    const result = check.prepare('PRAGMA integrity_check').get();
    return String(result && result.integrity_check || '').toLowerCase() === 'ok';
  } finally {
    check.close();
  }
}

async function main() {
  if (!input) {
    console.error('Usage: npm run restore:backup -- <backup-id-or-file>');
    process.exitCode = 1;
    return;
  }
  fs.mkdirSync(config.backupDir, { recursive: true });
  let sourcePath = path.resolve(input);
  if (!fs.existsSync(sourcePath)) {
    if (!fs.existsSync(config.dbPath)) {
      console.error('Database not found: ' + config.dbPath);
      process.exitCode = 1;
      return;
    }
    const lookup = new Database(config.dbPath, { readonly: true, fileMustExist: true });
    let row;
    try {
      row = lookup.prepare('SELECT file_path FROM backups WHERE backup_id = ? OR filename = ?').get(input, input);
    } finally {
      lookup.close();
    }
    if (!row) {
      console.error('Backup not found: ' + input);
      process.exitCode = 1;
      return;
    }
    sourcePath = row.file_path;
  }
  if (!fs.existsSync(sourcePath)) {
    console.error('Backup file is missing: ' + sourcePath);
    process.exitCode = 1;
    return;
  }
  if (!verify(sourcePath)) {
    console.error('Backup failed integrity check; restore aborted.');
    process.exitCode = 1;
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const preRestore = path.join(config.backupDir, 'pre_restore_' + stamp + '.db');
  if (fs.existsSync(config.dbPath)) {
    const current = new Database(config.dbPath, { readonly: true, fileMustExist: true });
    try {
      await current.backup(preRestore);
    } finally {
      current.close();
    }
    console.log('Current database preserved at ' + preRestore);
  }

  const staged = config.dbPath + '.restore-' + stamp;
  fs.copyFileSync(sourcePath, staged);
  fs.rmSync(config.dbPath + '-wal', { force: true });
  fs.rmSync(config.dbPath + '-shm', { force: true });
  fs.renameSync(staged, config.dbPath);

  const { initialize, getDb, closeDatabase, audit } = require('../server/db');
  initialize(config.dbPath);
  audit(getDb(), {
    userEmail: process.env.RESTORE_ACTOR || 'system',
    action: 'BACKUP_RESTORED',
    module: 'Database',
    recordId: path.basename(sourcePath),
    newValue: { source: sourcePath, preRestore }
  });
  closeDatabase();
  console.log('Restored database from ' + sourcePath);
}

main().catch((error) => {
  console.error('Restore failed: ' + (error.message || error));
  process.exitCode = 1;
});
