'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn, fork, spawnSync } = require('node:child_process');

// All paths are isolated temp directories set BEFORE requiring any server module.
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'srm-db-lifecycle-'));
process.env.DB_PATH = path.join(temp, 'main', 'srm.db');
process.env.DATA_DIR = path.join(temp, 'main');
process.env.BACKUP_DIR = path.join(temp, 'main', 'backups');
process.env.SESSION_SECRET = 'test-lifecycle-' + 'y'.repeat(40);
process.env.BACKUP_ENABLED = 'false';
process.env.BCRYPT_ROUNDS = '10';

const Database = require('better-sqlite3');
const config = require('../server/config');
const dbModule = require('../server/db');
const { createInspectionSnapshot } = require('../scripts/inspect-snapshot');
const probeExe = path.join(os.tmpdir(), 'db4s-probe', 'Probe.exe');
const restoreScript = path.resolve(__dirname, '..', 'scripts', 'restore-backup.js');
const serverScript = path.resolve(__dirname, '..', 'server', 'index.js');

const activeChildren = new Set();

function trackChild(child) {
  activeChildren.add(child);
  child.once('exit', () => activeChildren.delete(child));
  return child;
}

function childExited(child) {
  return child.exitCode !== null || child.signalCode !== null;
}

async function waitChildExit(child, timeoutMs = 10000) {
  if (childExited(child)) return { code: child.exitCode, signal: child.signalCode };
  return new Promise((resolve) => {
    let settled = false;
    const done = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      resolve(res);
    };
    const onExit = (code, signal) => done({ code, signal });
    const timer = setTimeout(() => done({ timeout: true }), timeoutMs);
    timer.unref();
    child.once('exit', onExit);
  });
}

async function killAndWait(child) {
  if (!child || childExited(child)) return;
  try { child.kill('SIGKILL'); } catch (error) { /* already gone */ }
  await waitChildExit(child, 10000);
}

function filesIn(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

function hasSidecars(dbPath) {
  return fs.existsSync(dbPath + '-wal') || fs.existsSync(dbPath + '-shm');
}

function integrityOk(handle) {
  return String(handle.prepare('PRAGMA integrity_check').get().integrity_check || '').toLowerCase() === 'ok';
}

// Close out any leftover temp DBs via SQLite itself so SQLite checkpoints and
// removes -wal/-shm on clean close. Never manually deletes sidecar files.
function closeAllViaSqliteDeep(rootDir) {
  if (!fs.existsSync(rootDir)) return;
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      closeAllViaSqliteDeep(full);
      continue;
    }
    if (!entry.name.endsWith('.db')) continue;
    if (hasSidecars(full)) {
      try { dbModule.assertSafeOpenTarget(full); } catch (error) { continue; }
    }
    try {
      dbModule.assertDatabaseNotInUse(full);
      const handle = new Database(full, { timeout: 500, fileMustExist: true });
      try {
        handle.pragma('busy_timeout = 500');
        handle.pragma('wal_checkpoint(TRUNCATE)');
        handle.pragma('journal_mode = DELETE');
      } finally {
        handle.close();
      }
    } catch (error) { /* leave untouched rather than deleting sidecars */ }
  }
}

test.after(async () => {
  for (const child of Array.from(activeChildren)) {
    await killAndWait(child);
  }
  dbModule.closeDatabase();
  closeAllViaSqliteDeep(temp);
  let leftoverSidecars = false;
  const checkSidecars = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) checkSidecars(full);
      else if (entry.name.endsWith('-wal') || entry.name.endsWith('-shm')) leftoverSidecars = true;
    }
  };
  checkSidecars(temp);
  if (!leftoverSidecars) fs.rmSync(temp, { recursive: true, force: true });
});

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function runRestore(backupPath, dbPath, backupDir) {
  return spawnSync(process.execPath, [restoreScript, backupPath], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      DB_PATH: dbPath,
      DATA_DIR: path.dirname(dbPath),
      BACKUP_DIR: backupDir,
      BACKUP_ENABLED: 'false',
      SESSION_SECRET: process.env.SESSION_SECRET
    },
    encoding: 'utf8',
    timeout: 60000
  });
}

