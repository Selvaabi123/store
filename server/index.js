'use strict';

const express = require('express');
const helmet = require('helmet');
const path = require('node:path');
const fs = require('node:fs');
const config = require('./config');
const { initialize, getDb, settingsMap, closeDatabase } = require('./db');
const session = require('./auth/session');
const users = require('./auth/users');
const api = require('./api/registry');
const backup = require('./services/backup');
const { ApiError } = require('./utils/validate');

initialize(config.dbPath);

const app = express();
const publicDir = path.join(__dirname, '..', 'public');
let server = null;
let stopping = null;
let backupTimer = null;
let lastBackupDay = '';

app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      fontSrc: ["'self'", 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      objectSrc: ["'none'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      connectSrc: ["'self'"]
    }
  },
  crossOriginResourcePolicy: { policy: 'same-origin' }
}));
// This application serves its own UI on loopback. Reject foreign origins,
// including on sign-in and first-run setup, and do not enable cross-origin credentials.
app.use((req, res, next) => {
  let host;
  try { host = new URL('http://' + (req.get('host') || '')).hostname; } catch (error) { host = ''; }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'A loopback host is required.' });
  }
  const origin = req.get('origin');
  if (origin && origin !== req.protocol + '://' + req.get('host')) {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Cross-origin requests are not allowed.' });
  }
  if (req.get('sec-fetch-site') === 'cross-site') {
    return res.status(403).json({ ok: false, code: 'FORBIDDEN', error: 'Cross-site requests are not allowed.' });
  }
  next();
});
app.use(express.json({ limit: '5mb' }));
app.use(session.attachSession);
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) {
    res.set('Cache-Control', 'no-store');
  }
  next();
});
app.use('/api', (req, res, next) => {
  // Setup and login create sessions; all other mutations require the session token.
  if (req.method === 'POST' && ['/auth/setup', '/auth/login'].includes(req.path)) return next();
  if (req.method === 'POST' && ['/', '/invoke'].includes(req.path) && req.body && req.body.fn === 'getCurrentUser') return next();
  return session.requireCsrf(req, res, next);
});
app.use('/vendor', express.static(path.join(publicDir, 'vendor'), { fallthrough: true }));
app.use('/styles.css', express.static(path.join(publicDir, 'styles.css'), { fallthrough: true }));
app.use('/app.js', express.static(path.join(publicDir, 'app.js'), { fallthrough: true }));

function send(res, data, status) {
  return res.status(status || 200).json({ ok: true, data });
}

function sendFailure(res, error) {
  if (error instanceof ApiError) {
    return res.status(error.status).json({
      ok: false, code: error.code, error: error.message, message: error.message, data: error.data
    });
  }
  if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) {
    return res.status(409).json({ ok: false, code: 'DUPLICATE', error: 'A record with these values already exists.', message: 'A record with these values already exists.' });
  }
  console.error('[server]', error);
  return res.status(500).json({ ok: false, code: 'INTERNAL', error: error.message || 'Internal server error.', message: error.message || 'Internal server error.' });
}

function asyncRoute(handler) {
  return (req, res) => Promise.resolve(handler(req, res)).catch((error) => sendFailure(res, error));
}

app.get('/api/health', (req, res) => {
  const db = getDb();
  const usersCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  const integrity = db.prepare('PRAGMA integrity_check').get();
  return send(res, {
    status: 'ok',
    database: 'connected',
    integrity: String(integrity.integrity_check || '').toLowerCase() === 'ok' ? 'ok' : 'warning',
    users: usersCount,
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString()
  });
});

app.post('/api/auth/setup', asyncRoute(async (req, res) => {
  const profile = users.bootstrapAdmin(req.body);
  const csrfToken = session.createSession(req, res, profile.userId);
  return send(res, { user: users.me(profile, csrfToken), csrfToken });
}));

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const row = users.login(req.body && req.body.email, req.body && req.body.password, req.ip || 'unknown');
  const csrfToken = session.createSession(req, res, row.user_id);
  return send(res, { user: users.me(row, csrfToken), csrfToken });
}));

app.post('/api/auth/logout', session.requireCsrf, (req, res) => {
  session.destroySession(req, res);
  return send(res, { ok: true });
});

app.get('/api/auth/me', session.requireAuth, (req, res) => {
  return send(res, { user: users.me(req.user, req.session ? req.session.csrfToken : '') });
});

app.use('/api', api);

