'use strict';

const { getDb, id, audit } = require('../db');
const { text, number, boolean, date, fail, like } = require('../utils/validate');
const { nowStamp, displayDate, optionalRange } = require('../utils/dates');
const stock = require('./stock');
const itemsService = require('./items');

function summaryRow(row) {
  return {
    Purchase_Indent_ID: row.indent_id,
    Purchase_Indent_No: row.indent_no,
    Purchase_Indent_Date: displayDate(row.indent_date),
    Remarks: row.remarks,
    Created_By: row.created_by,
    Created_At: row.created_at,
    Updated_At: row.updated_at,
    Item_Count: Number(row.item_count || 0),
    Received_Lines: Number(row.received_lines || 0),
    Requested_Qty: stock.round3(row.requested_qty || 0),
    Received_Qty: stock.round3(row.received_qty || 0),
    Has_Received: Number(row.received_lines || 0) > 0
  };
}

function getPurchaseIndents(filters) {
  const db = getDb();
  const f = filters || {};
  const range = f.all ? { from: '', to: '' } : optionalRange(f.from, f.to);
  const where = [];
  const params = {};
  if (range.from) { where.push('h.indent_date >= @from'); params.from = range.from; }
  if (range.to) { where.push('h.indent_date <= @to'); params.to = range.to; }
  if (f.search) {
    where.push(`(LOWER(h.indent_no) LIKE @search OR LOWER(h.remarks) LIKE @search OR LOWER(h.created_by) LIKE @search
      OR EXISTS (SELECT 1 FROM purchase_indent_items pii JOIN items i ON i.edp_no = pii.edp_no COLLATE NOCASE
        WHERE pii.indent_id = h.indent_id AND (LOWER(i.edp_no) LIKE @search OR LOWER(i.item_name) LIKE @search)))`);
    params.search = like(f.search);
  }
  if (f.edpNo) {
    where.push('EXISTS (SELECT 1 FROM purchase_indent_items pii WHERE pii.indent_id = h.indent_id AND pii.edp_no = @edpNo COLLATE NOCASE)');
    params.edpNo = String(f.edpNo).trim();
  }
  const sql = `SELECT h.*, COUNT(pii.indent_item_id) AS item_count,
      COALESCE(SUM(CASE WHEN recv.qty > 0 THEN 1 ELSE 0 END), 0) AS received_lines,
      COALESCE(SUM(pii.requested_qty), 0) AS requested_qty,
      COALESCE(SUM(recv.qty), 0) AS received_qty
    FROM purchase_indents h
    LEFT JOIN purchase_indent_items pii ON pii.indent_id = h.indent_id
    LEFT JOIN (SELECT indent_item_id, SUM(received_qty) AS qty FROM material_received_items
      WHERE indent_item_id IS NOT NULL AND indent_item_id <> '' GROUP BY indent_item_id) recv
      ON recv.indent_item_id = pii.indent_item_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    GROUP BY h.indent_id ORDER BY h.indent_date DESC, h.created_at DESC`;
  const rows = db.prepare(sql).all(params);
  return rows.map(summaryRow).filter((row) => {
    if (f.status === 'Pending') return row.Received_Qty <= 0;
    if (f.status === 'Partial') return row.Received_Qty > 0 && row.Received_Qty < row.Requested_Qty;
    if (f.status === 'Received') return row.Requested_Qty > 0 && row.Received_Qty >= row.Requested_Qty;
    return true;
  });
}

