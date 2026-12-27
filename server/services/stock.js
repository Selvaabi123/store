'use strict';

const { getDb, id, audit } = require('../db');
const { displayDate, nowStamp } = require('../utils/dates');
const { like } = require('../utils/validate');

function round3(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 1000) / 1000;
}

function condition(available, alertQty, alertEnabled) {
  const stock = round3(available);
  if (stock <= 0) return 'Out of Stock';
  if (Number(alertEnabled) === 1 && round3(alertQty) > 0 && stock <= round3(alertQty)) return 'Low Stock';
  return 'Sufficient Stock';
}

function recalculateStockInternal(instance) {
  const db = instance || getDb();
  db.transaction(() => {
    db.prepare('DELETE FROM stock_balance').run();
    const insert = db.prepare(`INSERT INTO stock_balance
      (edp_no, opening_stock, total_received, total_issued, available_stock, last_received_date, last_issued_date, updated_at)
      VALUES (@edp_no, @opening_stock, @total_received, @total_issued, @available_stock, @last_received_date, @last_issued_date, @updated_at)`);
    const received = db.prepare(`SELECT ri.edp_no AS edp_no,
        COALESCE(SUM(ri.received_qty), 0) AS qty, COALESCE(MAX(rh.received_date), '') AS last_date
      FROM material_received_items ri JOIN material_received rh ON rh.receipt_id = ri.receipt_id
      GROUP BY ri.edp_no`).all();
    const issued = db.prepare(`SELECT ii.edp_no AS edp_no,
        COALESCE(SUM(ii.issued_qty), 0) AS qty, COALESCE(MAX(mi.issue_date), '') AS last_date
      FROM material_issue_items ii JOIN material_issues mi ON mi.issue_id = ii.issue_id
      GROUP BY ii.edp_no`).all();
    const receivedMap = new Map(received.map((row) => [row.edp_no.toLowerCase(), row]));
    const issuedMap = new Map(issued.map((row) => [row.edp_no.toLowerCase(), row]));
    const stamp = nowStamp();
    const items = db.prepare('SELECT item_id, edp_no, opening_stock FROM items').all();
    items.forEach((item) => {
      const key = item.edp_no.toLowerCase();
      const receivedRow = receivedMap.get(key) || { qty: 0, last_date: '' };
      const issuedRow = issuedMap.get(key) || { qty: 0, last_date: '' };
      const opening = round3(item.opening_stock);
      const totalReceived = round3(receivedRow.qty);
      const totalIssued = round3(issuedRow.qty);
      insert.run({
        edp_no: item.edp_no,
        opening_stock: opening,
        total_received: totalReceived,
        total_issued: totalIssued,
        available_stock: round3(opening + totalReceived - totalIssued),
        last_received_date: receivedRow.last_date || '',
        last_issued_date: issuedRow.last_date || '',
        updated_at: stamp
      });
    });
    syncAlertsInternal(db, stamp);
  })();
}

function syncAlertsInternal(db, stamp) {
  const rows = db.prepare(`SELECT i.edp_no, i.alert_qty, i.alert_enabled,
      COALESCE(sb.available_stock, i.opening_stock) AS available
    FROM items i LEFT JOIN stock_balance sb ON sb.edp_no = i.edp_no WHERE i.active = 1`).all();
  const needed = new Map();
  rows.forEach((row) => {
    const cond = condition(row.available, row.alert_qty, row.alert_enabled);
    if (cond === 'Low Stock' || cond === 'Out of Stock') {
      needed.set(row.edp_no.toLowerCase(), { edp: row.edp_no, qty: round3(row.alert_qty), condition: cond });
    }
  });

  const active = db.prepare("SELECT * FROM stock_alerts WHERE resolved_at = ''").all();
  active.forEach((alert) => {
    const requirement = needed.get(String(alert.edp_no).toLowerCase());
    if (!requirement) {
      db.prepare('UPDATE stock_alerts SET resolved_at = ? WHERE alert_id = ?').run(stamp, alert.alert_id);
      return;
    }
    if (round3(alert.alert_qty) !== requirement.qty) {
      db.prepare('UPDATE stock_alerts SET alert_qty = ? WHERE alert_id = ?').run(requirement.qty, alert.alert_id);
    }
    needed.delete(String(alert.edp_no).toLowerCase());
  });
  const insertAlert = db.prepare(`INSERT INTO stock_alerts
    (alert_id, edp_no, alert_qty, alert_triggered_at, purchase_indent_item_id, resolved_at)
    VALUES (?, ?, ?, ?, NULL, '')`);
  needed.forEach((value) => {
    insertAlert.run(id('alert'), value.edp, value.qty, stamp);
  });
}

