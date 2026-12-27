'use strict';

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DISPLAY_RE = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/;

function pad2(value) { return String(value).padStart(2, '0'); }

function validDate(year, month, day) {
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function normalizeDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.getFullYear() + '-' + pad2(value.getMonth() + 1) + '-' + pad2(value.getDate());
  }
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  let match = text.match(ISO_RE);
  if (match) {
    const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3]);
    return validDate(year, month, day) ? year + '-' + pad2(month) + '-' + pad2(day) : '';
  }
  match = text.match(DISPLAY_RE);
  if (match) {
    const day = Number(match[1]); const month = Number(match[2]); const year = Number(match[3]);
    return validDate(year, month, day) ? year + '-' + pad2(month) + '-' + pad2(day) : '';
  }
  return '';
}

function displayDate(value) {
  const iso = normalizeDate(value);
  if (!iso) return '';
  const parts = iso.split('-');
  return parts[2] + '-' + parts[1] + '-' + parts[0];
}

function nowStamp(date) {
  const value = date || new Date();
  return displayDate(value) + ' ' + pad2(value.getHours()) + ':' + pad2(value.getMinutes()) + ':' + pad2(value.getSeconds());
}

function timestamp(date) {
  const value = date || new Date();
  return value.getFullYear() + '-' + pad2(value.getMonth() + 1) + '-' + pad2(value.getDate()) + ' ' +
    pad2(value.getHours()) + ':' + pad2(value.getMinutes()) + ':' + pad2(value.getSeconds());
}

function formatTimestamp(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?Z?)?$/);
  if (!match) return text;
  return displayDate(match[1] + '-' + match[2] + '-' + match[3]) +
    (match[4] ? ' ' + match[4] + ':' + match[5] + (match[6] ? ':' + match[6] : '') : '');
}

function optionalRange(from, to) {
  let start = normalizeDate(from);
  let end = normalizeDate(to);
  if (start && end && start > end) [start, end] = [end, start];
  return { from: start, to: end };
}

function monthKey(value) {
  const iso = normalizeDate(value);
  return iso ? iso.slice(0, 7) : '';
}

function monthLabel(key) {
  const match = String(key || '').match(/^(\d{4})-(\d{2})$/);
  if (!match) return String(key || '');
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const year = match[1].slice(2);
  return names[Number(match[2]) - 1] + ' ' + year;
}

function monthList(fromKey, toKey) {
  const from = monthKey(fromKey);
  const to = monthKey(toKey);
  if (!from || !to || from > to) return [];
  const keys = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  const endYear = Number(to.slice(0, 4));
  const endMonth = Number(to.slice(5, 7));
  while (keys.length < 36 && (year < endYear || (year === endYear && month <= endMonth))) {
    keys.push(year + '-' + pad2(month));
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  return keys;
}

function defaultRange(from, to) {
  let fromIso = normalizeDate(from);
  let toIso = normalizeDate(to);
  if (fromIso && toIso && fromIso > toIso) { const tmp = fromIso; fromIso = toIso; toIso = tmp; }
  if (!toIso) toIso = normalizeDate(new Date());
  if (!fromIso) {
    const date = new Date(toIso + 'T12:00:00');
    date.setMonth(date.getMonth() - 5);
    date.setDate(1);
    fromIso = normalizeDate(date);
  }
  return { from: fromIso, to: toIso };
}

function inRange(value, from, to) {
  const iso = normalizeDate(value);
  if (!iso) return false;
  if (from && iso < from) return false;
  if (to && iso > to) return false;
  return true;
}

module.exports = {
  normalizeDate,
  displayDate,
  nowStamp,
  timestamp,
  formatTimestamp,
  monthKey,
  monthLabel,
  monthList,
  defaultRange, optionalRange,
  inRange,
  pad2
};
