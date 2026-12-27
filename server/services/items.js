'use strict';

const config = require('../config');
const { getDb, id, audit } = require('../db');
const { text, number, boolean, fail } = require('../utils/validate');
const { nowStamp } = require('../utils/dates');
const stock = require('./stock');

function nextSuffix(rows, column, start) {
  let max = start - 1;
  rows.forEach((row) => {
    const match = String(row[column] || '').match(/(\d+)\s*$/);
    if (match) max = Math.max(max, Number(match[1]));
  });
  return max + 1;
}

function nextEdp(db) {
  const items = db.prepare('SELECT edp_no FROM items').all().map((row) => ({ EDP_No: row.edp_no }));
  let candidate = nextSuffix(items, 'EDP_No', 5001);
  const existing = new Set(items.map((row) => String(row.EDP_No).trim().toLowerCase()));
  while (existing.has(('EDP/' + candidate).toLowerCase())) candidate += 1;
  return 'EDP/' + candidate;
}

function nextNumbers() {
  const db = getDb();
  return {
    edpNo: nextEdp(db),
    purchaseIndentNo: 'PI/' + nextSuffix(db.prepare('SELECT indent_no FROM purchase_indents').all(), 'indent_no', 1001),
    issueNo: 'IND/' + nextSuffix(db.prepare('SELECT indent_no FROM material_issues').all(), 'indent_no', 1001)
  };
}

function listItems(filters) {
  const result = stock.getStockRows(filters);
  const rows = result.rows;
  if (filters && (filters.lowOnly === true || filters.lowOnly === 'true')) {
    return rows.filter((row) => row.Stock_Condition === 'Low Stock' || row.Stock_Condition === 'Out of Stock');
  }
  return rows;
}

function normalizePayload(payload, options) {
  const opts = options || {};
  const edpNo = text(payload.edpNo, 'EDP number', { required: !opts.autoEdp, max: 80 });
  return {
    edpNo,
    itemName: text(payload.itemName, 'Item name', { required: true, max: 180 }),
    category: text(payload.category, 'Category', { max: 80 }) || 'General',
    unit: text(payload.unit, 'Unit', { max: 40 }) || 'Pcs',
    openingStock: number(payload.openingStock, 'Opening stock', { min: 0 }),
    alertQty: number(payload.alertQty, 'Alert quantity', { min: 0 }),
    alertEnabled: payload.alertEnabled === undefined ? true : boolean(payload.alertEnabled),
    active: payload.active === undefined ? true : boolean(payload.active)
  };
}

function addItem(payload, actor) {
  const db = getDb();
  const settings = require('../db').settingsMap(db);
  const autoEdp = settings.AUTO_EDP_ENABLED !== 'false';
  const values = normalizePayload(payload || {}, { autoEdp });
  if (!values.edpNo) {
    if (!autoEdp) fail(400, 'VALIDATION', 'EDP number is required.');
    values.edpNo = nextEdp(db);
  }
  if (db.prepare('SELECT 1 FROM items WHERE edp_no = ? COLLATE NOCASE').get(values.edpNo)) {
    fail(409, 'DUPLICATE', 'An item with this EDP number already exists.');
  }
  const stamp = nowStamp();
  const itemId = id('item');
  db.transaction(() => {
    db.prepare(`INSERT INTO items
      (item_id, edp_no, item_name, category, unit, opening_stock, alert_qty, alert_enabled, active, created_at, updated_at)
      VALUES (@item_id, @edp_no, @item_name, @category, @unit, @opening_stock, @alert_qty, @alert_enabled, @active, @created_at, @updated_at)`)
      .run({ item_id: itemId, edp_no: values.edpNo, item_name: values.itemName, category: values.category,
        unit: values.unit, opening_stock: values.openingStock, alert_qty: values.alertQty,
        alert_enabled: values.alertEnabled ? 1 : 0, active: values.active ? 1 : 0, created_at: stamp, updated_at: stamp });
    audit(db, { userEmail: actor.email, action: 'ITEM_ADDED', module: 'Item Master', recordId: itemId, newValue: values });
    stock.recalculateStockInternal(db);
  })();
  return { itemId, edpNo: values.edpNo };
}

function edpLocked(db, edpNo) {
  return !!(db.prepare('SELECT 1 FROM purchase_indent_items WHERE edp_no = ? COLLATE NOCASE LIMIT 1').get(edpNo) ||
    db.prepare('SELECT 1 FROM material_received_items WHERE edp_no = ? COLLATE NOCASE LIMIT 1').get(edpNo) ||
    db.prepare('SELECT 1 FROM material_issue_items WHERE edp_no = ? COLLATE NOCASE LIMIT 1').get(edpNo));
}

