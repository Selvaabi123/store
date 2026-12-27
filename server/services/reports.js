'use strict';

const { getDb, audit } = require('../db');
const { text, fail, like } = require('../utils/validate');
const { displayDate, normalizeDate, optionalRange, formatTimestamp } = require('../utils/dates');
const stock = require('./stock');
const receipts = require('./receipts');
const issues = require('./issues');

function round3(value) {
  return stock.round3(value);
}

function getDepartmentWiseReport(filters) {
  const db = getDb();
  const range = optionalRange(filters && filters.from, filters && filters.to);
  const f = filters || {};
  const where = [];
  const params = {};
  if (range.from) { where.push('mi.issue_date >= @from'); params.from = range.from; }
  if (range.to) { where.push('mi.issue_date <= @to'); params.to = range.to; }
  if (f.departmentId) { where.push('mi.department_id = @departmentId'); params.departmentId = String(f.departmentId).trim(); }
  if (f.itemName) { where.push('(LOWER(i.item_name) LIKE @itemName OR LOWER(ii.edp_no) LIKE @itemName)'); params.itemName = like(f.itemName); }
  const clause = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const detailed = db.prepare(`SELECT mi.issue_date, mi.indent_no, mi.received_by, mi.remarks,
      d.department_name, ii.edp_no, ii.issued_qty, ii.available_qty_before,
      i.item_name, i.category, i.unit
    FROM material_issues mi
    JOIN material_issue_items ii ON ii.issue_id = mi.issue_id
    LEFT JOIN departments d ON d.department_id = mi.department_id
    LEFT JOIN items i ON i.edp_no = ii.edp_no COLLATE NOCASE
    ${clause}
    ORDER BY mi.issue_date DESC, mi.created_at DESC`).all(params).map((row) => ({
    Indent_Issue_Date: displayDate(row.issue_date),
    Indent_No: row.indent_no,
    Department_Name: row.department_name || '',
    EDP_No: row.edp_no,
    Item_Name: row.item_name || row.edp_no,
    Category: row.category || '',
    Unit: row.unit || '',
    Available_Qty_Before: round3(row.available_qty_before),
    Issued_Qty: round3(row.issued_qty),
    Received_By: row.received_by || '',
    Remarks: row.remarks || ''
  }));
  const grouped = new Map();
  detailed.forEach((row) => {
    const key = [row.Department_Name, row.EDP_No].join('|').toLowerCase();
    if (!grouped.has(key)) {
      grouped.set(key, {
        Department_Name: row.Department_Name,
        EDP_No: row.EDP_No,
        Item_Name: row.Item_Name,
        Category: row.Category,
        Unit: row.Unit,
        Total_Issued: 0,
        Indent_Count: 0,
        First_Issue_Date: row.Indent_Issue_Date,
        Last_Issue_Date: row.Indent_Issue_Date
      });
    }
    const summary = grouped.get(key);
    summary.Total_Issued = round3(summary.Total_Issued + row.Issued_Qty);
    summary.Indent_Count += 1;
    if (normalizeDate(row.Indent_Issue_Date) < normalizeDate(summary.First_Issue_Date)) summary.First_Issue_Date = row.Indent_Issue_Date;
    if (normalizeDate(row.Indent_Issue_Date) > normalizeDate(summary.Last_Issue_Date)) summary.Last_Issue_Date = row.Indent_Issue_Date;
  });
  return { summary: Array.from(grouped.values()), detailed };
}

function getPOWiseReceivedReport(filters) {
  const db = getDb();
  const range = optionalRange(filters && filters.from, filters && filters.to);
  const f = filters || {};
  const rows = receipts.getMaterialReceivedHistory({ ...f, search: f.itemName || f.search, all: true }).filter((row) => {
    const iso = row.Received_Date_ISO || '';
    if (range.from && iso < range.from) return false;
    if (range.to && iso > range.to) return false;
    return true;
  });
  const grouped = new Map();
  rows.forEach((row) => {
    const key = [row.PO_No, row.EDP_No].join('|').toLowerCase();
    if (!grouped.has(key)) {
      grouped.set(key, {
        PO_No: row.PO_No,
        EDP_No: row.EDP_No,
        Item_Name: row.Item_Name,
        Category: row.Category,
        Unit: row.Unit,
        Total_Received: 0,
        Invoice_Count: 0,
        First_Received_Date: row.Received_Date,
        Last_Received_Date: row.Received_Date,
        Suppliers: '',
        Purchase_Indents: ''
      });
    }
    const summary = grouped.get(key);
    summary.Total_Received = round3(summary.Total_Received + row.Received_Qty);
    if (row.Invoice_No) summary.Invoice_Count += 1;
    if (normalizeDate(row.Received_Date) < normalizeDate(summary.First_Received_Date)) summary.First_Received_Date = row.Received_Date;
    if (normalizeDate(row.Received_Date) > normalizeDate(summary.Last_Received_Date)) summary.Last_Received_Date = row.Received_Date;
    if (row.Purchase_Indent_No) {
      const indents = summary.Purchase_Indents ? summary.Purchase_Indents.split(', ') : [];
      if (!indents.includes(row.Purchase_Indent_No)) indents.push(row.Purchase_Indent_No);
      summary.Purchase_Indents = indents.join(', ');
    }
    if (row.Supplier_Name && !summary.Suppliers.includes(row.Supplier_Name)) {
      summary.Suppliers = summary.Suppliers ? summary.Suppliers + ', ' + row.Supplier_Name : row.Supplier_Name;
    }
  });
  return Array.from(grouped.values());
}

function getPurchaseIndentReport(filters) {
  const purchases = require('./purchases');
  return purchases.getPurchaseIndents(filters);
}

function getMaterialReceivedReport(filters) {
  return receipts.getMaterialReceivedHistory(filters);
}

function getMaterialIssueReport(filters) {
  return issues.getMaterialIssueHistory(filters);
}

function getItemLedgerReport(edpNo, from, to) {
  return stock.getItemTransactionHistory(edpNo, from, to);
}

function getStockBalanceReport(filters) {
  return stock.getStockBalance(filters);
}

function csvValue(value) {
  return '"' + String(value == null ? '' : value).replace(/"/g, '""') + '"';
}

function exportReport(payload, actor) {
  const p = payload || {};
  const headers = Array.isArray(p.headers) && p.headers.length ? p.headers.map((header) => text(header, 'Header', { max: 200 })) : [];
  const rows = Array.isArray(p.rows) ? p.rows : [];
  const rawName = text(p.filename, 'Filename', { max: 180 }) || 'SRM_Report.csv';
  const filename = /\.csv$/i.test(rawName) ? rawName : rawName + '.csv';
  const safeFilename = filename.replace(/[^A-Za-z0-9._-]+/g, '_');
  const lines = [headers.map(csvValue).join(',')];
  rows.forEach((row) => lines.push(headers.map((header) => csvValue(row && row[header])).join(',')));
  const content = '\uFEFF' + lines.join('\r\n');
  audit(getDb(), { userEmail: actor.email, action: 'REPORT_EXPORTED', module: 'Reports',
    recordId: safeFilename, newValue: { rows: rows.length, headers } });
  return { filename: safeFilename, content, rows: rows.length, generatedAt: formatTimestamp(new Date().toISOString()) };
}

module.exports = {
  getDepartmentWiseReport,
  getPOWiseReceivedReport,
  getPurchaseIndentReport,
  getMaterialReceivedReport,
  getMaterialIssueReport,
  getItemLedgerReport,
  getStockBalanceReport,
  exportReport
};