function stockSql(filters) {
  const f = filters || {};
  const where = [];
  const params = {};
  if (f.search) { where.push('LOWER(s.item_name) LIKE @search OR LOWER(s.edp_no) LIKE @search OR LOWER(s.category) LIKE @search'); params.search = like(f.search); }
  if (f.category) { where.push('LOWER(s.category) = LOWER(@category)'); params.category = String(f.category).trim(); }
  if (f.unit) { where.push('LOWER(s.unit) = LOWER(@unit)'); params.unit = String(f.unit).trim(); }
  if (f.active === true || f.active === 'true') where.push('s.active = 1');
  if (f.active === false || f.active === 'false') where.push('s.active = 0');
  if (f.condition) { where.push('s.stock_condition = @condition'); params.condition = String(f.condition).trim(); }
  const clause = where.length ? 'WHERE ' + where.map((w) => (w.includes(' OR ') ? '(' + w + ')' : w)).join(' AND ') : '';
  return { clause, params };
}

const STOCK_CTE = `WITH computed AS (
  SELECT i.item_id, i.edp_no, i.item_name, i.category, i.unit, i.alert_qty, i.alert_enabled, i.active,
    i.created_at, i.updated_at,
    COALESCE(sb.opening_stock, i.opening_stock) AS opening_stock,
    COALESCE(sb.total_received, 0) AS total_received,
    COALESCE(sb.total_issued, 0) AS total_issued,
    COALESCE(sb.available_stock, i.opening_stock) AS available_stock,
    COALESCE(sb.last_received_date, '') AS last_received_date,
    COALESCE(sb.last_issued_date, '') AS last_issued_date,
    CASE WHEN COALESCE(sb.available_stock, i.opening_stock) <= 0 THEN 'Out of Stock'
      WHEN i.alert_enabled = 1 AND i.alert_qty > 0 AND COALESCE(sb.available_stock, i.opening_stock) <= i.alert_qty THEN 'Low Stock'
      ELSE 'Sufficient Stock' END AS stock_condition
  FROM items i LEFT JOIN stock_balance sb ON sb.edp_no = i.edp_no
), filtered AS (SELECT * FROM computed s`;

function mapStock(row) {
  return {
    Item_ID: row.item_id,
    EDP_No: row.edp_no,
    Item_Name: row.item_name,
    Category: row.category,
    Unit: row.unit,
    Opening_Stock: round3(row.opening_stock),
    Total_Received: round3(row.total_received),
    Total_Issued: round3(row.total_issued),
    Available_Stock: round3(row.available_stock),
    Alert_Qty: round3(row.alert_qty),
    Alert_Enabled: Number(row.alert_enabled) === 1,
    Active: Number(row.active) === 1,
    Stock_Condition: row.stock_condition,
    Last_Received_Date: displayDate(row.last_received_date),
    Last_Issued_Date: displayDate(row.last_issued_date),
    Created_At: row.created_at,
    Updated_At: row.updated_at
  };
}

function getStockRows(filters, options, _db) {
  const db = _db || getDb();
  const { clause, params } = stockSql(filters);
  const sql = STOCK_CTE + ' ' + clause + ') SELECT * FROM filtered ORDER BY item_name COLLATE NOCASE';
  let rows = db.prepare(sql).all(params).map(mapStock);
  const opts = options || {};
  const total = rows.length;
  if (opts.offset || opts.limit) rows = rows.slice(opts.offset || 0, (opts.offset || 0) + (opts.limit || total));
  return { rows, total };
}

function getStockBalance(filters) {
  const result = getStockRows(filters);
  const summary = { items: result.rows.length, sufficient: 0, low: 0, out: 0 };
  result.rows.forEach((row) => {
    if (row.Stock_Condition === 'Out of Stock') summary.out += 1;
    else if (row.Stock_Condition === 'Low Stock') summary.low += 1;
    else summary.sufficient += 1;
  });
  return { rows: result.rows, summary };
}

function availableForEdp(db, edpNo) {
  const row = db.prepare(`SELECT COALESCE(sb.available_stock, i.opening_stock) AS available,
      i.item_name, i.active, i.unit
    FROM items i LEFT JOIN stock_balance sb ON sb.edp_no = i.edp_no
    WHERE i.edp_no = ? COLLATE NOCASE`).get(edpNo);
  return row || null;
}