// Spawn a child that opens dbPath in WAL mode, inserts rows that stay in WAL
// (wal_autocheckpoint=0), and stays alive holding the handles open until killed
// or explicitly told to close via IPC.
function spawnWalHolder(dbPath, { table = 'wal_items', column = 'label', count = 25, prefix = 'wal' } = {}) {
  const code = `
    const Database = require(${JSON.stringify(require.resolve('better-sqlite3'))});
    const db = new Database(${JSON.stringify(dbPath)});
    db.pragma('journal_mode = WAL');
    db.pragma('busy_timeout = 10000');
    db.pragma('wal_autocheckpoint = 0');
    const insert = db.prepare('INSERT INTO ${table} (${column}) VALUES (?)');
    for (let i = 0; i < ${count}; i++) insert.run('${prefix}-' + i);
    process.on('message', (msg) => {
      if (msg === 'close') { db.close(); process.exit(0); }
    });
    setInterval(() => {}, 60000);
    process.send('ready');
  `;
  const child = trackChild(spawn(process.execPath, ['-e', code], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  }));
  return new Promise((resolve, reject) => {
    const onMsg = (m) => {
      if (m !== 'ready') return;
      child.off('exit', onExit);
      resolve(child);
    };
    const onExit = (c) => reject(new Error('holder exited early: ' + c));
    child.once('message', onMsg);
    child.once('exit', onExit);
  });
}

test('WAL auto-checkpoint is bounded, startup folds leftover WAL into main DB, and closeDatabase removes sidecars', async () => {
  const dir = path.join(temp, 'wal-checkpoint');
  const mainDb = path.join(dir, 'srm.db');
  fs.mkdirSync(dir, { recursive: true });
  {
    const init = new Database(mainDb);
    init.pragma('journal_mode = WAL');
    init.exec("CREATE TABLE wal_items (id INTEGER PRIMARY KEY, label TEXT NOT NULL); INSERT INTO wal_items (label) VALUES ('seed');");
    init.close();
  }
  const child = await spawnWalHolder(mainDb, { count: 50, prefix: 'uncheckpointed' });
  try {
    const mainSizeDuringWal = fs.statSync(mainDb).size;
    const walSizeDuringWal = fs.statSync(mainDb + '-wal').size;
    assert.ok(walSizeDuringWal > 32, 'WAL has uncheckpointed frames');
    assert.ok(walSizeDuringWal > mainSizeDuringWal, 'new data lives in WAL rather than main DB');

    // Simulated crash (SIGKILL -> TerminateProcess, no SQLite close) on temp DB only.
    await killAndWait(child);
    assert.ok(fs.existsSync(mainDb + '-wal'), 'crash left WAL on disk');

    // Startup initialize() must fold prior WAL frames into main DB immediately.
    const db = dbModule.initialize(mainDb);
    assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
    assert.equal(db.pragma('wal_autocheckpoint', { simple: true }), dbModule.WAL_AUTOCHECKPOINT_PAGES);
    assert.equal(db.pragma('journal_size_limit', { simple: true }), 4 * 1024 * 1024);
    assert.equal(db.pragma('busy_timeout', { simple: true }), 10000);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM wal_items').get().c, 51, 'all WAL rows visible');
    assert.ok(fs.statSync(mainDb).size > mainSizeDuringWal, 'main DB file grew after startup checkpoint');
  } finally {
    await killAndWait(child);
    dbModule.closeDatabase();
  }
  dbModule.closeDatabase(); // idempotent
  assert.equal(hasSidecars(mainDb), false, 'SQLite removed -wal and -shm on clean close');
  assert.ok(fs.statSync(mainDb).size > 0, 'main DB file is non-empty');

  const verify = new Database(mainDb, { readonly: true, fileMustExist: true });
  assert.equal(verify.prepare('SELECT COUNT(*) AS c FROM wal_items').get().c, 51);
  verify.close();
});

