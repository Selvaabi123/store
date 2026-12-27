'use strict';

const express = require('express');
const config = require('../config');
const { ROLE_PERMISSIONS, getDb } = require('../db');
const { ApiError, fail } = require('../utils/validate');
const { Intl } = global;

const users = require('../auth/users');
const items = require('../services/items');
const masters = require('../services/masters');
const purchases = require('../services/purchases');
const receipts = require('../services/receipts');
const issues = require('../services/issues');
const stock = require('../services/stock');
const alerts = require('../services/alerts');
const dashboard = require('../services/dashboard');
const reports = require('../services/reports');
const settings = require('../services/settings');
const backup = require('../services/backup');
const audit = require('../services/audit');

const API_FUNCTIONS = [
  'addDepartment', 'addItem', 'addSupplier', 'addUser', 'backupDatabase', 'createPurchaseIndent',
  'exportReport', 'getAuditLogs', 'getCurrentUser', 'getDashboardData', 'getDataQualityReport',
  'getDepartmentWiseReport', 'getDepartments', 'getItemTransactionHistory', 'getItems',
  'getMaterialIssueHistory', 'getMaterialReceivedHistory', 'getNextNumbers', 'getPODetails',
  'getPOWiseReceivedReport', 'getPurchaseIndentDetails', 'getPurchaseIndents', 'getSettings',
  'getStockAlerts', 'getStockBalance', 'getSuppliers', 'getUsers', 'importItems',
  'initializeDatabase', 'repairDatabase', 'saveMaterialIssue', 'saveMaterialReceived',
  'saveSettings', 'setupDailyBackup', 'updateDepartment', 'updateItem', 'updatePurchaseIndent',
  'updateStockAlertQuantity', 'updateSupplier', 'updateUser'
];

const PERMISSIONS = {
  addDepartment: 'masters.write', addItem: 'items.write', addSupplier: 'masters.write',
  addUser: 'users.manage', backupDatabase: 'backup.manage', createPurchaseIndent: 'transactions.write',
  exportReport: 'reports.read', getAuditLogs: 'audit.read', getDashboardData: 'dashboard.read',
  getDataQualityReport: 'backup.manage', getDepartmentWiseReport: 'reports.read',
  getDepartments: 'items.read', getItemTransactionHistory: 'reports.read', getItems: 'items.read',
  getMaterialIssueHistory: 'reports.read', getMaterialReceivedHistory: 'reports.read',
  getNextNumbers: 'items.read', getPODetails: 'reports.read', getPOWiseReceivedReport: 'reports.read',
  getPurchaseIndentDetails: 'items.read', getPurchaseIndents: 'items.read', getSettings: 'items.read',
  getStockAlerts: 'items.read', getStockBalance: 'items.read', getSuppliers: 'items.read',
  getUsers: 'users.manage', importItems: 'items.write', initializeDatabase: 'backup.manage',
  repairDatabase: 'backup.manage', saveMaterialIssue: 'transactions.write',
  saveMaterialReceived: 'transactions.write', saveSettings: 'settings.manage',
  setupDailyBackup: 'backup.manage', updateDepartment: 'masters.write', updateItem: 'items.write',
  updatePurchaseIndent: 'transactions.write', updateStockAlertQuantity: 'alerts.write',
  updateSupplier: 'masters.write', updateUser: 'users.manage'
};

function timeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (error) {
    return 'UTC';
  }
}

function actorFrom(req) {
  return {
    id: req.user && (req.user.id || req.user.user_id),
    email: req.user ? req.user.email : '',
    name: req.user ? req.user.name : '',
    role: req.user ? req.user.role : ''
  };
}

function checkPermission(fn, req) {
  if (fn === 'getCurrentUser') return;
  if (!req.user) fail(401, 'AUTH_REQUIRED', 'Sign in to continue.');
  const required = PERMISSIONS[fn];
  if (!required) return;
  if (req.user.role !== 'Admin' && !ROLE_PERMISSIONS[req.user.role]) {
    fail(403, 'FORBIDDEN', 'Your role does not allow this action.');
  }
  if (!(ROLE_PERMISSIONS[req.user.role] || []).includes(required)) {
    fail(403, 'FORBIDDEN', 'Your role does not allow this action.');
  }
}

