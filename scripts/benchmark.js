'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'srm-bench-'));
const dbPath = path.join(tmp, 'srm.db');
const backupDir = path.join(tmp, 'backups');
// Set every storage path before loading application configuration.
process.env.DATA_DIR = tmp;
process.env.DB_PATH = dbPath;
process.env.BACKUP_DIR = backupDir;
process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');
process.env.BACKUP_ENABLED = 'false';
const { API_FUNCTIONS } = require('../server/api/registry');
let server = null;
let base = '';
let cookie = '';
let csrfToken = '';
const results = new Map();
const seed = {};

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function request(method, endpoint, body, useCsrf) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (useCsrf && csrfToken) headers['x-csrf-token'] = csrfToken;
  const response = await fetch(base + endpoint, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let payload = null;
  try { payload = JSON.parse(text); } catch (error) { payload = null; }
  if (!response.ok || !payload || payload.ok === false) {
    throw new Error((payload && (payload.error || payload.message)) || text || ('HTTP ' + response.status));
  }
  return { payload, headers: response.headers };
}

async function invoke(fn, args, useCsrf) {
  const response = await request('POST', '/api/invoke', { fn, args: Array.isArray(args) ? args : (args === undefined ? [] : [args]) }, useCsrf !== false);
  return response.payload.data;
}

function argsFor(fn) {
  const today = new Date().toISOString().slice(0, 10);
  const map = {
    addDepartment: [{ code: 'B2', name: 'Benchmark Dept Two', contactPerson: 'Bench', active: true }],
    addItem: [{ edpNo: 'EDP/9002', itemName: 'Benchmark Gloves', category: 'Consumables', unit: 'Box', openingStock: '5', alertQty: '2', alertEnabled: true, active: true }],
    addSupplier: [{ name: 'Benchmark Supplier', contactPerson: 'Bench', phone: '0400000002', email: 'bench@example.test', address: 'Bench', active: true }],
    addUser: [{ name: 'Benchmark User', email: 'bench-user@example.test', password: 'BenchmarkPassword1', role: 'Store User', active: true }],
    backupDatabase: [],
    createPurchaseIndent: [{ date: today, remarks: 'Benchmark indent', items: [{ edpNo: 'EDP/9002', requestedQty: '10' }] }],
    exportReport: [{ filename: 'Benchmark.csv', headers: ['EDP', 'Item'], rows: [{ EDP: 'EDP/9001', Item: 'Benchmark Mask' }] }],
    getAuditLogs: [{ limit: 50 }],
    getCurrentUser: [],
    getDashboardData: [{ todayKey: today }],
    getDataQualityReport: [],
    getDepartmentWiseReport: [{ from: '2026-01-01', to: today }],
    getDepartments: [{}],
    getItemTransactionHistory: ['EDP/9001', '2026-01-01', today],
    getItems: [{}],
    getMaterialIssueHistory: [{}],
    getMaterialReceivedHistory: [{}],
    getNextNumbers: [],
    getPODetails: ['PO/2002'],
    getPOWiseReceivedReport: [{ from: '2026-01-01', to: today }],
    getPurchaseIndentDetails: [seed.pi.Purchase_Indent_ID],
    getPurchaseIndents: [{}],
    getSettings: [],
    getStockAlerts: [{}],
    getStockBalance: [{}],
    getSuppliers: [{}],
    getUsers: [],
    importItems: [[{ EDP_No: 'EDP/9003', Item_Name: 'Benchmark Gauze', Category: 'Consumables', Unit: 'Pcs', Opening_Stock: '3', Alert_Qty: '1' }]],
    initializeDatabase: [],
    repairDatabase: [],
    saveMaterialIssue: [{ submissionId: 'bench-mi-2', issueDate: today, indentNo: 'IND/2002', departmentId: seed.department.departmentId, receivedBy: 'Bench User', remarks: 'Benchmark issue', items: [{ edpNo: 'EDP/9002', issuedQty: '2' }] }],
    saveMaterialReceived: [{ submissionId: 'bench-mr-2', receivedDate: today, poNo: 'PO/2002', invoiceNo: 'INV/2002', supplierId: seed.supplier.supplierId, remarks: 'Benchmark receipt', items: [{ edpNo: 'EDP/9002', receivedQty: '10', purchaseIndentItemId: results.get('createPurchaseIndent') && results.get('createPurchaseIndent').Items && results.get('createPurchaseIndent').Items[0] && results.get('createPurchaseIndent').Items[0].Purchase_Indent_Item_ID }] }],
    saveSettings: [{ COMPANY_NAME: 'SRM MEDICAL STORE', DEFAULT_PAGE_SIZE: '15', AUTO_EDP_ENABLED: 'true' }],
    setupDailyBackup: [{ BACKUP_TIME: '23:30' }],
    updateDepartment: [seed.department.departmentId, { code: 'BENCH', name: 'Benchmark Dept', contactPerson: 'Bench', active: true }],
    updateItem: [seed.item.itemId, { edpNo: 'EDP/9001', itemName: 'Benchmark Mask', category: 'Consumables', unit: 'Box', openingStock: '10', alertQty: '2', alertEnabled: true, active: true }],
    updatePurchaseIndent: [seed.pi.Purchase_Indent_ID, { date: today, remarks: 'Updated benchmark indent', purchaseIndentNo: seed.pi.Purchase_Indent_No, items: (seed.pi.Items || []).map((line) => ({ purchaseIndentItemId: line.Purchase_Indent_Item_ID, edpNo: line.EDP_No, requestedQty: line.Requested_Qty, remarks: line.Remarks || '' })) }],
    updateStockAlertQuantity: ['EDP/9001', '3', true],
    updateSupplier: [seed.supplier.supplierId, { name: 'Bench Supplier', contactPerson: 'Bench', phone: '0400000002', email: 'bench@example.test', address: 'Bench', active: true }],
    updateUser: [results.get('addUser') && results.get('addUser').userId, { name: 'Benchmark User Updated', role: 'Store User', active: true }]
  };
  return map[fn] || [];
}

