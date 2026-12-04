'use strict';
const express = require('express');
const { all, get, run, now } = require('./db');
const { roleLabel, approverRoleForLevel, canApproveEntity } = require('./auth');

/* ------------------------------------------------------------------ */
/* small formatting helpers                                            */
/* ------------------------------------------------------------------ */
function esc(v) {
  if (v === null || v === undefined) return '';
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
const money = (n) => `${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ETB`;
const num = (n) => Number(n || 0).toLocaleString('en-US');
function dt(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
function dOnly(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return esc(iso);
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}
function today() {
  return new Date().toISOString().slice(0, 10);
}
const titleCase = (s) => String(s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const statusLabel = (s) => String(s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const BADGE_TONE = {
  approved: 'ok', completed: 'ok', released: 'ok', settled: 'ok', verified: 'ok', active: 'ok',
  available: 'ok', closed: 'ok', reconciled: 'ok', passed: 'ok',
  pending: 'warn', pending_approval: 'warn', awaiting_qc: 'warn', registered: 'warn',
  awaiting_review: 'warn', returned: 'warn', queued: 'warn', completion_submitted: 'info',
  collected: 'ok', accepted: 'ok', archived: 'muted', sent: 'ok', failed: 'bad',
  assessed: 'warn', submitted: 'info', insurer_response: 'info', in_progress: 'info',
  assigned: 'info', received: 'info', open: 'info', requested: 'warn',
  rejected: 'bad', cancelled: 'bad', failed: 'bad', locked: 'bad', suspended: 'bad',
  negative: 'bad', critical: 'bad', high: 'bad', normal: 'muted', low: 'muted', issued: 'ok',
  draft: 'muted', closed_short: 'muted',
};
function badge(value, extra = '') {
  const v = String(value || '');
  const tone = BADGE_TONE[v] || 'muted';
  return `<span class="badge badge-${tone} ${extra}">${esc(statusLabel(v))}</span>`;
}

/* ------------------------------------------------------------------ */
/* layout                                                              */
/* ------------------------------------------------------------------ */
const NAV = [
  { section: 'Overview', items: [
    { href: '/', label: 'Dashboard', icon: '▤', key: 'dashboard', roles: ['mechanical', 'body_paint', 'upholstery', 'electrical', 'inspection_control', 'garage_records', 'insurance_officer'] },
  ] },
  { section: 'Garage', items: [
    { href: '/garage/unit', label: 'My Work Orders', icon: '◈', key: 'garage-unit', roles: ['mechanical', 'body_paint', 'upholstery', 'electrical'] },
    { href: '/garage', label: 'Job Cards', icon: '⚙', key: 'garage', roles: ['inspection_control', 'garage_records'] },
    { href: '/garage/new', label: 'New Job Card', icon: '＋', key: 'garage-new', roles: ['garage_records', 'inspection_control'] },
    { href: '/garage/flow', label: 'Inspection & Control', icon: '☑', key: 'garage-flow', roles: ['inspection_control'] },
    { href: '/garage/flow', label: 'Release & Collection', icon: '☑', key: 'garage-release', roles: ['garage_records'] },
    { href: '/garage/parts', label: 'Parts Requests', icon: '⛭', key: 'parts', roles: ['mechanical', 'body_paint', 'upholstery', 'electrical', 'garage_records'] },
    { href: '/garage/history', label: 'Vehicle History', icon: '↺', key: 'garage-history', roles: ['inspection_control', 'garage_records'] },
    { href: '/garage/sms', label: 'SMS Outbox', icon: '✉', key: 'garage-sms', roles: ['inspection_control', 'garage_records'] },
  ] },
  { section: 'Insurance', items: [
    { href: '/claims', label: 'Claims Register', icon: '☂', key: 'claims', roles: ['insurance_officer'] },
    { href: '/claims/new', label: 'Register Claim', icon: '＋', key: 'claims-new', roles: ['insurance_officer'] },
    { href: '/accident-forms', label: 'Accident Forms', icon: '▤', key: 'accident-forms', roles: ['insurance_officer'] },
    { href: '/insurers', label: 'Insurance Companies', icon: '⌂', key: 'insurers', roles: ['insurance_officer'] },
  ] },
  { section: 'Administration', items: [
    { href: '/admin/users', label: 'User Accounts', icon: '⚇', key: 'users', roles: ['garage_records'] },
    { href: '/admin/audit', label: 'Audit Log', icon: '▤', key: 'audit', roles: ['garage_records'] },
    { href: '/admin/backups', label: 'Backups', icon: '⛁', key: 'backups', roles: ['garage_records'] },
  ] },
];

function langSwitch(req, { light = false } = {}) {
  const active = req.lang === 'am' ? 'am' : 'en';
  const next = encodeURIComponent(req.originalUrl || '/');
  return `<div class="lang-switch${light ? ' lang-switch-light' : ''}" role="group" aria-label="Language / ቋንቋ">
    <a href="/lang/en?next=${next}" class="${active === 'en' ? 'is-active' : ''}" hreflang="en" lang="en">EN</a>
    <a href="/lang/am?next=${next}" class="${active === 'am' ? 'is-active' : ''}" hreflang="am" lang="am">አማ</a>
  </div>`;
}

function smsToast(message) {
  if (!message) return '';
  const simulated = message.provider === 'simulation';
  return `<div class="sms-toast" data-sms-toast role="status" aria-live="polite">
    <div class="sms-toast-avatar">✉</div>
    <div class="sms-toast-body">
      <div class="sms-toast-head"><strong>SMS sent</strong>
        <span class="sms-toast-pill">${simulated ? 'Simulated' : 'Delivered'}</span></div>
      <div class="sms-toast-to">To ${esc(message.phone)}${message.recipient_name ? ' · ' + esc(message.recipient_name) : ''}</div>
      <p class="sms-toast-text">${esc(message.message)}</p>
      <div class="sms-toast-foot">${esc(message.vehicle_plate || '')}${message.sent_at ? ' · ' + dt(message.sent_at) : ''}${simulated ? ' · built-in simulator' : ''}</div>
    </div>
    <button type="button" class="sms-toast-close" data-sms-close aria-label="Dismiss notification">×</button>
  </div>
  <script>
    (function () {
      var toast = document.querySelector('[data-sms-toast]');
      if (!toast) return;
      var close = toast.querySelector('[data-sms-close]');
      function hide() { toast.classList.add('is-hidden'); }
      if (close) close.addEventListener('click', hide);
      setTimeout(hide, 15000);
    })();
  </script>`;
}

function layout(req, { title, active, body, subtitle = '', wide = false, smsPop = '' }) {
  const user = req.user;
  const lang = req.lang === 'am' ? 'am' : 'en';
  const flash = req.flash;
  const nav = NAV.map((group) => {
    const items = group.items.filter((i) => !i.roles || i.roles.includes(user?.role));
    if (!items.length) return '';
    return `<div class="nav-section"><div class="nav-heading">${esc(group.section)}</div>${items
      .map(
        (i) =>
          `<a class="nav-link ${active === i.key ? 'is-active' : ''}" href="${i.href}"><span class="nav-icon">${i.icon}</span>${esc(i.label)}</a>`
      )
      .join('')}</div>`;
  }).join('');
  return `<!doctype html>
<html lang="${lang}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · EPF Logistics</title>
<link rel="icon" type="image/png" href="/assets/logo.png">
<link rel="stylesheet" href="/styles.css?v=5">
</head><body>
<div class="app">
  <aside class="sidebar">
    <div class="brand">
      <img class="brand-logo" src="/assets/logo.png" alt="Ethiopia Federal Police emblem">
      <div><div class="brand-title">Federal Police</div><div class="brand-sub">Garage &amp; Insurance</div></div>
    </div>
    <nav>${nav}</nav>
    <div class="sidebar-footer">
      <a class="nav-link" href="/profile"><span class="nav-icon">⚿</span>My Profile</a>
      <form method="post" action="/logout">${req.csrfField ? req.csrfField() : ''}<button class="nav-link as-button" type="submit"><span class="nav-icon">↩</span>Sign out</button></form>
      <div class="build">v2.0 · Garage &amp; Insurance</div>
    </div>
  </aside>
  <main class="main">
    <header class="topbar">
      <div>
        <div class="crumb">Ethiopia Federal Police Commission · Garage &amp; Insurance Management System</div>
        <h1>${esc(title)}</h1>
        ${subtitle ? `<p class="subtitle">${subtitle}</p>` : ''}
      </div>
      <div class="topbar-tools">
        ${langSwitch(req)}
        <div class="user-chip">
          <div class="avatar">${esc((user?.full_name || '?').slice(0, 1))}</div>
          <div class="user-meta">
            <strong>${esc(user?.full_name || '')}</strong>
            <span>${esc(roleLabel(user?.role))}</span>
          </div>
        </div>
      </div>
    </header>
    ${flash ? `<div class="flash flash-${esc(flash.type || 'info')}">${esc(flash.message)}</div>` : ''}
    ${smsPop}
    <div class="content ${wide ? 'wide' : ''}">${body}</div>
  </main>
</div>
</body></html>`;
}

/* ------------------------------------------------------------------ */
/* form building blocks                                                */
/* ------------------------------------------------------------------ */
function field(label, name, { value = '', type = 'text', required = false, placeholder = '', hint = '', step = '', min = '', readonly = false } = {}) {
  return `<label class="field"><span>${esc(label)}${required ? ' <em>*</em>' : ''}</span>
    <input type="${type}" name="${esc(name)}" value="${esc(value)}" ${required ? 'required' : ''} ${placeholder ? `placeholder="${esc(placeholder)}"` : ''} ${step ? `step="${step}"` : ''} ${min !== '' ? `min="${esc(min)}"` : ''} ${readonly ? 'readonly' : ''}>
    ${hint ? `<small>${esc(hint)}</small>` : ''}</label>`;
}
function textarea(label, name, { value = '', required = false, rows = 3, placeholder = '' } = {}) {
  return `<label class="field"><span>${esc(label)}${required ? ' <em>*</em>' : ''}</span>
    <textarea name="${esc(name)}" rows="${rows}" ${required ? 'required' : ''} ${placeholder ? `placeholder="${esc(placeholder)}"` : ''}>${esc(value)}</textarea></label>`;
}
function select(label, name, options, { value = '', required = false, hint = '', placeholder = '' } = {}) {
  const opts = options
    .map((o) => {
      const v = typeof o === 'object' ? o.value : o;
      const l = typeof o === 'object' ? o.label : o;
      return `<option value="${esc(v)}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`;
    })
    .join('');
  return `<label class="field"><span>${esc(label)}${required ? ' <em>*</em>' : ''}</span>
    <select name="${esc(name)}" ${required ? 'required' : ''}>${placeholder ? `<option value="">${esc(placeholder)}</option>` : ''}${opts}</select>
    ${hint ? `<small>${esc(hint)}</small>` : ''}</label>`;
}
function submit(label, tone = 'primary', extra = '') {
  return `<button class="btn btn-${tone}" type="submit" ${extra}>${esc(label)}</button>`;
}
function csrfInput(req) {
  return `<input type="hidden" name="_csrf" value="${esc(req.csrf || '')}">`;
}
function postBtn(req, action, label, tone = 'secondary', confirm = '', extraFields = '') {
  return `<form method="post" action="${action}" class="inline" ${confirm ? `onsubmit="return confirm('${esc(confirm)}')"` : ''}>
    ${csrfInput(req)}${extraFields}<button class="btn btn-${tone} btn-sm" type="submit">${esc(label)}</button></form>`;
}
function kpi(label, value, foot = '', tone = '') {
  return `<div class="kpi ${tone}"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${value}</div>${foot ? `<div class="kpi-foot">${foot}</div>` : ''}</div>`;
}
function emptyState(title, text, action = '') {
  return `<div class="empty"><div class="empty-icon">⌾</div><h3>${esc(title)}</h3><p>${esc(text)}</p>${action}</div>`;
}
function timeline(rows, { actorField = 'actor_id', actionField = 'action', noteField = 'comment', atField = 'created_at', stageField = 'stage' } = {}) {
  if (!rows.length) return '<p class="muted small">No history recorded yet.</p>';
  return `<ol class="timeline">${rows
    .map(
      (r) => `<li><div class="tl-dot"></div><div class="tl-body">
      <div class="tl-head"><strong>${esc(statusLabel(r[actionField] || ''))}</strong>
      ${r[stageField] ? `<span class="tl-stage">${esc(statusLabel(r[stageField]))}</span>` : ''}
      <span class="tl-time">${dt(r[atField])}</span></div>
      <div class="tl-meta">${esc(r.actor_name || 'System')}${r[noteField] ? ' · ' + esc(r[noteField]) : ''}</div>
      </div></li>`
    )
    .join('')}</ol>`;
}

/* ------------------------------------------------------------------ */
/* mount helpers                                                       */
/* ------------------------------------------------------------------ */
function page(router, path, handler) {
  router.get(path, handler);
}

/* ------------------------------------------------------------------ */
/* approval chain panel                                                */
/* ------------------------------------------------------------------ */
function approvalPanel(req, { type, id, rows, departmentId }) {
  if (!rows.length) return '<p class="muted small">No approval chain (record below the approval threshold).</p>';
  const levelName = (l) => (l === 1 ? 'Department Head' : l === 2 ? 'Deputy Department Head' : l === 3 ? 'Logistics Department Head' : 'Automatic');
  return `<div class="approval-chain">${rows
    .map((r) => {
      const actionable = r.status === 'pending' && canApproveEntity(req.user, departmentId, r.level);
      const tone = r.status === 'approved' ? 'done' : r.status === 'rejected' ? 'rejected' : actionable ? 'current' : 'wait';
      return `<div class="ac-step ${tone}">
        <div class="ac-marker">${r.status === 'approved' ? '✓' : r.status === 'rejected' ? '✕' : r.level}</div>
        <div class="ac-body">
          <div class="ac-head"><strong>Level ${r.level} · ${levelName(r.level)}</strong>${badge(r.status)}</div>
          <div class="ac-meta">${r.actor_name ? esc(r.actor_name) : 'Awaiting decision'}${r.acted_at ? ' · ' + dt(r.acted_at) : ''}${r.comment ? ' · ' + esc(r.comment) : ''}</div>
          ${actionable ? `<form method="post" action="/approvals/${type}/${id}" class="ac-form">${csrfInput(req)}
            <input name="comment" placeholder="Optional decision comment">
            <button class="btn btn-primary btn-sm" name="decision" value="approve">Approve</button>
            <button class="btn btn-danger btn-sm" name="decision" value="reject">Reject</button></form>` : ''}
        </div></div>`;
    })
    .join('')}</div>`;
}

module.exports = {
  esc, money, num, dt, dOnly, today, titleCase, statusLabel, badge,
  layout, langSwitch, field, textarea, select, submit, csrfInput, postBtn, kpi, emptyState, timeline, smsToast,
  page, NAV, approvalPanel,
};
