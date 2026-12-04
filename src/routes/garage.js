'use strict';
const express = require('express');
const { all, get, run, now } = require('../db');
const { permissions, unitKeyFor, isRepairUnit, isInspection, isRecords } = require('../auth');
const {
  audit, settings, startApproval, approvalRows, approvalProgress, nextJobNo,
  jobPartsTotal, jobCardCost,
} = require('../workflow');
const ui = require('../ui');
const flow = require('../flow');
const sms = require('../sms');

const GAR = get("SELECT * FROM departments WHERE code='GAR'");
const PART_STATUS = ['requested', 'issued', 'returned'];
const JOB_STATUS = ['registered', 'assigned', 'in_progress', 'awaiting_review', 'awaiting_qc', 'completed', 'released', 'collected', 'archived', 'cancelled'];

/** Guidance shown under the workflow tracker for the current stage. */
const FLOW_NOTE = {
  approval: 'The value approval chain must complete before the repair units accept their work orders.',
  department_work: 'Each repair unit accepts its work order, performs the repair and submits a completion report.',
  control_review: 'The Inspection and Control Unit reviews the completion reports and decides whether all work is completed.',
  final_inspection: 'All completion reports are accepted. Record the final inspection.',
  release: 'The vehicle passed the final inspection. Approve the release; the owner is notified by SMS.',
  notification: 'The release is approved. Record the vehicle collection once the owner arrives.',
  collection: 'The vehicle was collected. Archive the complete vehicle history.',
  archive: 'The complete vehicle history is archived.',
  cancelled: 'This job card was cancelled.',
  unknown: '',
};

const NEXT_ACTION = {
  approval: 'Awaiting value approval',
  department_work: 'Department repair work',
  control_review: 'Inspection and Control review',
  final_inspection: 'Final inspection',
  release: 'Approve vehicle release',
  notification: 'Send SMS / vehicle collection',
  collection: 'Archive vehicle history',
  archive: 'Archive closed',
  cancelled: 'Cancelled',
};
const TASK_STATUS = ['open', 'done'];

