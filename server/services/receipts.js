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
    Receipt_ID: row.receipt_id,
    Receipt_Item_ID: row.receipt_item_id,
    Received_Date: displayDate(row.received_date),
    Received_Date_ISO: row.received_date,
    PO_No: row.po_no,
    Invoice_No: row.invoice_no,
    Supplier_ID: row.supplier_id,
    Supplier_Name: row.supplier_name || '',
    EDP_No: row.edp_no,
    Item_Name: row.item_name || row.edp_no,
    Category: row.category || '',
    Unit: row.unit || '',
    Received_Qty: round3(row.received_qty),
    Purchase_Indent_Item_ID: row.indent_item_id || '',
    Purchase_Indent_No: row.indent_no || '',
    Created_By: row.created_by || '',
    Remarks: row.remarks || '',
    Created_At: formatTimestamp(row.created_at)
  };
}

function getMaterialReceivedHistory(filters) {
  const db = getDb();
  const f = filters || {};
  const range = f.all ? { from: '', to: '' } : optionalRange(f.from, f.to);
  const where = [];
  const params = {};
  if (range.from) { where.push('rh.received_date >= @from'); params.from = range.from; }
  if (range.to) { where.push('rh.received_date <= @to'); params.to = range.to; }
  if (f.supplierId) { where.push('rh.supplier_id = @supplierId'); params.supplierId = String(f.supplierId).trim(); }
  if (f.poNo) { where.push('LOWER(rh.po_no) = LOWER(@poNo)'); params.poNo = String(f.poNo).trim(); }
  if (f.invoiceNo) { where.push('LOWER(rh.invoice_no) = LOWER(@invoiceNo)'); params.invoiceNo = String(f.invoiceNo).trim(); }
  if (f.search) {
    where.push(`(LOWER(rh.po_no) LIKE @search OR LOWER(rh.invoice_no) LIKE @search
      OR LOWER(COALESCE(s.supplier_name, '')) LIKE @search OR LOWER(ri.edp_no) LIKE @search
      OR LOWER(COALESCE(i.item_name, '')) LIKE @search OR LOWER(COALESCE(i.category, '')) LIKE @search)`);
    params.search = like(f.search);
  }
  const sql = `SELECT rh.*, s.supplier_name, ri.receipt_item_id, ri.edp_no, ri.received_qty, ri.indent_item_id, pi.indent_no,
      i.item_name, i.category, i.unit
    FROM material_received rh
    JOIN material_received_items ri ON ri.receipt_id = rh.receipt_id
    LEFT JOIN suppliers s ON s.supplier_id = rh.supplier_id
    LEFT JOIN purchase_indent_items pii ON pii.indent_item_id = ri.indent_item_id
    LEFT JOIN purchase_indents pi ON pi.indent_id = pii.indent_id
    LEFT JOIN items i ON i.edp_no = ri.edp_no COLLATE NOCASE
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY rh.received_date DESC, rh.created_at DESC, ri.receipt_item_id`;
  return db.prepare(sql).all(params).map(mapHistory);
}

function getPODetails(rawPoNo) {
  const db = getDb();
  const poNo = text(rawPoNo, 'PO number', { max: 120 });
  if (!poNo) return { PO_No: '', Receipts: [], Totals: [], Invoice_Count: 0 };
  const receipts = db.prepare(`SELECT rh.*, s.supplier_name
    FROM material_received rh LEFT JOIN suppliers s ON s.supplier_id = rh.supplier_id
    WHERE LOWER(rh.po_no) = LOWER(?) ORDER BY rh.received_date, rh.created_at`).all(poNo);
  const lineStmt = db.prepare(`SELECT ri.*, i.item_name, i.category, i.unit, pi.indent_no
    FROM material_received_items ri LEFT JOIN items i ON i.edp_no = ri.edp_no COLLATE NOCASE
    LEFT JOIN purchase_indent_items pii ON pii.indent_item_id = ri.indent_item_id
    LEFT JOIN purchase_indents pi ON pi.indent_id = pii.indent_id
    WHERE ri.receipt_id = ? ORDER BY i.item_name COLLATE NOCASE`);
  const detail = receipts.map((receipt) => ({
    Receipt_ID: receipt.receipt_id,
    PO_No: receipt.po_no,
    Invoice_No: receipt.invoice_no,
    Received_Date: displayDate(receipt.received_date),
    Supplier_ID: receipt.supplier_id,
    Supplier_Name: receipt.supplier_name || '',
    Remarks: receipt.remarks || '',
    Items: lineStmt.all(receipt.receipt_id).map((line) => ({
      EDP_No: line.edp_no,
      Item_Name: line.item_name || line.edp_no,
      Category: line.category || '',
      Unit: line.unit || '',
      Received_Qty: round3(line.received_qty),
      Purchase_Indent_No: line.indent_no || '',
      Purchase_Indent_Item_ID: line.indent_item_id || ''
    }))
  }));
  const totals = db.prepare(`SELECT ri.edp_no, i.item_name, i.category, i.unit,
      SUM(ri.received_qty) AS qty, COUNT(DISTINCT rh.receipt_id) AS invoices
    FROM material_received_items ri
    JOIN material_received rh ON rh.receipt_id = ri.receipt_id
    LEFT JOIN items i ON i.edp_no = ri.edp_no COLLATE NOCASE
    WHERE LOWER(rh.po_no) = LOWER(?)
    GROUP BY ri.edp_no, i.item_name, i.category, i.unit
    ORDER BY i.item_name COLLATE NOCASE`).all(poNo).map((row) => ({
    EDP_No: row.edp_no,
    Item_Name: row.item_name || row.edp_no,
    Category: row.category || '',
    Unit: row.unit || '',
    Total_Received: round3(row.qty),
    Invoice_Count: Number(row.invoices || 0)
  }));
  return { PO_No: poNo, Receipts: detail, Totals: totals, Invoice_Count: receipts.length };
}