test('path-aware singleton switches database files cleanly and closeDatabase resets state', () => {
  const pathA = path.join(temp, 'switch-a', 'a.db');
  const pathB = path.join(temp, 'switch-b', 'b.db');
  const a1 = dbModule.initialize(pathA);
  a1.exec("CREATE TABLE IF NOT EXISTS switch_marker (v TEXT); INSERT INTO switch_marker (v) VALUES ('A');");
  const b1 = dbModule.initialize(pathB);
  assert.notEqual(a1, b1, 'different path opens a new handle');
  assert.equal(dbModule.getDb(), b1);
  assert.equal(a1.open, false, 'previous handle was closed cleanly');
  assert.equal(fs.existsSync(pathA + '-wal'), false, 'closing A removed A sidecars via SQLite');
  b1.exec("CREATE TABLE IF NOT EXISTS switch_marker (v TEXT); INSERT INTO switch_marker (v) VALUES ('B');");

  const a2 = dbModule.initialize(pathA);
  assert.equal(a2.prepare('SELECT v FROM switch_marker').get().v, 'A');
  assert.equal(fs.existsSync(pathB + '-wal'), false, 'closing B removed B sidecars via SQLite');
  dbModule.closeDatabase();
  assert.throws(() => dbModule.getDb(), /not open/);
});

test('refuses 0-byte or missing main DB with non-empty WAL without deleting or truncating WAL', async (t) => {
  const dir = path.join(temp, 'danger-zero-main');
  const dbPath = path.join(dir, 'srm.db');
  fs.mkdirSync(dir, { recursive: true });
  {
    const init = new Database(dbPath);
    init.pragma('journal_mode = WAL');
    init.exec("CREATE TABLE wal_items (id INTEGER PRIMARY KEY, label TEXT NOT NULL); INSERT INTO wal_items (label) VALUES ('base');");
    init.close();
  }
  const savedMainCopy = path.join(temp, 'saved-main-copy.bin');
  fs.copyFileSync(dbPath, savedMainCopy);
  const child = await spawnWalHolder(dbPath, { count: 25, prefix: 'held-wal' });

  try {
    fs.truncateSync(dbPath, 0); // isolated temp reproduction only
    assert.ok(fs.existsSync(dbPath + '-wal') && fs.statSync(dbPath + '-wal').size > 32, 'fixture has non-empty WAL');

    await t.test('open and snapshot refuse and preserve WAL while holder is alive', () => {
      assert.throws(() => dbModule.initialize(dbPath), /Refusing to open a 0-byte database file/);
      assert.throws(() => dbModule.assertSafeOpenTarget(dbPath), /Refusing to open a 0-byte database file/);
      return assert.rejects(
        createInspectionSnapshot({ sourcePath: dbPath, outDir: path.join(dir, 'snap') }),
        /Refusing to open a 0-byte database file/
      ).then(() => {
        assert.ok(fs.existsSync(dbPath + '-wal'), 'WAL was not deleted');
        assert.ok(fs.statSync(dbPath + '-wal').size > 32, 'WAL was not truncated');
        assert.equal(fs.statSync(dbPath).size, 0);
      });
    });

    if (fs.existsSync(probeExe)) {
      await t.test('fixture reproduces exact DB Browser disk I/O error (rc=10, ext=2570) on unsafe state', () => {
        const r = spawnSync(probeExe, ['run', 'tryEncryption', dbPath, '1'], { encoding: 'utf8' });
        assert.match(r.stdout, /prepare rc=10 ext=2570 msg=disk I\/O error/);
        assert.ok(fs.existsSync(dbPath + '-wal'), 'WAL still present while holder open');
      });
    }

    await killAndWait(child);
    assert.ok(fs.existsSync(dbPath + '-wal'), 'WAL still on disk after holder crash');
    assert.throws(() => dbModule.assertSafeOpenTarget(dbPath), /Refusing to open a 0-byte database file/);

    // Missing main DB + non-empty WAL must also refuse rather than creating an empty main DB.
    const ghostDb = path.join(dir, 'ghost.db');
    fs.copyFileSync(savedMainCopy, ghostDb);
    dbModule.makeStandaloneDatabase(ghostDb);
    const ghostHolder = await spawnWalHolder(ghostDb, { count: 10, prefix: 'ghost' });
    try {
      await killAndWait(ghostHolder); // crash leaves non-empty -wal on ghost.db
      assert.ok(fs.existsSync(ghostDb + '-wal') && fs.statSync(ghostDb + '-wal').size > 32);
      const parkedMain = path.join(dir, 'parked-main.bin');
      fs.renameSync(ghostDb, parkedMain); // move main aside (no delete/truncate) so main path is missing
      assert.throws(() => dbModule.assertSafeOpenTarget(ghostDb), /Refusing to create a new database/);
      fs.renameSync(parkedMain, ghostDb); // restore main path before SQLite cleanup
    } finally {
      await killAndWait(ghostHolder);
      if (!fs.existsSync(ghostDb)) {
        fs.renameSync(path.join(dir, 'parked-main.bin'), ghostDb);
      }
    }
  } finally {
    await killAndWait(child);
    // Restore main file bytes (from byte copy) so SQLite can read the WAL, then
    // let SQLite checkpoint and remove sidecars itself via journal_mode=DELETE.
    if (fs.existsSync(dbPath) && fs.statSync(dbPath).size === 0 && fs.existsSync(dbPath + '-wal')) {
      fs.copyFileSync(savedMainCopy, dbPath);
    }
    if (fs.existsSync(dbPath)) {
      dbModule.makeStandaloneDatabase(dbPath);
      assert.equal(hasSidecars(dbPath), false, 'SQLite removed -wal and -shm itself');
      const recovered = new Database(dbPath, { readonly: true, fileMustExist: true });
      assert.ok(recovered.prepare('SELECT COUNT(*) AS c FROM wal_items').get().c > 20, 'WAL data was never lost');
      recovered.close();
    }
  }
});

