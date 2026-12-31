'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');
const config = require('../server/config');
const { assertSafeOpenTarget, makeStandaloneDatabase } = require('../server/db');

function stampForFile(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) + '_' +
    pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds());
}

/**
 * Create a consistent, standalone (journal_mode=DELETE, no -wal/-shm sidecars)
 * point-in-time snapshot of the database for safe viewing in DB Browser for SQLite.
 *
 * Uses SQLite's online backup API from a read-only source connection, so:
 *  - uncheckpointed rows in a live server's -wal are included consistently;
 *  - live srm.db, srm.db-wal and srm.db-shm are never modified, renamed or deleted;
 *  - SQLite itself checkpoints and removes sidecars on the private copy only.
 */
async function createInspectionSnapshot(options = {}) {
  const sourcePath = path.resolve(options.sourcePath || config.dbPath);
  const outDir = path.resolve(options.outDir || path.join(config.dataDir, 'inspection'));
  if (!fs.existsSync(sourcePath)) {
    throw new Error('Database not found: ' + sourcePath);
  }
  assertSafeOpenTarget(sourcePath);
  fs.mkdirSync(outDir, { recursive: true });

  const suffix = crypto.randomBytes(4).toString('hex');
  const baseName = 'srm_snapshot_' + stampForFile() + '_' + suffix + '.db';
  const finalPath = path.join(outDir, baseName);
  const partialPath = path.join(outDir, '.partial_' + baseName);

  const src = new Database(sourcePath, { readonly: true, fileMustExist: true, timeout: 10000 });
  try {
    await src.backup(partialPath);
  } finally {
    src.close();
  }

  try {
    const integrity = makeStandaloneDatabase(partialPath);
    if (integrity !== 'ok') {
      throw new Error('Snapshot failed integrity check; snapshot was not published.');
    }
    fs.renameSync(partialPath, finalPath);
  } finally {
    // Only remove a leftover private staging copy if it is already standalone;
    // never manually unlink sidecars or a database that still has sidecars.
    if (
      fs.existsSync(partialPath) &&
      !fs.existsSync(partialPath + '-wal') &&
      !fs.existsSync(partialPath + '-shm')
    ) {
      fs.unlinkSync(partialPath);
    }
  }

  // Verify standalone read-only open creates no -wal/-shm sidecars.
  const check = new Database(finalPath, { readonly: true, fileMustExist: true });
  let journalMode;
  try {
    journalMode = String(check.pragma('journal_mode', { simple: true }) || '').toLowerCase();
  } finally {
    check.close();
  }
  if (journalMode !== 'delete' || fs.existsSync(finalPath + '-wal') || fs.existsSync(finalPath + '-shm')) {
    throw new Error('Snapshot is not standalone: ' + finalPath);
  }

  return {
    filePath: finalPath,
    sizeBytes: fs.statSync(finalPath).size,
    integrity: 'ok',
    journalMode
  };
}

async function main() {
  const outDir = process.argv[2] ? path.resolve(process.argv[2]) : undefined;
  const result = await createInspectionSnapshot({ outDir });
  console.log('Inspection snapshot created:');
  console.log('  ' + result.filePath);
  console.log('  size: ' + result.sizeBytes + ' bytes, integrity: ' + result.integrity + ', journal_mode: ' + result.journalMode);
  console.log('');
  console.log('Safe DB Browser for SQLite steps:');
  console.log('  1. Open DB Browser for SQLite and choose File -> Open Database (or Open Database Read Only).');
  console.log('  2. Select the snapshot file above (NOT data\\srm.db).');
  console.log('     Or launch directly:');
  console.log('     "C:\\Program Files\\DB Browser for SQLite\\DB Browser for SQLite.exe" "' + result.filePath + '"');
  console.log('  3. Do not click "Write Changes" unless you only intend to edit the throwaway snapshot copy.');
  console.log('     Never open data\\srm.db while the SRM server is running, and never run PRAGMA wal_checkpoint or');
  console.log('     PRAGMA journal_mode on data\\srm.db from DB Browser.');
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Snapshot failed: ' + (error.message || error));
    process.exitCode = 1;
  });
}

module.exports = { createInspectionSnapshot };
