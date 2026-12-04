'use strict';
/**
 * Garage repair workflow (stages F → S).
 *
 *   F  Mechanical Maintenance Unit      ┐
 *   G  Body Repair and Painting Unit    │  department work orders
 *   H  Upholstery Maintenance Unit      │
 *   J  Auto Electrical Unit             ┘
 *   K  Submit Completion Report   (each unit reports the work it performed)
 *   L  Inspection and Control Review
 *   M  All work completed?  No → N Return for Additional Work → back to F/G/H/J
 *   O  Final Inspection
 *   P  Approve Vehicle Release
 *   Q  Send SMS Notification (see src/sms.js)
 *   R  Vehicle Collection
 *   S  Archive Complete Vehicle History
 *
 * The Inspection and Control Unit is the control point: it reviews every
 * completion report, runs the final inspection and approves the release. The
 * Garage Records and Documentation Unit collects and archives the history.
 */
const { all, get, run, now } = require('./db');
const { audit, jobCardCost } = require('./workflow');
const { scopeSql, readOnly, unitKeyFor, isInsurance } = require('./auth');
const sms = require('./sms');

/** The four repair units that must report before the control review. */
const UNITS = [
  { key: 'mechanical', label: 'Mechanical Maintenance Unit', match: /Mechanical/i },
  { key: 'body', label: 'Body Repair and Painting Unit', match: /Body Repair|Body and Painting|Painting/i },
  { key: 'upholstery', label: 'Upholstery Maintenance and Support Unit', match: /Upholstery/i },
  { key: 'electrical', label: 'Auto Electrical Unit', match: /Auto Electric|Electrical/i },
];

const UNIT_STATUS = ['pending', 'in_progress', 'completion_submitted', 'approved', 'returned'];
const UNIT_LABEL = {
  pending: 'Pending acceptance',
  in_progress: 'Work in progress',
  completion_submitted: 'Completion report submitted',
  approved: 'Completion report accepted',
  returned: 'Returned for additional work',
};

/** Standard vehicle-entry checklist, checked by Inspection & Control at reception. */
const ENTRY_CHECKLIST = [
  'Vehicle documents and registration checked',
  'Duty officer / driver identity verified',
  'Body, paint and panel condition inspected',
  'Tyres, lights and mirrors checked',
  'Fuel, oil and coolant levels checked',
  'Tools and equipment accounted for',
  'Valuables and personal items removed',
  'Damage / accident report attached',
];

/** Standard completion checklist, checked at the final inspection. */
const FINAL_CHECKLIST = [
  'All repair work completed and tested',
  'Road test passed',
  'Body, paint and interior cleaned',
  'Parts replaced and old parts returned to the store',
  'Fluids topped up and no leaks',
  'Vehicle documents and keys ready for collection',
];

const checklistByPhase = (phase) =>
  phase === 'final' ? FINAL_CHECKLIST : phase === 'entry' ? ENTRY_CHECKLIST : [];

/** The nine display stages of the vehicle workflow. */
const STEPS = [
  { key: 'reception', label: 'Vehicle reception', short: 'Reception' },
  { key: 'approval', label: 'Value approval', short: 'Approval' },
  { key: 'department_work', label: 'Department repair work', short: 'Repair' },
  { key: 'control_review', label: 'Inspection and Control review', short: 'Review' },
  { key: 'final_inspection', label: 'Final inspection', short: 'Inspection' },
  { key: 'release', label: 'Approve vehicle release', short: 'Release' },
  { key: 'notification', label: 'Send SMS notification', short: 'SMS' },
  { key: 'collection', label: 'Vehicle collection', short: 'Collection' },
  { key: 'archive', label: 'Archive complete vehicle history', short: 'Archive' },
];

/** Where a job card currently sits in the workflow. */
function stage(jobCard) {
  if (!jobCard) return { key: 'unknown', label: 'Unknown', index: -1 };
  const key = (() => {
    if (jobCard.status === 'cancelled') return 'cancelled';
    if (jobCard.status === 'archived') return 'archive';
    if (jobCard.status === 'collected') return 'collection';
    if (jobCard.status === 'released') return 'notification';
    if (jobCard.status === 'completed') return 'release';
    if (jobCard.status === 'awaiting_qc') return 'final_inspection';
    if (jobCard.status === 'awaiting_review') return 'control_review';
    if (jobCard.approval_status !== 'approved') return 'approval';
    return 'department_work';
  })();
  if (key === 'cancelled') return { key, label: 'Cancelled', index: -1 };
  const index = STEPS.findIndex((s) => s.key === key);
  return { key, label: STEPS[index].label, index };
}

