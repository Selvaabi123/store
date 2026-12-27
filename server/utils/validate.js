'use strict';

const { normalizeDate } = require('./dates');

class ApiError extends Error {
  constructor(status, code, message, data) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

function fail(status, code, message, data) { throw new ApiError(status, code, message, data); }

function text(value, label, options) {
  const opts = options || {};
  const result = String(value == null ? '' : value).trim();
  if (opts.required && !result) fail(400, 'VALIDATION', label + ' is required.');
  if (opts.max && result.length > opts.max) fail(400, 'VALIDATION', label + ' must be at most ' + opts.max + ' characters.');
  if (opts.lower) return result.toLowerCase();
  return result;
}

function number(value, label, options) {
  const opts = options || {};
  const raw = String(value == null ? '' : value).replace(/,/g, '').trim();
  if (!raw) {
    if (opts.required) fail(400, 'VALIDATION', label + ' is required.');
    return 0;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) fail(400, 'VALIDATION', label + ' must be a number.');
  const rounded = Math.round((parsed + Number.EPSILON) * 1000) / 1000;
  if (opts.positive && rounded <= 0) fail(400, 'VALIDATION', label + ' must be greater than zero.');
  if (opts.min !== undefined && rounded < opts.min) fail(400, 'VALIDATION', label + ' must be at least ' + opts.min + '.');
  if (opts.max !== undefined && rounded > opts.max) fail(400, 'VALIDATION', label + ' must be at most ' + opts.max + '.');
  return rounded;
}

function date(value, label, options) {
  const opts = options || {};
  const result = normalizeDate(value);
  if (!result && opts.required) fail(400, 'VALIDATION', label + ' must be a valid date.');
  return result;
}

function boolean(value) {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  const normalized = String(value == null ? '' : value).trim().toLowerCase();
  return normalized === 'true' || normalized === 'yes' || normalized === '1' || normalized === 'active';
}

function email(value, label) {
  const result = text(value, label, { required: true, max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) fail(400, 'VALIDATION', 'Enter a valid ' + label.toLowerCase() + '.');
  return result;
}

function role(value) {
  const result = text(value, 'Role', { required: true });
  if (!['Admin', 'Store User', 'Viewer'].includes(result)) fail(400, 'VALIDATION', 'Role must be Admin, Store User or Viewer.');
  return result;
}

function pagination(query, config) {
  const page = Math.max(1, Number.parseInt(query && query.page, 10) || 1);
  const rawSize = Number.parseInt(query && query.pageSize, 10) || (config ? config.defaultPageSize : 15);
  const max = config ? config.maxPageSize : 100;
  const pageSize = Math.min(max, Math.max(5, rawSize));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

function like(value) {
  return '%' + String(value || '').trim().toLowerCase() + '%';
}

module.exports = { ApiError, fail, text, number, date, boolean, email, role, pagination, like };
