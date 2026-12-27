'use strict';

const { getDb, id, audit } = require('../db');
const { text, boolean, fail, like } = require('../utils/validate');
const { nowStamp, displayDate } = require('../utils/dates');

function mapDepartment(row) {
  return {
    Department_ID: row.department_id,
    Department_Code: row.department_code,
    Department_Name: row.department_name,
    Contact_Person: row.contact_person,
    Active: Number(row.active) === 1,
    Created_At: row.created_at
  };
}

function mapSupplier(row) {
  return {
    Supplier_ID: row.supplier_id,
    Supplier_Name: row.supplier_name,
    Contact_Person: row.contact_person,
    Phone: row.phone,
    Email: row.email,
    Address: row.address,
    Active: Number(row.active) === 1,
    Created_At: row.created_at
  };
}

function getDepartments(filters) {
  const f = filters || {};
  const where = [];
  const params = {};
  if (f.search) { where.push('(LOWER(department_name) LIKE @search OR LOWER(department_code) LIKE @search OR LOWER(contact_person) LIKE @search)'); params.search = like(f.search); }
  if (f.active === true || f.active === 'true') where.push('active = 1');
  if (f.active === false || f.active === 'false') where.push('active = 0');
  const sql = 'SELECT * FROM departments' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY department_name COLLATE NOCASE';
  return getDb().prepare(sql).all(params).map(mapDepartment);
}

function getSuppliers(filters) {
  const f = filters || {};
  const where = [];
  const params = {};
  if (f.search) { where.push('(LOWER(supplier_name) LIKE @search OR LOWER(contact_person) LIKE @search OR LOWER(phone) LIKE @search OR LOWER(email) LIKE @search)'); params.search = like(f.search); }
  if (f.active === true || f.active === 'true') where.push('active = 1');
  if (f.active === false || f.active === 'false') where.push('active = 0');
  const sql = 'SELECT * FROM suppliers' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY supplier_name COLLATE NOCASE';
  return getDb().prepare(sql).all(params).map(mapSupplier);
}

function departmentPayload(payload) {
  return {
    code: text(payload && payload.code, 'Department code', { required: true, max: 40 }),
    name: text(payload && payload.name, 'Department name', { required: true, max: 180 }),
    contactPerson: text(payload && payload.contactPerson, 'Contact person', { max: 120 }),
    active: payload && payload.active === undefined ? true : boolean(payload.active)
  };
}

function supplierPayload(payload) {
  return {
    name: text(payload && payload.name, 'Supplier name', { required: true, max: 180 }),
    contactPerson: text(payload && payload.contactPerson, 'Contact person', { max: 120 }),
    phone: text(payload && payload.phone, 'Phone', { max: 60 }),
    email: text(payload && payload.email, 'Email', { max: 120 }),
    address: text(payload && payload.address, 'Address', { max: 500 }),
    active: payload && payload.active === undefined ? true : boolean(payload.active)
  };
}

function addDepartment(payload, actor) {
  const db = getDb();
  const values = departmentPayload(payload);
  if (db.prepare('SELECT 1 FROM departments WHERE department_code = ? COLLATE NOCASE').get(values.code)) fail(409, 'DUPLICATE', 'Department code already exists.');
  if (db.prepare('SELECT 1 FROM departments WHERE department_name = ? COLLATE NOCASE').get(values.name)) fail(409, 'DUPLICATE', 'Department name already exists.');
  const departmentId = id('dep');
  const stamp = nowStamp();
  db.transaction(() => {
    db.prepare(`INSERT INTO departments (department_id, department_code, department_name, contact_person, active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(departmentId, values.code, values.name, values.contactPerson, values.active ? 1 : 0, stamp, stamp);
    audit(db, { userEmail: actor.email, action: 'DEPARTMENT_ADDED', module: 'Department Master', recordId: departmentId, newValue: values });
  })();
  return { departmentId };
}

function updateDepartment(departmentId, payload, actor) {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM departments WHERE department_id = ?').get(departmentId);
  if (!existing) fail(404, 'NOT_FOUND', 'Department not found.');
  const values = departmentPayload(payload);
  if (db.prepare('SELECT 1 FROM departments WHERE department_code = ? COLLATE NOCASE AND department_id <> ?').get(values.code, departmentId)) fail(409, 'DUPLICATE', 'Department code already exists.');
  if (db.prepare('SELECT 1 FROM departments WHERE department_name = ? COLLATE NOCASE AND department_id <> ?').get(values.name, departmentId)) fail(409, 'DUPLICATE', 'Department name already exists.');
  db.transaction(() => {
    db.prepare(`UPDATE departments SET department_code = ?, department_name = ?, contact_person = ?, active = ?, updated_at = ? WHERE department_id = ?`)
      .run(values.code, values.name, values.contactPerson, values.active ? 1 : 0, nowStamp(), departmentId);
    audit(db, { userEmail: actor.email, action: 'DEPARTMENT_UPDATED', module: 'Department Master', recordId: departmentId, oldValue: mapDepartment(existing), newValue: values });
  })();
  return { departmentId };
}

function addSupplier(payload, actor) {
  const db = getDb();
  const values = supplierPayload(payload);
  if (db.prepare('SELECT 1 FROM suppliers WHERE supplier_name = ? COLLATE NOCASE').get(values.name)) fail(409, 'DUPLICATE', 'Supplier name already exists.');
  const supplierId = id('sup');
  const stamp = nowStamp();
  db.transaction(() => {
    db.prepare(`INSERT INTO suppliers (supplier_id, supplier_name, contact_person, phone, email, address, active, created_at, updated_at)
      VALUES (@supplier_id, @supplier_name, @contact_person, @phone, @email, @address, @active, @created_at, @updated_at)`)
      .run({ supplier_id: supplierId, supplier_name: values.name, contact_person: values.contactPerson,
        phone: values.phone, email: values.email, address: values.address, active: values.active ? 1 : 0,
        created_at: stamp, updated_at: stamp });
    audit(db, { userEmail: actor.email, action: 'SUPPLIER_ADDED', module: 'Supplier Master', recordId: supplierId, newValue: values });
  })();
  return { supplierId };
}

function updateSupplier(supplierId, payload, actor) {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM suppliers WHERE supplier_id = ?').get(supplierId);
  if (!existing) fail(404, 'NOT_FOUND', 'Supplier not found.');
  const values = supplierPayload(payload);
  if (db.prepare('SELECT 1 FROM suppliers WHERE supplier_name = ? COLLATE NOCASE AND supplier_id <> ?').get(values.name, supplierId)) fail(409, 'DUPLICATE', 'Supplier name already exists.');
  db.transaction(() => {
    db.prepare(`UPDATE suppliers SET supplier_name = @supplier_name, contact_person = @contact_person, phone = @phone,
      email = @email, address = @address, active = @active, updated_at = @updated_at WHERE supplier_id = @supplier_id`)
      .run({ supplier_id: supplierId, supplier_name: values.name, contact_person: values.contactPerson,
        phone: values.phone, email: values.email, address: values.address, active: values.active ? 1 : 0, updated_at: nowStamp() });
    audit(db, { userEmail: actor.email, action: 'SUPPLIER_UPDATED', module: 'Supplier Master', recordId: supplierId, oldValue: mapSupplier(existing), newValue: values });
  })();
  return { supplierId };
}

module.exports = {
  getDepartments, getSuppliers, addDepartment, updateDepartment, addSupplier, updateSupplier,
  mapDepartment, mapSupplier
};
