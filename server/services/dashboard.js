'use strict';

const { normalizeDate, displayDate } = require('../utils/dates');
const stock = require('./stock');
const alertsService = require('./alerts');
const receipts = require('./receipts');
const issues = require('./issues');
const purchases = require('./purchases');

function localToday() {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
}

function countOn(rows, key, today) {
  return rows.filter((row) => String(row[key] || '') === today).length;
}

function countDocumentsOn(rows, dateKey, idKey, today) {
  return new Set(rows.filter((row) => String(row[dateKey] || '') === today).map((row) => row[idKey])).size;
}

function getDashboardData(args) {
  const filter = (Array.isArray(args) && args[0]) || {};
  const today = normalizeDate(filter.todayKey) || localToday();
  const stockData = stock.getStockBalance();
  const alertData = alertsService.getStockAlerts({});
  const received = receipts.getMaterialReceivedHistory({ all: true });
  const issued = issues.getMaterialIssueHistory({ all: true });
  const indents = purchases.getPurchaseIndents({});
  return {
    stock: { rows: stockData.rows, summary: stockData.summary },
    alertData,
    today: {
      date: displayDate(today),
      receivedEntries: countDocumentsOn(received, 'Received_Date_ISO', 'Receipt_ID', today),
      issueEntries: countDocumentsOn(issued, 'Indent_Issue_Date_ISO', 'Issue_ID', today),
      purchaseIndentEntries: indents.filter((row) => String(row.Purchase_Indent_Date) === displayDate(today)).length
    },
    recentTransactions: { received: received.slice(0, 5), issues: issued.slice(0, 5) }
  };
}

module.exports = { getDashboardData };