function getPurchaseIndentDetails(idOrNo) {
  const db = getDb();
  const indent = db.prepare('SELECT * FROM purchase_indents WHERE indent_id = ? OR indent_no = ? COLLATE NOCASE')
    .get(String(idOrNo || ''), String(idOrNo || ''));
  if (!indent) return { Purchase_Indent_ID: '', Purchase_Indent_No: '', Purchase_Indent_Date: '', Remarks: '', Created_By: '', Items: [], Alert_Links: [], Item_Count: 0 };
  const lines = db.prepare(`SELECT pii.*, i.item_name, i.category, i.unit,
      COALESCE(sb.available_stock, i.opening_stock) AS available_stock,
      COALESCE(recv.qty, 0) AS received_qty
    FROM purchase_indent_items pii
    JOIN items i ON i.edp_no = pii.edp_no COLLATE NOCASE
    LEFT JOIN stock_balance sb ON sb.edp_no = i.edp_no
    LEFT JOIN (SELECT indent_item_id, SUM(received_qty) AS qty FROM material_received_items
      WHERE indent_item_id IS NOT NULL AND indent_item_id <> '' GROUP BY indent_item_id) recv
      ON recv.indent_item_id = pii.indent_item_id
    WHERE pii.indent_id = ? ORDER BY i.item_name COLLATE NOCASE`).all(indent.indent_id);
  const invoiceStmt = db.prepare(`SELECT rh.invoice_no, rh.po_no, rh.received_date, ri.received_qty
    FROM material_received_items ri JOIN material_received rh ON rh.receipt_id = ri.receipt_id
    WHERE ri.indent_item_id = ? ORDER BY rh.received_date`);
  const items = lines.map((line) => ({
    Purchase_Indent_Item_ID: line.indent_item_id,
    EDP_No: line.edp_no,
    Item_Name: line.item_name,
    Category: line.category,
    Unit: line.unit,
    Requested_Qty: stock.round3(line.requested_qty),
    Stock_At_Request: stock.round3(line.stock_at_request),
    Available_Stock: stock.round3(line.available_stock),
    Received_Qty: stock.round3(line.received_qty),
    Remarks: line.remarks,
    Invoices: invoiceStmt.all(line.indent_item_id).map((invoice) => ({
      invoiceNo: invoice.invoice_no,
      poNo: invoice.po_no,
      date: displayDate(invoice.received_date),
      qty: stock.round3(invoice.received_qty)
    }))
  }));
  const links = db.prepare(`SELECT l.*, a.edp_no FROM alert_pi_links l
    LEFT JOIN stock_alerts a ON a.alert_id = l.alert_id
    WHERE l.indent_id = ? ORDER BY l.linked_at`).all(indent.indent_id).map((link) => ({
    Link_ID: link.link_id,
    Alert_ID: link.alert_id,
    EDP_No: link.edp_no || '',
    Purchase_Indent_No: link.indent_no,
    Purchase_Indent_Date: displayDate(link.indent_date),
    Requested_Qty: stock.round3(link.requested_qty),
    Linked_At: link.linked_at
  }));
  return {
    ...summaryRow({
      indent_id: indent.indent_id, indent_no: indent.indent_no, indent_date: indent.indent_date,
      remarks: indent.remarks, created_by: indent.created_by, created_at: indent.created_at,
      updated_at: indent.updated_at, item_count: items.length, received_lines: items.filter((item) => item.Received_Qty > 0).length,
      requested_qty: items.reduce((sum, item) => sum + item.Requested_Qty, 0),
      received_qty: items.reduce((sum, item) => sum + item.Received_Qty, 0)
    }),
    Items: items,
    Alert_Links: links
  };
}

function consolidate(rawItems, db) {
  const order = [];
  const map = new Map();
  (rawItems || []).forEach((raw) => {
    const item = raw || {};
    const edp = text(item.edpNo, 'EDP number', { required: true, max: 80 });
    const key = edp.toLowerCase();
    const master = db.prepare('SELECT * FROM items WHERE edp_no = ? COLLATE NOCASE').get(edp);
    if (!master) fail(400, 'VALIDATION', 'Item ' + edp + ' does not exist.');
    if (Number(master.active) !== 1) fail(400, 'VALIDATION', 'Item ' + edp + ' is inactive.');
    const available = stock.availableForEdp(db, master.edp_no);
    const requestedQty = number(item.requestedQty, 'Requested quantity', { required: true, positive: true });
    if (!map.has(key)) {
      const line = { edpNo: master.edp_no, itemName: master.item_name, requestedQty: 0,
        stockAtRequest: stock.round3(available ? available.available : master.opening_stock), remarks: '' };
      map.set(key, line);
      order.push(line);
    }
    const line = map.get(key);
    line.requestedQty = stock.round3(line.requestedQty + requestedQty);
    if (item.remarks) line.remarks = text(item.remarks, 'Remarks', { max: 500 });
  });
  if (!order.length) fail(400, 'VALIDATION', 'Add at least one item to the purchase indent.');
  return order;
}

function activeAlertWarnings(db, lines) {
  const warnings = [];
  lines.forEach((line) => {
    const alert = db.prepare("SELECT * FROM stock_alerts WHERE edp_no = ? COLLATE NOCASE AND resolved_at = '' ORDER BY alert_triggered_at DESC LIMIT 1").get(line.edpNo);
    if (!alert) return;
    const existing = db.prepare('SELECT * FROM alert_pi_links WHERE alert_id = ? ORDER BY linked_at').all(alert.alert_id);
    if (!existing.length) return;
    warnings.push({
      edpNo: line.edpNo,
      EDP_No: line.edpNo,
      itemName: line.itemName,
      Item_Name: line.itemName,
      alertId: alert.alert_id,
      existingLinks: existing.map((link) => ({
        Purchase_Indent_No: link.indent_no,
        Purchase_Indent_Date: displayDate(link.indent_date),
        Requested_Qty: stock.round3(link.requested_qty)
      }))
    });
  });
  return warnings;
}

