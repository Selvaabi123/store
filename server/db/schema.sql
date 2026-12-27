-- SRM MEDICAL STORE relational schema
-- Migrations are additive and safe to run on every startup.

CREATE TABLE IF NOT EXISTS migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS roles (
  name TEXT PRIMARY KEY,
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS permissions (
  name TEXT PRIMARY KEY,
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role TEXT NOT NULL REFERENCES roles(name) ON DELETE CASCADE,
  permission TEXT NOT NULL REFERENCES permissions(name) ON DELETE CASCADE,
  PRIMARY KEY (role, permission)
);

CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL REFERENCES roles(name),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS items (
  item_id TEXT PRIMARY KEY,
  edp_no TEXT NOT NULL COLLATE NOCASE UNIQUE,
  item_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  unit TEXT NOT NULL DEFAULT 'Pcs',
  opening_stock REAL NOT NULL DEFAULT 0 CHECK (opening_stock >= 0),
  alert_qty REAL NOT NULL DEFAULT 0 CHECK (alert_qty >= 0),
  alert_enabled INTEGER NOT NULL DEFAULT 1 CHECK (alert_enabled IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_category ON items(category);
CREATE INDEX IF NOT EXISTS idx_items_active ON items(active);
CREATE INDEX IF NOT EXISTS idx_items_name ON items(item_name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS departments (
  department_id TEXT PRIMARY KEY,
  department_code TEXT NOT NULL COLLATE NOCASE UNIQUE,
  department_name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  contact_person TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_departments_active ON departments(active);

CREATE TABLE IF NOT EXISTS suppliers (
  supplier_id TEXT PRIMARY KEY,
  supplier_name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  contact_person TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_suppliers_active ON suppliers(active);

CREATE TABLE IF NOT EXISTS purchase_indents (
  indent_id TEXT PRIMARY KEY,
  indent_no TEXT NOT NULL COLLATE NOCASE UNIQUE,
  indent_date TEXT NOT NULL,
  remarks TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pi_date ON purchase_indents(indent_date);
CREATE INDEX IF NOT EXISTS idx_pi_created_by ON purchase_indents(created_by);

CREATE TABLE IF NOT EXISTS purchase_indent_items (
  indent_item_id TEXT PRIMARY KEY,
  indent_id TEXT NOT NULL REFERENCES purchase_indents(indent_id) ON DELETE CASCADE,
  edp_no TEXT NOT NULL COLLATE NOCASE REFERENCES items(edp_no),
  requested_qty REAL NOT NULL CHECK (requested_qty > 0),
  stock_at_request REAL NOT NULL DEFAULT 0,
  remarks TEXT NOT NULL DEFAULT '',
  UNIQUE (indent_id, edp_no)
);
CREATE INDEX IF NOT EXISTS idx_pi_items_edp ON purchase_indent_items(edp_no);

CREATE TABLE IF NOT EXISTS material_received (
  receipt_id TEXT PRIMARY KEY,
  received_date TEXT NOT NULL,
  po_no TEXT NOT NULL,
  invoice_no TEXT NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES suppliers(supplier_id),
  remarks TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_received_date ON material_received(received_date);
CREATE INDEX IF NOT EXISTS idx_received_po ON material_received(po_no COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_received_supplier ON material_received(supplier_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_received_invoice_unique
  ON material_received(supplier_id, invoice_no COLLATE NOCASE) WHERE invoice_no <> '';

CREATE TABLE IF NOT EXISTS material_received_items (
  receipt_item_id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL REFERENCES material_received(receipt_id) ON DELETE CASCADE,
  indent_item_id TEXT REFERENCES purchase_indent_items(indent_item_id),
  edp_no TEXT NOT NULL COLLATE NOCASE REFERENCES items(edp_no),
  received_qty REAL NOT NULL CHECK (received_qty > 0)
);
CREATE INDEX IF NOT EXISTS idx_received_items_edp ON material_received_items(edp_no);
CREATE INDEX IF NOT EXISTS idx_received_items_indent ON material_received_items(indent_item_id);

CREATE TABLE IF NOT EXISTS material_issues (
  issue_id TEXT PRIMARY KEY,
  indent_no TEXT NOT NULL COLLATE NOCASE UNIQUE,
  issue_date TEXT NOT NULL,
  department_id TEXT NOT NULL REFERENCES departments(department_id),
  received_by TEXT NOT NULL DEFAULT '',
  remarks TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_issues_date ON material_issues(issue_date);
CREATE INDEX IF NOT EXISTS idx_issues_department ON material_issues(department_id);

CREATE TABLE IF NOT EXISTS material_issue_items (
  issue_item_id TEXT PRIMARY KEY,
  issue_id TEXT NOT NULL REFERENCES material_issues(issue_id) ON DELETE CASCADE,
  edp_no TEXT NOT NULL COLLATE NOCASE REFERENCES items(edp_no),
  available_qty_before REAL NOT NULL DEFAULT 0,
  issued_qty REAL NOT NULL CHECK (issued_qty > 0),
  balance_qty_after REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_issue_items_edp ON material_issue_items(edp_no);

CREATE TABLE IF NOT EXISTS stock_balance (
  edp_no TEXT PRIMARY KEY COLLATE NOCASE REFERENCES items(edp_no) ON DELETE CASCADE,
  opening_stock REAL NOT NULL DEFAULT 0,
  total_received REAL NOT NULL DEFAULT 0,
  total_issued REAL NOT NULL DEFAULT 0,
  available_stock REAL NOT NULL DEFAULT 0,
  last_received_date TEXT NOT NULL DEFAULT '',
  last_issued_date TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_alerts (
  alert_id TEXT PRIMARY KEY,
  edp_no TEXT NOT NULL COLLATE NOCASE REFERENCES items(edp_no) ON DELETE CASCADE,
  alert_qty REAL NOT NULL DEFAULT 0,
  alert_triggered_at TEXT NOT NULL,
  purchase_indent_item_id TEXT REFERENCES purchase_indent_items(indent_item_id),
  resolved_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_alerts_edp ON stock_alerts(edp_no);
CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_one_active
  ON stock_alerts(edp_no) WHERE resolved_at = '';

CREATE TABLE IF NOT EXISTS alert_pi_links (
  link_id TEXT PRIMARY KEY,
  alert_id TEXT NOT NULL REFERENCES stock_alerts(alert_id) ON DELETE CASCADE,
  indent_id TEXT NOT NULL REFERENCES purchase_indents(indent_id) ON DELETE CASCADE,
  indent_no TEXT NOT NULL,
  indent_date TEXT NOT NULL,
  requested_qty REAL NOT NULL DEFAULT 0,
  linked_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alert_links_alert ON alert_pi_links(alert_id);
CREATE INDEX IF NOT EXISTS idx_alert_links_indent ON alert_pi_links(indent_id);

CREATE TABLE IF NOT EXISTS settings (
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS audit_logs (
  log_id TEXT PRIMARY KEY,
  user_email TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  module TEXT NOT NULL,
  record_id TEXT NOT NULL DEFAULT '',
  old_value TEXT NOT NULL DEFAULT '',
  new_value TEXT NOT NULL DEFAULT '',
  timestamp TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp);
CREATE INDEX IF NOT EXISTS idx_audit_module ON audit_logs(module);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_email);

CREATE TABLE IF NOT EXISTS submissions (
  module TEXT NOT NULL,
  submission_id TEXT NOT NULL,
  record_id TEXT NOT NULL DEFAULT '',
  user_email TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (module, submission_id)
);

CREATE TABLE IF NOT EXISTS backups (
  backup_id TEXT PRIMARY KEY,
  filename TEXT NOT NULL UNIQUE,
  file_path TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  integrity TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  verified_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_backups_created ON backups(created_at);

-- Only scheduled backups created by this version are eligible for retention.
CREATE TABLE IF NOT EXISTS scheduled_backups (
  backup_id TEXT PRIMARY KEY REFERENCES backups(backup_id) ON DELETE CASCADE
);