/** Step states for the progress tracker: done / current / todo. */
function progress(jobCard) {
  const current = stage(jobCard);
  return STEPS.map((step, i) => ({
    ...step,
    state: current.index < 0 ? 'todo' : i < current.index ? 'done' : i === current.index ? 'current' : 'todo',
  }));
}

const departments = (jobCardId) =>
  all(
    `SELECT d.*, v.full_name AS reviewer_name, a.full_name AS assignee_name
     FROM job_departments d
     LEFT JOIN users v ON v.id=d.reviewed_by
     LEFT JOIN users a ON a.id=d.assigned_to
     WHERE d.job_card_id=? ORDER BY d.id`,
    jobCardId
  );

const reports = (jobCardId) =>
  all(
    `SELECT r.*, u.full_name AS submitter, v.full_name AS reviewer, d.unit_name, d.round
     FROM completion_reports r
     LEFT JOIN users u ON u.id=r.submitted_by
     LEFT JOIN users v ON v.id=r.reviewed_by
     LEFT JOIN job_departments d ON d.id=r.job_department_id
     WHERE r.job_card_id=? ORDER BY r.id DESC`,
    jobCardId
  );

const inspections = (jobCardId) =>
  all(
    `SELECT i.*, u.full_name AS inspector_name FROM inspections i
     LEFT JOIN users u ON u.id=i.inspector_id WHERE i.job_card_id=? ORDER BY i.id DESC`,
    jobCardId
  );

/** Create the four department work orders (idempotent). */
function ensureWorkflow(jobCard) {
  if (!jobCard) return [];
  UNITS.forEach((unit) =>
    run(
      `INSERT OR IGNORE INTO job_departments (job_card_id,unit_key,unit_name,status,round,created_at)
       VALUES (?,?,?,?,?,?)`,
      jobCard.id, unit.key, unit.label, 'pending', 1, now()
    )
  );
  return departments(jobCard.id);
}

const unitFor = (user) => UNITS.find((u) => u.key === unitKeyFor(user)) || null;
const isGarageStaff = (user) => Boolean(unitKeyFor(user) || user?.role === 'inspection_control' || user?.role === 'garage_records');
const isInspectionControl = (user) => user?.role === 'inspection_control';
const isRecords = (user) => user?.role === 'garage_records';

const canManage = (user) => isInspectionControl(user) || isRecords(user);
const canReview = (user) => !!user && !readOnly(user) && isInspectionControl(user);
const canRelease = (user) => canReview(user);
const canCollect = (user) => !!user && !readOnly(user) && isRecords(user);
const canArchive = (user) => canCollect(user);

/** Each repair unit only works on its own work orders. */
function canWorkOn(user, jobCard, dep) {
  if (!user || readOnly(user) || !dep) return false;
  return unitKeyFor(user) === dep.unit_key;
}

function partsIssued(jobCardId) {
  return all(
    "SELECT part_name, qty FROM job_parts WHERE job_card_id=? AND status='issued' ORDER BY id",
    jobCardId
  );
}

/** Saved entry or final checklist for a job card, in the standard order. */
function savedChecklist(jobCardId, phase) {
  const rows = all(
    'SELECT * FROM job_checklists WHERE job_card_id=? AND phase=? ORDER BY id',
    jobCardId, phase
  );
  const saved = new Map(rows.map((r) => [r.item, r]));
  return checklistByPhase(phase).map((item) => {
    const row = saved.get(item);
    return { item, checked: Boolean(row?.checked), checked_at: row?.checked_at || null, checked_by: row?.checked_by || null };
  });
}

/** Replace the checklist of a job card and record every tick. */
function saveChecklist(jobCardId, phase, checkedItems, user) {
  const items = checklistByPhase(phase);
  if (!jobCardId || !items.length) return [];
  const checked = new Set(
    [].concat(checkedItems || []).map((v) => String(v || '').trim()).filter(Boolean)
  );
  run('DELETE FROM job_checklists WHERE job_card_id=? AND phase=?', jobCardId, phase);
  items.forEach((item) => {
    const isChecked = checked.has(item);
    run(
      `INSERT INTO job_checklists (job_card_id,phase,item,checked,checked_by,checked_at,created_at)
       VALUES (?,?,?,?,?,?,?)`,
      jobCardId, phase, item, isChecked ? 1 : 0,
      isChecked ? user?.id || null : null, isChecked ? now() : null, now()
    );
  });
  return savedChecklist(jobCardId, phase);
}