test('createBackup writes standalone DELETE-mode file with no sidecars and passes verifyBackup', async () => {
  const dbPath = path.join(temp, 'backup-src', 'srm.db');
  dbModule.initialize(dbPath);
  try {
    dbModule.getDb().exec("CREATE TABLE backup_probe (v TEXT); INSERT INTO backup_probe (v) VALUES ('in-backup');");
    const backupService = require('../server/services/backup');
    const created = await backupService.createBackup({ email: 'test@example.test', name: 'Test' });
    assert.equal(created.integrity, 'verified');
    assert.ok(created.sizeBytes > 0);
    assert.equal(fs.statSync(created.filePath).size, created.sizeBytes);

    assert.equal(hasSidecars(created.filePath), false, 'new backup has no -wal/-shm sidecars');
    const ro = new Database(created.filePath, { readonly: true, fileMustExist: true });
    assert.equal(ro.pragma('journal_mode', { simple: true }), 'delete');
    assert.equal(ro.prepare('SELECT v FROM backup_probe').get().v, 'in-backup');
    assert.ok(integrityOk(ro));
    ro.close();

    const verified = backupService.verifyBackup(created.backupId);
    assert.equal(verified.ok, true);
    assert.equal(verified.integrity, 'verified');
    assert.equal(hasSidecars(created.filePath), false, 'verifyBackup leaves no sidecars on standalone backup');
  } finally {
    dbModule.closeDatabase();
  }
});

