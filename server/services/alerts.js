'use strict';

const { getDb, id, audit } = require('../db');
const { text, number, boolean, fail, like } = require('../utils/validate');
const { displayDate } = require('../utils/dates');
const stock = require('./stock');

function round3(value) {
  return stock.round3(value);
}

function getActiveAlerts(db) {
  return db.prepare(`SELECT a.*, i.edp_no, i.item_name, i.category, i.unit, i.alert_enabled,
      COALESCE(sb.available_stock, i.opening_stock) AS available_stock,
      COALESCE(sb.last_received_date, '') AS last_received_date
    FROM stock_alerts a
    JOIN items i ON i.edp_no = a.edp_no COLLATE NOCASE
    LEFT JOIN stock_balance sb ON sb.edp_no = i.edp_no
    WHERE a.resolved_at = '' AND i.active = 1
    ORDER BY i.item_name COLLATE NOCASE`).all();
}

function getPiLinks(db, alertId, edpNo) {
  return db.prepare(`SELECT l.*, h.indent_no, h.indent_date,
      COALESCE(SUM(ri.received_qty), 0) AS linked_received_qty,
      COALESCE(MAX(rh.received_date), '') AS last_received_date
    FROM alert_pi_links l
    JOIN purchase_indents h ON h.indent_id = l.indent_id
    LEFT JOIN purchase_indent_items pii ON pii.indent_id = l.indent_id AND pii.edp_no = ? COLLATE NOCASE
    LEFT JOIN material_received_items ri ON ri.indent_item_id = pii.indent_item_id
    LEFT JOIN material_received rh ON rh.receipt_id = ri.receipt_id
    WHERE l.alert_id = ?
    GROUP BY l.link_id
    ORDER BY l.linked_at`).all(edpNo, alertId).map((link) => ({
    Purchase_Indent_ID: link.indent_id,
    Purchase_Indent_No: link.indent_no,
    Purchase_Indent_Date: displayDate(link.indent_date),
    Requested_Qty: round3(link.requested_qty),
    Linked_Received_Qty: round3(link.linked_received_qty),
    Last_Received_Date: displayDate(link.last_received_date || ''),
    Invoices: db.prepare(`SELECT DISTINCT rh.invoice_no
      FROM material_received_items ri
      JOIN material_received rh ON rh.receipt_id = ri.receipt_id
      WHERE ri.indent_item_id IN (SELECT indent_item_id FROM purchase_indent_items
        WHERE indent_id = ? AND edp_no = ? COLLATE NOCASE)
        AND rh.invoice_no <> ''
      ORDER BY rh.invoice_no`).all(link.indent_id, edpNo).map((invoice) => invoice.invoice_no)
  }));
}

function lastReceipt(db, edpNo) {
  return db.prepare(`SELECT rh.received_date, rh.po_no, rh.invoice_no
    FROM material_received_items ri JOIN material_received rh ON rh.receipt_id = ri.receipt_id
    WHERE ri.edp_no = ? COLLATE NOCASE ORDER BY rh.received_date DESC, rh.created_at DESC LIMIT 1`).get(edpNo);
}

function mapAlert(db, alert) {
  const available = round3(alert.available_stock);
  const purchaseIndents = getPiLinks(db, alert.alert_id, alert.edp_no);
  const receipt = lastReceipt(db, alert.edp_no);
  return {
    Alert_ID: alert.alert_id,
    EDP_No: alert.edp_no,
    Item_Name: alert.item_name,
    Category: alert.category,
    Unit: alert.unit,
    Available_Stock: available,
    Alert_Qty: round3(alert.alert_qty),
    Alert_Enabled: Number(alert.alert_enabled) === 1,
    Stock_Condition: stock.condition(available, alert.alert_qty, alert.alert_enabled),
    Has_Purchase_Indent: purchaseIndents.length > 0,
    Purchase_Indents: purchaseIndents,
    Last_Received_Date: displayDate(receipt ? receipt.received_date : ''),
    Last_PO_No: receipt ? receipt.po_no : '',
    Last_Invoice_No: receipt ? receipt.invoice_no : '',
    Triggered_At: alert.alert_triggered_at
  };
}

function getStockAlerts(filters) {
  const db = getDb();
  const all = getActiveAlerts(db).map((alert) => mapAlert(db, alert));
  const counts = {
    total: all.length,
    low: all.filter((row) => row.Stock_Condition === 'Low Stock').length,
    out: all.filter((row) => row.Stock_Condition === 'Out of Stock').length,
    withPurchaseIndent: all.filter((row) => row.Has_Purchase_Indent).length,
    withoutPurchaseIndent: all.filter((row) => !row.Has_Purchase_Indent).length
  };
  const f = filters || {};
  const search = String(f.search || '').trim().toLowerCase();
  const rows = all.filter((row) => {
    if (f.condition && row.Stock_Condition !== String(f.condition)) return false;
    if ((f.hasPurchaseIndent === true || f.hasPurchaseIndent === 'true') && !row.Has_Purchase_Indent) return false;
    if ((f.hasPurchaseIndent === false || f.hasPurchaseIndent === 'false') && row.Has_Purchase_Indent) return false;
    if (search && ![row.EDP_No, row.Item_Name, row.Category, row.Unit].some((value) => String(value || '').toLowerCase().includes(search))) return false;
    return true;
  });
  return { rows, counts };
}

function updateStockAlertQuantity(rawEdpNo, rawQty, rawEnabled, actor) {
  const db = getDb();
  const edpNo = text(rawEdpNo, 'EDP number', { required: true, max: 80 });
  const item = db.prepare('SELECT * FROM items WHERE edp_no = ? COLLATE NOCASE').get(edpNo);
  if (!item) fail(404, 'NOT_FOUND', 'Item ' + edpNo + ' does not exist.');
  const alertQty = number(rawQty, 'Alert quantity', { required: true, min: 0 });
  const enabled = rawEnabled === undefined ? true : boolean(rawEnabled);
  db.transaction(() => {
    db.prepare('UPDATE items SET alert_qty = ?, alert_enabled = ?, updated_at = ? WHERE item_id = ?')
      .run(alertQty, enabled ? 1 : 0, new Date().toISOString(), item.item_id);
    stock.recalculateStockInternal(db);
    audit(db, { userEmail: actor.email, action: 'ALERT_UPDATED', module: 'Stock Alerts',
      recordId: item.item_id, oldValue: { alertQty: item.alert_qty, alertEnabled: Number(item.alert_enabled) === 1 },
      newValue: { alertQty, alertEnabled: enabled } });
  })();
  const updated = getStockAlerts({}).rows.find((row) => row.EDP_No.toLowerCase() === edpNo.toLowerCase());
  return updated || { EDP_No: item.edp_no, Alert_Qty: alertQty, Alert_Enabled: enabled };
}

module.exports = { getStockAlerts, updateStockAlertQuantity };