function linkAlerts(db, indentId, indentNo, indentDate, lines, actor) {
  db.prepare('DELETE FROM alert_pi_links WHERE indent_id = ?').run(indentId);
  const insert = db.prepare(`INSERT INTO alert_pi_links
    (link_id, alert_id, indent_id, indent_no, indent_date, requested_qty, linked_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  lines.forEach((line) => {
    const alert = db.prepare("SELECT * FROM stock_alerts WHERE edp_no = ? COLLATE NOCASE AND resolved_at = '' ORDER BY alert_triggered_at DESC LIMIT 1").get(line.edpNo);
    if (alert) insert.run(id('link'), alert.alert_id, indentId, indentNo, indentDate, line.requestedQty, nowStamp());
  });
  audit(db, { userEmail: actor.email, action: 'ALERT_LINKS_SYNCED', module: 'Purchase Indent', recordId: indentId, newValue: { lines: lines.length } });
}

function createPurchaseIndent(payload, actor) {
  const db = getDb();
  const p = payload || {};
  const indentDate = date(p.date, 'Purchase indent date', { required: true });
  const remarks = text(p.remarks, 'Remarks', { max: 1000 });
  const lines = consolidate(p.items, db);
  const warnings = activeAlertWarnings(db, lines);
  if (warnings.length && !boolean(p.confirmMultiple)) return { needsConfirmation: true, warnings };
  let indentNo = text(p.purchaseIndentNo, 'Purchase indent number', { max: 80 });
  if (indentNo && db.prepare('SELECT 1 FROM purchase_indents WHERE indent_no = ? COLLATE NOCASE').get(indentNo)) {
    fail(409, 'DUPLICATE', 'Purchase indent number ' + indentNo + ' already exists.');
  }
  if (!indentNo) indentNo = itemsService.nextNumbers().purchaseIndentNo;
  const indentId = id('pi');
  const stamp = nowStamp();
  db.transaction(() => {
    db.prepare(`INSERT INTO purchase_indents (indent_id, indent_no, indent_date, remarks, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(indentId, indentNo, indentDate, remarks, actor.name || actor.email, stamp, stamp);
    const insertLine = db.prepare(`INSERT INTO purchase_indent_items
      (indent_item_id, indent_id, edp_no, requested_qty, stock_at_request, remarks) VALUES (?, ?, ?, ?, ?, ?)`);
    lines.forEach((line) => insertLine.run(id('pii'), indentId, line.edpNo, line.requestedQty, line.stockAtRequest, line.remarks));
    linkAlerts(db, indentId, indentNo, indentDate, lines, actor);
    audit(db, { userEmail: actor.email, action: 'CREATE_PURCHASE_INDENT', module: 'Purchase Indent', recordId: indentId, newValue: { indentNo, lines } });
  })();
  return getPurchaseIndentDetails(indentId);
}