test('restore-backup refuses while open (holder and live server), restores when closed (legacy & standalone)', async () => {
  const dir = path.join(temp, 'restore-tests');
  const backupDir = path.join(dir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const targetDb = path.join(dir, 'srm.db');
  const sourceDb = path.join(dir, 'source.db');

  {
    const s = new Database(sourceDb);
    s.pragma('journal_mode = WAL');
    s.exec("CREATE TABLE restore_marker (v TEXT NOT NULL); INSERT INTO restore_marker (v) VALUES ('from-backup');");
    s.close();
  }
  // Legacy-style WAL backup with 0-byte -wal and -shm left by old readonly verify:
  const legacyBackup = path.join(backupDir, 'legacy_backup.db');
  fs.copyFileSync(sourceDb, legacyBackup);
  {
    const ro = new Database(legacyBackup, { readonly: true });
    ro.prepare('SELECT * FROM restore_marker').all();
    ro.close();
  }
  assert.ok(fs.existsSync(legacyBackup + '-shm'), 'legacy fixture has -shm like existing production backup');
  assert.ok(fs.existsSync(legacyBackup + '-wal'), 'legacy fixture has -wal like existing production backup');
  const legacyWalSizeBefore = fs.statSync(legacyBackup + '-wal').size;

  {
    const tdb = new Database(targetDb);
    tdb.pragma('journal_mode = WAL');
    tdb.exec("CREATE TABLE restore_marker (v TEXT NOT NULL); INSERT INTO restore_marker (v) VALUES ('original-live-row');");
    tdb.close();
  }

  // 1. Plain process holder keeps target open -> refuse.
  const holder = await spawnWalHolder(targetDb, { table: 'restore_marker', column: 'v', count: 1, prefix: 'extra-row' });
  try {
    assert.equal(childExited(holder), false, 'holder process is alive');
    const refused = runRestore(legacyBackup, targetDb, backupDir);
    assert.equal(refused.status, 1, 'restore must exit non-zero while target is open: ' + refused.stdout + refused.stderr);
    assert.match(refused.stdout + refused.stderr, /open in another process|locked by another process/);
    assert.equal(filesIn(backupDir).filter((f) => f.startsWith('pre_restore_')).length, 0,
      'no pre-restore backup created when target is busy');
  } finally {
    await killAndWait(holder);
  }

  // 2. Real SRM HTTP server process keeps target open -> refuse; then graceful SIGINT shutdown.
  const port = await freePort();
  const preloadPath = path.join(dir, 'sig-preload.js');
  fs.writeFileSync(preloadPath, [
    "process.on('message', (m) => {",
    "  if (m === 'sigint') { process.emit('SIGINT'); process.emit('SIGINT'); process.emit('SIGTERM'); }",
    '});',
    ''
  ].join('\n'));
  const serverProc = trackChild(fork(serverScript, [], {
    execArgv: ['-r', preloadPath],
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DB_PATH: targetDb,
      DATA_DIR: dir,
      BACKUP_DIR: backupDir,
      BACKUP_ENABLED: 'false',
      SESSION_SECRET: process.env.SESSION_SECRET
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  }));
  let serverLog = '';
  serverProc.stdout.on('data', (d) => { serverLog += String(d); });
  serverProc.stderr.on('data', (d) => { serverLog += String(d); });

  try {
    let healthy = false;
    for (let i = 0; i < 100; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (r.ok) { healthy = true; break; }
      } catch (error) { /* retry */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(healthy, 'live server became healthy: ' + serverLog);
    assert.equal(childExited(serverProc), false);

    const refusedLive = runRestore(legacyBackup, targetDb, backupDir);
    assert.equal(refusedLive.status, 1, 'restore must refuse while SRM server process is running');
    assert.match(refusedLive.stdout + refusedLive.stderr, /open in another process|locked by another process/);

    // Trigger real SIGINT/SIGTERM handlers registered in server/index.js (twice + SIGTERM to test idempotency).
    serverProc.send('sigint');
    const exitResult = await waitChildExit(serverProc, 15000);
    assert.equal(exitResult.timeout, undefined, 'server exited within shutdown deadline: ' + serverLog);
    assert.equal(exitResult.code, 0, 'SIGINT handler exited cleanly with code 0: ' + serverLog);
    assert.equal(hasSidecars(targetDb), false, 'graceful shutdown checkpointed and removed -wal/-shm via SQLite');

    {
      const check = new Database(targetDb, { readonly: true, fileMustExist: true });
      assert.ok(check.prepare('SELECT v FROM restore_marker').all().some((r) => r.v === 'original-live-row'));
      check.close();
    }

    // 3. Target now closed -> restore from legacy backup (with legacy sidecars present) succeeds.
    const restored = runRestore(legacyBackup, targetDb, backupDir);
    assert.equal(restored.status, 0, 'restore failed: ' + restored.stdout + restored.stderr);
    assert.ok(fs.existsSync(legacyBackup), 'source backup still exists');
    assert.ok(fs.existsSync(legacyBackup + '-shm'), 'source legacy -shm was never manually deleted');
    assert.ok(fs.existsSync(legacyBackup + '-wal'), 'source legacy -wal was never manually deleted');
    assert.equal(fs.statSync(legacyBackup + '-wal').size, legacyWalSizeBefore, 'source legacy -wal size untouched');

    {
      const check = new Database(targetDb, { readonly: true, fileMustExist: true });
      assert.equal(check.prepare('SELECT v FROM restore_marker').all().map((r) => r.v).join(','), 'from-backup');
      assert.ok(integrityOk(check));
      check.close();
    }
    const preRestoreFiles = filesIn(backupDir).filter((f) => f.startsWith('pre_restore_') && f.endsWith('.db'));
    assert.equal(preRestoreFiles.length, 1, 'exactly one pre-restore backup from successful restore');
    const prePath = path.join(backupDir, preRestoreFiles[0]);
    assert.equal(hasSidecars(prePath), false, 'pre-restore backup is standalone with no sidecars');
    {
      const pre = new Database(prePath, { readonly: true, fileMustExist: true });
      assert.ok(pre.prepare('SELECT v FROM restore_marker').all().some((r) => r.v === 'original-live-row'));
      assert.ok(integrityOk(pre));
      pre.close();
    }

    // 4. Restore from a brand-new standalone backup produced by createBackup().
    dbModule.initialize(sourceDb);
    dbModule.getDb().exec("INSERT INTO restore_marker (v) VALUES ('second-backup-row');");
    const backupService = require('../server/services/backup');
    const second = await backupService.createBackup({ email: 'test@example.test', name: 'Test' });
    dbModule.closeDatabase();
    assert.equal(hasSidecars(second.filePath), false);

    const restored2 = runRestore(second.filePath, targetDb, backupDir);
    assert.equal(restored2.status, 0, 'second restore failed: ' + restored2.stdout + restored2.stderr);
    {
      const check = new Database(targetDb, { readonly: true, fileMustExist: true });
      assert.deepEqual(check.prepare('SELECT v FROM restore_marker ORDER BY rowid').all().map((r) => r.v),
        ['from-backup', 'second-backup-row']);
      check.close();
    }
  } finally {
    dbModule.closeDatabase();
    await killAndWait(serverProc);
  }
});

test('inspection snapshot works against live WAL DB held by another process and opens cleanly in DB Browser sqlite3.dll', async () => {
  const dir = path.join(temp, 'live-snapshot');
  const sourceDb = path.join(dir, 'srm.db');
  fs.mkdirSync(dir, { recursive: true });
  {
    const init = new Database(sourceDb);
    init.pragma('journal_mode = WAL');
    init.exec("CREATE TABLE snap_items (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO snap_items (name) VALUES ('base');");
    init.close();
  }
  const holderCode = `
    const Database = require(${JSON.stringify(require.resolve('better-sqlite3'))});
    const db = new Database(${JSON.stringify(sourceDb)});
    db.pragma('journal_mode = WAL');
    db.pragma('wal_autocheckpoint = 0');
    const ins = db.prepare('INSERT INTO snap_items (name) VALUES (?)');
    for (let i = 0; i < 40; i++) ins.run('live-wal-item-' + i);
    process.on('message', (m) => { if (m === 'close') { db.close(); process.exit(0); } });
    setInterval(() => {}, 60000);
    process.send('ready');
  `;
  const holder = trackChild(spawn(process.execPath, ['-e', holderCode], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] }));
  try {
    await new Promise((resolve, reject) => {
      holder.once('message', (m) => { if (m === 'ready') resolve(); });
      holder.once('exit', (c) => reject(new Error('holder exited early ' + c)));
    });

    const liveMainBefore = fs.statSync(sourceDb);
    const liveWalBefore = fs.statSync(sourceDb + '-wal').size;
    assert.ok(liveWalBefore > 32, 'live WAL has uncheckpointed rows');

    const outDir = path.join(dir, 'inspection');
    const snap = await createInspectionSnapshot({ sourcePath: sourceDb, outDir });
    assert.equal(snap.integrity, 'ok');
    assert.equal(snap.journalMode, 'delete');
    assert.equal(fs.existsSync(snap.filePath), true);
    assert.equal(hasSidecars(snap.filePath), false);

    // Live DB main file and WAL were not checkpointed, truncated, renamed or deleted by snapshot.
    assert.equal(fs.statSync(sourceDb).size, liveMainBefore.size, 'live main DB size unchanged');
    assert.equal(fs.statSync(sourceDb).mtimeMs, liveMainBefore.mtimeMs, 'live main DB mtime unchanged');
    assert.equal(fs.statSync(sourceDb + '-wal').size, liveWalBefore, 'live WAL unchanged (no live checkpoint)');

    // Snapshot includes rows that were only in the live WAL at snapshot time.
    const s = new Database(snap.filePath, { readonly: true, fileMustExist: true });
    assert.equal(s.prepare('SELECT COUNT(*) AS c FROM snap_items').get().c, 41);
    assert.ok(integrityOk(s));
    s.close();
    assert.equal(hasSidecars(snap.filePath), false, 'opening snapshot did not create sidecars');

    if (fs.existsSync(probeExe)) {
      const rTe = spawnSync(probeExe, ['run', 'tryEncryption', snap.filePath, '25'], { encoding: 'utf8' });
      assert.match(rTe.stdout, /distinctErrors=0/, 'tryEncryptionSettings clean: ' + rTe.stdout + rTe.stderr);
      const rOpen = spawnSync(probeExe, ['run', 'dbopen', snap.filePath, '10'], { encoding: 'utf8' });
      assert.match(rOpen.stdout, /distinctErrors=0/, 'DBBrowserDB::open clean: ' + rOpen.stdout + rOpen.stderr);
    }
    assert.equal(hasSidecars(snap.filePath), false, 'DB Browser DLL opens leave no sidecars on snapshot');

    const cli = spawnSync(process.execPath, [path.resolve(__dirname, '..', 'scripts', 'inspect-snapshot.js'), path.join(dir, 'cli-snaps')], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, DB_PATH: sourceDb, DATA_DIR: dir, BACKUP_DIR: path.join(dir, 'backups') },
      encoding: 'utf8',
      timeout: 30000
    });
    assert.equal(cli.status, 0, 'snapshot CLI failed: ' + cli.stderr + cli.stdout);
    assert.match(cli.stdout, /Inspection snapshot created:/);
    assert.match(cli.stdout, /journal_mode: delete/);
    const cliFiles = filesIn(path.join(dir, 'cli-snaps')).filter((f) => f.endsWith('.db'));
    assert.equal(cliFiles.length, 1);
    assert.equal(hasSidecars(path.join(dir, 'cli-snaps', cliFiles[0])), false);
  } finally {
    if (!childExited(holder)) {
      const done = waitChildExit(holder, 5000);
      holder.send('close');
      const r = await done;
      if (r.timeout) await killAndWait(holder);
    }
  }
});

