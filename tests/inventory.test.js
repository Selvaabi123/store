'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'srm-tests-'));
process.env.DB_PATH = path.join(temp, 'test.db');
process.env.DATA_DIR = temp;
process.env.BACKUP_DIR = path.join(temp, 'backups');
process.env.SESSION_SECRET = 'test-only-' + 'x'.repeat(40);
process.env.BACKUP_ENABLED = 'false';

const dbModule = require('../server/db');
const db = dbModule.initialize();
const items = require('../server/services/items');
const masters = require('../server/services/masters');
const purchases = require('../server/services/purchases');
const receipts = require('../server/services/receipts');
const issues = require('../server/services/issues');
const stock = require('../server/services/stock');
const alerts = require('../server/services/alerts');
const reports = require('../server/services/reports');
const dashboard = require('../server/services/dashboard');
const actor = { email: 'test@example.test', name: 'Test' };
const today = new Date().toISOString().slice(0, 10);

test.after(() => {
  dbModule.closeDatabase();
  fs.rmSync(temp, { recursive: true, force: true });
});

test('inventory workflows and derived data remain consistent', () => {
  const first = items.addItem({ edpNo: 'TEST/1', itemName: 'Gauze', category: 'Dressings', unit: 'Box', openingStock: 10, alertQty: 4 }, actor);
  items.addItem({ edpNo: 'TEST/2', itemName: 'Gloves', category: 'Consumables', unit: 'Box', openingStock: 2, alertQty: 3 }, actor);
  const dept = masters.addDepartment({ code: 'ER', name: 'Emergency' }, actor).departmentId;
  const supplier = masters.addSupplier({ name: 'Test supplier', email: 'supply@example.test' }, actor).supplierId;
  const pi = purchases.createPurchaseIndent({ date: today, items: [{ edpNo: 'TEST/2', requestedQty: 8 }] }, actor);
  const lineId = pi.Items[0].Purchase_Indent_Item_ID;

  assert.equal(alerts.getStockAlerts({ hasPurchaseIndent: 'true', search: 'Gauze' }).rows.length, 0);
  assert.equal(alerts.getStockAlerts({ hasPurchaseIndent: 'true', search: 'Gloves' }).rows.length, 1);
  const standalone = { receivedDate: today, poNo: 'PO/1', invoiceNo: 'INV/1', supplierId: supplier,
    items: [{ edpNo: 'TEST/1', receivedQty: 3 }] };
  receipts.saveMaterialReceived(standalone, actor);
  assert.equal(stock.availableForEdp(db, 'TEST/1').available, 13);
  assert.throws(() => receipts.saveMaterialReceived(standalone, actor), /invoice/i);
  assert.throws(() => receipts.saveMaterialReceived({ ...standalone, invoiceNo: 'INV/2',
    items: [{ edpNo: 'TEST/1', receivedQty: 1, purchaseIndentItemId: lineId }] }, actor), /match/i);
  receipts.saveMaterialReceived({ ...standalone, invoiceNo: 'INV/2',
    items: [{ edpNo: 'TEST/2', receivedQty: 5, purchaseIndentItemId: lineId }] }, actor);
  assert.equal(purchases.getPurchaseIndentDetails(pi.Purchase_Indent_ID).Items[0].Received_Qty, 5);
  assert.throws(() => purchases.updatePurchaseIndent(pi.Purchase_Indent_ID, {
    date: today, items: [{ purchaseIndentItemId: lineId, edpNo: 'TEST/2', requestedQty: 4 }]
  }, actor), /already received/i);
  const updated = purchases.updatePurchaseIndent(pi.Purchase_Indent_ID, {
    date: today, items: [{ purchaseIndentItemId: lineId, edpNo: 'TEST/2', requestedQty: 9 }]
  }, actor);
  assert.equal(updated.Items[0].Requested_Qty, 9);
  assert.equal(updated.Items[0].Received_Qty, 5);

  const issue = { issueDate: today, indentNo: 'IND/1', departmentId: dept, receivedBy: 'Test receiver',
    submissionId: 'test-issue', items: [{ edpNo: 'TEST/1', issuedQty: 5 }, { edpNo: 'TEST/1', issuedQty: 3 }] };
  const saved = issues.saveMaterialIssue(issue, actor);
  assert.equal(stock.availableForEdp(db, 'TEST/1').available, 5);
  assert.equal(issues.saveMaterialIssue(issue, actor).duplicateSubmission, true);
  assert.throws(() => issues.saveMaterialIssue({ ...issue, submissionId: 'other', indentNo: 'IND/2' }, actor), /insufficient/i);
  assert.throws(() => items.updateItem(first.itemId, {
    edpNo: 'TEST/1', itemName: 'Gauze', category: 'Dressings', unit: 'Box', openingStock: 0, alertQty: 4
  }, actor), /opening stock/i);
  assert.equal(issues.getMaterialIssueHistory({ all: true, issueId: saved.issueId }).length, 1);
  assert.equal(dashboard.getDashboardData([{ todayKey: today }]).today.issueEntries, 1);
  assert.equal(dashboard.getDashboardData([{ todayKey: today }]).today.receivedEntries, 2);
  assert.equal(stock.getItemTransactionHistory('TEST/1').Closing_Balance, 5);
  assert.equal(stock.getItemTransactionHistory('TEST/1', today, today).Closing_Balance, 5);
  assert.equal(reports.getPOWiseReceivedReport({ poNo: 'PO/1', itemName: 'Gloves' }).length, 1);
  assert.equal(reports.getPOWiseReceivedReport({ poNo: 'PO/1', itemName: 'Gloves' })[0].Purchase_Indents, pi.Purchase_Indent_No);
  assert.equal(receipts.getPODetails('PO/1').Totals.length, 2);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('renaming an unused item preserves alert history and active status controls alerts', () => {
  const item = items.addItem({ edpNo: 'RENAME/1', itemName: 'Unused', openingStock: 0, alertQty: 2 }, actor);
  const original = alerts.getStockAlerts({ search: 'RENAME/1' }).rows[0].Alert_ID;
  items.updateItem(item.itemId, { edpNo: 'RENAME/2', itemName: 'Unused', openingStock: 0, alertQty: 2 }, actor);
  assert.equal(alerts.getStockAlerts({ search: 'RENAME/2' }).rows[0].Alert_ID, original);
  items.updateItem(item.itemId, { edpNo: 'RENAME/2', itemName: 'Unused', openingStock: 0, alertQty: 2, active: false }, actor);
  assert.equal(alerts.getStockAlerts({ search: 'RENAME/2' }).rows.length, 0);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('purchase indent edits reject duplicate and empty lines and allow swapping unreceived items', () => {
  const pi = purchases.createPurchaseIndent({ date: today, confirmMultiple: true,
    items: [{ edpNo: 'TEST/1', requestedQty: 1 }, { edpNo: 'TEST/2', requestedQty: 2 }] }, actor);
  const [a, b] = pi.Items;
  assert.throws(() => purchases.updatePurchaseIndent(pi.Purchase_Indent_ID, { date: today, items: [] }, actor), /at least one/i);
  assert.throws(() => purchases.updatePurchaseIndent(pi.Purchase_Indent_ID, { date: today, items: [
    { purchaseIndentItemId: a.Purchase_Indent_Item_ID, edpNo: a.EDP_No, requestedQty: 1 },
    { purchaseIndentItemId: b.Purchase_Indent_Item_ID, edpNo: a.EDP_No, requestedQty: 1 }
  ] }, actor), /more than once/i);
  const result = purchases.updatePurchaseIndent(pi.Purchase_Indent_ID, { date: today, items: [
    { purchaseIndentItemId: a.Purchase_Indent_Item_ID, edpNo: b.EDP_No, requestedQty: 1 },
    { purchaseIndentItemId: b.Purchase_Indent_Item_ID, edpNo: a.EDP_No, requestedQty: 2 }
  ] }, actor);
  assert.equal(result.Items.length, 2);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
});

test('date filters include historical records and reports order dates chronologically', () => {
  const supplier = db.prepare('SELECT supplier_id FROM suppliers WHERE supplier_name = ?').get('Test supplier').supplier_id;
  const base = { poNo: 'OLD/1', supplierId: supplier, items: [{ edpNo: 'TEST/1', receivedQty: 1 }] };
  receipts.saveMaterialReceived({ ...base, receivedDate: '2020-12-31', invoiceNo: 'OLD/1' }, actor);
  receipts.saveMaterialReceived({ ...base, receivedDate: '2021-01-02', invoiceNo: 'OLD/2' }, actor);
  assert.equal(receipts.getMaterialReceivedHistory({ poNo: 'OLD/1' }).length, 2);
  assert.equal(receipts.getMaterialReceivedHistory({ poNo: 'OLD/1', to: '2020-12-31' }).length, 1);
  const report = reports.getPOWiseReceivedReport({ poNo: 'OLD/1' })[0];
  assert.equal(report.First_Received_Date, '31-12-2020');
  assert.equal(report.Last_Received_Date, '02-01-2021');
  assert.equal(report.Total_Received, 2);
  assert.equal(report.Invoice_Count, 2);
});

test('inactive masters cannot be used for new stock movements', () => {
  const supplier = masters.addSupplier({ name: 'Inactive supplier', active: false }, actor).supplierId;
  const department = masters.addDepartment({ code: 'OFF', name: 'Inactive department', active: false }, actor).departmentId;
  assert.throws(() => receipts.saveMaterialReceived({ receivedDate: today, poNo: 'P', invoiceNo: 'I',
    supplierId: supplier, items: [{ edpNo: 'TEST/1', receivedQty: 1 }] }, actor), /inactive/i);
  assert.throws(() => issues.saveMaterialIssue({ issueDate: today, indentNo: 'OFF/1', departmentId: department,
    receivedBy: 'Test', items: [{ edpNo: 'TEST/1', issuedQty: 1 }] }, actor), /inactive/i);
});
