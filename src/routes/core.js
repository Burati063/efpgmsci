'use strict';
const express = require('express');
const { all, get, run, now } = require('../db');
const {
  ROLES, roleLabel, verifyPassword, hashPassword, createSession, deleteSession,
  userSessions, isRepairUnit, isInspection, isRecords, isInsurance, permissions,
} = require('../auth');
const { audit, settings } = require('../workflow');
const ui = require('../ui');
const i18n = require('../i18n');
const flow = require('../flow');

module.exports = function coreRoutes({ notify }) {
  const r = express.Router();

  /* ---------------------------------------------------------------- */
  /* sign in / out                                                    */
  /* ---------------------------------------------------------------- */
  const authShell = (req, body, { title, subtitle = '', error = '', notice = '' }) => `<!doctype html>
<html lang="${req.lang === 'am' ? 'am' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${ui.esc(title)} · EPF Logistics</title>
<link rel="icon" type="image/png" href="/assets/logo.png">
<link rel="stylesheet" href="/styles.css?v=4"></head>
<body class="auth-body">
<div class="auth-backdrop" aria-hidden="true"></div>
<div class="auth-top">
  ${ui.langSwitch(req, { light: true })}
</div>
<main class="auth-stage">
  <section class="auth-card">
    <img class="auth-logo" src="/assets/logo.png" alt="Ethiopia Federal Police emblem">
    <div class="auth-eyebrow">Ethiopia Federal Police</div>
    <h1 class="auth-title">Garage and Insurance Claim Management System</h1>
    ${subtitle ? `<p class="muted">${ui.esc(subtitle)}</p>` : ''}
    ${error ? `<div class="flash flash-bad">${ui.esc(error)}</div>` : ''}
    ${notice ? `<div class="flash flash-ok">${ui.esc(notice)}</div>` : ''}
    ${body}
  </section>
</main>
<footer class="auth-footer">Restricted official system · authorized personnel only</footer>
<script>
(function () {
  document.querySelectorAll('[data-pw-toggle]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var input = document.getElementById(btn.getAttribute('data-pw-toggle'));
      if (!input) return;
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.classList.toggle('is-on', show);
      btn.setAttribute('aria-pressed', show ? 'true' : 'false');
      var label = show ? btn.dataset.labelHide : btn.dataset.labelShow;
      if (label) btn.setAttribute('aria-label', label);
      input.focus();
    });
  });
})();
</script>
</body></html>`;

  const loginForm = (username = '') => `
    <form method="post" action="/login" class="stack">
      <label class="field"><span>Username</span><input name="username" value="${ui.esc(username)}" required autofocus autocomplete="username" placeholder="e.g. garage.mechanical"></label>
      <label class="field"><span>Password</span>
        <span class="pw-wrap">
          <input type="password" name="password" id="login-password" required autocomplete="current-password" placeholder="••••••••">
          <button type="button" class="pw-toggle" data-pw-toggle="login-password" aria-label="Show password"
            data-label-show="Show password" data-label-hide="Hide password" aria-pressed="false" title="Show password">
            <svg class="eye-open" viewBox="0 0 24 24" aria-hidden="true"><path d="M1.5 12S5.6 5.5 12 5.5 22.5 12 22.5 12 18.4 18.5 12 18.5 1.5 12 1.5 12Z"/><circle cx="12" cy="12" r="3.2"/></svg>
            <svg class="eye-off" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 2l20 20M9.9 5.9A9.8 9.8 0 0 1 12 5.5c6.4 0 10.5 6.5 10.5 6.5a17 17 0 0 1-3.2 3.9M6.2 7.7A16.6 16.6 0 0 0 1.5 12S5.6 18.5 12 18.5a9.7 9.7 0 0 0 3.6-.7"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>
          </button>
        </span>
      </label>
      <button class="btn btn-primary btn-block" type="submit">Sign in</button>
    </form>`;

  r.get('/lang/:code', (req, res) => {
    const code = req.params.code === 'am' ? 'am' : 'en';
    res.cookie(i18n.COOKIE, code, { maxAge: 365 * 24 * 3600 * 1000, sameSite: 'lax', path: '/' });
    const next = String(req.query.next || '');
    res.redirect(next.startsWith('/') && !next.startsWith('//') ? next : '/');
  });
  r.get('/lang', (req, res) => res.redirect('/'));

  r.get('/login', (req, res) => {
    if (req.user) return res.redirect('/');
    res.send(
      authShell(
        req,
        `${loginForm()}
        <div class="auth-links"><a href="/forgot-password">Forgot password?</a><span>·</span><span class="muted small">5 failed attempts lock the account for 15 minutes</span></div>`,
        { title: 'Sign in', subtitle: 'Use the account issued by the Garage Records office.' }
      )
    );
  });

  r.post('/login', (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    const fail = (msg) =>
      res.status(401).send(
        authShell(
          req,
          `${loginForm(username)}
          <div class="auth-links"><a href="/forgot-password">Forgot password?</a></div>`,
          { title: 'Sign in', error: msg }
        )
      );
    const user = get('SELECT * FROM users WHERE username=?', username);
    if (!user) {
      audit(null, 'login_failed', 'auth', 'user', null, `Unknown username: ${username}`, req.ipAddress);
      return fail('Invalid username or password.');
    }
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      audit(user, 'login_locked', 'auth', 'user', user.id, 'Sign-in attempt on locked account', req.ipAddress);
      return fail('This account is temporarily locked. Try again later or contact Garage Records.');
    }
    if (!user.active) return fail('This account is suspended. Contact Garage Records.');
    if (!verifyPassword(password, user.password_hash)) {
      const attempts = Number(user.failed_attempts || 0) + 1;
      const lockedUntil = attempts >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
      run('UPDATE users SET failed_attempts=?, locked_until=? WHERE id=?', attempts, lockedUntil, user.id);
      audit(user, 'login_failed', 'auth', 'user', user.id, `Failed attempt ${attempts} of 5`, req.ipAddress);
      return fail(
        attempts >= 5
          ? 'Five failed attempts. The account is locked for 15 minutes.'
          : `Invalid username or password. ${5 - attempts} attempt(s) remaining.`
      );
    }
    run('UPDATE users SET failed_attempts=0, locked_until=NULL, last_login_at=? WHERE id=?', now(), user.id);
    deleteSession(req.sessionToken);
    const hours = Number(settings().session_hours || 12);
    const token = createSession(user.id, hours);
    res.cookie('epf_session', token, { httpOnly: true, sameSite: 'lax', maxAge: hours * 3600 * 1000 });
    audit(user, 'login', 'auth', 'user', user.id, 'Successful sign-in', req.ipAddress);
    if (user.must_change_password) return notify(res, '/profile', 'Your account uses a temporary password. Set a new password now.', 'warn');
    notify(res, '/', `Welcome, ${user.full_name}.`);
  });

  r.post('/logout', (req, res) => {
    if (req.user) audit(req.user, 'logout', 'auth', 'user', req.user.id, 'Signed out', req.ipAddress);
    deleteSession(req.sessionToken);
    res.clearCookie('epf_session');
    res.redirect('/login');
  });

  r.get('/forgot-password', (req, res) => {
    res.send(
      authShell(
        req,
        `<form method="post" action="/forgot-password" class="stack">
          <label class="field"><span>Username</span><input name="username" required autofocus placeholder="Your login username"></label>
          <button class="btn btn-primary btn-block" type="submit">Request password reset</button>
        </form>
        <p class="small muted">Garage Records will issue a temporary password. The response is identical whether or not the username exists.</p>
        <div class="auth-links"><a href="/login">Back to sign in</a></div>`,
        { title: 'Forgot password', subtitle: 'Request a password reset from Garage Records.' }
      )
    );
  });

  r.post('/forgot-password', (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const user = get('SELECT * FROM users WHERE username=? AND active=1', username);
    if (user) {
      const pending = get("SELECT id FROM password_resets WHERE user_id=? AND status='pending'", user.id);
      if (!pending) run("INSERT INTO password_resets (user_id,status,requested_at) VALUES (?,?,?)", user.id, 'pending', now());
      audit(user, 'password_reset_requested', 'auth', 'user', user.id, 'Self-service reset requested', req.ipAddress);
    } else {
      audit(null, 'password_reset_requested', 'auth', 'user', null, `Unknown username: ${username}`, req.ipAddress);
    }
    res.send(
      authShell(
        req,
        `<div class="flash flash-ok">If the username exists, Garage Records has been notified and will issue a temporary password.</div>
         <p class="small muted">Sign in with the temporary password, then set your own password from My Profile.</p>
         <a class="btn btn-primary btn-block" href="/login">Return to sign in</a>`,
        { title: 'Request received' }
      )
    );
  });

  /* ---------------------------------------------------------------- */
  /* role-specific dashboard                                           */
  /* ---------------------------------------------------------------- */
  const kpiRow = (items) => `<div class="kpi-row">${items.join('')}</div>`;
  const count = (sql, ...p) => get(sql, ...p).n;

  function unitDashboard(req, res) {
    const unit = flow.unitFor(req.user);
    const items = flow.unitWorkOrders(req.user, unit.key);
    const reports = flow.unitReports(req.user, unit.key);
    const summary = flow.unitSummary(req.user, unit.key);
    const body = `
    ${kpiRow([
      ui.kpi('Pending acceptance', ui.num(summary.pending), 'Work orders waiting for this unit', summary.pending ? 'accent' : ''),
      ui.kpi('In progress', ui.num(summary.in_progress), 'Work orders this unit accepted'),
      ui.kpi('Awaiting control review', ui.num(summary.submitted), 'Completion reports at Inspection & Control'),
      ui.kpi('Returned for rework', ui.num(summary.returned), 'Additional work requested', summary.returned ? 'gold' : ''),
    ])}
    <section class="card">
      <div class="card-head"><h2>${ui.esc(unit.label)} work orders</h2><a class="link" href="/garage/unit">Open the unit queue →</a></div>
      ${items.length ? `<table class="data stack"><thead><tr><th>Job card</th><th>Vehicle</th><th>Priority</th><th>Status</th><th>Next action</th></tr></thead><tbody>
        ${items.slice(0, 8).map((d) => `<tr onclick="location.href='/garage/${d.job_card_id}'" class="clickable">
          <td data-label="Job card"><strong>${ui.esc(d.job_no)}</strong></td>
          <td data-label="Vehicle">${ui.esc(d.vehicle_plate)}<div class="tiny muted">${ui.esc(d.vehicle_model || '')}</div></td>
          <td data-label="Priority">${ui.badge(d.priority)}</td>
          <td data-label="Status">${ui.badge(d.status)}</td>
          <td class="tiny" data-label="Next action">${d.status === 'completion_submitted' ? 'Awaiting control review' : d.status === 'approved' ? 'Completion accepted' : d.status === 'pending' ? 'Accept work order' : d.status === 'returned' ? 'Rework and resubmit' : 'Work in progress'}</td></tr>`).join('')}
      </tbody></table>` : ui.emptyState('No work orders for this unit', 'The Garage Records office issues work orders after a job card is registered.')}
    </section>
    <div class="grid-2">
      <section class="card">
        <div class="card-head"><h2>My completion reports</h2><span class="muted small">Only this unit</span></div>
        ${reports.length ? `<table class="data compact"><thead><tr><th>Job card</th><th>Work</th><th>Status</th></tr></thead><tbody>
          ${reports.map((r) => `<tr><td><a href="/garage/${r.job_card_id}">${ui.esc(r.job_no)}</a></td><td class="truncate">${ui.esc(r.work_performed)}</td><td>${ui.badge(r.status)}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">No completion report submitted yet.</p>'}
      </section>
      <section class="card">
        <div class="card-head"><h2>Recent work orders</h2></div>
        <p class="muted small">This account only sees the work orders, reports and job cards of ${ui.esc(unit.label)}. Parts requests raised by this unit are listed under Parts Requests.</p>
        <a class="btn btn-secondary" href="/garage/parts">Open parts requests</a>
      </section>
    </div>`;
    res.send(ui.layout(req, { title: 'Mechanical Unit Dashboard'.replace('Mechanical Unit', unit.label), active: 'dashboard', body, subtitle: `${req.user.full_name} · ${ui.esc(unit.label)}`, wide: true }));
  }

  function inspectionDashboard(req, res) {
    const rows = flow.queue(req.user);
    const summary = flow.counts();
    const body = `
    ${kpiRow([
      ui.kpi('Awaiting review', ui.num(summary.awaitingReview), 'Completion reports to check', summary.awaitingReview ? 'accent' : ''),
      ui.kpi('Final inspection', ui.num(summary.awaitingFinal), 'All repair units reported'),
      ui.kpi('Release approval', ui.num(summary.awaitingRelease), 'Final inspection passed'),
      ui.kpi('Ready for collection', ui.num(summary.awaitingCollection), `${ui.num(summary.sms.sent)} SMS sent · ${ui.num(summary.sms.failed)} failed`, 'gold'),
    ])}
    <section class="card">
      <div class="card-head"><h2>Vehicle reception</h2><a class="btn btn-primary" href="/garage/new">＋ Register vehicle maintenance</a></div>
      <p class="muted small">Register the vehicle with the car entry checklist, then send the work orders to the Mechanical, Body &amp; Paint, Upholstery and Electrical units.</p>
    </section>
    <section class="card">
      <div class="card-head"><h2>Vehicles waiting for control</h2><a class="link" href="/garage/flow">Open the control queue →</a></div>
      ${rows.length ? `<table class="data stack"><thead><tr><th>Vehicle</th><th>Stage</th><th>Reports waiting</th><th>Next action</th></tr></thead><tbody>
        ${rows.slice(0, 10).map((row) => `<tr onclick="location.href='/garage/${row.id}'" class="clickable">
          <td data-label="Vehicle"><strong>${ui.esc(row.vehicle_plate)}</strong><div class="tiny muted">${ui.esc(row.job_no)}</div></td>
          <td data-label="Stage">${ui.badge(row.status)}</td>
          <td data-label="Reports waiting">${ui.num(row.reports_waiting)}</td>
          <td class="tiny" data-label="Next action">${ui.esc(row.status === 'awaiting_review' ? 'Review completion reports' : row.status === 'awaiting_qc' ? 'Record final inspection' : row.status === 'completed' ? 'Approve release' : 'Monitor collection')}</td></tr>`).join('')}
      </tbody></table>` : ui.emptyState('Control queue clear', 'Approved job cards appear here after the repair units report.')}
    </section>
`;
    res.send(ui.layout(req, { title: 'Inspection & Control Dashboard', active: 'dashboard', body, subtitle: `${req.user.full_name} · Inspection & Control`, wide: true }));
  }

  function recordsDashboard(req, res) {
    const registered = count("SELECT COUNT(*) n FROM job_cards WHERE status='registered'");
    const open = count("SELECT COUNT(*) n FROM job_cards WHERE status NOT IN ('collected','archived','cancelled')");
    const released = count("SELECT COUNT(*) n FROM job_cards WHERE status='released'");
    const archived = count("SELECT COUNT(*) n FROM job_cards WHERE status='archived'");
    const smsQueued = count("SELECT COUNT(*) n FROM sms_messages WHERE status IN ('queued','failed')");
    const recent = all('SELECT * FROM job_cards ORDER BY id DESC LIMIT 7');
    const body = `
    ${kpiRow([
      ui.kpi('Open job cards', ui.num(open), 'Registered through collection'),
      ui.kpi('Awaiting assignment', ui.num(registered), 'Ready to issue work orders', registered ? 'accent' : ''),
      ui.kpi('Ready for collection', ui.num(released), `${ui.num(smsQueued)} SMS queued or failed`, 'gold'),
      ui.kpi('Archived histories', ui.num(archived), 'Complete vehicle records'),
    ])}
    <section class="card">
      <div class="card-head"><h2>Job cards</h2><a class="btn btn-primary" href="/garage/new">＋ New job card</a></div>
      ${recent.length ? `<table class="data"><thead><tr><th>Job No</th><th>Vehicle</th><th>Owner</th><th>Status</th><th>Created</th></tr></thead><tbody>
        ${recent.map((j) => `<tr onclick="location.href='/garage/${j.id}'" class="clickable">
          <td><strong>${ui.esc(j.job_no)}</strong></td><td>${ui.esc(j.vehicle_plate)}<div class="tiny muted">${ui.esc(j.vehicle_model || '')}</div></td>
          <td class="tiny">${ui.esc(j.owner_name || '—')}<div class="muted">${ui.esc(j.owner_phone || '')}</div></td>
          <td>${ui.badge(j.status)}</td><td class="tiny">${ui.dt(j.created_at)}</td></tr>`).join('')}
      </tbody></table>` : ui.emptyState('No job cards yet', 'Register the first vehicle repair.', '<a class="btn btn-primary" href="/garage/new">New job card</a>')}
    </section>
    <div class="grid-2">
      <section class="card"><div class="card-head"><h2>Release &amp; collection</h2></div><p class="muted small">Record the owner collection and archive the complete history once the vehicle is released.</p><a class="btn btn-secondary" href="/garage/flow">Open release &amp; collection</a></section>
      <section class="card"><div class="card-head"><h2>Vehicle history</h2></div><p class="muted small">Trace every job card, maintenance record, collection and archived snapshot by plate.</p><a class="btn btn-secondary" href="/garage/history">Search history</a></section>
    </div>`;
    res.send(ui.layout(req, { title: 'Garage Records Dashboard', active: 'dashboard', body, subtitle: `${req.user.full_name} · Garage Records`, wide: true }));
  }

  function insuranceDashboard(req, res) {
    const status = (s) => count('SELECT COUNT(*) n FROM claims WHERE status=?', s);
    const open = count("SELECT COUNT(*) n FROM claims WHERE status NOT IN ('closed','rejected')");
    const settled = get("SELECT COALESCE(SUM(settled_amount),0) n FROM claims WHERE status IN ('settled','closed')").n;
    const recent = all('SELECT c.*, i.name AS insurer FROM claims c LEFT JOIN insurers i ON i.id=c.insurer_id ORDER BY c.id DESC LIMIT 8');
    const body = `
    ${kpiRow([
      ui.kpi('Open claims', ui.num(open), 'Registration through settlement'),
      ui.kpi('Awaiting assessment', ui.num(status('registered')), 'New claims', status('registered') ? 'accent' : ''),
      ui.kpi('Awaiting insurer response', ui.num(status('submitted')), 'Submitted to the insurer'),
      ui.kpi('Settled value', ui.money(settled), 'Payments recorded', 'gold'),
    ])}
    <section class="card">
      <div class="card-head"><h2>Claims register</h2><a class="btn btn-primary" href="/claims/new">＋ Register claim</a></div>
      ${recent.length ? `<table class="data"><thead><tr><th>Claim</th><th>Vehicle</th><th>Insurer</th><th>Claimed</th><th>Status</th></tr></thead><tbody>
        ${recent.map((c) => `<tr onclick="location.href='/claims/${c.id}'" class="clickable">
          <td><strong>${ui.esc(c.claim_no)}</strong></td><td>${ui.esc(c.vehicle_plate)}</td>
          <td>${ui.esc(c.insurer || '—')}</td><td>${ui.money(c.claimed_amount)}</td><td>${ui.badge(c.status)}</td></tr>`).join('')}
      </tbody></table>` : ui.emptyState('No claims registered', 'Register the first insurance claim.', '<a class="btn btn-primary" href="/claims/new">Register claim</a>')}
    </section>
    <div class="grid-2">
      <section class="card"><div class="card-head"><h2>Accident forms</h2></div><p class="muted small">All six institution accident forms are recorded under the single Insurance account.</p><a class="btn btn-secondary" href="/accident-forms">Open accident forms</a></section>
      <section class="card"><div class="card-head"><h2>Insurance companies</h2></div><p class="muted small">Maintain the insurer registry used when a claim is submitted and answered.</p><a class="btn btn-secondary" href="/insurers">Open insurers</a></section>
    </div>`;
    res.send(ui.layout(req, { title: 'Insurance Dashboard', active: 'dashboard', body, subtitle: `${req.user.full_name} · Insurance`, wide: true }));
  }

  r.get('/', (req, res) => {
    if (isRepairUnit(req.user)) return unitDashboard(req, res);
    if (isInspection(req.user)) return inspectionDashboard(req, res);
    if (isRecords(req.user)) return recordsDashboard(req, res);
    if (isInsurance(req.user)) return insuranceDashboard(req, res);
    return res.status(403).send('This account has no role access.');
  });

  /* ---------------------------------------------------------------- */
  /* profile                                                          */
  /* ---------------------------------------------------------------- */
  r.get('/profile', (req, res) => {
    const u = req.user;
    const section = ROLES[u.role]?.module === 'insurance' ? 'Insurance' : 'Garage';
    const body = `
    <div class="grid-2">
      <section class="card">
        <div class="card-head"><h2>My identity</h2><span class="muted small">One employee · one account</span></div>
        <dl class="detail-list">
          <dt>Full name</dt><dd>${ui.esc(u.full_name)}</dd>
          <dt>Username</dt><dd>${ui.esc(u.username)}</dd>
          <dt>Position</dt><dd>${ui.esc(u.position || '—')}</dd>
          <dt>Role</dt><dd>${ui.esc(roleLabel(u.role))}</dd>
          <dt>Section</dt><dd>${ui.esc(section)}</dd>
          <dt>Email</dt><dd>${ui.esc(u.email || '—')}</dd>
          <dt>Last sign-in</dt><dd>${ui.dt(u.last_login_at)}</dd>
        </dl>
      </section>
      <section class="card">
        <div class="card-head"><h2>Change password</h2></div>
        <form method="post" action="/profile/password" class="stack">
          ${ui.csrfInput(req)}
          ${ui.field('Current password', 'current', { type: 'password', required: true })}
          ${ui.field('New password', 'next', { type: 'password', required: true, hint: 'At least 8 characters' })}
          ${ui.field('Confirm new password', 'confirm', { type: 'password', required: true })}
          ${ui.submit('Update password')}
        </form>
        <p class="small muted">Changing your password invalidates all other active sessions.</p>
      </section>
    </div>`;
    res.send(ui.layout(req, { title: 'My Profile', active: '', body }));
  });

  r.post('/profile/password', (req, res) => {
    const { current, next, confirm } = req.body;
    if (!verifyPassword(current, get('SELECT password_hash FROM users WHERE id=?', req.user.id).password_hash)) {
      return notify(res, '/profile', 'The current password is not correct.', 'bad');
    }
    if (!next || String(next).length < 8) return notify(res, '/profile', 'The new password must be at least 8 characters.', 'bad');
    if (next !== confirm) return notify(res, '/profile', 'The new passwords do not match.', 'bad');
    run('UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?', hashPassword(next), req.user.id);
    userSessions(req.user.id);
    const token = createSession(req.user.id, Number(settings().session_hours || 12));
    res.cookie('epf_session', token, { httpOnly: true, sameSite: 'lax' });
    audit(req.user, 'password_changed', 'auth', 'user', req.user.id, 'User changed own password', req.ipAddress);
    notify(res, '/', 'Password updated. Other sessions were signed out.');
  });

  return r;
};
