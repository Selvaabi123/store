'use strict';

const crypto = require('node:crypto');
const { getDb, id, audit } = require('../db');
const { ApiError, text, number, date, fail, like } = require('../utils/validate');
const { displayDate, formatTimestamp, optionalRange } = require('../utils/dates');
const stock = require('./stock');

function round3(value) {
  return stock.round3(value);
}

function mapHistory(row) {
  return {
    Issue_ID: row.issue_id,
    Issue_Item_ID: row.issue_item_id,
    Indent_Issue_Date: displayDate(row.issue_date),
    Indent_Issue_Date_ISO: row.issue_date,
    Indent_No: row.indent_no,
    Department_ID: row.department_id,
    Department_Name: row.department_name || '',
    Received_By: row.received_by || '',
    Created_By: row.created_by || '',
    Remarks: row.remarks || '',
    EDP_No: row.edp_no,
    Item_Name: row.item_name || row.edp_no,
    Category: row.category || '',
    Unit: row.unit || '',
    Available_Qty_Before: round3(row.available_qty_before),
    Issued_Qty: round3(row.issued_qty),
    Balance_Qty_After: round3(row.balance_qty_after),
    Created_At: formatTimestamp(row.created_at)
  };
}

function getMaterialIssueHistory(filters) {
  const db = getDb();
  const f = filters || {};
  const range = f.all ? { from: '', to: '' } : optionalRange(f.from, f.to);
  const where = [];
  const params = {};
  if (range.from) { where.push('mi.issue_date >= @from'); params.from = range.from; }
  if (range.to) { where.push('mi.issue_date <= @to'); params.to = range.to; }
  if (f.departmentId) { where.push('mi.department_id = @departmentId'); params.departmentId = String(f.departmentId).trim(); }
  if (f.indentNo) { where.push('LOWER(mi.indent_no) = LOWER(@indentNo)'); params.indentNo = String(f.indentNo).trim(); }
  if (f.issueId) { where.push('mi.issue_id = @issueId'); params.issueId = String(f.issueId).trim(); }
  if (f.search) {
    where.push(`(LOWER(mi.indent_no) LIKE @search OR LOWER(mi.received_by) LIKE @search
      OR LOWER(mi.remarks) LIKE @search OR LOWER(d.department_name) LIKE @search
      OR LOWER(ii.edp_no) LIKE @search OR LOWER(COALESCE(i.item_name, '')) LIKE @search)`);
    params.search = like(f.search);
  }
  const sql = `SELECT mi.*, d.department_name, ii.issue_item_id, ii.edp_no, ii.available_qty_before, ii.issued_qty,
      ii.balance_qty_after, i.item_name, i.category, i.unit
    FROM material_issues mi
    JOIN material_issue_items ii ON ii.issue_id = mi.issue_id
    LEFT JOIN departments d ON d.department_id = mi.department_id
    LEFT JOIN items i ON i.edp_no = ii.edp_no COLLATE NOCASE
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY mi.issue_date DESC, mi.created_at DESC, ii.issue_item_id`;
  return db.prepare(sql).all(params).map(mapHistory);
}