function getItemTransactionHistory(edpNo, from, to) {
  const db = getDb();
  const item = db.prepare('SELECT * FROM items WHERE edp_no = ? COLLATE NOCASE').get(edpNo);
  if (!item) return null;
  const received = db.prepare(`SELECT rh.received_date AS date, rh.receipt_id AS ref, rh.po_no AS secondary,
      s.supplier_name AS party, ri.received_qty AS qty, rh.created_at AS stamp
    FROM material_received_items ri
    JOIN material_received rh ON rh.receipt_id = ri.receipt_id
    LEFT JOIN suppliers s ON s.supplier_id = rh.supplier_id
    WHERE ri.edp_no = ? COLLATE NOCASE`).all(edpNo);
  const issued = db.prepare(`SELECT mi.issue_date AS date, mi.indent_no AS ref, d.department_name AS secondary,
      mi.received_by AS party, ii.issued_qty AS qty, mi.created_at AS stamp
    FROM material_issue_items ii
    JOIN material_issues mi ON mi.issue_id = ii.issue_id
    LEFT JOIN departments d ON d.department_id = mi.department_id
    WHERE ii.edp_no = ? COLLATE NOCASE`).all(edpNo);
  const entries = [];
  received.forEach((row) => entries.push({
    date: row.date, type: 'Material Received', ref: row.ref, secondary: row.secondary || '',
    party: row.party || '', received: round3(row.qty), issued: 0, stamp: row.stamp || ''
  }));
  issued.forEach((row) => entries.push({
    date: row.date, type: 'Material Issue', ref: row.ref, secondary: row.secondary || '',
    party: row.party || '', received: 0, issued: round3(row.qty), stamp: row.stamp || ''
  }));
  entries.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.stamp).localeCompare(String(b.stamp)) || a.ref.localeCompare(b.ref));

  const openingStock = round3(item.opening_stock);
  let running = openingStock;
  const before = entries.filter((entry) => from && entry.date < from);
  before.forEach((entry) => { running = round3(running + entry.received - entry.issued); });
  const openingBalance = running;
  const rows = [];
  entries.filter((entry) => (!from || entry.date >= from) && (!to || entry.date <= to)).forEach((entry) => {
    running = round3(running + entry.received - entry.issued);
    rows.push({
      Date: displayDate(entry.date),
      Type: entry.type,
      Reference: entry.ref,
      Secondary: entry.secondary,
      Party: entry.party,
      Received_Qty: entry.received || undefined,
      Issued_Qty: entry.issued || undefined,
      Running_Balance: running
    });
  });
  return {
    EDP_No: item.edp_no,
    Item_Name: item.item_name,
    Category: item.category,
    Unit: item.unit,
    Opening_Stock: openingStock,
    Opening_Balance: openingBalance,
    Closing_Balance: rows.length ? rows[rows.length - 1].Running_Balance : openingBalance,
    Rows: rows
  };
}

function dataQualityReport(userEmail) {
  const db = getDb();
  const issues = [];
  const orphanReceipts = db.prepare(`SELECT COUNT(*) AS count FROM material_received_items ri
    LEFT JOIN items i ON i.edp_no = ri.edp_no COLLATE NOCASE WHERE i.item_id IS NULL`).get().count;
  const orphanIssues = db.prepare(`SELECT COUNT(*) AS count FROM material_issue_items ii
    LEFT JOIN items i ON i.edp_no = ii.edp_no COLLATE NOCASE WHERE i.item_id IS NULL`).get().count;
  const negativeStock = db.prepare('SELECT COUNT(*) AS count FROM stock_balance WHERE available_stock < 0').get().count;
  const duplicateInvoices = db.prepare(`SELECT COUNT(*) AS count FROM (
    SELECT supplier_id, LOWER(invoice_no) AS invoice FROM material_received
    WHERE invoice_no <> '' GROUP BY supplier_id, LOWER(invoice_no) HAVING COUNT(*) > 1)`).get().count;
  const inactiveIssues = db.prepare(`SELECT COUNT(*) AS count FROM material_issue_items ii
    JOIN items i ON i.edp_no = ii.edp_no COLLATE NOCASE WHERE i.active = 0`).get().count;
  const add = (severity, type, detail, record) => issues.push({ severity, type, detail, record });
  if (orphanReceipts) add('Critical', 'Orphan receipt lines', String(orphanReceipts) + ' receipt lines reference missing items.', 'material_received_items');
  if (orphanIssues) add('Critical', 'Orphan issue lines', String(orphanIssues) + ' issue lines reference missing items.', 'material_issue_items');
  if (negativeStock) add('High', 'Negative stock', String(negativeStock) + ' items have negative available stock.', 'stock_balance');
  if (duplicateInvoices) add('High', 'Duplicate invoices', String(duplicateInvoices) + ' supplier/invoice pairs occur more than once.', 'material_received');
  if (inactiveIssues) add('Medium', 'Inactive items in issues', String(inactiveIssues) + ' issue lines reference inactive items.', 'material_issue_items');
  audit(db, { userEmail, action: 'DATA_QUALITY', module: 'Database', recordId: '', newValue: { issues: issues.length } });
  return { checkedAt: nowStamp(), issues, summary: issues.length ? issues.length + ' issue(s) found.' : 'No data quality issues detected.' };
}

module.exports = {
  round3, condition, recalculateStockInternal, getStockRows, getStockBalance,
  availableForEdp, getItemTransactionHistory, dataQualityReport, STOCK_CTE
};