function checklistProgress(jobCardId, phase) {
  const items = savedChecklist(jobCardId, phase);
  return { total: items.length, checked: items.filter((i) => i.checked).length, items };
}

/** Prior completed jobs this repair unit did on the same vehicle. */
function unitVehicleHistory(unitKey, plate, excludeJobId = 0) {
  if (!unitKey || !plate) return [];
  return all(
    `SELECT j.id, j.job_no, j.vehicle_plate, j.complaint, j.status, j.completed_at,
            d.unit_name, d.status AS unit_status
     FROM job_departments d JOIN job_cards j ON j.id=d.job_card_id
     WHERE d.unit_key=? AND j.vehicle_plate=? AND j.id<>?
       AND j.status IN ('completed','released','collected','archived')
     ORDER BY j.id DESC LIMIT 8`,
    unitKey, plate, Number(excludeJobId || 0)
  );
}

/* ------------------------------------------------------------------ */
/* repair unit dashboard: only this unit's work orders and reports      */
/* ------------------------------------------------------------------ */
const UNIT_SELECT = `d.*, j.job_no, j.vehicle_plate, j.vehicle_model, j.complaint,
  j.status AS job_status, j.approval_status, j.priority, j.owner_name, j.owner_phone,
  j.estimated_cost, u.full_name AS assignee_name`;

