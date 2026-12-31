'use strict';

const { normalizeDate, displayDate, defaultRange, monthKey, monthLabel, monthList, inRange } = require('../utils/dates');
const { getDb } = require('../db');
const stock = require('./stock');
const alertsService = require('./alerts');

function localToday() {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
}

function round3(v) { return Math.round((Number(v || 0) + Number.EPSILON) * 1000) / 1000; }

function normalizeUnit(value) {
  const s = String(value || '').trim();
  return s || 'Unspecified';
}

function pickDefaultUnit(counts) {
  // counts: Map(unit -> score)
  let best = '';
  let bestScore = -1;
  counts.forEach((score, unit) => {
    if (score > bestScore) { best = unit; bestScore = score; }
  });
  return best;
}

function indentStatus(row) {
  const requested = round3(row.Requested_Qty || row.requested_qty || 0);
  const received = round3(row.Received_Qty || row.received_qty || 0);
  if (received <= 0) return 'Pending';
  if (requested > 0 && received + 0.0005 >= requested) return 'Fully Received';
  return 'Partially Received';
}

function getDashboardData(args) {
  const db = getDb();
  const filter = (Array.isArray(args) && args[0]) || {};
  const todayIso = normalizeDate(filter.todayKey) || localToday();
  const range = defaultRange(filter.from, filter.to);
  const from = range.from;
  const to = range.to;
  const requestedUnit = String(filter.unit || '').trim();

  const stockData = stock.getStockBalance();
  const summary = stockData.summary;
  const stockRows = db.prepare(`
    WITH movements AS (
      SELECT ri.edp_no, ri.received_qty AS qty
      FROM material_received_items ri JOIN material_received rh USING (receipt_id)
      WHERE rh.received_date <= @to
      UNION ALL
      SELECT ii.edp_no, -ii.issued_qty AS qty
      FROM material_issue_items ii JOIN material_issues mi USING (issue_id)
      WHERE mi.issue_date <= @to
    ), balances AS (
      SELECT edp_no, SUM(qty) AS change FROM movements GROUP BY edp_no COLLATE NOCASE
    )
    SELECT i.edp_no AS EDP_No, i.item_name AS Item_Name, i.category AS Category,
      i.unit AS Unit, i.alert_qty AS Alert_Qty,
      ROUND(i.opening_stock + COALESCE(b.change, 0), 3) AS Available_Stock
    FROM items i LEFT JOIN balances b ON b.edp_no = i.edp_no COLLATE NOCASE
    WHERE i.active = 1 AND (
      CASE WHEN substr(i.created_at, 3, 1) = '-'
        THEN substr(i.created_at, 7, 4) || '-' || substr(i.created_at, 4, 2) || '-' || substr(i.created_at, 1, 2)
        ELSE substr(i.created_at, 1, 10)
      END
    ) <= @to
  `).all({ to });
  const totalItems = stockRows.length;
  let healthy = 0;
  let low = 0;
  let out = 0;
  stockRows.forEach((row) => {
    if (row.Available_Stock <= 0) { row.Stock_Condition = 'Out of Stock'; out += 1; }
    else if (row.Available_Stock <= row.Alert_Qty) { row.Stock_Condition = 'Low Stock'; low += 1; }
    else { row.Stock_Condition = 'Sufficient Stock'; healthy += 1; }
  });
  // Category breakdown (healthy stock items only, consistent with summary card)
  const catMap = new Map();
  stockRows.forEach((row) => {
    if (row.Stock_Condition !== 'Sufficient Stock') return;
    const cat = String(row.Category || 'Uncategorized').trim() || 'Uncategorized';
    catMap.set(cat, (catMap.get(cat) || 0) + 1);
  });
  const categoryStock = Array.from(catMap.entries())
    .map(([category, items]) => ({ category, items }))
    .sort((a, b) => b.items - a.items || a.category.localeCompare(b.category));
  const totalHealthy = categoryStock.reduce((s, r) => s + r.items, 0);
  categoryStock.forEach((r) => { r.share = totalHealthy > 0 ? round3((r.items / totalHealthy) * 100) : 0; });

  // Movement by month (date-filtered) with unit awareness
  const trendStart = new Date(to.slice(0, 7) + '-01T00:00:00Z');
  trendStart.setUTCMonth(trendStart.getUTCMonth() - 6);
  const trendFrom = trendStart.toISOString().slice(0, 10);
  const receivedAgg = db.prepare(`
    SELECT substr(rh.received_date,1,7) AS ym,
           COALESCE(NULLIF(TRIM(i.unit),''), 'Unspecified') AS unit,
           SUM(ri.received_qty) AS qty
    FROM material_received_items ri
    JOIN material_received rh ON rh.receipt_id = ri.receipt_id
    LEFT JOIN items i ON i.edp_no = ri.edp_no COLLATE NOCASE
    WHERE rh.received_date >= @from AND rh.received_date <= @to
    GROUP BY ym, unit
    ORDER BY ym
  `).all({ from: trendFrom, to });
  const issuedAgg = db.prepare(`
    SELECT substr(mi.issue_date,1,7) AS ym,
           COALESCE(NULLIF(TRIM(i.unit),''), 'Unspecified') AS unit,
           SUM(ii.issued_qty) AS qty
    FROM material_issue_items ii
    JOIN material_issues mi ON mi.issue_id = ii.issue_id
    LEFT JOIN items i ON i.edp_no = ii.edp_no COLLATE NOCASE
    WHERE mi.issue_date >= @from AND mi.issue_date <= @to
    GROUP BY ym, unit
    ORDER BY ym
  `).all({ from: trendFrom, to });

  const unitScores = new Map();
  function addScore(unit, qty) {
    const u = normalizeUnit(unit);
    unitScores.set(u, (unitScores.get(u) || 0) + Math.abs(Number(qty || 0)));
  }
  receivedAgg.forEach((r) => addScore(r.unit, r.qty));
  issuedAgg.forEach((r) => addScore(r.unit, r.qty));
  const availableUnits = Array.from(unitScores.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([unit]) => unit);
  const selectedUnit = (requestedUnit && availableUnits.includes(requestedUnit))
    ? requestedUnit
    : (availableUnits.length ? availableUnits[0] : '');

  const months = monthList(trendFrom, to);
  const recByMonth = new Map();
  const issByMonth = new Map();
  receivedAgg.forEach((r) => {
    if (selectedUnit && normalizeUnit(r.unit) !== selectedUnit) return;
    const k = String(r.ym || '');
    recByMonth.set(k, round3((recByMonth.get(k) || 0) + Number(r.qty || 0)));
  });
  issuedAgg.forEach((r) => {
    if (selectedUnit && normalizeUnit(r.unit) !== selectedUnit) return;
    const k = String(r.ym || '');
    issByMonth.set(k, round3((issByMonth.get(k) || 0) + Number(r.qty || 0)));
  });
  const movementByMonth = {
    labels: months.map(monthLabel),
    keys: months,
    received: months.map((m) => round3(recByMonth.get(m) || 0)),
    issued: months.map((m) => round3(issByMonth.get(m) || 0)),
    unit: selectedUnit || '',
    hasMixedUnits: availableUnits.length > 1
  };

  // Department-wise consumption (date-filtered), unit-aware
  const deptAgg = db.prepare(`
    SELECT COALESCE(NULLIF(TRIM(d.department_name),''), 'Unknown Department') AS department,
           COALESCE(NULLIF(TRIM(i.unit),''), 'Unspecified') AS unit,
           SUM(ii.issued_qty) AS qty
    FROM material_issue_items ii
    JOIN material_issues mi ON mi.issue_id = ii.issue_id
    LEFT JOIN departments d ON d.department_id = mi.department_id
    LEFT JOIN items i ON i.edp_no = ii.edp_no COLLATE NOCASE
    WHERE mi.issue_date >= @from AND mi.issue_date <= @to
    GROUP BY department, unit
  `).all({ from, to });
  // For department chart use the same selectedUnit for consistency.
  const deptMap = new Map();
  deptAgg.forEach((r) => {
    const u = normalizeUnit(r.unit);
    if (selectedUnit && u !== selectedUnit) return;
    const name = String(r.department || 'Unknown Department');
    deptMap.set(name, round3((deptMap.get(name) || 0) + Number(r.qty || 0)));
  });
  // also compute units present in dept data for info
  const deptUnitScores = new Map();
  deptAgg.forEach((r) => { const u = normalizeUnit(r.unit); deptUnitScores.set(u, (deptUnitScores.get(u) || 0) + Number(r.qty || 0)); });
  const deptUnits = Array.from(deptUnitScores.keys());
  const departmentConsumption = Array.from(deptMap.entries())
    .map(([department, qty]) => ({ department, issuedQty: qty, qty }))
    .sort((a, b) => b.issuedQty - a.issuedQty || a.department.localeCompare(b.department));
  const departmentConsumptionMeta = {
    unit: selectedUnit || '',
    hasMixedUnits: deptUnits.length > 1,
    totalQty: round3(departmentConsumption.reduce((s, r) => s + r.qty, 0))
  };

  // Purchase indent status (filtered by indent date range)
  const indentRows = db.prepare(`
    SELECT h.indent_id, h.indent_no, h.indent_date,
      COALESCE(SUM(pii.requested_qty), 0) AS requested_qty,
      COALESCE(SUM(recv.qty), 0) AS received_qty
    FROM purchase_indents h
    LEFT JOIN purchase_indent_items pii ON pii.indent_id = h.indent_id
    LEFT JOIN (
      SELECT indent_item_id, SUM(received_qty) AS qty
      FROM material_received_items
      WHERE indent_item_id IS NOT NULL AND indent_item_id <> ''
      GROUP BY indent_item_id
    ) recv ON recv.indent_item_id = pii.indent_item_id
    WHERE h.indent_date >= @from AND h.indent_date <= @to
    GROUP BY h.indent_id
  `).all({ from, to });
  const indentStatusCounts = { pending: 0, partiallyReceived: 0, fullyReceived: 0, total: indentRows.length };
  indentRows.forEach((row) => {
    const st = indentStatus(row);
    if (st === 'Pending') indentStatusCounts.pending += 1;
    else if (st === 'Fully Received') indentStatusCounts.fullyReceived += 1;
    else indentStatusCounts.partiallyReceived += 1;
  });

  // Recent movement (combined, latest date/time first). Not limited by date filter? "Recent Movement" usually latest overall;
  // but date filter says "update applicable transaction data" - applying range is reasonable and consistent.
  const recentReceipts = db.prepare(`
    SELECT rh.received_date AS date, rh.created_at AS created_at,
           i.item_name AS item_name, ri.received_qty AS qty,
           COALESCE(NULLIF(TRIM(i.unit),''), '') AS unit,
           COALESCE(NULLIF(TRIM(s.supplier_name),''), '') AS party
    FROM material_received_items ri
    JOIN material_received rh ON rh.receipt_id = ri.receipt_id
    LEFT JOIN items i ON i.edp_no = ri.edp_no COLLATE NOCASE
    LEFT JOIN suppliers s ON s.supplier_id = rh.supplier_id
    WHERE rh.received_date >= @from AND rh.received_date <= @to
    ORDER BY rh.received_date DESC, rh.created_at DESC
    LIMIT 20
  `).all({ from, to });
  const recentIssues = db.prepare(`
    SELECT mi.issue_date AS date, mi.created_at AS created_at,
           i.item_name AS item_name, ii.issued_qty AS qty,
           COALESCE(NULLIF(TRIM(i.unit),''), '') AS unit,
           COALESCE(NULLIF(TRIM(d.department_name),''), '') AS department
    FROM material_issue_items ii
    JOIN material_issues mi ON mi.issue_id = ii.issue_id
    LEFT JOIN items i ON i.edp_no = ii.edp_no COLLATE NOCASE
    LEFT JOIN departments d ON d.department_id = mi.department_id
    WHERE mi.issue_date >= @from AND mi.issue_date <= @to
    ORDER BY mi.issue_date DESC, mi.created_at DESC
    LIMIT 20
  `).all({ from, to });
  const recentMovement = [];
  recentReceipts.forEach((r) => {
    recentMovement.push({
      date: displayDate(r.date),
      dateIso: r.date || '',
      createdAt: r.created_at || '',
      type: 'Received',
      itemName: r.item_name || '',
      quantity: round3(r.qty),
      unit: r.unit || '',
      department: r.party ? r.party : '—' // receipts don't have department; show supplier as context? spec says Department column.
    });
  });
  recentIssues.forEach((r) => {
    recentMovement.push({
      date: displayDate(r.date),
      dateIso: r.date || '',
      createdAt: r.created_at || '',
      type: 'Issued',
      itemName: r.item_name || '',
      quantity: round3(r.qty),
      unit: r.unit || '',
      department: r.department || '—'
    });
  });
  recentMovement.sort((a, b) => {
    const d = String(b.dateIso).localeCompare(String(a.dateIso));
    if (d !== 0) return d;
    return String(b.createdAt).localeCompare(String(a.createdAt));
  });
  const recentMovementLimited = recentMovement.slice(0, 10);

  // Low stock alerts (current, not date filtered)
  const alertData = alertsService.getStockAlerts({});
  const lowStockAlerts = stockRows
    .filter((r) => r.Stock_Condition === 'Low Stock')
    .sort((a, b) => {
      const order = { 'Out of Stock': 0, 'Low Stock': 1 };
      return (order[a.Stock_Condition] ?? 2) - (order[b.Stock_Condition] ?? 2)
        || Number(a.Available_Stock || 0) - Number(b.Available_Stock || 0)
        || String(a.Item_Name || '').localeCompare(String(b.Item_Name || ''));
    })
    .slice(0, 8)
    .map((r) => ({
      edpNo: r.EDP_No,
      itemName: r.Item_Name,
      availableQty: round3(r.Available_Stock),
      minQty: round3(r.Alert_Qty),
      unit: r.Unit || '',
      condition: r.Stock_Condition
    }));

  // Backward-compatible fields (existing tests/consumers)
  const receivedAll = db.prepare("SELECT receipt_id, received_date FROM material_received").all();
  const issuedAll = db.prepare("SELECT issue_id, issue_date FROM material_issues").all();
  const countDocsOn = (rows, dateKey, idKey, day) => new Set(rows.filter((r) => String(r[dateKey] || '') === day).map((r) => r[idKey])).size;
  const recentReceivedCompat = db.prepare(`
    SELECT rh.receipt_id, rh.received_date, rh.created_at, rh.po_no, rh.invoice_no,
           COALESCE(s.supplier_name,'') AS supplier_name,
           i.edp_no, i.item_name, COALESCE(i.unit,'') AS unit, ri.received_qty
    FROM material_received_items ri
    JOIN material_received rh ON rh.receipt_id = ri.receipt_id
    LEFT JOIN suppliers s ON s.supplier_id = rh.supplier_id
    LEFT JOIN items i ON i.edp_no = ri.edp_no COLLATE NOCASE
    ORDER BY rh.received_date DESC, rh.created_at DESC LIMIT 5
  `).all().map((r) => ({
    Receipt_ID: r.receipt_id,
    Received_Date: displayDate(r.received_date),
    Received_Date_ISO: r.received_date,
    PO_No: r.po_no || '',
    Invoice_No: r.invoice_no || '',
    Supplier_Name: r.supplier_name || '',
    EDP_No: r.edp_no || '',
    Item_Name: r.item_name || '',
    Unit: r.unit || '',
    Received_Qty: round3(r.received_qty)
  }));
  const recentIssuesCompat = db.prepare(`
    SELECT mi.issue_id, mi.issue_date, mi.created_at, mi.indent_no, mi.received_by,
           COALESCE(d.department_name,'') AS department_name,
           i.edp_no, i.item_name, COALESCE(i.unit,'') AS unit, ii.issued_qty
    FROM material_issue_items ii
    JOIN material_issues mi ON mi.issue_id = ii.issue_id
    LEFT JOIN departments d ON d.department_id = mi.department_id
    LEFT JOIN items i ON i.edp_no = ii.edp_no COLLATE NOCASE
    ORDER BY mi.issue_date DESC, mi.created_at DESC LIMIT 5
  `).all().map((r) => ({
    Issue_ID: r.issue_id,
    Indent_Issue_Date: displayDate(r.issue_date),
    Indent_Issue_Date_ISO: r.issue_date,
    Indent_No: r.indent_no || '',
    Department_Name: r.department_name || '',
    Received_By: r.received_by || '',
    EDP_No: r.edp_no || '',
    Item_Name: r.item_name || '',
    Unit: r.unit || '',
    Issued_Qty: round3(r.issued_qty)
  }));

  return {
    // New dashboard payload
    range: { from, to, fromDisplay: displayDate(from), toDisplay: displayDate(to) },
    selectedUnit,
    availableUnits,
    summaryCards: { totalItems, healthy, low, out },
    movementByMonth,
    categoryStock: { rows: categoryStock, totalHealthy, totalItems },
    departmentConsumption: { rows: departmentConsumption, ...departmentConsumptionMeta },
    indentStatus: indentStatusCounts,
    recentMovement: recentMovementLimited,
    lowStockAlerts,
    lowStockAlertCount: low,
    // Backward-compatible payload
    stock: { rows: stockData.rows, summary },
    alertData,
    today: {
      date: displayDate(todayIso),
      receivedEntries: countDocsOn(receivedAll, 'received_date', 'receipt_id', todayIso),
      issueEntries: countDocsOn(issuedAll, 'issue_date', 'issue_id', todayIso),
      purchaseIndentEntries: db.prepare("SELECT COUNT(*) AS c FROM purchase_indents WHERE indent_date = ?").get(todayIso).c || 0
    },
    recentTransactions: { received: recentReceivedCompat, issues: recentIssuesCompat }
  };
}

module.exports = { getDashboardData };