const REST_ROUTES = {
  dashboard: 'getDashboardData',
  items: 'getItems',
  departments: 'getDepartments',
  suppliers: 'getSuppliers',
  'purchase-indents': 'getPurchaseIndents',
  'material-received': 'getMaterialReceivedHistory',
  'material-issues': 'getMaterialIssueHistory',
  'stock-balance': 'getStockBalance',
  'stock-alerts': 'getStockAlerts',
  reports: 'getDepartmentWiseReport',
  users: 'getUsers',
  settings: 'getSettings',
  'audit-logs': 'getAuditLogs'
};

Object.entries(REST_ROUTES).forEach(([route, fn]) => {
  app.get('/api/' + route, session.requireAuth, asyncRoute(async (req, res) => {
    const filter = { ...req.query };
    if (req.query.todayKey) filter.todayKey = req.query.todayKey;
    return send(res, await api.dispatch(fn, [filter], req));
  }));
});

app.get('/api/backups', session.requireRoles('Admin'), asyncRoute(async (req, res) => {
  return send(res, backup.listBackups());
}));

app.post('/api/backup', session.requireCsrf, session.requireRoles('Admin'), asyncRoute(async (req, res) => {
  return send(res, await backup.createBackup({ email: req.user.email, name: req.user.name, role: req.user.role }));
}));

app.get('/api/backup/download/:backupId', session.requireRoles('Admin'), (req, res) => {
  const db = getDb();
  const row = db.prepare('SELECT * FROM backups WHERE backup_id = ? OR filename = ?').get(req.params.backupId, req.params.backupId);
  if (!row || !fs.existsSync(row.file_path)) return sendFailure(res, new ApiError(404, 'NOT_FOUND', 'Backup not found.'));
  const fullPath = fs.realpathSync(row.file_path);
  const relative = path.relative(fs.realpathSync(config.backupDir), fullPath);
  if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
    return sendFailure(res, new ApiError(403, 'FORBIDDEN', 'Backup path is outside the backup folder.'));
  }
  res.download(fullPath, row.filename);
});

app.use(express.static(publicDir, { index: false }));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  return res.sendFile(path.join(publicDir, 'index.html'));
});

app.use((req, res) => {
  res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'Endpoint not found.', message: 'Endpoint not found.' });
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  return sendFailure(res, error);
});

function startBackupScheduler() {
  if (!config.backup.enabled || backupTimer) return;
  const actor = { email: 'system', name: 'Backup Scheduler', role: 'Admin' };
  backupTimer = setInterval(async () => {
    try {
      const now = new Date();
      const time = String(settingsMap().BACKUP_TIME || config.backup.time).padStart(5, '0');
      const current = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
      const day = now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate();
      if (current !== time || lastBackupDay === day) return;
      lastBackupDay = day;
      await backup.createBackup(actor, { scheduled: true });
    } catch (error) {
      console.error('[backup]', error.message || error);
    }
  }, 60000);
  backupTimer.unref();
}

function start() {
  if (server) return server;
  if (stopping) throw new Error('Server is still stopping; await stop() before starting again.');
  initialize(config.dbPath);
  session.cleanupSessions();
  startBackupScheduler();
  server = app.listen(config.port, config.host, () => {
    console.log('SRM Medical Store running at http://' + config.host + ':' + config.port);
  });
  return server;
}

function stop(callback) {
  if (backupTimer) clearInterval(backupTimer);
  backupTimer = null;
  if (stopping) {
    if (typeof callback === 'function') stopping.then((err) => callback(err));
    return stopping;
  }
  const current = server;
  server = null;
  stopping = new Promise((resolve) => {
    const closeDbAndFinish = () => {
      let closeError = null;
      try { closeDatabase(); } catch (error) { closeError = error; }
      resolve(closeError);
    };
    if (!current) {
      closeDbAndFinish();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(forceTimer);
      closeDbAndFinish();
    };
    const forceTimer = setTimeout(() => {
      if (typeof current.closeAllConnections === 'function') {
        try { current.closeAllConnections(); } catch (error) { /* best effort */ }
      }
    }, 5000);
    forceTimer.unref();
    current.close(finish);
    if (typeof current.closeIdleConnections === 'function') current.closeIdleConnections();
  }).then((closeError) => {
    stopping = null;
    if (typeof callback === 'function') callback(closeError);
    return closeError;
  });
  return stopping;
}

if (require.main === module) {
  start();
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const deadline = setTimeout(() => {
      try { closeDatabase(); } catch (error) { /* best effort */ }
      process.exit(0);
    }, 10000);
    deadline.unref();
    stop().then((closeError) => {
      clearTimeout(deadline);
      process.exit(closeError ? 1 : 0);
    }).catch(() => {
      clearTimeout(deadline);
      process.exit(1);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGHUP', shutdown);
  if (process.platform === 'win32') process.on('SIGBREAK', shutdown);
}

module.exports = { app, start, stop };