function consolidateIssues(rawItems, db) {
  const order = [];
  const map = new Map();
  (Array.isArray(rawItems) ? rawItems : []).forEach((raw) => {
    const item = raw || {};
    const requestedEdp = text(item.edpNo, 'EDP number', { required: true, max: 80 });
    const master = db.prepare('SELECT * FROM items WHERE edp_no = ? COLLATE NOCASE').get(requestedEdp);
    if (!master) fail(400, 'VALIDATION', 'Item ' + requestedEdp + ' does not exist.');
    if (Number(master.active) !== 1) fail(400, 'VALIDATION', 'Item ' + requestedEdp + ' is inactive.');
    const issuedQty = number(item.issuedQty, 'Issued quantity', { required: true, positive: true });
    const key = master.edp_no.toLowerCase();
    if (!map.has(key)) {
      map.set(key, { edpNo: master.edp_no, issuedQty: 0 });
      order.push(map.get(key));
    }
    map.get(key).issuedQty = round3(map.get(key).issuedQty + issuedQty);
  });
  if (!order.length) fail(400, 'VALIDATION', 'Add at least one issued item.');
  order.forEach((line) => {
    const availableRow = stock.availableForEdp(db, line.edpNo);
    const available = round3(availableRow ? availableRow.available : 0);
    line.availableQtyBefore = available;
    if (line.issuedQty > available) {
      fail(400, 'VALIDATION', 'Insufficient stock for ' + line.edpNo + ': requested ' + line.issuedQty + ', available ' + available + '.');
    }
    line.balanceQtyAfter = round3(available - line.issuedQty);
  });
  return order;
}

function saveMaterialIssue(payload, actor) {
  const db = getDb();
  const p = payload || {};
  const submissionId = text(p.submissionId, 'Submission id', { max: 120 }) ||
    'mi_' + crypto.randomBytes(16).toString('hex');
  const duplicate = db.prepare('SELECT * FROM submissions WHERE module = ? AND submission_id = ?')
    .get('material_issue', submissionId);
  if (duplicate) {
    return { duplicateSubmission: true, issueId: duplicate.record_id };
  }
  const issueDate = date(p.issueDate, 'Issue date', { required: true });
  const indentNo = text(p.indentNo, 'Indent number', { required: true, max: 120 });
  const departmentId = text(p.departmentId, 'Department', { required: true, max: 80 });
  const receivedBy = text(p.receivedBy, 'Received by', { required: true, max: 120 });
  const remarks = text(p.remarks, 'Remarks', { max: 1000 });
  if (!db.prepare('SELECT 1 FROM departments WHERE department_id = ? AND active = 1').get(departmentId)) {
    fail(400, 'VALIDATION', 'Selected department does not exist or is inactive.');
  }
  if (db.prepare('SELECT 1 FROM material_issues WHERE indent_no = ? COLLATE NOCASE').get(indentNo)) {
    fail(409, 'DUPLICATE', 'Indent number ' + indentNo + ' is already recorded.');
  }
  let lines;
  const issueId = id('issue');
  const stamp = new Date().toISOString();
  try {
    db.transaction(() => {
      // Hold the write lock while checking the current balance and recording the issue.
      lines = consolidateIssues(p.items, db);
      db.prepare(`INSERT INTO material_issues
        (issue_id, indent_no, issue_date, department_id, received_by, remarks, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(issueId, indentNo, issueDate, departmentId, receivedBy, remarks, actor.name || actor.email, stamp, stamp);
      const insertLine = db.prepare(`INSERT INTO material_issue_items
        (issue_item_id, issue_id, edp_no, available_qty_before, issued_qty, balance_qty_after)
        VALUES (?, ?, ?, ?, ?, ?)`);
      lines.forEach((line) => insertLine.run(id('mii'), issueId, line.edpNo,
        line.availableQtyBefore, line.issuedQty, line.balanceQtyAfter));
      db.prepare(`INSERT INTO submissions (module, submission_id, record_id, user_email, created_at)
        VALUES (?, ?, ?, ?, ?)`).run('material_issue', submissionId, issueId, actor.email, stamp);
      stock.recalculateStockInternal(db);
      audit(db, { userEmail: actor.email, action: 'MATERIAL_ISSUE', module: 'Material Issue',
        recordId: issueId, newValue: { submissionId, issueDate, indentNo, departmentId, receivedBy, lines } });
    }).immediate();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) {
      fail(409, 'DUPLICATE', 'Indent number ' + indentNo + ' is already recorded.');
    }
    throw error;
  }
  return { issueId, indentNo, issueDate: displayDate(issueDate), lines: lines.length };
}

module.exports = { getMaterialIssueHistory, saveMaterialIssue };