async function waitForHealth() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(base + '/api/health');
      if (response.ok) return;
    } catch (error) {
      await sleep(100);
    }
  }
  throw new Error('Server did not become healthy.');
}

async function main() {
  const port = await freePort();
  base = 'http://127.0.0.1:' + port;
  server = spawn(process.execPath, ['server/index.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: tmp,
      BACKUP_ENABLED: 'false',
      SESSION_COOKIE_NAME: 'srm_session',
      DB_PATH: dbPath,
      BACKUP_DIR: backupDir,
      BCRYPT_ROUNDS: '10',
      SESSION_SECRET: crypto.randomBytes(32).toString('hex')
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverOutput = '';
  server.stdout.on('data', (chunk) => { serverOutput += chunk.toString('utf8'); });
  server.stderr.on('data', (chunk) => { serverOutput += chunk.toString('utf8'); });

  await waitForHealth();
  const setup = await request('POST', '/api/auth/setup', {
    name: 'Benchmark Admin', email: 'bench-admin@example.test', password: 'BenchmarkAdmin1'
  }, false);
  const rawCookie = setup.headers.get('set-cookie') || '';
  const match = rawCookie.match(/srm_session=([^;]+)/);
  if (!match) throw new Error('Session cookie missing from setup response.');
  cookie = 'srm_session=' + match[1];
  csrfToken = setup.payload.data.csrfToken;

  const today = new Date().toISOString().slice(0, 10);
  seed.department = await invoke('addDepartment', { code: 'BENCH', name: 'Benchmark Dept', contactPerson: 'Bench', active: true });
  seed.supplier = await invoke('addSupplier', { name: 'Bench Supplier', contactPerson: 'Bench', phone: '0400000001', email: 'bench-supplier@example.test', address: 'Bench', active: true });
  seed.item = await invoke('addItem', { edpNo: 'EDP/9001', itemName: 'Benchmark Mask', category: 'Consumables', unit: 'Box', openingStock: '10', alertQty: '2', alertEnabled: true, active: true });
  seed.pi = await invoke('createPurchaseIndent', { date: today, remarks: 'Seed indent', items: [{ edpNo: 'EDP/9001', requestedQty: '20' }] });
  await invoke('saveMaterialReceived', {
    submissionId: 'bench-mr-1', receivedDate: today, poNo: 'PO/1002', invoiceNo: 'INV/1002',
    supplierId: seed.supplier.supplierId, purchaseIndentId: seed.pi.Purchase_Indent_ID, remarks: 'Seed receipt',
    items: [{ edpNo: 'EDP/9001', receivedQty: '20', purchaseIndentItemId: seed.pi.Items[0].Purchase_Indent_Item_ID }]
  });
  await invoke('saveMaterialIssue', {
    submissionId: 'bench-mi-1', issueDate: today, indentNo: 'IND/1002', departmentId: seed.department.departmentId,
    receivedBy: 'Bench User', remarks: 'Seed issue', items: [{ edpNo: 'EDP/9001', issuedQty: '5' }]
  });

  const timings = [];
  for (const fn of API_FUNCTIONS) {
    const started = performance.now();
    try {
      const data = await invoke(fn, argsFor(fn));
      results.set(fn, data);
      timings.push({ fn, ok: true, ms: Math.round((performance.now() - started) * 100) / 100 });
    } catch (error) {
      timings.push({ fn, ok: false, ms: Math.round((performance.now() - started) * 100) / 100, error: error.message });
    }
  }

  const passed = timings.filter((entry) => entry.ok).length;
  const failed = timings.filter((entry) => !entry.ok);
  const untested = API_FUNCTIONS.length - timings.length;
  timings.forEach((entry) => {
    console.log(entry.fn.padEnd(30) + String(entry.ms).padStart(8) + 'ms  ' + (entry.ok ? 'PASS' : 'FAIL ' + entry.error));
  });
  const average = timings.length ? Math.round((timings.reduce((sum, entry) => sum + entry.ms, 0) / timings.length) * 100) / 100 : 0;
  console.log('API_BENCHMARK total=' + API_FUNCTIONS.length + ' passed=' + passed + ' failed=' + failed.length + ' untested=' + untested + ' average_ms=' + average);
  if (failed.length) {
    console.log('FAILURES=' + failed.map((entry) => entry.fn + ': ' + entry.error).join(' | '));
  }
  if (!serverOutput.includes('SRM Medical Store running')) console.log(serverOutput.trim());
  if (failed.length || untested) process.exitCode = 1;
}

main().catch((error) => {
  console.error('Benchmark failed: ' + (error.message || error));
  process.exitCode = 1;
}).finally(() => {
  if (server) server.kill('SIGTERM');
  fs.rmSync(tmp, { recursive: true, force: true });
});