test('in-process HTTP server start/stop is idempotent, persists authenticated data, password and items across restart', async () => {
  const serverMod = require('../server');
  config.port = await freePort();
  const base = `http://127.0.0.1:${config.port}`;

  const http = async (method, route, body, headers = {}) => {
    const res = await fetch(base + route, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, headers: res.headers, json };
  };
  const waitHealth = async () => {
    for (let i = 0; i < 100; i++) {
      try {
        const r = await http('GET', '/api/health');
        if (r.status === 200 && r.json && r.json.ok) return r.json.data;
      } catch (error) { /* retry */ }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('Server did not become healthy at ' + base);
  };

  const email = 'lifecycle-admin@example.test';
  const password = 'LifeCyclePass123';
  let hashBefore;

  try {
    const started = serverMod.start();
    assert.ok(started);
    const health1 = await waitHealth();
    assert.equal(health1.integrity, 'ok');
    assert.equal(health1.users, 0);

    const setup = await http('POST', '/api/auth/setup', { name: 'Lifecycle Admin', email, password });
    assert.equal(setup.status, 200, JSON.stringify(setup.json));
    const cookie = setup.headers.get('set-cookie').split(';')[0];
    const csrfToken = setup.json.data.csrfToken;

    const added = await http('POST', '/api/invoke', {
      fn: 'addItem',
      args: [{ edpNo: 'LIFE/1', itemName: 'Lifecycle Syringe', category: 'Consumables', unit: 'Box', openingStock: 42, alertQty: 5 }]
    }, { cookie, 'x-csrf-token': csrfToken });
    assert.equal(added.status, 200, JSON.stringify(added.json));

    await Promise.all([serverMod.stop(), serverMod.stop()]);
    assert.throws(() => dbModule.getDb(), /Database is not open/);
    assert.equal(hasSidecars(config.dbPath), false);
    assert.ok(fs.statSync(config.dbPath).size >= 16384, 'main DB contains schema and rows');

    hashBefore = (() => {
      const h = new Database(config.dbPath, { readonly: true, fileMustExist: true });
      const row = h.prepare('SELECT password_hash FROM users WHERE email = ?').get(email);
      h.close();
      return row.password_hash;
    })();

    serverMod.start();
    const health2 = await waitHealth();
    assert.equal(health2.integrity, 'ok');
    assert.equal(health2.users, 1);

    const loginOk = await http('POST', '/api/auth/login', { email, password });
    assert.equal(loginOk.status, 200, 'same password works after restart');
    const wrongPw = await http('POST', '/api/auth/login', { email, password: password + 'x' });
    assert.equal(wrongPw.status, 401, 'wrong password still rejected');

    const itemsRes = await http('GET', '/api/items', null, { cookie });
    assert.equal(itemsRes.status, 200);
    assert.ok(JSON.stringify(itemsRes.json.data).includes('LIFE/1'), 'item persisted across restart');

    const backupRes = await http('POST', '/api/backup', {}, { cookie, 'x-csrf-token': csrfToken });
    assert.equal(backupRes.status, 200, JSON.stringify(backupRes.json));
    const backupPath = backupRes.json.data.filePath;
    assert.equal(hasSidecars(backupPath), false, 'HTTP backup created standalone file without sidecars');
  } finally {
    await serverMod.stop();
  }

  assert.equal(hasSidecars(config.dbPath), false);
  const after = new Database(config.dbPath, { readonly: true, fileMustExist: true });
  const hashAfter = after.prepare('SELECT password_hash FROM users WHERE email = ?').get(email).password_hash;
  assert.equal(hashAfter, hashBefore, 'password hash unchanged across restarts');
  assert.equal(after.prepare('SELECT COUNT(*) AS c FROM users').get().c, 1);
  after.close();
});