function unitWorkOrders(user, unitKey, { status = '', q = '' } = {}) {
  const sc = scopeSql(user, 'j');
  const where = ['d.unit_key=?', sc.sql, "j.status NOT IN ('cancelled','archived')"];
  const params = [unitKey, ...sc.params];
  if (UNIT_STATUS.includes(status)) {
    where.push('d.status=?');
    params.push(status);
  }
  if (q) {
    where.push('(j.job_no LIKE ? OR j.vehicle_plate LIKE ? OR j.complaint LIKE ?)');
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  return all(
    `SELECT ${UNIT_SELECT} FROM job_departments d JOIN job_cards j ON j.id=d.job_card_id
     LEFT JOIN users u ON u.id=d.assigned_to
     WHERE ${where.join(' AND ')}
     ORDER BY CASE d.status WHEN 'completion_submitted' THEN 0 WHEN 'returned' THEN 1
              WHEN 'in_progress' THEN 2 WHEN 'pending' THEN 3 ELSE 4 END, j.id DESC
     LIMIT 250`,
    ...params
  );
}

function unitReports(user, unitKey) {
  const sc = scopeSql(user, 'j');
  return all(
    `SELECT r.*, j.job_no, j.vehicle_plate, u.full_name AS submitter, v.full_name AS reviewer
     FROM completion_reports r JOIN job_cards j ON j.id=r.job_card_id
     LEFT JOIN users u ON u.id=r.submitted_by LEFT JOIN users v ON v.id=r.reviewed_by
     WHERE r.unit_key=? AND ${sc.sql} ORDER BY r.id DESC LIMIT 200`,
    unitKey, ...sc.params
  );
}

function unitSummary(user, unitKey) {
  const sc = scopeSql(user, 'j');
  const orders = get(
    `SELECT COUNT(*) total, COUNT(DISTINCT d.job_card_id) vehicles,
            SUM(CASE WHEN d.status='pending' THEN 1 ELSE 0 END) pending,
            SUM(CASE WHEN d.status='in_progress' THEN 1 ELSE 0 END) in_progress,
            SUM(CASE WHEN d.status='completion_submitted' THEN 1 ELSE 0 END) submitted,
            SUM(CASE WHEN d.status='returned' THEN 1 ELSE 0 END) returned,
            SUM(CASE WHEN d.status='approved' THEN 1 ELSE 0 END) approved
     FROM job_departments d JOIN job_cards j ON j.id=d.job_card_id
     WHERE d.unit_key=? AND ${sc.sql}`,
    unitKey, ...sc.params
  );
  const reports = get(
    `SELECT COUNT(*) total, SUM(CASE WHEN r.status='submitted' THEN 1 ELSE 0 END) submitted,
            SUM(CASE WHEN r.status='accepted' THEN 1 ELSE 0 END) accepted,
            SUM(CASE WHEN r.status='returned' THEN 1 ELSE 0 END) returned,
            COALESCE(SUM(CASE WHEN r.status='accepted' THEN r.cost ELSE 0 END),0) cost
     FROM completion_reports r JOIN job_cards j ON j.id=r.job_card_id
     WHERE r.unit_key=? AND ${sc.sql}`,
    unitKey, ...sc.params
  );
  return {
    total: Number(orders.total || 0),
    vehicles: Number(orders.vehicles || 0),
    pending: Number(orders.pending || 0),
    in_progress: Number(orders.in_progress || 0),
    submitted: Number(orders.submitted || 0),
    returned: Number(orders.returned || 0),
    approved: Number(orders.approved || 0),
    reports: {
      total: Number(reports.total || 0),
      submitted: Number(reports.submitted || 0),
      accepted: Number(reports.accepted || 0),
      returned: Number(reports.returned || 0),
      cost: Number(reports.cost || 0),
    },
  };
}

/** Repair cost: accepted completion reports, otherwise parts + labour. */
function repairCost(jobCard) {
  const reported = get(
    "SELECT COALESCE(SUM(cost),0) c FROM completion_reports WHERE job_card_id=? AND status='accepted'",
    jobCard.id
  ).c;
  return Number(reported) > 0 ? Number(reported) : jobCardCost(jobCard.id);
}

/* ------------------------------------------------------------------ */
/* stage F–J: accept work and report completion                        */
/* ------------------------------------------------------------------ */
function acceptWork(jobCard, dep, user, ip = '') {
  if (!canWorkOn(user, jobCard, dep)) {
    return { ok: false, error: 'You are not assigned to this repair unit.' };
  }
  if (['cancelled', 'archived'].includes(jobCard.status)) {
    return { ok: false, error: 'This job card is closed.' };
  }
  if (jobCard.approval_status !== 'approved') {
    return { ok: false, error: 'The job card must be approved before repair work starts.' };
  }
  if (!['pending', 'returned'].includes(dep.status)) {
    return { ok: false, error: `${dep.unit_name} is already ${UNIT_LABEL[dep.status] || dep.status}.` };
  }
  run(
    `UPDATE job_departments SET status='in_progress', assigned_to=?, started_at=COALESCE(started_at,?), review_note=NULL WHERE id=?`,
    user.id, now(), dep.id
  );
  if (!['in_progress', 'awaiting_review', 'awaiting_qc', 'completed', 'released', 'collected', 'archived'].includes(jobCard.status)) {
    run("UPDATE job_cards SET status='in_progress' WHERE id=?", jobCard.id);
  }
  audit(
    user, 'work_order_accepted', 'garage', 'job_card', jobCard.id,
    `${dep.unit_name} · round ${dep.round}`, ip
  );
  return { ok: true };
}

/** Stage K: the unit submits its completion report. */
function submitReport(jobCard, dep, user, data = {}, ip = '') {
  if (!canWorkOn(user, jobCard, dep)) {
    return { ok: false, error: 'You are not assigned to this repair unit.' };
  }
  if (['cancelled', 'archived'].includes(jobCard.status)) {
    return { ok: false, error: 'This job card is closed.' };
  }
  if (!['pending', 'in_progress', 'returned'].includes(dep.status)) {
    return { ok: false, error: `${dep.unit_name} has already submitted a completion report.` };
  }
  const workPerformed = String(data.work_performed || '').trim();
  if (!workPerformed) {
    return { ok: false, error: 'Describe the work performed before submitting the completion report.' };
  }
  const hours = Math.max(0, Number(data.labour_hours || 0));
  const cost = Math.max(0, Number(data.cost || 0));
  if (!Number.isFinite(hours) || !Number.isFinite(cost)) {
    return { ok: false, error: 'Labour hours and cost must be numbers.' };
  }
  run(
    `INSERT INTO completion_reports (job_card_id,job_department_id,unit_key,work_performed,parts_used,
      labour_hours,cost,road_test,remarks,status,submitted_by,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    jobCard.id, dep.id, dep.unit_key, workPerformed, String(data.parts_used || ''),
    hours, cost, String(data.road_test || ''), String(data.remarks || ''), 'submitted', user.id, now()
  );
  run(
    `UPDATE job_departments SET status='completion_submitted', submitted_at=?, assigned_to=?, started_at=COALESCE(started_at,?), review_note=NULL WHERE id=?`,
    now(), user.id, now(), dep.id
  );
  run("UPDATE job_cards SET status='awaiting_review' WHERE id=?", jobCard.id);
  audit(
    user, 'completion_report_submitted', 'garage', 'job_card', jobCard.id,
    `${dep.unit_name} · round ${dep.round} · ${cost} ETB`, ip
  );
  return { ok: true };
}

/* ------------------------------------------------------------------ */
/* stages L/M/N: Inspection and Control review                         */
/* ------------------------------------------------------------------ */
function review(jobCard, user, { decision = 'accept', note = '' } = {}, ip = '') {
  if (!canReview(user)) {
    return { ok: false, error: 'Only the Inspection and Control Unit may review completed work.' };
  }
  if (jobCard.status !== 'awaiting_review') {
    return { ok: false, error: 'This vehicle is not awaiting an Inspection and Control review.' };
  }
  const current = departments(jobCard.id);
  const submitted = current.filter((d) => d.status === 'completion_submitted');
  if (!submitted.length) return { ok: false, error: 'No completion report has been submitted yet.' };
  const comment = String(note || '').trim();

  if (decision === 'return') {
    submitted.forEach((d) => {
      run(
        `UPDATE job_departments SET status='returned', round=round+1, reviewed_by=?, reviewed_at=?, review_note=? WHERE id=?`,
        user.id, now(), comment, d.id
      );
      run(
        `UPDATE completion_reports SET status='returned', reviewed_by=?, reviewed_at=?, review_note=? WHERE job_department_id=? AND status='submitted'`,
        user.id, now(), comment, d.id
      );
    });
    run(
      `INSERT INTO inspections (job_card_id,kind,findings,recommendation,result,inspector_id,created_at)
       VALUES (?,?,?,?,?,?,?)`,
      jobCard.id, 'inspection_control',
      `Returned for additional work: ${submitted.map((d) => d.unit_name).join(', ')}`,
      comment || 'Complete the additional work and resubmit the completion report.', 'returned', user.id, now()
    );
    run("UPDATE job_cards SET status='in_progress', review_note=?, reviewed_by=?, reviewed_at=? WHERE id=?", comment, user.id, now(), jobCard.id);
    audit(
      user, 'work_returned', 'garage', 'job_card', jobCard.id,
      `Return for additional work: ${submitted.map((d) => d.unit_name).join(', ')}${comment ? ' · ' + comment : ''}`, ip
    );
    return { ok: true, returned: submitted.length, status: 'in_progress' };
  }

  submitted.forEach((d) => {
    run(
      `UPDATE job_departments SET status='approved', reviewed_by=?, reviewed_at=?, review_note=? WHERE id=?`,
      user.id, now(), comment, d.id
    );
    run(
      `UPDATE completion_reports SET status='accepted', reviewed_by=?, reviewed_at=?, review_note=? WHERE job_department_id=? AND status='submitted'`,
      user.id, now(), comment, d.id
    );
  });
  run(
    `INSERT INTO inspections (job_card_id,kind,findings,recommendation,result,inspector_id,created_at)
     VALUES (?,?,?,?,?,?,?)`,
    jobCard.id, 'inspection_control',
    `Completion reports accepted: ${submitted.map((d) => d.unit_name).join(', ')}`,
    comment, 'passed', user.id, now()
  );
  const outstanding = departments(jobCard.id).filter((d) => d.status !== 'approved');
  if (outstanding.length) {
    run(
      "UPDATE job_cards SET status='in_progress', review_note=?, reviewed_by=?, reviewed_at=? WHERE id=?",
      `Waiting for: ${outstanding.map((d) => d.unit_name).join(', ')}`, user.id, now(), jobCard.id
    );
    audit(
      user, 'review_pending_units', 'garage', 'job_card', jobCard.id,
      `Accepted ${submitted.length} report(s); ${outstanding.length} unit(s) still to complete`, ip
    );
    return { ok: true, outstanding: outstanding.length, status: 'in_progress' };
  }
  run(
    "UPDATE job_cards SET status='awaiting_qc', review_note=?, reviewed_by=?, reviewed_at=? WHERE id=?",
    comment || 'All work completed — forwarded to final inspection.', user.id, now(), jobCard.id
  );
  audit(
    user, 'review_completed', 'garage', 'job_card', jobCard.id,
    `All ${submitted.length} completion reports accepted · forwarded to final inspection`, ip
  );
  return { ok: true, outstanding: 0, status: 'awaiting_qc' };
}

/* ------------------------------------------------------------------ */
/* stage O: final inspection                                           */
/* ------------------------------------------------------------------ */
function finalInspection(jobCard, user, { result = 'passed', findings = '', recommendation = '' } = {}, ip = '') {
  if (!canReview(user)) {
    return { ok: false, error: 'Only the Inspection and Control Unit may perform the final inspection.' };
  }
  if (jobCard.status !== 'awaiting_qc') {
    return { ok: false, error: 'The vehicle is not awaiting a final inspection.' };
  }
  const passed = result !== 'failed';
  run(
    `INSERT INTO inspections (job_card_id,kind,findings,recommendation,result,inspector_id,created_at)
     VALUES (?,?,?,?,?,?,?)`,
    jobCard.id, 'final_inspection', String(findings || ''), String(recommendation || ''),
    passed ? 'passed' : 'failed', user.id, now()
  );
  if (passed) {
    run(
      "UPDATE job_cards SET status='completed', final_inspection_at=?, completed_at=? WHERE id=?",
      now(), now(), jobCard.id
    );
    audit(user, 'final_inspection_passed', 'garage', 'job_card', jobCard.id, String(findings || ''), ip);
    return { ok: true, passed: true, status: 'completed' };
  }
  const open = departments(jobCard.id);
  open.forEach((d) => {
    run(
      `UPDATE job_departments SET status='returned', round=round+1, reviewed_by=?, reviewed_at=?, review_note=? WHERE id=?`,
      user.id, now(), 'Final inspection failed — additional work required.', d.id
    );
    run(
      `UPDATE completion_reports SET status='returned', reviewed_by=?, reviewed_at=?, review_note=? WHERE job_department_id=? AND status='accepted'`,
      user.id, now(), 'Final inspection failed — additional work required.', d.id
    );
  });
  run("UPDATE job_cards SET status='in_progress', review_note=? WHERE id=?", 'Final inspection failed — returned for additional work.', jobCard.id);
  audit(
    user, 'final_inspection_failed', 'garage', 'job_card', jobCard.id,
    `Returned for additional work${findings ? ' · ' + findings : ''}`, ip
  );
  return { ok: true, passed: false, status: 'in_progress' };
}

/* ------------------------------------------------------------------ */
/* stages P/Q: release approval and SMS notification                   */
/* ------------------------------------------------------------------ */
async function approveRelease(jobCard, user, ip = '') {
  if (!canRelease(user)) {
    return { ok: false, error: 'Only the Inspection and Control Unit may approve a vehicle release.' };
  }
  if (jobCard.status !== 'completed') {
    return { ok: false, error: 'Only a vehicle that passed the final inspection can be released.' };
  }
  if (jobCard.approval_status !== 'approved') {
    return { ok: false, error: 'The job card value is not approved.' };
  }
  run(
    `UPDATE job_cards SET status='released', release_approved_by=?, release_approved_at=?, actual_cost=? WHERE id=?`,
    user.id, now(), repairCost(jobCard), jobCard.id
  );
  audit(
    user, 'release_approved', 'garage', 'job_card', jobCard.id,
    `Release approved for ${jobCard.vehicle_plate}`, ip
  );
  const notification = await sms.sendVehicleReady(jobCard, user, ip);
  if (notification.ok) {
    run('UPDATE job_cards SET sms_sent_at=? WHERE id=?', now(), jobCard.id);
  }
  return { ok: true, sms: notification };
}

/* ------------------------------------------------------------------ */
/* stage R: vehicle collection                                         */
/* ------------------------------------------------------------------ */
function recordCollection(jobCard, user, data = {}, ip = '') {
  if (!canCollect(user)) {
    return { ok: false, error: 'Only the Inspection and Control or Records Unit may record a collection.' };
  }
  if (jobCard.status !== 'released') {
    return { ok: false, error: 'The vehicle has not been released for collection.' };
  }
  const collectedByName = String(data.collected_by_name || '').trim() || 'Vehicle owner';
  const mobile = sms.normalizePhone(String(data.contact_phone || '').trim()) || sms.ownerFor(jobCard).phone;
  const cost = repairCost(jobCard);
  const issued = partsIssued(jobCard.id);
  const partsUsed = issued.map((p) => `${p.qty} × ${p.part_name}`).join(', ');
  const due = new Date(Date.now() + 180 * 24 * 3600 * 1000).toISOString().slice(0, 10);

  run(
    `UPDATE job_cards SET status='collected', collected_at=?, collected_by=?, collected_by_name=? WHERE id=?`,
    now(), user.id, collectedByName, jobCard.id
  );
  if (jobCard.vehicle_id) {
    run("UPDATE vehicles SET status='available' WHERE id=?", jobCard.vehicle_id);
    if (mobile) run('UPDATE vehicles SET owner_phone=? WHERE id=?', mobile, jobCard.vehicle_id);
  }
  const existing = get('SELECT id FROM maintenance_records WHERE job_card_id=?', jobCard.id);
  if (existing) {
    run(
      `UPDATE maintenance_records SET service_type=?, work_performed=?, parts_used=?, cost=?, next_service_due=?, created_by=?, created_at=? WHERE id=?`,
      jobCard.request_source, jobCard.complaint, partsUsed, cost, due, user.id, now(), existing.id
    );
  } else {
    run(
      `INSERT INTO maintenance_records (job_card_id,vehicle_plate,service_type,work_performed,parts_used,cost,next_service_due,created_by,created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      jobCard.id, jobCard.vehicle_plate, jobCard.request_source, jobCard.complaint, partsUsed,
      cost, due, user.id, now()
    );
  }
  audit(
    user, 'vehicle_collected', 'garage', 'job_card', jobCard.id,
    `Collected by ${collectedByName}${mobile ? ' · ' + mobile : ''} · cost ${cost} ETB · next service ${due}`, ip
  );
  return { ok: true, collectedByName, cost, due };
}

/* ------------------------------------------------------------------ */
/* stage S: archive the complete vehicle history                       */
/* ------------------------------------------------------------------ */
function archive(jobCard, user, ip = '') {
  if (!canArchive(user)) {
    return { ok: false, error: 'Only the Inspection and Control or Records Unit may archive a vehicle history.' };
  }
  if (jobCard.status !== 'collected') {
    return { ok: false, error: 'Only a collected vehicle can be archived.' };
  }
  const vehicle = jobCard.vehicle_id ? get('SELECT * FROM vehicles WHERE id=?', jobCard.vehicle_id) : null;
  const snapshot = {
    archived_at: now(),
    vehicle: vehicle || { plate: jobCard.vehicle_plate },
    job_card: jobCard,
    departments: departments(jobCard.id),
    completion_reports: reports(jobCard.id),
    inspections: inspections(jobCard.id),
    parts: all('SELECT part_name,qty,unit_price,status FROM job_parts WHERE job_card_id=? ORDER BY id', jobCard.id),
    approvals: all(
      "SELECT level,required_role,status,comment,acted_at FROM approvals WHERE entity_type='job_card' AND entity_id=? ORDER BY level",
      jobCard.id
    ),
    claim: jobCard.claim_id ? get('SELECT claim_no,status,claimed_amount,approved_amount,settled_amount FROM claims WHERE id=?', jobCard.claim_id) : null,
    sms: sms.messagesFor(jobCard.id).map((m) => ({ phone: m.phone, status: m.status, sent_at: m.sent_at, reference: m.reference })),
  };
  const summary = `${jobCard.job_no} · ${jobCard.vehicle_plate} · ${repairCost(jobCard)} ETB · archived ${now().slice(0, 10)}`;
  const id = run(
    `INSERT INTO vehicle_archives (job_card_id,vehicle_plate,vehicle_model,summary,history,archived_by,created_at)
     VALUES (?,?,?,?,?,?,?)`,
    jobCard.id, jobCard.vehicle_plate, jobCard.vehicle_model || '',
    summary, JSON.stringify(snapshot), user.id, now()
  ).id;
  run("UPDATE job_cards SET status='archived', archived_at=? WHERE id=?", now(), jobCard.id);
  audit(user, 'history_archived', 'garage', 'job_card', jobCard.id, summary, ip);
  return { ok: true, id, summary };
}

/* ------------------------------------------------------------------ */
/* queries for the control screen                                      */
/* ------------------------------------------------------------------ */
function queue(user) {
  const sc = scopeSql(user, 'j');
  return all(
    `SELECT j.*,
            (SELECT COUNT(*) FROM job_departments d WHERE d.job_card_id=j.id AND d.status='completion_submitted') AS reports_waiting,
            (SELECT COUNT(*) FROM job_departments d WHERE d.job_card_id=j.id AND d.status!='approved') AS units_open,
            (SELECT COUNT(*) FROM job_departments d WHERE d.job_card_id=j.id) AS units_total
     FROM job_cards j
     WHERE j.status IN ('assigned','in_progress','awaiting_review','awaiting_qc','completed','released','collected')
       AND ${sc.sql}
     ORDER BY CASE j.status
       WHEN 'awaiting_review' THEN 0 WHEN 'awaiting_qc' THEN 1 WHEN 'completed' THEN 2
       WHEN 'released' THEN 3 WHEN 'collected' THEN 4 ELSE 5 END, j.id`,
    ...sc.params
  );
}

function workload() {
  return all(
    `SELECT d.unit_key, d.unit_name,
            SUM(CASE WHEN d.status IN ('pending','in_progress','returned') THEN 1 ELSE 0 END) open_jobs,
            SUM(CASE WHEN d.status='completion_submitted' THEN 1 ELSE 0 END) waiting_review,
            SUM(CASE WHEN d.status='approved' THEN 1 ELSE 0 END) accepted
     FROM job_departments d GROUP BY d.unit_key, d.unit_name
     ORDER BY d.unit_name`
  );
}

function counts() {
  const status = all('SELECT status, COUNT(*) n FROM job_cards GROUP BY status');
  const map = {};
  status.forEach((r) => (map[r.status] = Number(r.n)));
  const smsCounts = sms.counts();
  return {
    awaitingReview: map.awaiting_review || 0,
    awaitingFinal: map.awaiting_qc || 0,
    awaitingRelease: map.completed || 0,
    awaitingCollection: map.released || 0,
    collected: map.collected || 0,
    archived: map.archived || 0,
    inWorkshop: map.in_progress || 0,
    sms: smsCounts,
  };
}

function vehicleHistory(plate, user = null) {
  const clean = String(plate || '').trim().toUpperCase();
  if (!clean) return null;
  /* Scope every record to the user's department, so a history search never
     reveals another department's job cards, costs or notifications. */
  const sc = user ? scopeSql(user, 'j') : { sql: '1=1', params: [] };
  return {
    plate: clean,
    vehicle: get('SELECT * FROM vehicles WHERE plate=?', clean),
    jobs: all(`SELECT j.* FROM job_cards j WHERE j.vehicle_plate=? AND ${sc.sql} ORDER BY j.id DESC`, clean, ...sc.params),
    maintenance: all(
      `SELECT m.* FROM maintenance_records m JOIN job_cards j ON j.id=m.job_card_id
       WHERE m.vehicle_plate=? AND ${sc.sql} ORDER BY m.id DESC`, clean, ...sc.params
    ),
    archives: all(
      `SELECT a.* FROM vehicle_archives a JOIN job_cards j ON j.id=a.job_card_id
       WHERE a.vehicle_plate=? AND ${sc.sql} ORDER BY a.id DESC`, clean, ...sc.params
    ),
    sms: all(
      `SELECT s.* FROM sms_messages s JOIN job_cards j ON j.id=s.job_card_id
       WHERE s.vehicle_plate=? AND ${sc.sql} ORDER BY s.id DESC`, clean, ...sc.params
    ),
  };
}

function archiveFor(jobCardId) {
  const row = get('SELECT * FROM vehicle_archives WHERE job_card_id=? ORDER BY id DESC', jobCardId);
  if (!row) return null;
  try {
    return { ...row, snapshot: JSON.parse(row.history || '{}') };
  } catch {
    return { ...row, snapshot: {} };
  }
}

module.exports = {
  UNITS, UNIT_STATUS, UNIT_LABEL, ENTRY_CHECKLIST, FINAL_CHECKLIST, STEPS,
  stage, progress, departments, reports, inspections, ensureWorkflow,
  unitFor, isGarageStaff, isInspectionControl, isRecords,
  canManage, canReview, canRelease, canCollect, canArchive, canWorkOn,
  acceptWork, submitReport, review, finalInspection, approveRelease,
  recordCollection, archive, repairCost, partsIssued,
  savedChecklist, saveChecklist, checklistProgress, checklistByPhase, unitVehicleHistory,
  queue, workload, counts, vehicleHistory, archiveFor,
  unitWorkOrders, unitReports, unitSummary,
};
