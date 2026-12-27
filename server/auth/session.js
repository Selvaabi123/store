'use strict';

const crypto = require('node:crypto');
const { getDb, id } = require('../db');
const config = require('../config');
const { nowStamp, timestamp } = require('../utils/dates');

function parseCookies(header) {
  const cookies = {};
  String(header || '').split(';').forEach((part) => {
    const index = part.indexOf('=');
    if (index < 0) return;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) {
      try { cookies[key] = decodeURIComponent(value); } catch (error) { /* Ignore malformed cookies. */ }
    }
  });
  return cookies;
}

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: config.session.sameSite,
    secure: config.session.secure,
    path: '/',
    maxAge: config.session.ttlMs
  };
}

function attachSession(req, res, next) {
  const db = getDb();
  const token = parseCookies(req.headers.cookie)[config.session.cookieName];
  req.session = null;
  req.user = null;
  if (token) {
    const now = timestamp();
    const session = db.prepare(`SELECT s.*, u.name, u.email, u.role, u.active
      FROM sessions s JOIN users u ON u.user_id = s.user_id
      WHERE s.session_id = ?`).get(token);
    if (session && session.expires_at > now && Number(session.active) === 1) {
      const expires = new Date(Date.now() + config.session.ttlMs);
      db.prepare('UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE session_id = ?')
        .run(timestamp(expires), now, token);
      req.session = {
        id: session.session_id,
        csrfToken: session.csrf_token,
        expiresAt: session.expires_at
      };
      req.user = {
        id: session.user_id,
        name: session.name,
        email: session.email,
        role: session.role,
        active: Number(session.active) === 1
      };
    } else if (session) {
      db.prepare('DELETE FROM sessions WHERE session_id = ?').run(token);
      res.clearCookie(config.session.cookieName, { path: '/' });
    }
  }
  next();
}

function createSession(req, res, userId) {
  const db = getDb();
  const now = Date.now();
  const sessionId = crypto.randomBytes(32).toString('base64url');
  const csrfToken = crypto.randomBytes(24).toString('base64url');
  db.prepare(`INSERT INTO sessions (session_id, user_id, csrf_token, created_at, expires_at, last_seen_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(
    sessionId, userId, csrfToken, timestamp(new Date(now)),
    timestamp(new Date(now + config.session.ttlMs)), timestamp(new Date(now))
  );
  res.cookie(config.session.cookieName, sessionId, cookieOptions());
  req.session = { id: sessionId, csrfToken, expiresAt: now + config.session.ttlMs };
  return csrfToken;
}

function destroySession(req, res) {
  if (req.session) getDb().prepare('DELETE FROM sessions WHERE session_id = ?').run(req.session.id);
  res.clearCookie(config.session.cookieName, { path: '/' });
  req.session = null;
  req.user = null;
}

function cleanupSessions() {
  getDb().prepare('DELETE FROM sessions WHERE expires_at < ?').run(timestamp());
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function requireCsrf(req, res, next) {
  if (!req.method || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const token = req.get('x-csrf-token') || (req.body && req.body.csrfToken);
  if (!req.session || !safeEqual(token, req.session.csrfToken)) {
    return res.status(403).json({ ok: false, error: 'Invalid or missing CSRF token.', code: 'CSRF' });
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ ok: false, error: 'Sign in to continue.', code: 'AUTH_REQUIRED' });
  next();
}

function requireRoles(...allowed) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ ok: false, error: 'Sign in to continue.', code: 'AUTH_REQUIRED' });
    if (!allowed.includes(req.user.role)) {
      return res.status(403).json({ ok: false, error: 'Your role does not allow this action.', code: 'FORBIDDEN' });
    }
    next();
  };
}

module.exports = {
  attachSession, createSession, destroySession, cleanupSessions,
  requireCsrf, requireAuth, requireRoles, parseCookies, safeEqual, id
};
