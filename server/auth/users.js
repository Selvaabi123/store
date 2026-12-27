'use strict';

const bcrypt = require('bcryptjs');
const config = require('../config');
const { getDb, id, audit } = require('../db');
const { text, email, fail } = require('../utils/validate');
const { nowStamp } = require('../utils/dates');
const guard = require('./login-guard');

function validatePassword(value) {
  const password = String(value || '');
  if (password.length < 10) fail(400, 'VALIDATION', 'Password must be at least 10 characters long.');
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) fail(400, 'VALIDATION', 'Password must include at least one letter and one number.');
  if (Buffer.byteLength(password, 'utf8') > 72) fail(400, 'VALIDATION', 'Password must be at most 72 UTF-8 bytes.');
  return password;
}

function publicUser(row) {
  const userId = row.user_id || row.User_ID || row.userId || row.id || '';
  return {
    id: userId,
    userId,
    User_ID: userId,
    name: row.name,
    Name: row.name,
    email: row.email,
    Email: row.email,
    role: row.role,
    Role: row.role,
    active: Number(row.active) === 1,
    Active: Number(row.active) === 1,
    createdAt: row.created_at,
    Created_At: row.created_at
  };
}

function userCount() {
  return getDb().prepare('SELECT COUNT(*) AS count FROM users').get().count;
}

function bootstrapAdmin(payload) {
  const db = getDb();
  if (userCount() > 0) fail(409, 'FORBIDDEN', 'Users already exist. Sign in with an administrator account.');
  const name = text(payload && payload.name, 'Name', { required: true, max: 120 });
  const mail = email(payload && payload.email, 'Email address');
  const password = validatePassword(payload && payload.password);
  const stamp = nowStamp();
  const userId = id('user');
  db.prepare(`INSERT INTO users (user_id, name, email, password_hash, role, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'Admin', 1, ?, ?)`).run(userId, name, mail, bcrypt.hashSync(password, config.bcryptRounds), stamp, stamp);
  audit(db, { userEmail: mail, action: 'ADMIN_SETUP', module: 'Authentication', recordId: userId, newValue: { name, email: mail, role: 'Admin' } });
  return publicUser(db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId));
}

function login(rawEmail, rawPassword, ip) {
  const mail = String(rawEmail || '').trim().toLowerCase();
  const key = guard.keyFor(mail, ip);
  const locked = guard.check(key);
  if (locked) fail(429, 'RATE_LIMITED', locked);
  const db = getDb();
  const row = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(mail);
  if (!row || !bcrypt.compareSync(String(rawPassword || ''), row.password_hash) || Number(row.active) !== 1) {
    guard.failed(key);
    fail(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect, or the account is inactive.');
  }
  guard.succeeded(key);
  return row;
}

function me(user, csrfToken) {
  const db = getDb();
  const profile = publicUser(user);
  const permissions = db.prepare(`SELECT p.name FROM role_permissions rp
    JOIN permissions p ON p.name = rp.permission WHERE rp.role = ? ORDER BY p.name`).all(user.role).map((row) => row.name);
  const canWrite = user.role === 'Admin' || user.role === 'Store User';
  const isAdmin = user.role === 'Admin';
  return {
    ...profile,
    userId: profile.userId,
    isAdmin,
    canWrite,
    permissions,
    canManageUsers: isAdmin,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    app: config.app,
    csrfToken
  };
}

function listUsers() {
  return getDb().prepare('SELECT * FROM users ORDER BY created_at DESC').all().map(publicUser);
}

function addUser(payload, actor) {
  const db = getDb();
  const name = text(payload && payload.name, 'Name', { required: true, max: 120 });
  const mail = email(payload && payload.email, 'Email address');
  const roleName = require('../utils/validate').role(payload && payload.role);
  const active = require('../utils/validate').boolean(payload && payload.active) ? 1 : 0;
  const password = validatePassword(payload && payload.password);
  if (db.prepare('SELECT 1 FROM users WHERE email = ? COLLATE NOCASE').get(mail)) fail(409, 'DUPLICATE', 'A user with this email already exists.');
  const stamp = nowStamp();
  const userId = id('user');
  db.prepare(`INSERT INTO users (user_id, name, email, password_hash, role, active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
    userId, name, mail,
    bcrypt.hashSync(password, config.bcryptRounds),
    roleName, active, stamp, stamp
  );
  audit(db, { userEmail: actor.email, action: 'USER_ADDED', module: 'Users', recordId: userId, newValue: { name, email: mail, role: roleName, active: !!active } });
  return { userId };
}

function updateUser(userId, payload, actor) {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId);
  if (!existing) fail(404, 'NOT_FOUND', 'User not found.');
  const name = text(payload && payload.name, 'Name', { required: true, max: 120 });
  const roleName = require('../utils/validate').role(payload && payload.role);
  const active = require('../utils/validate').boolean(payload && payload.active) ? 1 : 0;
  if (existing.role === 'Admin' && (roleName !== 'Admin' || !active)) {
    const admins = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'Admin' AND active = 1").get().count;
    if (admins <= 1) fail(400, 'LAST_ADMIN', 'At least one active administrator must remain.');
    if (actor.id === existing.user_id) fail(400, 'OWN_ADMIN', 'You cannot remove your own administrator access.');
  }
  const password = payload && payload.password ? validatePassword(payload.password) : null;
  db.transaction(() => {
    db.prepare('UPDATE users SET name = ?, role = ?, active = ?, updated_at = ? WHERE user_id = ?')
      .run(name, roleName, active, nowStamp(), userId);
    if (password) db.prepare('UPDATE users SET password_hash = ? WHERE user_id = ?')
      .run(bcrypt.hashSync(password, config.bcryptRounds), userId);
    if (password || !active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  })();
  audit(db, { userEmail: actor.email, action: 'USER_UPDATED', module: 'Users', recordId: userId, oldValue: { role: existing.role, active: Number(existing.active) === 1 }, newValue: { role: roleName, active: !!active, passwordChanged: !!password } });
  return { userId };
}

module.exports = { bootstrapAdmin, login, me, publicUser, userCount, listUsers, addUser, updateUser };