function updateItem(itemId, payload, actor) {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM items WHERE item_id = ?').get(itemId);
  if (!existing) fail(404, 'NOT_FOUND', 'Item not found.');
  const values = normalizePayload(payload || {});
  if (values.edpNo.toLowerCase() !== existing.edp_no.toLowerCase()) {
    if (edpLocked(db, existing.edp_no)) fail(409, 'LOCKED', 'EDP number is locked because transactions reference it.');
    if (db.prepare('SELECT 1 FROM items WHERE edp_no = ? COLLATE NOCASE AND item_id <> ?').get(values.edpNo, itemId)) {
      fail(409, 'DUPLICATE', 'An item with this EDP number already exists.');
    }
  }
  const balance = db.prepare('SELECT total_received, total_issued FROM stock_balance WHERE edp_no = ? COLLATE NOCASE').get(existing.edp_no);
  if (balance && stock.round3(values.openingStock + balance.total_received - balance.total_issued) < 0) {
    fail(409, 'NEGATIVE_STOCK', 'Opening stock cannot be reduced below the quantity needed for recorded issues.');
  }
  db.transaction(() => {
    // Derived balances and alert history reference the EDP number as well.
    if (values.edpNo !== existing.edp_no) {
      db.pragma('defer_foreign_keys = ON');
      db.prepare('UPDATE stock_balance SET edp_no = ? WHERE edp_no = ? COLLATE NOCASE').run(values.edpNo, existing.edp_no);
      db.prepare('UPDATE stock_alerts SET edp_no = ? WHERE edp_no = ? COLLATE NOCASE').run(values.edpNo, existing.edp_no);
    }
    db.prepare(`UPDATE items SET edp_no = @edp_no, item_name = @item_name, category = @category, unit = @unit,
      opening_stock = @opening_stock, alert_qty = @alert_qty, alert_enabled = @alert_enabled,
      active = @active, updated_at = @updated_at WHERE item_id = @item_id`)
      .run({ item_id: itemId, edp_no: values.edpNo, item_name: values.itemName, category: values.category,
        unit: values.unit, opening_stock: values.openingStock, alert_qty: values.alertQty,
        alert_enabled: values.alertEnabled ? 1 : 0, active: values.active ? 1 : 0, updated_at: nowStamp() });
    audit(db, { userEmail: actor.email, action: 'ITEM_UPDATED', module: 'Item Master', recordId: itemId,
      oldValue: { edpNo: existing.edp_no, itemName: existing.item_name, openingStock: existing.opening_stock }, newValue: values });
    stock.recalculateStockInternal(db);
  })();
  return { itemId, edpNo: values.edpNo };
}

function importItems(rows, actor) {
  const db = getDb();
  if (!Array.isArray(rows)) fail(400, 'VALIDATION', 'Rows must be an array.');
  if (rows.length > 2000) fail(400, 'VALIDATION', 'Import is limited to 2000 rows.');
  const seen = new Set(db.prepare('SELECT edp_no FROM items').all().map((row) => String(row.edp_no).trim().toLowerCase()));
  let inserted = 0;
  let skipped = 0;
  const errors = [];
  const stmt = db.prepare(`INSERT INTO items
    (item_id, edp_no, item_name, category, unit, opening_stock, alert_qty, alert_enabled, active, created_at, updated_at)
    VALUES (@item_id, @edp_no, @item_name, @category, @unit, @opening_stock, @alert_qty, @alert_enabled, @active, @created_at, @updated_at)`);
  db.transaction(() => {
    rows.forEach((row, index) => {
      try {
        const source = {
          edpNo: row.edpNo || row.EDP_No || '',
          itemName: row.itemName || row.Item_Name || '',
          category: row.category || row.Category || '',
          unit: row.unit || row.Unit || '',
          openingStock: row.openingStock !== undefined ? row.openingStock : row.Opening_Stock,
          alertQty: row.alertQty !== undefined ? row.alertQty : row.Alert_Qty,
          alertEnabled: row.alertEnabled !== undefined ? row.alertEnabled : row.Alert_Enabled,
          active: row.active !== undefined ? row.active : row.Active
        };
        let edp = text(source.edpNo, 'EDP number', { max: 80 });
        if (!edp) edp = nextEdp(db);
        const key = edp.toLowerCase();
        if (seen.has(key)) { skipped += 1; return; }
        const values = normalizePayload({ ...source, edpNo: edp });
        const stamp = nowStamp();
        stmt.run({ item_id: id('item'), edp_no: values.edpNo, item_name: values.itemName,
          category: values.category, unit: values.unit, opening_stock: values.openingStock,
          alert_qty: values.alertQty, alert_enabled: values.alertEnabled ? 1 : 0,
          active: values.active ? 1 : 0, created_at: stamp, updated_at: stamp });
        seen.add(key);
        inserted += 1;
      } catch (error) {
        errors.push({ row: index + 2, message: error.message || String(error) });
      }
    });
    audit(db, { userEmail: actor.email, action: 'ITEMS_IMPORTED', module: 'Item Master', recordId: '',
      newValue: { inserted, skipped, errors: errors.length } });
    stock.recalculateStockInternal(db);
  })();
  return { inserted, skipped, errors };
}

module.exports = { listItems, addItem, updateItem, importItems, nextNumbers, nextEdp, edpLocked };
