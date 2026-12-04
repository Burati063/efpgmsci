'use strict';
/**
 * Insurance company registry for the single Insurance role.
 *
 * The insurer directory records the companies the Commission exchanges claims
 * with. Contact details are used from the claim screen, and an insurer can be
 * suspended so it no longer appears when a new claim is registered. Every
 * change is written to the central audit log.
 */
const express = require('express');
const { all, get, run, now } = require('../db');
const { audit } = require('../workflow');
const ui = require('../ui');

const STATUSES = ['active', 'suspended'];

module.exports = function insuranceRoutes({ notify }) {
  const r = express.Router();
  const insurance = (u) => u?.role === 'insurance_officer';
  const guard = (req, res, next) => {
    if (!insurance(req.user)) return res.status(403).send('The insurer registry is limited to the Insurance account.');
    next();
  };

  r.get('/insurers', guard, (req, res) => {
    const q = String(req.query.q || '').trim();
    const status = STATUSES.includes(String(req.query.status || '')) ? String(req.query.status) : '';
    const where = ['1=1'];
    const params = [];
    if (q) {
      where.push('(i.name LIKE ? OR i.contact_person LIKE ? OR i.policy_prefix LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (status) {
      where.push('i.status=?');
      params.push(status);
    }
    const rows = all(
      `SELECT i.*,
              (SELECT COUNT(*) FROM claims c WHERE c.insurer_id=i.id) AS claims,
              (SELECT COUNT(*) FROM claims c WHERE c.insurer_id=i.id AND c.status NOT IN ('closed','rejected')) AS open_claims,
              (SELECT COALESCE(SUM(s.amount),0) FROM settlements s
                 JOIN claims c ON c.id=s.claim_id WHERE c.insurer_id=i.id) AS settled_value
       FROM insurers i WHERE ${where.join(' AND ')} ORDER BY i.name`,
      ...params
    );
    const open = get("SELECT COUNT(*) n FROM claims WHERE status NOT IN ('closed','rejected')").n;
    const awaiting = get("SELECT COUNT(*) n FROM claims WHERE status='submitted'").n;
    const exchanges = get('SELECT COUNT(*) n FROM claim_exchanges').n;
    const body = `
    <div class="kpi-row">
      ${ui.kpi('Registered insurers', ui.num(rows.length), 'Companies available for claims')}
      ${ui.kpi('Open claims', ui.num(open), 'Across every insurer')}
      ${ui.kpi('Awaiting response', ui.num(awaiting), 'Submitted claims without a reply', awaiting ? 'accent' : '')}
      ${ui.kpi('Exchange entries', ui.num(exchanges), 'Outbound submissions and inbound responses', 'gold')}
    </div>
    <section class="card">
      <div class="card-head"><h2>Insurance companies</h2><span class="muted small">${ui.num(rows.filter((i) => i.status === 'active').length)} active</span></div>
      <form method="get" action="/insurers" class="filter-bar">
        <input name="q" value="${ui.esc(q)}" placeholder="Search company, contact or policy prefix">
        <select name="status"><option value="">All statuses</option>${STATUSES.map((s) => `<option value="${s}" ${s === status ? 'selected' : ''}>${ui.statusLabel(s)}</option>`).join('')}</select>
        <button class="btn btn-secondary" type="submit">Filter</button>
        <a class="link" href="/insurers">Reset</a>
      </form>
      ${rows.length ? `<table class="data stack"><thead><tr><th>Company</th><th>Contact</th><th>Policy prefix</th><th class="center">Claims</th><th class="right">Settled</th><th>Status</th><th></th></tr></thead><tbody>
        ${rows.map((i) => `<tr>
          <td data-label="Company"><strong>${ui.esc(i.name)}</strong><div class="tiny muted">${ui.esc(i.email || 'No email')}</div></td>
          <td data-label="Contact" class="tiny">${ui.esc(i.contact_person || '—')}<div class="muted">${ui.esc(i.phone || '')}</div></td>
          <td data-label="Policy prefix" class="tiny">${ui.esc(i.policy_prefix || '—')}</td>
          <td data-label="Claims" class="center">${ui.num(i.claims)}<div class="tiny muted">${ui.num(i.open_claims)} open</div></td>
          <td data-label="Settled" class="right">${ui.money(i.settled_value)}</td>
          <td data-label="Status">${ui.badge(i.status)}</td>
          <td data-label="Action">${ui.postBtn(req, `/insurers/${i.id}/status`, i.status === 'active' ? 'Suspend' : 'Activate', i.status === 'active' ? 'danger' : 'secondary', i.status === 'active' ? 'Suspend this insurer? It can no longer be selected for a new claim.' : '')}</td>
        </tr>`).join('')}
      </tbody></table>` : ui.emptyState('No insurer matches the filter', 'Register the insurance companies the Commission works with.')}
    </section>
    <section class="card">
      <div class="card-head"><h2>Register an insurance company</h2><span class="muted small">Available immediately for new claims</span></div>
      <form method="post" action="/insurers" class="form-card">
        ${ui.csrfInput(req)}
        <div class="form-grid">
          ${ui.field('Company name', 'name', { required: true, placeholder: 'Ethiopian Insurance Corporation' })}
          ${ui.field('Contact person', 'contact_person')}
          ${ui.field('Phone', 'phone', { placeholder: '+251 11 551 8800' })}
          ${ui.field('Email', 'email', { type: 'email' })}
          ${ui.field('Policy prefix', 'policy_prefix', { placeholder: 'EIC', hint: 'Prefix used on the policies of this company' })}
          ${ui.select('Status', 'status', STATUSES.map((s) => ({ value: s, label: ui.statusLabel(s) })), { value: 'active', required: true })}
        </div>
        ${ui.submit('Register insurer')}
      </form>
    </section>`;
    res.send(ui.layout(req, { title: 'Insurance Companies', active: 'insurers', body, wide: true }));
  });

  r.post('/insurers', guard, (req, res) => {
    const name = String(req.body.name || '').trim();
    if (!name) return notify(res, '/insurers', 'Enter the company name.', 'bad');
    if (get('SELECT id FROM insurers WHERE name=?', name)) return notify(res, '/insurers', 'That insurance company is already registered.', 'bad');
    const status = STATUSES.includes(req.body.status) ? req.body.status : 'active';
    const id = run(
      'INSERT INTO insurers (name,contact_person,phone,email,policy_prefix,status) VALUES (?,?,?,?,?,?)',
      name, String(req.body.contact_person || ''), String(req.body.phone || ''),
      String(req.body.email || ''), String(req.body.policy_prefix || '').toUpperCase(), status
    ).id;
    audit(req.user, 'insurer_registered', 'insurance', 'insurer', id, name, req.ipAddress);
    notify(res, '/insurers', `${name} registered.`);
  });

  r.post('/insurers/:id/status', guard, (req, res) => {
    const insurer = get('SELECT * FROM insurers WHERE id=?', Number(req.params.id));
    if (!insurer) return notify(res, '/insurers', 'Insurance company not found.', 'bad');
    const next = insurer.status === 'active' ? 'suspended' : 'active';
    run('UPDATE insurers SET status=? WHERE id=?', next, insurer.id);
    audit(req.user, next === 'active' ? 'insurer_activated' : 'insurer_suspended', 'insurance', 'insurer', insurer.id, insurer.name, req.ipAddress);
    notify(res, '/insurers', `${insurer.name} ${next === 'active' ? 'activated' : 'suspended'}.`, next === 'active' ? 'ok' : 'warn');
  });

  return r;
};
