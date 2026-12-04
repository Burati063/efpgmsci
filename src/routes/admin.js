'use strict';
/**
 * Accounts office for the seven flat roles.
 *
 * There is no department/main-unit/unit hierarchy and no deputy or command
 * layer, so an account is either active or suspended. Garage Records can
 * create accounts for every role; that is how each of the seven accounts is
 * administered.
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const { db, all, get, run, now, DB_PATH } = require('../db');
const { ROLE_KEYS, roleLabel, hashPassword, randomPassword, userSessions, isInspection, isRecords, isInsurance } = require('../auth');
const { audit } = require('../workflow');
const ui = require('../ui');

const BACKUP_DIR = path.join(path.dirname(DB_PATH), 'backups');
fs.mkdirSync(BACKUP_DIR, { recursive: true });

async function sendTemporaryPassword(user, password) {
  const key = process.env.RESEND_API_KEY;
  if (!key || !user.email) return { sent: false, reason: key ? 'no email address' : 'RESEND_API_KEY not configured' };
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: process.env.MAIL_FROM || 'EPF Logistics <noreply@epf.gov.et>',
        to: [user.email],
        subject: 'EPF Logistics — temporary password issued',
        text: `Your temporary password is: ${password}\nSign in and change it from My Profile.`,
      }),
    });
    return { sent: res.ok, reason: res.ok ? '' : `email API ${res.status}` };
  } catch (err) {
    return { sent: false, reason: String(err.message || err) };
  }
}

module.exports = function adminRoutes({ notify }) {
  const r = express.Router();
  const requireRecords = (req, res, next) => {
    if (!isRecords(req.user)) return res.status(403).send('Only the Garage Records account may manage user accounts.');
    next();
  };
  const readAudit = (req, res, next) => {
    if (!isRecords(req.user)) return res.status(403).send('Not authorized to view the audit log.');
    next();
  };

  /* ---------------------------------------------------------------- */
  /* users                                                            */
  /* ---------------------------------------------------------------- */
  r.get('/admin/users', requireRecords, (req, res) => {
    const q = String(req.query.q || '').trim();
    const role = String(req.query.role || '');
    const where = ['1=1'];
    const params = [];
    if (q) {
      where.push('(u.full_name LIKE ? OR u.username LIKE ? OR u.position LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (role) {
      where.push('u.role=?');
      params.push(role);
    }
    const users = all(`SELECT * FROM users WHERE ${where.join(' AND ')} ORDER BY id`, ...params);
    const resets = all(
      `SELECT pr.*, u.full_name, u.username FROM password_resets pr JOIN users u ON u.id=pr.user_id
       WHERE pr.status='pending' ORDER BY pr.id DESC`
    );
    const body = `
    ${resets.length ? `<section class="card warn-card"><div class="card-head"><h2>Password reset requests</h2><span class="muted small">${resets.length} pending</span></div>
      <table class="data compact"><thead><tr><th>User</th><th>Requested</th><th></th></tr></thead><tbody>
        ${resets.map((p) => `<tr><td>${ui.esc(p.full_name)}<div class="tiny muted">${ui.esc(p.username)}</div></td><td class="tiny">${ui.dt(p.requested_at)}</td>
        <td>${ui.postBtn(req, `/admin/resets/${p.id}/issue`, 'Issue temporary password', 'primary')}</td></tr>`).join('')}
      </tbody></table></section>` : ''}
    <section class="card">
      <div class="card-head"><h2>User accounts</h2><span class="muted small">${users.length} accounts · one per role</span></div>
      <form method="get" class="filter-bar">
        <input name="q" value="${ui.esc(q)}" placeholder="Search name, username or position">
        <select name="role"><option value="">All roles</option>${ROLE_KEYS.map((k) => `<option value="${k}" ${k === role ? 'selected' : ''}>${ui.esc(roleLabel(k))}</option>`).join('')}</select>
        <button class="btn btn-secondary">Filter</button><a class="link" href="/admin/users">Reset</a>
      </form>
      <table class="data"><thead><tr><th>User</th><th>Role</th><th>Section</th><th>Status</th><th>Last sign-in</th><th></th></tr></thead><tbody>
        ${users.map((u) => {
          const locked = u.locked_until && new Date(u.locked_until) > new Date();
          return `<tr><td><a href="/admin/users/${u.id}"><strong>${ui.esc(u.full_name)}</strong></a><div class="tiny muted">${ui.esc(u.username)} · ${ui.esc(u.position || '')}</div></td>
          <td>${ui.esc(roleLabel(u.role))}</td>
          <td class="tiny">${u.role === 'insurance_officer' ? 'Insurance' : 'Garage'}</td>
          <td>${u.active ? ui.badge('active') : ui.badge('suspended')}${locked ? ' ' + ui.badge('locked') : ''}${u.must_change_password ? ' ' + ui.badge('pending') : ''}</td>
          <td class="tiny">${ui.dt(u.last_login_at)}</td>
          <td class="actions">${u.id !== req.user.id ? ui.postBtn(req, `/admin/users/${u.id}/status`, u.active ? 'Suspend' : 'Activate', u.active ? 'danger' : 'secondary') : ''}
          ${ui.postBtn(req, `/admin/users/${u.id}/reset`, 'Reset password', 'ghost', 'Issue a temporary password and end all sessions?')}</td></tr>`;
        }).join('')}
      </tbody></table>
    </section>`;
    res.send(ui.layout(req, { title: 'User Accounts', active: 'users', body, wide: true }));
  });

  const userForm = (user, req) => `
    <form method="post" action="${user ? `/admin/users/${user.id}` : '/admin/users'}" class="card form-card">
      ${ui.csrfInput(req)}
      <div class="card-head"><h2>${user ? 'Edit account' : 'Create account'}</h2><span class="muted small">One employee · one account · one role</span></div>
      <div class="form-grid">
        ${ui.field('Full name', 'full_name', { required: true, value: user?.full_name || '' })}
        ${ui.field('Username', 'username', { required: true, value: user?.username || '', readonly: !!user, hint: user ? 'Usernames cannot be changed' : 'Lowercase, no spaces' })}
        ${ui.field('Email', 'email', { type: 'email', value: user?.email || '' })}
        ${ui.field('Phone', 'phone', { value: user?.phone || '' })}
        ${ui.field('Position title', 'position', { value: user?.position || '', placeholder: 'e.g. Mechanical Unit' })}
        ${ui.select('Role', 'role', ROLE_KEYS.map((k) => ({ value: k, label: roleLabel(k) })), {
          required: true,
          value: user?.role || 'mechanical',
          hint: 'The role decides every screen, queue and task this account can reach.',
        })}
        ${user ? '' : ui.field('Initial password', 'password', { type: 'text', placeholder: 'Leave blank to generate', hint: 'Set a strong password and share it securely' })}
      </div>
      ${ui.select('Account status', 'active', [{ value: '1', label: 'Active' }, { value: '0', label: 'Suspended' }], { value: String(user?.active ?? 1), required: true })}
      <div class="form-actions"><a class="btn btn-ghost" href="/admin/users">Cancel</a>${ui.submit(user ? 'Save changes' : 'Create account')}</div>
    </form>`;

  r.get('/admin/users/new', requireRecords, (req, res) => {
    const body = userForm(null, req);
    res.send(ui.layout(req, { title: 'New Account', active: 'users', body, wide: true }));
  });

  r.post('/admin/users', requireRecords, (req, res) => {
    const b = req.body;
    const username = String(b.username || '').trim().toLowerCase();
    const fullName = String(b.full_name || '').trim();
    if (!username || !fullName) return notify(res, '/admin/users/new', 'Full name and username are required.', 'bad');
    if (!/^[a-z0-9._-]{3,}$/.test(username)) return notify(res, '/admin/users/new', 'Username must be at least 3 lowercase characters (letters, digits, dot, dash).', 'bad');
    if (get('SELECT id FROM users WHERE username=?', username)) return notify(res, '/admin/users/new', 'That username already exists.', 'bad');
    if (!ROLE_KEYS.includes(b.role)) return notify(res, '/admin/users/new', 'Select a valid role.', 'bad');
    const password = String(b.password || '').trim() || randomPassword();
    if (password.length < 8) return notify(res, '/admin/users/new', 'The initial password must be at least 8 characters.', 'bad');
    const id = run(
      `INSERT INTO users (username,password_hash,full_name,email,phone,role,position,active,must_change_password,created_at)
       VALUES (?,?,?,?,?,?,?,1,0,?)`,
      username, hashPassword(password), fullName, b.email || null, b.phone || null, b.role, b.position || '', now()
    ).id;
    audit(req.user, 'user_created', 'administration', 'user', id, `${username} · ${roleLabel(b.role)}`, req.ipAddress);
    notify(res, `/admin/users/${id}`, `Account created. Initial password: ${password} — share it securely.`, 'ok');
  });

  r.get('/admin/users/:id', requireRecords, (req, res) => {
    const user = get('SELECT * FROM users WHERE id=?', Number(req.params.id));
    if (!user) return res.status(404).send('User not found.');
    const history = all(
      `SELECT a.* FROM audit_log a WHERE a.entity='user' AND a.entity_id=? ORDER BY a.id DESC LIMIT 40`, user.id
    );
    const body = `
    ${userForm(user, req)}
    <section class="card"><div class="card-head"><h2>Account security</h2></div>
      <div class="security-row"><div><strong>Password</strong><div class="tiny muted">Reset issues a temporary password and ends all sessions.</div></div>
        ${ui.postBtn(req, `/admin/users/${user.id}/reset`, 'Issue temporary password', 'secondary', 'Issue a temporary password and end all sessions?')}</div>
      <div class="security-row"><div><strong>Account status</strong><div class="tiny muted">${user.active ? 'Active' : 'Suspended'}${user.locked_until && new Date(user.locked_until) > new Date() ? ' · locked until ' + ui.dt(user.locked_until) : ''}</div></div>
        ${ui.postBtn(req, `/admin/users/${user.id}/status`, user.active ? 'Suspend account' : 'Activate account', user.active ? 'danger' : 'primary')}</div>
    </section>
    <section class="card"><div class="card-head"><h2>Account audit history</h2></div>
      ${ui.timeline(history, { actorField: 'actor_name', actionField: 'action', noteField: 'detail', atField: 'created_at', stageField: null })}
    </section>`;
    res.send(ui.layout(req, { title: `Account · ${user.full_name}`, active: 'users', body, wide: true }));
  });

  r.post('/admin/users/:id', requireRecords, (req, res) => {
    const user = get('SELECT * FROM users WHERE id=?', Number(req.params.id));
    if (!user) return res.status(404).send('User not found.');
    const b = req.body;
    if (!ROLE_KEYS.includes(b.role)) return notify(res, `/admin/users/${user.id}`, 'Select a valid role.', 'bad');
    run(
      `UPDATE users SET full_name=?, email=?, phone=?, position=?, role=?, active=? WHERE id=?`,
      String(b.full_name || user.full_name), b.email || null, b.phone || null, b.position || '', b.role,
      String(b.active) === '0' ? 0 : 1, user.id
    );
    if (String(b.active) === '0') userSessions(user.id);
    audit(req.user, 'user_updated', 'administration', 'user', user.id, `${user.username} · ${roleLabel(b.role)}`, req.ipAddress);
    notify(res, `/admin/users/${user.id}`, 'Account updated.');
  });

  r.post('/admin/users/:id/status', requireRecords, (req, res) => {
    const user = get('SELECT * FROM users WHERE id=?', Number(req.params.id));
    if (!user) return res.status(404).send('User not found.');
    if (user.id === req.user.id) return notify(res, '/admin/users', 'You cannot suspend your own account.', 'bad');
    const next = user.active ? 0 : 1;
    run('UPDATE users SET active=?, failed_attempts=0, locked_until=NULL WHERE id=?', next, user.id);
    if (!next) userSessions(user.id);
    audit(req.user, next ? 'user_activated' : 'user_suspended', 'administration', 'user', user.id, user.username, req.ipAddress);
    notify(res, '/admin/users', `${user.full_name} ${next ? 'activated' : 'suspended'}.`, next ? 'ok' : 'warn');
  });

  r.post('/admin/users/:id/reset', requireRecords, async (req, res) => {
    const user = get('SELECT * FROM users WHERE id=?', Number(req.params.id));
    if (!user) return res.status(404).send('User not found.');
    const password = randomPassword();
    run('UPDATE users SET password_hash=?, must_change_password=1, failed_attempts=0, locked_until=NULL WHERE id=?', hashPassword(password), user.id);
    userSessions(user.id);
    const mail = await sendTemporaryPassword(user, password);
    audit(req.user, 'password_reset_issued', 'administration', 'user', user.id, `Temporary password issued${mail.sent ? ' · emailed' : ''}`, req.ipAddress);
    notify(
      res,
      '/admin/users',
      `Temporary password for ${user.username}: ${password}${mail.sent ? ' — emailed to ' + user.email : mail.reason ? ` — not emailed (${mail.reason})` : ''}. Share it securely.`,
      'ok'
    );
  });

  r.post('/admin/resets/:id/issue', requireRecords, async (req, res) => {
    const request = get('SELECT * FROM password_resets WHERE id=?', Number(req.params.id));
    if (!request) return notify(res, '/admin/users', 'Reset request not found.', 'bad');
    const user = get('SELECT * FROM users WHERE id=?', request.user_id);
    if (!user) return notify(res, '/admin/users', 'User not found.', 'bad');
    const password = randomPassword();
    run('UPDATE users SET password_hash=?, must_change_password=1, failed_attempts=0, locked_until=NULL WHERE id=?', hashPassword(password), user.id);
    userSessions(user.id);
    run("UPDATE password_resets SET status='issued', issued_at=?, issued_by=? WHERE id=?", now(), req.user.id, request.id);
    const mail = await sendTemporaryPassword(user, password);
    audit(req.user, 'password_reset_issued', 'administration', 'user', user.id, `From request #${request.id}${mail.sent ? ' · emailed' : ''}`, req.ipAddress);
    notify(res, '/admin/users', `Temporary password for ${user.username}: ${password}${mail.sent ? ' — emailed' : ''}.`, 'ok');
  });

  /* ---------------------------------------------------------------- */
  /* audit and backups                                                */
  /* ---------------------------------------------------------------- */
  r.get('/admin/audit', readAudit, (req, res) => {
    const where = ['1=1'];
    const params = [];
    const q = String(req.query.q || '').trim();
    const module = String(req.query.module || '');
    const userName = String(req.query.user || '');
    if (q) {
      where.push('(a.action LIKE ? OR a.detail LIKE ? OR a.entity LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (module) {
      where.push('a.module=?');
      params.push(module);
    }
    if (userName) {
      where.push('a.username=?');
      params.push(userName);
    }
    const rows = all(`SELECT a.* FROM audit_log a WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT 400`, ...params);
    const modules = all('SELECT DISTINCT module FROM audit_log WHERE module IS NOT NULL ORDER BY module');
    const users = all('SELECT DISTINCT username FROM audit_log ORDER BY username');
    const body = `
    <section class="card"><div class="card-head"><h2>Central audit log</h2><span class="muted small">Every important action: user, module, action, record, time</span></div>
      <form method="get" class="filter-bar">
        <input name="q" value="${ui.esc(q)}" placeholder="Search action or detail">
        <select name="module"><option value="">All modules</option>${modules.map((m) => `<option value="${ui.esc(m.module)}" ${m.module === module ? 'selected' : ''}>${ui.esc(m.module)}</option>`).join('')}</select>
        <select name="user"><option value="">All users</option>${users.map((u) => `<option value="${ui.esc(u.username)}" ${u.username === userName ? 'selected' : ''}>${ui.esc(u.username)}</option>`).join('')}</select>
        <button class="btn btn-secondary">Filter</button><a class="link" href="/admin/audit">Reset</a>
      </form>
      <table class="data compact"><thead><tr><th>When</th><th>User</th><th>Module</th><th>Action</th><th>Record</th><th>Detail</th></tr></thead><tbody>
        ${rows.map((a) => `<tr><td class="tiny">${ui.dt(a.created_at)}</td><td>${ui.esc(a.username || 'system')}</td>
          <td class="tiny">${ui.esc(a.module || '—')}</td><td><code>${ui.esc(a.action)}</code></td>
          <td class="tiny">${ui.esc(a.entity || '')}${a.entity_id ? ' #' + a.entity_id : ''}</td><td class="tiny">${ui.esc(a.detail || '')}</td></tr>`).join('')}
      </tbody></table>
    </section>`;
    res.send(ui.layout(req, { title: 'Audit Log', active: 'audit', body, wide: true }));
  });

  const listBackups = () =>
    fs.readdirSync(BACKUP_DIR)
      .filter((f) => f.endsWith('.db'))
      .map((f) => ({ file: f, size: fs.statSync(path.join(BACKUP_DIR, f)).size, mtime: fs.statSync(path.join(BACKUP_DIR, f)).mtime }))
      .sort((a, b) => b.mtime - a.mtime);

  const createBackup = (label, user) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
    const file = path.join(BACKUP_DIR, `${label}-${stamp}.db`);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
    if (user) audit(user, 'backup_created', 'administration', 'backup', null, path.basename(file), '');
    return file;
  };

  r.get('/admin/backups', requireRecords, (req, res) => {
    const backups = listBackups();
    const body = `
    <section class="card"><div class="card-head"><h2>Database backups</h2>
      <form method="post" action="/admin/backups/create" class="inline">${ui.csrfInput(req)}${ui.submit('Create backup now', 'primary')}</form></div>
      <p class="muted small">A consistent SQLite backup is taken with VACUUM INTO.</p>
      <table class="data"><thead><tr><th>Backup</th><th class="right">Size</th><th>Created</th><th></th></tr></thead><tbody>
        ${backups.map((b) => `<tr><td><code>${ui.esc(b.file)}</code></td><td class="right">${(b.size / 1024).toFixed(1)} KB</td><td class="tiny">${ui.dt(b.mtime.toISOString())}</td>
          <td class="actions"><a class="btn btn-ghost btn-sm" href="/admin/backups/${encodeURIComponent(b.file)}">Download</a>
          ${ui.postBtn(req, '/admin/backups/restore', 'Restore', 'danger', 'Restore this backup? Current data is replaced after a safety backup is taken. All sessions end.', `<input type="hidden" name="file" value="${ui.esc(b.file)}">`)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">No backups yet.</td></tr>'}
      </tbody></table>
    </section>
    <section class="card"><div class="card-head"><h2>Database</h2></div>
      <dl class="detail-list"><dt>Location</dt><dd><code>${ui.esc(DB_PATH)}</code></dd>
      <dt>Engine</dt><dd>SQLite (WAL mode)</dd>
      <dt>Backup folder</dt><dd><code>${ui.esc(BACKUP_DIR)}</code></dd></dl></section>`;
    res.send(ui.layout(req, { title: 'Backups', active: 'backups', body, wide: true }));
  });

  r.post('/admin/backups/create', requireRecords, (req, res) => {
    const file = createBackup('manual', req.user);
    notify(res, '/admin/backups', `Backup created: ${path.basename(file)}`);
  });

  r.get('/admin/backups/:file', requireRecords, (req, res) => {
    const name = path.basename(String(req.params.file));
    const file = path.join(BACKUP_DIR, name);
    if (!file.startsWith(BACKUP_DIR) || !fs.existsSync(file)) return res.status(404).send('Backup not found.');
    audit(req.user, 'backup_downloaded', 'administration', 'backup', null, name, req.ipAddress);
    res.download(file, name);
  });

  r.post('/admin/backups/restore', requireRecords, (req, res) => {
    const name = path.basename(String(req.body.file || ''));
    const file = path.join(BACKUP_DIR, name);
    if (!file.startsWith(BACKUP_DIR) || !fs.existsSync(file)) return notify(res, '/admin/backups', 'Backup file not found.', 'bad');
    createBackup('pre-restore', req.user);
    const tables = all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").map((t) => t.name);
    db.exec('PRAGMA foreign_keys=OFF;');
    db.exec(`ATTACH DATABASE '${file.replace(/'/g, "''")}' AS restore`);
    db.exec('BEGIN');
    try {
      tables.forEach((t) => {
        const exists = db.prepare("SELECT name FROM restore.sqlite_master WHERE type='table' AND name=?").get(t);
        if (!exists) return;
        db.exec(`DELETE FROM main."${t}"`);
        db.exec(`INSERT INTO main."${t}" SELECT * FROM restore."${t}"`);
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      db.exec('DETACH DATABASE restore');
      db.exec('PRAGMA foreign_keys=ON;');
      return notify(res, '/admin/backups', `Restore failed: ${err.message}`, 'bad');
    }
    db.exec('DETACH DATABASE restore');
    db.exec('PRAGMA foreign_keys=ON;');
    res.clearCookie('epf_session');
    res.redirect(`/login?msg=${encodeURIComponent('Database restored from ' + name + '. Sign in again.')}&type=ok`);
  });

  /* ---------------------------------------------------------------- */
  /* generated credential document                                    */
  /* ---------------------------------------------------------------- */
  r.get('/credentials.docx', requireRecords, async (req, res) => {
    const { buildCredentialsDocx } = require('../docx-builder');
    const buffer = await buildCredentialsDocx();
    audit(req.user, 'credentials_document_generated', 'administration', 'document', null, 'Credentials DOCX', req.ipAddress);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', 'attachment; filename="EPF-Garage-Credentials.docx"');
    res.send(buffer);
  });

  return r;
};