function updatePurchaseIndent(indentId, payload, actor) {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM purchase_indents WHERE indent_id = ?').get(indentId);
  if (!existing) fail(404, 'NOT_FOUND', 'Purchase indent not found.');
  const p = payload || {};
  const indentDate = date(p.date, 'Purchase indent date', { required: true });
  const remarks = text(p.remarks, 'Remarks', { max: 1000 });
  let indentNo = text(p.purchaseIndentNo, 'Purchase indent number', { max: 80 }) || existing.indent_no;
  if (db.prepare('SELECT 1 FROM purchase_indents WHERE indent_no = ? COLLATE NOCASE AND indent_id <> ?').get(indentNo, indentId)) {
    fail(409, 'DUPLICATE', 'Purchase indent number ' + indentNo + ' already exists.');
  }
  const existingLines = db.prepare(`SELECT pii.*, COALESCE(recv.qty, 0) AS received_qty FROM purchase_indent_items pii
    LEFT JOIN (SELECT indent_item_id, SUM(received_qty) AS qty FROM material_received_items
      WHERE indent_item_id IS NOT NULL AND indent_item_id <> '' GROUP BY indent_item_id) recv
      ON recv.indent_item_id = pii.indent_item_id WHERE pii.indent_id = ?`).all(indentId);
  const processed = new Set();
  const usedEdps = new Set();
  const finalLines = [];
  (Array.isArray(p.items) ? p.items : []).forEach((raw) => {
    const item = raw || {};
    const lineId = text(item.purchaseIndentItemId, 'Purchase indent item id', { max: 80 });
    const edpNo = text(item.edpNo, 'EDP number', { required: true, max: 80 });
    const requestedQty = number(item.requestedQty, 'Requested quantity', { required: true, positive: true });
    const previous = lineId ? existingLines.find((line) => line.indent_item_id === lineId) : null;
    if (lineId && !previous) fail(400, 'VALIDATION', 'Unknown purchase indent line.');
    if (lineId && processed.has(lineId)) fail(400, 'VALIDATION', 'A purchase indent line appears more than once.');
    if (lineId) processed.add(lineId);
    const key = edpNo.toLowerCase();
    if (usedEdps.has(key)) fail(400, 'VALIDATION', 'An item appears more than once on the purchase indent.');
    usedEdps.add(key);
    if (previous && Number(previous.received_qty) > 0 && previous.edp_no.toLowerCase() !== edpNo.toLowerCase()) {
      fail(409, 'LOCKED', 'A received line cannot change its item.');
    }
    const master = db.prepare('SELECT * FROM items WHERE edp_no = ? COLLATE NOCASE').get(edpNo);
    if (!master || (Number(master.active) !== 1 && !(previous && previous.edp_no.toLowerCase() === key))) {
      fail(400, 'VALIDATION', 'Item ' + edpNo + ' does not exist or is inactive.');
    }
    if (previous && requestedQty < stock.round3(previous.received_qty)) {
      fail(409, 'LOCKED', 'Requested quantity cannot be less than the quantity already received.');
    }
    finalLines.push({
      indent_item_id: previous ? previous.indent_item_id : id('pii'),
      edp_no: master.edp_no,
      requested_qty: requestedQty,
      stock_at_request: previous ? previous.stock_at_request : (stock.availableForEdp(db, master.edp_no) || { available: master.opening_stock }).available,
      remarks: text(item.remarks, 'Remarks', { max: 500 })
    });
  });
  if (!finalLines.length) fail(400, 'VALIDATION', 'Add at least one item to the purchase indent.');
  existingLines.forEach((line) => {
    if (Number(line.received_qty) > 0 && !processed.has(line.indent_item_id)) {
      fail(409, 'LOCKED', 'A line with receipts cannot be removed.');
    }
  });
  db.transaction(() => {
    db.prepare(`UPDATE purchase_indents SET indent_no = ?, indent_date = ?, remarks = ?, updated_at = ? WHERE indent_id = ?`)
      .run(indentNo, indentDate, remarks, nowStamp(), indentId);
    // Unreceived lines can be replaced or swapped without colliding with the unique EDP constraint.
    existingLines.filter((line) => Number(line.received_qty) === 0).forEach((line) => {
      db.prepare('DELETE FROM purchase_indent_items WHERE indent_item_id = ?').run(line.indent_item_id);
    });
    finalLines.forEach((line) => {
      db.prepare(`INSERT INTO purchase_indent_items (indent_item_id, indent_id, edp_no, requested_qty, stock_at_request, remarks)
        VALUES (@indent_item_id, @indent_id, @edp_no, @requested_qty, @stock_at_request, @remarks)
        ON CONFLICT(indent_item_id) DO UPDATE SET edp_no = excluded.edp_no, requested_qty = excluded.requested_qty,
          stock_at_request = excluded.stock_at_request, remarks = excluded.remarks`)
        .run({ ...line, indent_id: indentId });
    });
    existingLines.forEach((line) => {
      if (!finalLines.some((final) => final.indent_item_id === line.indent_item_id)) {
        db.prepare('DELETE FROM purchase_indent_items WHERE indent_item_id = ?').run(line.indent_item_id);
      }
    });
    linkAlerts(db, indentId, indentNo, indentDate, finalLines.map((line) => ({ edpNo: line.edp_no, requestedQty: line.requested_qty })), actor);
    audit(db, { userEmail: actor.email, action: 'UPDATE_PURCHASE_INDENT', module: 'Purchase Indent', recordId: indentId,
      oldValue: { indentNo: existing.indent_no, indentDate: displayDate(existing.indent_date) }, newValue: { indentNo, indentDate: displayDate(indentDate) } });
  })();
  return getPurchaseIndentDetails(indentId);
}

module.exports = { getPurchaseIndents, getPurchaseIndentDetails, createPurchaseIndent, updatePurchaseIndent };
