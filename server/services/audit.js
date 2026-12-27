'use strict';

const { getDb } = require('../db');
const { like } = require('../utils/validate');
const { formatTimestamp } = require('../utils/dates');

function getAuditLogs(filters) {
  const db = getDb();
  const f = filters || {};
  const where = [];
  const params = {};
  if (f.search) {
    where.push(`(LOWER(user_email) LIKE @search OR LOWER(action) LIKE @search
      OR LOWER(module) LIKE @search OR LOWER(record_id) LIKE @search
      OR LOWER(old_value) LIKE @search OR LOWER(new_value) LIKE @search)`);
    params.search = like(f.search);
  }
  if (f.module) { where.push('LOWER(module) LIKE @module'); params.module = like(f.module); }
  if (f.action) { where.push('LOWER(action) LIKE @action'); params.action = like(f.action); }
  if (f.userEmail) { where.push('LOWER(user_email) = LOWER(@userEmail)'); params.userEmail = String(f.userEmail).trim(); }
  const limit = Math.min(1000, Math.max(1, Number.parseInt(f.limit, 10) || 200));
  const rows = db.prepare(`SELECT * FROM audit_logs
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY rowid DESC LIMIT @limit`).all({ ...params, limit });
  return rows.map((row) => ({
    Log_ID: row.log_id,
    Timestamp: formatTimestamp(row.timestamp),
    User_Email: row.user_email,
    Module: row.module,
    Action: row.action,
    Record_ID: row.record_id,
    Old_Value: row.old_value,
    New_Value: row.new_value
  }));
}

module.exports = { getAuditLogs };
