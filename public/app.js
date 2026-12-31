(function () {
  'use strict';

  const $ = function (selector, root) { return (root || document).querySelector(selector); };
  const $$ = function (selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); };
  const VIEW = document.getElementById('view');
  const APP_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

  const state = {
    user: null,
    route: 'dashboard',
    items: [],
    itemMap: {},
    departments: [],
    departmentMap: {},
    suppliers: [],
    supplierMap: {},
    charts: [],
    reportType: 'department',
    reportState: {},
    currentReport: null,
    settings: null,
    comboClosers: [],
    busyDepth: 0
  };
  let routeVersion = 0;

  /* --------------------------------------------------------------------------
   * Formatting and general helpers
   * -------------------------------------------------------------------------- */

  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function escAttr(value) { return esc(value); }
  function n(value) { const x = Number(value); return isFinite(x) ? x : 0; }
  function num(value) { return n(value); }
  function r3(value) { return Math.round((n(value) + Number.EPSILON) * 1000) / 1000; }
  function fmt(value) {
    return n(value).toLocaleString('en-IN', { maximumFractionDigits: 3 });
  }
  function fmtQty(value, unit) {
    return '<span class="num">' + fmt(value) + '</span>' + (unit ? ' <span class="muted tiny">' + esc(unit) + '</span>' : '');
  }
  function pad2(v) { return String(v).padStart(2, '0'); }
  function todayInput() {
    const d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function dateToInput(v) {
    if (!v) return '';
    const s = String(v);
    let m = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
    if (m) return m[3] + '-' + pad2(m[2]) + '-' + pad2(m[1]);
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return s.slice(0, 10);
    return '';
  }
  function inputToDisplay(v) {
    if (!v) return '';
    const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? m[3] + '-' + m[2] + '-' + m[1] : v;
  }
  function parseDisplayDate(value) {
    const s = String(value || '').trim();
    let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
    let day;
    let month;
    let year;
    if (m) {
      day = Number(m[1]); month = Number(m[2]); year = Number(m[3]);
    } else {
      m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (!m) return '';
      year = Number(m[1]); month = Number(m[2]); day = Number(m[3]);
    }
    const d = new Date(year, month - 1, day);
    if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return '';
    return year + '-' + pad2(month) + '-' + pad2(day);
  }
  function dateSortValue(v) {
    const s = inputToDisplay(v);
    const m = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
    return m ? Number(m[3] + pad2(m[2]) + pad2(m[1])) : 0;
  }
  function monthsAgoInput(months, firstDay) {
    const d = new Date();
    d.setMonth(d.getMonth() - months);
    if (firstDay) d.setDate(1);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function daysAgoInput(days) {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function todayLabel() {
    const d = new Date();
    return pad2(d.getDate()) + '-' + pad2(d.getMonth() + 1) + '-' + d.getFullYear();
  }
  function appTodayKey() {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: APP_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
      }).formatToParts(new Date());
      const values = {};
      parts.forEach(function (part) { values[part.type] = part.value; });
      if (values.year && values.month && values.day) return values.year + '-' + values.month + '-' + values.day;
    } catch (e) {}
    return todayInput();
  }
  function routeWithParams(name, params) {
    const pairs = Object.keys(params || {}).filter(function (key) {
      return params[key] !== undefined && params[key] !== null && params[key] !== '';
    }).map(function (key) {
      return encodeURIComponent(key) + '=' + encodeURIComponent(params[key]);
    });
    return '#/' + name + (pairs.length ? '?' + pairs.join('&') : '');
  }
  function textOrDash(value) {
    const text = String(value === null || value === undefined ? '' : value).trim();
    return text || '—';
  }
  function uid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return 'sub-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
  }
  function initials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'SR';
    return (parts[0].charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : '')).toUpperCase();
  }
  function icon(name, extraClass) {
    return '<i data-lucide="' + escAttr(name) + '"' + (extraClass ? ' class="' + escAttr(extraClass) + '"' : '') + '></i>';
  }
  function refreshIcons(root) {
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch (e) {}
    }
  }
  function roleLabel(role) {
    return role === 'Store User' ? 'Store user' : (role || 'Viewer');
  }
  function conditionBadge(condition) {
    if (condition === 'Out of Stock') return '<span class="badge red">Out of Stock</span>';
    if (condition === 'Low Stock') return '<span class="badge orange">Low Stock</span>';
    return '<span class="badge green">Sufficient</span>';
  }
  function activeBadge(active) {
    return active ? '<span class="badge green">Active</span>' : '<span class="badge">Inactive</span>';
  }
  function h(strings) { return Array.prototype.join.call(arguments, ''); }
  function plainValue(row, col) {
    if (col.exportValue) return col.exportValue(row);
    const v = row[col.key];
    if (v === null || v === undefined) return '';
    return v;
  }
  function debounce(fn, wait) {
    let t = null;
    return function () {
      const args = arguments, ctx = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(ctx, args); }, wait || 220);
    };
  }

  /* --------------------------------------------------------------------------
   * Backend API
   * -------------------------------------------------------------------------- */

  async function apiRequest(path, body) {
    const response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        state.csrfToken ? { 'x-csrf-token': state.csrfToken } : {}
      ),
      body: JSON.stringify(body || {})
    });
    let payload = null;
    try { payload = await response.json(); } catch (error) { payload = null; }
    if (!response.ok || !payload || payload.ok === false) {
      const error = new Error((payload && (payload.error || payload.message)) || 'The request could not be completed.');
      error.code = payload && payload.code;
      error.data = payload && payload.data;
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  async function api(fn) {
    const args = Array.prototype.slice.call(arguments, 1);
    const payload = await apiRequest('/api/invoke', { fn: fn, args: args });
    if (fn === 'getCurrentUser' && payload.data && payload.data.csrfToken) {
      state.csrfToken = payload.data.csrfToken;
    }
    return payload.data;
  }
  function latestQuery() {
    let revision = 0;
    return async function (fn, filters) {
      const current = ++revision;
      const data = await api(fn, filters);
      return { data: data, current: current === revision };
    };
  }
  function setLoading(on, text) {
    const overlay = $('#loadingOverlay');
    if (!overlay) return;
    if (on) {
      $('#loadingText').textContent = text || 'Working…';
      overlay.hidden = false;
    } else {
      overlay.hidden = true;
    }
  }
  async function task(promise, text) {
    state.busyDepth += 1;
    if (state.busyDepth === 1) setLoading(true, text);
    try {
      return await promise;
    } finally {
      state.busyDepth -= 1;
      if (state.busyDepth === 0) setLoading(false);
    }
  }

  function toast(title, message, type) {
    const root = $('#toastRoot');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast ' + (type || 'success');
    const icons = { success: 'check-circle-2', error: 'circle-alert', warn: 'triangle-alert', info: 'info' };
    el.innerHTML = '<i data-lucide="' + (icons[type || 'success'] || 'info') + '"></i>' +
      '<div class="toast-copy"><strong>' + esc(title || '') + '</strong>' +
      (message ? '<span>' + esc(message) + '</span>' : '') + '</div>' +
      '<button class="toast-close" type="button" aria-label="Dismiss">' + icon('x') + '</button>';
    root.appendChild(el);
    refreshIcons(el);
    const close = function () { if (el.parentNode) el.parentNode.removeChild(el); };
    el.querySelector('.toast-close').addEventListener('click', close);
    setTimeout(close, type === 'error' ? 7000 : 4800);
  }
  function showError(error, context) {
    const message = error && error.message ? error.message : String(error);
    toast(context || 'Something went wrong', message, 'error');
    try { console.error(context || '', error); } catch (ignored) {}
  }

  /* --------------------------------------------------------------------------
   * Modal, confirmation and combo components
   * -------------------------------------------------------------------------- */

  let activeModalClose = null;

  function keepDialogFocus(event, dialog) {
    if (event.key !== 'Tab') return;
    const controls = $$('button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]', dialog)
      .filter(function (el) { return el.getClientRects().length && el.tabIndex >= 0; });
    if (!controls.length) { event.preventDefault(); return; }
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }

  function openModal(options) {
    const opts = options || {};
    const root = $('#modalRoot');
    if (!root) return { close: function () {} };
    if (activeModalClose) { try { activeModalClose(); } catch (ignored) {} }
    const previousFocus = document.activeElement;
    const size = opts.size ? ' ' + opts.size : '';
    root.innerHTML = '<div class="modal-backdrop" data-modal-backdrop>' +
      '<section class="modal' + size + '" role="dialog" aria-modal="true" aria-labelledby="modalTitle">' +
        '<div class="modal-head"><div><h3 id="modalTitle">' + esc(opts.title || '') + '</h3>' +
          (opts.subtitle ? '<p>' + esc(opts.subtitle) + '</p>' : '') + '</div>' +
          '<button class="modal-close" type="button" aria-label="Close dialog">' + icon('x') + '</button></div>' +
        '<div class="modal-body">' + (opts.body || '') + '</div>' +
        (opts.footer ? '<div class="modal-foot">' + opts.footer + '</div>' : '') +
      '</section></div>';
    const backdrop = root.querySelector('[data-modal-backdrop]');
    const modal = root.querySelector('.modal');
    document.body.style.overflow = 'hidden';
    let closed = false;
    const close = function () {
      if (closed) return;
      closed = true;
      state.comboClosers.forEach(function (combo) { if (modal.contains(combo.el)) combo.close(); });
      root.innerHTML = '';
      document.body.style.overflow = '';
      document.removeEventListener('keydown', keyHandler);
      if (activeModalClose === close) activeModalClose = null;
      if (typeof opts.onClose === 'function') opts.onClose();
      if (previousFocus && previousFocus.isConnected) previousFocus.focus();
    };
    function keyHandler(e) {
      if (!confirmResolve) keepDialogFocus(e, modal);
      if (e.key === 'Escape' && !confirmResolve && opts.dismissible !== false) close();
    }
    activeModalClose = close;
    root.querySelector('.modal-close').addEventListener('click', close);
    backdrop.addEventListener('mousedown', function (e) {
      if (e.target === backdrop && opts.dismissible !== false) close();
    });
    document.addEventListener('keydown', keyHandler);
    if (typeof opts.onMount === 'function') {
      opts.onMount({ root: root, modal: modal, body: modal.querySelector('.modal-body'), footer: modal.querySelector('.modal-foot'), close: close });
    }
    enhanceDynamic(modal);
    refreshIcons(modal);
    if (!modal.contains(document.activeElement)) {
      const first = modal.querySelector('input:not([type="hidden"]):not([type="date"]):not([disabled]), select:not([disabled]), textarea:not([disabled])');
      (first || modal.querySelector('.modal-close')).focus();
    }
    return { root: root, modal: modal, close: close };
  }

  function closeModal() {
    if (activeModalClose) activeModalClose();
  }

  let confirmResolve = null;
  function openConfirm(options) {
    const opts = options || {};
    const root = $('#confirmRoot');
    if (!root) return Promise.resolve(false);
    const previousFocus = document.activeElement;
    if (confirmResolve) { confirmResolve(false); confirmResolve = null; }
    root.innerHTML = '<div class="modal-backdrop" style="z-index:1220">' +
      '<section class="modal narrow" role="alertdialog" aria-modal="true" aria-labelledby="confirmTitle">' +
        '<div class="modal-head"><div><h3 id="confirmTitle">' + esc(opts.title || 'Please confirm') + '</h3></div>' +
          '<button class="modal-close" type="button" aria-label="Close">' + icon('x') + '</button></div>' +
        '<div class="modal-body"><p class="muted" style="font-size:12.5px;line-height:1.65">' + (opts.message || '') + '</p>' +
          (opts.note ? '<div class="modal-note ' + (opts.noteType || '') + ' mt-12">' + opts.note + '</div>' : '') + '</div>' +
        '<div class="modal-foot"><button class="btn" type="button" data-confirm="no">' + esc(opts.cancelText || 'Cancel') + '</button>' +
          '<button class="btn ' + (opts.danger ? 'btn-danger' : 'btn-primary') + '" type="button" data-confirm="yes">' + esc(opts.confirmText || 'Confirm') + '</button></div>' +
      '</section></div>';
    document.body.style.overflow = 'hidden';
    const done = function (value) {
      root.innerHTML = '';
      document.body.style.overflow = activeModalClose ? 'hidden' : '';
      document.removeEventListener('keydown', keyHandler);
      const resolve = confirmResolve;
      confirmResolve = null;
      if (previousFocus && previousFocus.isConnected) previousFocus.focus();
      if (resolve) resolve(value);
    };
    function keyHandler(e) {
      keepDialogFocus(e, root.querySelector('.modal'));
      if (e.key === 'Escape') done(false);
    }
    document.addEventListener('keydown', keyHandler);
    root.querySelector('.modal-close').addEventListener('click', function () { done(false); });
    root.querySelectorAll('[data-confirm]').forEach(function (btn) {
      btn.addEventListener('click', function () { done(btn.getAttribute('data-confirm') === 'yes'); });
    });
    refreshIcons(root);
    root.querySelector('[data-confirm="no"]').focus();
    return new Promise(function (resolve) { confirmResolve = resolve; });
  }

  function registerCombo(combo) {
    state.comboClosers.push(combo);
  }

  document.addEventListener('click', function (e) {
    state.comboClosers = state.comboClosers.filter(function (c) {
      if (!c.el.isConnected) return false;
      if (!c.el.contains(e.target)) c.close();
      return true;
    });
  });

  function createCombo(options) {
    const opts = options || {};
    const wrap = document.createElement('div');
    wrap.className = 'combo';
    wrap.innerHTML = '<input class="combo-input" type="text" autocomplete="off" role="combobox" aria-expanded="false" aria-autocomplete="list" placeholder="' + escAttr(opts.placeholder || 'Search…') + '">' +
      '<i data-lucide="chevrons-up-down" class="combo-caret"></i>' +
      '<div class="combo-menu" role="listbox" hidden></div>';
    const input = wrap.querySelector('.combo-input');
    const menu = wrap.querySelector('.combo-menu');
    const menuId = 'combo-' + uid();
    menu.id = menuId;
    input.setAttribute('aria-controls', menuId);
    function positionMenu() {
      if (!wrap.isConnected) { closeMenu(); return; }
      const rect = wrap.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - 8;
      const above = rect.top - 8;
      const up = below < 150 && above > below;
      const left = Math.max(4, rect.left);
      menu.style.left = left + 'px';
      menu.style.width = Math.max(0, Math.min(rect.width, window.innerWidth - left - 4)) + 'px';
      menu.style.maxHeight = Math.max(50, Math.min(240, up ? above : below)) + 'px';
      menu.style.top = up ? 'auto' : (rect.bottom + 4) + 'px';
      menu.style.bottom = up ? (window.innerHeight - rect.top + 4) + 'px' : 'auto';
    }
    const combo = {
      el: wrap,
      getValue: function () { return comboState.value; },
      setValue: function (value, silent) { setValue(value, silent); },
      setOptions: function (options) { setOptions(options); },
      setDisabled: function (disabled) { comboState.disabled = !!disabled; input.disabled = !!disabled; },
      clear: function () { setValue('', true); input.value = ''; },
      close: closeMenu,
      focus: function () { input.focus(); }
    };
    const comboState = { options: [], value: '', selected: null, open: false, active: -1, disabled: false };

    function normalizeOptions(items) {
      return (items || []).map(function (o) {
        if (o === null || o === undefined) return null;
        if (typeof o === 'string') return { value: o, label: o, meta: '', raw: null };
        return { value: String(o.value === undefined ? o.id : o.value), label: String(o.label || o.name || o.value || ''), meta: String(o.meta || ''), raw: o.raw || null };
      }).filter(Boolean);
    }
    function setOptions(options) {
      comboState.options = normalizeOptions(options);
      if (comboState.value) {
        const found = comboState.options.filter(function (o) { return o.value === comboState.value; })[0];
        comboState.selected = found || null;
        input.value = found ? found.label : (comboState.value || '');
      }
      if (comboState.open) renderMenu();
    }
    function setValue(value, silent) {
      comboState.value = value === null || value === undefined ? '' : String(value);
      comboState.selected = comboState.options.filter(function (o) { return o.value === comboState.value; })[0] || null;
      if (!comboState.selected && comboState.value && opts.keepValueLabel) {
        input.value = comboState.value;
      } else {
        input.value = comboState.selected ? comboState.selected.label : '';
      }
      wrap.dataset.value = comboState.value;
      if (!silent && typeof opts.onChange === 'function') {
        const raw = comboState.selected ? comboState.selected.raw : null;
        opts.onChange(comboState.value, raw, comboState.selected);
      }
    }
    function openMenu() {
      if (comboState.disabled) return;
      comboState.open = true;
      if (menu.parentNode !== document.body) document.body.appendChild(menu);
      menu.classList.add('is-portal');
      menu.hidden = false;
      positionMenu();
      window.addEventListener('resize', positionMenu);
      window.addEventListener('scroll', positionMenu, true);
      input.setAttribute('aria-expanded', 'true');
      renderMenu(input.value === (comboState.selected ? comboState.selected.label : '') ? '' : input.value);
    }
    function closeMenu() {
      comboState.open = false;
      comboState.active = -1;
      menu.hidden = true;
      window.removeEventListener('resize', positionMenu);
      window.removeEventListener('scroll', positionMenu, true);
      if (menu.parentNode !== wrap) wrap.appendChild(menu);
      menu.classList.remove('is-portal');
      menu.removeAttribute('style');
      input.setAttribute('aria-expanded', 'false');
    }
    function filtered(term) {
      const q = String(term || '').trim().toLowerCase();
      if (!q) return comboState.options;
      return comboState.options.filter(function (o) {
        return (o.label + ' ' + o.meta + ' ' + o.value).toLowerCase().indexOf(q) !== -1;
      });
    }
    function renderMenu(term) {
      const list = filtered(term);
      const limit = list.slice(0, 120);
      menu.innerHTML = limit.length
        ? limit.map(function (o, idx) {
            return '<div class="combo-option' + (idx === comboState.active ? ' active' : '') + '" role="option" data-combo-idx="' + idx + '">' +
              '<strong>' + esc(o.label) + '</strong>' + (o.meta ? '<span>' + esc(o.meta) + '</span>' : '') + '</div>';
          }).join('')
        : '<div class="combo-empty">No matching records</div>';
      menu._list = limit;
      $$('.combo-option', menu).forEach(function (el) {
        el.addEventListener('mousedown', function (e) {
          e.preventDefault();
          const option = menu._list[Number(el.getAttribute('data-combo-idx'))];
          if (option) choose(option);
        });
      });
    }
    function choose(option) {
      comboState.value = option.value;
      comboState.selected = option;
      input.value = option.label;
      wrap.dataset.value = option.value;
      closeMenu();
      if (typeof opts.onChange === 'function') opts.onChange(option.value, option.raw, option);
    }
    input.addEventListener('focus', function () {
      openMenu();
      input.select && input.select();
    });
    input.addEventListener('input', function () {
      comboState.selected = null;
      comboState.value = '';
      wrap.dataset.value = '';
      comboState.active = -1;
      openMenu();
      renderMenu(input.value);
      if (typeof opts.onInput === 'function') opts.onInput(input.value);
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!comboState.open) openMenu();
        const term = comboState.selected && input.value === comboState.selected.label ? '' : input.value;
        const list = filtered(term);
        if (!list.length) return;
        comboState.active += e.key === 'ArrowDown' ? 1 : -1;
        if (comboState.active >= list.length) comboState.active = 0;
        if (comboState.active < 0) comboState.active = list.length - 1;
        renderMenu(term);
      } else if (e.key === 'Enter' && comboState.open) {
        const term = comboState.selected && input.value === comboState.selected.label ? '' : input.value;
        const list = filtered(term);
        if (comboState.active >= 0 && list[comboState.active]) {
          e.preventDefault();
          choose(list[comboState.active]);
        }
      } else if (e.key === 'Escape') {
        closeMenu();
      } else if (e.key === 'Tab') {
        closeMenu();
      }
    });
    input.addEventListener('blur', function () {
        if (!comboState.open) return;
        if (comboState.selected && input.value === comboState.selected.label) { closeMenu(); return; }
        const term = input.value.trim();
        const exact = comboState.options.filter(function (o) {
          return o.label.toLowerCase() === term.toLowerCase() || o.value.toLowerCase() === term.toLowerCase();
        })[0];
        if (exact) {
          choose(exact);
        } else if (opts.allowFreeText) {
          comboState.value = term;
          comboState.selected = null;
          wrap.dataset.value = term;
          closeMenu();
          if (typeof opts.onChange === 'function') opts.onChange(term, null, null);
        } else {
          comboState.value = '';
          comboState.selected = null;
          input.value = '';
          wrap.dataset.value = '';
          closeMenu();
          if (typeof opts.onChange === 'function') opts.onChange('', null, null);
        }
    });
    if (opts.mount) opts.mount.appendChild(wrap);
    if (opts.options) setOptions(opts.options);
    if (opts.value !== undefined && opts.value !== null && opts.value !== '') setValue(opts.value, true);
    if (opts.disabled) combo.setDisabled(true);
    registerCombo(combo);
    refreshIcons(wrap);
    return combo;
  }

  /* --------------------------------------------------------------------------
   * Data table
   * -------------------------------------------------------------------------- */

  class DataTable {
    constructor(el, config) {
      this.el = el;
      this.cfg = config || {};
      this.rows = this.cfg.rows || [];
      this.pageSize = this.cfg.pageSize || 15;
      this.page = 1;
      this.sortKey = this.cfg.initialSortKey || null;
      this.sortDir = this.cfg.initialSortDir || 1;
      this.el.addEventListener('click', this.handleClick.bind(this));
      this.el.addEventListener('change', this.handleChange.bind(this));
      this.render();
    }
    colNowrap(col) {
      if (col.nowrap !== undefined) return !!col.nowrap;
      return /(_No|_ID|_Date|_Qty|_Quantity|_Phone|_Invoice|_Stock|_Balance|_Amount|_Count|_Time)$/i.test(String(col.key || ''));
    }
    pageSizeOptions() {
      const sizes = [10, 15, 25, 50, 100];
      const current = Number(this.pageSize);
      if (isFinite(current) && current > 0 && sizes.indexOf(current) === -1) sizes.push(current);
      return sizes.sort(function (a, b) { return a - b; });
    }
    idOf(row) {
      if (this.cfg.idOf) return String(this.cfg.idOf(row));
      return String(row.id || row.Receipt_Item_ID || row.Issue_Item_ID || row.Log_ID ||
        row.Item_ID || row.Department_ID || row.Supplier_ID || row.User_ID ||
        row.Purchase_Indent_ID || (row.PO_No && row.EDP_No ? row.PO_No + '|' + row.EDP_No : '') || row.EDP_No || '');
    }
    setRows(rows) {
      this.rows = rows || [];
      this.page = 1;
      this.render();
    }
    sortValue(row, col) {
      if (col.sortValue) return col.sortValue(row);
      const v = row[col.key];
      if (typeof v === 'string' && /date/i.test(col.key) && /^(?:\d{2}-\d{2}-\d{4}|\d{4}-\d{2}-\d{2})$/.test(v)) return dateSortValue(v);
      return v === null || v === undefined ? '' : v;
    }
    sortedRows() {
      if (!this.sortKey) return this.rows.slice();
      const col = this.cfg.columns.filter(function (c) { return c.key === this.sortKey; }, this)[0];
      if (!col) return this.rows.slice();
      const dir = this.sortDir;
      return this.rows.slice().sort(function (a, b) {
        const av = this.sortValue(a, col);
        const bv = this.sortValue(b, col);
        if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
        return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * dir;
      }.bind(this));
    }
    render() {
      const cfg = this.cfg;
      const sorted = this.sortedRows();
      const total = sorted.length;
      const pages = Math.max(1, Math.ceil(total / this.pageSize));
      if (this.page > pages) this.page = pages;
      if (this.page < 1) this.page = 1;
      const start = (this.page - 1) * this.pageSize;
      const pageRows = sorted.slice(start, start + this.pageSize);
      const columns = cfg.columns || [];
      const head = columns.map(function (col) {
        const classes = [];
        if (col.align === 'right') classes.push('num');
        if (col.sortable) classes.push('sortable');
        if (this.colNowrap(col)) classes.push('nowrap');
        if (col.thClass) classes.push(col.thClass);
        const arrow = col.sortable && this.sortKey === col.key ? '<span class="sort-ind" aria-hidden="true">' + icon(this.sortDir === 1 ? 'arrow-up' : 'arrow-down') + '</span>' : '';
        const ariaSort = col.sortable ? ' aria-sort="' + (this.sortKey === col.key ? (this.sortDir === 1 ? 'ascending' : 'descending') : 'none') + '"' : '';
        const label = col.sortable ? '<button class="sort-button" type="button" data-sort="' + escAttr(col.key) + '">' + esc(col.label) + arrow + '</button>' : esc(col.label);
        return '<th scope="col" class="' + classes.join(' ') + '"' + ariaSort + '>' + label + '</th>';
      }, this).join('');
      const body = pageRows.length ? pageRows.map(function (row) {
        const id = this.idOf(row);
        const rowClass = cfg.rowClass ? cfg.rowClass(row) : '';
        const cells = columns.map(function (col) {
          const classes = [];
          if (col.align === 'right') classes.push('num');
          if (this.colNowrap(col)) classes.push('nowrap');
          if (col.className) classes.push(typeof col.className === 'function' ? col.className(row) : col.className);
          const content = col.render ? col.render(row) : esc(row[col.key]);
          return '<td class="' + classes.join(' ') + '">' + (content === undefined || content === null ? '' : content) + '</td>';
        }, this).join('');
        return '<tr data-rid="' + escAttr(id) + '" class="' + rowClass + '">' + cells + '</tr>';
      }.bind(this)).join('') : '';
      const meta = '<div class="table-meta"><span class="count">' + (total ? (total + ' record' + (total === 1 ? '' : 's')) : 'No records') + '</span>' +
        (cfg.metaRight || '') + '</div>';
      if (!total) {
        this.el.innerHTML = '<div class="table-panel">' + meta + '<div class="empty-state">' +
          '<div class="empty-icon">' + icon(cfg.emptyIcon || 'inbox') + '</div>' +
          '<h4>' + esc(cfg.emptyTitle || 'Nothing to show yet') + '</h4>' +
          '<p>' + esc(cfg.emptyText || 'Records will appear here once they are created.') + '</p>' +
          (cfg.emptyActionHtml || '') + '</div></div>';
        this._pageRows = [];
        refreshIcons(this.el);
        return;
      }
      const pageButtons = this.pageButtons(pages);
      const sizeHtml = '<label class="page-size"><span>Rows</span><select data-page-size aria-label="Rows per page">' +
        this.pageSizeOptions().map(function (size) {
          return '<option value="' + size + '"' + (size === this.pageSize ? ' selected' : '') + '>' + size + '</option>';
        }, this).join('') + '</select></label>';
      this.el.innerHTML = '<div class="table-panel">' + meta +
        '<div class="table-wrap"><table class="data"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>' +
        '<div class="table-foot"><span class="count">Showing ' + (start + 1) + '&ndash;' + Math.min(start + this.pageSize, total) + ' of ' + total + '</span>' +
        '<div class="table-foot-right"><div class="pagination">' + pageButtons + '</div>' + sizeHtml + '</div></div></div>';
      this._pageRows = pageRows;
      refreshIcons(this.el);
      enhanceTableScrolling(this.el);
    }
    pageButtons(pages) {
      const self = this;
      const btn = function (label, page, disabled, active, ariaLabel) {
        return '<button class="page-btn' + (active ? ' active' : '') + '" type="button" data-page="' + page + '" aria-label="' + escAttr(ariaLabel || ('Page ' + page)) + '"' + (active ? ' aria-current="page"' : '') + (disabled ? ' disabled' : '') + '>' + label + '</button>';
      };
      let html = btn(icon('chevron-left'), this.page - 1, this.page <= 1, false, 'Previous page');
      const nums = new Set([1, pages, this.page - 1, this.page, this.page + 1]);
      Array.from(nums).filter(function (p) { return p >= 1 && p <= pages; }).sort(function (a, b) { return a - b; }).forEach(function (p, idx, arr) {
        if (idx > 0 && p - arr[idx - 1] > 1) html += '<span class="page-gap" aria-hidden="true">&hellip;</span>';
        html += btn(String(p), p, false, p === self.page, 'Page ' + p);
      });
      html += btn(icon('chevron-right'), this.page + 1, this.page >= pages, false, 'Next page');
      return html;
    }
    handleChange(e) {
      const sizeSelect = e.target.closest('[data-page-size]');
      if (sizeSelect && this.el.contains(sizeSelect)) {
        const next = Number(sizeSelect.value);
        if (next && next !== this.pageSize) {
          this.pageSize = next;
          this.page = 1;
          this.render();
        }
      }
    }
    handleClick(e) {
      const pageBtn = e.target.closest('[data-page]');
      if (pageBtn && this.el.contains(pageBtn)) {
        const p = Number(pageBtn.getAttribute('data-page'));
        if (p && !pageBtn.disabled) { this.page = p; this.render(); }
        return;
      }
      const sortTh = e.target.closest('[data-sort]');
      if (sortTh && this.el.contains(sortTh)) {
        const key = sortTh.getAttribute('data-sort');
        if (this.sortKey === key) this.sortDir = -this.sortDir;
        else { this.sortKey = key; this.sortDir = 1; }
        this.page = 1;
        this.render();
        const next = Array.prototype.find.call(this.el.querySelectorAll('[data-sort]'), function (el) { return el.getAttribute('data-sort') === key; });
        if (next) next.focus();
        return;
      }
      const actBtn = e.target.closest('[data-act]');
      if (actBtn && this.el.contains(actBtn)) {
        e.preventDefault();
        const tr = actBtn.closest('tr[data-rid]');
        const rid = tr ? tr.getAttribute('data-rid') : '';
        const row = this.rows.filter(function (r) { return String(this.idOf(r)) === String(rid); }.bind(this))[0];
        if (row && this.cfg.onAction) this.cfg.onAction(actBtn.getAttribute('data-act'), row, actBtn, e);
        return;
      }
      const tr = e.target.closest('tr[data-rid]');
      if (tr && this.cfg.onRowClick) {
        const rid = tr.getAttribute('data-rid');
        const row = this.rows.filter(function (r) { return String(this.idOf(r)) === rid; }.bind(this))[0];
        if (row) this.cfg.onRowClick(row, e);
      }
    }
  }

  function enhanceSearchBoxes(root) {
    $$('.search-box', root || document).forEach(function (box) {
      if (box.dataset.clearReady) return;
      const input = box.querySelector('input[type="search"], input.input');
      if (!input) return;
      box.dataset.clearReady = '1';
      if (!input.getAttribute('aria-label') && input.placeholder) input.setAttribute('aria-label', input.placeholder);
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'search-clear';
      clear.setAttribute('aria-label', 'Clear search');
      clear.innerHTML = icon('x');
      box.appendChild(clear);
      refreshIcons(box);
      function sync() { box.classList.toggle('has-value', !!input.value); }
      input.addEventListener('input', sync);
      clear.addEventListener('click', function () {
        input.value = '';
        sync();
        input.focus();
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      sync();
    });
  }

  function enhanceDateInputs(root) {
    $$('input[type="date"]', root || document).forEach(function (input) {
      if (input.dataset.dateEnhanced) return;
      input.dataset.dateEnhanced = '1';
      const initial = input.value;
      const wrap = document.createElement('div');
      wrap.className = 'date-field';
      input.parentNode.insertBefore(wrap, input);
      input.type = 'hidden';
      wrap.appendChild(input);

      const text = document.createElement('input');
      text.type = 'text';
      text.className = 'input date-text';
      text.placeholder = 'DD-MM-YYYY';
      text.inputMode = 'numeric';
      text.autocomplete = 'off';
      text.value = initial ? inputToDisplay(initial) : '';
      const field = input.closest('.field');
      const label = field ? field.querySelector('label') : null;
      text.setAttribute('aria-label', (label && label.textContent.trim()) || 'Date');
      if (input.disabled) text.disabled = true;
      if (input.required) text.required = true;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'date-btn';
      btn.setAttribute('aria-label', 'Open calendar');
      btn.innerHTML = icon('calendar-days');

      const native = document.createElement('input');
      native.type = 'date';
      native.className = 'date-native';
      native.tabIndex = -1;
      native.setAttribute('aria-hidden', 'true');
      native.value = initial;
      if (input.min) native.min = input.min;
      if (input.max) native.max = input.max;
      if (input.disabled) native.disabled = true;

      wrap.appendChild(text);
      wrap.appendChild(btn);
      wrap.appendChild(native);

      function dispatchChange() {
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      function setDate(value) {
        input.value = value || '';
        native.value = value || '';
        text.value = value ? inputToDisplay(value) : '';
        text.classList.remove('is-invalid');
        text.removeAttribute('aria-invalid');
        text.title = '';
      }
      function commitText() {
        if (!text.value.trim()) {
          const changed = !!input.value;
          setDate('');
          if (changed) dispatchChange();
          return;
        }
        const next = parseDisplayDate(text.value);
        if (!next) {
          input.value = '';
          native.value = '';
          text.classList.add('is-invalid');
          text.setAttribute('aria-invalid', 'true');
          text.title = 'Enter a valid date in DD-MM-YYYY format.';
          return;
        }
        const changed = next !== input.value;
        setDate(next);
        if (changed) dispatchChange();
      }

      text.addEventListener('input', function () {
        const digits = text.value.replace(/\D/g, '').slice(0, 8);
        let formatted = digits;
        if (digits.length > 4) formatted = digits.slice(0, 2) + '-' + digits.slice(2, 4) + '-' + digits.slice(4);
        else if (digits.length > 2) formatted = digits.slice(0, 2) + '-' + digits.slice(2);
        if (text.value !== formatted) text.value = formatted;
        const next = digits.length === 8 ? parseDisplayDate(formatted) : '';
        if (next) {
          const changed = next !== input.value;
          input.value = next;
          native.value = next;
          text.classList.remove('is-invalid');
          text.removeAttribute('aria-invalid');
          text.title = '';
          if (changed) dispatchChange();
        }
      });
      text.addEventListener('blur', function () {
        commitText();
      });
      text.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); commitText(); }
      });
      btn.addEventListener('click', function () {
        if (typeof native.showPicker === 'function') {
          try { native.showPicker(); return; } catch (e) {}
        }
        native.click();
      });
      native.addEventListener('change', function () {
        if (!native.value) return;
        setDate(native.value);
        dispatchChange();
      });
    });
  }

  function enhanceTableScrolling(root) {
    const wrappers = $$('.table-wrap, .dash-table-wrap, .issue-table-wrap, .mr-table-wrap', root || document);
    requestAnimationFrame(function () {
      wrappers.forEach(function (wrap) {
        if (!wrap.isConnected) return;
        const overflow = wrap.scrollWidth > wrap.clientWidth + 1;
        let hint = wrap.nextElementSibling;
        if (!hint || !hint.classList.contains('table-scroll-hint')) hint = null;
        if (overflow) {
          wrap.tabIndex = 0;
          wrap.setAttribute('aria-label', 'Scrollable table');
          if (!hint) {
            hint = document.createElement('div');
            hint.className = 'table-scroll-hint';
            hint.textContent = 'Scroll horizontally to see more columns.';
            wrap.insertAdjacentElement('afterend', hint);
          }
        } else {
          wrap.removeAttribute('tabindex');
          wrap.removeAttribute('aria-label');
          if (hint) hint.remove();
        }
      });
    });
  }
  window.addEventListener('resize', debounce(function () { enhanceTableScrolling(document); }, 150));

  function enhanceDynamic(root) {
    enhanceSearchBoxes(root);
    enhanceDateInputs(root);
    enhanceTableScrolling(root);
    $$('.field', root || document).forEach(function (field) {
      const label = field.querySelector('label');
      const control = field.querySelector('.date-text, .combo-input, input:not([type="hidden"]):not([type="date"]), select, textarea');
      if (!label || !control || label.contains(control)) return;
      if (!control.id) control.id = 'field-' + uid();
      label.htmlFor = control.id;
    });
  }

  function miniTable(columns, rows, emptyText) {
    if (!rows || !rows.length) {
      return '<div class="empty-state" style="padding:26px 14px"><div class="empty-icon">' + icon('inbox') + '</div><p>' + esc(emptyText || 'No records') + '</p></div>';
    }
    return '<div class="table-wrap"><table class="data compact"><thead><tr>' +
      columns.map(function (c) { return '<th' + (c.align === 'right' ? ' class="num"' : '') + '>' + esc(c.label) + '</th>'; }).join('') +
      '</tr></thead><tbody>' + rows.map(function (row) {
        return '<tr>' + columns.map(function (c) {
          const content = c.render ? c.render(row) : esc(row[c.key]);
          return '<td' + (c.align === 'right' ? ' class="num"' : '') + '>' + (content === undefined || content === null ? '' : content) + '</td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table></div>';
  }

  /* --------------------------------------------------------------------------
   * Export and print helpers
   * -------------------------------------------------------------------------- */

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); if (a.parentNode) a.parentNode.removeChild(a); }, 250);
  }
  async function exportCsvFile(filename, columns, rows) {
    const cols = columns.filter(function (c) { return c.export !== false && c.label; });
    const headers = cols.map(function (c) { return c.label; });
    const data = rows.map(function (row) {
      const obj = {};
      cols.forEach(function (c) { obj[c.label] = plainValue(row, c); });
      return obj;
    });
    try {
      const result = await task(api('exportReport', { filename: filename, headers: headers, rows: data }), 'Preparing CSV export…');
      downloadFile(result.filename, result.content, 'text/csv;charset=utf-8');
      toast('CSV exported', result.filename, 'success');
    } catch (error) {
      const escape = function (v) { return '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"'; };
      const csv = [headers.map(escape).join(',')].concat(data.map(function (row) { return headers.map(function (h) { return escape(row[h]); }).join(','); })).join('\r\n');
      downloadFile(filename.replace(/\.csv$/i, '') + '.csv', csv, 'text/csv;charset=utf-8');
      toast('CSV exported locally', 'Server audit export was unavailable.', 'warn');
    }
  }
  function exportExcelFile(filename, columns, rows) {
    const cols = columns.filter(function (c) { return c.export !== false && c.label; });
    const html = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="UTF-8"><style>body{font-family:Noto Sans,Arial,sans-serif;font-size:11px}table{border-collapse:collapse}th,td{border:1px solid #E5E5E5;padding:6px 8px;text-align:left}th{background:#DC0000;color:#fff;font-weight:600}</style></head><body>' +
      '<table><thead><tr>' + cols.map(function (c) { return '<th>' + esc(c.label) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (row) {
        return '<tr>' + cols.map(function (c) { return '<td>' + esc(plainValue(row, c)) + '</td>'; }).join('') + '</tr>';
      }).join('') + '</tbody></table></body></html>';
    downloadFile(filename.replace(/\.(xls|xlsx|csv)$/i, '') + '.xls', html, 'application/vnd.ms-excel');
    toast('Excel file exported', 'The file can be opened in Excel.', 'success');
  }
  function printDocument(title, subtitle, bodyHtml) {
    const w = window.open('', '_blank');
    if (!w) { toast('Pop-up blocked', 'Allow pop-ups for this site to print or save as PDF.', 'warn'); return; }
    const styles = '<style>' +
      '@page{size:A4 landscape;margin:10mm}*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#111;font-size:10.5px;margin:0}' +
      '.print-header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #dc2626;padding-bottom:10px;margin-bottom:14px}' +
      '.print-header h1{font-size:16px;margin:0;letter-spacing:.02em}.print-header p{margin:2px 0 0;color:#555;font-size:9.5px}' +
      '.print-header .right{text-align:right;font-size:9.5px;color:#555}.print-meta{display:flex;gap:16px;flex-wrap:wrap;margin:8px 0;font-size:9.5px;color:#444}' +
      'table{width:100%;border-collapse:collapse;margin-top:6px}th,td{border:1px solid #c9d2da;padding:4px 5px;text-align:left;vertical-align:top}th{background:#eef2f5;font-size:9px;text-transform:uppercase;letter-spacing:.03em}td{font-size:9.5px}' +
      '.right{text-align:right}.total-row td{font-weight:bold;background:#f5f7f8}.badge{border:1px solid #999;border-radius:8px;padding:1px 5px;font-size:8px;white-space:nowrap}' +
      'h2{font-size:13px;margin:14px 0 6px}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}' +
      '</style>';
    const header = '<div class="print-header"><div><h1>SRM MEDICAL STORE</h1><p>Inventory &amp; Stock Management</p></div>' +
      '<div class="right"><strong>' + esc(title) + '</strong><p>' + esc(subtitle || '') + '</p><p>Generated: ' + esc(todayLabel()) + '</p></div></div>';
    w.document.open();
    w.document.write('<!DOCTYPE html><html><head><meta charset="UTF-8"><title>' + esc(title) + '</title>' + styles + '</head><body>' + header + bodyHtml + '</body></html>');
    w.document.close();
    w.focus();
    setTimeout(function () { try { w.print(); } catch (e) {} }, 400);
  }
  function printRows(title, subtitle, columns, rows, extraHtml) {
    const cols = columns.filter(function (c) { return c.export !== false && c.label; });
    const table = '<table><thead><tr>' + cols.map(function (c) { return '<th' + (c.align === 'right' ? ' class="right"' : '') + '>' + esc(c.label) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      (rows.length ? rows.map(function (row) {
        return '<tr>' + cols.map(function (c) { return '<td' + (c.align === 'right' ? ' class="right"' : '') + '>' + esc(plainValue(row, c)) + '</td>'; }).join('') + '</tr>';
      }).join('') : '<tr><td colspan="' + cols.length + '" style="text-align:center;padding:20px;color:#777">No records</td></tr>') +
      '</tbody></table>';
    printDocument(title, subtitle, (extraHtml || '') + table);
  }
  function printCustom(title, subtitle, bodyHtml) { printDocument(title, subtitle, bodyHtml); }

  /* --------------------------------------------------------------------------
   * Shell, authentication and routing
   * -------------------------------------------------------------------------- */

  const PAGE_META = {
    dashboard: { title: 'Inventory Overview', subtitle: 'Live inventory position and movement across SRM Medical Store' },
    items: { title: 'Item Master', subtitle: 'Registered EDP items, units and alert thresholds' },
    'purchase-indents': { title: 'Purchase Indent', subtitle: 'Requested quantities and factual linked receipts' },
    'material-received': { title: 'Material Received', subtitle: 'Invoices received into the medical store' },
    'material-issue': { title: 'Material Issue', subtitle: 'Issues to hospital departments' },
    'stock-balance': { title: 'Stock Balance', subtitle: 'Opening stock + received − issued, by EDP number' },
    departments: { title: 'Department Master', subtitle: 'Departments that receive store materials' },
    suppliers: { title: 'Supplier Master', subtitle: 'Suppliers and contact information' },
    reports: { title: 'Reports', subtitle: 'Department, PO, indent, transaction and stock reports' },
    alerts: { title: 'Stock Alerts', subtitle: 'Low stock, out of stock and purchase indent reminders' },
    settings: { title: 'Settings', subtitle: 'Account, users, database and application configuration' }
  };

  function applyStoredTheme() {
    let theme = 'light';
    try { theme = localStorage.getItem('srm-theme') || 'light'; } catch (e) {}
    document.documentElement.setAttribute('data-theme', theme);
    setThemeButton(theme);
    let collapsed = false;
    try { collapsed = localStorage.getItem('srm-nav-collapsed') === 'true'; } catch (e) {}
    if (collapsed) document.body.classList.add('nav-collapsed');
  }
  function setThemeButton(theme) {
    const btn = $('#themeBtn');
    if (!btn) return;
    btn.innerHTML = '<i data-lucide="' + (theme === 'dark' ? 'sun' : 'moon') + '"></i>';
    btn.setAttribute('title', theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
    btn.classList.toggle('tone-warn', theme === 'light');
    btn.classList.toggle('tone-bad', theme === 'dark');
    refreshIcons(btn);
  }
  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('srm-theme', next); } catch (e) {}
    setThemeButton(next);
    if (state.route === 'dashboard' || state.route === 'reports') handleRoute();
  }

  function syncNavToggle() {
    const btn = $('#sidebarToggle');
    if (!btn) return;
    const collapsed = document.body.classList.contains('nav-collapsed');
    btn.innerHTML = '<i data-lucide="' + (collapsed ? 'panel-left-open' : 'panel-left-close') + '"></i>';
    btn.setAttribute('aria-label', collapsed ? 'Expand navigation' : 'Collapse navigation');
    btn.setAttribute('title', collapsed ? 'Expand navigation' : 'Collapse navigation');
    refreshIcons(btn);
  }

  function applyRuntimeMode() {}
  function renderUser() {
    const user = state.user;
    if (!user) return;
    $('#userName').textContent = user.name || user.email;
    $('#topUserName').textContent = user.name || user.email;
    $('#userRole').textContent = roleLabel(user.role);
    $('#topUserRole').textContent = roleLabel(user.role);
    $('#appVersion').textContent = 'v' + (user.version || '1.0.0');
  }

  function wireShell() {
    const skipLink = document.querySelector('.skip-link');
    if (skipLink) skipLink.addEventListener('click', function (event) {
      event.preventDefault();
      const auth = $('#authOverlay');
      const target = auth && !auth.hidden ? $('#authContent') : $('#view');
      if (target) target.focus();
    });
    $$('.nav-item').forEach(function (item) {
      const label = item.querySelector('span:not(.nav-badge)');
      if (label) item.setAttribute('data-tooltip', label.textContent.trim());
    });
    syncNavToggle();
    $('#sidebarToggle').addEventListener('click', function () {
      document.body.classList.toggle('nav-collapsed');
      try { localStorage.setItem('srm-nav-collapsed', document.body.classList.contains('nav-collapsed') ? 'true' : 'false'); } catch (e) {}
      syncNavToggle();
    });
    $('#mobileMenuBtn').addEventListener('click', function () { document.body.classList.add('nav-open'); });
    $('#sidebarScrim').addEventListener('click', function () { document.body.classList.remove('nav-open'); });
    $('#sidebarNav').addEventListener('click', function (e) {
      if (e.target.closest('.nav-item')) document.body.classList.remove('nav-open');
    });
    $('#themeBtn').addEventListener('click', toggleTheme);
    $('#refreshBtn').addEventListener('click', function () { handleRoute(); });
    $('#signOutHint').addEventListener('click', async function () {
      try { await apiRequest('/api/auth/logout', {}); } catch (error) {}
      location.reload();
    });
    $('#todayLabel').textContent = todayLabel();
    $('#view').addEventListener('click', function (e) {
      const go = e.target.closest('[data-go]');
      if (go) { location.hash = go.getAttribute('data-go'); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') document.body.classList.remove('nav-open');
    });
  }

  function setActiveNav(name) {
    $$('.nav-item').forEach(function (a) {
      const route = a.getAttribute('data-route');
      const active = route === name || (name === 'reports' && route === 'reports');
      a.classList.toggle('active', active);
      if (active) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }
  function setPageMeta(name, params) {
    const meta = PAGE_META[name] || PAGE_META.dashboard;
    $('#pageTitle').textContent = meta.title;
    let subtitle = meta.subtitle;
    if (name === 'reports' && params && params.type) {
      const labels = { department: 'Department-wise report', po: 'PO-wise material received report', pi: 'Purchase indent report', received: 'Material received history', issue: 'Material issue history', ledger: 'Item transaction ledger', stock: 'Stock balance report' };
      subtitle = labels[params.type] || subtitle;
    }
    $('#pageSubtitle').textContent = subtitle;
    document.title = 'SRM MEDICAL STORE | ' + meta.title;
  }

  function parseRoute() {
    const raw = (location.hash || '#/dashboard').replace(/^#\/?/, '') || 'dashboard';
    const bits = raw.split('?');
    const name = bits[0] || 'dashboard';
    const params = {};
    const qs = bits[1] || '';
    qs.split('&').forEach(function (pair) {
      if (!pair) return;
      const kv = pair.split('=');
      try { params[decodeURIComponent(kv[0])] = decodeURIComponent((kv[1] || '').replace(/\+/g, ' ')); } catch (e) {}
    });
    return { name: name, params: params };
  }

  async function handleRoute() {
    const version = ++routeVersion;
    const parsed = parseRoute();
    state.route = parsed.name;
    closeModal();
    closeAllCombos();
    destroyCharts();
    state.currentReport = null;
    setActiveNav(parsed.name);
    setPageMeta(parsed.name, parsed.params);
    VIEW.innerHTML = '<div class="view-loading"><div class="spinner"></div><p>Loading data…</p></div>';
    try {
      const renderer = ROUTES[parsed.name] || ROUTES.dashboard;
      await renderer(parsed.params || {});
      if (version !== routeVersion) return;
      enhanceDynamic(VIEW);
      refreshIcons(VIEW);
    } catch (error) {
      if (version === routeVersion) renderErrorPage(error);
    }
  }

  function closeAllCombos() {
    state.comboClosers.forEach(function (c) { try { c.close(); } catch (e) {} });
  }

  function renderErrorPage(error) {
    const message = error && error.message ? error.message : String(error);
    VIEW.innerHTML = '<div class="page"><div class="panel" style="max-width:720px;margin:8vh auto"><div class="panel-body pad" style="padding:34px;text-align:center">' +
      '<div class="empty-icon">' + icon('shield-alert') + '</div>' +
      '<h2 style="font-size:18px">This page could not load</h2>' +
      '<p class="muted" style="max-width:520px;margin:8px auto 18px;font-size:12.5px">' + esc(message) + '</p>' +
      '<button class="btn btn-primary" type="button" id="routeRetry">' + icon('refresh-cw') + 'Try again</button>' +
      '</div></div></div>';
    const btn = $('#routeRetry');
    if (btn) btn.addEventListener('click', handleRoute);
    refreshIcons(VIEW);
  }

  function showBootError(error) {
    const overlay = $('#bootOverlay');
    if (!overlay) return;
    overlay.classList.add('denied');
    $('#bootStatus').textContent = 'Access could not be verified.';
    const progress = overlay.querySelector('.boot-progress');
    if (progress) progress.style.display = 'none';
    const message = error && error.message ? error.message : String(error);
    const card = overlay.querySelector('.boot-card');
    const oldHint = card.querySelector('.boot-hint');
    if (oldHint) oldHint.remove();
    const hint = document.createElement('div');
    hint.className = 'boot-hint';
    hint.textContent = message;
    card.appendChild(hint);
    const actions = document.createElement('div');
    actions.className = 'boot-actions';
    actions.innerHTML = '<button class="btn btn-primary" type="button" id="bootRetry">Retry</button>' +
      '<button class="btn" type="button" id="bootInfo">Local server help</button>';
    card.appendChild(actions);
    actions.querySelector('#bootRetry').addEventListener('click', function () { location.reload(); });
    actions.querySelector('#bootInfo').addEventListener('click', function () {
      alert('Start the local server with npm start, then open its loopback address. On first launch, create an administrator account. Administrators can manage local accounts in Settings > Users.');
    });
  }

  async function refreshMasterData() {
    const result = await Promise.all([api('getItems'), api('getDepartments'), api('getSuppliers')]);
    state.items = result[0] || [];
    state.departments = result[1] || [];
    state.suppliers = result[2] || [];
    rebuildMaps();
  }
  function rebuildMaps() {
    state.itemMap = {};
    state.items.forEach(function (i) { state.itemMap[normalizeKey(i.EDP_No)] = i; });
    state.departmentMap = {};
    state.departments.forEach(function (d) { state.departmentMap[d.Department_ID] = d; });
    state.supplierMap = {};
    state.suppliers.forEach(function (s) { state.supplierMap[s.Supplier_ID] = s; });
  }
  async function refreshItems() {
    state.items = (await api('getItems')) || [];
    rebuildMaps();
    updateAlertBadge();
  }
  async function refreshDepartments() {
    state.departments = (await api('getDepartments')) || [];
    rebuildMaps();
  }
  async function refreshSuppliers() {
    state.suppliers = (await api('getSuppliers')) || [];
    rebuildMaps();
  }
  function normalizeKey(value) { return String(value || '').trim().toLowerCase().replace(/\s+/g, ' '); }
  function findItem(edp) { return state.itemMap[normalizeKey(edp)] || null; }

  let alertBadgeTimer = null;
  function updateAlertBadge() {
    clearTimeout(alertBadgeTimer);
    alertBadgeTimer = setTimeout(async function () {
      try {
        const data = await api('getStockAlerts', {});
        const count = (data.counts ? data.counts.low + data.counts.out : 0);
        const badge = $('#alertNavBadge');
        if (badge) {
          badge.textContent = String(count);
          badge.hidden = count <= 0 || currentSettings().LOW_STOCK_NOTIFICATIONS === 'false';
        }
      } catch (e) {}
    }, 350);
  }

  let authResolver = null;

  function clearAuthError(id) {
    const el = document.getElementById(id);
    if (el) { el.textContent = ''; el.hidden = true; }
  }

  function showAuthError(id, message) {
    const el = document.getElementById(id);
    if (el) { el.textContent = message || 'Something went wrong.'; el.hidden = false; }
  }

  function showAuth(needsSetup) {
    const overlay = document.getElementById('authOverlay');
    const setupPanel = document.getElementById('authSetupPanel');
    const loginPanel = document.getElementById('authLoginPanel');
    const setupForm = document.getElementById('setupForm');
    const loginForm = document.getElementById('loginForm');
    if (!overlay || !setupPanel || !loginPanel || !setupForm || !loginForm) {
      return Promise.reject(new Error('Authentication UI is unavailable.'));
    }
    setupPanel.hidden = !needsSetup;
    loginPanel.hidden = !!needsSetup;
    overlay.hidden = false;
    clearAuthError('setupError');
    clearAuthError('loginError');

    if (setupForm.dataset.bound !== '1') {
      setupForm.dataset.bound = '1';
      setupForm.addEventListener('submit', async function (event) {
        event.preventDefault();
        clearAuthError('setupError');
        const name = String(document.getElementById('setupName').value || '').trim();
        const email = String(document.getElementById('setupEmail').value || '').trim();
        const password = String(document.getElementById('setupPassword').value || '');
        if (!name || !email || !password) { showAuthError('setupError', 'Name, email and password are required.'); return; }
        if (password.length < 10 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) { showAuthError('setupError', 'Use at least 10 characters, including a letter and a number.'); return; }
        const button = document.getElementById('setupSubmitBtn');
        button.disabled = true;
        button.textContent = 'Creating account…';
        try {
          const payload = await apiRequest('/api/auth/setup', { name: name, email: email, password: password });
          const data = payload.data || {};
          state.user = data.user || null;
          state.csrfToken = data.csrfToken || '';
          renderUser();
          overlay.hidden = true;
          setupForm.reset();
          if (authResolver) { const resolve = authResolver; authResolver = null; resolve(state.user); }
        } catch (error) {
          showAuthError('setupError', error && error.message ? error.message : 'Could not create admin account.');
        } finally {
          button.disabled = false;
          button.textContent = 'Create admin account';
        }
      });
    }

    if (loginForm.dataset.bound !== '1') {
      loginForm.dataset.bound = '1';
      const passwordInput = document.getElementById('loginPassword');
      const passwordToggle = document.getElementById('toggleLoginPassword');
      const forgotButton = document.getElementById('forgotLogin');
      const forgotHelp = document.getElementById('forgotLoginHelp');
      const emailInput = document.getElementById('loginEmail');
      const rememberEmail = document.getElementById('rememberLogin');
      try {
        const savedEmail = localStorage.getItem('stockInventoryRememberedEmail');
        if (savedEmail && emailInput && rememberEmail) {
          emailInput.value = savedEmail;
          rememberEmail.checked = true;
        }
      } catch (error) { /* Storage may be unavailable. */ }
      if (rememberEmail) rememberEmail.addEventListener('change', function () {
        if (!rememberEmail.checked) {
          try { localStorage.removeItem('stockInventoryRememberedEmail'); } catch (error) {}
        }
      });
      if (passwordToggle && passwordInput) passwordToggle.addEventListener('click', function () {
        const visible = passwordInput.type === 'password';
        passwordInput.type = visible ? 'text' : 'password';
        passwordToggle.setAttribute('aria-pressed', String(visible));
        passwordToggle.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
        passwordToggle.innerHTML = icon(visible ? 'eye-off' : 'eye');
        refreshIcons();
      });
      if (forgotButton && forgotHelp) {
        forgotButton.setAttribute('aria-expanded', 'false');
        forgotButton.setAttribute('aria-controls', 'forgotLoginHelp');
        forgotButton.addEventListener('click', function () {
          forgotHelp.hidden = !forgotHelp.hidden;
          forgotButton.setAttribute('aria-expanded', String(!forgotHelp.hidden));
        });
      }
      loginForm.addEventListener('submit', async function (event) {
        event.preventDefault();
        clearAuthError('loginError');
        const email = String(document.getElementById('loginEmail').value || '').trim();
        const password = String(document.getElementById('loginPassword').value || '');
        if (!email || !password) { showAuthError('loginError', 'Email and password are required.'); return; }
        const button = document.getElementById('loginSubmitBtn');
        button.disabled = true;
        button.textContent = 'Signing in…';
        try {
          const payload = await apiRequest('/api/auth/login', { email: email, password: password });
          try {
            if (rememberEmail && rememberEmail.checked) localStorage.setItem('stockInventoryRememberedEmail', email);
            else localStorage.removeItem('stockInventoryRememberedEmail');
          } catch (error) { /* Storage may be unavailable. */ }
          const data = payload.data || {};
          state.user = data.user || null;
          state.csrfToken = data.csrfToken || '';
          renderUser();
          overlay.hidden = true;
          loginForm.reset();
          if (passwordInput) passwordInput.type = 'password';
          if (passwordToggle) {
            passwordToggle.setAttribute('aria-pressed', 'false');
            passwordToggle.setAttribute('aria-label', 'Show password');
            passwordToggle.innerHTML = icon('eye');
            refreshIcons();
          }
          if (forgotHelp) forgotHelp.hidden = true;
          if (forgotButton) forgotButton.setAttribute('aria-expanded', 'false');
          if (authResolver) { const resolve = authResolver; authResolver = null; resolve(state.user); }
        } catch (error) {
          showAuthError('loginError', error && error.message ? error.message : 'Could not sign in.');
        } finally {
          button.disabled = false;
          button.textContent = 'Sign in';
        }
      });
    }

    const focusTarget = needsSetup ? document.getElementById('setupName') : document.getElementById('loginEmail');
    if (focusTarget) focusTarget.focus();
    return new Promise(function (resolve) { authResolver = resolve; });
  }

  async function bootAuthenticated() {
    renderUser();
    try {
      const settingsData = await api('getSettings');
      state.settings = settingsData && settingsData.settings ? settingsData.settings : null;
    } catch (ignored) {}
    await refreshMasterData();
    const bootOverlay = $('#bootOverlay');
    if (bootOverlay && bootOverlay.parentNode) bootOverlay.parentNode.removeChild(bootOverlay);
    else if (bootOverlay) bootOverlay.style.display = 'none';
    const shell = $('#appShell');
    if (shell) shell.hidden = false;
    if (!location.hash) location.hash = '#/dashboard';
    window.addEventListener('hashchange', handleRoute);
    await handleRoute();
    updateAlertBadge();
  }

  async function init() {
    applyStoredTheme();
    applyRuntimeMode();
    wireShell();
    try {
      const user = await api('getCurrentUser');
      if (user && (user.needsSetup || user.needsAuth)) {
        const bootOverlay = $('#bootOverlay');
        if (bootOverlay) bootOverlay.style.display = 'none';
        await showAuth(!!user.needsSetup);
      } else {
        state.user = user;
      }
      await bootAuthenticated();
    } catch (error) {
      showBootError(error);
    }
  }
  /* --------------------------------------------------------------------------
   * Chart helpers
   * -------------------------------------------------------------------------- */

  function destroyCharts() {
    state.charts.forEach(function (chart) { try { chart.destroy(); } catch (e) {} });
    state.charts = [];
  }
  function chartTheme() {
    const css = getComputedStyle(document.documentElement);
    return {
      ink: css.getPropertyValue('--ink').trim(),
      muted: css.getPropertyValue('--muted').trim(),
      line: css.getPropertyValue('--line').trim(),
      teal: css.getPropertyValue('--teal-bright').trim(),
      orange: css.getPropertyValue('--orange').trim(),
      red: css.getPropertyValue('--red').trim(),
      green: css.getPropertyValue('--green').trim(),
      navy: css.getPropertyValue('--navy-3').trim(),
      surface: css.getPropertyValue('--surface').trim()
    };
  }
  function baseChartOptions(theme) {
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    return {
      responsive: true,
      maintainAspectRatio: false,
      animation: reduce ? false : { duration: 420 },
      plugins: {
        legend: { labels: { color: theme.muted, font: { family: 'Noto Sans', size: 10.5, weight: '600' }, boxWidth: 10, boxHeight: 10, usePointStyle: true } },
        tooltip: {
          backgroundColor: theme.surface === '#ffffff' ? '#1f2937' : '#f3f4f6',
          titleColor: theme.surface === '#ffffff' ? '#fff' : '#111827',
          bodyColor: theme.surface === '#ffffff' ? '#dbe9f2' : '#18354f',
          borderColor: theme.line, borderWidth: 1, padding: 9, cornerRadius: 8,
          titleFont: { family: 'Noto Sans', size: 11, weight: '700' },
          bodyFont: { family: 'IBM Plex Mono', size: 10.5 }
        }
      },
      scales: {
        x: { grid: { color: theme.line, drawBorder: false }, ticks: { color: theme.muted, font: { family: 'IBM Plex Mono', size: 9.5 } } },
        y: { grid: { color: theme.line, drawBorder: false }, ticks: { color: theme.muted, font: { family: 'IBM Plex Mono', size: 9.5 }, precision: 0 }, beginAtZero: true }
      }
    };
  }
  function mountChart(id, config) {
    if (!window.Chart) return null;
    const canvas = document.getElementById(id);
    if (!canvas) return null;
    const chart = new Chart(canvas.getContext('2d'), config);
    state.charts.push(chart);
    return chart;
  }

  /* --------------------------------------------------------------------------
   * Shared page helpers
   * -------------------------------------------------------------------------- */

  function currentSettings() { return state.settings || {}; }
  function pageSize() {
    const value = Number(currentSettings().DEFAULT_PAGE_SIZE);
    return isFinite(value) && value >= 5 ? Math.round(value) : 15;
  }
  function canWrite() { return !!(state.user && state.user.canWrite); }
  function isAdmin() { return !!(state.user && state.user.isAdmin); }
  function requireWrite() {
    if (canWrite()) return true;
    toast('Read-only access', 'Your Viewer role cannot change inventory records.', 'warn');
    return false;
  }
  function requireAdmin() {
    if (isAdmin()) return true;
    toast('Administrator access required', 'Only an Administrator can perform this action.', 'warn');
    return false;
  }
  function field(labelText, controlHtml, hintHtml) {
    const id = String(controlHtml || '').match(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/);
    return '<div class="field"><label' + (id ? ' for="' + escAttr(id[1]) + '"' : '') + '>' + esc(labelText) + '</label>' + controlHtml +
      (hintHtml ? '<div class="field-hint">' + hintHtml + '</div>' : '') + '</div>';
  }
  function panel(title, subtitle, bodyHtml, actionsHtml) {
    return '<section class="panel"><div class="panel-head"><div><h3>' + esc(title) + '</h3>' +
      (subtitle ? '<p>' + esc(subtitle) + '</p>' : '') + '</div>' + (actionsHtml || '') + '</div>' +
      '<div class="panel-body">' + bodyHtml + '</div></section>';
  }
  function emptyBlock(iconName, title, text, actionHtml) {
    return '<div class="empty-state"><div class="empty-icon">' + icon(iconName || 'inbox') + '</div>' +
      '<h4>' + esc(title || 'Nothing to show yet') + '</h4><p>' + esc(text || '') + '</p>' + (actionHtml || '') + '</div>';
  }
  function kpiBox(labelText, valueHtml) {
    return '<div class="kpi"><span>' + esc(labelText) + '</span><strong>' + valueHtml + '</strong></div>';
  }
  function optionHtml(items, selected) {
    return (items || []).map(function (item) {
      const opt = typeof item === 'string' ? { value: item, label: item } : item;
      return '<option value="' + escAttr(opt.value) + '"' + (String(opt.value) === String(selected) ? ' selected' : '') + '>' + esc(opt.label) + '</option>';
    }).join('');
  }
  function uniqueSorted(values) {
    const seen = {};
    const out = [];
    (values || []).forEach(function (v) {
      const s = String(v === null || v === undefined ? '' : v).trim();
      if (!s || seen[s.toLowerCase()]) return;
      seen[s.toLowerCase()] = true;
      out.push(s);
    });
    return out.sort(function (a, b) { return a.localeCompare(b); });
  }
  function itemComboOptions(options) {
    const opts = options || {};
    return state.items.filter(function (i) { return opts.includeInactive ? true : i.Active; }).map(function (i) {
      return {
        value: i.EDP_No,
        label: i.Item_Name,
        meta: i.EDP_No + ' · ' + i.Unit + ' · Available ' + fmt(i.Available_Stock),
        raw: i
      };
    });
  }
  function departmentComboOptions() {
    return state.departments.filter(function (d) { return d.Active; }).map(function (d) {
      return { value: d.Department_ID, label: d.Department_Name, meta: d.Department_Code + (d.Contact_Person ? ' · ' + d.Contact_Person : ''), raw: d };
    });
  }
  function supplierComboOptions() {
    return state.suppliers.filter(function (s) { return s.Active; }).map(function (s) {
      return { value: s.Supplier_ID, label: s.Supplier_Name, meta: (s.Contact_Person || '') + (s.Phone ? ' · ' + s.Phone : ''), raw: s };
    });
  }
  function categoryList(rows) { return uniqueSorted((rows || []).map(function (r) { return r.Category; })); }
  function conditionOptions() { return [{ value: '', label: 'All conditions' }, { value: 'Sufficient Stock', label: 'Sufficient Stock' }, { value: 'Low Stock', label: 'Low Stock' }, { value: 'Out of Stock', label: 'Out of Stock' }]; }
  function loadingBlock(text) {
    return '<div class="loading-inline"><div class="spinner"></div><span>' + esc(text || 'Loading…') + '</span></div>';
  }
  function filenameStamp() { return todayInput().replace(/-/g, ''); }
  function csvColumnsFromTable(columns) {
    return (columns || []).filter(function (c) { return c.export !== false && c.label; });
  }
  function tableLoadingHtml(text) { return '<div class="table-panel">' + loadingBlock(text) + '</div>'; }
  function parseCsvText(text) {
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    const src = String(text || '');
    for (let i = 0; i < src.length; i++) {
      const ch = src.charAt(i);
      if (quoted) {
        if (ch === '"') {
          if (src.charAt(i + 1) === '"') { cell += '"'; i++; }
          else quoted = false;
        } else cell += ch;
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ',') {
        row.push(cell); cell = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && src.charAt(i + 1) === '\n') i++;
        row.push(cell); cell = '';
        if (row.some(function (c) { return String(c).trim() !== ''; })) rows.push(row);
        row = [];
      } else {
        cell += ch;
      }
    }
    row.push(cell);
    if (row.some(function (c) { return String(c).trim() !== ''; })) rows.push(row);
    return rows;
  }
  function parseItemImportCsv(text) {
    const rows = parseCsvText(text);
    if (rows.length < 2) throw new Error('The file must include a header row and at least one data row.');
    const map = {
      edpno: 'edpNo', edp: 'edpNo', edp_no: 'edpNo', edpnumber: 'edpNo', 'edp number': 'edpNo',
      itemname: 'itemName', item: 'itemName', item_name: 'itemName', 'item name': 'itemName',
      category: 'category', unit: 'unit', uom: 'unit',
      openingstock: 'openingStock', opening_stock: 'openingStock', 'opening stock': 'openingStock',
      alertqty: 'alertQty', alert_qty: 'alertQty', 'alert qty': 'alertQty', minimumalert: 'alertQty',
      alertenabled: 'alertEnabled', alert_enabled: 'alertEnabled',
      active: 'active'
    };
    const headerKeys = rows[0].map(function (h) {
      return map[normalizeKey(h).replace(/\s+/g, '')] || map[normalizeKey(h)] || '';
    });
    return rows.slice(1).map(function (cells) {
      const obj = {};
      headerKeys.forEach(function (key, idx) { if (key) obj[key] = cells[idx] === undefined ? '' : cells[idx]; });
      return obj;
    }).filter(function (obj) { return Object.keys(obj).some(function (k) { return String(obj[k]).trim() !== ''; }); });
  }

  /* --------------------------------------------------------------------------
   * Dashboard
   * -------------------------------------------------------------------------- */

  const DASHBOARD_RED = '#CF002B';
  const DASHBOARD_PURPLE = '#7353C6';

  function dashboardEmpty(message) {
    return '<div class="dash-empty">' + icon('inbox') + '<span>' + esc(message) + '</span></div>';
  }

  function dashboardKpiCard(label, value, tone, target, iconName, description) {
    return '<button type="button" class="dash-kpi tone-' + tone + '" data-go="' + escAttr(target) + '">' +
      '<span class="dash-icon" aria-hidden="true">' + icon(iconName) + '</span>' +
      '<span class="dash-kpi-copy"><span class="dash-kpi-label">' + esc(label) + '</span>' +
      '<strong class="dash-kpi-value">' + fmt(value) + '</strong></span>' +
      (description ? '<span class="dash-kpi-description">' + esc(description) + '</span>' : '') + '</button>';
  }
  function dashboardIndentCard(label, count, tone, iconName, range) {
    const route = routeWithParams('purchase-indents', { from: range.from, to: range.to, status: label });
    return '<a class="dash-indent-card tone-' + tone + '" href="' + escAttr(route) + '">' +
      '<span class="dash-icon" aria-hidden="true">' + icon(iconName) + '</span>' +
      '<span>' + esc(label) + '</span><strong>' + fmt(count) + '</strong></a>';
  }

  function renderDashboardMovementChart(movement) {
    const host = $('#dashMovementChartWrap');
    const labels = movement.labels;
    const quantities = [...movement.received, ...movement.issued];
    const peak = Math.max(...quantities);
    if (!(peak > 0)) {
      host.innerHTML = dashboardEmpty('No material movement in the selected range.');
      return;
    }
    const longestLabelPair = Math.max(...labels.map(function (_, index) {
      return [movement.received[index], movement.issued[index]].reduce(function (width, value) {
        if (value <= 0) return width;
        const text = fmt(value);
        const digits = text.replace(/[,.]/g, '').length;
        return width + digits * 7 + (text.length - digits) * 3;
      }, 0);
    }));
    const minWidth = 92 + labels.length * Math.max(46, Math.ceil(longestLabelPair / 0.84) + 4);
    host.innerHTML = '<div class="dash-movement-scroll" tabindex="0" role="region" aria-label="Monthly material movement chart">' +
      '<div class="dash-chart-frame" style="min-width:' + minWidth + 'px">' +
        '<canvas id="dashMovementChart" aria-label="Monthly quantities received and issued" role="img"></canvas>' +
      '</div></div>';

    const theme = chartTheme();
    const options = baseChartOptions(theme);
    options.animation = false;
    options.layout = { padding: { top: 14, right: 8 } };
    options.plugins.legend.position = 'top';
    options.plugins.legend.align = 'end';
    options.plugins.legend.labels.font = { size: 12, weight: '600' };
    options.plugins.legend.labels.padding = 18;
    options.plugins.tooltip.callbacks = {
      label: function (ctx) { return ctx.dataset.label + ': ' + fmt(ctx.parsed.y) + (movement.unit ? ' ' + movement.unit : ''); }
    };
    options.scales.x.grid.display = false;
    options.scales.x.ticks = { color: theme.muted, font: { size: 12 }, maxRotation: 0 };
    options.scales.y.ticks = { color: theme.muted, font: { size: 12 }, maxTicksLimit: 6, callback: fmt };
    options.scales.y.suggestedMax = peak * 1.12;
    options.scales.y.title = {
      display: true,
      text: 'Quantity' + (movement.unit ? ' (' + movement.unit + ')' : ''),
      color: theme.muted,
      font: { size: 11, weight: '600' }
    };
    const valueLabels = {
      id: 'dashValueLabels',
      afterDatasetsDraw(chart) {
        const ctx = chart.ctx;
        ctx.save();
        ctx.font = '700 12px ' + Chart.defaults.font.family;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        chart.data.datasets.forEach(function (dataset, index) {
          if (!chart.isDatasetVisible(index)) return;
          chart.getDatasetMeta(index).data.forEach(function (bar, month) {
            const value = dataset.data[month];
            if (value <= 0) return;
            // Mark subpixel bars at their true value on the shared axis.
            if (bar.height < 2) {
              ctx.fillStyle = dataset.backgroundColor;
              ctx.fillRect(bar.x - bar.width / 2, bar.y - 1, bar.width, 2);
            }
            ctx.fillStyle = theme.ink;
            ctx.fillText(fmt(value), bar.x, bar.y - 5);
          });
        });
        ctx.restore();
      }
    };
    mountChart('dashMovementChart', {
      type: 'bar',
      data: {
        labels,
        datasets: [
          { label: 'Received', data: movement.received, backgroundColor: DASHBOARD_RED },
          { label: 'Issued', data: movement.issued, backgroundColor: DASHBOARD_PURPLE }
        ].map(function (series) {
          return { ...series, borderRadius: 3, maxBarThickness: 38, barPercentage: 0.82, categoryPercentage: 0.84 };
        })
      },
      options,
      plugins: [valueLabels]
    });
  }

  function renderDashboardCategoryChart(category) {
    const host = $('#dashCategoryChartWrap');
    const table = $('#dashCategoryTable');
    const rows = category.rows;
    $('#dashDonutCenterValue').textContent = fmt(category.totalHealthy);
    const palette = [DASHBOARD_RED, '#FFB800', '#00A33D', DASHBOARD_PURPLE, '#72C52A', '#7225C5', '#2276AB', '#626D87'];
    const colors = rows.map(function (_, index) { return palette[index % palette.length]; });
    table.innerHTML = '<table class="dash-table dash-category-table"><thead><tr>' +
      '<th scope="col">Category</th><th scope="col">Items</th><th scope="col">Share (%)</th></tr></thead><tbody>' +
      rows.map(function (row, index) {
        return '<tr><td><span class="dash-category-name"><span class="dash-cat-dot" aria-hidden="true" style="background:' + colors[index] + '"></span>' +
          esc(row.category) + '</span></td><td>' + fmt(row.items) + '</td><td>' + row.share.toFixed(1) + '%</td></tr>';
      }).join('') +
      (rows.length ? '' : '<tr><td colspan="3">No healthy stock categories.</td></tr>') +
      '</tbody><tfoot><tr><th scope="row">Total</th><td>' + fmt(category.totalHealthy) + '</td><td>' +
        (category.totalHealthy ? '100.0%' : '0.0%') + '</td></tr></tfoot></table>';
    if (!rows.length) {
      host.classList.add('dash-donut-empty');
      return;
    }
    const theme = chartTheme();
    host.innerHTML = '<canvas id="dashCategoryChart" role="img" aria-label="Healthy items by category"></canvas>';
    mountChart('dashCategoryChart', {
      plugins: [{
        id: 'dashCategoryShares',
        afterDatasetsDraw(chart) {
          const ctx = chart.ctx;
          ctx.save();
          ctx.font = '700 11px ' + Chart.defaults.font.family;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          chart.getDatasetMeta(0).data.forEach(function (arc, index) {
            if (rows[index].share < 6 || arc.outerRadius < 60) return;
            const point = arc.getCenterPoint();
            ctx.fillStyle = [1, 3, 4].includes(index % palette.length) ? '#111' : '#fff';
            ctx.fillText(rows[index].share.toFixed(1) + '%', point.x, point.y);
          });
          ctx.restore();
        }
      }],
      type: 'doughnut',
      data: {
        labels: rows.map(function (row) { return row.category; }),
        datasets: [{
          data: rows.map(function (row) { return row.items; }),
          backgroundColor: colors, borderColor: theme.surface, borderWidth: 2, hoverOffset: 4
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false, cutout: '53%', animation: false, layout: { padding: 4 },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              label: function (ctx) {
                return ctx.label + ': ' + fmt(ctx.parsed) + ' items (' + fmt(rows[ctx.dataIndex].share) + '%)';
              }
            }
          }
        }
      }
    });
  }

  function renderDashboardDepartmentChart(department) {
    const host = $('#dashDeptChartWrap');
    const rows = department.rows;
    if (!rows.length) {
      host.innerHTML = dashboardEmpty('No department consumption in the selected range.');
      return;
    }
    const maximum = rows[0].issuedQty || 1;
    host.innerHTML = '<ol class="dash-dept-chart" aria-label="Departments ranked by issued quantity">' +
      rows.map(function (row, index) {
        return '<li><span class="dash-rank">' + (index + 1) + '</span><span class="dash-dept-name" title="' + escAttr(row.department) + '">' + esc(row.department) + '</span>' +
          '<span class="dash-dept-track" aria-hidden="true"><span style="width:' + (row.issuedQty / maximum * 100) + '%"></span></span>' +
          '<strong>' + fmt(row.issuedQty) + '</strong></li>';
      }).join('') + '</ol>';
    if (rows.length > 8) {
      host.tabIndex = 0;
      host.setAttribute('role', 'region');
      host.setAttribute('aria-label', 'Scrollable department consumption');
    }
  }

  function renderDashboardRecentMovement(rows) {
    $('#dashRecentMovementTable').innerHTML = rows.length
      ? '<table class="dash-table dash-movement-table"><thead><tr>' +
          '<th scope="col">Date</th><th scope="col">Type</th><th scope="col">Item Name</th><th scope="col">Qty</th><th scope="col" aria-label="Department">Dept.</th>' +
        '</tr></thead><tbody>' + rows.map(function (row) {
          const received = row.type === 'Received';
          const date = row.dateIso ? new Date(row.dateIso + 'T00:00:00Z').toLocaleDateString('en-GB', {
            day: 'numeric', month: 'short', timeZone: 'UTC'
          }) : row.date;
          return '<tr><td><time datetime="' + escAttr(row.dateIso) + '" title="' + escAttr(row.date) + '">' + esc(date) + '</time></td>' +
            '<td><span class="dash-status ' + (received ? 'tone-good' : 'tone-bad') + '">' + esc(row.type) + '</span></td>' +
            '<td>' + esc(textOrDash(row.itemName)) + '</td><td><strong>' + fmt(row.quantity) + '</strong>' +
              (row.unit ? '<span class="dash-cell-unit">' + esc(row.unit) + '</span>' : '') + '</td>' +
            '<td>' + esc(received ? '—' : textOrDash(row.department)) + '</td></tr>';
        }).join('') + '</tbody></table>'
      : dashboardEmpty('No recent movement in the selected range.');
  }

  function renderDashboardLowStock(rows) {
    $('#dashLowStockTable').innerHTML = rows.length
      ? '<table class="dash-table dash-low-table"><thead><tr>' +
          '<th scope="col">EDP Number</th><th scope="col">Item Name</th><th scope="col">Available Qty</th><th scope="col">Min Qty</th>' +
        '</tr></thead><tbody>' + rows.map(function (row) {
          return '<tr><td>' + esc(textOrDash(row.edpNo)) + '</td>' +
            '<td><strong>' + esc(textOrDash(row.itemName)) + '</strong></td>' +
            '<td><strong class="dash-low-qty">' + fmt(row.availableQty) + '</strong>' +
              (row.unit ? '<span class="dash-cell-unit">' + esc(row.unit) + '</span>' : '') + '</td><td>' + fmt(row.minQty) + '</td></tr>';
        }).join('') + '</tbody></table>'
      : dashboardEmpty('No low stock alerts.');
  }

  async function renderDashboard() {
    const version = routeVersion;
    const todayKey = appTodayKey();
    const from = monthsAgoInput(5, true);
    const to = todayInput();
    const unit = state.dashboardUnit || '';
    const data = await task(api('getDashboardData', { todayKey, from, to, unit }), 'Loading inventory overview…');
    if (version !== routeVersion) return;

    state.dashboardUnit = data.selectedUnit;
    const cards = data.summaryCards;
    const indent = data.indentStatus;
    const department = data.departmentConsumption;
    const canAct = canWrite();
    const disabled = canAct ? '' : ' disabled';
    const unitOptions = data.availableUnits.length ? data.availableUnits : [{ value: '', label: 'No units' }];

    VIEW.innerHTML = '<div class="page dashboard-page">' +
      '<header class="dash-hero">' +
        '<div class="dash-heading"><span class="dash-heading-icon" aria-hidden="true">' + icon('warehouse') + '</span>' +
          '<div><h2>Stock position</h2><p>As of ' + esc(inputToDisplay(data.range.to)) + '</p></div></div>' +
        '<div class="dash-actions">' +
          '<button class="btn dash-primary" type="button" id="dashBtnReceive"' + disabled + '>' + icon('package-plus') + 'Receive Material</button>' +
          '<button class="btn dash-primary" type="button" id="dashBtnIssue"' + disabled + '>' + icon('package-minus') + 'Issue Material</button>' +
          '<button class="btn dash-primary" type="button" id="dashBtnAddItem"' + (isAdmin() ? '' : ' disabled') + '>' + icon('list-plus') + 'Add Item</button>' +
        '</div>' +
      '</header>' +

      '<section class="dash-kpi-grid" aria-label="Current stock summary">' +
        dashboardKpiCard('Total Registered Items', cards.totalItems, 'bad', '#/stock-balance', 'boxes') +
        dashboardKpiCard('In Stock (Healthy)', cards.healthy, 'good', routeWithParams('stock-balance', { condition: 'Sufficient Stock' }), 'package-check', 'Above minimum') +
        dashboardKpiCard('Low Stock', cards.low, 'warn', routeWithParams('stock-balance', { condition: 'Low Stock' }), 'triangle-alert', 'At or below minimum') +
        dashboardKpiCard('Out of Stock', cards.out, 'purple', routeWithParams('stock-balance', { condition: 'Out of Stock' }), 'package-x', 'No stock') +
      '</section>' +

      '<div class="dash-main-grid">' +
        '<section class="dash-panel dash-panel-movement">' +
          '<div class="dash-panel-head"><div class="dash-panel-title">' + icon('chart-column-big') + '<div><h3>Material Received vs Issued</h3><p>' +
            esc(data.movementByMonth.labels[0] + ' – ' + data.movementByMonth.labels.at(-1)) + '</p></div></div>' +
            '<label class="dash-unit">Unit <select class="select" id="dashUnit"' + (data.availableUnits.length ? '' : ' disabled') + '>' +
              optionHtml(unitOptions, state.dashboardUnit) + '</select></label>' +
          '</div>' +
          '<div class="dash-movement-chart" id="dashMovementChartWrap"></div>' +
        '</section>' +
        '<section class="dash-panel dash-panel-category">' +
          '<div class="dash-panel-head"><div class="dash-panel-title">' + icon('chart-pie') + '<div><h3>Stock by Category</h3><p>Healthy stock distribution as of ' + esc(inputToDisplay(data.range.to)) + '</p></div></div></div>' +
          '<div class="dash-category-layout">' +
            '<div class="dash-donut-wrap"><div class="dash-donut-chart" id="dashCategoryChartWrap"></div>' +
              '<div class="dash-donut-center"><strong id="dashDonutCenterValue"></strong><span>Healthy items</span></div></div>' +
            '<div class="dash-category-summary" id="dashCategoryTable"></div>' +
          '</div>' +
        '</section>' +
      '</div>' +

      '<div class="dash-row4">' +
        '<section class="dash-panel dash-panel-consumption">' +
          '<div class="dash-panel-head"><div class="dash-panel-title">' + icon('hospital') + '<div><h3>Department-wise Consumption</h3><p>Issued quantity' +
            (department.unit ? ' (' + esc(department.unit) + ')' : '') + '</p></div></div></div>' +
          '<div class="dash-dept-scroll" id="dashDeptChartWrap"></div>' +
        '</section>' +

        '<div class="dash-stack">' +
          '<section class="dash-panel dash-panel-indent">' +
            '<div class="dash-panel-head"><div class="dash-panel-title">' + icon('clipboard-list') + '<h3>Purchase Indent Status</h3></div><a class="dash-link" href="#/purchase-indents">Open indents ' + icon('arrow-up-right') + '</a></div>' +
            '<div class="dash-indent-grid">' +
              dashboardIndentCard('Pending', indent.pending, 'bad', 'hourglass', data.range) +
              dashboardIndentCard('Partial', indent.partiallyReceived, 'warn', 'loader-circle', data.range) +
              dashboardIndentCard('Received', indent.fullyReceived, 'good', 'clipboard-check', data.range) +
            '</div>' +
          '</section>' +
          '<section class="dash-panel dash-panel-recent">' +
            '<div class="dash-panel-head"><div class="dash-panel-title">' + icon('history') + '<h3>Recent Movement</h3></div></div>' +
            '<div class="dash-recent-scroll" id="dashRecentMovementTable" tabindex="0" role="region" aria-label="Recent movement transactions"></div>' +
          '</section>' +
        '</div>' +

        '<section class="dash-panel dash-alerts">' +
          '<div class="dash-panel-head"><div class="dash-panel-title">' + icon('bell-ring') + '<div><h3>Low Stock Alerts</h3><p>At or below minimum · ' + fmt(data.lowStockAlertCount) + ' items</p></div></div></div>' +
          '<div id="dashLowStockTable"></div>' +
          '<div class="dash-lowstock-footer"><a class="dash-link dash-alert-link" href="#/alerts?condition=Low%20Stock">View All Low Stock Items ' + icon('arrow-right') + '</a></div>' +
        '</section>' +
      '</div>' +
    '</div>';

    $('#dashUnit').addEventListener('change', function (event) {
      state.dashboardUnit = event.currentTarget.value;
      handleRoute();
    });
    $('#dashBtnReceive').addEventListener('click', function () { openMaterialReceivedForm({}); });
    $('#dashBtnIssue').addEventListener('click', function () { openMaterialIssueForm(); });
    $('#dashBtnAddItem').addEventListener('click', function () { openItemForm(null); });

    renderDashboardMovementChart(data.movementByMonth);
    renderDashboardCategoryChart(data.categoryStock);
    renderDashboardDepartmentChart(department);
    renderDashboardRecentMovement(data.recentMovement);
    renderDashboardLowStock(data.lowStockAlerts);
  }

  /* --------------------------------------------------------------------------
   * Item master
   * -------------------------------------------------------------------------- */

  function itemColumns() {
    return [
      { key: 'EDP_No', label: 'EDP Number', sortable: true, sortValue: function (r) { return Number(String(r.EDP_No).replace(/\D+/g, '')) || r.EDP_No; }, render: function (r) { return '<strong class="num">' + esc(r.EDP_No) + '</strong>'; } },
      { key: 'Item_Name', label: 'Item name', sortable: true, render: function (r) { return '<strong>' + esc(r.Item_Name) + '</strong>' + (r.Active ? '' : ' <span class="badge">Inactive</span>'); } },
      { key: 'Category', label: 'Category', sortable: true },
      { key: 'Unit', label: 'Unit', render: function (r) { return '<span class="badge navy no-dot">' + esc(r.Unit) + '</span>'; } },
      { key: 'Opening_Stock', label: 'Opening', align: 'right', sortable: true, render: function (r) { return '<span class="num">' + fmt(r.Opening_Stock) + '</span>'; } },
      { key: 'Total_Received', label: 'Received', align: 'right', sortable: true, render: function (r) { return '<span class="num text-good">' + fmt(r.Total_Received) + '</span>'; } },
      { key: 'Total_Issued', label: 'Issued', align: 'right', sortable: true, render: function (r) { return '<span class="num text-warn">' + fmt(r.Total_Issued) + '</span>'; } },
      { key: 'Available_Stock', label: 'Available', align: 'right', sortable: true, render: function (r) { return '<strong class="num">' + fmt(r.Available_Stock) + '</strong>'; } },
      { key: 'Alert_Qty', label: 'Alert qty', align: 'right', sortable: true, render: function (r) { return '<span class="num muted">' + fmt(r.Alert_Qty) + '</span>'; } },
      { key: 'Stock_Condition', label: 'Condition', sortable: true, render: function (r) { return conditionBadge(r.Stock_Condition); } },
      {
        key: 'actions', label: '', export: false, className: 'right', render: function (r) {
          let actions = '<button class="btn btn-sm" type="button" data-act="ledger">' + icon('history') + 'Ledger</button>';
          if (isAdmin()) actions += '<button class="btn btn-sm" type="button" data-act="edit">' + icon('pencil') + 'Edit</button>';
          return '<div class="table-actions">' + actions + '</div>';
        }
      }
    ];
  }

  async function renderItems() {
    const version = routeVersion;
    const data = await task(api('getItems'), 'Loading item master…');
    if (version !== routeVersion) return;
    state.items = data || [];
    rebuildMaps();
    updateAlertBadge();
    const cols = itemColumns();
    VIEW.innerHTML = '<div class="page">' +
      '<div class="page-toolbar"><div class="left">' +
        (isAdmin() ? '<button class="btn btn-primary" type="button" id="addItemBtn">' + icon('plus') + 'Add item</button>' +
          '<button class="btn" type="button" id="importItemsBtn">' + icon('upload') + 'Import CSV</button>' : '') +
        '<button class="btn" type="button" id="exportItemsBtn">' + icon('download') + 'Export CSV</button>' +
        '<button class="btn" type="button" id="printItemsBtn">' + icon('printer') + 'Print</button>' +
      '</div><div class="right"><span class="tiny muted">' + esc(String(state.items.length)) + ' items · opening + received − issued = available</span></div></div>' +
      '<div class="filter-bar">' +
        '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="itemSearch" placeholder="Search EDP, item or category"></div>' +
        '<div class="field"><label>Category</label><select class="select" id="itemCategory">' + optionHtml([{ value: '', label: 'All categories' }].concat(categoryList(state.items)), '') + '</select></div>' +
        '<div class="field"><label>Condition</label><select class="select" id="itemCondition">' + optionHtml(conditionOptions(), '') + '</select></div>' +
        '<div class="field"><label>Status</label><select class="select" id="itemActive">' + optionHtml([{ value: '', label: 'All statuses' }, { value: 'true', label: 'Active only' }, { value: 'false', label: 'Inactive only' }], '') + '</select></div>' +
      '</div>' +
      '<div id="itemsTable"></div>' +
    '</div>';

    let currentRows = state.items.slice();
    const queryLatest = latestQuery();
    const table = new DataTable($('#itemsTable'), {
      columns: cols,
      rows: currentRows,
      pageSize: pageSize(),
      emptyIcon: 'package',
      emptyTitle: 'No items found',
      emptyText: 'Adjust the filters or add your first item to the Item Master.',
      onAction: function (action, row) {
        if (action === 'ledger') openLedgerModal(row);
        else if (action === 'edit') openItemForm(row);
      }
    });

    function filters() {
      return {
        search: $('#itemSearch').value.trim(),
        category: $('#itemCategory').value,
        condition: $('#itemCondition').value,
        active: $('#itemActive').value
      };
    }
    async function applyFilters() {
      try {
        const result = await queryLatest('getItems', filters());
        if (!result.current || !table.el.isConnected) return;
        currentRows = result.data || [];
        table.setRows(currentRows);
      } catch (error) { showError(error, 'Could not filter items'); }
    }
    const applyDebounced = debounce(applyFilters, 260);
    $('#itemSearch').addEventListener('input', applyDebounced);
    ['itemCategory', 'itemCondition', 'itemActive'].forEach(function (id) {
      $('#' + id).addEventListener('change', applyFilters);
    });

    if (isAdmin()) {
      $('#addItemBtn').addEventListener('click', function () { openItemForm(null); });
      $('#importItemsBtn').addEventListener('click', openItemImport);
    }
    $('#exportItemsBtn').addEventListener('click', function () {
      exportCsvFile('SRM_Item_Master_' + filenameStamp() + '.csv', cols, currentRows);
    });
    $('#printItemsBtn').addEventListener('click', function () {
      printRows('Item Master', currentRows.length + ' items · Generated ' + todayLabel(), cols, currentRows);
    });
  }

  function openItemForm(item) {
    if (!requireAdmin()) return;
    const editing = !!item;
    const tags = state.items.map(function (i) { return i.Category; }).filter(Boolean);
    const categories = uniqueSorted(tags);
    const modal = openModal({
      title: editing ? 'Edit item · ' + item.EDP_No : 'Add item',
      subtitle: editing ? 'Update the item master record. EDP numbers lock once transactions exist.' : 'Register a new item in the medical store master.',
      body: '<div class="form-grid cols-2">' +
        field('EDP Number', '<input class="input num" type="text" id="itemF_edp" placeholder="Auto-generated when left blank" value="' + escAttr(editing ? item.EDP_No : '') + '">', 'EDP numbers cannot be changed after transactions are recorded.') +
        field('Item name', '<input class="input" type="text" id="itemF_name" value="' + escAttr(editing ? item.Item_Name : '') + '">') +
        field('Category', '<input class="input" type="text" id="itemF_category" list="itemCategoryList" value="' + escAttr(editing ? item.Category : '') + '"><datalist id="itemCategoryList">' + categories.map(function (c) { return '<option value="' + escAttr(c) + '"></option>'; }).join('') + '</datalist>') +
        field('Unit of measurement', '<input class="input" type="text" id="itemF_unit" placeholder="Pcs, Box, Bottle…" value="' + escAttr(editing ? item.Unit : '') + '">') +
        field('Opening stock', '<input class="input num" type="number" min="0" step="any" id="itemF_opening" value="' + escAttr(editing ? item.Opening_Stock : '0') + '">', 'Opening stock is the starting balance before any receipt or issue.') +
        field('Minimum alert quantity', '<input class="input num" type="number" min="0" step="any" id="itemF_alert" value="' + escAttr(editing ? item.Alert_Qty : '0') + '">', 'Item shows Low Stock when available quantity is at or below this value.') +
      '</div>' +
      '<div class="flex mt-16" style="gap:22px">' +
        '<label class="switch"><input type="checkbox" id="itemF_active"' + (!editing || item.Active ? ' checked' : '') + '><span class="switch-track"></span>Active item</label>' +
        '<label class="switch"><input type="checkbox" id="itemF_alertEnabled"' + (!editing || item.Alert_Enabled ? ' checked' : '') + '><span class="switch-track"></span>Low stock alerts enabled</label>' +
      '</div>',
      footer: '<button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" id="itemSave">' + (editing ? 'Save changes' : 'Add item') + '</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        if (!editing) {
          api('getNextNumbers').then(function (nums) {
            const el = $('#itemF_edp');
            if (el && nums && nums.edpNo && !el.value) el.value = nums.edpNo;
          }).catch(function () {});
        }
        $('#itemSave').addEventListener('click', async function () {
          const payload = {
            edpNo: $('#itemF_edp').value.trim(),
            itemName: $('#itemF_name').value.trim(),
            category: $('#itemF_category').value.trim(),
            unit: $('#itemF_unit').value.trim(),
            openingStock: $('#itemF_opening').value,
            alertQty: $('#itemF_alert').value,
            alertEnabled: $('#itemF_alertEnabled').checked,
            active: $('#itemF_active').checked
          };
          if (!payload.itemName) { toast('Item name is required', 'Enter a descriptive item name.', 'warn'); $('#itemF_name').focus(); return; }
          if (!payload.category) { toast('Category is required', 'Enter a category such as Pharmacy or Consumables.', 'warn'); $('#itemF_category').focus(); return; }
          if (!payload.unit) { toast('Unit is required', 'Enter a unit such as Pcs or Box.', 'warn'); $('#itemF_unit').focus(); return; }
          const btn = $('#itemSave');
          btn.disabled = true;
          try {
            if (editing) await task(api('updateItem', item.Item_ID, payload), 'Saving item…');
            else await task(api('addItem', payload), 'Saving item…');
            ref.close();
            toast(editing ? 'Item updated' : 'Item added', payload.edpNo || 'The item master was refreshed.', 'success');
            await refreshItems();
            updateAlertBadge();
            handleRoute();
          } catch (error) {
            showError(error, 'Could not save item');
          } finally {
            if (btn.isConnected) btn.disabled = false;
          }
        });
      }
    });
    return modal;
  }

  function openItemImport() {
    if (!requireAdmin()) return;
    const modal = openModal({
      title: 'Import items from CSV',
      subtitle: 'Columns: EDP Number, Item Name, Category, Unit, Opening Stock, Alert Quantity',
      size: 'wide',
      body: '<div class="modal-note warn">EDP numbers that already exist are skipped. Leave the EDP column blank to auto-generate new numbers.</div>' +
        '<div class="flex mt-12"><input type="file" id="importFile" accept=".csv,.txt" class="input" style="max-width:320px">' +
        '<button class="btn btn-sm" type="button" id="importTemplate">' + icon('download') + 'Download template</button></div>' +
        '<div class="field mt-12"><label>CSV content</label><textarea class="textarea" id="importText" placeholder="EDP_No,Item_Name,Category,Unit,Opening_Stock,Alert_Qty&#10;EDP/5001,Surgical Gloves,Consumables,Box,35,50"></textarea></div>' +
        '<div id="importPreview" class="mt-12"></div>',
      footer: '<button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" id="importRun">Import items</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        $('#importFile').addEventListener('change', function () {
          const file = this.files && this.files[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = function () { $('#importText').value = String(reader.result || ''); previewImport(); };
          reader.readAsText(file);
        });
        $('#importTemplate').addEventListener('click', function () {
          downloadFile('SRM_Item_Import_Template.csv', 'EDP_No,Item_Name,Category,Unit,Opening_Stock,Alert_Qty\nEDP/5001,Surgical Gloves,Consumables,Box,35,50\nEDP/5002,Syringe 5ml,Consumables,Pcs,8,10\n', 'text/csv;charset=utf-8');
        });
        function previewImport() {
          const box = $('#importPreview');
          try {
            const rows = parseItemImportCsv($('#importText').value);
            if (!rows.length) { box.innerHTML = '<div class="modal-note">No data rows were detected.</div>'; return; }
            const preview = rows.slice(0, 6);
            box.innerHTML = '<div class="tiny muted mb-8">' + rows.length + ' row' + (rows.length === 1 ? '' : 's') + ' ready to import. Showing the first ' + preview.length + ':</div>' +
              miniTable([
                { key: 'edpNo', label: 'EDP', render: function (r) { return esc(r.edpNo || '(auto)'); } },
                { key: 'itemName', label: 'Item' },
                { key: 'category', label: 'Category' },
                { key: 'unit', label: 'Unit' },
                { key: 'openingStock', label: 'Opening', align: 'right' },
                { key: 'alertQty', label: 'Alert', align: 'right' }
              ], preview);
          } catch (error) {
            box.innerHTML = '<div class="modal-note bad">' + esc(error.message) + '</div>';
          }
        }
        $('#importText').addEventListener('input', debounce(previewImport, 350));
        $('#importRun').addEventListener('click', async function () {
          let rows;
          try { rows = parseItemImportCsv($('#importText').value); }
          catch (error) { toast('CSV not ready', error.message, 'warn'); return; }
          if (!rows.length) { toast('Nothing to import', 'Paste CSV content or choose a valid file.', 'warn'); return; }
          const btn = $('#importRun');
          btn.disabled = true;
          try {
            const result = await task(api('importItems', rows), 'Importing items…');
            await refreshItems();
            updateAlertBadge();
            const errors = result.errors || [];
            ref.body.innerHTML = '<div class="modal-note good"><strong>' + result.inserted + ' item' + (result.inserted === 1 ? '' : 's') + ' imported.</strong> ' +
              (result.skipped ? result.skipped + ' row(s) skipped.' : 'All rows were accepted.') + '</div>' +
              (errors.length ? '<div class="section-title">Skipped rows</div>' + miniTable([
                { key: 'row', label: 'Row' }, { key: 'message', label: 'Reason' }
              ], errors) : '');
            ref.footer.innerHTML = '<button class="btn btn-primary" type="button" id="importDone">Done</button>';
            $('#importDone').addEventListener('click', function () { ref.close(); handleRoute(); });
            toast('Import complete', result.inserted + ' items added.', 'success');
          } catch (error) {
            showError(error, 'Could not import items');
          } finally {
            if (btn.isConnected) btn.disabled = false;
          }
        });
        previewImport();
      }
    });
    return modal;
  }

  function openLedgerModal(item) {
        let current = null;
    const modal = openModal({
      title: 'Item ledger · ' + item.EDP_No,
      subtitle: item.Item_Name + ' · ' + item.Category + ' · ' + item.Unit,
      size: 'wide',
      body: '<div class="filter-bar">' +
        '<div class="field"><label>From date</label><input class="input" type="date" id="ledgerFrom" value="' + escAttr(dateToInput(monthsAgoInput(11, true))) + '"></div>' +
        '<div class="field"><label>To date</label><input class="input" type="date" id="ledgerTo" value="' + escAttr(todayInput()) + '"></div>' +
        '<div class="field"><label>&nbsp;</label><button class="btn btn-primary" type="button" id="ledgerApply">' + icon('filter') + 'Apply</button></div>' +
        '</div><div id="ledgerBody" class="mt-12">' + loadingBlock('Loading ledger…') + '</div>',
      footer: '<button class="btn" type="button" data-close>Close</button><button class="btn" type="button" id="ledgerCsv">' + icon('download') + 'CSV</button>' +
        '<button class="btn btn-primary" type="button" id="ledgerPrint">' + icon('printer') + 'Print ledger</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        const columns = [
          { key: 'Date', label: 'Date', render: function (r) { return esc(r.Date); } },
          { key: 'Type', label: 'Type', render: function (r) { return '<span class="badge ' + (r.Type === 'Material Received' ? 'green' : 'orange') + '">' + esc(r.Type) + '</span>'; } },
          { key: 'Reference', label: 'Reference', render: function (r) { return esc(r.Reference) + (r.Secondary ? '<div class="tiny muted">' + (r.Type === 'Material Received' ? 'PO ' : '') + esc(r.Secondary) + '</div>' : ''); } },
          { key: 'Party', label: 'Party' },
          { key: 'Received_Qty', label: 'Received', align: 'right', render: function (r) { return r.Received_Qty ? '<span class="num text-good">' + fmt(r.Received_Qty) + '</span>' : ''; } },
          { key: 'Issued_Qty', label: 'Issued', align: 'right', render: function (r) { return r.Issued_Qty ? '<span class="num text-warn">' + fmt(r.Issued_Qty) + '</span>' : ''; } },
          { key: 'Running_Balance', label: 'Balance', align: 'right', render: function (r) { return '<strong class="num">' + fmt(r.Running_Balance) + '</strong>'; } }
        ];
        async function load() {
          $('#ledgerBody').innerHTML = loadingBlock('Loading ledger…');
          try {
            current = await api('getItemTransactionHistory', item.EDP_No, $('#ledgerFrom').value, $('#ledgerTo').value);
            $('#ledgerBody').innerHTML =
              '<div class="kpi-inline">' +
                kpiBox('Opening stock', '<span class="num">' + fmt(current.Opening_Stock) + '</span>') +
                kpiBox('Opening balance', '<span class="num">' + fmt(current.Opening_Balance) + '</span>') +
                kpiBox('Closing balance', '<span class="num">' + fmt(current.Closing_Balance) + '</span>') +
                kpiBox('Unit', esc(current.Unit)) +
              '</div>' +
              '<div class="mt-12">' + miniTable(columns, current.Rows, 'No transactions for this item in the selected range.') + '</div>';
          } catch (error) {
            $('#ledgerBody').innerHTML = '<div class="modal-note bad">' + esc(error.message) + '</div>';
          }
        }
        $('#ledgerApply').addEventListener('click', load);
        $('#ledgerCsv').addEventListener('click', function () {
          if (!current) { toast('Nothing to export', 'Load the ledger first.', 'warn'); return; }
          exportCsvFile('SRM_Ledger_' + item.EDP_No.replace(/[^A-Za-z0-9]+/g, '_') + '_' + filenameStamp() + '.csv', columns, current.Rows);
        });
        $('#ledgerPrint').addEventListener('click', function () {
          if (!current) { toast('Nothing to print', 'Load the ledger first.', 'warn'); return; }
          printRows('Item Ledger · ' + item.EDP_No, item.Item_Name + ' · Opening balance ' + fmt(current.Opening_Balance) + ' · Closing balance ' + fmt(current.Closing_Balance) + ' ' + current.Unit, columns, current.Rows);
        });
        load();
      }
    });
    return modal;
  }

  /* --------------------------------------------------------------------------
   * Department master
   * -------------------------------------------------------------------------- */

  async function renderDepartments() {
    const version = routeVersion;
    const data = await task(api('getDepartments'), 'Loading departments…');
    if (version !== routeVersion) return;
    state.departments = data || [];
    rebuildMaps();
    const cols = [
      { key: 'Department_Code', label: 'Code', sortable: true, render: function (r) { return '<strong class="num">' + esc(r.Department_Code) + '</strong>'; } },
      { key: 'Department_Name', label: 'Department', sortable: true, render: function (r) { return '<strong>' + esc(r.Department_Name) + '</strong>'; } },
      { key: 'Contact_Person', label: 'Contact person', sortable: true },
      { key: 'Active', label: 'Status', render: function (r) { return activeBadge(r.Active); } },
      {
        key: 'actions', label: '', export: false, render: function (r) {
          return isAdmin() ? '<div class="table-actions"><button class="btn btn-sm" type="button" data-act="edit">' + icon('pencil') + 'Edit</button></div>' : '';
        }
      }
    ];
    VIEW.innerHTML = '<div class="page">' +
      '<div class="page-toolbar"><div class="left">' +
        (isAdmin() ? '<button class="btn btn-primary" type="button" id="addDeptBtn">' + icon('plus') + 'Add department</button>' : '') +
        '<button class="btn" type="button" id="exportDeptBtn">' + icon('download') + 'Export CSV</button>' +
        '<button class="btn" type="button" id="printDeptBtn">' + icon('printer') + 'Print</button>' +
      '</div><div class="right"><span class="tiny muted">' + state.departments.length + ' departments</span></div></div>' +
      '<div class="filter-bar"><div class="search-box">' + icon('search') + '<input class="input" type="search" id="deptSearch" placeholder="Search code, name or contact"></div></div>' +
      '<div id="deptTable"></div></div>';

    let currentRows = state.departments.slice();
    const queryLatest = latestQuery();
    const table = new DataTable($('#deptTable'), {
      columns: cols, rows: currentRows, pageSize: pageSize(),
      emptyIcon: 'building-2', emptyTitle: 'No departments found', emptyText: 'Add the departments that receive materials from the store.',
      onAction: function (action, row) { if (action === 'edit') openDepartmentForm(row); }
    });
    async function apply() {
      try {
        const result = await queryLatest('getDepartments', { search: $('#deptSearch').value.trim() });
        if (!result.current || !table.el.isConnected) return;
        currentRows = result.data || [];
        table.setRows(currentRows);
      } catch (error) { showError(error, 'Could not filter departments'); }
    }
    $('#deptSearch').addEventListener('input', debounce(apply, 260));
    if (isAdmin()) $('#addDeptBtn').addEventListener('click', function () { openDepartmentForm(null); });
    $('#exportDeptBtn').addEventListener('click', function () { exportCsvFile('SRM_Departments_' + filenameStamp() + '.csv', cols, currentRows); });
    $('#printDeptBtn').addEventListener('click', function () { printRows('Department Master', currentRows.length + ' departments', cols, currentRows); });
  }

  function openDepartmentForm(dept) {
    if (!requireAdmin()) return;
    const editing = !!dept;
    openModal({
      title: editing ? 'Edit department' : 'Add department',
      body: '<div class="form-grid cols-2">' +
        field('Department code', '<input class="input" type="text" id="deptF_code" placeholder="ICU, OPD, LAB…" value="' + escAttr(editing ? dept.Department_Code : '') + '">') +
        field('Department name', '<input class="input" type="text" id="deptF_name" value="' + escAttr(editing ? dept.Department_Name : '') + '">') +
        field('Contact person', '<input class="input" type="text" id="deptF_contact" value="' + escAttr(editing ? dept.Contact_Person : '') + '">') +
        field('Status', '<label class="switch mt-8"><input type="checkbox" id="deptF_active"' + (!editing || dept.Active ? ' checked' : '') + '><span class="switch-track"></span>Active department</label>') +
      '</div>',
      footer: '<button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" id="deptSave">' + (editing ? 'Save changes' : 'Add department') + '</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        $('#deptSave').addEventListener('click', async function () {
          const payload = {
            code: $('#deptF_code').value.trim(),
            name: $('#deptF_name').value.trim(),
            contactPerson: $('#deptF_contact').value.trim(),
            active: $('#deptF_active').checked
          };
          if (!payload.code || !payload.name) { toast('Code and name are required', 'Enter both the department code and name.', 'warn'); return; }
          const btn = $('#deptSave');
          btn.disabled = true;
          try {
            if (editing) await task(api('updateDepartment', dept.Department_ID, payload), 'Saving department…');
            else await task(api('addDepartment', payload), 'Saving department…');
            ref.close();
            toast(editing ? 'Department updated' : 'Department added', payload.name, 'success');
            await refreshDepartments();
            handleRoute();
          } catch (error) { showError(error, 'Could not save department'); }
          finally { if (btn.isConnected) btn.disabled = false; }
        });
      }
    });
  }

  /* --------------------------------------------------------------------------
   * Supplier master
   * -------------------------------------------------------------------------- */

  async function renderSuppliers() {
    const version = routeVersion;
    const data = await task(api('getSuppliers'), 'Loading suppliers…');
    if (version !== routeVersion) return;
    state.suppliers = data || [];
    rebuildMaps();
    const cols = [
      { key: 'Supplier_Name', label: 'Supplier', sortable: true, render: function (r) { return '<strong>' + esc(r.Supplier_Name) + '</strong>'; } },
      { key: 'Contact_Person', label: 'Contact person', sortable: true },
      { key: 'Phone', label: 'Phone', render: function (r) { return '<span class="num">' + esc(r.Phone) + '</span>'; } },
      { key: 'Email', label: 'Email', render: function (r) { return r.Email ? '<a href="mailto:' + escAttr(r.Email) + '">' + esc(r.Email) + '</a>' : ''; } },
      { key: 'Address', label: 'Address' },
      { key: 'Active', label: 'Status', render: function (r) { return activeBadge(r.Active); } },
      {
        key: 'actions', label: '', export: false, render: function (r) {
          return isAdmin() ? '<div class="table-actions"><button class="btn btn-sm" type="button" data-act="edit">' + icon('pencil') + 'Edit</button></div>' : '';
        }
      }
    ];
    VIEW.innerHTML = '<div class="page">' +
      '<div class="page-toolbar"><div class="left">' +
        (isAdmin() ? '<button class="btn btn-primary" type="button" id="addSupplierBtn">' + icon('plus') + 'Add supplier</button>' : '') +
        '<button class="btn" type="button" id="exportSupplierBtn">' + icon('download') + 'Export CSV</button>' +
        '<button class="btn" type="button" id="printSupplierBtn">' + icon('printer') + 'Print</button>' +
      '</div><div class="right"><span class="tiny muted">' + state.suppliers.length + ' suppliers</span></div></div>' +
      '<div class="filter-bar"><div class="search-box">' + icon('search') + '<input class="input" type="search" id="supplierSearch" placeholder="Search supplier, contact, phone or email"></div></div>' +
      '<div id="supplierTable"></div></div>';

    let currentRows = state.suppliers.slice();
    const queryLatest = latestQuery();
    const table = new DataTable($('#supplierTable'), {
      columns: cols, rows: currentRows, pageSize: pageSize(),
      emptyIcon: 'handshake', emptyTitle: 'No suppliers found', emptyText: 'Add the suppliers that deliver materials to the medical store.',
      onAction: function (action, row) { if (action === 'edit') openSupplierForm(row); }
    });
    async function apply() {
      try {
        const result = await queryLatest('getSuppliers', { search: $('#supplierSearch').value.trim() });
        if (!result.current || !table.el.isConnected) return;
        currentRows = result.data || [];
        table.setRows(currentRows);
      } catch (error) { showError(error, 'Could not filter suppliers'); }
    }
    $('#supplierSearch').addEventListener('input', debounce(apply, 260));
    if (isAdmin()) $('#addSupplierBtn').addEventListener('click', function () { openSupplierForm(null); });
    $('#exportSupplierBtn').addEventListener('click', function () { exportCsvFile('SRM_Suppliers_' + filenameStamp() + '.csv', cols, currentRows); });
    $('#printSupplierBtn').addEventListener('click', function () { printRows('Supplier Master', currentRows.length + ' suppliers', cols, currentRows); });
  }

  function openSupplierForm(supplier) {
    if (!requireAdmin()) return;
    const editing = !!supplier;
    openModal({
      title: editing ? 'Edit supplier' : 'Add supplier',
      size: '',
      body: '<div class="form-grid cols-2">' +
        field('Supplier name', '<input class="input" type="text" id="supF_name" value="' + escAttr(editing ? supplier.Supplier_Name : '') + '">') +
        field('Contact person', '<input class="input" type="text" id="supF_contact" value="' + escAttr(editing ? supplier.Contact_Person : '') + '">') +
        field('Phone', '<input class="input" type="text" id="supF_phone" value="' + escAttr(editing ? supplier.Phone : '') + '">') +
        field('Email', '<input class="input" type="email" id="supF_email" value="' + escAttr(editing ? supplier.Email : '') + '">') +
        '<div class="span-2">' + field('Address', '<textarea class="textarea" id="supF_address">' + esc(editing ? supplier.Address : '') + '</textarea>') + '</div>' +
        field('Status', '<label class="switch mt-8"><input type="checkbox" id="supF_active"' + (!editing || supplier.Active ? ' checked' : '') + '><span class="switch-track"></span>Active supplier</label>') +
      '</div>',
      footer: '<button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" id="supSave">' + (editing ? 'Save changes' : 'Add supplier') + '</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        $('#supSave').addEventListener('click', async function () {
          const payload = {
            name: $('#supF_name').value.trim(),
            contactPerson: $('#supF_contact').value.trim(),
            phone: $('#supF_phone').value.trim(),
            email: $('#supF_email').value.trim(),
            address: $('#supF_address').value.trim(),
            active: $('#supF_active').checked
          };
          if (!payload.name) { toast('Supplier name is required', 'Enter the supplier business name.', 'warn'); return; }
          const btn = $('#supSave');
          btn.disabled = true;
          try {
            if (editing) await task(api('updateSupplier', supplier.Supplier_ID, payload), 'Saving supplier…');
            else await task(api('addSupplier', payload), 'Saving supplier…');
            ref.close();
            toast(editing ? 'Supplier updated' : 'Supplier added', payload.name, 'success');
            await refreshSuppliers();
            handleRoute();
          } catch (error) { showError(error, 'Could not save supplier'); }
          finally { if (btn.isConnected) btn.disabled = false; }
        });
      }
    });
  }

  /* --------------------------------------------------------------------------
   * Purchase indent
   * -------------------------------------------------------------------------- */

  function detailRow(labelText, valueHtml) {
    return '<div class="item"><span>' + esc(labelText) + '</span><strong>' + valueHtml + '</strong></div>';
  }
  function htmlPrintTable(columns, rows) {
    const cols = (columns || []).filter(function (c) { return c.label; });
    return '<table><thead><tr>' + cols.map(function (c) {
      return '<th' + (c.align === 'right' ? ' class="right"' : '') + '>' + esc(c.label) + '</th>';
    }).join('') + '</tr></thead><tbody>' +
      ((rows || []).length ? rows.map(function (row) {
        return '<tr>' + cols.map(function (c) {
          return '<td' + (c.align === 'right' ? ' class="right"' : '') + '>' + esc(plainValue(row, c)) + '</td>';
        }).join('') + '</tr>';
      }).join('') : '<tr><td colspan="' + cols.length + '" style="text-align:center;padding:16px;color:#777">No records</td></tr>') +
      '</tbody></table>';
  }
  function piProgressHtml(row) {
    const lines = row.Items || [];
    const receivedLines = row.Received_Lines !== undefined ? row.Received_Lines : lines.filter(function (i) { return num(i.Received_Qty) > 0; }).length;
    const total = row.Item_Count !== undefined ? row.Item_Count : lines.length;
    return '<span class="badge ' + (receivedLines ? 'green' : 'orange') + '">' + (receivedLines ? 'Receipt linked' : 'Awaiting receipt') + '</span>' +
      '<div class="tiny muted mt-8">' + receivedLines + ' of ' + total + ' line' + (total === 1 ? '' : 's') + ' received</div>';
  }

  async function renderPurchaseIndents(params) {
    const version = routeVersion;
    const query = params || {};
    const initialFrom = dateToInput(query.from);
    const initialTo = dateToInput(query.to);
    const initialFilters = {};
    if (initialFrom) initialFilters.from = initialFrom;
    if (initialTo) initialFilters.to = initialTo;
    initialFilters.status = query.status || '';
    const data = await task(api('getPurchaseIndents', initialFilters), 'Loading purchase indents…');
    if (version !== routeVersion) return;
    const cols = [
      { key: 'Purchase_Indent_No', label: 'Purchase indent', sortable: true, render: function (r) { return '<strong class="num">' + esc(r.Purchase_Indent_No) + '</strong>'; } },
      { key: 'Purchase_Indent_Date', label: 'Date', sortable: true, sortValue: function (r) { return dateSortValue(r.Purchase_Indent_Date); } },
      { key: 'Item_Count', label: 'Items', align: 'right', sortable: true, render: function (r) { return '<span class="num">' + r.Item_Count + '</span>'; } },
      { key: 'progress', label: 'Receipt progress', export: false, render: piProgressHtml },
      { key: 'Remarks', label: 'Remarks' },
      { key: 'Created_By', label: 'Created by', sortable: true },
      {
        key: 'actions', label: '', export: false, render: function (r) {
          let html = '<button class="btn btn-sm" type="button" data-act="view">' + icon('eye') + 'View</button>' +
            '<button class="btn btn-sm" type="button" data-act="print">' + icon('printer') + 'Print</button>';
          if (canWrite()) {
            html += '<button class="btn btn-sm" type="button" data-act="receive">' + icon('truck') + 'Receive</button>';
            html += '<button class="btn btn-sm" type="button" data-act="edit">' + icon('pencil') + 'Edit</button>';
          }
          return '<div class="table-actions">' + html + '</div>';
        }
      }
    ];
    VIEW.innerHTML = '<div class="page">' +
      '<div class="page-toolbar"><div class="left">' +
        (canWrite() ? '<button class="btn btn-primary" type="button" id="addPiBtn">' + icon('plus') + 'New purchase indent</button>' : '') +
        '<button class="btn" type="button" id="exportPiBtn">' + icon('download') + 'Export CSV</button>' +
        '<button class="btn" type="button" id="printPiBtn">' + icon('printer') + 'Print list</button>' +
      '</div><div class="right"><span class="tiny muted">Requested quantities are shown per item in the detail view.</span></div></div>' +
      '<div class="filter-bar">' +
        '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="piSearch" placeholder="Search PI number, item, EDP or remarks"></div>' +
        '<div class="field"><label>From date</label><input class="input" type="date" id="piFrom" value="' + escAttr(initialFrom) + '"></div>' +
        '<div class="field"><label>To date</label><input class="input" type="date" id="piTo" value="' + escAttr(initialTo) + '"></div>' +
        '<div class="field"><label>Status</label><select class="select" id="piStatus">' + optionHtml([{ value: '', label: 'All statuses' }, 'Pending', 'Partial', 'Received'], initialFilters.status) + '</select></div>' +
      '</div>' +
      '<div id="piTable"></div></div>';

    let currentRows = data || [];
    const queryLatest = latestQuery();
    const table = new DataTable($('#piTable'), {
      columns: cols, rows: currentRows, pageSize: pageSize(),
      initialSortKey: 'Purchase_Indent_Date', initialSortDir: -1,
      emptyIcon: 'clipboard-list', emptyTitle: 'No purchase indents found',
      emptyText: 'Raise a purchase indent when stock needs replenishment.',
      onAction: function (action, row) {
        if (action === 'view') openPurchaseIndentView(row.Purchase_Indent_ID);
        else if (action === 'print') printPurchaseIndent(row.Purchase_Indent_ID);
        else if (action === 'edit') {
          task(api('getPurchaseIndentDetails', row.Purchase_Indent_ID), 'Loading purchase indent…')
            .then(function (detail) { if (version === routeVersion) openPurchaseIndentForm(detail); })
            .catch(function (error) { showError(error, 'Could not edit purchase indent'); });
        }
        else if (action === 'receive') openMaterialReceivedForm({ purchaseIndentId: row.Purchase_Indent_ID });
      }
    });
    function piFilters() {
      return { search: $('#piSearch').value.trim(), from: $('#piFrom').value, to: $('#piTo').value, status: $('#piStatus').value };
    }
    async function applyFilters() {
      try {
        const result = await queryLatest('getPurchaseIndents', piFilters());
        if (!result.current || !table.el.isConnected) return;
        currentRows = result.data || [];
        table.setRows(currentRows);
      } catch (error) { showError(error, 'Could not filter purchase indents'); }
    }
    $('#piSearch').addEventListener('input', debounce(applyFilters, 260));
    $('#piFrom').addEventListener('change', applyFilters);
    $('#piTo').addEventListener('change', applyFilters);
    $('#piStatus').addEventListener('change', applyFilters);
    if (canWrite()) $('#addPiBtn').addEventListener('click', function () { openPurchaseIndentForm(null); });
    $('#exportPiBtn').addEventListener('click', function () {
      exportCsvFile('SRM_Purchase_Indents_' + filenameStamp() + '.csv', cols, currentRows);
    });
    $('#printPiBtn').addEventListener('click', function () {
      printRows('Purchase Indents', currentRows.length + ' purchase indents', cols, currentRows);
    });

    if (state.pendingPiPrefill && state.pendingPiPrefill.length) {
      const prefill = state.pendingPiPrefill;
      state.pendingPiPrefill = null;
      openPurchaseIndentForm(null, { prefillItems: prefill });
    }
  }

  function openPurchaseIndentForm(existing, options) {
    if (!requireWrite()) return;
    const editing = !!existing;
    const opts = options || {};
    const initialItems = editing && existing.Items && existing.Items.length ? existing.Items : (opts.prefillItems || []);
    const lines = [];
    const modal = openModal({
      title: editing ? 'Edit purchase indent · ' + existing.Purchase_Indent_No : 'New purchase indent',
      subtitle: editing ? 'Existing received lines cannot be removed or change their item.' : 'Request replenishment for one or more items.',
      size: 'wide',
      body: '<div class="form-grid cols-3">' +
        field('Indent date', '<input class="input" type="date" id="piF_date" value="' + escAttr(dateToInput(editing ? existing.Purchase_Indent_Date : todayInput())) + '">') +
        field('Purchase indent number', '<input class="input num" type="text" id="piF_no" placeholder="Auto-generated when blank" value="' + escAttr(editing ? existing.Purchase_Indent_No : '') + '">') +
        field('Remarks', '<input class="input" type="text" id="piF_remarks" value="' + escAttr(editing ? existing.Remarks : '') + '">') +
      '</div>' +
      '<div class="line-editor mt-16"><div class="line-editor-head"><strong>Indent items</strong>' +
        '<button class="btn btn-sm" type="button" id="piAddLine">' + icon('plus') + 'Add item</button></div>' +
        '<div class="line-editor-body" id="piLines"></div></div>' +
      '<div class="modal-note mt-12">Stock at request is stored automatically from the live stock position. Requested quantity can be any positive value.</div>',
      footer: '<button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" id="piSave">' + (editing ? 'Save indent' : 'Create indent') + '</button>',
      onMount: function (ref) {
        const linesEl = $('#piLines');
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);

        function addLine(initial) {
          const init = initial || {};
          const line = {
            lineId: init.Purchase_Indent_Item_ID || '',
            edpNo: init.EDP_No || '',
            item: init.EDP_No ? findItem(init.EDP_No) : null,
            receivedQty: num(init.Received_Qty),
            purchaseIndentItemId: init.Purchase_Indent_Item_ID || '',
            linkedEdp: init.Purchase_Indent_Item_ID ? init.EDP_No : ''
          };
          const wrap = document.createElement('div');
          wrap.className = 'pi-line';
          wrap.innerHTML = '<div class="pi-line-top">' +
            '<div class="field"><label>Item</label><div data-combo></div><div class="field-hint" data-hint></div></div>' +
            '<div class="field pi-qty"><label>Requested qty</label><input class="input num" type="number" min="0" step="any" data-qty placeholder="0"></div>' +
            '<button class="line-remove" type="button" data-remove aria-label="Remove line">' + icon('x') + '</button>' +
          '</div>' +
          '<div class="field mt-8"><label>Line remarks</label><input class="input" type="text" data-remarks placeholder="Optional note for this item"></div>';
          linesEl.appendChild(wrap);
          const hintEl = wrap.querySelector('[data-hint]');
          const qtyEl = wrap.querySelector('[data-qty]');
          const remarksEl = wrap.querySelector('[data-remarks]');
          const combo = createCombo({
            mount: wrap.querySelector('[data-combo]'),
            placeholder: 'Search item by name or EDP',
            options: itemComboOptions({ includeInactive: true }),
            value: line.edpNo || '',
            onChange: function (value, raw) {
              line.edpNo = value || '';
              line.item = raw || null;
              if (line.purchaseIndentItemId && line.linkedEdp && normalizeKey(value) !== normalizeKey(line.linkedEdp)) {
                line.purchaseIndentItemId = '';
                line.linkedEdp = '';
              }
              updateHint();
            }
          });
          function updateHint() {
            if (!line.item) { hintEl.textContent = ''; return; }
            let text = 'Available ' + fmt(line.item.Available_Stock) + ' ' + line.item.Unit + ' · alert ' + fmt(line.item.Alert_Qty);
            if (line.item.Active === false) text += ' · item is inactive';
            if (line.receivedQty > 0) text += ' · already received ' + fmt(line.receivedQty) + ' against this line';
            hintEl.textContent = text;
          }
          line.combo = combo;
          line.qtyEl = qtyEl;
          line.remarksEl = remarksEl;
          line.wrap = wrap;
          qtyEl.value = init.Requested_Qty !== undefined ? init.Requested_Qty : '';
          remarksEl.value = init.Remarks || '';
          qtyEl.addEventListener('input', updateHint);
          wrap.querySelector('[data-remove]').addEventListener('click', function () {
            if (line.receivedQty > 0) {
              toast('Line cannot be removed', 'Material has already been received for ' + line.edpNo + '. Reduce the requested quantity instead.', 'warn');
              return;
            }
            if (lines.length === 1) {
              combo.clear();
              qtyEl.value = '';
              remarksEl.value = '';
              line.edpNo = ''; line.item = null; line.purchaseIndentItemId = ''; line.linkedEdp = '';
              updateHint();
              return;
            }
            const idx = lines.indexOf(line);
            if (idx !== -1) lines.splice(idx, 1);
            if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
          });
          lines.push(line);
          updateHint();
          return line;
        }

        $('#piAddLine').addEventListener('click', function () { addLine(null); });
        if (initialItems.length) initialItems.forEach(function (i) { addLine(i); });
        else addLine(null);

        if (!editing) {
          api('getNextNumbers').then(function (nums) {
            const el = $('#piF_no');
            if (el && nums && nums.purchaseIndentNo && !el.value) el.value = nums.purchaseIndentNo;
          }).catch(function () {});
        }

        async function submit(confirmMultiple) {
          const payload = {
            date: $('#piF_date').value,
            purchaseIndentNo: $('#piF_no').value.trim(),
            remarks: $('#piF_remarks').value.trim(),
            confirmMultiple: !!confirmMultiple,
            items: lines.map(function (line) {
              return {
                purchaseIndentItemId: line.purchaseIndentItemId || '',
                edpNo: line.edpNo,
                requestedQty: line.qtyEl.value,
                remarks: line.remarksEl.value.trim()
              };
            })
          };
          if (!payload.date) { toast('Indent date is required', 'Choose the purchase indent date.', 'warn'); return; }
          if (!payload.items.length) { toast('Add at least one item', 'A purchase indent must contain at least one line.', 'warn'); return; }
          const seen = {};
          for (let i = 0; i < payload.items.length; i++) {
            const item = payload.items[i];
            if (!item.edpNo) { toast('Item required', 'Choose an item for line ' + (i + 1) + '.', 'warn'); return; }
            if (!(num(item.requestedQty) > 0)) { toast('Quantity required', 'Enter a requested quantity for ' + item.edpNo + '.', 'warn'); return; }
            if (seen[normalizeKey(item.edpNo)]) { toast('Duplicate item', 'Item ' + item.edpNo + ' appears more than once. Combine the quantities into one line.', 'warn'); return; }
            seen[normalizeKey(item.edpNo)] = true;
          }
          const btn = $('#piSave');
          btn.disabled = true;
          try {
            const response = editing
              ? await task(api('updatePurchaseIndent', existing.Purchase_Indent_ID, payload), 'Saving purchase indent…')
              : await task(api('createPurchaseIndent', payload), 'Saving purchase indent…');
            if (response && response.needsConfirmation) {
              btn.disabled = false;
              const warnings = response.warnings || [];
              const detailHtml = warnings.map(function (w) {
                const existingList = (w.existingLinks || []).map(function (l) {
                  return '<li>' + esc(l.Purchase_Indent_No) + ' · ' + esc(l.Purchase_Indent_Date) + ' · qty ' + fmt(l.Requested_Qty) + '</li>';
                }).join('');
                return '<div class="mb-8"><strong>' + esc(w.Item_Name) + ' (' + esc(w.edpNo) + ')</strong>' +
                  '<div class="tiny">An active low-stock purchase indent already exists:</div><ul class="tiny" style="margin:4px 0 0 16px">' + existingList + '</ul></div>';
              }).join('');
              const confirmed = await openConfirm({
                title: 'Purchase indent already linked',
                message: 'Some low-stock items already have a purchase indent linked to the active alert. Do you want to raise another indent anyway? Multiple indents per low-stock occurrence are allowed.',
                note: detailHtml,
                noteType: 'warn',
                confirmText: 'Create another indent'
              });
              if (!confirmed) return;
              await submit(true);
              return;
            }
            ref.close();
            toast(editing ? 'Purchase indent updated' : 'Purchase indent created', response && response.Purchase_Indent_No ? response.Purchase_Indent_No : payload.purchaseIndentNo, 'success');
            await refreshItems();
            updateAlertBadge();
            handleRoute();
          } catch (error) {
            showError(error, 'Could not save purchase indent');
          } finally {
            if (btn.isConnected) btn.disabled = false;
          }
        }
        $('#piSave').addEventListener('click', function () { submit(false); });
      }
    });
    return modal;
  }

  function purchaseIndentPrintColumns() {
    return [
      { key: 'EDP_No', label: 'EDP' },
      { key: 'Item_Name', label: 'Item' },
      { key: 'Unit', label: 'Unit' },
      { key: 'Requested_Qty', label: 'Requested', align: 'right' },
      { key: 'Stock_At_Request', label: 'Stock at request', align: 'right' },
      { key: 'Available_Stock', label: 'Current stock', align: 'right' },
      { key: 'Received_Qty', label: 'Received', align: 'right' },
      { key: 'Last_Received_Date', label: 'Last receipt', exportValue: function (r) { return r.Last_Received_Date ? r.Last_Received_Date + (r.Last_PO_No ? ' · ' + r.Last_PO_No : '') : ''; } }
    ];
  }
  async function printPurchaseIndent(idOrNo) {
    try {
      const d = await task(api('getPurchaseIndentDetails', idOrNo), 'Preparing purchase indent…');
      const extra = '<div class="print-meta"><span><strong>PI:</strong> ' + esc(d.Purchase_Indent_No) + '</span><span><strong>Date:</strong> ' + esc(d.Purchase_Indent_Date) + '</span>' +
        '<span><strong>Created by:</strong> ' + esc(d.Created_By) + '</span><span><strong>Items:</strong> ' + d.Item_Count + '</span>' +
        (d.Remarks ? '<span><strong>Remarks:</strong> ' + esc(d.Remarks) + '</span>' : '') + '</div>';
      printRows('Purchase Indent · ' + d.Purchase_Indent_No, 'Requested quantities and linked receipts', purchaseIndentPrintColumns(), d.Items, extra);
    } catch (error) { showError(error, 'Could not prepare purchase indent print'); }
  }
  async function openPurchaseIndentView(idOrNo) {
    let d;
    try { d = await task(api('getPurchaseIndentDetails', idOrNo), 'Loading purchase indent…'); }
    catch (error) { showError(error, 'Could not open purchase indent'); return; }
    const body = '<div class="detail-list">' +
      detailRow('PI number', '<span class="num">' + esc(d.Purchase_Indent_No) + '</span>') +
      detailRow('Indent date', esc(d.Purchase_Indent_Date)) +
      detailRow('Created by', esc(d.Created_By)) +
      detailRow('Items', String(d.Item_Count)) +
      detailRow('Last updated', esc(d.Updated_At || d.Created_At || '')) +
      detailRow('Remarks', esc(d.Remarks) || '<span class="muted">—</span>') +
      '</div>' +
      (d.Alert_Links && d.Alert_Links.length ? '<div class="modal-note good mt-12">Linked to ' + d.Alert_Links.length + ' active low-stock alert' + (d.Alert_Links.length === 1 ? '' : 's') + '.</div>' : '') +
      '<div class="section-title">' + icon('package') + 'Indent items</div>' +
      miniTable([
        { key: 'EDP_No', label: 'EDP', render: function (r) { return '<strong class="num">' + esc(r.EDP_No) + '</strong>'; } },
        { key: 'Item_Name', label: 'Item', render: function (r) { return esc(r.Item_Name) + '<div class="tiny muted">' + esc(r.Category) + '</div>'; } },
        { key: 'Unit', label: 'Unit' },
        { key: 'Requested_Qty', label: 'Requested', align: 'right', render: function (r) { return '<span class="num">' + fmt(r.Requested_Qty) + '</span>'; } },
        { key: 'Stock_At_Request', label: 'Stock at request', align: 'right', render: function (r) { return '<span class="num">' + fmt(r.Stock_At_Request) + '</span>'; } },
        { key: 'Available_Stock', label: 'Current', align: 'right', render: function (r) { return '<span class="num">' + fmt(r.Available_Stock) + '</span>'; } },
        { key: 'Received_Qty', label: 'Received', align: 'right', render: function (r) { return '<span class="num text-good">' + fmt(r.Received_Qty) + '</span>'; } },
        { key: 'receipts', label: 'Receipts', render: function (r) {
            const inv = r.Invoices || [];
            return inv.length ? inv.map(function (i) {
              return '<div class="tiny">' + esc(i.invoiceNo) + ' · ' + fmt(i.qty) + ' · ' + esc(i.date) + (i.poNo ? ' · ' + esc(i.poNo) : '') + '</div>';
            }).join('') : '<span class="muted tiny">None yet</span>';
          } }
      ], d.Items, 'No items on this purchase indent.') +
      '<div class="modal-note mt-12">Purchase indents do not combine quantities across units. Requested and received quantities are listed per item.</div>';
    const footer = '<button class="btn" type="button" data-close>Close</button>' +
      '<button class="btn" type="button" id="piViewPrint">' + icon('printer') + 'Print</button>' +
      (canWrite() ? '<button class="btn" type="button" id="piViewReceive">' + icon('truck') + 'Record receipt</button>' +
        '<button class="btn btn-primary" type="button" id="piViewEdit">' + icon('pencil') + 'Edit indent</button>' : '');
    const modal = openModal({
      title: 'Purchase indent · ' + d.Purchase_Indent_No,
      subtitle: d.Purchase_Indent_Date + ' · ' + d.Created_By,
      size: 'xwide',
      body: body,
      footer: footer,
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        $('#piViewPrint').addEventListener('click', function () { printPurchaseIndent(d.Purchase_Indent_ID); });
        if (canWrite()) {
          $('#piViewEdit').addEventListener('click', function () { ref.close(); openPurchaseIndentForm(d); });
          $('#piViewReceive').addEventListener('click', function () { ref.close(); openMaterialReceivedForm({ purchaseIndentId: d.Purchase_Indent_ID }); });
        }
      }
    });
    return modal;
  }

  /* --------------------------------------------------------------------------
   * Material received
   * -------------------------------------------------------------------------- */

  async function renderMaterialReceived(params) {
    const version = routeVersion;
    const query = params || {};
    const initialFrom = dateToInput(query.from);
    const initialTo = dateToInput(query.to);
    const initialFilters = {};
    if (initialFrom) initialFilters.from = initialFrom;
    if (initialTo) initialFilters.to = initialTo;
    const data = await task(api('getMaterialReceivedHistory', initialFilters), 'Loading material receipts…');
    if (version !== routeVersion) return;
    const cols = [
      { key: 'Received_Date', label: 'Date', sortable: true, sortValue: function (r) { return dateSortValue(r.Received_Date); } },
      { key: 'PO_No', label: 'PO number', sortable: true, render: function (r) { return '<strong class="num">' + esc(r.PO_No) + '</strong>'; } },
      { key: 'Invoice_No', label: 'Invoice', sortable: true, render: function (r) { return '<span class="num">' + esc(r.Invoice_No) + '</span>'; } },
      { key: 'Supplier_Name', label: 'Supplier', sortable: true },
      { key: 'EDP_No', label: 'EDP', sortable: true, render: function (r) { return '<span class="num">' + esc(r.EDP_No) + '</span>'; } },
      { key: 'Item_Name', label: 'Item' },
      { key: 'Received_Qty', label: 'Received', align: 'right', sortable: true, render: function (r) { return '<strong class="num text-good">' + fmt(r.Received_Qty) + '</strong> <span class="tiny muted">' + esc(r.Unit) + '</span>'; } },
      { key: 'Purchase_Indent_No', label: 'Purchase indent', render: function (r) { return esc(r.Purchase_Indent_No) || '<span class="muted">—</span>'; } },
      { key: 'Created_By', label: 'Recorded by' },
      {
        key: 'actions', label: '', export: false, render: function (r) {
          return '<div class="table-actions"><button class="btn btn-sm" type="button" data-act="po">' + icon('search') + 'PO details</button></div>';
        }
      }
    ];
    VIEW.innerHTML = '<div class="page">' +
      '<div class="page-toolbar"><div class="left">' +
        (canWrite() ? '<button class="btn btn-primary" type="button" id="addMrBtn">' + icon('plus') + 'Record material received</button>' : '') +
        '<button class="btn" type="button" id="poLookupBtn">' + icon('search') + 'PO details</button>' +
        '<button class="btn" type="button" id="exportMrBtn">' + icon('download') + 'Export CSV</button>' +
        '<button class="btn" type="button" id="printMrBtn">' + icon('printer') + 'Print</button>' +
      '</div><div class="right"><span class="tiny muted">PO-wise quantities aggregate by PO Number + EDP Number.</span></div></div>' +
      '<div class="filter-bar">' +
        '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="mrSearch" placeholder="Search PO, invoice, supplier, EDP or item"></div>' +
        '<div class="field"><label>Supplier</label><select class="select" id="mrSupplier">' + optionHtml([{ value: '', label: 'All suppliers' }].concat(state.suppliers.map(function (s) { return { value: s.Supplier_ID, label: s.Supplier_Name }; })), '') + '</select></div>' +
        '<div class="field"><label>From date</label><input class="input" type="date" id="mrFrom" value="' + escAttr(initialFrom) + '"></div>' +
        '<div class="field"><label>To date</label><input class="input" type="date" id="mrTo" value="' + escAttr(initialTo) + '"></div>' +
      '</div>' +
      '<div id="mrTable"></div></div>';

    let currentRows = data || [];
    const queryLatest = latestQuery();
    const table = new DataTable($('#mrTable'), {
      columns: cols, rows: currentRows, pageSize: pageSize(),
      initialSortKey: 'Received_Date', initialSortDir: -1,
      emptyIcon: 'truck', emptyTitle: 'No material receipts found',
      emptyText: 'Record an invoice when material physically reaches the store.',
      onAction: function (action, row) { if (action === 'po') openPoDetails(row.PO_No); }
    });
    function filters() {
      return {
        search: $('#mrSearch').value.trim(),
        supplierId: $('#mrSupplier').value,
        from: $('#mrFrom').value,
        to: $('#mrTo').value
      };
    }
    async function applyFilters() {
      try {
        const result = await queryLatest('getMaterialReceivedHistory', filters());
        if (!result.current || !table.el.isConnected) return;
        currentRows = result.data || [];
        table.setRows(currentRows);
      } catch (error) { showError(error, 'Could not filter material receipts'); }
    }
    $('#mrSearch').addEventListener('input', debounce(applyFilters, 260));
    $('#mrSupplier').addEventListener('change', applyFilters);
    $('#mrFrom').addEventListener('change', applyFilters);
    $('#mrTo').addEventListener('change', applyFilters);
    if (canWrite()) $('#addMrBtn').addEventListener('click', function () { openMaterialReceivedForm({}); });
    $('#poLookupBtn').addEventListener('click', openPoLookup);
    $('#exportMrBtn').addEventListener('click', function () { exportCsvFile('SRM_Material_Received_' + filenameStamp() + '.csv', cols, currentRows); });
    $('#printMrBtn').addEventListener('click', function () { printRows('Material Received', currentRows.length + ' receipt lines', cols, currentRows); });
  }

  function openPoLookup() {
    openModal({
      title: 'PO details',
      subtitle: 'View all invoices and item totals received against a PO number.',
      body: field('PO number', '<input class="input num" type="text" id="poLookupInput" placeholder="PO/2001">'),
      footer: '<button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" id="poLookupGo">' + icon('search') + 'Show details</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        const run = function () {
          const po = $('#poLookupInput').value.trim();
          if (!po) { toast('PO number required', 'Enter the PO number to inspect.', 'warn'); return; }
          ref.close();
          openPoDetails(po);
        };
        $('#poLookupGo').addEventListener('click', run);
        $('#poLookupInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') run(); });
        $('#poLookupInput').focus();
      }
    });
  }

  async function openPoDetails(poNo) {
    let d;
    try { d = await task(api('getPODetails', poNo), 'Loading PO details…'); }
    catch (error) { showError(error, 'Could not load PO details'); return; }
    const receiptHtml = (d.Receipts || []).map(function (r) {
      return '<div class="line-editor"><div class="line-editor-head"><strong>' + esc(r.Invoice_No) + ' · ' + esc(r.Received_Date) + '</strong>' +
        '<span class="tiny muted">' + esc(r.Supplier_Name || 'Supplier') + ' · ' + r.Items.length + ' line' + (r.Items.length === 1 ? '' : 's') + '</span></div>' +
        '<div class="line-editor-body">' + miniTable([
          { key: 'EDP_No', label: 'EDP' }, { key: 'Item_Name', label: 'Item' }, { key: 'Unit', label: 'Unit' },
          { key: 'Received_Qty', label: 'Received', align: 'right', render: function (i) { return '<span class="num">' + fmt(i.Received_Qty) + '</span>'; } },
          { key: 'Purchase_Indent_No', label: 'PI' }
        ], r.Items) + '</div></div>';
    }).join('');
    const body = '<div class="po-summary">' +
      '<div class="box"><span>PO number</span><strong>' + esc(d.PO_No) + '</strong></div>' +
      '<div class="box"><span>Invoices</span><strong>' + d.Invoice_Count + '</strong></div>' +
      '<div class="box"><span>Items</span><strong>' + (d.Totals || []).length + '</strong></div>' +
      '</div>' +
      '<div class="section-title">' + icon('sum') + 'PO-wise totals by EDP</div>' +
      miniTable([
        { key: 'EDP_No', label: 'EDP', render: function (r) { return '<strong class="num">' + esc(r.EDP_No) + '</strong>'; } },
        { key: 'Item_Name', label: 'Item' },
        { key: 'Unit', label: 'Unit' },
        { key: 'Total_Received', label: 'Total received', align: 'right', render: function (r) { return '<strong class="num">' + fmt(r.Total_Received) + '</strong>'; } },
        { key: 'Invoice_Count', label: 'Invoices', align: 'right' }
      ], d.Totals, 'No item totals for this PO.') +
      '<div class="section-title">' + icon('receipt') + 'Receipts</div>' + receiptHtml +
      '<div class="modal-note mt-12">Totals combine only the same PO number and EDP number. Quantities from different items or units are never summed.</div>';
    openModal({
      title: 'PO details · ' + d.PO_No,
      subtitle: d.Invoice_Count + ' invoice' + (d.Invoice_Count === 1 ? '' : 's') + ' recorded',
      size: 'xwide',
      body: body,
      footer: '<button class="btn" type="button" data-close>Close</button><button class="btn btn-primary" type="button" id="poPrint">' + icon('printer') + 'Print PO details</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        $('#poPrint').addEventListener('click', function () {
          const totalsHtml = '<div class="print-meta"><span><strong>PO:</strong> ' + esc(d.PO_No) + '</span><span><strong>Invoices:</strong> ' + d.Invoice_Count + '</span></div>' +
            '<h2>PO-wise totals by EDP</h2>' + htmlPrintTable([
              { key: 'EDP_No', label: 'EDP' }, { key: 'Item_Name', label: 'Item' }, { key: 'Unit', label: 'Unit' },
              { key: 'Total_Received', label: 'Total received', align: 'right' }, { key: 'Invoice_Count', label: 'Invoices', align: 'right' }
            ], d.Totals);
          const receiptsHtml = (d.Receipts || []).map(function (r) {
            return '<h2>Invoice ' + esc(r.Invoice_No) + ' · ' + esc(r.Received_Date) + '</h2>' +
              '<div class="print-meta"><span>' + esc(r.Supplier_Name || 'Supplier') + '</span></div>' +
              htmlPrintTable([{ key: 'EDP_No', label: 'EDP' }, { key: 'Item_Name', label: 'Item' }, { key: 'Unit', label: 'Unit' }, { key: 'Received_Qty', label: 'Received', align: 'right' }, { key: 'Purchase_Indent_No', label: 'PI' }], r.Items);
          }).join('');
          printCustom('PO details · ' + d.PO_No, 'PO-wise material received', totalsHtml + receiptsHtml);
        });
      }
    });
  }

  function openMaterialReceivedForm(options) {
    if (!requireWrite()) return;
    const opts = options || {};
    let poLookupVersion = 0;
    const lines = [];
    const submissionId = uid();
    const modal = openModal({
      title: 'Record material received',
      subtitle: 'Capture the invoice and every item quantity that physically reached the store.',
      size: 'xwide',
      body: '<div class="form-grid cols-3">' +
        field('Received date', '<input class="input" type="date" id="mrF_date" value="' + escAttr(todayInput()) + '">') +
        field('PO number', '<input class="input num" type="text" id="mrF_po" placeholder="PO/2001" value="' + escAttr(opts.poNo || '') + '">') +
        field('Invoice number', '<input class="input num" type="text" id="mrF_invoice" placeholder="INV/3001">') +
      '</div>' +
      '<div class="form-grid cols-3 mt-12">' +
        '<div class="field"><label>Supplier</label><div id="mrF_supplier"></div></div>' +
        '<div class="field"><label>Link purchase indent (optional)</label><div id="mrF_pi"></div><div class="field-hint">Selecting a PI loads all of its items. Only positive received quantities are saved.</div></div>' +
        '<div class="field"><label>Remarks</label><input class="input" type="text" id="mrF_remarks" placeholder="Optional"></div>' +
      '</div>' +
      '<div id="mrPiContext" class="mr-pi-context mt-12" hidden>' +
        '<div><span class="tiny muted">Purchase indent</span><strong id="mrPiNo">&mdash;</strong></div>' +
        '<div><span class="tiny muted">Indent date</span><strong id="mrPiDate">&mdash;</strong></div>' +
      '</div>' +
      '<div class="section-title">' + icon('package-check') + 'PO-wise quantity already received</div>' +
      '<div id="mrPoTotals"><div class="tiny muted">Enter a PO number to see quantities already received for each item on that PO.</div></div>' +
      '<div class="line-editor mt-16 mr-table-panel"><div class="line-editor-head"><strong>Received items</strong>' +
        '<span class="tiny muted">Enter only the quantities that physically arrived.</span>' +
        '<button class="btn btn-sm" type="button" id="mrAddLine">' + icon('plus') + 'Add item</button></div>' +
        '<div class="mr-table-wrap"><table class="data compact mr-items-table">' +
          '<colgroup><col class="mr-col-no"><col class="mr-col-edp"><col class="mr-col-item"><col class="mr-col-unit">' +
          '<col class="mr-col-req"><col class="mr-col-recv"></colgroup>' +
          '<thead><tr><th class="mr-no-col">S.No</th><th class="mr-edp-col">EDP Number</th><th class="mr-item-col">Item Name</th><th class="mr-unit-col">Unit</th>' +
          '<th class="num mr-req-col">Requested Qty</th><th class="num mr-recv-col">Received Qty</th></tr></thead>' +
          '<tbody id="mrLines"></tbody></table></div></div>' +
      '<div class="modal-note mt-12">Duplicate invoices for the same supplier are blocked. The same invoice number can exist for a different supplier.</div>',
      footer: '<button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" id="mrSave">' + icon('check') + 'Save receipt</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        let supplierId = opts.supplierId || '';
        const supplierCombo = createCombo({
          mount: $('#mrF_supplier'),
          placeholder: 'Search supplier',
          options: supplierComboOptions(),
          value: supplierId,
          onChange: function (value) { supplierId = value; }
        });
        let purchaseIndentId = opts.purchaseIndentId || '';
        let lastPiId = purchaseIndentId;
        const linesEl = $('#mrLines');

        function setPiContext(d, fallback) {
          const box = $('#mrPiContext');
          if (!box) return;
          const src = d || {};
          const fb = fallback || {};
          const no = src.Purchase_Indent_No || fb.Purchase_Indent_No || '';
          const date = src.Purchase_Indent_Date || fb.Purchase_Indent_Date || '';
          $('#mrPiNo').textContent = no || '—';
          $('#mrPiDate').textContent = date || '—';
          box.hidden = !(no || date);
        }
        function hasUnsavedQuantities() {
          return lines.some(function (l) {
            return num(l.qtyEl.value) > 0 || (!l.purchaseIndentItemId && (!!l.edpNo || String(l.qtyEl.value).trim() !== ''));
          });
        }
        function renumberRows() {
          lines.forEach(function (l, i) { if (l.noEl) l.noEl.textContent = String(i + 1); });
        }

        const piCombo = createCombo({
          mount: $('#mrF_pi'),
          placeholder: 'Search purchase indent',
          options: [],
          onChange: async function (value, raw) {
            const next = value || '';
            if (next === lastPiId) return;
            if (hasUnsavedQuantities()) {
              const proceed = await openConfirm({
                title: 'Replace received quantities?',
                message: 'Changing the purchase indent will replace the items and discard the quantities currently entered in this form.',
                confirmText: 'Replace items',
                cancelText: 'Keep editing'
              });
              if (!proceed) { piCombo.setValue(lastPiId, true); return; }
            }
            const loaded = await fillFromPurchaseIndent(next, raw);
            if (!loaded) piCombo.setValue(lastPiId, true);
          }
        });
        api('getPurchaseIndents', { all: true }).then(function (pis) {
          piCombo.setOptions((pis || []).map(function (p) {
            return { value: p.Purchase_Indent_ID, label: p.Purchase_Indent_No, meta: p.Purchase_Indent_Date + ' · ' + p.Item_Count + ' items', raw: p };
          }));
          if (purchaseIndentId) {
            const selected = (pis || []).filter(function (p) { return p.Purchase_Indent_ID === purchaseIndentId; })[0];
            piCombo.setValue(purchaseIndentId, true);
            fillFromPurchaseIndent(purchaseIndentId, selected);
          }
        }).catch(function () { if (!lines.length) addLine(null); });

        function addLine(initial) {
          const init = initial || {};
          const linkedId = init.Purchase_Indent_Item_ID || init.purchaseIndentItemId || '';
          const edpNo = init.EDP_No || init.edpNo || '';
          const master = findItem(edpNo);
          const line = {
            edpNo: edpNo,
            item: master || (init.Item_Name ? { EDP_No: edpNo, Item_Name: init.Item_Name, Unit: init.Unit, Available_Stock: init.Available_Stock } : null),
            purchaseIndentItemId: linkedId,
            requestedQty: init.Requested_Qty !== undefined ? init.Requested_Qty : init.requestedQty
          };
          const row = document.createElement('tr');
          row.className = 'mr-row' + (linkedId ? ' linked' : '');
          row.innerHTML = '<td class="mr-no" data-no></td>' +
            '<td class="mr-edp" data-edp></td>' +
            '<td class="mr-item" data-item></td>' +
            '<td class="mr-unit" data-unit></td>' +
            '<td class="num mr-req" data-requested></td>' +
            '<td class="mr-qty-cell"><input class="input num" type="number" min="0" step="any" data-qty placeholder="0" aria-label="Received quantity"></td>';
          linesEl.appendChild(row);

          const noEl = row.querySelector('[data-no]');
          const edpEl = row.querySelector('[data-edp]');
          const itemEl = row.querySelector('[data-item]');
          const unitEl = row.querySelector('[data-unit]');
          const requestedEl = row.querySelector('[data-requested]');
          const qtyEl = row.querySelector('[data-qty]');

          line.noEl = noEl;
          line.qtyEl = qtyEl;
          line.row = row;

          if (linkedId) {
            edpEl.textContent = edpNo || '—';
            itemEl.innerHTML = '<span class="mr-item-name">' + esc(init.Item_Name || (line.item && line.item.Item_Name) || '') + '</span>';
            unitEl.textContent = init.Unit || (line.item && line.item.Unit) || '—';
            requestedEl.textContent = line.requestedQty !== undefined && line.requestedQty !== '' ? fmt(line.requestedQty) : '—';
            qtyEl.value = '0';
          } else {
            edpEl.textContent = '—';
            unitEl.textContent = '—';
            requestedEl.textContent = '—';
            itemEl.innerHTML = '<div class="mr-item-control"><div data-combo></div>' +
              '<button class="line-remove mr-inline-remove" type="button" data-remove aria-label="Remove item">' + icon('x') + '</button></div>';
            line.combo = createCombo({
              mount: itemEl.querySelector('[data-combo]'),
              placeholder: 'Search item by name or EDP',
              options: itemComboOptions({ includeInactive: true }),
              value: line.edpNo,
              onChange: function (value, raw) {
                line.edpNo = value || '';
                line.item = raw || findItem(value);
                edpEl.textContent = line.edpNo || '—';
                unitEl.textContent = (line.item && line.item.Unit) || '—';
              }
            });
          }
          const removeBtn = row.querySelector('[data-remove]');
          if (removeBtn) {
            removeBtn.addEventListener('click', function () {
              const idx = lines.indexOf(line);
              if (idx !== -1) lines.splice(idx, 1);
              if (row.parentNode) row.parentNode.removeChild(row);
              renumberRows();
              if (!lines.length) addLine(null);
            });
          }
          lines.push(line);
          renumberRows();
          return line;
        }
        function resetLines() {
          lines.slice().forEach(function (l) { if (l.row.parentNode) l.row.parentNode.removeChild(l.row); });
          lines.length = 0;
        }
        async function fillFromPurchaseIndent(id, raw) {
          const key = String(id || '').trim();
          if (!key) {
            resetLines();
            addLine(null);
            purchaseIndentId = '';
            lastPiId = '';
            setPiContext(null);
            return true;
          }
          try {
            const d = await task(api('getPurchaseIndentDetails', key), 'Loading purchase indent items…');
            const source = (d && (d.Items || d.Lines)) || [];
            resetLines();
            source.forEach(function (i) {
              addLine({
                Purchase_Indent_Item_ID: i.Purchase_Indent_Item_ID || '',
                EDP_No: i.EDP_No || '',
                Item_Name: i.Item_Name || '',
                Unit: i.Unit || '',
                Requested_Qty: i.Requested_Qty !== undefined ? i.Requested_Qty : i.requestedQty
              });
            });
            if (!source.length) addLine(null);
            purchaseIndentId = (d && d.Purchase_Indent_ID) || key;
            lastPiId = purchaseIndentId;
            setPiContext(d, raw);
            return true;
          } catch (error) {
            if (!lines.length) addLine(null);
            showError(error, 'Could not load purchase indent items');
            return false;
          }
        }
        function refreshPoTotals() {
          const poEl = $('#mrF_po');
          const box = $('#mrPoTotals');
          if (!poEl || !box) return;
          const po = poEl.value.trim();
          const version = ++poLookupVersion;
          if (!po) { box.innerHTML = '<div class="tiny muted">Enter a PO number to see quantities already received for each item on that PO.</div>'; return; }
          box.innerHTML = loadingBlock('Checking PO history…');
          api('getPODetails', po).then(function (details) {
            if (!box.isConnected || version !== poLookupVersion || poEl.value.trim() !== po) return;
            const matched = details.Totals || [];
            box.innerHTML = matched.length
              ? miniTable([
                  { key: 'EDP_No', label: 'EDP' }, { key: 'Item_Name', label: 'Item' },
                  { key: 'Unit', label: 'Unit' },
                  { key: 'Total_Received', label: 'Received on this PO', align: 'right', render: function (r) { return '<strong class="num">' + fmt(r.Total_Received) + '</strong>'; } },
                  { key: 'Invoice_Count', label: 'Invoices', align: 'right' }
                ], matched)
              : '<div class="tiny muted">No receipts recorded for this PO yet.</div>';
          }).catch(function (error) {
            if (!box.isConnected || version !== poLookupVersion) return;
            box.innerHTML = '<div class="modal-note bad">' + esc(error.message) + '</div>';
          });
        }
        $('#mrF_po').addEventListener('input', debounce(refreshPoTotals, 500));
        if (opts.poNo) refreshPoTotals();
        $('#mrAddLine').addEventListener('click', function () { addLine(null); });
        if (!purchaseIndentId) addLine(null);

        $('#mrSave').addEventListener('click', async function () {
          const payload = {
            submissionId: submissionId,
            receivedDate: $('#mrF_date').value,
            poNo: $('#mrF_po').value.trim(),
            invoiceNo: $('#mrF_invoice').value.trim(),
            supplierId: supplierId,
            purchaseIndentId: purchaseIndentId || '',
            remarks: $('#mrF_remarks').value.trim(),
            items: lines.filter(function (l) { return num(l.qtyEl.value) > 0; }).map(function (l) {
              return { edpNo: l.edpNo, receivedQty: l.qtyEl.value, purchaseIndentItemId: l.purchaseIndentItemId || '' };
            })
          };
          if (!payload.receivedDate) { toast('Date required', 'Choose the material received date.', 'warn'); return; }
          if (!payload.poNo) { toast('PO number required', 'Enter the purchase order number.', 'warn'); $('#mrF_po').focus(); return; }
          if (!payload.invoiceNo) { toast('Invoice required', 'Enter the supplier invoice number.', 'warn'); $('#mrF_invoice').focus(); return; }
          if (!payload.supplierId) { toast('Supplier required', 'Select the supplier for this invoice.', 'warn'); supplierCombo.focus(); return; }
          if (!payload.items.length) { toast('Received quantity required', 'Enter a received quantity for at least one item.', 'warn'); return; }
          for (let i = 0; i < payload.items.length; i++) {
            const item = payload.items[i];
            if (!item.edpNo) { toast('Item required', 'Choose an item for line ' + (i + 1) + '.', 'warn'); return; }
            if (!(num(item.receivedQty) > 0)) { toast('Quantity required', 'Enter a received quantity for ' + item.edpNo + '.', 'warn'); return; }
          }
          const btn = $('#mrSave');
          btn.disabled = true;
          try {
            const result = await task(api('saveMaterialReceived', payload), 'Saving material received…');
            ref.close();
            toast(result && result.duplicateSubmission ? 'Receipt already saved' : 'Material received saved',
              result && result.duplicateSubmission ? 'This submission had already been recorded; no duplicate was created.' : 'Stock was updated for ' + payload.items.length + ' item line(s).',
              'success');
            await refreshItems();
            updateAlertBadge();
            handleRoute();
          } catch (error) {
            showError(error, 'Could not save material received');
          } finally {
            if (btn.isConnected) btn.disabled = false;
          }
        });
      }
    });
    return modal;
  }

  /* --------------------------------------------------------------------------
   * Material issue
   * -------------------------------------------------------------------------- */

  async function renderMaterialIssue(params) {
    const version = routeVersion;
    const query = params || {};
    const initialFrom = dateToInput(query.from);
    const initialTo = dateToInput(query.to);
    const initialFilters = {};
    if (initialFrom) initialFilters.from = initialFrom;
    if (initialTo) initialFilters.to = initialTo;
    const data = await task(api('getMaterialIssueHistory', initialFilters), 'Loading material issues…');
    if (version !== routeVersion) return;
    const cols = [
      { key: 'Indent_Issue_Date', label: 'Date', sortable: true, sortValue: function (r) { return dateSortValue(r.Indent_Issue_Date); } },
      { key: 'Indent_No', label: 'Indent number', sortable: true, render: function (r) { return '<strong class="num">' + esc(r.Indent_No) + '</strong>'; } },
      { key: 'Department_Name', label: 'Department', sortable: true },
      { key: 'EDP_No', label: 'EDP', sortable: true, render: function (r) { return '<span class="num">' + esc(r.EDP_No) + '</span>'; } },
      { key: 'Item_Name', label: 'Item' },
      { key: 'Available_Qty_Before', label: 'Available before', align: 'right', sortable: true, render: function (r) { return '<span class="num muted">' + fmt(r.Available_Qty_Before) + '</span>'; } },
      { key: 'Issued_Qty', label: 'Issued', align: 'right', sortable: true, render: function (r) { return '<strong class="num text-warn">' + fmt(r.Issued_Qty) + '</strong> <span class="tiny muted">' + esc(r.Unit) + '</span>'; } },
      { key: 'Balance_Qty_After', label: 'Balance after', align: 'right', render: function (r) { return '<span class="num">' + fmt(r.Balance_Qty_After) + '</span>'; } },
      { key: 'Received_By', label: 'Received by' },
      {
        key: 'actions', label: '', export: false, render: function (r) {
          return '<div class="table-actions"><button class="btn btn-sm" type="button" data-act="view">' + icon('eye') + 'View issue</button></div>';
        }
      }
    ];
    VIEW.innerHTML = '<div class="page">' +
      '<div class="page-toolbar"><div class="left">' +
        (canWrite() ? '<button class="btn btn-primary" type="button" id="addIssueBtn">' + icon('plus') + 'New material issue</button>' : '') +
        '<button class="btn" type="button" id="exportIssueBtn">' + icon('download') + 'Export CSV</button>' +
        '<button class="btn" type="button" id="printIssueBtn">' + icon('printer') + 'Print</button>' +
      '</div><div class="right"><span class="tiny muted">Available stock is checked again when you save.</span></div></div>' +
      '<div class="filter-bar">' +
        '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="issueSearch" placeholder="Search indent, department, EDP, item or receiver"></div>' +
        '<div class="field"><label>Department</label><select class="select" id="issueDept">' + optionHtml([{ value: '', label: 'All departments' }].concat(state.departments.map(function (d) { return { value: d.Department_ID, label: d.Department_Name }; })), '') + '</select></div>' +
        '<div class="field"><label>From date</label><input class="input" type="date" id="issueFrom" value="' + escAttr(initialFrom) + '"></div>' +
        '<div class="field"><label>To date</label><input class="input" type="date" id="issueTo" value="' + escAttr(initialTo) + '"></div>' +
      '</div>' +
      '<div id="issueTable"></div></div>';

    let currentRows = data || [];
    const queryLatest = latestQuery();
    const table = new DataTable($('#issueTable'), {
      columns: cols, rows: currentRows, pageSize: pageSize(),
      initialSortKey: 'Indent_Issue_Date', initialSortDir: -1,
      emptyIcon: 'package-minus', emptyTitle: 'No material issues found',
      emptyText: 'Issue material to a department when it is physically handed over.',
      onAction: function (action, row) { if (action === 'view') openMaterialIssueView(row.Issue_ID); }
    });
    function filters() {
      return {
        search: $('#issueSearch').value.trim(),
        departmentId: $('#issueDept').value,
        from: $('#issueFrom').value,
        to: $('#issueTo').value
      };
    }
    async function applyFilters() {
      try {
        const result = await queryLatest('getMaterialIssueHistory', filters());
        if (!result.current || !table.el.isConnected) return;
        currentRows = result.data || [];
        table.setRows(currentRows);
      } catch (error) { showError(error, 'Could not filter material issues'); }
    }
    $('#issueSearch').addEventListener('input', debounce(applyFilters, 260));
    $('#issueDept').addEventListener('change', applyFilters);
    $('#issueFrom').addEventListener('change', applyFilters);
    $('#issueTo').addEventListener('change', applyFilters);
    if (canWrite()) $('#addIssueBtn').addEventListener('click', function () { openMaterialIssueForm(); });
    $('#exportIssueBtn').addEventListener('click', function () { exportCsvFile('SRM_Material_Issues_' + filenameStamp() + '.csv', cols, currentRows); });
    $('#printIssueBtn').addEventListener('click', function () { printRows('Material Issues', currentRows.length + ' issue lines', cols, currentRows); });
  }

  async function openMaterialIssueView(issueId) {
    let rows;
    try {
      rows = await task(api('getMaterialIssueHistory', { all: true, issueId: issueId }), 'Loading issue…');
    } catch (error) { showError(error, 'Could not load issue'); return; }
    const lines = (rows || []).filter(function (r) { return r.Issue_ID === issueId; });
    if (!lines.length) { toast('Issue not found', 'The issue may have been removed or filtered out.', 'warn'); return; }
    const head = lines[0];
    const printCols = [
      { key: 'EDP_No', label: 'EDP' }, { key: 'Item_Name', label: 'Item' }, { key: 'Unit', label: 'Unit' },
      { key: 'Available_Qty_Before', label: 'Available before', align: 'right' },
      { key: 'Issued_Qty', label: 'Issued', align: 'right' },
      { key: 'Balance_Qty_After', label: 'Balance after', align: 'right' }
    ];
    const body = '<div class="detail-list">' +
      detailRow('Indent number', '<span class="num">' + esc(head.Indent_No) + '</span>') +
      detailRow('Issue date', esc(head.Indent_Issue_Date)) +
      detailRow('Department', esc(head.Department_Name)) +
      detailRow('Received by', esc(head.Received_By)) +
      detailRow('Recorded by', esc(head.Created_By)) +
      detailRow('Remarks', esc(head.Remarks) || '<span class="muted">—</span>') +
      '</div>' +
      '<div class="section-title">' + icon('package-minus') + 'Issued items</div>' +
      miniTable([
        { key: 'EDP_No', label: 'EDP', render: function (r) { return '<strong class="num">' + esc(r.EDP_No) + '</strong>'; } },
        { key: 'Item_Name', label: 'Item', render: function (r) { return esc(r.Item_Name) + '<div class="tiny muted">' + esc(r.Category) + '</div>'; } },
        { key: 'Unit', label: 'Unit' },
        { key: 'Available_Qty_Before', label: 'Available before', align: 'right', render: function (r) { return '<span class="num">' + fmt(r.Available_Qty_Before) + '</span>'; } },
        { key: 'Issued_Qty', label: 'Issued', align: 'right', render: function (r) { return '<strong class="num">' + fmt(r.Issued_Qty) + '</strong>'; } },
        { key: 'Balance_Qty_After', label: 'Balance after', align: 'right', render: function (r) { return '<span class="num">' + fmt(r.Balance_Qty_After) + '</span>'; } }
      ], lines);
    openModal({
      title: 'Material issue · ' + head.Indent_No,
      subtitle: head.Indent_Issue_Date + ' · ' + head.Department_Name,
      size: 'wide',
      body: body,
      footer: '<button class="btn" type="button" data-close>Close</button><button class="btn btn-primary" type="button" id="issueViewPrint">' + icon('printer') + 'Print issue</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        $('#issueViewPrint').addEventListener('click', function () {
          const extra = '<div class="print-meta"><span><strong>Indent:</strong> ' + esc(head.Indent_No) + '</span><span><strong>Date:</strong> ' + esc(head.Indent_Issue_Date) + '</span>' +
            '<span><strong>Department:</strong> ' + esc(head.Department_Name) + '</span><span><strong>Received by:</strong> ' + esc(head.Received_By) + '</span></div>';
          printRows('Material Issue · ' + head.Indent_No, head.Department_Name, printCols, lines, extra);
        });
      }
    });
  }

  function openMaterialIssueForm() {
    if (!requireWrite()) return;
    const lines = [];
    const submissionId = uid();
    openModal({
      title: 'New material issue',
      subtitle: 'Issue quantities to a hospital department. Available stock is re-checked on save.',
      size: 'wide',
      body: '<div class="form-grid cols-3">' +
        field('Issue date', '<input class="input" type="date" id="issueF_date" value="' + escAttr(todayInput()) + '">') +
        field('Indent number', '<input class="input num" type="text" id="issueF_no" placeholder="Auto-generated when blank">') +
        field('Received by', '<input class="input" type="text" id="issueF_receivedBy" placeholder="Person receiving material">') +
      '</div>' +
      '<div class="form-grid cols-2 mt-12">' +
        '<div class="field"><label>Department</label><div id="issueF_dept"></div></div>' +
        field('Remarks', '<input class="input" type="text" id="issueF_remarks" placeholder="Optional">') +
      '</div>' +
      '<div class="line-editor mt-16"><div class="line-editor-head"><strong>Issued items</strong>' +
        '<button class="btn btn-sm" type="button" id="issueAddLine">' + icon('plus') + 'Add item</button></div>' +
        '<div class="line-editor-body"><div class="issue-table-wrap"><table class="issue-items-table">' +
          '<colgroup><col class="issue-col-no"><col class="issue-col-item"><col class="issue-col-avail"><col class="issue-col-qty"><col class="issue-col-balance"><col class="issue-col-act"></colgroup>' +
          '<thead><tr><th class="issue-no-col" scope="col">S.No</th><th class="issue-item-col" scope="col">Item</th><th class="issue-avail-col" scope="col">Available Qty</th><th class="issue-qty-col" scope="col">Issue Qty</th><th class="issue-balance-col" scope="col">Balance Qty</th><th class="issue-act-col" scope="col" aria-label="Remove"></th></tr></thead>' +
          '<tbody id="issueLines"></tbody></table></div></div></div>' +
      '<div class="modal-note mt-12">Issuing more than the available balance is blocked by the server. Duplicate item lines are combined automatically.</div>',
      footer: '<button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" id="issueSave">' + icon('check') + 'Save issue</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        let departmentId = '';
        createCombo({
          mount: $('#issueF_dept'),
          placeholder: 'Search department',
          options: departmentComboOptions(),
          onChange: function (value) { departmentId = value; }
        });
        const linesEl = $('#issueLines');
        function renumberLines() {
          Array.prototype.forEach.call(linesEl.querySelectorAll('.issue-item-row'), function (row, index) {
            const noEl = row.querySelector('[data-no]');
            if (noEl) noEl.textContent = String(index + 1);
          });
        }
        function addLine(initial) {
          const init = initial || {};
          const line = { edpNo: init.edpNo || '', item: findItem(init.edpNo) };
          const wrap = document.createElement('tr');
          wrap.className = 'issue-item-row';
          wrap.innerHTML = '<td class="issue-no" data-no></td>' +
            '<td class="issue-item-cell"><div data-combo></div><div class="field-hint" data-hint></div></td>' +
            '<td class="issue-avail-cell"><span class="num" data-available>&mdash;</span></td>' +
            '<td class="issue-qty-cell"><input class="input num" type="number" min="0" step="any" data-qty placeholder="0" aria-label="Issue quantity"></td>' +
            '<td class="issue-balance-cell"><span class="num" data-balance>&mdash;</span></td>' +
            '<td class="issue-act-cell"><button class="line-remove" type="button" data-remove aria-label="Remove line">' + icon('x') + '</button></td>';
          linesEl.appendChild(wrap);
          const hintEl = wrap.querySelector('[data-hint]');
          const availableEl = wrap.querySelector('[data-available]');
          const balanceEl = wrap.querySelector('[data-balance]');
          const qtyEl = wrap.querySelector('[data-qty]');
          const combo = createCombo({
            mount: wrap.querySelector('[data-combo]'),
            placeholder: 'Search item by name or EDP',
            options: itemComboOptions(),
            value: line.edpNo,
            onChange: function (value, raw) { line.edpNo = value || ''; line.item = raw || null; updateHint(); }
          });
          combo.el.querySelector('.combo-input').setAttribute('aria-label', 'Item');
          function updateHint() {
            if (!line.item) {
              hintEl.textContent = ''; hintEl.style.color = '';
              availableEl.textContent = '\u2014'; balanceEl.textContent = '\u2014';
              balanceEl.classList.remove('text-bad'); qtyEl.classList.remove('is-invalid');
              qtyEl.removeAttribute('max'); qtyEl.setAttribute('aria-invalid', 'false'); return;
            }
            const available = num(line.item.Available_Stock);
            const qty = num(qtyEl.value);
            const balance = available - qty;
            const over = qty > available;
            availableEl.textContent = fmt(available);
            balanceEl.textContent = fmt(balance);
            balanceEl.classList.toggle('text-bad', over);
            qtyEl.classList.toggle('is-invalid', over);
            qtyEl.setAttribute('aria-invalid', over ? 'true' : 'false');
            qtyEl.setAttribute('max', String(available));
            hintEl.textContent = (qty > available ? ' · exceeds available stock' : '');
            hintEl.style.color = qty > available ? 'var(--red)' : '';
          }
          line.combo = combo; line.qtyEl = qtyEl; line.updateHint = updateHint; line.wrap = wrap;
          qtyEl.addEventListener('input', updateHint);
          wrap.querySelector('[data-remove]').addEventListener('click', function () {
            if (lines.length === 1) { combo.clear(); qtyEl.value = ''; line.edpNo = ''; line.item = null; updateHint(); renumberLines(); return; }
            const idx = lines.indexOf(line);
            if (idx !== -1) lines.splice(idx, 1);
            if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
            renumberLines();
          });
          lines.push(line);
          renumberLines();
          updateHint();
        }
        $('#issueAddLine').addEventListener('click', function () { addLine(null); });
        addLine(null);
        api('getNextNumbers').then(function (nums) {
          const el = $('#issueF_no');
          if (el && nums && nums.issueNo && !el.value) el.value = nums.issueNo;
        }).catch(function () {});
        $('#issueSave').addEventListener('click', async function () {
          const payload = {
            submissionId: submissionId,
            issueDate: $('#issueF_date').value,
            indentNo: $('#issueF_no').value.trim(),
            departmentId: departmentId,
            receivedBy: $('#issueF_receivedBy').value.trim(),
            remarks: $('#issueF_remarks').value.trim(),
            items: lines.map(function (l) { return { edpNo: l.edpNo, issuedQty: l.qtyEl.value }; })
          };
          if (!payload.issueDate) { toast('Date required', 'Choose the issue date.', 'warn'); return; }
          if (!payload.indentNo) { toast('Indent number required', 'Enter or generate the indent number.', 'warn'); $('#issueF_no').focus(); return; }
          if (!payload.departmentId) { toast('Department required', 'Select the receiving department.', 'warn'); return; }
          if (!payload.receivedBy) { toast('Received by required', 'Enter who received the material.', 'warn'); $('#issueF_receivedBy').focus(); return; }
          if (!payload.items.length) { toast('Add issued items', 'Add at least one item line.', 'warn'); return; }
          for (let i = 0; i < payload.items.length; i++) {
            const item = payload.items[i];
            if (!item.edpNo) { toast('Item required', 'Choose an item for line ' + (i + 1) + '.', 'warn'); return; }
            if (!(num(item.issuedQty) > 0)) { toast('Quantity required', 'Enter an issued quantity for ' + item.edpNo + '.', 'warn'); return; }
            const available = num(lines[i] && lines[i].item && lines[i].item.Available_Stock);
            if (num(item.issuedQty) > available) {
              toast('Quantity exceeds available stock', item.edpNo + ' has ' + fmt(available) + ' available. Reduce the issue quantity.', 'warn');
              if (lines[i] && lines[i].qtyEl) lines[i].qtyEl.focus();
              return;
            }
          }
          const btn = $('#issueSave');
          btn.disabled = true;
          try {
            const result = await task(api('saveMaterialIssue', payload), 'Saving material issue…');
            ref.close();
            toast(result && result.duplicateSubmission ? 'Issue already saved' : 'Material issue saved',
              result && result.duplicateSubmission ? 'This submission had already been recorded; no duplicate was created.' : (result && (result.indentNo || result.Indent_No)) || payload.indentNo,
              'success');
            await refreshItems();
            updateAlertBadge();
            handleRoute();
          } catch (error) {
            showError(error, 'Could not save material issue');
          } finally {
            if (btn.isConnected) btn.disabled = false;
          }
        });
      }
    });
  }

  /* --------------------------------------------------------------------------
   * Stock balance
   * -------------------------------------------------------------------------- */

  async function renderStockBalance(params) {
    const version = routeVersion;
    const query = params || {};
    const allowedConditions = ['Sufficient Stock', 'Low Stock', 'Out of Stock'];
    const initialCondition = allowedConditions.indexOf(query.condition) === -1 ? '' : query.condition;
    const result = await task(api('getStockBalance'), 'Loading stock balance…');
    if (version !== routeVersion) return;
    const cols = [
      { key: 'EDP_No', label: 'EDP', sortable: true, sortValue: function (r) { return Number(String(r.EDP_No).replace(/\D+/g, '')) || r.EDP_No; }, render: function (r) { return '<strong class="num">' + esc(r.EDP_No) + '</strong>'; } },
      { key: 'Item_Name', label: 'Item', sortable: true, render: function (r) { return '<strong>' + esc(r.Item_Name) + '</strong>'; } },
      { key: 'Category', label: 'Category', sortable: true },
      { key: 'Unit', label: 'Unit' },
      { key: 'Opening_Stock', label: 'Opening', align: 'right', sortable: true, render: function (r) { return '<span class="num">' + fmt(r.Opening_Stock) + '</span>'; } },
      { key: 'Total_Received', label: 'Received', align: 'right', sortable: true, render: function (r) { return '<span class="num text-good">' + fmt(r.Total_Received) + '</span>'; } },
      { key: 'Total_Issued', label: 'Issued', align: 'right', sortable: true, render: function (r) { return '<span class="num text-warn">' + fmt(r.Total_Issued) + '</span>'; } },
      { key: 'Available_Stock', label: 'Available', align: 'right', sortable: true, render: function (r) { return '<strong class="num">' + fmt(r.Available_Stock) + '</strong>'; } },
      { key: 'Stock_Condition', label: 'Condition', sortable: true, render: function (r) { return conditionBadge(r.Stock_Condition); } },
      { key: 'Alert_Qty', label: 'Alert qty', align: 'right', render: function (r) { return '<span class="num muted">' + fmt(r.Alert_Qty) + '</span>'; } },
      { key: 'Last_Received_Date', label: 'Last received', sortable: true },
      { key: 'Last_Issued_Date', label: 'Last issued', sortable: true },
      {
        key: 'actions', label: '', export: false, render: function (r) {
          return '<div class="table-actions"><button class="btn btn-sm" type="button" data-act="ledger">' + icon('history') + 'Ledger</button></div>';
        }
      }
    ];
    VIEW.innerHTML = '<div class="page">' +
      '<div class="page-toolbar"><div class="left">' +
        '<button class="btn" type="button" id="exportStockBtn">' + icon('download') + 'Export CSV</button>' +
        '<button class="btn" type="button" id="exportStockExcelBtn">' + icon('file-spreadsheet') + 'Export Excel</button>' +
        '<button class="btn" type="button" id="printStockBtn">' + icon('printer') + 'Print</button>' +
      '</div><div class="right"><span class="tiny muted">Opening stock + received − issued = available</span></div></div>' +
      '<div class="filter-bar">' +
        '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="stockSearch" placeholder="Search EDP, item or category"></div>' +
        '<div class="field"><label>Category</label><select class="select" id="stockCategory">' + optionHtml([{ value: '', label: 'All categories' }].concat(categoryList(result.rows || [])), '') + '</select></div>' +
        '<div class="field"><label>Condition</label><select class="select" id="stockCondition">' + optionHtml(conditionOptions(), initialCondition) + '</select></div>' +
        '<div class="field"><label>Unit</label><select class="select" id="stockUnit">' + optionHtml([{ value: '', label: 'All units' }].concat(uniqueSorted((result.rows || []).map(function (r) { return r.Unit; }))), '') + '</select></div>' +
        '<div class="field"><label>Status</label><select class="select" id="stockActive">' + optionHtml([{ value: '', label: 'All statuses' }, { value: 'true', label: 'Active only' }], '') + '</select></div>' +
      '</div>' +
      '<div id="stockSummary" class="mb-12"></div>' +
      '<div id="stockTable"></div>' +
      '<div class="tiny muted mt-12">Stock_Balance is a derived summary. It is rebuilt from Item Master opening stock and all material received and issued transactions.</div>' +
      '</div>';

    let currentRows = result.rows || [];
    const queryLatest = latestQuery();
    function renderSummary(summary) {
      $('#stockSummary').innerHTML = '<div class="kpi-inline">' +
        kpiBox('Items', fmt(summary.items)) + kpiBox('Sufficient', fmt(summary.sufficient)) +
        kpiBox('Low stock', fmt(summary.low)) + kpiBox('Out of stock', fmt(summary.out)) + '</div>';
    }
    renderSummary(result.summary || { items: currentRows.length, sufficient: 0, low: 0, out: 0 });
    const table = new DataTable($('#stockTable'), {
      columns: cols, rows: currentRows, pageSize: pageSize(),
      initialSortKey: 'EDP_No', initialSortDir: 1,
      emptyIcon: 'layers', emptyTitle: 'No stock records found',
      emptyText: 'Stock appears after items are registered and transactions are recorded.',
      onAction: function (action, row) { if (action === 'ledger') openLedgerModal(row); }
    });
    function filters() {
      return {
        search: $('#stockSearch').value.trim(),
        category: $('#stockCategory').value,
        condition: $('#stockCondition').value,
        unit: $('#stockUnit').value,
        active: $('#stockActive').value
      };
    }
    async function applyFilters() {
      try {
        const result = await queryLatest('getStockBalance', filters());
        if (!result.current || !table.el.isConnected) return;
        const data = result.data;
        currentRows = data.rows || [];
        table.setRows(currentRows);
        renderSummary(data.summary || { items: currentRows.length, sufficient: 0, low: 0, out: 0 });
      } catch (error) { showError(error, 'Could not filter stock balance'); }
    }
    $('#stockSearch').addEventListener('input', debounce(applyFilters, 260));
    ['stockCategory', 'stockCondition', 'stockUnit', 'stockActive'].forEach(function (id) { $('#' + id).addEventListener('change', applyFilters); });
    $('#exportStockBtn').addEventListener('click', function () { exportCsvFile('SRM_Stock_Balance_' + filenameStamp() + '.csv', cols, currentRows); });
    $('#exportStockExcelBtn').addEventListener('click', function () { exportExcelFile('SRM_Stock_Balance_' + filenameStamp() + '.xls', cols, currentRows); });
    $('#printStockBtn').addEventListener('click', function () { printRows('Stock Balance', currentRows.length + ' items · Opening + received − issued', cols, currentRows); });
    if (initialCondition) await applyFilters();
  }

  /* --------------------------------------------------------------------------
   * Reports
   * -------------------------------------------------------------------------- */

  const REPORT_TABS = [
    { key: 'department', label: 'Department-wise' },
    { key: 'po', label: 'PO-wise received' },
    { key: 'pi', label: 'Purchase indent' },
    { key: 'received', label: 'Material received' },
    { key: 'issue', label: 'Material issue' },
    { key: 'ledger', label: 'Item ledger' },
    { key: 'stock', label: 'Stock balance' }
  ];
  function hasReportType(type) { return REPORT_TABS.some(function (t) { return t.key === type; }); }
  function mountReportTable(host, columns, rows, emptyTitle) {
    host.innerHTML = '';
    const div = document.createElement('div');
    host.appendChild(div);
    const table = new DataTable(div, {
      columns: columns, rows: rows || [], pageSize: pageSize(),
      emptyIcon: 'bar-chart-3', emptyTitle: emptyTitle || 'No report rows',
      emptyText: 'Adjust the filters or date range and try again.'
    });
    return table;
  }
  function setReportCurrent(filename, title, subtitle, columns, rows, extraHtml) {
    state.currentReport = {
      filename: filename, title: title, subtitle: subtitle,
      columns: (columns || []).filter(function (c) { return c.label && c.export !== false; }),
      rows: rows || [], extraHtml: extraHtml || ''
    };
  }
  async function renderReports(params) {
    const requested = params && params.type ? params.type : 'department';
    const type = hasReportType(requested) ? requested : 'department';
    state.reportType = type;
    VIEW.innerHTML = '<div class="page">' +
      '<div class="page-toolbar"><div class="left"><span class="tiny muted">Reports use recorded transactions only. Choose a report, set filters, then export.</span></div>' +
        '<div class="right">' +
          '<button class="btn" type="button" id="reportCsv">' + icon('download') + 'Export CSV</button>' +
          '<button class="btn" type="button" id="reportExcel">' + icon('file-spreadsheet') + 'Export Excel</button>' +
          '<button class="btn" type="button" id="reportPrint">' + icon('printer') + 'Print</button>' +
        '</div></div>' +
      '<div class="report-tabs">' + REPORT_TABS.map(function (t) {
        return '<a class="report-tab' + (t.key === type ? ' active' : '') + '" href="#/reports?type=' + t.key + '">' + esc(t.label) + '</a>';
      }).join('') + '</div>' +
      '<div id="reportBody">' + loadingBlock('Loading report…') + '</div>' +
    '</div>';
    wireReportActions();
    const host = $('#reportBody');
    if (type === 'department') await reportDepartment(host);
    else if (type === 'po') await reportPo(host);
    else if (type === 'pi') await reportPi(host);
    else if (type === 'received') await reportReceived(host);
    else if (type === 'issue') await reportIssue(host);
    else if (type === 'ledger') await reportLedger(host);
    else await reportStock(host);
    refreshIcons(VIEW);
  }
  function wireReportActions() {
    const csv = $('#reportCsv'), excel = $('#reportExcel'), print = $('#reportPrint');
    if (csv) csv.addEventListener('click', function () {
      const cur = state.currentReport;
      if (!cur || !cur.rows.length) { toast('Nothing to export', 'Load a report with at least one row first.', 'warn'); return; }
      exportCsvFile('SRM_' + cur.filename + '_' + filenameStamp() + '.csv', cur.columns, cur.rows);
    });
    if (excel) excel.addEventListener('click', function () {
      const cur = state.currentReport;
      if (!cur || !cur.rows.length) { toast('Nothing to export', 'Load a report with at least one row first.', 'warn'); return; }
      exportExcelFile('SRM_' + cur.filename + '_' + filenameStamp() + '.xls', cur.columns, cur.rows);
    });
    if (print) print.addEventListener('click', function () {
      const cur = state.currentReport;
      if (!cur || !cur.rows.length) { toast('Nothing to print', 'Load a report with at least one row first.', 'warn'); return; }
      printRows(cur.title, cur.subtitle, cur.columns, cur.rows, cur.extraHtml);
    });
  }

  async function reportDepartment(host) {
    const defaultFrom = monthsAgoInput(5, true);
    const defaultTo = todayInput();
    host.innerHTML = '<div class="filter-bar">' +
      '<div class="field"><label>From date</label><input class="input" type="date" id="rptDeptFrom" value="' + escAttr(dateToInput(defaultFrom)) + '"></div>' +
      '<div class="field"><label>To date</label><input class="input" type="date" id="rptDeptTo" value="' + escAttr(dateToInput(defaultTo)) + '"></div>' +
      '<div class="field"><label>Department</label><select class="select" id="rptDeptDept">' + optionHtml([{ value: '', label: 'All departments' }].concat(state.departments.map(function (d) { return { value: d.Department_ID, label: d.Department_Name }; })), '') + '</select></div>' +
      '<div class="field"><label>View</label><select class="select" id="rptDeptMode">' + optionHtml([{ value: 'summary', label: 'Summary by department + item' }, { value: 'detailed', label: 'Detailed issue entries' }], 'summary') + '</select></div>' +
      '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="rptDeptSearch" placeholder="Search item or EDP"></div>' +
      '<div class="field"><label>&nbsp;</label><button class="btn btn-primary" type="button" id="rptDeptApply">' + icon('filter') + 'Apply</button></div>' +
      '</div><div id="rptDeptTable"></div><div class="tiny muted mt-12">Total issued quantities are shown per item unit. Different items are never combined into a single quantity total.</div>';

    const summaryCols = [
      { key: 'Department_Name', label: 'Department', sortable: true },
      { key: 'EDP_No', label: 'EDP', sortable: true },
      { key: 'Item_Name', label: 'Item', sortable: true },
      { key: 'Category', label: 'Category' },
      { key: 'Unit', label: 'Unit' },
      { key: 'Total_Issued', label: 'Total issued', align: 'right', sortable: true, render: function (r) { return '<strong class="num">' + fmt(r.Total_Issued) + '</strong>'; } },
      { key: 'Indent_Count', label: 'Indents', align: 'right' },
      { key: 'First_Issue_Date', label: 'First issue' },
      { key: 'Last_Issue_Date', label: 'Last issue' }
    ];
    const detailCols = [
      { key: 'Indent_Issue_Date', label: 'Date', sortable: true },
      { key: 'Indent_No', label: 'Indent', render: function (r) { return '<span class="num">' + esc(r.Indent_No) + '</span>'; } },
      { key: 'Department_Name', label: 'Department' },
      { key: 'EDP_No', label: 'EDP' },
      { key: 'Item_Name', label: 'Item' },
      { key: 'Category', label: 'Category' },
      { key: 'Unit', label: 'Unit' },
      { key: 'Issued_Qty', label: 'Issued', align: 'right', sortable: true, render: function (r) { return '<strong class="num">' + fmt(r.Issued_Qty) + '</strong>'; } },
      { key: 'Received_By', label: 'Received by' },
      { key: 'Remarks', label: 'Remarks' }
    ];
    async function load() {
      const box = $('#rptDeptTable');
      box.innerHTML = tableLoadingHtml('Building department report…');
      try {
        const data = await api('getDepartmentWiseReport', {
          from: $('#rptDeptFrom').value,
          to: $('#rptDeptTo').value,
          departmentId: $('#rptDeptDept').value,
          itemName: $('#rptDeptSearch').value.trim()
        });
        const mode = $('#rptDeptMode').value;
        const columns = mode === 'detailed' ? detailCols : summaryCols;
        const rows = mode === 'detailed' ? (data.detailed || []) : (data.summary || []);
        mountReportTable(box, columns, rows, 'No department issues in this range');
        setReportCurrent('Department_Report', 'Department-wise material issue report',
          (mode === 'detailed' ? 'Detailed entries' : 'Summary by department and item') +
          ' · ' + inputToDisplay($('#rptDeptFrom').value) + ' to ' + inputToDisplay($('#rptDeptTo').value) +
          ' · ' + rows.length + ' row(s)', columns, rows);
      } catch (error) {
        box.innerHTML = '<div class="modal-note bad">' + esc(error.message) + '</div>';
      }
    }
    $('#rptDeptApply').addEventListener('click', load);
    $('#rptDeptDept').addEventListener('change', load);
    $('#rptDeptMode').addEventListener('change', load);
    $('#rptDeptSearch').addEventListener('input', debounce(load, 300));
    await load();
  }

  async function reportPo(host) {
    host.innerHTML = '<div class="filter-bar">' +
      '<div class="field"><label>From date</label><input class="input" type="date" id="rptPoFrom"></div>' +
      '<div class="field"><label>To date</label><input class="input" type="date" id="rptPoTo"></div>' +
      '<div class="field"><label>PO number</label><input class="input" type="text" id="rptPoNo" placeholder="All POs"></div>' +
      '<div class="field"><label>Supplier</label><select class="select" id="rptPoSupplier">' + optionHtml([{ value: '', label: 'All suppliers' }].concat(state.suppliers.map(function (s) { return { value: s.Supplier_ID, label: s.Supplier_Name }; })), '') + '</select></div>' +
      '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="rptPoSearch" placeholder="Search item or EDP"></div>' +
      '<div class="field"><label>&nbsp;</label><button class="btn btn-primary" type="button" id="rptPoApply">' + icon('filter') + 'Apply</button></div>' +
      '</div><div id="rptPoTable"></div><div class="tiny muted mt-12">Received quantity is aggregated strictly by PO Number + EDP Number. Quantities of different items or units are never summed.</div>';
    const cols = [
      { key: 'PO_No', label: 'PO number', sortable: true, render: function (r) { return '<strong class="num">' + esc(r.PO_No) + '</strong>'; } },
      { key: 'EDP_No', label: 'EDP', sortable: true },
      { key: 'Item_Name', label: 'Item', sortable: true },
      { key: 'Category', label: 'Category' },
      { key: 'Unit', label: 'Unit' },
      { key: 'Total_Received', label: 'Total received', align: 'right', sortable: true, render: function (r) { return '<strong class="num">' + fmt(r.Total_Received) + '</strong>'; } },
      { key: 'Invoice_Count', label: 'Invoices', align: 'right' },
      { key: 'First_Received_Date', label: 'First receipt' },
      { key: 'Last_Received_Date', label: 'Last receipt' },
      { key: 'Suppliers', label: 'Suppliers' },
      { key: 'Purchase_Indents', label: 'Purchase indents' },
      {
        key: 'actions', label: '', export: false, render: function (r) {
          return '<button class="btn btn-sm" type="button" data-act="po">' + icon('search') + 'Details</button>';
        }
      }
    ];
    async function load() {
      const box = $('#rptPoTable');
      box.innerHTML = tableLoadingHtml('Building PO-wise report…');
      try {
        const rows = await api('getPOWiseReceivedReport', {
          from: $('#rptPoFrom').value, to: $('#rptPoTo').value,
          poNo: $('#rptPoNo').value.trim(), supplierId: $('#rptPoSupplier').value,
          itemName: $('#rptPoSearch').value.trim()
        });
        const hostEl = box;
        hostEl.innerHTML = '';
        const div = document.createElement('div');
        hostEl.appendChild(div);
        new DataTable(div, {
          columns: cols, rows: rows || [], pageSize: pageSize(),
          initialSortKey: 'PO_No', initialSortDir: 1,
          emptyIcon: 'truck', emptyTitle: 'No PO receipts found', emptyText: 'Adjust the filters or date range.',
          onAction: function (action, row) { if (action === 'po') openPoDetails(row.PO_No); }
        });
        setReportCurrent('PO_Wise_Received', 'PO-wise material received report',
          'PO + EDP aggregation · ' + rows.length + ' row(s)', cols, rows);
      } catch (error) { box.innerHTML = '<div class="modal-note bad">' + esc(error.message) + '</div>'; }
    }
    $('#rptPoApply').addEventListener('click', load);
    ['rptPoFrom', 'rptPoTo', 'rptPoSupplier'].forEach(function (id) { $('#' + id).addEventListener('change', load); });
    $('#rptPoNo').addEventListener('input', debounce(load, 300));
    $('#rptPoSearch').addEventListener('input', debounce(load, 300));
    await load();
  }

  async function reportPi(host) {
    host.innerHTML = '<div class="filter-bar">' +
      '<div class="field"><label>From date</label><input class="input" type="date" id="rptPiFrom"></div>' +
      '<div class="field"><label>To date</label><input class="input" type="date" id="rptPiTo"></div>' +
      '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="rptPiSearch" placeholder="Search PI number, item or EDP"></div>' +
      '<div class="field"><label>&nbsp;</label><button class="btn btn-primary" type="button" id="rptPiApply">' + icon('filter') + 'Apply</button></div>' +
      '</div><div id="rptPiTable"></div>';
    const cols = [
      { key: 'Purchase_Indent_No', label: 'PI number', sortable: true, render: function (r) { return '<strong class="num">' + esc(r.Purchase_Indent_No) + '</strong>'; } },
      { key: 'Purchase_Indent_Date', label: 'Date', sortable: true, sortValue: function (r) { return dateSortValue(r.Purchase_Indent_Date); } },
      { key: 'Item_Count', label: 'Items', align: 'right' },
      { key: 'Received_Lines', label: 'Received lines', align: 'right', exportValue: function (r) { return (r.Items || []).filter(function (i) { return num(i.Received_Qty) > 0; }).length; }, render: function (r) {
          const received = r.Received_Lines !== undefined ? r.Received_Lines : (r.Items || []).filter(function (i) { return num(i.Received_Qty) > 0; }).length;
          return '<span class="num">' + received + '</span> / ' + r.Item_Count;
        } },
      { key: 'Remarks', label: 'Remarks' },
      { key: 'Created_By', label: 'Created by' },
      {
        key: 'actions', label: '', export: false, render: function (r) {
          return '<button class="btn btn-sm" type="button" data-act="view">' + icon('eye') + 'View</button>';
        }
      }
    ];
    async function load() {
      const box = $('#rptPiTable');
      box.innerHTML = tableLoadingHtml('Building purchase indent report…');
      try {
        const rows = await api('getPurchaseIndents', {
          from: $('#rptPiFrom').value, to: $('#rptPiTo').value, search: $('#rptPiSearch').value.trim()
        });
        box.innerHTML = '';
        const div = document.createElement('div');
        box.appendChild(div);
        new DataTable(div, {
          columns: cols, rows: rows || [], pageSize: pageSize(),
          initialSortKey: 'Purchase_Indent_Date', initialSortDir: -1,
          emptyIcon: 'clipboard-list', emptyTitle: 'No purchase indents found', emptyText: 'Adjust the filters or date range.',
          onAction: function (action, row) { if (action === 'view') openPurchaseIndentView(row.Purchase_Indent_ID); }
        });
        setReportCurrent('Purchase_Indent_Report', 'Purchase indent report', rows.length + ' purchase indent(s)', cols, rows);
      } catch (error) { box.innerHTML = '<div class="modal-note bad">' + esc(error.message) + '</div>'; }
    }
    $('#rptPiApply').addEventListener('click', load);
    ['rptPiFrom', 'rptPiTo'].forEach(function (id) { $('#' + id).addEventListener('change', load); });
    $('#rptPiSearch').addEventListener('input', debounce(load, 300));
    await load();
  }

  async function reportReceived(host) {
    host.innerHTML = '<div class="filter-bar">' +
      '<div class="field"><label>From date</label><input class="input" type="date" id="rptMrFrom"></div>' +
      '<div class="field"><label>To date</label><input class="input" type="date" id="rptMrTo"></div>' +
      '<div class="field"><label>Supplier</label><select class="select" id="rptMrSupplier">' + optionHtml([{ value: '', label: 'All suppliers' }].concat(state.suppliers.map(function (s) { return { value: s.Supplier_ID, label: s.Supplier_Name }; })), '') + '</select></div>' +
      '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="rptMrSearch" placeholder="Search PO, invoice, item or EDP"></div>' +
      '<div class="field"><label>&nbsp;</label><button class="btn btn-primary" type="button" id="rptMrApply">' + icon('filter') + 'Apply</button></div>' +
      '</div><div id="rptMrTable"></div>';
    const cols = [
      { key: 'Received_Date', label: 'Date', sortable: true, sortValue: function (r) { return dateSortValue(r.Received_Date); } },
      { key: 'PO_No', label: 'PO number', sortable: true },
      { key: 'Invoice_No', label: 'Invoice', sortable: true },
      { key: 'Supplier_Name', label: 'Supplier' },
      { key: 'EDP_No', label: 'EDP' },
      { key: 'Item_Name', label: 'Item' },
      { key: 'Category', label: 'Category' },
      { key: 'Unit', label: 'Unit' },
      { key: 'Received_Qty', label: 'Received', align: 'right', sortable: true },
      { key: 'Purchase_Indent_No', label: 'PI' },
      { key: 'Created_By', label: 'Recorded by' }
    ];
    async function load() {
      const box = $('#rptMrTable');
      box.innerHTML = tableLoadingHtml('Building material received report…');
      try {
        const rows = await api('getMaterialReceivedHistory', {
          from: $('#rptMrFrom').value, to: $('#rptMrTo').value,
          supplierId: $('#rptMrSupplier').value, search: $('#rptMrSearch').value.trim()
        });
        mountReportTable(box, cols, rows, 'No material receipts found');
        setReportCurrent('Material_Received_Report', 'Material received report',
          $('#rptMrFrom').value || $('#rptMrTo').value ? inputToDisplay($('#rptMrFrom').value || '-') + ' to ' + inputToDisplay($('#rptMrTo').value || '-') : 'All dates',
          cols, rows);
      } catch (error) { box.innerHTML = '<div class="modal-note bad">' + esc(error.message) + '</div>'; }
    }
    $('#rptMrApply').addEventListener('click', load);
    ['rptMrFrom', 'rptMrTo', 'rptMrSupplier'].forEach(function (id) { $('#' + id).addEventListener('change', load); });
    $('#rptMrSearch').addEventListener('input', debounce(load, 300));
    await load();
  }

  async function reportIssue(host) {
    host.innerHTML = '<div class="filter-bar">' +
      '<div class="field"><label>From date</label><input class="input" type="date" id="rptIssueFrom"></div>' +
      '<div class="field"><label>To date</label><input class="input" type="date" id="rptIssueTo"></div>' +
      '<div class="field"><label>Department</label><select class="select" id="rptIssueDept">' + optionHtml([{ value: '', label: 'All departments' }].concat(state.departments.map(function (d) { return { value: d.Department_ID, label: d.Department_Name }; })), '') + '</select></div>' +
      '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="rptIssueSearch" placeholder="Search indent, item or EDP"></div>' +
      '<div class="field"><label>&nbsp;</label><button class="btn btn-primary" type="button" id="rptIssueApply">' + icon('filter') + 'Apply</button></div>' +
      '</div><div id="rptIssueTable"></div>';
    const cols = [
      { key: 'Indent_Issue_Date', label: 'Date', sortable: true, sortValue: function (r) { return dateSortValue(r.Indent_Issue_Date); } },
      { key: 'Indent_No', label: 'Indent', sortable: true },
      { key: 'Department_Name', label: 'Department' },
      { key: 'EDP_No', label: 'EDP' },
      { key: 'Item_Name', label: 'Item' },
      { key: 'Category', label: 'Category' },
      { key: 'Unit', label: 'Unit' },
      { key: 'Issued_Qty', label: 'Issued', align: 'right', sortable: true },
      { key: 'Balance_Qty_After', label: 'Balance after', align: 'right' },
      { key: 'Received_By', label: 'Received by' },
      {
        key: 'actions', label: '', export: false, render: function (r) {
          return '<button class="btn btn-sm" type="button" data-act="view">' + icon('eye') + 'View</button>';
        }
      }
    ];
    async function load() {
      const box = $('#rptIssueTable');
      box.innerHTML = tableLoadingHtml('Building material issue report…');
      try {
        const rows = await api('getMaterialIssueHistory', {
          from: $('#rptIssueFrom').value, to: $('#rptIssueTo').value,
          departmentId: $('#rptIssueDept').value, search: $('#rptIssueSearch').value.trim()
        });
        box.innerHTML = '';
        const div = document.createElement('div');
        box.appendChild(div);
        new DataTable(div, {
          columns: cols, rows: rows || [], pageSize: pageSize(),
          initialSortKey: 'Indent_Issue_Date', initialSortDir: -1,
          emptyIcon: 'package-minus', emptyTitle: 'No issue rows found', emptyText: 'Adjust the filters or date range.',
          onAction: function (action, row) { if (action === 'view') openMaterialIssueView(row.Issue_ID); }
        });
        setReportCurrent('Material_Issue_Report', 'Material issue report', rows.length + ' issue line(s)', cols, rows);
      } catch (error) { box.innerHTML = '<div class="modal-note bad">' + esc(error.message) + '</div>'; }
    }
    $('#rptIssueApply').addEventListener('click', load);
    ['rptIssueFrom', 'rptIssueTo', 'rptIssueDept'].forEach(function (id) { $('#' + id).addEventListener('change', load); });
    $('#rptIssueSearch').addEventListener('input', debounce(load, 300));
    await load();
  }

  async function reportLedger(host) {
    host.innerHTML = '<div class="filter-bar">' +
      '<div class="field" style="min-width:260px"><label>Item</label><div id="rptLedgerItem"></div></div>' +
      '<div class="field"><label>From date</label><input class="input" type="date" id="rptLedgerFrom" value="' + escAttr(dateToInput(monthsAgoInput(11, true))) + '"></div>' +
      '<div class="field"><label>To date</label><input class="input" type="date" id="rptLedgerTo" value="' + escAttr(todayInput()) + '"></div>' +
      '<div class="field"><label>&nbsp;</label><button class="btn btn-primary" type="button" id="rptLedgerApply">' + icon('filter') + 'Load ledger</button></div>' +
      '</div><div id="rptLedgerSummary" class="mb-12"></div><div id="rptLedgerTable">' +
      emptyBlock('history', 'Choose an item', 'Select an item and date range, then load the transaction ledger.') + '</div>';
    const cols = [
      { key: 'Date', label: 'Date', sortable: true },
      { key: 'Type', label: 'Type' },
      { key: 'Reference', label: 'Reference' },
      { key: 'Secondary', label: 'PO / department' },
      { key: 'Party', label: 'Party' },
      { key: 'Received_Qty', label: 'Received', align: 'right' },
      { key: 'Issued_Qty', label: 'Issued', align: 'right' },
      { key: 'Running_Balance', label: 'Balance', align: 'right' }
    ];
    let selectedItem = null;
    const combo = createCombo({
      mount: $('#rptLedgerItem'),
      placeholder: 'Search item by name or EDP',
      options: itemComboOptions({ includeInactive: true }),
      onChange: function (value, raw) { selectedItem = raw || null; }
    });
    async function load() {
      if (!selectedItem) { toast('Choose an item', 'Select the item whose ledger you want to view.', 'warn'); return; }
      const box = $('#rptLedgerTable');
      box.innerHTML = tableLoadingHtml('Building item ledger…');
      $('#rptLedgerSummary').innerHTML = '';
      try {
        const data = await api('getItemTransactionHistory', selectedItem.EDP_No, $('#rptLedgerFrom').value, $('#rptLedgerTo').value);
        $('#rptLedgerSummary').innerHTML = '<div class="kpi-inline">' +
          kpiBox('Opening stock', fmt(data.Opening_Stock)) +
          kpiBox('Opening balance', fmt(data.Opening_Balance)) +
          kpiBox('Closing balance', fmt(data.Closing_Balance)) +
          kpiBox('Unit', esc(data.Unit)) + '</div>';
        mountReportTable(box, cols, data.Rows, 'No transactions for this item in the selected range');
        setReportCurrent('Item_Ledger_' + String(data.EDP_No).replace(/[^A-Za-z0-9]+/g, '_'), 'Item ledger · ' + data.EDP_No,
          data.Item_Name + ' · Opening balance ' + fmt(data.Opening_Balance) + ' · Closing balance ' + fmt(data.Closing_Balance) + ' ' + data.Unit,
          cols, data.Rows);
      } catch (error) { box.innerHTML = '<div class="modal-note bad">' + esc(error.message) + '</div>'; }
    }
    $('#rptLedgerApply').addEventListener('click', load);
    combo.focus();
    state.currentReport = null;
  }

  async function reportStock(host) {
    host.innerHTML = '<div class="filter-bar">' +
      '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="rptStockSearch" placeholder="Search EDP, item or category"></div>' +
      '<div class="field"><label>Category</label><select class="select" id="rptStockCategory">' + optionHtml([{ value: '', label: 'All categories' }].concat(categoryList(state.items)), '') + '</select></div>' +
      '<div class="field"><label>Condition</label><select class="select" id="rptStockCondition">' + optionHtml(conditionOptions(), '') + '</select></div>' +
      '<div class="field"><label>Unit</label><select class="select" id="rptStockUnit">' + optionHtml([{ value: '', label: 'All units' }].concat(uniqueSorted(state.items.map(function (i) { return i.Unit; }))), '') + '</select></div>' +
      '<div class="field"><label>&nbsp;</label><button class="btn btn-primary" type="button" id="rptStockApply">' + icon('filter') + 'Apply</button></div>' +
      '</div><div id="rptStockSummary" class="mb-12"></div><div id="rptStockTable"></div>' +
      '<div class="tiny muted mt-12">Stock is derived from opening stock plus all receipts minus all issues.</div>';
    const cols = [
      { key: 'EDP_No', label: 'EDP', sortable: true, sortValue: function (r) { return Number(String(r.EDP_No).replace(/\D+/g, '')) || r.EDP_No; } },
      { key: 'Item_Name', label: 'Item', sortable: true },
      { key: 'Category', label: 'Category' },
      { key: 'Unit', label: 'Unit' },
      { key: 'Opening_Stock', label: 'Opening', align: 'right' },
      { key: 'Total_Received', label: 'Received', align: 'right' },
      { key: 'Total_Issued', label: 'Issued', align: 'right' },
      { key: 'Available_Stock', label: 'Available', align: 'right', sortable: true },
      { key: 'Alert_Qty', label: 'Alert qty', align: 'right' },
      { key: 'Stock_Condition', label: 'Condition' },
      { key: 'Last_Received_Date', label: 'Last received' },
      { key: 'Last_Issued_Date', label: 'Last issued' }
    ];
    async function load() {
      const box = $('#rptStockTable');
      box.innerHTML = tableLoadingHtml('Building stock balance report…');
      try {
        const data = await api('getStockBalance', {
          search: $('#rptStockSearch').value.trim(), category: $('#rptStockCategory').value,
          condition: $('#rptStockCondition').value, unit: $('#rptStockUnit').value
        });
        const summary = data.summary || { items: 0, sufficient: 0, low: 0, out: 0 };
        $('#rptStockSummary').innerHTML = '<div class="kpi-inline">' +
          kpiBox('Items', fmt(summary.items)) + kpiBox('Sufficient', fmt(summary.sufficient)) +
          kpiBox('Low stock', fmt(summary.low)) + kpiBox('Out of stock', fmt(summary.out)) + '</div>';
        mountReportTable(box, cols, data.rows, 'No stock rows found');
        setReportCurrent('Stock_Balance_Report', 'Stock balance report', summary.items + ' item(s) · Opening + received − issued', cols, data.rows);
      } catch (error) { box.innerHTML = '<div class="modal-note bad">' + esc(error.message) + '</div>'; }
    }
    $('#rptStockApply').addEventListener('click', load);
    ['rptStockCategory', 'rptStockCondition', 'rptStockUnit'].forEach(function (id) { $('#' + id).addEventListener('change', load); });
    $('#rptStockSearch').addEventListener('input', debounce(load, 300));
    await load();
  }

  /* --------------------------------------------------------------------------
   * Stock alerts
   * -------------------------------------------------------------------------- */

  const ALERT_COLUMNS = [
    { key: 'EDP_No', label: 'EDP', sortable: true, render: function (r) { return '<span class="num">' + esc(r.EDP_No) + '</span>'; } },
    {
      key: 'Item_Name', label: 'Item', sortable: true, render: function (r) {
        return '<strong>' + esc(r.Item_Name) + '</strong><div class="tiny muted">' + esc(r.Category || '-') + '</div>';
      }
    },
    {
      key: 'Available_Stock', label: 'Available', align: 'right', sortable: true, render: function (r) {
        return '<strong class="num">' + fmt(r.Available_Stock) + '</strong> <span class="tiny muted">' + esc(r.Unit) + '</span>';
      }
    },
    { key: 'Alert_Qty', label: 'Alert qty', align: 'right', render: function (r) { return '<span class="num">' + fmt(r.Alert_Qty) + '</span>'; } },
    { key: 'Stock_Condition', label: 'Condition', render: function (r) { return conditionBadge(r.Stock_Condition); } },
    {
      key: 'Purchase_Indent_Status', label: 'Purchase indent', render: function (r) {
        if (!r.Has_Purchase_Indent) return '<span class="badge orange">Not raised</span>';
        const chips = (r.Purchase_Indents || []).map(function (p) {
          return '<span class="chip" title="Requested ' + escAttr(fmt(p.Requested_Qty)) + ' · linked received ' + escAttr(fmt(p.Linked_Received_Qty)) + '">' +
            icon('clipboard-list') + esc(p.Purchase_Indent_No) + '</span>';
        }).join('');
        return '<div class="chip-row">' + chips + '</div>';
      }
    },
    {
      key: 'Last_Received_Date', label: 'Last receipt', render: function (r) {
        if (!r.Last_Received_Date) return '<span class="tiny muted">No receipt yet</span>';
        return '<span class="tiny">' + esc(r.Last_Received_Date) + '</span>' +
          (r.Last_PO_No ? '<div class="tiny muted">PO ' + esc(r.Last_PO_No) + (r.Last_Invoice_No ? ' · Inv ' + esc(r.Last_Invoice_No) : '') + '</div>' : '');
      }
    },
    {
      key: 'actions', label: '', export: false, render: function (r) {
        return '<div class="table-actions">' +
          (r.Has_Purchase_Indent ? '<button class="btn btn-sm" type="button" data-act="pis">' + icon('list') + 'PIs</button>' : '') +
          (canWrite() ? '<button class="btn btn-sm" type="button" data-act="indent">' + icon('plus') + (r.Has_Purchase_Indent ? 'Add indent' : 'Raise indent') + '</button>' +
            '<button class="btn btn-sm" type="button" data-act="adjust">' + icon('sliders-horizontal') + 'Adjust</button>' : '') +
        '</div>';
      }
    }
  ];

  async function renderAlerts(params) {
    VIEW.innerHTML = '<div class="page">' +
      '<div class="page-toolbar"><div class="left"><span class="tiny muted">Active low-stock and out-of-stock alerts. Raise one or more purchase indents per alert.</span></div>' +
        '<div class="right"><button class="btn" type="button" id="alertsRefresh">' + icon('refresh-cw') + 'Refresh</button></div></div>' +
      '<div id="alertsKpis" class="kpi-inline mb-12"></div>' +
      '<div class="filter-bar">' +
        '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="alertSearch" placeholder="Search EDP, item or category"></div>' +
        '<div class="field"><label>Condition</label><select class="select" id="alertCondition">' + optionHtml(conditionOptions(), (params || {}).condition || '') + '</select></div>' +
        '<div class="field"><label>Purchase indent</label><select class="select" id="alertPiFilter">' + optionHtml([{ value: '', label: 'All alerts' }, { value: 'false', label: 'PI not raised' }, { value: 'true', label: 'PI raised' }], '') + '</select></div>' +
        '<div class="field"><label>&nbsp;</label><button class="btn btn-primary" type="button" id="alertApply">' + icon('filter') + 'Apply</button></div>' +
      '</div>' +
      '<div id="alertsTable"></div>' +
    '</div>';
    let currentRows = [];
    let table = null;
    function filters() {
      return {
        search: $('#alertSearch').value.trim(),
        condition: $('#alertCondition').value,
        hasPurchaseIndent: $('#alertPiFilter').value
      };
    }
    function renderKpis(counts) {
      counts = counts || {};
      $('#alertsKpis').innerHTML =
        kpiBox('Total alerts', fmt(counts.total)) +
        kpiBox('Low stock', fmt(counts.low)) +
        kpiBox('Out of stock', fmt(counts.out)) +
        kpiBox('PI raised', fmt(counts.withPurchaseIndent)) +
        kpiBox('PI not raised', fmt(counts.withoutPurchaseIndent));
    }
    function renderTable(rows) {
      currentRows = rows || [];
      const host = $('#alertsTable');
      if (!table) {
        host.innerHTML = '';
        const div = document.createElement('div');
        host.appendChild(div);
        table = new DataTable(div, {
          columns: ALERT_COLUMNS, rows: currentRows, pageSize: pageSize(),
          emptyIcon: 'bell-off', emptyTitle: 'No active stock alerts',
          emptyText: 'All items are above their minimum alert quantity.',
          onAction: function (action, row) {
            if (action === 'pis') openAlertPIs(row);
            else if (action === 'indent') raiseIndentFromAlert(row);
            else if (action === 'adjust') openAlertAdjust(row);
          }
        });
      } else {
        table.setRows(currentRows);
      }
    }
    async function load() {
      try {
        const data = await task(api('getStockAlerts', filters()), 'Checking stock alerts…');
        renderKpis(data.counts);
        renderTable(data.rows);
      } catch (error) { showError(error, 'Could not load stock alerts'); }
    }
    $('#alertApply').addEventListener('click', load);
    $('#alertCondition').addEventListener('change', load);
    $('#alertPiFilter').addEventListener('change', load);
    $('#alertSearch').addEventListener('input', debounce(load, 300));
    $('#alertsRefresh').addEventListener('click', load);
    await load();
    void currentRows;
  }

  function openAlertPIs(row) {
    const list = (row.Purchase_Indents || []).map(function (p) {
      return '<div class="panel" style="margin-bottom:10px"><div class="panel-body">' +
        '<div class="flex" style="justify-content:space-between">' +
          '<div><strong class="num">' + esc(p.Purchase_Indent_No) + '</strong><div class="tiny muted">' + esc(p.Purchase_Indent_Date || '') + '</div></div>' +
          '<button class="btn btn-sm" type="button" data-pi="' + escAttr(p.Purchase_Indent_ID) + '">' + icon('eye') + 'View</button>' +
        '</div>' +
        '<div class="kpi-inline mt-12">' + kpiBox('Requested', fmt(p.Requested_Qty)) +
          kpiBox('Linked received', fmt(p.Linked_Received_Qty)) +
          kpiBox('Last receipt', esc(p.Last_Received_Date || '-')) + '</div>' +
        '<div class="tiny muted mt-8">Invoices: ' + (p.Invoices && p.Invoices.length ? esc(p.Invoices.join(', ')) : 'None linked yet') + '</div>' +
      '</div></div>';
    }).join('');
    openModal({
      title: 'Purchase indents for ' + row.EDP_No,
      subtitle: row.Item_Name + ' · available ' + fmt(row.Available_Stock) + ' ' + row.Unit,
      body: list || '<div class="modal-note">No purchase indent linked yet.</div>',
      footer: '<button class="btn" type="button" data-close>Close</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        ref.body.querySelectorAll('[data-pi]').forEach(function (btn) {
          btn.addEventListener('click', function () { openPurchaseIndentView(btn.getAttribute('data-pi')); });
        });
      }
    });
  }

  function raiseIndentFromAlert(row) {
    if (!requireWrite()) return;
    const suggested = Math.max(1, r3(num(row.Alert_Qty) > 0 ? num(row.Alert_Qty) : 1));
    state.pendingPiPrefill = [{ EDP_No: row.EDP_No, Requested_Qty: suggested }];
    if (location.hash === '#/purchase-indents') handleRoute();
    else location.hash = '#/purchase-indents';
  }

  function openAlertAdjust(row) {
    if (!requireWrite()) return;
    openModal({
      title: 'Adjust alert · ' + row.EDP_No,
      subtitle: row.Item_Name + ' · current available ' + fmt(row.Available_Stock) + ' ' + row.Unit,
      body: '<div class="form-grid cols-2">' +
        field('Minimum alert quantity', '<input class="input num" type="number" min="0" step="any" id="alertF_qty" value="' + escAttr(row.Alert_Qty) + '">', 'Low Stock is triggered when available quantity is at or below this value.') +
        field('Alert condition now', '<div class="pad" style="padding-top:8px">' + conditionBadge(row.Stock_Condition) + '</div>') +
      '</div>' +
      '<label class="switch mt-16"><input type="checkbox" id="alertF_enabled"' + (row.Alert_Enabled ? ' checked' : '') + '><span class="switch-track"></span>Low stock alerts enabled</label>',
      footer: '<button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" id="alertSave">Save alert settings</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        $('#alertSave').addEventListener('click', async function () {
          const qty = $('#alertF_qty').value;
          if (!(num(qty) >= 0)) { toast('Invalid quantity', 'Enter a minimum alert quantity of zero or more.', 'warn'); return; }
          const btn = $('#alertSave');
          btn.disabled = true;
          try {
            await task(api('updateStockAlertQuantity', row.EDP_No, qty, $('#alertF_enabled').checked), 'Updating alert…');
            ref.close();
            toast('Alert updated', row.EDP_No + ' alert quantity saved.', 'success');
            await refreshItems();
            updateAlertBadge();
            if (state.route === 'alerts') handleRoute();
          } catch (error) { showError(error, 'Could not update alert'); btn.disabled = false; }
        });
      }
    });
  }

  /* --------------------------------------------------------------------------
   * Settings
   * -------------------------------------------------------------------------- */

  const SETTINGS_TABS = [
    { key: 'profile', label: 'My profile', icon: 'user' },
    { key: 'users', label: 'Users & roles', icon: 'users', admin: true },
    { key: 'general', label: 'General settings', icon: 'settings', admin: true },
    { key: 'database', label: 'Database & backup', icon: 'database', admin: true },
    { key: 'audit', label: 'Audit log', icon: 'scroll-text', admin: true },
    { key: 'about', label: 'About', icon: 'info' }
  ];
  function roleBadge(role) {
    if (role === 'Admin') return '<span class="badge dark">Administrator</span>';
    if (role === 'Store User') return '<span class="badge teal">Store User</span>';
    return '<span class="badge navy">Viewer</span>';
  }
  function rolePermissionList(role) {
    if (role === 'Admin') {
      return ['Full access to every module', 'Manage users, roles and settings', 'Create and edit masters and transactions', 'Backup, repair and audit visibility'];
    }
    if (role === 'Store User') {
      return ['Create purchase indents and receipts', 'Issue materials to departments', 'Raise and adjust stock alerts', 'View dashboards, reports and masters'];
    }
    return ['Read-only dashboards and reports', 'View stock balances and ledgers', 'View alerts and transaction history', 'No create, edit or delete actions'];
  }

  async function renderSettings(params) {
    const version = routeVersion;
    const requested = params && params.tab ? params.tab : 'profile';
    let tab = SETTINGS_TABS.some(function (t) { return t.key === requested; }) ? requested : 'profile';
    const meta = SETTINGS_TABS.filter(function (t) { return t.key === tab; })[0];
    if (meta && meta.admin && !isAdmin()) {
      if (requested !== 'profile') toast('Administrator access required', 'That settings tab is restricted to Administrators.', 'warn');
      tab = 'profile';
    }
    let settingsData = null;
    try {
      settingsData = await api('getSettings');
      if (settingsData && settingsData.settings) state.settings = settingsData.settings;
    } catch (ignored) {}
    if (version !== routeVersion) return;
    const app = settingsData && settingsData.app ? settingsData.app : { name: 'SRM MEDICAL STORE', subtitle: 'Inventory & Stock Management', version: '1.0.0', timeZone: APP_TIME_ZONE };
    const tabs = SETTINGS_TABS.filter(function (t) { return !t.admin || isAdmin(); });
    VIEW.innerHTML = '<div class="page">' +
      '<div class="report-tabs">' + tabs.map(function (t) {
        return '<a class="report-tab' + (t.key === tab ? ' active' : '') + '" href="#/settings?tab=' + t.key + '">' + esc(t.label) + '</a>';
      }).join('') + '</div>' +
      '<div id="settingsBody"></div>' +
    '</div>';
    const host = $('#settingsBody');
    if (tab === 'profile') settingsProfile(host, app);
    else if (tab === 'users') await settingsUsers(host);
    else if (tab === 'general') settingsGeneral(host);
    else if (tab === 'database') settingsDatabase(host);
    else if (tab === 'audit') await settingsAudit(host);
    else settingsAbout(host, app);
  }

  function settingsProfile(host, app) {
    const user = state.user || {};
    const role = user.role || 'Viewer';
    const ini = initials(user.name || user.email || 'SRM');
    const rows = rolePermissionList(role).map(function (line) {
      return '<li class="tiny" style="margin:5px 0">' + esc(line) + '</li>';
    }).join('');
    const settings = currentSettings();
    host.innerHTML =
      '<div class="grid grid-2">' +
        panel('Account', 'Local account used to open this application',
          '<div class="flex" style="gap:16px"><div class="avatar" style="width:52px;height:52px;font-size:16px">' + esc(ini) + '</div>' +
          '<div><strong style="font-size:15px">' + esc(user.name || user.email || '-') + '</strong>' +
          '<div class="tiny muted">' + esc(user.email || '-') + '</div>' +
          '<div class="mt-8">' + roleBadge(role) + '</div></div></div>' +
          '<div class="modal-note mt-16">Sign in with your local email and password. Administrators manage accounts in Settings.</div>') +
        panel('Role & permissions', 'What this role can do',
          '<ul style="margin:2px 0 0 16px">' + rows + '</ul>') +
      '</div>' +
      '<div class="grid grid-2 mt-12">' +
        panel('Preferences', 'Local appearance setting for this browser',
          '<div class="flex" style="justify-content:space-between"><div><strong>Theme</strong><div class="tiny muted">Switch between light and dark display.</div></div>' +
          '<button class="btn" type="button" id="profileThemeBtn">' + icon(document.documentElement.getAttribute('data-theme') === 'dark' ? 'sun' : 'moon') + 'Switch theme</button></div>') +
        panel('Application defaults', 'Company and storage configuration',
          '<div class="kpi-inline">' +
          kpiBox('Company', esc(settings.COMPANY_NAME || app.name)) +
          kpiBox('Rows per page', esc(settings.DEFAULT_PAGE_SIZE || '15')) +
          kpiBox('Version', 'v' + esc(app.version || '1.0.0')) + '</div>' +
          '<div class="tiny muted mt-12">Auto EDP numbering: <strong>' + (settings.AUTO_EDP_ENABLED === 'false' ? 'Off' : 'On') + '</strong>. Low stock notifications: <strong>' + (settings.LOW_STOCK_NOTIFICATIONS === 'false' ? 'Off' : 'On') + '</strong>.</div>') +
      '</div>';
    const themeBtn = $('#profileThemeBtn');
    if (themeBtn) themeBtn.addEventListener('click', function () {
      toggleTheme();
      themeBtn.innerHTML = icon(document.documentElement.getAttribute('data-theme') === 'dark' ? 'sun' : 'moon') + 'Switch theme';
      refreshIcons(themeBtn);
    });
  }

  async function settingsUsers(host) {
    host.innerHTML = '<div class="filter-bar"><div class="left tiny muted">Users sign in with local credentials. Administrators can manage accounts and reset passwords.</div>' +
      '<div class="field"><label>&nbsp;</label><button class="btn btn-primary" type="button" id="addUserBtn">' + icon('user-plus') + 'Add user</button></div></div>' +
      '<div id="settingsUsersTable">' + tableLoadingHtml('Loading users…') + '</div>';
    const cols = [
      { key: 'Name', label: 'Name', sortable: true, render: function (r) { return '<strong>' + esc(r.Name) + '</strong>' + (state.user && state.user.email === r.Email ? ' <span class="badge navy no-dot">You</span>' : ''); } },
      { key: 'Email', label: 'Email', sortable: true },
      { key: 'Role', label: 'Role', sortable: true, render: function (r) { return roleBadge(r.Role); } },
      { key: 'Active', label: 'Status', render: function (r) { return activeBadge(r.Active); } },
      { key: 'Created_At', label: 'Created', render: function (r) { return '<span class="tiny">' + esc(r.Created_At || '-') + '</span>'; } },
      {
        key: 'actions', label: '', export: false, render: function (r) {
          return '<button class="btn btn-sm" type="button" data-act="edit">' + icon('pencil') + 'Edit</button>';
        }
      }
    ];
    try {
      const users = await api('getUsers');
      const box = $('#settingsUsersTable');
      box.innerHTML = '';
      const div = document.createElement('div');
      box.appendChild(div);
      new DataTable(div, {
        columns: cols, rows: users || [], pageSize: pageSize(),
        emptyIcon: 'users', emptyTitle: 'No users yet', emptyText: 'Add the first user to control access.',
        onAction: function (action, row) { if (action === 'edit') openUserModal(row); }
      });
      if (canWrite()) $('#addUserBtn').addEventListener('click', function () { openUserModal(null); });
      else $('#addUserBtn').style.display = 'none';
    } catch (error) {
      $('#settingsUsersTable').innerHTML = '<div class="modal-note bad">' + esc(error.message) + '</div>';
    }
  }

  function openUserModal(existing) {
    if (!requireAdmin()) return;
    const editing = !!existing;
    openModal({
      title: editing ? 'Edit user' : 'Add user',
      subtitle: editing ? 'Update the name, role or active status, or set a new password.' : 'Create a local account. Share the initial password securely with the user.',
      body: '<div class="form-grid cols-2">' +
        field('Full name', '<input class="input" type="text" id="userF_name" value="' + escAttr(editing ? existing.Name : '') + '">') +
        field('Email address', '<input class="input" type="email" id="userF_email" value="' + escAttr(editing ? existing.Email : '') + '"' + (editing ? ' disabled' : '') + ' placeholder="name@hospital.org">') +
        field(editing ? 'New password (optional)' : 'Initial password', '<input class="input" type="password" id="userF_password" autocomplete="new-password">', 'At least 10 characters, including a letter and a number.') +
        field('Role', '<select class="select" id="userF_role">' + optionHtml([{ value: 'Store User', label: 'Store User' }, { value: 'Admin', label: 'Administrator' }, { value: 'Viewer', label: 'Viewer' }], editing ? existing.Role : 'Store User') + '</select>', 'Administrators manage users and settings. Store Users record transactions. Viewers are read-only.') +
        field('Status', '<label class="switch" style="margin-top:8px"><input type="checkbox" id="userF_active"' + (!editing || existing.Active ? ' checked' : '') + '><span class="switch-track"></span>Active account</label>') +
      '</div>' +
      '<div class="modal-note warn mt-12">At least one active Administrator must always remain, and you cannot remove your own Administrator access.</div>',
      footer: '<button class="btn" type="button" data-close>Cancel</button><button class="btn btn-primary" type="button" id="userSave">' + (editing ? 'Save user' : 'Add user') + '</button>',
      onMount: function (ref) {
        ref.footer.querySelector('[data-close]').addEventListener('click', ref.close);
        $('#userSave').addEventListener('click', async function () {
          const payload = {
            name: $('#userF_name').value.trim(),
            email: $('#userF_email').value.trim(),
            password: $('#userF_password').value,
            role: $('#userF_role').value,
            active: $('#userF_active').checked
          };
          if (!payload.name) { toast('Name required', 'Enter the user name.', 'warn'); $('#userF_name').focus(); return; }
          if (!editing && !payload.email) { toast('Email required', 'Enter the account email.', 'warn'); $('#userF_email').focus(); return; }
          if ((!editing || payload.password) && (payload.password.length < 10 || !/[A-Za-z]/.test(payload.password) || !/\d/.test(payload.password))) { toast('Invalid password', 'Use at least 10 characters, including a letter and a number.', 'warn'); $('#userF_password').focus(); return; }
          const btn = $('#userSave');
          btn.disabled = true;
          try {
            if (editing) await task(api('updateUser', existing.User_ID, { name: payload.name, role: payload.role, active: payload.active, password: payload.password }), 'Saving user…');
            else await task(api('addUser', payload), 'Adding user…');
            ref.close();
            if (editing && payload.password && state.user && existing.User_ID === state.user.userId) { location.reload(); return; }
            toast(editing ? 'User updated' : 'User added', payload.email || payload.name, 'success');
            if (state.route === 'settings') handleRoute();
          } catch (error) { showError(error, 'Could not save user'); btn.disabled = false; }
        });
      }
    });
  }

  function settingsGeneral(host) {
    const s = currentSettings();
    function switchRow(key, label, hint) {
      return '<label class="switch mt-12"><input type="checkbox" id="set_' + key + '"' + (s[key] !== 'false' ? ' checked' : '') + '><span class="switch-track"></span>' + esc(label) + '</label>' +
        (hint ? '<div class="field-hint" style="margin:4px 0 0 0">' + esc(hint) + '</div>' : '');
    }
    host.innerHTML = '<div class="grid grid-2">' +
      panel('Identity', 'Used on printed documents and the app shell',
        '<div class="form-grid cols-2">' +
        field('Company name', '<input class="input" type="text" id="set_COMPANY_NAME" value="' + escAttr(s.COMPANY_NAME || 'SRM MEDICAL STORE') + '">') +
        field('Default rows per page', '<input class="input num" type="number" min="5" max="100" step="1" id="set_DEFAULT_PAGE_SIZE" value="' + escAttr(s.DEFAULT_PAGE_SIZE || '15') + '">', 'Applied to tables across the app. Between 5 and 100.') +
        '</div>') +
      panel('Behaviour', 'Numbering, access and notification defaults',
        switchRow('AUTO_EDP_ENABLED', 'Automatic EDP numbering', 'When on, new items receive the next EDP number automatically.') +
        switchRow('LOW_STOCK_NOTIFICATIONS', 'Low stock notification badge', 'Show the active low-stock count in the sidebar.')) +
      '</div>' +
      '<div class="flex mt-16"><button class="btn btn-primary" type="button" id="settingsSave">' + icon('save') + 'Save settings</button>' +
      '<span class="tiny muted">Changes are audited and take effect immediately.</span></div>';
    $('#settingsSave').addEventListener('click', async function () {
      const size = $('#set_DEFAULT_PAGE_SIZE').value;
      if (!(Number(size) >= 5 && Number(size) <= 100)) { toast('Invalid page size', 'Enter a value between 5 and 100.', 'warn'); return; }
      const payload = {
        COMPANY_NAME: $('#set_COMPANY_NAME').value.trim(),
        DEFAULT_PAGE_SIZE: size,
        AUTO_EDP_ENABLED: $('#set_AUTO_EDP_ENABLED').checked ? 'true' : 'false',
        LOW_STOCK_NOTIFICATIONS: $('#set_LOW_STOCK_NOTIFICATIONS').checked ? 'true' : 'false'
      };
      if (!payload.COMPANY_NAME) { toast('Company name required', 'Enter the company display name.', 'warn'); return; }
      const btn = $('#settingsSave');
      btn.disabled = true;
      try {
        await task(api('saveSettings', payload), 'Saving settings…');
        state.settings = Object.assign({}, currentSettings(), payload);
        toast('Settings saved', 'Application settings updated.', 'success');
        handleRoute();
      } catch (error) { showError(error, 'Could not save settings'); btn.disabled = false; }
    });
  }

  function settingsDatabase(host) {
    host.innerHTML = '<div class="grid grid-2">' +
      panel('Database health', 'Verify and rebuild derived stock',
        '<p class="muted" style="font-size:12.5px">Initialize recalculates stock balances and alerts from local transaction history.</p>' +
        '<div class="flex mt-16"><button class="btn" type="button" id="dbInit">' + icon('database') + 'Initialize / verify</button>' +
        '<button class="btn" type="button" id="dbRepair">' + icon('wrench') + 'Rebuild stock & alerts</button></div>') +
      panel('Data quality', 'Check duplicates, orphan rows and negative balances',
        '<p class="muted" style="font-size:12.5px">Scans receipts, issues, purchase indents and computed stock for integrity problems. Run after imports or unusual edits.</p>' +
        '<div class="flex mt-16"><button class="btn" type="button" id="dbQuality">' + icon('shield-check') + 'Run data quality check</button></div>') +
      panel('Database backup', 'Create a local SQLite snapshot',
        '<p class="muted" style="font-size:12.5px">A verified snapshot is saved in the configured local backup directory.</p>' +
        '<div class="flex mt-16"><button class="btn btn-primary" type="button" id="dbBackup">' + icon('download-cloud') + 'Create backup now</button></div>') +
      panel('Scheduled backup', 'Daily while the local server is running',
        field('Local time', '<input class="input" type="time" id="dbBackupTime" value="' + escAttr(currentSettings().BACKUP_TIME || '23:30') + '">') +
        field('Retention in days', '<input class="input" type="number" min="1" max="365" id="dbRetention" value="' + escAttr(currentSettings().BACKUP_RETENTION || '30') + '">', 'Applies to new scheduled backups only. Manual and older backups are preserved.') +
        '<div class="flex mt-16"><button class="btn" type="button" id="dbSchedule">' + icon('calendar-clock') + 'Save schedule</button></div>') +
      '</div>';
    $('#dbInit').addEventListener('click', async function () {
      if (!(await openConfirm({ title: 'Initialize database?', message: 'This rebuilds derived stock from local transactions. Existing data is preserved.', confirmText: 'Initialize' }))) return;
      try {
        const r = await task(api('initializeDatabase'), 'Initializing database…');
        openModal({
          title: 'Database ready',
          body: '<div class="modal-note ok">' + esc(r.message || 'Database is ready.') + '</div>' +
            '<div class="kpi-inline mt-12">' + kpiBox('Items', fmt(r.items)) + kpiBox('Active alerts', fmt(r.alerts)) + '</div>',
          footer: '<button class="btn btn-primary" type="button" data-close>Close</button>',
          onMount: function (ref) { ref.footer.querySelector('[data-close]').addEventListener('click', ref.close); }
        });
        await refreshItems();
        updateAlertBadge();
      } catch (error) { showError(error, 'Initialization failed'); }
    });
    $('#dbRepair').addEventListener('click', async function () {
      if (!(await openConfirm({ title: 'Rebuild derived stock?', message: 'Stock_Balance and active low-stock alerts will be recomputed from all receipts and issues.', note: 'Opening stock, receipts and issues are never modified by this action.', noteType: 'info', confirmText: 'Rebuild now' }))) return;
      try {
        const r = await task(api('repairDatabase'), 'Rebuilding stock and alerts…');
        toast('Rebuild complete', r.message || 'Derived stock and alerts recalculated.', 'success');
        await refreshItems();
        updateAlertBadge();
      } catch (error) { showError(error, 'Rebuild failed'); }
    });
    $('#dbQuality').addEventListener('click', async function () {
      try {
        const r = await task(api('getDataQualityReport'), 'Running data quality check…');
        const issues = r.issues || [];
        const cols = [
          { key: 'severity', label: 'Severity', render: function (row) { return '<span class="badge ' + (row.severity === 'Critical' ? 'red' : row.severity === 'High' ? 'orange' : 'navy') + '">' + esc(row.severity) + '</span>'; } },
          { key: 'type', label: 'Type' },
          { key: 'detail', label: 'Detail' },
          { key: 'record', label: 'Record' }
        ];
        openModal({
          title: 'Data quality check',
          subtitle: 'Checked ' + esc(r.checkedAt || ''),
          size: 'wide',
          body: issues.length ? miniTable(cols, issues) : '<div class="modal-note ok">No data quality issues were found.</div>',
          footer: '<button class="btn" type="button" data-close>Close</button>',
          onMount: function (ref) { ref.footer.querySelector('[data-close]').addEventListener('click', ref.close); }
        });
      } catch (error) { showError(error, 'Data quality check failed'); }
    });
    $('#dbBackup').addEventListener('click', async function () {
      if (!(await openConfirm({ title: 'Create backup now?', message: 'A verified SQLite snapshot will be saved locally.', confirmText: 'Create backup' }))) return;
      try {
        const r = await task(api('backupDatabase'), 'Creating backup…');
        openModal({
          title: 'Backup created',
          body: '<div class="modal-note ok">' + esc(r.name) + '</div>' +
            '<div class="tiny muted mt-12">Folder: ' + esc(r.folder || '-') + '. Created: ' + esc(r.created || '-') + '</div>',
          footer: '<button class="btn" type="button" data-close>Close</button>' + (r.backupId ? '<a class="btn btn-primary" href="/api/backup/download/' + encodeURIComponent(r.backupId) + '">' + icon('download') + 'Download backup</a>' : ''),
          onMount: function (ref) { ref.footer.querySelector('[data-close]').addEventListener('click', ref.close); }
        });
      } catch (error) { showError(error, 'Backup failed'); }
    });
    $('#dbSchedule').addEventListener('click', async function () {
      const time = $('#dbBackupTime').value;
      const retention = $('#dbRetention').value;
      if (!time || !Number.isInteger(Number(retention)) || Number(retention) < 1 || Number(retention) > 365) { toast('Invalid schedule', 'Enter a time and 1 to 365 retention days.', 'warn'); return; }
      try {
        await task(api('saveSettings', { BACKUP_TIME: time, BACKUP_RETENTION: retention }), 'Saving backup schedule…');
        state.settings = Object.assign({}, currentSettings(), { BACKUP_TIME: time, BACKUP_RETENTION: retention });
        toast('Schedule saved', 'Automatic backups run while the server is running if enabled in configuration.', 'success');
      } catch (error) { showError(error, 'Could not schedule backup'); }
    });
  }

  async function settingsAudit(host) {
    host.innerHTML = '<div class="filter-bar">' +
      '<div class="search-box">' + icon('search') + '<input class="input" type="search" id="auditSearch" placeholder="Search user, action or value"></div>' +
      '<div class="field"><label>Module</label><input class="input" type="text" id="auditModule" placeholder="e.g. Database"></div>' +
      '<div class="field"><label>Limit</label><select class="select" id="auditLimit">' + optionHtml([{ value: '100', label: 'Last 100' }, { value: '200', label: 'Last 200' }, { value: '500', label: 'Last 500' }], '200') + '</select></div>' +
      '<div class="field"><label>&nbsp;</label><button class="btn btn-primary" type="button" id="auditApply">' + icon('filter') + 'Apply</button></div>' +
      '</div><div id="auditTable">' + tableLoadingHtml('Loading audit log…') + '</div>';
    const cols = [
      { key: 'Timestamp', label: 'Timestamp', sortable: true, render: function (r) { return '<span class="num tiny">' + esc(r.Timestamp) + '</span>'; } },
      { key: 'User_Email', label: 'User' },
      { key: 'Module', label: 'Module', render: function (r) { return '<span class="badge navy no-dot">' + esc(r.Module) + '</span>'; } },
      { key: 'Action', label: 'Action', render: function (r) { return '<strong class="tiny">' + esc(r.Action) + '</strong>'; } },
      { key: 'Record_ID', label: 'Record', render: function (r) { return '<span class="tiny num">' + esc(r.Record_ID || '-') + '</span>'; } },
      { key: 'New_Value', label: 'New value', render: function (r) { const v = String(r.New_Value || ''); return '<span class="tiny muted">' + esc(v.length > 90 ? v.slice(0, 90) + '…' : v) + '</span>'; } },
      {
        key: 'actions', label: '', export: false, render: function (r) {
          return '<button class="btn btn-sm" type="button" data-act="detail">' + icon('eye') + 'Detail</button>';
        }
      }
    ];
    async function load() {
      const box = $('#auditTable');
      box.innerHTML = tableLoadingHtml('Loading audit log…');
      try {
        const rows = await api('getAuditLogs', {
          search: $('#auditSearch').value.trim(), module: $('#auditModule').value.trim(), limit: $('#auditLimit').value
        });
        box.innerHTML = '';
        const div = document.createElement('div');
        box.appendChild(div);
        new DataTable(div, {
          columns: cols, rows: rows || [], pageSize: pageSize(),
          emptyIcon: 'scroll-text', emptyTitle: 'No audit entries', emptyText: 'Matching actions will appear here.',
          onAction: function (action, row) { if (action === 'detail') openAuditDetail(row); }
        });
      } catch (error) { box.innerHTML = '<div class="modal-note bad">' + esc(error.message) + '</div>'; }
    }
    $('#auditApply').addEventListener('click', load);
    $('#auditLimit').addEventListener('change', load);
    $('#auditSearch').addEventListener('input', debounce(load, 300));
    $('#auditModule').addEventListener('input', debounce(load, 300));
    await load();
  }

  function prettyJson(value) {
    if (value === null || value === undefined || value === '') return '-';
    try { return JSON.stringify(JSON.parse(value), null, 2); } catch (ignored) { return String(value); }
  }
  function openAuditDetail(row) {
    openModal({
      title: 'Audit detail',
      subtitle: row.Action + ' in ' + row.Module,
      size: 'wide',
      body: '<div class="kpi-inline mb-12">' + kpiBox('User', esc(row.User_Email)) + kpiBox('Record', esc(row.Record_ID || '-')) + kpiBox('Timestamp', esc(row.Timestamp)) + '</div>' +
        '<div class="form-grid cols-2"><div><div class="field-hint">Old value</div><pre class="tiny code-block">' + esc(prettyJson(row.Old_Value)) + '</pre></div>' +
        '<div><div class="field-hint">New value</div><pre class="tiny code-block">' + esc(prettyJson(row.New_Value)) + '</pre></div></div>',
      footer: '<button class="btn" type="button" data-close>Close</button>',
      onMount: function (ref) { ref.footer.querySelector('[data-close]').addEventListener('click', ref.close); }
    });
  }

  function settingsAbout(host, app) {
    host.innerHTML = '<div class="grid grid-2">' +
      panel('Application', app.subtitle || '',
        '<div class="kpi-inline">' + kpiBox('Name', esc(app.name || 'SRM MEDICAL STORE')) +
        kpiBox('Version', 'v' + esc(app.version || '1.0.0')) +
        kpiBox('Backend', 'Node.js / SQLite') + '</div>' +
        '<p class="muted mt-16" style="font-size:12.5px;line-height:1.7">A complete inventory and stock management system for a hospital medical store. Stock is transaction-derived: opening stock plus receipts minus issues. Low-stock alerts can carry multiple purchase indents.</p>') +
      panel('Modules', 'Navigation and purpose',
        '<div class="tiny" style="line-height:1.9">' +
        '<strong>Dashboard</strong> — live inventory status, quick actions and recent activity<br>' +
        '<strong>Item Master</strong> — EDP items, units, opening stock and alert thresholds<br>' +
        '<strong>Purchase Indent</strong> — replenishment requests with factual receipt links<br>' +
        '<strong>Material Received</strong> — supplier invoices and PO-wise receipts<br>' +
        '<strong>Material Issue</strong> — issues to departments with live validation<br>' +
        '<strong>Stock Balance</strong> — computed available stock by EDP<br>' +
        '<strong>Departments / Suppliers</strong> — master records<br>' +
        '<strong>Reports</strong> — department, PO, indent, transaction and stock reports<br>' +
        '<strong>Stock Alerts</strong> — low stock, out of stock and purchase indent reminders<br>' +
        '<strong>Settings</strong> — users, roles, configuration, backup and audit</div>') +
      '</div>' +
      panel('Integrity rules', 'How the system protects your data',
        '<ul class="tiny" style="margin:2px 0 0 16px;line-height:1.9">' +
        '<li>Quantities aggregate only within the same item and unit — never across different items.</li>' +
        '<li>PO-wise received quantities key on PO Number + EDP Number.</li>' +
        '<li>Submission logs make transient retries idempotent.</li>' +
        '<li>Duplicate supplier invoices are rejected.</li>' +
        '<li>Stock issues are checked against the current balance when saved. Changes are audited.</li>' +
        '<li>Stock_Balance is derived and can be rebuilt at any time.</li>' +
        '</ul>');
  }

  /* --------------------------------------------------------------------------
   * Routes and boot
   * -------------------------------------------------------------------------- */

  const ROUTES = {
    dashboard: renderDashboard,
    items: renderItems,
    'purchase-indents': renderPurchaseIndents,
    'material-received': renderMaterialReceived,
    'material-issue': renderMaterialIssue,
    'stock-balance': renderStockBalance,
    departments: renderDepartments,
    suppliers: renderSuppliers,
    reports: renderReports,
    alerts: renderAlerts,
    settings: renderSettings
  };

  init();

})();
