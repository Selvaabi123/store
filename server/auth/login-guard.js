'use strict';

const config = require('../config');

const attempts = new Map();

function keyFor(email, ip) {
  return String(email || '').toLowerCase().trim() + '|' + String(ip || 'unknown');
}

function check(key) {
  const record = attempts.get(key);
  if (!record) return null;
  if (record.lockedUntil && Date.now() < record.lockedUntil) {
    const minutes = Math.ceil((record.lockedUntil - Date.now()) / 60000);
    return 'Too many failed sign-in attempts. Try again in ' + minutes + ' minute' + (minutes === 1 ? '' : 's') + '.';
  }
  if (record.lockedUntil && Date.now() >= record.lockedUntil) attempts.delete(key);
  return null;
}

function failed(key) {
  const record = attempts.get(key) || { count: 0, lockedUntil: 0 };
  record.count += 1;
  if (record.count >= config.login.maxAttempts) {
    record.lockedUntil = Date.now() + config.login.lockoutMs;
    record.count = 0;
  }
  attempts.set(key, record);
  return record;
}

function succeeded(key) { attempts.delete(key); }

function size() { return attempts.size; }

module.exports = { keyFor, check, failed, succeeded, size };
