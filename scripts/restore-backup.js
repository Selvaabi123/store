'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../server/config');
const {
  assertSafeOpenTarget, assertDatabaseNotInUse, makeStandaloneDatabase,
  checkpointDatabase, initialize, getDb, closeDatabase, audit
} = require('../server/db');

const input = process.argv[2];

function verify(filePath) {
  assertSafeOpenTarget(filePath);
  const check = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    const result = check.prepare('PRAGMA integrity_check').get();
    return String(result && result.integrity_check || '').toLowerCase() === 'ok';
  } finally {
    check.close();
  }
}

async function copyViaSqlite(sourcePath, destinationPath) {
  assertSafeOpenTarget(sourcePath);
  const src = new Database(sourcePath, { readonly: true, fileMustExist: true });
  try {
    await src.backup(destinationPath);
  } finally {
    src.close();
  }
}

function cleanClosedTargetJournal(dbPath) {
  if (!fs.existsSync(dbPath)) return;
  assertSafeOpenTarget(dbPath);
  const target = new Database(dbPath, { timeout: 5000, fileMustExist: true });
  try {
    target.pragma('busy_timeout = 5000');
    const ckpt = checkpointDatabase(target, 'TRUNCATE');
    if (ckpt && Number(ckpt.busy) > 0) {
      throw new Error('Database is busy (checkpoint blocked); restore aborted without changes.');
    }
    // SQLite checkpoints and removes its own -wal/-shm on switching journal mode
    // and on clean close; we never delete or truncate sidecar files manually.
    const mode = String(target.pragma('journal_mode = DELETE', { simple: true }) || '').toLowerCase();
    if (mode !== 'delete') {
      throw new Error('Could not close target journal cleanly (journal_mode=' + mode + '); restore aborted.');
    }
  } finally {
    target.close();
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
    assertSafeOpenTarget(config.dbPath);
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
  sourcePath = path.resolve(sourcePath);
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

  // Refuse before writing any files if the target database is open elsewhere.
  assertDatabaseNotInUse(config.dbPath);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const preRestore = path.join(config.backupDir, 'pre_restore_' + stamp + '.db');
  if (fs.existsSync(config.dbPath)) {
    await copyViaSqlite(config.dbPath, preRestore);
    if (makeStandaloneDatabase(preRestore) !== 'ok') {
      throw new Error('Pre-restore backup failed integrity check; restore aborted.');
    }
    console.log('Current database preserved at ' + preRestore);
  }

  const staged = config.dbPath + '.restore-' + stamp;
  await copyViaSqlite(sourcePath, staged);
  if (makeStandaloneDatabase(staged) !== 'ok') {
    throw new Error('Staged restore database failed integrity check; restore aborted.');
  }

  // Close out any leftover journal on the closed target through SQLite, re-check
  // that nothing opened it in the meantime, then atomically swap staged into place.
  cleanClosedTargetJournal(config.dbPath);
  assertDatabaseNotInUse(config.dbPath);
  if (fs.existsSync(config.dbPath + '-wal') || fs.existsSync(config.dbPath + '-shm')) {
    throw new Error(
      'Unexpected -wal or -shm files remain next to the closed target database; restore aborted without deleting them. ' +
      'Preserve ' + config.dbPath + '* and inspect before retrying.'
    );
  }
  fs.renameSync(staged, config.dbPath);

  try {
    initialize(config.dbPath);
    audit(getDb(), {
      userEmail: process.env.RESTORE_ACTOR || 'system',
      action: 'BACKUP_RESTORED',
      module: 'Database',
      recordId: path.basename(sourcePath),
      newValue: { source: sourcePath, preRestore }
    });
  } finally {
    closeDatabase();
  }
  console.log('Restored database from ' + sourcePath);
}

main().catch((error) => {
  console.error('Restore failed: ' + (error.message || error));
  process.exitCode = 1;
});