async function dispatch(fn, rawArgs, req) {
  if (!API_FUNCTIONS.includes(fn)) fail(403, 'FORBIDDEN', 'Function "' + fn + '" is not permitted.');
  checkPermission(fn, req);
  const args = Array.isArray(rawArgs) ? rawArgs : [];
  const actor = actorFrom(req);
  switch (fn) {
    case 'getCurrentUser':
      if (!req.user || !req.session) {
        return getDb().prepare('SELECT COUNT(*) AS count FROM users').get().count === 0
          ? { needsSetup: true, app: config.app, timeZone: timeZone(), version: config.app.version }
          : { needsAuth: true, app: config.app, timeZone: timeZone(), version: config.app.version };
      }
      return { ...users.me(req.user, req.session.csrfToken), timeZone: timeZone(), version: config.app.version };
    case 'addDepartment':
      return masters.addDepartment(args[0], actor);
    case 'addItem':
      return items.addItem(args[0], actor);
    case 'addSupplier':
      return masters.addSupplier(args[0], actor);
    case 'addUser':
      return users.addUser(args[0], actor);
    case 'backupDatabase':
      return backup.createBackup(actor);
    case 'createPurchaseIndent':
      return purchases.createPurchaseIndent(args[0], actor);
    case 'exportReport':
      return reports.exportReport(args[0], actor);
    case 'getAuditLogs':
      return audit.getAuditLogs(args[0]);
    case 'getDashboardData':
      return dashboard.getDashboardData(args);
    case 'getDataQualityReport':
      return settings.getDataQualityReport(actor);
    case 'getDepartmentWiseReport':
      return reports.getDepartmentWiseReport(args[0]);
    case 'getDepartments':
      return masters.getDepartments(args[0]);
    case 'getItemTransactionHistory':
      return stock.getItemTransactionHistory(args[0], args[1], args[2]) ||
        { EDP_No: String(args[0] || ''), Item_Name: '', Category: '', Unit: '',
          Opening_Stock: 0, Opening_Balance: 0, Closing_Balance: 0, Rows: [] };
    case 'getItems':
      return items.listItems(args[0]);
    case 'getMaterialIssueHistory':
      return issues.getMaterialIssueHistory(args[0]);
    case 'getMaterialReceivedHistory':
      return receipts.getMaterialReceivedHistory(args[0]);
    case 'getNextNumbers':
      return items.nextNumbers();
    case 'getPODetails':
      return receipts.getPODetails(args[0]);
    case 'getPOWiseReceivedReport':
      return reports.getPOWiseReceivedReport(args[0]);
    case 'getPurchaseIndentDetails':
      return purchases.getPurchaseIndentDetails(args[0]);
    case 'getPurchaseIndents':
      return purchases.getPurchaseIndents(args[0]);
    case 'getSettings':
      return settings.getSettings();
    case 'getStockAlerts':
      return alerts.getStockAlerts(args[0]);
    case 'getStockBalance':
      return stock.getStockBalance(args[0]);
    case 'getSuppliers':
      return masters.getSuppliers(args[0]);
    case 'getUsers':
      return users.listUsers();
    case 'importItems':
      return items.importItems(args[0], actor);
    case 'initializeDatabase':
      return settings.initializeDatabase(actor);
    case 'repairDatabase':
      return settings.repairDatabase(actor);
    case 'saveMaterialIssue':
      return issues.saveMaterialIssue(args[0], actor);
    case 'saveMaterialReceived':
      return receipts.saveMaterialReceived(args[0], actor);
    case 'saveSettings':
      return settings.saveSettings(args[0], actor);
    case 'setupDailyBackup':
      return settings.setupDailyBackup(args[0], actor);
    case 'updateDepartment':
      return masters.updateDepartment(args[0], args[1], actor);
    case 'updateItem':
      return items.updateItem(args[0], args[1], actor);
    case 'updatePurchaseIndent':
      return purchases.updatePurchaseIndent(args[0], args[1], actor);
    case 'updateStockAlertQuantity':
      return alerts.updateStockAlertQuantity(args[0], args[1], args[2], actor);
    case 'updateSupplier':
      return masters.updateSupplier(args[0], args[1], actor);
    case 'updateUser':
      return users.updateUser(args[0], args[1], actor);
    default:
      fail(404, 'NOT_IMPLEMENTED', 'Function "' + fn + '" is not implemented.');
      return null;
  }
}

function sendError(res, error) {
  if (error instanceof ApiError) {
    return res.status(error.status).json({
      ok: false, code: error.code, error: error.message, message: error.message, data: error.data
    });
  }
  if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) {
    return res.status(409).json({ ok: false, code: 'DUPLICATE', error: 'A record with these values already exists.', message: 'A record with these values already exists.' });
  }
  console.error('[api]', error);
  return res.status(500).json({ ok: false, code: 'INTERNAL', error: error.message || 'Internal server error.', message: error.message || 'Internal server error.' });
}

const router = express.Router();

async function handleInvoke(req, res) {
  try {
    const fn = req.body && req.body.fn;
    const args = req.body && req.body.args;
    if (!fn || typeof fn !== 'string') fail(400, 'VALIDATION', 'A valid function name is required.');
    const data = await dispatch(fn, args, req);
    return res.json({ ok: true, data });
  } catch (error) {
    return sendError(res, error);
  }
}

router.post('/invoke', handleInvoke);
router.post('/', handleInvoke);
router.get('/functions', (req, res) => res.json({ ok: true, data: API_FUNCTIONS }));

module.exports = router;
module.exports.dispatch = dispatch;
module.exports.sendError = sendError;
module.exports.API_FUNCTIONS = API_FUNCTIONS;
