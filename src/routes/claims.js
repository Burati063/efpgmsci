'use strict';
const express = require('express');
const { all, get, run, now } = require('../db');
const { scopeSql } = require('../auth');
const { audit, startApproval, nextClaimNo, claimLog, claimHistory } = require('../workflow');
const ui = require('../ui');

const CLAIM_STATUS = ['registered', 'assessed', 'verified', 'approved', 'submitted', 'insurer_response', 'settled', 'closed', 'rejected'];
const STAGES = [
  ['Registration', 'registered'],
  ['Assessment', 'assessed'],
  ['Verification', 'verified'],
  ['Approval', 'approved'],
  ['Insurer', 'submitted'],
  ['Response', 'insurer_response'],
  ['Settlement', 'settled'],
  ['Closed', 'closed'],
];
const DOC_TYPES = ['Police accident report', 'Accident report', 'Damage photographs', 'Repair estimate', 'Policy copy', 'Vehicle registration', 'Medical report', 'Other supporting document'];

/** Every claim action belongs to the single Insurance role. */
function claimRoutes({ notify }) {
  const r = express.Router();
  const deny = (res, msg = 'You do not have permission to perform this action.') => res.status(403).send(msg);
  const insurance = (u) => u?.role === 'insurance_officer';
  const canEdit = () => true;
  const load = (id) =>
    get(
      `SELECT c.*, i.name AS insurer_name, i.contact_person AS insurer_contact, j.job_no,
              u.full_name AS creator_name
       FROM claims c LEFT JOIN insurers i ON i.id=c.insurer_id
       LEFT JOIN job_cards j ON j.id=c.job_card_id
       LEFT JOIN users u ON u.id=c.created_by
       WHERE c.id=?`,
      id
    );

  const stageIndex = (status) => {
    const map = {
      registered: 0, assessed: 1, verified: 2, approved: 3, submitted: 4,
      insurer_response: 5, settled: 6, closed: 7,
    };
    return map[status] ?? 0;
  };

  function stageBar(status) {
    const idx = stageIndex(status);
    return `<div class="stage-bar">${STAGES.map(([label], i) => {
      const state = status === 'rejected' ? 'rejected' : i < idx ? 'done' : i === idx ? 'active' : 'todo';
      return `<div class="stage ${state}"><span class="stage-dot">${status !== 'rejected' && i < idx ? '✓' : i + 1}</span><span class="stage-label">${ui.esc(label)}</span></div>`;
    }).join('')}</div>`;
  }

  r.get('/', (req, res) => {
    if (!insurance(req.user)) return deny(res, 'The claims register is limited to the Insurance account.');
    const q = String(req.query.q || '').trim();
    const status = String(req.query.status || '');
    const where = [];
    const params = [];
    if (q) {
      where.push('(c.claim_no LIKE ? OR c.vehicle_plate LIKE ? OR c.policy_no LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (status) {
      where.push('c.status=?');
      params.push(status);
    }
    const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = all(
      `SELECT c.*, i.name AS insurer FROM claims c LEFT JOIN insurers i ON i.id=c.insurer_id ${sqlWhere} ORDER BY c.id DESC LIMIT 300`,
      ...params
    );
    const count = (sql) => get(sql).n;
    const open = count("SELECT COUNT(*) n FROM claims WHERE status NOT IN ('closed','rejected')");
    const approved = count("SELECT COUNT(*) n FROM claims WHERE status='approved'");
    const ready = count("SELECT COUNT(*) n FROM claims WHERE status='insurer_response'");
    const settled = get("SELECT COALESCE(SUM(settled_amount),0) n FROM claims WHERE status IN ('settled','closed')").n;
    const body = `
    <div class="kpi-row">
      ${ui.kpi('Open claims', ui.num(open), 'Registration through settlement')}
      ${ui.kpi('Approved', ui.num(approved), 'Awaiting submission or response', approved ? 'accent' : '')}
      ${ui.kpi('Insurer response', ui.num(ready), 'Awaiting settlement', 'gold')}
      ${ui.kpi('Settled value', ui.money(settled), 'Payments recorded', 'accent')}
    </div>
    <section class="card">
      <div class="card-head"><h2>Claims register</h2><a class="btn btn-primary" href="/claims/new">＋ Register claim</a></div>
      <form method="get" action="/claims" class="filter-bar">
        <input name="q" value="${ui.esc(q)}" placeholder="Search claim number, plate or policy">
        <select name="status"><option value="">All statuses</option>${CLAIM_STATUS.map((s) => `<option value="${s}" ${s === status ? 'selected' : ''}>${ui.statusLabel(s)}</option>`).join('')}</select>
        <button class="btn btn-secondary">Filter</button><a class="link" href="/claims">Reset</a>
      </form>
      ${rows.length ? `<table class="data"><thead><tr><th>Claim</th><th>Vehicle</th><th>Insurer / policy</th><th>Accident</th><th class="right">Claimed</th><th class="right">Approved</th><th>Status</th></tr></thead><tbody>
        ${rows.map((c) => `<tr onclick="location.href='/claims/${c.id}'" class="clickable">
          <td><strong>${ui.esc(c.claim_no)}</strong><div class="tiny muted">${ui.esc(c.job_no || '')}</div></td>
          <td>${ui.esc(c.vehicle_plate)}</td>
          <td>${ui.esc(c.insurer || '—')}<div class="tiny muted">${ui.esc(c.policy_no || '')}</div></td>
          <td class="tiny">${ui.dOnly(c.accident_date)}</td>
          <td class="right">${ui.money(c.claimed_amount)}</td>
          <td class="right">${c.approved_amount ? ui.money(c.approved_amount) : '—'}</td>
          <td>${ui.badge(c.status)}</td></tr>`).join('')}
      </tbody></table>` : ui.emptyState('No claims registered', 'Register an insurance claim from the claims side or from a garage job card.')}
    </section>`;
    res.send(ui.layout(req, { title: 'Insurance Claim Management', active: 'claims', body, wide: true }));
  });

  r.get('/new', (req, res) => {
    if (!insurance(req.user)) return deny(res, 'Only the Insurance account may register a claim.');
    const insurers = all("SELECT * FROM insurers WHERE status='active' ORDER BY name");
    const jobs = all(
      `SELECT j.* FROM job_cards j LEFT JOIN claims c ON c.job_card_id=j.id
       WHERE c.id IS NULL AND j.status<>'cancelled' ORDER BY j.id DESC LIMIT 50`
    );
    const preJob = req.query.job_card ? get('SELECT * FROM job_cards WHERE id=?', Number(req.query.job_card)) : null;
    const damage = preJob ? get('SELECT * FROM damage_reports WHERE job_card_id=? ORDER BY id DESC', preJob.id) : null;
    const body = `
    <form method="post" action="/claims" class="card form-card">
      ${ui.csrfInput(req)}
      <div class="card-head"><h2>Register an insurance claim</h2><span class="muted small">Claim number issued automatically</span></div>
      <div class="form-grid">
        <label class="field"><span>Linked garage job card</span>
          <select name="job_card_id"><option value="">— No job card —</option>
            ${jobs.map((j) => `<option value="${j.id}" ${preJob?.id === j.id ? 'selected' : ''}>${ui.esc(j.job_no)} · ${ui.esc(j.vehicle_plate)}</option>`).join('')}
          </select><small>Links the accident to the workshop repair</small></label>
        ${ui.field('Vehicle plate', 'vehicle_plate', { required: true, value: preJob?.vehicle_plate || '' })}
        ${ui.field('Policy number', 'policy_no', { required: true, placeholder: 'EIC/2026/00123' })}
        <label class="field"><span>Insurance company</span>
          <select name="insurer_id" required>
            <option value="">— Select —</option>
            ${insurers.map((i) => `<option value="${i.id}">${ui.esc(i.name)}</option>`).join('')}
          </select>
          <small>Manage companies under Insurance → Insurance companies</small></label>
        ${ui.field('Accident date', 'accident_date', { type: 'date', value: damage?.accident_date || ui.today(), required: true })}
        ${ui.field('Accident location', 'accident_location', { value: damage?.location || '', placeholder: 'Sub-city, road, landmark' })}
        ${ui.field('Claimed amount (ETB)', 'claimed_amount', { type: 'number', step: '0.01', min: '0', required: true, value: damage?.estimated_cost || preJob?.estimated_cost || 0 })}
      </div>
      ${ui.textarea('Accident / damage description', 'description', { rows: 3, required: true, value: damage?.description || preJob?.complaint || '' })}
      <div class="form-actions"><a class="btn btn-ghost" href="/claims">Cancel</a>${ui.submit('Register claim')}</div>
    </form>`;
    res.send(ui.layout(req, { title: 'Register Claim', active: 'claims-new', body }));
  });

  r.post('/', (req, res) => {
    if (!insurance(req.user)) return deny(res, 'Only the Insurance account may register a claim.');
    const b = req.body;
    const plate = String(b.vehicle_plate || '').trim().toUpperCase();
    if (!plate) return notify(res, '/claims/new', 'Vehicle plate is required.', 'bad');
    if (!b.insurer_id) return notify(res, '/claims/new', 'Select the insurance company.', 'bad');
    if (!String(b.policy_no || '').trim()) return notify(res, '/claims/new', 'Policy number is required.', 'bad');
    const claimed = Number(b.claimed_amount || 0);
    if (claimed <= 0) return notify(res, '/claims/new', 'Claimed amount must be greater than zero.', 'bad');
    const jobCardId = b.job_card_id ? Number(b.job_card_id) : null;
    const jc = jobCardId ? get('SELECT * FROM job_cards WHERE id=?', jobCardId) : null;
    const damage = jc ? get('SELECT * FROM damage_reports WHERE job_card_id=? ORDER BY id DESC', jc.id) : null;
    const claimNo = nextClaimNo();
    const id = run(
      `INSERT INTO claims (claim_no,policy_no,insurer_id,vehicle_plate,job_card_id,damage_report_id,accident_date,
        accident_location,description,claimed_amount,status,created_by,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      claimNo, String(b.policy_no).trim(), Number(b.insurer_id), plate, jobCardId, damage?.id || null,
      b.accident_date || null, b.accident_location || '', b.description || '', claimed, 'registered', req.user.id, now()
    ).id;
    if (jc) {
      run('UPDATE job_cards SET claim_id=? WHERE id=?', id, jc.id);
      if (damage) run('UPDATE damage_reports SET claim_id=? WHERE id=?', damage.id, damage.id);
    }
    claimLog(id, 'registration', 'created', req.user.id, `Claim ${claimNo} registered`);
    audit(req.user, 'created', 'claims', 'claim', id, `${claimNo} · ${plate} · claimed ${claimed} ETB`, req.ipAddress);
    notify(res, `/claims/${id}`, `Claim ${claimNo} registered. Add the supporting documents next.`);
  });

  /* ---------------------------------------------------------------- */
  /* detail                                                           */
  /* ---------------------------------------------------------------- */
  r.get('/:id', (req, res) => {
    if (!insurance(req.user)) return deny(res, 'The claims register is limited to the Insurance account.');
    const claim = load(Number(req.params.id));
    if (!claim) return res.status(404).send('Claim not found.');
    const docs = all('SELECT d.*, u.full_name AS verifier FROM claim_documents d LEFT JOIN users u ON u.id=d.verified_by WHERE d.claim_id=? ORDER BY d.id', claim.id);
    const assessments = all('SELECT a.*, u.full_name AS assessor FROM claim_assessments a LEFT JOIN users u ON u.id=a.assessor_id WHERE a.claim_id=? ORDER BY a.id DESC', claim.id);
    const exchanges = all('SELECT e.*, u.full_name AS officer FROM claim_exchanges e LEFT JOIN users u ON u.id=e.created_by WHERE e.claim_id=? ORDER BY e.id DESC', claim.id);
    const settlement = get('SELECT s.*, u.full_name AS reconciler FROM settlements s LEFT JOIN users u ON u.id=s.reconciled_by WHERE s.claim_id=? ORDER BY s.id DESC', claim.id);
    const history = claimHistory(claim.id);
    const status = claim.status;
    const closed = ['settled', 'closed', 'rejected'].includes(status);
    const editable = canEdit(req.user) && !closed;

    const mayAssess = ['registered', 'assessed'].includes(status);
    const mayVerifyDocs = !closed;
    const mayVerifyPolicy = ['assessed', 'verified'].includes(status);
    const maySubmit = status === 'verified';
    const maySubmitInsurer = status === 'approved';
    const mayRecordResponse = status === 'submitted';
    const maySettle = status === 'insurer_response';
    const mayReconcile = status === 'settled' && settlement && settlement.status !== 'reconciled';

    const body = `
    <div class="detail-head">
      <div>
        <div class="eyebrow">${ui.esc(claim.claim_no)}${claim.job_no ? ` · from job card ${ui.esc(claim.job_no)}` : ''}</div>
        <h2 class="detail-title">${ui.esc(claim.vehicle_plate)} <span class="muted">· ${ui.esc(claim.insurer_name || 'No insurer')}</span></h2>
        <div class="pills">${ui.badge(status)}<span class="pill">Policy ${ui.esc(claim.policy_no || '—')}</span>${claim.job_card_id ? `<a class="pill-link" href="/garage/${claim.job_card_id}">Open job card →</a>` : ''}</div>
      </div>
      <div class="detail-actions">
        ${maySubmit ? `<form method="post" action="/claims/${claim.id}/submit-approval" class="inline">${ui.csrfInput(req)}${ui.submit('Submit for approval', 'primary')}</form>` : ''}
        ${maySubmitInsurer ? `<form method="post" action="/claims/${claim.id}/submit-insurer" class="inline">${ui.csrfInput(req)}${ui.submit('Submit to insurer', 'primary')}</form>` : ''}
        ${maySettle ? `<form method="post" action="/claims/${claim.id}/reconcile" class="inline">${ui.csrfInput(req)}${ui.submit('Reconcile payment & close', 'secondary')}</form>` : ''}
        ${!closed ? ui.postBtn(req, `/claims/${claim.id}/cancel`, 'Reject claim', 'danger', 'Reject this claim?') : ''}
      </div>
    </div>
    ${stageBar(status)}

    <div class="grid-3">
      <section class="card span-2">
        <div class="card-head"><h2>Claim record</h2><span class="small muted">Registered ${ui.dt(claim.created_at)} by ${ui.esc(claim.creator_name)}</span></div>
        <div class="kv-grid">
          <div><span>Insurance company</span><strong>${ui.esc(claim.insurer_name || '—')}</strong></div>
          <div><span>Insurer contact</span><strong>${ui.esc(claim.insurer_contact || '—')}</strong></div>
          <div><span>Accident date</span><strong>${ui.dOnly(claim.accident_date)}</strong></div>
          <div><span>Accident location</span><strong>${ui.esc(claim.accident_location || '—')}</strong></div>
          <div><span>Claimed amount</span><strong>${ui.money(claim.claimed_amount)}</strong></div>
          <div><span>Assessed repair cost</span><strong>${claim.assessed_amount ? ui.money(claim.assessed_amount) : '—'}</strong></div>
          <div><span>Approved amount</span><strong>${claim.approved_amount ? ui.money(claim.approved_amount) : '—'}</strong></div>
          <div><span>Settled amount</span><strong>${claim.settled_amount ? ui.money(claim.settled_amount) : '—'}</strong></div>
          <div><span>Insurer reference</span><strong>${ui.esc(claim.insurer_reference || '—')}</strong></div>
          <div><span>Submitted to insurer</span><strong>${ui.dt(claim.submitted_at)}</strong></div>
          <div><span>Approved</span><strong>${ui.dt(claim.approved_at)}</strong></div>
          <div><span>Settled</span><strong>${ui.dt(claim.settled_at)}</strong></div>
        </div>
        <p class="description">${ui.esc(claim.description || '')}</p>
      </section>
      <section class="card">
        <div class="card-head"><h2>Approval</h2></div>
        <div class="kv-grid">
          <div><span>Status</span><strong>${ui.badge(status)}</strong></div>
          <div><span>Processing</span><strong>${ui.esc(['registered', 'assessed', 'verified'].includes(status) ? 'Single Insurance officer' : 'Automated — no approval queue')}</strong></div>
          <div><span>Approved amount cap</span><strong>${ui.money(claim.approved_amount || claim.assessed_amount || claim.claimed_amount || 0)}</strong></div>
          <div><span>Settlement</span><strong>${ui.money(claim.settled_amount || 0)}</strong></div>
        </div>
        <p class="tiny muted" style="margin-top:12px">There are no approver levels in this system. Processing is recorded under the single Insurance account and written to the claim history and audit log.</p>
      </section>
    </div>

    <div class="grid-2">
      <section class="card">
        <div class="card-head"><h2>Supporting documents</h2><span class="muted small">${docs.filter((d) => d.status === 'verified').length}/${docs.length} verified</span></div>
        ${docs.length ? `<table class="data compact"><thead><tr><th>Type</th><th>Reference</th><th>Status</th><th>Verified by</th><th></th></tr></thead><tbody>
          ${docs.map((d) => `<tr><td>${ui.esc(d.doc_type)}<div class="tiny muted">${ui.esc(d.doc_name)}</div></td>
            <td class="tiny">${ui.esc(d.notes || '—')}</td><td>${ui.badge(d.status)}</td>
            <td class="tiny">${ui.esc(d.verifier || '—')}<div class="tiny muted">${ui.dOnly(d.verified_at)}</div></td>
            <td>${d.status === 'pending' && mayVerifyDocs ? ui.postBtn(req, `/claims/${claim.id}/document/${d.id}/verify`, 'Verify', 'secondary') : ''}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">No documents attached. At least one verified document is required before verification can be completed.</p>'}
        ${editable ? `<form method="post" action="/claims/${claim.id}/document" class="inline-form">${ui.csrfInput(req)}
          <select name="doc_type">${DOC_TYPES.map((t) => `<option>${ui.esc(t)}</option>`).join('')}</select>
          <input name="doc_name" placeholder="Document reference / file name" required>
          <input name="notes" placeholder="Note (optional)">
          ${ui.submit('Attach', 'secondary')}</form>` : ''}
        ${mayVerifyPolicy ? `<div class="verify-strip">
          <div><strong>Policy verification</strong><div class="tiny muted">${docs.length && docs.every((d) => d.status === 'verified') ? 'All documents verified — confirm the policy with the insurer.' : 'Verify every document before confirming the policy.'}</div></div>
          ${docs.length && docs.every((d) => d.status === 'verified') ? ui.postBtn(req, `/claims/${claim.id}/verify-policy`, 'Verify policy & complete verification', 'primary') : ''}
        </div>` : ''}
      </section>

      <section class="card">
        <div class="card-head"><h2>Damage assessment</h2><span class="muted small">${assessments.length} recorded</span></div>
        ${assessments.length ? `<table class="data compact"><thead><tr><th>Assessment</th><th class="right">Repair cost</th><th>Assessor</th><th>Date</th></tr></thead><tbody>
          ${assessments.map((a) => `<tr><td>${ui.esc(a.damage_summary)}</td><td class="right">${ui.money(a.repair_cost)}</td><td class="tiny">${ui.esc(a.assessor)}</td><td class="tiny">${ui.dOnly(a.created_at)}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">No assessment recorded.</p>'}
        ${mayAssess ? `<form method="post" action="/claims/${claim.id}/assess" class="stack">${ui.csrfInput(req)}
          ${ui.textarea('Damage summary', 'damage_summary', { rows: 2, required: true })}
          ${ui.field('Assessed repair cost (ETB)', 'repair_cost', { type: 'number', step: '0.01', min: '0', required: true, value: claim.assessed_amount || claim.claimed_amount })}
          ${ui.submit('Record assessment', 'primary')}</form>` : ''}
      </section>
    </div>

    <div class="grid-2">
      <section class="card">
        <div class="card-head"><h2>Insurer exchange</h2></div>
        ${exchanges.length ? `<table class="data compact"><thead><tr><th>Direction</th><th>Type</th><th>Reference</th><th>Status</th><th>Officer</th><th>Date</th></tr></thead><tbody>
          ${exchanges.map((e) => `<tr><td>${ui.badge(e.direction === 'outbound' ? 'sent' : 'received')}</td><td>${ui.esc(ui.statusLabel(e.type))}</td>
            <td class="tiny">${ui.esc(e.reference || '—')}<div class="tiny muted">${ui.esc(e.notes || '')}</div></td><td>${ui.badge(e.status)}</td>
            <td class="tiny">${ui.esc(e.officer || '—')}</td><td class="tiny">${ui.dOnly(e.created_at)}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">No exchange with the insurer yet.</p>'}
        ${mayRecordResponse ? `<form method="post" action="/claims/${claim.id}/response" class="stack response-form">${ui.csrfInput(req)}
          <h4>Record insurer response</h4>
          <div class="form-grid">
            ${ui.select('Outcome', 'outcome', [{ value: 'approved', label: 'Approved in full' }, { value: 'partial', label: 'Partially approved' }, { value: 'rejected', label: 'Rejected by insurer' }], { required: true })}
            ${ui.field('Payable amount (ETB)', 'amount', { type: 'number', step: '0.01', min: '0', value: claim.approved_amount || claim.assessed_amount || claim.claimed_amount })}
            ${ui.field('Insurer reference', 'reference', { required: true, placeholder: 'Insurer claim reference' })}
          </div>
          ${ui.textarea('Notes', 'notes', { rows: 2 })}
          ${ui.submit('Record response', 'primary')}</form>` : ''}
      </section>

      <section class="card">
        <div class="card-head"><h2>Settlement</h2>${settlement ? ui.badge(settlement.status) : ''}</div>
        ${settlement ? `<div class="kv-grid">
          <div><span>Settlement amount</span><strong>${ui.money(settlement.amount)}</strong></div>
          <div><span>Payment reference</span><strong>${ui.esc(settlement.payment_ref || '—')}</strong></div>
          <div><span>Status</span><strong>${ui.statusLabel(settlement.status)}</strong></div>
          <div><span>Reconciled by</span><strong>${ui.esc(settlement.reconciler || '—')}</strong></div>
          <div><span>Reconciled at</span><strong>${ui.dt(settlement.reconciled_at)}</strong></div>
          <div><span>Claim status</span><strong>${ui.badge(status)}</strong></div>
        </div>` : '<p class="muted small">No settlement processed yet.</p>'}
        ${maySettle ? `<form method="post" action="/claims/${claim.id}/settle" class="stack">${ui.csrfInput(req)}
          <div class="form-grid">
            ${ui.field('Settlement amount (ETB)', 'amount', { type: 'number', step: '0.01', min: '0', required: true, value: claim.approved_amount || claim.assessed_amount || 0, hint: `Maximum: ${ui.money(claim.approved_amount || claim.assessed_amount || 0)}` })}
            ${ui.field('Payment reference', 'payment_ref', { required: true, placeholder: 'Bank / cheque reference' })}
          </div>
          ${ui.submit('Process settlement', 'primary')}</form>` : ''}
        ${mayReconcile ? `<form method="post" action="/claims/${claim.id}/reconcile" class="inline">${ui.csrfInput(req)}${ui.submit('Reconcile payment & close claim', 'secondary')}</form>` : ''}
      </section>
    </div>

    <section class="card">
      <div class="card-head"><h2>Claim history</h2><span class="muted small">Registration · assessment · verification · exchange · settlement · rejection</span></div>
      ${ui.timeline(history, { actorField: 'actor_name', actionField: 'action', noteField: 'comment', atField: 'created_at', stageField: 'stage' })}
    </section>

    ${editable ? `<section class="card">
      <div class="card-head"><h2>Add an internal note</h2></div>
      <form method="post" action="/claims/${claim.id}/note" class="inline-form">${ui.csrfInput(req)}
        <input name="comment" placeholder="Note for the claim file" required>${ui.submit('Add note', 'secondary')}</form>
    </section>` : ''}`;
    res.send(ui.layout(req, { title: `Claim ${claim.claim_no}`, active: 'claims', body, wide: true }));
  });

  /* ---------------------------------------------------------------- */
  /* actions                                                          */
  /* ---------------------------------------------------------------- */
  const loadClaim = (req, res) => {
    const claim = load(Number(req.params.id));
    if (!claim) {
      res.status(404).send('Claim not found.');
      return null;
    }
    if (!insurance(req.user)) {
      deny(res, 'The claims register is limited to the Insurance account.');
      return null;
    }
    return claim;
  };

  r.post('/:id/document', (req, res) => {
    const claim = loadClaim(req, res);
    if (!claim) return;
    const name = String(req.body.doc_name || '').trim();
    if (!name) return notify(res, `/claims/${claim.id}`, 'Enter a document reference.', 'bad');
    run(
      'INSERT INTO claim_documents (claim_id,doc_type,doc_name,status,notes,created_at) VALUES (?,?,?,?,?,?)',
      claim.id, String(req.body.doc_type || 'Other supporting document'), name, 'pending', String(req.body.notes || ''), now()
    );
    claimLog(claim.id, 'documentation', 'document_attached', req.user.id, `${req.body.doc_type}: ${name}`);
    audit(req.user, 'document_attached', 'claims', 'claim', claim.id, name, req.ipAddress);
    notify(res, `/claims/${claim.id}`, 'Document attached. Verification is required before verification can be completed.');
  });

  r.post('/:id/document/:docId/verify', (req, res) => {
    const claim = loadClaim(req, res);
    if (!claim) return;
    const doc = get('SELECT * FROM claim_documents WHERE id=? AND claim_id=?', Number(req.params.docId), claim.id);
    if (!doc) return notify(res, `/claims/${claim.id}`, 'Document not found.', 'bad');
    run("UPDATE claim_documents SET status='verified', verified_by=?, verified_at=? WHERE id=?", req.user.id, now(), doc.id);
    claimLog(claim.id, 'verification', 'document_verified', req.user.id, `${doc.doc_type}: ${doc.doc_name}`);
    audit(req.user, 'document_verified', 'claims', 'claim', claim.id, doc.doc_name, req.ipAddress);
    notify(res, `/claims/${claim.id}`, 'Document verified.');
  });

  r.post('/:id/assess', (req, res) => {
    const claim = loadClaim(req, res);
    if (!claim) return;
    if (!['registered', 'assessed'].includes(claim.status)) return notify(res, `/claims/${claim.id}`, 'Assessment is no longer open for this claim.', 'bad');
    const cost = Number(req.body.repair_cost || 0);
    if (cost < 0) return notify(res, `/claims/${claim.id}`, 'Repair cost cannot be negative.', 'bad');
    run(
      'INSERT INTO claim_assessments (claim_id,damage_summary,repair_cost,assessor_id,created_at) VALUES (?,?,?,?,?)',
      claim.id, String(req.body.damage_summary || ''), cost, req.user.id, now()
    );
    run("UPDATE claims SET assessed_amount=?, status=CASE WHEN status='registered' THEN 'assessed' ELSE status END WHERE id=?", cost, claim.id);
    claimLog(claim.id, 'assessment', 'assessed', req.user.id, `Repair cost assessed at ${cost} ETB`);
    audit(req.user, 'assessed', 'claims', 'claim', claim.id, `Assessed ${cost} ETB`, req.ipAddress);
    notify(res, `/claims/${claim.id}`, 'Assessment recorded.');
  });

  r.post('/:id/verify-policy', (req, res) => {
    const claim = loadClaim(req, res);
    if (!claim) return;
    const docs = all('SELECT * FROM claim_documents WHERE claim_id=?', claim.id);
    if (!docs.length) return notify(res, `/claims/${claim.id}`, 'Attach at least one supporting document first.', 'bad');
    if (docs.some((d) => d.status !== 'verified')) return notify(res, `/claims/${claim.id}`, 'Every document must be verified first.', 'bad');
    if (!['assessed', 'verified'].includes(claim.status)) return notify(res, `/claims/${claim.id}`, 'The claim must be assessed before verification.', 'bad');
    run("UPDATE claims SET status='verified' WHERE id=?", claim.id);
    claimLog(claim.id, 'verification', 'policy_verified', req.user.id, `Policy ${claim.policy_no} confirmed against ${claim.insurer_name}`);
    audit(req.user, 'policy_verified', 'claims', 'claim', claim.id, `Policy ${claim.policy_no}`, req.ipAddress);
    notify(res, `/claims/${claim.id}`, 'Documents and policy verified. Submit the claim for approval.');
  });

  r.post('/:id/submit-approval', (req, res) => {
    const claim = loadClaim(req, res);
    if (!claim) return;
    if (claim.status !== 'verified') return notify(res, `/claims/${claim.id}`, 'The claim must be verified before approval.', 'bad');
    // No approver levels: processing is done by the single Insurance account.
    run("UPDATE claims SET status='approved', approved_amount=COALESCE(assessed_amount,claimed_amount), approved_at=? WHERE id=?", now(), claim.id);
    claimLog(claim.id, 'approval', 'approved', req.user.id, 'Approved by the single Insurance role');
    audit(req.user, 'approved', 'claims', 'claim', claim.id, `Approved ${claim.claimed_amount} ETB`, req.ipAddress);
    notify(res, `/claims/${claim.id}`, 'Claim approved. Submit it to the insurer.');
  });

  r.post('/:id/submit-insurer', (req, res) => {
    const claim = loadClaim(req, res);
    if (!claim) return;
    if (claim.status !== 'approved') return notify(res, `/claims/${claim.id}`, 'Only an approved claim can be submitted to the insurer.', 'bad');
    if (!claim.insurer_id) return notify(res, `/claims/${claim.id}`, 'No insurer is linked to this claim.', 'bad');
    const sent = all('SELECT COUNT(*) n FROM claim_documents WHERE claim_id=?', claim.id)[0].n;
    run(
      "INSERT INTO claim_exchanges (claim_id,insurer_id,direction,type,reference,notes,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      claim.id, claim.insurer_id, 'outbound', 'claim_submission', claim.claim_no,
      `Claim and ${sent} supporting documents sent`, 'sent', req.user.id, now()
    );
    run("UPDATE claims SET status='submitted', submitted_at=? WHERE id=?", now(), claim.id);
    claimLog(claim.id, 'integration', 'submitted_to_insurer', req.user.id, claim.insurer_name);
    audit(req.user, 'claim_submitted', 'claims', 'claim', claim.id, `${claim.claim_no} → ${claim.insurer_name}`, req.ipAddress);
    notify(res, `/claims/${claim.id}`, 'Claim submitted to the insurer.');
  });

  r.post('/:id/response', (req, res) => {
    const claim = loadClaim(req, res);
    if (!claim) return;
    if (claim.status !== 'submitted') return notify(res, `/claims/${claim.id}`, 'There is no outstanding submission for this claim.', 'bad');
    const outcome = ['approved', 'partial', 'rejected'].includes(req.body.outcome) ? req.body.outcome : 'approved';
    const reference = String(req.body.reference || '').trim();
    if (!reference) return notify(res, `/claims/${claim.id}`, 'Enter the insurer reference.', 'bad');
    let amount = Number(req.body.amount || 0);
    if (outcome === 'rejected') amount = 0;
    const approvedCap = Number(claim.approved_amount || claim.assessed_amount || claim.claimed_amount || 0);
    if (amount > approvedCap) return notify(res, `/claims/${claim.id}`, `The payable amount cannot exceed the approved amount of ${ui.money(approvedCap)}.`, 'bad');
    run(
      "INSERT INTO claim_exchanges (claim_id,insurer_id,direction,type,reference,notes,status,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      claim.id, claim.insurer_id, 'inbound', 'insurer_response', reference,
      `${ui.statusLabel(outcome)} · payable ${amount} ETB${req.body.notes ? ' · ' + req.body.notes : ''}`, 'received', req.user.id, now()
    );
    run(
      "UPDATE claims SET status=?, approved_amount=?, insurer_reference=? WHERE id=?",
      outcome === 'rejected' ? 'rejected' : 'insurer_response', amount, reference, claim.id
    );
    claimLog(claim.id, 'integration', outcome === 'rejected' ? 'insurer_rejected' : 'insurer_responded', req.user.id, `${reference} · ${amount} ETB`);
    audit(req.user, 'insurer_response_recorded', 'claims', 'claim', claim.id, `${outcome} · ${amount} ETB · ${reference}`, req.ipAddress);
    notify(res, `/claims/${claim.id}`, `Insurer response recorded (${ui.statusLabel(outcome)}).`, outcome === 'rejected' ? 'warn' : 'ok');
  });

  r.post('/:id/settle', (req, res) => {
    const claim = loadClaim(req, res);
    if (!claim) return;
    if (claim.status !== 'insurer_response') return notify(res, `/claims/${claim.id}`, 'A settlement requires an insurer response.', 'bad');
    const amount = Number(req.body.amount || 0);
    const cap = Number(claim.approved_amount || claim.assessed_amount || claim.claimed_amount || 0);
    if (amount <= 0) return notify(res, `/claims/${claim.id}`, 'Enter the settlement amount.', 'bad');
    if (amount > cap) return notify(res, `/claims/${claim.id}`, `Settlement cannot exceed the approved amount of ${ui.money(cap)}.`, 'bad');
    const ref = String(req.body.payment_ref || '').trim();
    if (!ref) return notify(res, `/claims/${claim.id}`, 'Enter the payment reference.', 'bad');
    run(
      "INSERT INTO settlements (claim_id,amount,payment_ref,status,created_at) VALUES (?,?,?,?,?)",
      claim.id, amount, ref, 'pending', now()
    );
    run("UPDATE claims SET status='settled', settled_amount=?, settled_at=? WHERE id=?", amount, now(), claim.id);
    claimLog(claim.id, 'settlement', 'settled', req.user.id, `${amount} ETB · ${ref}`);
    audit(req.user, 'settled', 'claims', 'claim', claim.id, `${amount} ETB · ${ref}`, req.ipAddress);
    notify(res, `/claims/${claim.id}`, 'Settlement processed.');
  });

  r.post('/:id/reconcile', (req, res) => {
    const claim = loadClaim(req, res);
    if (!claim) return;
    const s = get('SELECT * FROM settlements WHERE claim_id=? ORDER BY id DESC', claim.id);
    if (!s) return notify(res, `/claims/${claim.id}`, 'No settlement to reconcile.', 'bad');
    run("UPDATE settlements SET status='reconciled', reconciled_by=?, reconciled_at=? WHERE id=?", req.user.id, now(), s.id);
    run("UPDATE claims SET status='closed' WHERE id=?", claim.id);
    claimLog(claim.id, 'reconciliation', 'reconciled', req.user.id, `Settlement ${s.payment_ref} reconciled`);
    audit(req.user, 'payment_reconciled', 'claims', 'claim', claim.id, `Settlement ${s.payment_ref}`, req.ipAddress);
    notify(res, `/claims/${claim.id}`, 'Payment reconciled and the claim closed.');
  });

  r.post('/:id/cancel', (req, res) => {
    const claim = loadClaim(req, res);
    if (!claim) return;
    if (['settled', 'closed'].includes(claim.status)) return notify(res, `/claims/${claim.id}`, 'A settled or closed claim cannot be rejected.', 'bad');
    const reason = String(req.body.reason || '').trim();
    if (!reason) return notify(res, `/claims/${claim.id}`, 'A rejection reason is required.', 'bad');
    run("UPDATE claims SET status='rejected' WHERE id=?", claim.id);
    claimLog(claim.id, 'registration', 'rejected', req.user.id, reason);
    audit(req.user, 'claim_rejected', 'claims', 'claim', claim.id, reason, req.ipAddress);
    notify(res, `/claims/${claim.id}`, 'Claim rejected.');
  });

  r.post('/:id/note', (req, res) => {
    const claim = loadClaim(req, res);
    if (!claim) return;
    const comment = String(req.body.comment || '').trim();
    if (!comment) return notify(res, `/claims/${claim.id}`, 'Enter a note.', 'bad');
    claimLog(claim.id, 'note', 'note_added', req.user.id, comment);
    audit(req.user, 'note_added', 'claims', 'claim', claim.id, comment, req.ipAddress);
    notify(res, `/claims/${claim.id}`, 'Note added to the claim file.');
  });

  return r;
}

module.exports = claimRoutes;
