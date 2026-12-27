'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

require('dotenv').config();

const root = path.resolve(__dirname, '..');
const dataDir = path.resolve(root, process.env.DATA_DIR || path.dirname(process.env.DB_PATH || 'data/srm.db'));
const dbPath = path.resolve(root, process.env.DB_PATH || 'data/srm.db');
const backupDir = path.resolve(root, process.env.BACKUP_DIR || 'data/backups');
const host = process.env.HOST || '127.0.0.1';
if (!['127.0.0.1', 'localhost', '::1'].includes(host)) {
  throw new Error('HOST must be a loopback address for this local application.');
}

function intEnv(name, fallback, min, max) {
  const value = Number.parseInt(process.env[name] || '', 10);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function boolEnv(name, fallback) {
  const value = String(process.env[name] || '').trim().toLowerCase();
  if (!value) return fallback;
  return value === 'true' || value === '1' || value === 'yes';
}

function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const secretFile = path.join(dataDir, 'session-secret');
  fs.mkdirSync(dataDir, { recursive: true });
  try {
    const existing = fs.readFileSync(secretFile, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const secret = crypto.randomBytes(48).toString('base64url');
  fs.writeFileSync(secretFile, secret, { mode: 0o600 });
  return secret;
}

const config = {
  root,
  dataDir,
  dbPath,
  backupDir,
  port: intEnv('PORT', 3000, 1, 65535),
  host,
  nodeEnv: process.env.NODE_ENV || 'production',
  secret: sessionSecret(),
  session: {
    cookieName: process.env.SESSION_COOKIE_NAME || 'srm_session',
    ttlMs: intEnv('SESSION_TTL_HOURS', 12, 1, 168) * 60 * 60 * 1000,
    secure: boolEnv('SESSION_SECURE', false),
    sameSite: process.env.SESSION_SAME_SITE || 'Lax'
  },
  bcryptRounds: intEnv('BCRYPT_ROUNDS', 12, 10, 14),
  login: {
    maxAttempts: intEnv('MAX_LOGIN_ATTEMPTS', 5, 3, 20),
    lockoutMs: intEnv('LOGIN_LOCKOUT_MINUTES', 15, 1, 1440) * 60 * 1000
  },
  backup: {
    enabled: boolEnv('BACKUP_ENABLED', true),
    time: /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(process.env.BACKUP_TIME || '') ? process.env.BACKUP_TIME : '23:30',
    retention: intEnv('BACKUP_RETENTION', 30, 1, 365)
  },
  defaultPageSize: intEnv('DEFAULT_PAGE_SIZE', 15, 5, 100),
  maxPageSize: intEnv('MAX_PAGE_SIZE', 100, 5, 500),
  app: {
    name: 'SRM MEDICAL STORE',
    subtitle: 'Inventory & Stock Management',
    version: '1.0.0'
  }
};

module.exports = config;