function consolidateItems(rawItems, db) {
  const order = [];
  const map = new Map();
  (Array.isArray(rawItems) ? rawItems : []).forEach((raw) => {
    const item = raw || {};
    const edpNo = text(item.edpNo, 'EDP number', { required: true, max: 80 });
    const master = db.prepare('SELECT * FROM items WHERE edp_no = ? COLLATE NOCASE').get(edpNo);
    if (!master) fail(400, 'VALIDATION', 'Item ' + edpNo + ' does not exist.');
    if (Number(master.active) !== 1) fail(400, 'VALIDATION', 'Item ' + edpNo + ' is inactive.');
    const receivedQty = number(item.receivedQty, 'Received quantity', { required: true, positive: true });
    const indentItemId = text(item.purchaseIndentItemId, 'Purchase indent item', { max: 80 });
    if (indentItemId) {
      const linked = db.prepare('SELECT edp_no FROM purchase_indent_items WHERE indent_item_id = ?').get(indentItemId);
      if (!linked || linked.edp_no.toLowerCase() !== master.edp_no.toLowerCase()) {
        fail(400, 'VALIDATION', 'Linked purchase indent line must exist and match the received item.');
      }
    }
    const key = master.edp_no.toLowerCase();
    if (!map.has(key)) {
      const line = { edpNo: master.edp_no, receivedQty: 0, indentItemId: indentItemId || '' };
      map.set(key, line);
      order.push(line);
    }
    const line = map.get(key);
    line.receivedQty = round3(line.receivedQty + receivedQty);
    if (indentItemId !== line.indentItemId) {
      fail(400, 'VALIDATION', 'An item cannot be linked to different purchase indent lines in one receipt.');
    }
    if (indentItemId) line.indentItemId = indentItemId;
  });
  if (!order.length) fail(400, 'VALIDATION', 'Add at least one received item.');
  return order;
}

function saveMaterialReceived(payload, actor) {
  const db = getDb();
  const p = payload || {};
  const submissionId = text(p.submissionId, 'Submission id', { max: 120 }) ||
    'mr_' + crypto.randomBytes(16).toString('hex');
  const duplicate = db.prepare('SELECT * FROM submissions WHERE module = ? AND submission_id = ?')
    .get('material_received', submissionId);
  if (duplicate) {
    return { duplicateSubmission: true, receiptId: duplicate.record_id };
  }
  const receivedDate = date(p.receivedDate, 'Received date', { required: true });
  const poNo = text(p.poNo, 'PO number', { required: true, max: 120 });
  const invoiceNo = text(p.invoiceNo, 'Invoice number', { required: true, max: 120 });
  const supplierId = text(p.supplierId, 'Supplier', { required: true, max: 80 });
  const remarks = text(p.remarks, 'Remarks', { max: 1000 });
  if (!db.prepare('SELECT 1 FROM suppliers WHERE supplier_id = ? AND active = 1').get(supplierId)) {
    fail(400, 'VALIDATION', 'Selected supplier does not exist or is inactive.');
  }
  const lines = consolidateItems(p.items, db);
  if (db.prepare(`SELECT 1 FROM material_received WHERE supplier_id = ? AND LOWER(invoice_no) = LOWER(?)`)
    .get(supplierId, invoiceNo)) {
    fail(409, 'DUPLICATE', 'This invoice number is already recorded for the supplier.');
  }
  const receiptId = id('receipt');
  const stamp = new Date().toISOString();
  try {
    db.transaction(() => {
      db.prepare(`INSERT INTO material_received
        (receipt_id, received_date, po_no, invoice_no, supplier_id, remarks, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(receiptId, receivedDate, poNo, invoiceNo, supplierId, remarks, actor.name || actor.email, stamp, stamp);
      const insertLine = db.prepare(`INSERT INTO material_received_items
        (receipt_item_id, receipt_id, indent_item_id, edp_no, received_qty) VALUES (?, ?, ?, ?, ?)`);
      lines.forEach((line) => insertLine.run(id('mri'), receiptId, line.indentItemId || null, line.edpNo, line.receivedQty));
      db.prepare(`INSERT INTO submissions (module, submission_id, record_id, user_email, created_at)
        VALUES (?, ?, ?, ?, ?)`).run('material_received', submissionId, receiptId, actor.email, stamp);
      stock.recalculateStockInternal(db);
      audit(db, { userEmail: actor.email, action: 'MATERIAL_RECEIVED', module: 'Material Received',
        recordId: receiptId, newValue: { submissionId, receivedDate, poNo, invoiceNo, supplierId, lines } });
    })();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) {
      fail(409, 'DUPLICATE', 'This invoice number is already recorded for the supplier.');
    }
    throw error;
  }
  return { receiptId, poNo, invoiceNo, receivedDate: displayDate(receivedDate), lines: lines.length };
}

module.exports = { getMaterialReceivedHistory, getPODetails, saveMaterialReceived };
