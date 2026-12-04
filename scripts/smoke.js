'use strict';
/**
 * End-to-end verification of the seven-role Garage & Insurance system.
 *
 * Starts a throw-away server/database, drives it over HTTP as each role, then
 * asserts both HTTP outcomes and the persisted database state.
 *
 *   npm test
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.SMOKE_PORT || 3998);
const DB_PATH = path.join(ROOT, 'data', 'smoke-run', `smoke-${process.pid}.db`);
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
['', '-wal', '-shm'].forEach((s) => {
  try {
    fs.unlinkSync(DB_PATH + s);
  } catch {}
});

let pass = 0;
const failures = [];
function check(cond, msg, extra = '') {
  if (cond) {
    pass++;
    console.log(`  PASS  ${msg}`);
  } else {
    failures.push(msg);
    console.log(`  FAIL  ${msg}${extra ? ' — ' + extra : ''}`);
  }
}

process.env.DB_PATH = DB_PATH;
process.env.PORT = String(PORT);
const { app } = require('../server');
const server = app.listen(PORT);

const base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`${base}/health`);
      if (res.ok) return true;
    } catch {}
    await sleep(300);
  }
  return false;
}

class Client {
  constructor(username) {
    this.username = username;
    this.jar = {};
    this.csrf = '';
  }
  async request(method, url, data) {
    const headers = {};
    const cookies = Object.entries(this.jar)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    if (cookies) headers.cookie = cookies;
    let body;
    if (data) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      const params = new URLSearchParams();
      Object.entries(data).forEach(([k, v]) => params.append(k, v === undefined || v === null ? '' : String(v)));
      if (this.csrf) params.append('_csrf', this.csrf);
      body = params.toString();
    }
    const res = await fetch(base + url, { method, headers, body, redirect: 'manual' });
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
    (setCookies || []).filter(Boolean).forEach((c) => {
      const m = /^([^=]+)=([^;]*)/.exec(c);
      if (m && !/expires=Thu, 01 Jan 1970/i.test(c)) this.jar[m[1]] = m[2];
    });
    const text = await res.text();
    const m = /name="_csrf" value="([a-f0-9]+)"/.exec(text);
    if (m) this.csrf = m[1];
    return { status: res.status, location: res.headers.get('location') || '', text, headers: res.headers };
  }
  async get(url) {
    return this.request('GET', url);
  }
  async post(url, data = {}) {
    return this.request('POST', url, data);
  }
}

async function login(username, password = 'Police@2026') {
  const c = new Client(username);
  const res = await c.post('/login', { username, password });
  if (res.status !== 302) throw new Error(`login failed for ${username}: ${res.status}`);
  await c.get('/');
  return c;
}

function one(sql, ...params) {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    return db.prepare(sql).get(...params);
  } finally {
    db.close();
  }
}
const scalar = (sql, ...params) => Object.values(one(sql, ...params) || {})[0];

(async () => {
  if (!(await waitForServer())) {
    console.error('Server did not start.');
    server.close();
    process.exit(1);
  }
  console.log('\nEPF Garage & Insurance — end-to-end workflow\n');

  /* ---------------- roles and accounts ---------------- */
  console.log('Accounts and roles');
  const accounts = [
    'garage.mechanical', 'garage.body', 'garage.upholstery', 'garage.electrical',
    'garage.inspection', 'garage.records', 'insurance.officer',
  ];
  const clients = {};
  for (const username of accounts) clients[username] = await login(username);
  check(Object.keys(clients).length === 7, 'all seven role accounts sign in');
  check(scalar('SELECT COUNT(*) n FROM users') === 7, 'the roster is seven accounts, one per role');

  const records = clients['garage.records'];
  const inspection = clients['garage.inspection'];
  const insurance = clients['insurance.officer'];
  const mechanical = clients['garage.mechanical'];

  check((await mechanical.get('/garage/new')).status === 403, 'a repair unit cannot register a job card');
  check((await mechanical.get('/garage/flow')).status === 403, 'a repair unit cannot open the control queue');
  check((await mechanical.get('/claims')).status === 403, 'a repair unit cannot open the claims register');
  check((await mechanical.get('/insurers')).status === 403, 'a repair unit cannot open the insurer registry');
  check((await insurance.get('/garage')).status === 403, 'the Insurance account cannot open the garage register');
  check((await insurance.get('/admin/users')).status === 403, 'the Insurance account cannot administer users');
  check((await mechanical.get('/admin/users')).status === 403, 'a repair unit cannot administer users');
  check((await records.get('/garage/unit')).status === 403, 'Garage Records has no repair unit dashboard');

  /* ---------------- inspection reception ---------------- */
  console.log('\nInspection and Control reception');
  const receptionForm = await inspection.get('/garage/new');
  check(
    receptionForm.status === 200 && receptionForm.text.includes('Car entry checklist'),
    'Inspection & Control opens the vehicle reception form with the entry checklist'
  );
  const reception = await inspection.post('/garage', {
    vehicle_plate: 'EPF-2103',
    vehicle_model: 'Nissan Patrol',
    owner_name: 'Insp. Hana Girma',
    owner_phone: '0922 000 111',
    request_source: 'Internal Workshop',
    priority: 'normal',
    estimated_cost: '150000',
    complaint: 'Scheduled maintenance and electrical inspection.',
    entry_check: 'Vehicle documents and registration checked',
  });
  const receptionId = Number((/^\/garage\/(\d+)/.exec(reception.location) || [])[1]);
  check(reception.status === 302 && receptionId > 0, 'Inspection & Control registers vehicle maintenance');
  check(
    scalar('SELECT COUNT(*) n FROM job_departments WHERE job_card_id=?', receptionId) === 4,
    'inspection registration sends work orders to all four repair units'
  );
  check(
    scalar("SELECT COUNT(*) n FROM job_checklists WHERE job_card_id=? AND phase='entry'", receptionId) === 8,
    'the car entry checklist is stored on the job card'
  );
  check(
    scalar("SELECT COUNT(*) n FROM job_checklists WHERE job_card_id=? AND phase='entry' AND checked=1", receptionId) === 1,
    'the checked entry checklist item is recorded'
  );
  await records.post(`/garage/${receptionId}/cancel`);

  /* ---------------- job card ---------------- */
  console.log('\nVehicle reception');
  const created = await records.post('/garage', {
    vehicle_plate: 'EPF-2102',
    vehicle_model: 'Toyota Hilux',
    owner_name: 'Sgt. Dawit Alemu',
    owner_phone: '0911 123 456',
    request_source: 'Patrol Unit',
    priority: 'high',
    estimated_cost: '600000',
    workshop_id: '1',
    complaint: 'Engine overheating after patrol; front-right collision damage.',
    notes: 'Insurance claim expected.',
  });
  const jobId = Number((/^\/garage\/(\d+)/.exec(created.location) || [])[1]);
  check(created.status === 302 && jobId > 0, 'Garage Records registers a job card', `status ${created.status}`);
  const job = one('SELECT * FROM job_cards WHERE id=?', jobId);
  check(job && job.job_no.startsWith('JC-'), 'job number issued from the JC series', job && job.job_no);
  check(job.estimated_cost === 600000 && job.owner_phone === '0911 123 456', 'estimated cost and owner phone stored');
  check(job.approval_status === 'approved' && job.approved_amount === 600000, 'value is authorised by role alone (no approval levels)');
  check(scalar("SELECT COUNT(*) n FROM approvals WHERE entity_type='job_card' AND entity_id=?", jobId) === 1, 'one automatic authorisation row recorded');

  const assigned = await records.post(`/garage/${jobId}/assign`, { workshop_id: '1', technician_id: '1', priority: 'high' });
  check(assigned.status === 302 && one('SELECT status FROM job_cards WHERE id=?', jobId).status === 'assigned', 'workshop and technician assigned');
  check(scalar('SELECT COUNT(*) n FROM job_departments WHERE job_card_id=?', jobId) === 4, 'four repair unit work orders issued');
  check((await records.post(`/garage/${jobId}/start`)).status === 302 && one('SELECT status FROM job_cards WHERE id=?', jobId).status === 'in_progress', 'repair work started');

  /* ---------------- units ---------------- */
  console.log('\nRepair units');
  const unitRow = (key) => one('SELECT * FROM job_departments WHERE job_card_id=? AND unit_key=?', jobId, key);
  const UNIT_ACCOUNTS = [
    ['mechanical', 'garage.mechanical', 'Mechanical Maintenance Unit'],
    ['body', 'garage.body', 'Body Repair and Painting Unit'],
    ['upholstery', 'garage.upholstery', 'Upholstery Maintenance and Support Unit'],
    ['electrical', 'garage.electrical', 'Auto Electrical Unit'],
  ];
  for (const [key, username, label] of UNIT_ACCOUNTS) {
    const dep = unitRow(key);
    const c = clients[username];
    const dash = await c.get('/garage/unit');
    check(dash.status === 200 && dash.text.includes(label) && dash.text.includes(job.job_no), `${label} sees its own work order`);
    check((await c.post(`/garage/${jobId}/department/${dep.id}/accept`)).status === 302, `${label} accepts the work order`);
    const report = await c.post(`/garage/${jobId}/department/${dep.id}/report`, {
      work_performed: `${label} work completed and tested.`,
      parts_used: '1 × Radiator hose',
      labour_hours: '2',
      cost: '150000',
      road_test: 'Road test performed.',
      remarks: 'Within tolerance.',
    });
    check(report.status === 302 && one('SELECT status FROM job_departments WHERE id=?', dep.id).status === 'completion_submitted', `${label} submits a completion report`);
  }
  check(one('SELECT status FROM job_cards WHERE id=?', jobId).status === 'awaiting_review', 'all four reports forwarded to Inspection and Control');
  check(scalar('SELECT COUNT(*) n FROM completion_reports WHERE job_card_id=?', jobId) === 4, 'four completion reports recorded');

  const returned = await inspection.post(`/garage/${jobId}/review`, { decision: 'return', note: 'Front panel alignment outside tolerance.' });
  check(returned.status === 302 && one('SELECT status FROM job_cards WHERE id=?', jobId).status === 'in_progress', 'Inspection and Control returns the vehicle for additional work');
  check(scalar("SELECT COUNT(*) n FROM job_departments WHERE job_card_id=? AND status='returned' AND round=2", jobId) === 4, 'all four units reopened in a second round');

  for (const [key, username] of UNIT_ACCOUNTS) {
    const dep = unitRow(key);
    const c = clients[username];
    await c.post(`/garage/${jobId}/department/${dep.id}/accept`);
    await c.post(`/garage/${jobId}/department/${dep.id}/report`, {
      work_performed: 'Additional work completed after inspection.',
      labour_hours: '1',
      cost: '5000',
      road_test: 'Re-inspected.',
    });
  }
  const reviewed = await inspection.post(`/garage/${jobId}/review`, { decision: 'accept', note: 'Additional work verified.' });
  check(reviewed.status === 302 && one('SELECT status FROM job_cards WHERE id=?', jobId).status === 'awaiting_qc', 'accepted work forwarded to the final inspection');
  const qcPage = await inspection.get(`/garage/${jobId}`);
  check(
    qcPage.status === 200 && qcPage.text.includes('Completion checklist'),
    'the final inspection page shows the completion checklist'
  );
  await inspection.post(`/garage/${jobId}/qc`, { result: 'passed', findings: 'Road test passed, panel alignment within tolerance.' });
  check(one('SELECT status FROM job_cards WHERE id=?', jobId).status === 'completed', 'final inspection passed');

  /* ---------------- release, SMS, collection, archive ---------------- */
  console.log('\nRelease and collection');
  await inspection.post(`/garage/${jobId}/release`);
  const released = one('SELECT * FROM job_cards WHERE id=?', jobId);
  check(released.status === 'released' && !!released.release_approved_at, 'vehicle release approved');
  const sms = one('SELECT * FROM sms_messages WHERE job_card_id=? ORDER BY id DESC', jobId);
  check(sms && sms.status === 'sent' && sms.phone === '+251911123456', 'vehicle-ready SMS sent to the owner (simulated)', sms && `${sms.status} ${sms.phone}`);

  await records.post(`/garage/${jobId}/collect`, { collected_by_name: 'Sgt. Dawit Alemu', contact_phone: '+251 911 123 456' });
  check(one('SELECT status FROM job_cards WHERE id=?', jobId).status === 'collected', 'vehicle collection recorded');
  check(scalar('SELECT COUNT(*) n FROM maintenance_records WHERE job_card_id=?', jobId) === 1, 'maintenance history written at collection');
  check(scalar('SELECT status FROM vehicles WHERE plate=?', 'EPF-2102') === 'available', 'fleet vehicle restored to available');
  await records.post(`/garage/${jobId}/archive`);
  check(one('SELECT status FROM job_cards WHERE id=?', jobId).status === 'archived', 'complete vehicle history archived');
  check(scalar('SELECT COUNT(*) n FROM vehicle_archives WHERE job_card_id=?', jobId) === 1, 'archive snapshot stored');
  const historyPage = await records.get('/garage/history?plate=EPF-2102');
  check(historyPage.status === 200 && historyPage.text.includes('EPF-2102') && historyPage.text.includes('Archived snapshots'), 'vehicle history page shows the archived record');
  check((await mechanical.get('/garage/history?plate=EPF-2102')).status === 403, 'repair unit cannot open vehicle history');

  /* ---------------- accident hand-off ---------------- */
  console.log('\nAccident hand-off');
  await records.post(`/garage/${jobId}/damage`, {
    accident_date: '2026-11-28',
    location: 'Bole sub-city, Ring Road',
    description: 'Front-right collision with a civilian vehicle during patrol response.',
    evidence: 'Police report 118/2026, photographs IMG-2201 to IMG-2206',
    estimated_cost: '600000',
  });
  check(!!one('SELECT id FROM damage_reports WHERE job_card_id=?', jobId), 'damage report recorded by the garage');
  const insurer = one('SELECT * FROM insurers ORDER BY id LIMIT 1');
  const jobCardPage = await records.get(`/garage/${jobId}`);
  check(
    jobCardPage.status === 200 &&
      !jobCardPage.text.includes('Create insurance claim') &&
      !jobCardPage.text.includes('Forward to Insurance'),
    'garage job card carries no insurance claim form'
  );
  const staleClaim = await records.post(`/garage/${jobId}/claim`, {
    insurer_id: String(insurer.id),
    policy_no: 'EIC/2026/00123',
    claimed_amount: '600000',
  });
  check(staleClaim.status === 404, 'garage cannot register an insurance claim');
  const escalate = await insurance.post('/claims', {
    job_card_id: String(jobId),
    vehicle_plate: 'EPF-2102',
    insurer_id: String(insurer.id),
    policy_no: 'EIC/2026/00123',
    accident_date: '2026-11-28',
    accident_location: 'Bole sub-city, Ring Road',
    claimed_amount: '600000',
    description: 'Front-right collision with a civilian vehicle during patrol response.',
  });
  const claimId = Number((/^\/claims\/(\d+)/.exec(escalate.location) || [])[1]);
  check(escalate.status === 302 && claimId > 0, 'Insurance registers the claim for the garage accident report');
  const claim = one('SELECT * FROM claims WHERE id=?', claimId);
  check(claim.status === 'registered' && claim.job_card_id === jobId, 'claim registered and linked to the job card');

  /* ---------------- claim lifecycle ---------------- */
  console.log('\nInsurance claim management');
  await insurance.post(`/claims/${claimId}/document`, { doc_type: 'Police accident report', doc_name: 'Police report 118/2026', notes: 'Original held by Garage Records' });
  await insurance.post(`/claims/${claimId}/document`, { doc_type: 'Damage photographs', doc_name: 'IMG-2201 to IMG-2206', notes: 'Front-right damage' });
  check(scalar('SELECT COUNT(*) n FROM claim_documents WHERE claim_id=?', claimId) === 2, 'supporting documents attached');

  await insurance.post(`/claims/${claimId}/assess`, { damage_summary: 'Front bumper, headlamp and cooling system damaged', repair_cost: '580000' });
  check(one('SELECT status FROM claims WHERE id=?', claimId).status === 'assessed', 'damage and repair cost assessed');
  const policyTooEarly = await insurance.post(`/claims/${claimId}/verify-policy`);
  check(one('SELECT status FROM claims WHERE id=?', claimId).status === 'assessed', 'policy verification waits for every document');

  const docs = [];
  let lastId = 0;
  for (;;) {
    const next = one('SELECT * FROM claim_documents WHERE claim_id=? AND id>? ORDER BY id LIMIT 1', claimId, lastId);
    if (!next) break;
    docs.push(next);
    lastId = next.id;
  }
  for (const doc of docs) await insurance.post(`/claims/${claimId}/document/${doc.id}/verify`);
  check(scalar("SELECT COUNT(*) n FROM claim_documents WHERE claim_id=? AND status='verified'", claimId) === 2, 'every document verified');

  await insurance.post(`/claims/${claimId}/verify-policy`);
  check(one('SELECT status FROM claims WHERE id=?', claimId).status === 'verified', 'policy verified and claim completed verification');
  await insurance.post(`/claims/${claimId}/submit-approval`);
  check(one('SELECT status FROM claims WHERE id=?', claimId).status === 'approved', 'claim approved at the assessed amount');

  const send = await insurance.post(`/claims/${claimId}/submit-insurer`);
  check(send.status === 302 && one('SELECT status FROM claims WHERE id=?', claimId).status === 'submitted', 'approved claim submitted to the insurer');
  check(scalar("SELECT COUNT(*) n FROM claim_exchanges WHERE claim_id=? AND direction='outbound'", claimId) === 1, 'outbound exchange written to the ledger');

  await insurance.post(`/claims/${claimId}/response`, { outcome: 'partial', amount: '500000', reference: 'EIC-CLM-88231', notes: 'Insurer applied policy excess' });
  const responded = one('SELECT * FROM claims WHERE id=?', claimId);
  check(responded.status === 'insurer_response' && responded.approved_amount === 500000, 'insurer response and payable amount recorded');
  check(responded.insurer_reference === 'EIC-CLM-88231', 'insurer reference stored');

  const overCap = await insurance.post(`/claims/${claimId}/settle`, { amount: '900000', payment_ref: 'X' });
  check(overCap.status === 302 && one('SELECT approved_amount FROM claims WHERE id=?', claimId).approved_amount === 500000, 'settlement above the approved amount is refused');

  await insurance.post(`/claims/${claimId}/settle`, { amount: '500000', payment_ref: 'CBE-FT-77219' });
  const settled = one('SELECT * FROM claims WHERE id=?', claimId);
  check(settled.status === 'settled' && settled.settled_amount === 500000, 'settlement processed within the approved amount');
  await insurance.post(`/claims/${claimId}/reconcile`);
  check(one('SELECT status FROM claims WHERE id=?', claimId).status === 'closed', 'payment reconciled and the claim closed');
  check(one('SELECT status FROM settlements WHERE claim_id=?', claimId).status === 'reconciled', 'settlement marked reconciled');
  const claimPage = await insurance.get(`/claims/${claimId}`);
  check(claimPage.status === 200 && claimPage.text.includes('Claim history') && claimPage.text.includes('Closed'), 'claim detail renders the full history');

  /* ---------------- insurer registry ---------------- */
  console.log('\nInsurance company registry');
  const insurers = await insurance.get('/insurers');
  check(insurers.status === 200 && insurers.text.includes(insurer.name), 'insurer registry lists the seeded companies');
  const newInsurer = await insurance.post('/insurers', {
    name: 'Test General Insurance',
    contact_person: 'Test Contact',
    phone: '+251 11 000 0000',
    email: 'claims@test-insurance.et',
    policy_prefix: 'TGI',
    status: 'active',
  });
  const added = one("SELECT * FROM insurers WHERE name='Test General Insurance'");
  check(newInsurer.status === 302 && added && added.status === 'active', 'a new insurance company can be registered');
  await insurance.post(`/insurers/${added.id}/status`);
  check(one('SELECT status FROM insurers WHERE id=?', added.id).status === 'suspended', 'an insurer can be suspended');

  /* ---------------- institution accident forms ---------------- */
  console.log('\nInstitution accident forms');
  const general = await insurance.post('/accident-forms', {
    form_type: 'general',
    memeria: 'Crime Investigation',
    plate: 'EPF-2102',
    car_type: 'Toyota Hilux',
    accident_place: 'Bole sub-city, Ring Road',
    accident_date: '2026-11-28',
    police_station: 'Bole Police Station',
    driver_rank: 'Sergeant',
    driver_name: 'Dawit Alemu',
    driver_phone: '+251 91 123 4567',
    accident_type: 'Collision',
    accident_by: 'Driver',
    erroneousness: 'Civilian vehicle entered the lane',
    accident_list: 'Front bumper, headlamp and cooling system',
  });
  const generalRow = one("SELECT * FROM accident_forms WHERE form_type='general' ORDER BY id DESC LIMIT 1");
  check(general.status === 302 && generalRow && generalRow.form_no.startsWith('AF-'), 'general registration form recorded with an AF number');
  check(generalRow.driver_name === 'Dawit Alemu' && generalRow.police_station === 'Bole Police Station', 'general registration details stored');

  const otherForms = [
    { form_type: 'recovery', plate: 'EPF-2102', car_type: 'Toyota Hilux', work_unit: 'Garage Management' },
    { form_type: 'estimate', plate: 'EPF-2102', car_type: 'Toyota Hilux', form_date: '2026-12-01', price: '580000', paid_driver: 'Sergeant Dawit Alemu', work_unit: 'Garage Management' },
    { form_type: 'police_intake', plate: 'EPF-2102', car_type: 'Toyota Hilux', form_date: '2026-12-02', insurance_paid: '580000', examined_professional: 'Insp. Rahel Mulugeta' },
    { form_type: 'repair_out', plate: 'EPF-2102', car_type: 'Toyota Hilux', garage_name: 'Police Garage — Body Workshop', form_date: '2026-12-05', access_paid: '575000' },
    { form_type: 'private_intake', plate: 'EPF-2102', car_type: 'Toyota Hilux', form_date: '2026-12-06', insurance_paid: '575000', garage_name: 'Bole Auto Repair' },
  ];
  for (const payload of otherForms) await records.post('/accident-forms', payload);
  check(scalar('SELECT COUNT(*) n FROM accident_forms') === 6, 'all six institution forms recorded');
  check(scalar("SELECT COUNT(*) n FROM accident_forms WHERE form_type='estimate' AND price=580000") === 1, 'accident price estimate stores the price');

  const badEstimate = await insurance.post('/accident-forms', { form_type: 'estimate', plate: 'EPF-2102', form_date: '2026-12-02', price: '0' });
  check(badEstimate.status === 400 && scalar('SELECT COUNT(*) n FROM accident_forms') === 6, 'price estimation requires a positive price');

  const formDetail = await insurance.get(`/accident-forms/${generalRow.id}`);
  check(formDetail.status === 200 && formDetail.text.includes('Accident registration police station'), 'form detail shows the supplied institution fields');
  check(formDetail.text.includes('Other forms for EPF-2102'), 'form detail links the other forms for the same vehicle');
  const formPrint = await insurance.get(`/accident-forms/${generalRow.id}/print`);
  check(formPrint.status === 200 && formPrint.text.includes('Ethiopia Federal Police Commission'), 'official print layout renders');
  const formsCsv = await insurance.get('/accident-forms/export.csv');
  check(formsCsv.status === 200 && formsCsv.text.includes(generalRow.form_no), 'accident forms CSV export works');
  check((await mechanical.get('/accident-forms')).status === 403, 'repair units cannot open the accident forms register');

  /* ---------------- administration ---------------- */
  console.log('\nAccounts, audit and backups');
  check((await records.get('/admin/users')).status === 200, 'Garage Records opens user administration');
  const newUser = await records.post('/admin/users', {
    full_name: 'Officer Test Account',
    username: 'garage.test',
    email: 'test@epf.gov.et',
    position: 'Electrical Unit',
    role: 'electrical',
    password: 'Police@2026',
    active: '1',
  });
  const createdUser = one("SELECT * FROM users WHERE username='garage.test'");
  check(newUser.status === 302 && createdUser && createdUser.role === 'electrical', 'a role account can be created');
  const testClient = await login('garage.test');
  check((await testClient.get('/garage/unit')).status === 200, 'the new account signs in with its role dashboard');
  await records.post(`/admin/users/${createdUser.id}/status`);
  check(one('SELECT active FROM users WHERE id=?', createdUser.id).active === 0, 'an account can be suspended');

  const auditPage = await records.get('/admin/audit');
  check(auditPage.status === 200 && auditPage.text.includes('release_approved') && auditPage.text.includes('settled'), 'the audit log records the complete chain');
  check(scalar("SELECT COUNT(*) n FROM audit_log WHERE action='login_failed'") >= 0, 'audit trail is queryable');

  const backupDir = path.join(path.dirname(DB_PATH), 'backups');
  await records.post('/admin/backups/create');
  const backupFile = fs.existsSync(backupDir)
    ? fs.readdirSync(backupDir).filter((f) => f.startsWith('manual-')).sort().pop()
    : null;
  check(!!backupFile, 'manual backup created (VACUUM INTO)');
  await records.post(`/admin/users/${createdUser.id}`, { full_name: 'Changed Name', role: 'electrical', active: '1' });
  const restore = await records.post('/admin/backups/restore', { file: backupFile });
  check(restore.status === 302, 'restore accepted');
  check(fs.readdirSync(backupDir).some((f) => f.startsWith('pre-restore-')), 'a pre-restore safety backup was taken');
  const recordsAgain = await login('garage.records');
  check((await recordsAgain.get('/admin/backups')).status === 200, 'administrator can sign in again after a restore');

  const workflowDoc = await recordsAgain.get('/workflow.docx');
  check(workflowDoc.status === 404, 'the workflow and role document was removed from every account');

  const credentialsDoc = await recordsAgain.get('/credentials.docx');
  check(
    credentialsDoc.status === 200 &&
      credentialsDoc.headers.get('content-type').includes('wordprocessingml'),
    'credential sheet document is generated'
  );

  check((await recordsAgain.get('/reports')).status === 404, 'reports and analytics were removed from every account');
  check((await insurance.get('/reports')).status === 404, 'the reports screen is not part of the Insurance account');

  /* ---------------- language and reference ---------------- */
  console.log('\nLanguage and reference pages');
  const amharic = await recordsAgain.get('/lang/am?next=/');
  const amPage = await recordsAgain.get('/');
  check(amharic.status === 302 && /[\u1200-\u137F]/.test(amPage.text), 'Amharic interface is rendered after switching language');
  await recordsAgain.get('/lang/en?next=/');
  check(/Job cards|Job card register/.test((await recordsAgain.get('/garage')).text), 'English interface restored');
  check((await recordsAgain.get('/workflow')).status === 404, 'workflow and role reference page was removed');
  check((await insurance.get('/profile')).status === 200, 'profile page renders');

  /* ---------------- sidebar access per account ---------------- */
  console.log('\nSidebar access per account');
  const sidebars = [
    ['garage.mechanical', ['My Work Orders', 'Parts Requests'], ['Job Cards', 'Claims Register', 'User Accounts', 'Reports &amp; Analytics', 'Accident Forms', 'Insurance Companies', 'Vehicle History']],
    ['garage.inspection', ['Job Cards', 'New Job Card', 'Inspection &amp; Control', 'Vehicle History'], ['Claims Register', 'User Accounts', 'Reports &amp; Analytics', 'Insurance Companies', 'Parts Requests']],
    ['garage.records', ['Job Cards', 'New Job Card', 'Release &amp; Collection', 'Vehicle History', 'User Accounts', 'Audit Log', 'Backups'], ['Claims Register', 'Insurance Companies', 'Reports &amp; Analytics', 'My Work Orders', 'Inspection &amp; Control']],
    ['insurance.officer', ['Claims Register', 'Register Claim', 'Accident Forms', 'Insurance Companies', 'My Profile'], ['Job Cards', 'New Job Card', 'User Accounts', 'Reports &amp; Analytics', 'My Work Orders', 'Vehicle History', 'Inspection &amp; Control']],
  ];
  for (const [username, shown, hidden] of sidebars) {
    const home = await (await login(username)).get('/');
    check(home.status === 200, `dashboard renders for ${username}`, `status ${home.status}`);
    for (const label of shown) check(home.text.includes(label), `${username} sidebar shows ${label}`);
    for (const label of hidden) check(!home.text.includes(label), `${username} sidebar hides ${label}`);
  }
  const insuranceHome = await (await login('insurance.officer')).get('/');
  const insuranceLinks = (insuranceHome.text.match(/class="nav-link(?! as-button)/g) || []).length;
  check(insuranceLinks === 6, 'the Insurance sidebar shows exactly six links', `count ${insuranceLinks}`);

  /* ---------------- screen sweep ---------------- */
  console.log('\nScreen render sweep');
  const pageSets = [
    ['garage.mechanical', ['/', '/garage/unit', '/garage/parts', '/profile']],
    ['garage.inspection', ['/', '/garage', '/garage/new', `/garage/${jobId}`, '/garage/flow', '/garage/history?plate=EPF-2102', '/garage/parts']],
    ['garage.records', ['/', '/garage', '/garage/new', `/garage/${jobId}`, '/garage/flow', '/garage/history?plate=EPF-2102', '/admin/users', '/admin/users/new', '/admin/audit', '/admin/backups', '/accident-forms', '/accident-forms/new']],
    ['insurance.officer', ['/', '/claims', '/claims/new', `/claims/${claimId}`, '/insurers', '/accident-forms', '/accident-forms/new?type=general']],
  ];
  for (const [username, urls] of pageSets) {
    const c = await login(username);
    for (const url of urls) {
      const res = await c.get(url);
      check(res.status === 200, `GET ${url} as ${username}`, `status ${res.status}`);
    }
  }

  console.log(`\n${failures.length ? 'FAILED' : 'PASSED'} — ${pass} checks passed, ${failures.length} failed`);
  if (failures.length) failures.forEach((f) => console.log('  ✗ ' + f));
  server.close();
  await sleep(300);
  try {
    fs.rmSync(path.dirname(DB_PATH), { recursive: true, force: true });
  } catch {}
  process.exit(failures.length ? 1 : 0);
})().catch((err) => {
  console.error('\nSMOKE TEST ERROR:', err);
  server.close();
  process.exit(1);
});