module.exports = function garageRoutes({ notify }) {
  const r = express.Router();

  const deny = (res, msg = 'You do not have permission to perform this action.') => res.status(403).send(msg);

  const techUsers = () =>
    all(
      `SELECT u.id, u.full_name, u.position FROM users u
       WHERE u.active=1 AND u.role IN ('mechanical','body_paint','upholstery','electrical')
       ORDER BY u.full_name`
    );
  const load = (id) =>
    get(
      `SELECT j.*, w.name AS workshop_name, w.type AS workshop_type,
              t.full_name AS technician_name, c.full_name AS creator_name
       FROM job_cards j LEFT JOIN workshops w ON w.id=j.workshop_id
       LEFT JOIN users t ON t.id=j.technician_id LEFT JOIN users c ON c.id=j.created_by
       WHERE j.id=?`,
      id
    );

  const canCreate = (u) => isRecords(u) || isInspection(u);
  const canEditGarage = (u) => isRecords(u) || isInspection(u);
  const ownsUnit = (u, jc) =>
    !isRepairUnit(u) ||
    Boolean(get('SELECT id FROM job_departments WHERE job_card_id=? AND unit_key=?', jc.id, unitKeyFor(u)));

  /* ---------------------------------------------------------------- */
  /* register                                                         */
  /* ---------------------------------------------------------------- */
  r.get('/', (req, res) => {
    if (isRepairUnit(req.user)) return res.redirect('/garage/unit');
    if (!isInspection(req.user) && !isRecords(req.user)) {
      return deny(res, 'The job card register is limited to Inspection & Control and Garage Records.');
    }
    const sc = require('../auth').scopeSql(req.user, 'j');
    const q = String(req.query.q || '').trim();
    const status = String(req.query.status || '');
    const workshop = Number(req.query.workshop || 0);
    const where = [sc.sql];
    const params = [...sc.params];
    if (q) {
      where.push('(j.job_no LIKE ? OR j.vehicle_plate LIKE ? OR j.complaint LIKE ?)');
      params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (status) {
      where.push('j.status=?');
      params.push(status);
    }
    if (workshop) {
      where.push('j.workshop_id=?');
      params.push(workshop);
    }
    const rows = all(
      `SELECT j.*, w.name AS workshop_name, t.full_name AS technician_name
       FROM job_cards j LEFT JOIN workshops w ON w.id=j.workshop_id
       LEFT JOIN users t ON t.id=j.technician_id
       WHERE ${where.join(' AND ')} ORDER BY j.id DESC LIMIT 300`,
      ...params
    );
    const openCount = get(`SELECT COUNT(*) n FROM job_cards j WHERE j.status NOT IN ('released','collected','archived','cancelled') AND ${sc.sql}`, ...sc.params).n;
    const pendingApproval = get(`SELECT COUNT(*) n FROM job_cards j WHERE j.approval_status='pending' AND ${sc.sql}`, ...sc.params).n;
    const inWorkshop = get(`SELECT COUNT(*) n FROM job_cards j WHERE j.status='in_progress' AND ${sc.sql}`, ...sc.params).n;
    const monthCost = get(
      `SELECT COALESCE(SUM(actual_cost),0) n FROM job_cards j WHERE j.status='released'
       AND strftime('%Y-%m', j.released_at)=strftime('%Y-%m','now') AND ${sc.sql}`,
      ...sc.params
    ).n;
    const workshops = all('SELECT * FROM workshops ORDER BY id');
    const body = `
    <div class="kpi-row">
      ${ui.kpi('Open job cards', ui.num(openCount), 'Registered, assigned, in progress or awaiting QC')}
      ${ui.kpi('In the workshop', ui.num(inWorkshop), 'Active repairs', 'accent')}
      ${ui.kpi('Awaiting approval', ui.num(pendingApproval), 'Value above the first threshold', pendingApproval ? 'gold' : '')}
      ${ui.kpi('Released this month', ui.money(monthCost), 'Actual repair cost released')}
    </div>
    <section class="card">
      <div class="card-head"><h2>Job cards</h2>
        ${canCreate(req.user) ? '<a class="btn btn-primary" href="/garage/new">＋ New job card</a>' : ''}</div>
      <form method="get" action="/garage" class="filter-bar">
        <input name="q" value="${ui.esc(q)}" placeholder="Search job number, plate or complaint">
        <select name="status"><option value="">All statuses</option>${JOB_STATUS.map((s) => `<option value="${s}" ${s === status ? 'selected' : ''}>${ui.statusLabel(s)}</option>`).join('')}</select>
        <select name="workshop"><option value="">All workshops</option>${workshops.map((w) => `<option value="${w.id}" ${Number(w.id) === workshop ? 'selected' : ''}>${ui.esc(w.name)}</option>`).join('')}</select>
        <button class="btn btn-secondary" type="submit">Filter</button>
        <a class="link" href="/garage">Reset</a>
      </form>
      ${rows.length ? `<table class="data"><thead><tr><th>Job card</th><th>Vehicle</th><th>Complaint</th><th>Workshop / technician</th><th>Status</th><th class="right">Est. cost</th><th>Created</th></tr></thead><tbody>
        ${rows.map((j) => `<tr onclick="location.href='/garage/${j.id}'" class="clickable">
          <td><strong>${ui.esc(j.job_no)}</strong><div class="tiny muted">${ui.esc(j.request_source)}</div></td>
          <td>${ui.esc(j.vehicle_plate)}<div class="tiny muted">${ui.esc(j.vehicle_model || '')}</div></td>
          <td class="truncate">${ui.esc(j.complaint)}</td>
          <td>${ui.esc(j.workshop_name || 'Unassigned')}<div class="tiny muted">${ui.esc(j.technician_name || 'No technician')}</div></td>
          <td>${ui.badge(j.status)}<div class="tiny">${ui.badge(j.approval_status)}</div></td>
          <td class="right">${ui.money(j.estimated_cost)}</td>
          <td class="tiny">${ui.dOnly(j.created_at)}</td></tr>`).join('')}
      </tbody></table>` : ui.emptyState('No job cards found', q || status || workshop ? 'Adjust the filters to widen the search.' : 'Register the first vehicle repair to begin the workshop workflow.', canCreate(req.user) ? '<a class="btn btn-primary" href="/garage/new">New job card</a>' : '')}
    </section>`;
    res.send(ui.layout(req, { title: 'Garage Management · Job Cards', active: 'garage', body, wide: true }));
  });

  r.get('/new', (req, res) => {
    if (!canCreate(req.user)) return deny(res, 'Only Garage Records and Inspection & Control may register a job card.');
    const workshops = all('SELECT * FROM workshops WHERE active=1 ORDER BY id');
    const entryChecklistForm = isInspection(req.user)
      ? `<fieldset class="checklist-panel"><legend>Car entry checklist <span class="muted small">Checked at reception and kept on the job card</span></legend>
        <div class="checklist-grid">${flow.ENTRY_CHECKLIST.map((item) => `<label class="check"><input type="checkbox" name="entry_check" value="${ui.esc(item)}"> ${ui.esc(item)}</label>`).join('')}</div>
      </fieldset>`
      : '';
    const body = `
    <form method="post" action="/garage" class="card form-card">
      ${ui.csrfInput(req)}
      <div class="card-head"><h2>Register a vehicle repair</h2><span class="muted small">A job number is issued automatically</span></div>
      <div class="form-grid">
        ${ui.field('Vehicle plate', 'vehicle_plate', { placeholder: 'EPF-2107', required: true })}
        ${ui.field('Make / model', 'vehicle_model', { placeholder: 'Toyota Hilux' })}
        ${ui.field('Owner name', 'owner_name', { placeholder: 'Sgt. Dawit Alemu', hint: 'The officer or driver notified when the vehicle is ready' })}
        ${ui.field('Owner phone', 'owner_phone', { placeholder: '0911 234 567', hint: 'Used for the SMS notification after the final inspection' })}
        ${ui.select('Request source', 'request_source', ['Patrol Unit', 'Accident Recovery', 'Internal Workshop', 'Other'], { required: true, value: 'Internal Workshop' })}
        ${ui.select('Priority', 'priority', [{ value: 'low', label: 'Low' }, { value: 'normal', label: 'Normal' }, { value: 'high', label: 'High' }, { value: 'critical', label: 'Critical' }], { value: 'normal' })}
        ${ui.field('Estimated repair cost (ETB)', 'estimated_cost', { type: 'number', step: '0.01', min: '0', value: '0', required: true, hint: 'Authorised by role when the job card is registered; no approval levels' })}
        ${ui.select('Workshop (optional)', 'workshop_id', workshops.map((w) => ({ value: w.id, label: w.name })), { placeholder: 'Assign later' })}
        ${ui.select('Technician (optional)', 'technician_id', techUsers().map((u) => ({ value: u.id, label: `${u.full_name} · ${u.position || ''}` })), { placeholder: 'Assign later' })}
      </div>
      ${ui.textarea('Complaint / reported fault', 'complaint', { required: true, rows: 3, placeholder: 'Describe the reported fault, accident damage or service request' })}
      ${ui.textarea('Notes', 'notes', { rows: 2, placeholder: 'Additional instructions for the workshop' })}
      ${entryChecklistForm}
      <div class="form-actions"><a class="btn btn-ghost" href="/garage">Cancel</a>${ui.submit('Register job card')}</div>
    </form>`;
    res.send(ui.layout(req, { title: 'New Job Card', active: 'garage-new', body }));
  });

  r.post('/', (req, res) => {
    if (!canCreate(req.user)) return deny(res, 'Not authorized to register a job card.');
    const body = req.body;
    let vehicle = body.vehicle_id ? get('SELECT * FROM vehicles WHERE id=?', Number(body.vehicle_id)) : null;
    let plate = (vehicle?.plate || String(body.vehicle_plate || '').trim().toUpperCase()).trim();
    if (!plate) return notify(res, '/garage/new', 'Select a vehicle or enter a plate number.', 'bad');
    const ownerName = String(body.owner_name || '').trim();
    const ownerPhone = String(body.owner_phone || '').trim();
    if (!vehicle) {
      vehicle = get('SELECT * FROM vehicles WHERE plate=?', plate);
      if (!vehicle) {
        const id = run(
          'INSERT INTO vehicles (plate,make,model,status,owner_name,owner_phone) VALUES (?,?,?,?,?,?)',
          plate, body.vehicle_model || '', body.vehicle_model || '', 'available', ownerName, ownerPhone
        ).id;
        vehicle = get('SELECT * FROM vehicles WHERE id=?', id);
      }
    }
    if (ownerName || ownerPhone) {
      run(
        `UPDATE vehicles SET owner_name=COALESCE(NULLIF(?,''),owner_name), owner_phone=COALESCE(NULLIF(?,''),owner_phone) WHERE id=?`,
        ownerName, ownerPhone, vehicle.id
      );
    }
    const complaint = String(body.complaint || '').trim();
    if (!complaint) return notify(res, '/garage/new', 'A complaint description is required.', 'bad');
    const cost = Number(body.estimated_cost || 0);
    if (cost < 0) return notify(res, '/garage/new', 'Estimated cost cannot be negative.', 'bad');
    const workshopId = body.workshop_id ? Number(body.workshop_id) : null;
    const technicianId = body.technician_id ? Number(body.technician_id) : null;
    const jobNo = nextJobNo();
    const id = run(
      `INSERT INTO job_cards (job_no,vehicle_id,vehicle_plate,vehicle_model,complaint,request_source,
        workshop_id,technician_id,priority,status,estimated_cost,labour_hours,notes,department_id,created_by,created_at,
        owner_name,owner_phone)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      jobNo, vehicle.id, plate, body.vehicle_model || `${vehicle.make || ''} ${vehicle.model || ''}`.trim(),
      complaint, body.request_source || 'Fleet Management', workshopId, technicianId,
      ['low', 'normal', 'high', 'critical'].includes(body.priority) ? body.priority : 'normal',
      'registered', cost, 0, body.notes || '', GAR.id, req.user.id, now(),
      ownerName || vehicle.owner_name || null, ownerPhone || vehicle.owner_phone || null
    ).id;
    if (isInspection(req.user)) {
      const checkedEntry = [].concat(body.entry_check || [])
        .flatMap((v) => String(v).split(','))
        .map((v) => v.trim())
        .filter(Boolean);
      flow.saveChecklist(id, 'entry', checkedEntry, req.user);
    }
    const outcome = startApproval('job_card', id, cost, { actor: req.user });
    run('UPDATE job_cards SET approval_status=?, approved_amount=? WHERE id=?', outcome === 'auto' ? 'approved' : 'pending', outcome === 'auto' ? cost : null, id);
    if (outcome === 'auto') flow.ensureWorkflow({ id });
    audit(req.user, 'created', 'garage', 'job_card', id, `${jobNo} · ${plate} · estimated ${cost} ETB · approval ${outcome}`, req.ipAddress);
    if (workshopId) run("UPDATE vehicles SET status='in_workshop' WHERE id=?", vehicle.id);
    notify(res, `/garage/${id}`, `Job card ${jobNo} registered.${outcome === 'auto' ? ' Auto-approved below the threshold.' : ' Sent for departmental approval.'}`);
  });

  /* ---------------------------------------------------------------- */
  /* workshops & parts                                                */
  /* ---------------------------------------------------------------- */
  r.get('/workshops', (req, res) => {
    const workshops = all('SELECT * FROM workshops ORDER BY id');
    const jobs = (wid) =>
      all(
        `SELECT j.*, t.full_name AS technician_name FROM job_cards j LEFT JOIN users t ON t.id=j.technician_id
         WHERE j.workshop_id=? ORDER BY j.id DESC LIMIT 8`,
        wid
      );
    const sc = require('../auth').scopeSql(req.user, 'j');
    const body = `
    <div class="kpi-row">
      ${workshops.map((w) => {
        const open = get(`SELECT COUNT(*) n FROM job_cards j WHERE j.workshop_id=? AND j.status NOT IN ('released','cancelled') AND ${sc.sql}`, w.id, ...sc.params).n;
        return ui.kpi(w.name, ui.num(open), `${ui.esc(w.type)} workshop · capacity ${w.capacity}`);
      }).join('')}
    </div>
    <div class="grid-2">
      ${workshops.map((w) => {
        const rows = jobs(w.id);
        return `<section class="card"><div class="card-head"><h2>${ui.esc(w.name)}</h2><span class="muted small">${ui.esc(w.type)}</span></div>
        ${rows.length ? `<table class="data compact"><thead><tr><th>Job</th><th>Vehicle</th><th>Status</th><th>Technician</th></tr></thead><tbody>
          ${rows.map((j) => `<tr><td><a href="/garage/${j.id}">${ui.esc(j.job_no)}</a></td><td>${ui.esc(j.vehicle_plate)}</td><td>${ui.badge(j.status)}</td><td class="tiny">${ui.esc(j.technician_name || '—')}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">No jobs assigned to this workshop.</p>'}
        </section>`;
      }).join('')}
    </div>`;
    res.send(ui.layout(req, { title: 'Workshops', active: 'workshops', body, wide: true }));
  });

  r.get('/parts', (req, res) => {
    const sc = require('../auth').scopeSql(req.user, 'j');
    const status = String(req.query.status || '');
    const params = [...sc.params];
    let where = sc.sql;
    if (status) {
      where += ' AND jp.status=?';
      params.push(status);
    }
    const rows = all(
      `SELECT jp.*, j.job_no, j.vehicle_plate, u.full_name AS requester
       FROM job_parts jp JOIN job_cards j ON j.id=jp.job_card_id LEFT JOIN users u ON u.id=jp.requested_by
       WHERE ${where} ORDER BY CASE jp.status WHEN 'requested' THEN 0 WHEN 'issued' THEN 1 ELSE 2 END, jp.id DESC LIMIT 200`,
      ...params
    );
    const stock = all('SELECT * FROM parts ORDER BY (stock <= min_stock) DESC, name');
    const canIssue = req.user.role === 'garage_records';
    const body = `
    <section class="card">
      <div class="card-head"><h2>Workshop parts requests</h2><span class="muted small">Linked to Spare Parts Management and Warehouse issuing</span></div>
      <form method="get" class="filter-bar"><select name="status"><option value="">All statuses</option>${PART_STATUS.map((s) => `<option value="${s}" ${s === status ? 'selected' : ''}>${ui.statusLabel(s)}</option>`).join('')}</select><button class="btn btn-secondary">Filter</button><a class="link" href="/garage/parts">Reset</a></form>
      ${rows.length ? `<table class="data"><thead><tr><th>Job card</th><th>Vehicle</th><th>Part</th><th class="center">Qty</th><th class="right">Unit price</th><th class="right">Line total</th><th>Status</th><th>Requested by</th><th></th></tr></thead><tbody>
        ${rows.map((p) => `<tr><td><a href="/garage/${p.job_card_id}">${ui.esc(p.job_no)}</a></td><td>${ui.esc(p.vehicle_plate)}</td>
          <td>${ui.esc(p.part_name)}</td><td class="center">${ui.num(p.qty)}</td><td class="right">${ui.money(p.unit_price)}</td>
          <td class="right">${ui.money(p.qty * p.unit_price)}</td><td>${ui.badge(p.status)}</td><td class="tiny">${ui.esc(p.requester || '—')}</td>
          <td>${p.status === 'requested' && canIssue ? ui.postBtn(req, `/garage/${p.job_card_id}/part/${p.id}/issue`, 'Issue from store', 'primary') : ''}</td></tr>`).join('')}
      </tbody></table>` : ui.emptyState('No parts requests', 'Requests raised from a job card appear here for checking and issuing.')}
    </section>
    <section class="card">
      <div class="card-head"><h2>Parts availability</h2><span class="muted small">Minimum stock alerts</span></div>
      <table class="data compact"><thead><tr><th>Code</th><th>Part</th><th>Category</th><th class="right">Unit price</th><th class="center">In stock</th><th class="center">Minimum</th><th>Availability</th></tr></thead><tbody>
        ${stock.map((p) => `<tr><td>${ui.esc(p.code)}</td><td>${ui.esc(p.name)}</td><td>${ui.esc(p.category || '—')}</td>
          <td class="right">${ui.money(p.unit_price)}</td><td class="center">${ui.num(p.stock)}</td><td class="center">${ui.num(p.min_stock)}</td>
          <td>${p.stock <= 0 ? ui.badge('cancelled', '') .replace('Cancelled', 'Out of stock') : p.stock <= p.min_stock ? ui.badge('negative').replace('Negative', 'Below minimum') : ui.badge('available')}</td></tr>`).join('')}
      </tbody></table>
    </section>`;
    res.send(ui.layout(req, { title: 'Parts Requests & Availability', active: 'parts', body, wide: true }));
  });

  /* ---------------------------------------------------------------- */
  /* inspection and control queue                                      */
  /* ---------------------------------------------------------------- */
  r.get('/flow', (req, res) => {
    if (!req.permissions.viewControlQueue) {
      return deny(res, 'The control queue is limited to Inspection & Control and Garage Records.');
    }
    const rows = flow.queue(req.user);
    const summary = flow.counts();
    const workload = flow.workload();
    const outbox = sms.recentMessages(8);
    const body = `
    <div class="kpi-row">
      ${ui.kpi('Awaiting review', ui.num(summary.awaitingReview), 'Completion reports to be checked', summary.awaitingReview ? 'accent' : '')}
      ${ui.kpi('Final inspection', ui.num(summary.awaitingFinal), 'All work completed, awaiting inspection')}
      ${ui.kpi('Release approval', ui.num(summary.awaitingRelease), 'Passed inspection, awaiting release')}
      ${ui.kpi('Ready for collection', ui.num(summary.awaitingCollection), `${ui.num(summary.sms.sent)} SMS sent · ${ui.num(summary.sms.failed)} failed`, 'gold')}
    </div>
    <section class="card">
      <div class="card-head"><h2>Vehicles in the workflow</h2><span class="muted small">The Inspection and Control Unit is the control point for every repair</span></div>
      ${rows.length ? `<table class="data stack"><thead><tr><th>Vehicle</th><th>Stage</th><th>Repair units</th><th class="center">Reports waiting</th><th>Owner</th><th>Next action</th></tr></thead><tbody>
        ${rows.map((row) => `<tr onclick="location.href='/garage/${row.id}'" class="clickable">
          <td data-label="Vehicle"><strong>${ui.esc(row.vehicle_plate)}</strong><div class="tiny muted">${ui.esc(row.job_no)} · ${ui.esc(row.vehicle_model || '')}</div></td>
          <td data-label="Stage">${ui.badge(row.status)}<div class="tiny muted">${ui.esc(flow.stage(row).label)}</div></td>
          <td class="center" data-label="Repair units">${ui.num(row.units_total)}<div class="tiny muted">${ui.num(row.units_total - row.units_open)} accepted</div></td>
          <td class="center" data-label="Reports waiting">${ui.num(row.reports_waiting)}</td>
          <td class="tiny" data-label="Owner">${ui.esc(row.owner_name || '—')}<div class="muted">${ui.esc(row.owner_phone || 'No phone')}</div></td>
          <td class="tiny" data-label="Next action">${ui.esc(NEXT_ACTION[flow.stage(row).key] || '—')}</td></tr>`).join('')}
      </tbody></table>` : ui.emptyState('No vehicle in the workflow', 'Approved job cards appear here for repair, inspection, release and collection.')}
    </section>
    <div class="grid-2">
      <section class="card">
        <div class="card-head"><h2>Unit workload</h2></div>
        ${workload.length ? `<table class="data compact"><thead><tr><th>Repair unit</th><th class="center">Open</th><th class="center">Awaiting review</th><th class="center">Accepted</th></tr></thead><tbody>
          ${workload.map((w) => `<tr><td>${ui.esc(w.unit_name)}</td><td class="center">${ui.num(w.open_jobs)}</td><td class="center">${ui.num(w.waiting_review)}</td><td class="center">${ui.num(w.accepted)}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">No repair unit has been activated yet.</p>'}
      </section>
      <section class="card">
        <div class="card-head"><h2>SMS outbox</h2><span class="muted small">${summary.sms.simulation ? 'Simulator active — messages are delivered instantly' : 'Provider configured'}</span></div>
        ${outbox.length ? `<table class="data compact"><thead><tr><th>Vehicle</th><th>Phone</th><th>Status</th><th>Sent</th></tr></thead><tbody>
          ${outbox.map((m) => `<tr><td class="tiny">${ui.esc(m.vehicle_plate || '—')}</td><td class="tiny">${ui.esc(m.phone)}</td><td>${ui.badge(m.status)}</td><td class="tiny">${ui.dt(m.sent_at)}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">No SMS notification has been sent yet.</p>'}
        <p class="tiny" style="margin-top:10px"><a href="/garage/sms">Open the SMS outbox →</a></p>
      </section>
    </div>`;
    res.send(ui.layout(req, { title: 'Inspection & Control', active: 'garage-flow', body, wide: true }));
  });

  /* ---------------------------------------------------------------- */
  /* repair unit dashboard — only this unit's work orders and reports   */
  /* ---------------------------------------------------------------- */
  r.get('/unit', (req, res) => {
    if (!req.permissions.viewRepairUnit) {
      return deny(res, 'The work order queue is limited to the four repair units.');
    }
    const unit = flow.unitFor(req.user);
    if (!unit) return deny(res, 'Your account is not assigned to a repair unit.');
    const status = String(req.query.status || '');
    const q = String(req.query.q || '').trim();
    const workOrders = flow.unitWorkOrders(req.user, unit.key, { status, q });
    const reports = flow.unitReports(req.user, unit.key);
    const summary = flow.unitSummary(req.user, unit.key);
    const openWorkOrders = summary.total - summary.approved;

    const actionCell = (d) => {
      const canWork = flow.canWorkOn(req.user, d, d);
      const canAccept = canWork && ['pending', 'returned'].includes(d.status) && d.approval_status === 'approved';
      const canReport = canWork && ['pending', 'in_progress', 'returned'].includes(d.status);
      if (!canAccept && !canReport) {
        const note = false
          ? 'Read-only'
          : !canWork
            ? ['pending', 'in_progress', 'returned'].includes(d.status)
              ? 'Another unit'
              : d.status === 'completion_submitted'
                ? 'Awaiting control review'
                : d.status === 'approved'
                  ? 'Completion accepted'
                  : 'No action required'
            : d.status === 'completion_submitted'
              ? 'Awaiting control review'
              : d.status === 'approved'
                ? 'Completion accepted'
                : 'No action required';
        return `<span class="tiny muted">${note}</span>`;
      }
      return `
        ${canAccept ? `<form method="post" action="/garage/${d.job_card_id}/department/${d.id}/accept" class="inline">${ui.csrfInput(req)}${ui.submit('Accept work order', 'secondary')}</form>` : ''}
        ${canReport ? `<details class="report-form"><summary>Submit completion report</summary>
          <form method="post" action="/garage/${d.job_card_id}/department/${d.id}/report" class="stack">${ui.csrfInput(req)}
            <div class="form-grid">
              ${ui.field('Labour hours', 'labour_hours', { type: 'number', step: '0.5', min: '0', value: '0' })}
              ${ui.field('Repair cost (ETB)', 'cost', { type: 'number', step: '0.01', min: '0', value: '0' })}
            </div>
            ${ui.textarea('Work performed', 'work_performed', { required: true, rows: 2, placeholder: 'Repair, replacement or test performed by this unit' })}
            ${ui.field('Parts used', 'parts_used', { placeholder: 'e.g. 2 × Brake pad set (front)' })}
            ${ui.field('Road test / quality note', 'road_test')}
            ${ui.field('Remarks', 'remarks')}
            ${ui.submit('Submit completion report')}
          </form></details>` : ''}
      `;
    };

    const historyBlock = (rows) => rows.length
      ? `<details class="history-note"><summary>Previous work by this unit</summary><ul class="tiny">${rows.map((h) => `<li><strong>${ui.esc(h.job_no)}</strong> · ${ui.esc(h.complaint)}<div class="muted">${ui.badge(h.status)} · ${ui.dOnly(h.completed_at)}</div></li>`).join('')}</ul></details>`
      : '';

    const orderRows = workOrders
      .map((d) => `<tr>
        <td data-label="Job card"><a href="/garage/${d.job_card_id}"><strong>${ui.esc(d.job_no)}</strong></a><div class="tiny muted">${ui.esc(d.vehicle_plate)} · ${ui.esc(d.vehicle_model || '')}</div></td>
        <td class="truncate" data-label="Complaint">${ui.esc(d.complaint)}<div class="tiny muted">Owner: ${ui.esc(d.owner_name || '—')} · ${ui.esc(d.owner_phone || 'No phone')}</div></td>
        <td data-label="Priority">${ui.badge(d.priority)}</td>
        <td class="tiny" data-label="Phase">Round ${ui.num(d.round)}<div class="muted">${ui.esc(d.assignee_name || 'Unassigned')}</div></td>
        <td data-label="Status">${ui.badge(d.status)}<div class="tiny muted">${ui.esc(flow.UNIT_LABEL[d.status] || '')}</div></td>
        <td class="actions-cell" data-label="Action">${actionCell(d)}${historyBlock(flow.unitVehicleHistory(unit.key, d.vehicle_plate, d.job_card_id))}</td></tr>`)
      .join('');

    const reportRows = reports
      .map((r) => `<tr>
        <td data-label="Job card"><a href="/garage/${r.job_card_id}">${ui.esc(r.job_no)}</a><div class="tiny muted">${ui.esc(r.vehicle_plate)}</div></td>
        <td class="truncate" data-label="Work performed">${ui.esc(r.work_performed)}</td>
        <td data-label="Hours">${ui.num(r.labour_hours)}</td>
        <td class="right" data-label="Cost">${ui.money(r.cost)}</td>
        <td data-label="Status">${ui.badge(r.status)}${r.review_note ? `<div class="tiny muted">${ui.esc(r.review_note)}</div>` : ''}</td>
        <td class="tiny" data-label="Submitted">${ui.esc(r.submitter || '—')}<div class="muted">${ui.dOnly(r.created_at)}</div></td></tr>`)
      .join('');

    const body = `
    <div class="detail-head">
      <div>
        <div class="eyebrow">Repair unit dashboard</div>
        <h2 class="detail-title">${ui.esc(unit.label)}</h2>
        <div class="pills"><span class="pill">This dashboard only shows the work orders and completion reports of this unit</span></div>
      </div>
    </div>
    <div class="kpi-row">
      ${ui.kpi('Open work orders', ui.num(openWorkOrders), 'Assigned to this repair unit', openWorkOrders ? 'accent' : '')}
      ${ui.kpi('Awaiting control review', ui.num(summary.submitted), 'Completion reports at Inspection and Control')}
      ${ui.kpi('Returned for rework', ui.num(summary.returned), 'Additional work required')}
      ${ui.kpi('Accepted reports', ui.num(summary.reports.accepted), `${ui.money(summary.reports.cost)} reported cost`, 'gold')}
    </div>
    <section class="card">
      <div class="card-head"><h2>Work orders</h2><span class="muted small">${ui.num(summary.vehicles)} vehicle(s) · ${ui.num(summary.reports.total)} completion report(s)</span></div>
      <form method="get" action="/garage/unit" class="filter-bar">
        <span class="pill">${ui.esc(unit.label)}</span>
        <input name="q" value="${ui.esc(q)}" placeholder="Search job number, plate or complaint">
        <select name="status"><option value="">All statuses</option>${flow.UNIT_STATUS.map((s) => `<option value="${s}" ${s === status ? 'selected' : ''}>${ui.statusLabel(s)}</option>`).join('')}</select>
        <button class="btn btn-secondary" type="submit">Filter</button>
        <a class="link" href="/garage/unit">Reset</a>
      </form>
      ${workOrders.length ? `<table class="data stack"><thead><tr><th>Job card</th><th>Complaint</th><th>Priority</th><th>Phase</th><th>Status</th><th>Action</th></tr></thead><tbody>${orderRows}</tbody></table>` : ui.emptyState('No work order for this unit', q || status ? 'Adjust the search or the status filter.' : 'Work orders are issued to this unit after the job card value is approved and the vehicle is assigned.')}
    </section>
    <section class="card">
      <div class="card-head"><h2>Completion reports</h2><span class="muted small">Only the reports submitted by this unit</span></div>
      ${reports.length ? `<table class="data stack"><thead><tr><th>Job card</th><th>Work performed</th><th>Hours</th><th class="right">Cost</th><th>Status</th><th>Submitted</th></tr></thead><tbody>${reportRows}</tbody></table>` : '<p class="muted small">This unit has not submitted a completion report yet.</p>'}
    </section>`;
    res.send(ui.layout(req, { title: 'My Repair Unit', active: 'garage-unit', body, wide: true }));
  });

  /* ---------------------------------------------------------------- */
  /* vehicle history archive                                          */
  /* ---------------------------------------------------------------- */
  r.get('/history', (req, res) => {
    if (!req.permissions.viewVehicleHistory) {
      return deny(res, 'Vehicle history is limited to Garage Records, Inspection and Control, Garage command and oversight.');
    }
    const plate = String(req.query.plate || '').trim().toUpperCase();
    const data = plate ? flow.vehicleHistory(plate, req.user) : null;
    const found = data && (data.jobs.length || data.maintenance.length || data.archives.length || data.sms.length);
    const body = `
    <section class="card">
      <div class="card-head"><h2>Vehicle history archive</h2><span class="muted small">Search by plate to trace every repair, collection and archived record</span></div>
      <form method="get" action="/garage/history" class="filter-bar">
        <input name="plate" value="${ui.esc(plate)}" placeholder="Vehicle plate, e.g. EPF-2102" required>
        <button class="btn btn-secondary" type="submit">Search history</button>
      </form>
    </section>
    ${found
      ? `<section class="card">
        <div class="card-head"><h2>${ui.esc(data.plate)}</h2><span class="muted small">${data.vehicle ? `${ui.esc(data.vehicle.make)} ${ui.esc(data.vehicle.model)} · ${ui.esc(data.vehicle.owner_name || 'Owner not recorded')}` : 'Vehicle not in the fleet register'}</span></div>
        ${data.jobs.length ? `<table class="data compact stack"><thead><tr><th>Job card</th><th>Complaint</th><th>Status</th><th class="right">Actual cost</th><th>Collected</th><th>Archived</th></tr></thead><tbody>
          ${data.jobs.map((j) => `<tr><td data-label="Job card"><a href="/garage/${j.id}">${ui.esc(j.job_no)}</a></td><td class="truncate" data-label="Complaint">${ui.esc(j.complaint)}</td><td data-label="Status">${ui.badge(j.status)}</td><td class="right" data-label="Actual cost">${ui.money(j.actual_cost)}</td><td class="tiny" data-label="Collected">${ui.dt(j.collected_at)}</td><td class="tiny" data-label="Archived">${ui.dt(j.archived_at)}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">No job card recorded for this vehicle.</p>'}
      </section>
      <section class="card">
        <div class="card-head"><h2>Maintenance and collection records</h2><span class="muted small">Written when the vehicle is collected</span></div>
        ${data.maintenance.length ? `<table class="data compact stack"><thead><tr><th>Service</th><th>Work performed</th><th>Parts used</th><th class="right">Cost</th><th>Next service due</th></tr></thead><tbody>
          ${data.maintenance.map((m) => `<tr><td data-label="Service">${ui.esc(m.service_type || '—')}</td><td class="truncate" data-label="Work performed">${ui.esc(m.work_performed || '—')}</td><td class="tiny" data-label="Parts used">${ui.esc(m.parts_used || '—')}</td><td class="right" data-label="Cost">${ui.money(m.cost)}</td><td class="tiny" data-label="Next service due">${ui.dOnly(m.next_service_due)}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">The vehicle has not been collected yet.</p>'}
      </section>
      <section class="card">
        <div class="card-head"><h2>Archived snapshots</h2><span class="muted small">Complete history, permanent record</span></div>
        ${data.archives.length ? `<table class="data compact stack"><thead><tr><th>Summary</th><th>Repair units</th><th>Completion reports</th><th>SMS</th><th>Archived</th></tr></thead><tbody>
          ${data.archives.map((a) => `<tr><td data-label="Summary">${ui.esc(a.summary)}</td><td class="center" data-label="Repair units">${ui.num((JSON.parse(a.history || '{}').departments || []).length)}</td><td class="center" data-label="Completion reports">${ui.num((JSON.parse(a.history || '{}').completion_reports || []).length)}</td><td class="center" data-label="SMS">${ui.num((JSON.parse(a.history || '{}').sms || []).length)}</td><td class="tiny" data-label="Archived">${ui.dt(a.created_at)}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">No archived snapshot yet.</p>'}
      </section>`
      : ui.emptyState('Search the vehicle history', 'Enter a plate number to see job cards, maintenance records, collections and archived snapshots for that vehicle.')}`;
    res.send(ui.layout(req, { title: 'Vehicle History', active: 'garage-history', body, wide: true }));
  });

  /* ---------------------------------------------------------------- */
  /* SMS outbox — every owner notification, delivered or simulated       */
  /* ---------------------------------------------------------------- */
  r.get('/sms', (req, res) => {
    if (!req.permissions.viewControlQueue) {
      return deny(res, 'The SMS outbox is limited to Inspection & Control and Garage Records.');
    }
    const counts = sms.counts();
    const rows = sms.allMessages(200);
    const body = `
    <div class="kpi-row">
      ${ui.kpi('Messages', ui.num(counts.total), 'Owner notifications recorded')}
      ${ui.kpi('Sent', ui.num(counts.sent), counts.simulation ? 'Delivered by the built-in simulator' : 'Delivered by the provider', 'ok')}
      ${ui.kpi('Queued', ui.num(counts.queued), 'Waiting for a provider', counts.queued ? 'warn' : '')}
      ${ui.kpi('Failed', ui.num(counts.failed), 'Retry from the job card', counts.failed ? 'bad' : '')}
    </div>
    <section class="card">
      <div class="card-head"><h2>SMS outbox</h2><span class="muted small">${counts.simulation ? 'Simulator active — no provider keys needed' : 'Provider configured'} · the owner is notified when a release is approved</span></div>
      ${rows.length
        ? `<div class="sms-thread">${rows.map((m) => `<article class="sms-bubble ${m.status === 'sent' ? 'is-sent' : m.status === 'failed' ? 'is-failed' : ''}">
            <div class="sms-bubble-head"><strong>${ui.esc(m.vehicle_plate || 'Vehicle')}</strong>${ui.badge(m.status)}</div>
            <div class="tiny muted">To ${ui.esc(m.phone)}${m.recipient_name ? ' · ' + ui.esc(m.recipient_name) : ''}${m.provider ? ' · ' + ui.esc(m.provider) : ''}</div>
            <p>${ui.esc(m.message)}</p>
            <div class="tiny muted">${m.sent_at ? 'Sent ' + ui.dt(m.sent_at) : 'Created ' + ui.dt(m.created_at)}${m.error ? ' · ' + ui.esc(m.error) : ''}${m.job_card_id ? ` · <a href="/garage/${m.job_card_id}">Open job card</a>` : ''}</div>
          </article>`).join('')}</div>`
        : ui.emptyState('No SMS sent yet', 'Approve a vehicle release and the owner is notified automatically.')}
    </section>`;
    res.send(ui.layout(req, { title: 'SMS Outbox', active: 'garage-sms', body, wide: true }));
  });

  /* ---------------------------------------------------------------- */
  /* job card detail                                                  */
  /* ---------------------------------------------------------------- */
  r.get('/:id', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    if (req.user.role === 'insurance_officer') {
      return deny(res, 'Insurance accounts work from the claims register.');
    }
    if (!ownsUnit(req.user, jc)) return deny(res, 'This job card belongs to another repair unit.');
    const staff = canEditGarage(req.user);
    const isTech = Number(jc.technician_id) === Number(req.user.id);
    const canAssign = isRecords(req.user) && ['registered', 'assigned'].includes(jc.status);
    const canStart = isRecords(req.user) && jc.status === 'assigned';
    const canWork =
      (isRepairUnit(req.user) && ownsUnit(req.user, jc) && ['assigned', 'in_progress'].includes(jc.status)) ||
      isRecords(req.user);
    const canReviewWork = flow.canReview(req.user) && jc.status === 'awaiting_review';
    const canFinalInspect = flow.canReview(req.user);
    const canRelease = flow.canRelease(req.user) && jc.status === 'completed' && jc.approval_status === 'approved';
    const canRecordCollection = flow.canCollect(req.user) && jc.status === 'released';
    const canArchiveHistory = flow.canArchive(req.user) && jc.status === 'collected';
    const canCancel = isRecords(req.user) && !['released', 'collected', 'archived', 'cancelled'].includes(jc.status);
    const activeJob = ['registered', 'assigned', 'in_progress'].includes(jc.status);
    const canParts = staff && activeJob;
    const canIssue = isRecords(req.user);
    const departments = jc.approval_status === 'approved' ? flow.ensureWorkflow(jc) : flow.departments(jc.id);
    const completionReports = flow.reports(jc.id);
    const smsMessages = sms.messagesFor(jc.id);
    const popupId = Number(req.query.sms || 0);
    const popupSms = popupId ? smsMessages.find((m) => Number(m.id) === popupId) : null;
    const smsPop = popupSms ? ui.smsToast(popupSms) : '';
    const archiveRecord = flow.archiveFor(jc.id);
    const flowStage = flow.stage(jc);
    const flowSteps = flow.progress(jc);
    const owner = sms.ownerFor(jc);
    const entryChecklist = flow.savedChecklist(jc.id, 'entry');
    const entryChecked = entryChecklist.filter((i) => i.checked).length;
    const finalChecklist = flow.savedChecklist(jc.id, 'final');
    const finalChecked = finalChecklist.filter((i) => i.checked).length;
    const entryChecklistCard = isInspection(req.user) || entryChecklist.some((i) => i.checked)
      ? `<section class="card">
      <div class="card-head"><h2>Car entry checklist</h2><span class="muted small">${ui.num(entryChecked)}/${ui.num(entryChecklist.length)} checked${jc.creator_name ? ' · ' + ui.esc(jc.creator_name) : ''}</span></div>
      <ul class="checklist">${entryChecklist.map((i) => `<li class="${i.checked ? 'is-checked' : ''}">${i.checked ? '✓' : '○'} ${ui.esc(i.item)}${i.checked_at ? `<span class="tiny muted"> · ${ui.dt(i.checked_at)}</span>` : ''}</li>`).join('')}</ul>
      ${finalChecked || jc.status === 'awaiting_qc' ? `<p class="tiny muted">Completion checklist: ${ui.num(finalChecked)}/${ui.num(finalChecklist.length)} checked at the final inspection.</p>` : ''}
    </section>`
      : '';

    const approvals = approvalRows('job_card', jc.id);
    const progress = approvalProgress('job_card', jc.id);
    const tasks = all('SELECT t.*, u.full_name AS technician_name FROM job_tasks t LEFT JOIN users u ON u.id=t.technician_id WHERE t.job_card_id=? ORDER BY t.id', jc.id);
    const parts = all('SELECT jp.*, u.full_name AS requester FROM job_parts jp LEFT JOIN users u ON u.id=jp.requested_by WHERE jp.job_card_id=? ORDER BY jp.id', jc.id);
    const inspections = all('SELECT i.*, u.full_name AS inspector_name FROM inspections i LEFT JOIN users u ON u.id=i.inspector_id WHERE i.job_card_id=? ORDER BY i.id DESC', jc.id);
    const damage = get('SELECT d.*, u.full_name AS reporter FROM damage_reports d LEFT JOIN users u ON u.id=d.created_by WHERE d.job_card_id=? ORDER BY d.id DESC', jc.id);
    const canDamageReport = staff && !damage && !['released', 'collected', 'archived', 'cancelled'].includes(jc.status);
    const history = all(
      `SELECT a.*, u.full_name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id=a.user_id
       WHERE a.entity='job_card' AND a.entity_id=? ORDER BY a.id`, jc.id
    );
    const partsTotal = jobPartsTotal(jc.id);
    const liveCost = jobCardCost(jc.id);
    const workshops = all('SELECT * FROM workshops WHERE active=1 ORDER BY id');
    const catalog = all('SELECT * FROM parts ORDER BY name');
    const rate = Number(settings().labour_rate || 500);

    const unitRows = departments
      .map((d) => {
        const unitCanWork = flow.canWorkOn(req.user, jc, d);
        const canAccept = unitCanWork && ['pending', 'returned'].includes(d.status);
        const canReport = unitCanWork && ['pending', 'in_progress', 'returned'].includes(d.status);
        const latest = completionReports.find((r) => r.job_department_id === d.id);
        return `<tr>
          <td data-label="Unit"><strong>${ui.esc(d.unit_name)}</strong><div class="tiny muted">Round ${ui.num(d.round)}${d.assignee_name ? ' · ' + ui.esc(d.assignee_name) : ''}</div></td>
          <td data-label="Status">${ui.badge(d.status)}${d.review_note ? `<div class="tiny muted">${ui.esc(d.review_note)}</div>` : ''}</td>
          <td class="tiny" data-label="Latest report">${latest ? `${ui.num(latest.labour_hours)} h · ${ui.money(latest.cost)}<div class="muted">${ui.dt(latest.created_at)} · ${ui.esc(latest.submitter || '')}</div><div>${ui.badge(latest.status)}</div>` : '—'}</td>
          <td class="actions-cell" data-label="Action">
            ${canAccept ? `<form method="post" action="/garage/${jc.id}/department/${d.id}/accept" class="inline">${ui.csrfInput(req)}${ui.submit('Accept work order', 'secondary')}</form>` : ''}
            ${canReport ? `<details class="report-form"><summary>Submit completion report</summary>
              <form method="post" action="/garage/${jc.id}/department/${d.id}/report" class="stack">${ui.csrfInput(req)}
                <div class="form-grid">
                  ${ui.field('Labour hours', 'labour_hours', { type: 'number', step: '0.5', min: '0', value: '0' })}
                  ${ui.field('Repair cost (ETB)', 'cost', { type: 'number', step: '0.01', min: '0', value: '0' })}
                </div>
                ${ui.textarea('Work performed', 'work_performed', { required: true, rows: 2, placeholder: 'Repair, replacement or test performed by this unit' })}
                ${ui.field('Parts used', 'parts_used', { placeholder: 'e.g. 2 × Brake pad set (front)' })}
                ${ui.field('Road test / quality note', 'road_test')}
                ${ui.field('Remarks', 'remarks')}
                ${ui.submit('Submit completion report')}
              </form></details>` : ''}
            ${!canAccept && !canReport
              ? `<span class="tiny muted">${false
                  ? 'Read-only'
                  : !unitCanWork && ['pending', 'in_progress', 'returned'].includes(d.status)
                    ? 'Another unit'
                    : d.status === 'completion_submitted'
                      ? 'Awaiting control review'
                      : d.status === 'approved'
                        ? 'Completion accepted'
                        : 'No action required'}</span>`
              : ''}
          </td></tr>`;
      })
      .join('');

    const submittedReports = completionReports.filter((r) => r.status === 'submitted');
    const reviewCard = canReviewWork
      ? `<section class="card review-card">
      <div class="card-head"><h2>Inspection and Control review</h2><span class="muted small">${ui.num(submittedReports.length)} completion report(s) waiting</span></div>
      ${submittedReports.length
        ? `<table class="data compact stack"><thead><tr><th>Unit</th><th>Work performed</th><th>Hours</th><th class="right">Cost</th><th>Submitted by</th></tr></thead><tbody>
            ${submittedReports.map((r) => `<tr><td data-label="Unit">${ui.esc(r.unit_name)}<div class="tiny muted">Round ${ui.num(r.round)}</div></td><td class="truncate" data-label="Work performed">${ui.esc(r.work_performed)}</td><td data-label="Hours">${ui.num(r.labour_hours)}</td><td class="right" data-label="Cost">${ui.money(r.cost)}</td><td class="tiny" data-label="Submitted by">${ui.esc(r.submitter || '—')}</td></tr>`).join('')}
          </tbody></table>
          <form method="post" action="/garage/${jc.id}/review" class="stack">${ui.csrfInput(req)}
            ${ui.textarea('Review note', 'note', { rows: 2, placeholder: 'Findings of the Inspection and Control review' })}
            <div class="row-buttons"><button class="btn btn-primary" name="decision" value="accept">All work completed — forward to final inspection</button><button class="btn btn-danger" name="decision" value="return">Return for additional work</button></div>
          </form>`
        : '<p class="muted small">No completion report is waiting. The remaining units must submit their reports before the review.</p>'}
      ${jc.review_note ? `<p class="tiny muted">Last review note: ${ui.esc(jc.review_note)}</p>` : ''}
    </section>`
      : '';

    const workflowPanel = `
    <section class="card workflow-card">
      <div class="card-head"><h2>Vehicle workflow</h2><span class="muted small">Current stage: ${ui.esc(flowStage.label)}</span></div>
      <div class="flow-track">${flowSteps
        .map((s, i) => `<div class="flow-step ${s.state}"><div class="flow-num">${s.state === 'done' ? '✓' : i + 1}</div><div><strong>${ui.esc(s.short)}</strong><div class="tiny muted">${ui.esc(s.label)}</div></div></div>`)
        .join('')}</div>
      <p class="flow-note">${ui.esc(FLOW_NOTE[flowStage.key] || '')}</p>
    </section>
    <section class="card">
      <div class="card-head"><h2>Repair units and completion reports</h2><span class="muted small">Mechanical · Body and painting · Upholstery · Auto electrical</span></div>
      ${departments.length ? `<table class="data compact stack"><thead><tr><th>Unit</th><th>Status</th><th>Latest report</th><th>Action</th></tr></thead><tbody>${unitRows}</tbody></table>` : '<p class="muted small">The repair units are created once the job card value is approved.</p>'}
    </section>
    ${reviewCard}`;

    const latestSms = smsMessages[0] || null;
    const releasePanel = `<section class="card">
      <div class="card-head"><h2>Release, SMS notification and collection</h2><span class="muted small">The owner is notified automatically when the release is approved</span></div>
      <div class="kv-grid">
        <div><span>Owner</span><strong>${ui.esc(owner.name || '—')}</strong></div>
        <div><span>Owner phone</span><strong>${ui.esc(owner.phone || 'Not recorded')}</strong></div>
        <div><span>Release approved</span><strong>${ui.dt(jc.release_approved_at)}</strong></div>
        <div><span>SMS notification</span><strong>${ui.dt(jc.sms_sent_at)}</strong></div>
        <div><span>Collected</span><strong>${ui.dt(jc.collected_at)}</strong></div>
        <div><span>Collected by</span><strong>${ui.esc(jc.collected_by_name || '—')}</strong></div>
        <div><span>Archived</span><strong>${ui.dt(jc.archived_at)}</strong></div>
        <div><span>Vehicle history</span><strong>${req.permissions.viewVehicleHistory ? `<a href="/garage/history?plate=${encodeURIComponent(jc.vehicle_plate)}">Open history</a>` : '—'}</strong></div>
      </div>
      <div class="sms-preview"><div class="sms-label">SMS message</div><p class="small">${ui.esc(sms.READY_MESSAGE(jc.vehicle_plate))}</p>
        <div class="tiny muted">${latestSms ? `Last attempt · ${ui.statusLabel(latestSms.status)} · ${ui.esc(latestSms.phone)}${latestSms.error ? ' · ' + ui.esc(latestSms.error) : ''}${latestSms.sent_at ? ' · ' + ui.dt(latestSms.sent_at) : ''}` : 'No SMS has been sent yet.'}</div>
      </div>
      ${canRelease ? `<form method="post" action="/garage/${jc.id}/release" class="row-buttons">${ui.csrfInput(req)}<button class="btn btn-primary" type="submit">Approve vehicle release and send SMS</button></form>` : ''}
      ${jc.status === 'released' && latestSms && latestSms.status !== 'sent' ? `<form method="post" action="/garage/${jc.id}/sms/retry" class="inline">${ui.csrfInput(req)}<input type="hidden" name="message_id" value="${latestSms.id}">${ui.submit('Retry SMS notification', 'secondary')}</form>` : ''}
      ${canRecordCollection ? `<form method="post" action="/garage/${jc.id}/collect" class="stack">${ui.csrfInput(req)}
        <div class="form-grid">${ui.field('Collected by (name)', 'collected_by_name', { required: true, value: owner.name })}${ui.field('Contact phone', 'contact_phone', { value: owner.phone })}</div>
        ${ui.submit('Record vehicle collection', 'primary')}</form>` : ''}
      ${canArchiveHistory ? `<div class="danger-zone">${ui.postBtn(req, `/garage/${jc.id}/archive`, 'Archive complete vehicle history', 'secondary', 'Archive the complete vehicle history? The vehicle record becomes a permanent history entry.')}</div>` : ''}
      ${archiveRecord ? `<div class="archive-summary"><strong>Archived history</strong><p class="small">${ui.esc(archiveRecord.summary)}</p><p class="tiny muted">${ui.num(archiveRecord.snapshot?.departments?.length || 0)} repair units · ${ui.num(archiveRecord.snapshot?.completion_reports?.length || 0)} completion reports · ${ui.num(archiveRecord.snapshot?.sms?.length || 0)} SMS notifications</p></div>` : ''}
    </section>`;

    const body = `
    <div class="detail-head">
      <div>
        <div class="eyebrow">${ui.esc(jc.job_no)} · ${ui.esc(jc.request_source)}</div>
        <h2 class="detail-title">${ui.esc(jc.vehicle_plate)} <span class="muted">· ${ui.esc(jc.vehicle_model || '')}</span></h2>
        <div class="pills">${ui.badge(jc.status)} ${ui.badge(jc.approval_status)} ${ui.badge(jc.priority)}</div>
      </div>
      <div class="detail-actions">
        ${canStart ? `<form method="post" action="/garage/${jc.id}/start" class="inline">${ui.csrfInput(req)}${ui.submit('Start work', 'primary')}</form>` : ''}
      </div>
    </div>
    ${workflowPanel}

    <div class="grid-3">
      <section class="card span-2">
        <div class="card-head"><h2>Repair record</h2><span class="small muted">Created ${ui.dt(jc.created_at)} by ${ui.esc(jc.creator_name)}</span></div>
        <div class="kv-grid">
          <div><span>Complaint</span><strong>${ui.esc(jc.complaint)}</strong></div>
          <div><span>Workshop</span><strong>${ui.esc(jc.workshop_name || 'Not assigned')}</strong></div>
          <div><span>Technician</span><strong>${ui.esc(jc.technician_name || 'Not assigned')}</strong></div>
          <div><span>Labour hours</span><strong>${ui.num(jc.labour_hours)} h · ${ui.money(rate)}/h</strong></div>
          <div><span>Estimated cost</span><strong>${ui.money(jc.estimated_cost)}</strong></div>
          <div><span>Approved amount</span><strong>${jc.approved_amount ? ui.money(jc.approved_amount) : '—'}</strong></div>
          <div><span>Parts issued total</span><strong>${ui.money(partsTotal)}</strong></div>
          <div><span>Live actual cost</span><strong>${ui.money(liveCost)}</strong></div>
          <div><span>Started</span><strong>${ui.dt(jc.started_at)}</strong></div>
          <div><span>Work completed</span><strong>${ui.dt(jc.completed_at)}</strong></div>
          <div><span>Released</span><strong>${ui.dt(jc.released_at)}</strong></div>
          <div><span>Notes</span><strong>${ui.esc(jc.notes || '—')}</strong></div>
        </div>
        ${canAssign ? `<form method="post" action="/garage/${jc.id}/assign" class="assign-form">${ui.csrfInput(req)}
          <label class="field"><span>Workshop</span><select name="workshop_id" required>${workshops.map((w) => `<option value="${w.id}" ${w.id === jc.workshop_id ? 'selected' : ''}>${ui.esc(w.name)}</option>`).join('')}</select></label>
          <label class="field"><span>Technician</span><select name="technician_id"><option value="">— Unassigned —</option>${techUsers().map((u) => `<option value="${u.id}" ${u.id === jc.technician_id ? 'selected' : ''}>${ui.esc(u.full_name)} · ${ui.esc(u.position || '')}</option>`).join('')}</select></label>
          <label class="field"><span>Priority</span><select name="priority">${['low', 'normal', 'high', 'critical'].map((p) => `<option value="${p}" ${p === jc.priority ? 'selected' : ''}>${ui.statusLabel(p)}</option>`).join('')}</select></label>
          ${ui.submit('Assign', 'secondary')}</form>` : ''}
        ${canCancel ? `<div class="danger-zone">${ui.postBtn(req, `/garage/${jc.id}/cancel`, 'Cancel job card', 'danger', 'Cancel this job card? This is recorded in the audit log.')}</div>` : ''}
      </section>

      <section class="card">
        <div class="card-head"><h2>Approval chain</h2></div>
        ${ui.approvalPanel(req, { type: 'job_card', id: jc.id, rows: approvals, departmentId: jc.department_id })}
        <div class="approval-foot">
          <span class="small muted">Value basis: ${ui.money(jc.estimated_cost)}</span>
          <span>${progress.rejected ? ui.badge('rejected') : progress.pending.length ? ui.badge('pending') : ui.badge('approved')}</span>
        </div>
      </section>
    </div>

    <div class="grid-2">
      <section class="card">
        <div class="card-head"><h2>Repair tasks</h2><span class="muted small">${tasks.filter((t) => t.status === 'done').length}/${tasks.length} complete</span></div>
        ${tasks.length ? `<table class="data compact"><thead><tr><th>Task</th><th>Technician</th><th>Hours</th><th>Status</th><th></th></tr></thead><tbody>
          ${tasks.map((t) => `<tr><td>${ui.esc(t.description)}</td><td class="tiny">${ui.esc(t.technician_name || '—')}</td><td>${ui.num(t.hours)}</td><td>${ui.badge(t.status)}</td>
            <td>${t.status === 'open' && canWork ? ui.postBtn(req, `/garage/${jc.id}/task/${t.id}/complete`, 'Complete', 'secondary') : ''}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">No repair tasks recorded.</p>'}
        ${canWork ? `<form method="post" action="/garage/${jc.id}/task" class="inline-form">${ui.csrfInput(req)}
          <input name="description" placeholder="Task description" required>
          <input name="hours" type="number" step="0.5" min="0" value="1" class="w-80">
          ${ui.submit('Add task', 'secondary')}</form>` : ''}
        ${canWork ? `<form method="post" action="/garage/${jc.id}/labour" class="inline-form">${ui.csrfInput(req)}
          <input name="hours" type="number" step="0.5" min="0" value="${Number(jc.labour_hours) || 1}" class="w-100">
          ${ui.submit('Update labour hours', 'ghost')}</form>` : ''}

      </section>

      <section class="card">
        <div class="card-head"><h2>Parts used</h2><span class="muted small">${ui.money(partsTotal)}</span></div>
        ${parts.length ? `<table class="data compact"><thead><tr><th>Part</th><th class="center">Qty</th><th class="right">Total</th><th>Status</th><th></th></tr></thead><tbody>
          ${parts.map((p) => `<tr><td>${ui.esc(p.part_name)}<div class="tiny muted">${ui.esc(p.requester || '')}</div></td><td class="center">${ui.num(p.qty)}</td>
            <td class="right">${ui.money(p.qty * p.unit_price)}</td><td>${ui.badge(p.status)}</td>
            <td>${p.status === 'requested' && canIssue ? ui.postBtn(req, `/garage/${jc.id}/part/${p.id}/issue`, 'Issue', 'secondary') : ''}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">No parts requested for this job.</p>'}
        ${canParts ? `<form method="post" action="/garage/${jc.id}/part" class="inline-form">${ui.csrfInput(req)}
          <select name="part_id"><option value="">— Custom part —</option>${catalog.map((p) => `<option value="${p.id}">${ui.esc(p.name)} · ${ui.num(p.stock)} in stock</option>`).join('')}</select>
          <input name="part_name" placeholder="Part description">
          <input name="qty" type="number" min="1" value="1" class="w-70">
          ${ui.submit('Request', 'secondary')}</form>` : ''}
      </section>
    </div>

    <div class="grid-2">
      <section class="card">
        <div class="card-head"><h2>Final inspection</h2><span class="muted small">Stage O · Inspection and Control Unit</span></div>
        ${inspections.length ? `<table class="data compact"><thead><tr><th>Stage</th><th>Findings</th><th>Result</th><th>By</th><th>Date</th></tr></thead><tbody>
          ${inspections.map((i) => `<tr><td>${ui.statusLabel(i.kind)}</td><td class="truncate">${ui.esc(i.findings || '—')}<div class="tiny muted">${ui.esc(i.recommendation || '')}</div></td>
            <td>${ui.badge(i.result)}</td><td class="tiny">${ui.esc(i.inspector_name)}</td><td class="tiny">${ui.dOnly(i.created_at)}</td></tr>`).join('')}
        </tbody></table>` : '<p class="muted small">No inspection recorded yet.</p>'}
        ${canFinalInspect && jc.status === 'awaiting_qc' ? `<form method="post" action="/garage/${jc.id}/qc" class="stack">${ui.csrfInput(req)}
          ${ui.textarea('Final inspection findings', 'findings', { rows: 2, placeholder: 'Road test, safety check, repair quality, cleanliness' })}
          ${ui.field('Recommendation', 'recommendation')}
          <div class="checklist-grid"><strong class="small">Completion checklist</strong>${finalChecklist.map((i) => `<label class="check"><input type="checkbox" name="final_check" value="${ui.esc(i.item)}" ${i.checked ? 'checked' : ''}> ${ui.esc(i.item)}</label>`).join('')}</div>
          <div class="row-buttons"><button class="btn btn-primary" name="result" value="passed">Pass final inspection</button><button class="btn btn-danger" name="result" value="failed">Fail — return for additional work</button></div>
        </form>` : ''}
        ${canFinalInspect && activeJob ? `<form method="post" action="/garage/${jc.id}/inspection" class="inline-form">${ui.csrfInput(req)}
          <select name="kind"><option value="initial">Initial inspection</option><option value="repair_quality">Repair quality inspection</option></select>
          <input name="findings" placeholder="Findings" required>${ui.submit('Record inspection', 'secondary')}</form>` : ''}
      </section>

      <section class="card">
        <div class="card-head"><h2>Accident &amp; damage report</h2><span class="muted small">The Insurance account registers the claim from this report</span></div>
        ${damage ? `<div class="damage-box">
            <div class="kv-grid">
              <div><span>Accident date</span><strong>${ui.dOnly(damage.accident_date)}</strong></div>
              <div><span>Location</span><strong>${ui.esc(damage.location || '—')}</strong></div>
              <div><span>Estimated repair</span><strong>${ui.money(damage.estimated_cost)}</strong></div>
              <div><span>Reported by</span><strong>${ui.esc(damage.reporter)} · ${ui.dOnly(damage.created_at)}</strong></div>
            </div>
            <p class="small">${ui.esc(damage.description)}</p>
            ${damage.evidence ? `<p class="tiny muted">Evidence: ${ui.esc(damage.evidence)}</p>` : ''}
          </div>` : '<p class="muted small">No damage report recorded for this vehicle.</p>'}
        ${canDamageReport ? `<form method="post" action="/garage/${jc.id}/damage" class="stack">${ui.csrfInput(req)}
          <div class="form-grid">${ui.field('Accident date', 'accident_date', { type: 'date', value: ui.today() })}${ui.field('Location', 'location')}
          ${ui.field('Estimated repair cost (ETB)', 'estimated_cost', { type: 'number', step: '0.01', min: '0', value: jc.estimated_cost })}
          ${ui.field('Evidence reference', 'evidence', { placeholder: 'Photos, police report, sketch' })}</div>
          ${ui.textarea('Damage description', 'description', { required: true, rows: 2 })}
          ${ui.submit('Save damage report', 'secondary')}</form>` : ''}
      </section>
    </div>

    ${entryChecklistCard}
    ${releasePanel}
    <section class="card">
      <div class="card-head"><h2>Job card history</h2><span class="muted small">Central audit trail</span></div>
      ${ui.timeline(history, { actorField: 'actor_name', actionField: 'action', noteField: 'detail', atField: 'created_at', stageField: null })}
    </section>`;
    res.send(ui.layout(req, { title: `Job Card ${jc.job_no}`, active: 'garage', body, wide: true, smsPop }));
  });

  /* ---------------------------------------------------------------- */
  /* job card actions                                                 */
  /* ---------------------------------------------------------------- */
  r.post('/:id/assign', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    if (!isRecords(req.user)) return deny(res);
    const workshopId = Number(req.body.workshop_id);
    const techId = req.body.technician_id ? Number(req.body.technician_id) : null;
    if (!workshopId) return notify(res, `/garage/${jc.id}`, 'Select a workshop.', 'bad');
    run(
      `UPDATE job_cards SET workshop_id=?, technician_id=?, priority=?, status=CASE WHEN status='registered' THEN 'assigned' ELSE status END WHERE id=?`,
      workshopId, techId, ['low', 'normal', 'high', 'critical'].includes(req.body.priority) ? req.body.priority : jc.priority, jc.id
    );
    if (jc.vehicle_id) run("UPDATE vehicles SET status='in_workshop' WHERE id=?", jc.vehicle_id);
    if (jc.approval_status === 'approved') flow.ensureWorkflow({ id: jc.id });
    audit(req.user, 'assigned', 'garage', 'job_card', jc.id, `Workshop ${workshopId} · technician ${techId || 'none'}`, req.ipAddress);
    notify(res, `/garage/${jc.id}`, 'Workshop assignment saved. The repair units may now accept their work orders.');
  });

  r.post('/:id/start', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    if (!isRecords(req.user)) return deny(res);
    if (jc.approval_status !== 'approved') return notify(res, `/garage/${jc.id}`, 'The job card must be approved before work starts.', 'bad');
    if (!jc.workshop_id) return notify(res, `/garage/${jc.id}`, 'Assign a workshop before starting work.', 'bad');
    run("UPDATE job_cards SET status='in_progress', started_at=COALESCE(started_at,?) WHERE id=?", now(), jc.id);
    audit(req.user, 'work_started', 'garage', 'job_card', jc.id, 'Repair work started', req.ipAddress);
    notify(res, `/garage/${jc.id}`, 'Repair work started.');
  });

  r.post('/:id/task', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    const isTech = Number(jc.technician_id) === Number(req.user.id);
    if (!(canEditGarage(req.user) && ownsUnit(req.user, jc)) && !isTech) return deny(res);
    const description = String(req.body.description || '').trim();
    if (!description) return notify(res, `/garage/${jc.id}`, 'Enter a task description.', 'bad');
    run(
      'INSERT INTO job_tasks (job_card_id,description,status,technician_id,hours,created_at) VALUES (?,?,?,?,?,?)',
      jc.id, description, 'open', jc.technician_id || req.user.id, Number(req.body.hours || 0), now()
    );
    audit(req.user, 'task_added', 'garage', 'job_card', jc.id, description, req.ipAddress);
    notify(res, `/garage/${jc.id}`, 'Repair task added.');
  });

  r.post('/:id/task/:taskId/complete', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    const isTech = Number(jc.technician_id) === Number(req.user.id);
    if (!(canEditGarage(req.user) && ownsUnit(req.user, jc)) && !isTech) return deny(res);
    const task = get('SELECT * FROM job_tasks WHERE id=? AND job_card_id=?', Number(req.params.taskId), jc.id);
    if (!task) return notify(res, `/garage/${jc.id}`, 'Task not found.', 'bad');
    run("UPDATE job_tasks SET status='done', completed_at=? WHERE id=?", now(), task.id);
    audit(req.user, 'task_completed', 'garage', 'job_card', jc.id, task.description, req.ipAddress);
    notify(res, `/garage/${jc.id}`, 'Task marked complete.');
  });

  r.post('/:id/labour', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    if (!canEditGarage(req.user) || !ownsUnit(req.user, jc)) return deny(res);
    const hours = Math.max(0, Number(req.body.hours || 0));
    run('UPDATE job_cards SET labour_hours=? WHERE id=?', hours, jc.id);
    audit(req.user, 'labour_updated', 'garage', 'job_card', jc.id, `${hours} labour hours`, req.ipAddress);
    notify(res, `/garage/${jc.id}`, 'Labour hours updated.');
  });

  r.post('/:id/part', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    if (!(isRepairUnit(req.user) && ownsUnit(req.user, jc)) || ['released', 'cancelled'].includes(jc.status)) return deny(res);
    const partId = req.body.part_id ? Number(req.body.part_id) : null;
    const catalog = partId ? get('SELECT * FROM parts WHERE id=?', partId) : null;
    const name = (catalog?.name || String(req.body.part_name || '').trim());
    if (!name) return notify(res, `/garage/${jc.id}`, 'Select or describe the part.', 'bad');
    const qty = Math.max(1, Number(req.body.qty || 1));
    const price = catalog ? Number(catalog.unit_price) : 0;
    run(
      'INSERT INTO job_parts (job_card_id,part_id,part_name,qty,unit_price,status,requested_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
      jc.id, partId, name, qty, price, 'requested', req.user.id, now()
    );
    audit(req.user, 'part_requested', 'garage', 'job_card', jc.id, `${qty} × ${name}`, req.ipAddress);
    notify(res, `/garage/${jc.id}`, 'Parts request raised for the store.');
  });

  r.post('/:id/part/:partId/issue', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    if (!isRecords(req.user)) return deny(res);
    const jp = get('SELECT * FROM job_parts WHERE id=? AND job_card_id=?', Number(req.params.partId), jc.id);
    if (!jp) return notify(res, `/garage/${jc.id}`, 'Parts request not found.', 'bad');
    if (jp.status !== 'requested') return notify(res, `/garage/${jc.id}`, 'This request is already issued.', 'warn');
    if (jp.part_id) {
      const stock = get('SELECT * FROM parts WHERE id=?', jp.part_id);
      if (!stock) return notify(res, `/garage/${jc.id}`, 'Catalogued part not found.', 'bad');
      if (Number(stock.stock) < Number(jp.qty)) {
        return notify(res, `/garage/${jc.id}`, `Insufficient stock: ${stock.stock} available, ${jp.qty} requested. Raise a replenishment request with Warehouse Management.`, 'bad');
      }
      run('UPDATE parts SET stock=stock-? WHERE id=?', jp.qty, jp.part_id);
    }
    run("UPDATE job_parts SET status='issued', issued_by=?, issued_at=? WHERE id=?", req.user.id, now(), jp.id);
    audit(req.user, 'part_issued', 'garage', 'job_card', jc.id, `${jp.qty} × ${jp.part_name} issued from store`, req.ipAddress);
    notify(res, `/garage/${jc.id}`, 'Part issued and stock updated.');
  });

  r.post('/:id/inspection', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    if (!isInspection(req.user)) return deny(res);
    const kind = ['initial', 'repair_quality', 'final_quality'].includes(req.body.kind) ? req.body.kind : 'initial';
    run(
      'INSERT INTO inspections (job_card_id,kind,findings,recommendation,result,inspector_id,created_at) VALUES (?,?,?,?,?,?,?)',
      jc.id, kind, String(req.body.findings || ''), String(req.body.recommendation || ''), String(req.body.result || 'passed'), req.user.id, now()
    );
    audit(req.user, 'inspection_recorded', 'garage', 'job_card', jc.id, `${kind} · ${req.body.result || 'passed'}`, req.ipAddress);
    notify(res, `/garage/${jc.id}`, 'Inspection recorded.');
  });

  r.post('/:id/department/:depId/accept', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    const dep = get('SELECT * FROM job_departments WHERE id=? AND job_card_id=?', Number(req.params.depId), jc.id);
    if (!dep) return notify(res, `/garage/${jc.id}`, 'Repair unit not found.', 'bad');
    const result = flow.acceptWork(jc, dep, req.user, req.ipAddress);
    if (!result.ok) return notify(res, `/garage/${jc.id}`, result.error, 'bad');
    notify(res, `/garage/${jc.id}`, `${dep.unit_name} work order accepted.`);
  });

  r.post('/:id/department/:depId/report', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    const dep = get('SELECT * FROM job_departments WHERE id=? AND job_card_id=?', Number(req.params.depId), jc.id);
    if (!dep) return notify(res, `/garage/${jc.id}`, 'Repair unit not found.', 'bad');
    const result = flow.submitReport(jc, dep, req.user, req.body, req.ipAddress);
    if (!result.ok) return notify(res, `/garage/${jc.id}`, result.error, 'bad');
    notify(res, `/garage/${jc.id}`, `${dep.unit_name} completion report submitted to the Inspection and Control Unit.`);
  });

  r.post('/:id/review', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    const decision = req.body.decision === 'return' ? 'return' : 'accept';
    const result = flow.review(jc, req.user, { decision, note: req.body.note }, req.ipAddress);
    if (!result.ok) return notify(res, `/garage/${jc.id}`, result.error, 'bad');
    if (decision === 'return') {
      return notify(res, `/garage/${jc.id}`, 'Returned for additional work. The repair units must resubmit their completion reports.', 'warn');
    }
    notify(
      res, `/garage/${jc.id}`,
      result.outstanding
        ? `Completion reports accepted. ${result.outstanding} repair unit(s) still have to complete their work.`
        : 'All work accepted. Proceed to the final inspection.'
    );
  });

  r.post('/:id/qc', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    if (isInspection(req.user)) flow.saveChecklist(jc.id, 'final', req.body.final_check, req.user);
    const outcome = flow.finalInspection(
      jc, req.user,
      {
        result: req.body.result === 'failed' ? 'failed' : 'passed',
        findings: req.body.findings,
        recommendation: req.body.recommendation,
      },
      req.ipAddress
    );
    if (!outcome.ok) return notify(res, `/garage/${jc.id}`, outcome.error, 'bad');
    notify(
      res, `/garage/${jc.id}`,
      outcome.passed
        ? 'Final inspection passed. Approve the vehicle release.'
        : 'Final inspection failed. Returned for additional work.',
      outcome.passed ? 'ok' : 'warn'
    );
  });

  r.post('/:id/release', async (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    const outcome = await flow.approveRelease(jc, req.user, req.ipAddress);
    if (!outcome.ok) return notify(res, `/garage/${jc.id}`, outcome.error, 'bad');
    const notification = outcome.sms;
    notify(
      res,
      notification.ok ? `/garage/${jc.id}?sms=${notification.id}` : `/garage/${jc.id}`,
      notification.ok
        ? `Vehicle release approved. SMS sent to ${notification.phone}${notification.simulated ? ' by the built-in simulator' : ''}.`
        : `Vehicle release approved. The SMS notification was not sent${notification.error ? ': ' + notification.error : '.'}`,
      notification.ok ? 'ok' : 'warn'
    );
  });

  r.post('/:id/collect', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    const outcome = flow.recordCollection(jc, req.user, req.body, req.ipAddress);
    if (!outcome.ok) return notify(res, `/garage/${jc.id}`, outcome.error, 'bad');
    notify(
      res, `/garage/${jc.id}`,
      `Vehicle collected by ${outcome.collectedByName}. Maintenance history updated · next service ${outcome.due}.`
    );
  });

  r.post('/:id/archive', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    const outcome = flow.archive(jc, req.user, req.ipAddress);
    if (!outcome.ok) return notify(res, `/garage/${jc.id}`, outcome.error, 'bad');
    notify(res, `/garage/${jc.id}`, 'Complete vehicle history archived.');
  });

  r.post('/:id/sms/retry', async (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    if (!isRecords(req.user)) return deny(res, 'Only Garage Records may resend the notification.');
    const messages = sms.messagesFor(jc.id);
    const target = req.body.message_id
      ? get('SELECT * FROM sms_messages WHERE id=? AND job_card_id=?', Number(req.body.message_id), jc.id)
      : messages[0];
    if (!target) return notify(res, `/garage/${jc.id}`, 'No SMS notification is recorded for this job card.', 'bad');
    const outcome = await sms.retry(target.id, req.user, req.ipAddress);
    if (!outcome.ok) return notify(res, `/garage/${jc.id}`, `SMS retry failed: ${outcome.error}`, 'bad');
    notify(
      res, `/garage/${jc.id}?sms=${target.id}`,
      `SMS sent to ${target.phone}${outcome.simulated ? ' by the built-in simulator' : ''}.`
    );
  });

  r.post('/:id/damage', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    if (!isRecords(req.user)) return deny(res);
    const description = String(req.body.description || '').trim();
    if (!description) return notify(res, `/garage/${jc.id}`, 'Describe the damage.', 'bad');
    run(
      'INSERT INTO damage_reports (job_card_id,accident_date,location,description,evidence,estimated_cost,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
      jc.id, req.body.accident_date || null, String(req.body.location || ''), description,
      String(req.body.evidence || ''), Number(req.body.estimated_cost || 0), req.user.id, now()
    );
    audit(req.user, 'damage_report_recorded', 'garage', 'job_card', jc.id, description, req.ipAddress);
    notify(res, `/garage/${jc.id}`, 'Damage report recorded.');
  });

  r.post('/:id/cancel', (req, res) => {
    const jc = load(Number(req.params.id));
    if (!jc) return res.status(404).send('Job card not found.');
    if (!isRecords(req.user)) return deny(res);
    if (jc.status === 'released') return notify(res, `/garage/${jc.id}`, 'A released job card cannot be cancelled.', 'bad');
    run("UPDATE job_cards SET status='cancelled' WHERE id=?", jc.id);
    if (jc.vehicle_id) run("UPDATE vehicles SET status='available' WHERE id=?", jc.vehicle_id);
    audit(req.user, 'cancelled', 'garage', 'job_card', jc.id, 'Job card cancelled', req.ipAddress);
    notify(res, `/garage/${jc.id}`, 'Job card cancelled.', 'warn');
  });

  return r;
};
