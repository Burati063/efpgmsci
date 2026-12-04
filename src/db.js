'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'police-logistics.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */
const clean = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);

function all(sql, ...params) {
  return db.prepare(sql).all(...params.map(clean));
}
function get(sql, ...params) {
  const row = db.prepare(sql).get(...params.map(clean));
  return row === undefined ? null : row;
}
function run(sql, ...params) {
  const r = db.prepare(sql).run(...params.map(clean));
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
}
const now = () => new Date().toISOString();

/* ------------------------------------------------------------------ */
/* schema                                                              */
/* ------------------------------------------------------------------ */
db.exec(`
CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  deputy TEXT NOT NULL, sort INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS main_units (
  id INTEGER PRIMARY KEY, department_id INTEGER NOT NULL REFERENCES departments(id),
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS units (
  id INTEGER PRIMARY KEY, main_unit_id INTEGER NOT NULL REFERENCES main_units(id),
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL, email TEXT, phone TEXT, role TEXT NOT NULL,
  position TEXT, department_id INTEGER REFERENCES departments(id),
  main_unit_id INTEGER REFERENCES main_units(id), unit_id INTEGER REFERENCES units(id),
  supervisor_id INTEGER REFERENCES users(id), active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until TEXT,
  created_at TEXT NOT NULL, last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY, user_id INTEGER, username TEXT, action TEXT NOT NULL,
  module TEXT, entity TEXT, entity_id INTEGER, detail TEXT, ip TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS password_resets (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  requested_at TEXT NOT NULL, issued_at TEXT, issued_by INTEGER
);
CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY, plate TEXT UNIQUE NOT NULL, make TEXT, model TEXT, year INTEGER,
  vehicle_type TEXT, status TEXT DEFAULT 'available', mileage INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS workshops (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL,
  main_unit_id INTEGER, capacity INTEGER DEFAULT 10, active INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS job_cards (
  id INTEGER PRIMARY KEY, job_no TEXT UNIQUE NOT NULL, vehicle_id INTEGER,
  vehicle_plate TEXT NOT NULL, vehicle_model TEXT, complaint TEXT NOT NULL,
  request_source TEXT NOT NULL, workshop_id INTEGER,
  technician_id INTEGER REFERENCES users(id), priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'registered', approval_status TEXT NOT NULL DEFAULT 'pending',
  estimated_cost REAL NOT NULL DEFAULT 0, approved_amount REAL,
  actual_cost REAL NOT NULL DEFAULT 0, labour_hours REAL NOT NULL DEFAULT 0,
  department_id INTEGER, notes TEXT, created_by INTEGER NOT NULL, created_at TEXT NOT NULL,
  started_at TEXT, completed_at TEXT, released_at TEXT, claim_id INTEGER, damage_report_id INTEGER
);
CREATE TABLE IF NOT EXISTS job_tasks (
  id INTEGER PRIMARY KEY, job_card_id INTEGER NOT NULL REFERENCES job_cards(id),
  description TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
  technician_id INTEGER, hours REAL DEFAULT 0, created_at TEXT NOT NULL, completed_at TEXT
);
CREATE TABLE IF NOT EXISTS job_parts (
  id INTEGER PRIMARY KEY, job_card_id INTEGER NOT NULL REFERENCES job_cards(id),
  part_id INTEGER REFERENCES parts(id), part_name TEXT NOT NULL, qty INTEGER NOT NULL DEFAULT 1,
  unit_price REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'requested',
  requested_by INTEGER, issued_by INTEGER, created_at TEXT NOT NULL, issued_at TEXT
);
CREATE TABLE IF NOT EXISTS parts (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, category TEXT,
  unit_price REAL NOT NULL DEFAULT 0, stock INTEGER NOT NULL DEFAULT 0, min_stock INTEGER NOT NULL DEFAULT 5
);
CREATE TABLE IF NOT EXISTS inspections (
  id INTEGER PRIMARY KEY, job_card_id INTEGER NOT NULL REFERENCES job_cards(id),
  kind TEXT NOT NULL, findings TEXT, recommendation TEXT, result TEXT NOT NULL,
  inspector_id INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS damage_reports (
  id INTEGER PRIMARY KEY, job_card_id INTEGER, accident_date TEXT,
  location TEXT, description TEXT NOT NULL, evidence TEXT,
  estimated_cost REAL NOT NULL DEFAULT 0, created_by INTEGER NOT NULL,
  created_at TEXT NOT NULL, claim_id INTEGER
);
CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY, entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL,
  level INTEGER NOT NULL, required_role TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  actor_id INTEGER, comment TEXT, acted_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS insurers (
  id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, contact_person TEXT, phone TEXT,
  email TEXT, policy_prefix TEXT, status TEXT NOT NULL DEFAULT 'active'
);
CREATE TABLE IF NOT EXISTS claims (
  id INTEGER PRIMARY KEY, claim_no TEXT UNIQUE NOT NULL, policy_no TEXT,
  insurer_id INTEGER REFERENCES insurers(id), vehicle_plate TEXT NOT NULL,
  job_card_id INTEGER, damage_report_id INTEGER, accident_date TEXT,
  accident_location TEXT, description TEXT, claimed_amount REAL NOT NULL DEFAULT 0,
  assessed_amount REAL, approved_amount REAL, settled_amount REAL,
  status TEXT NOT NULL DEFAULT 'registered', department_id INTEGER, created_by INTEGER NOT NULL,
  created_at TEXT NOT NULL, submitted_at TEXT, approved_at TEXT, settled_at TEXT,
  insurer_reference TEXT, notes TEXT
);
CREATE TABLE IF NOT EXISTS claim_documents (
  id INTEGER PRIMARY KEY, claim_id INTEGER NOT NULL REFERENCES claims(id),
  doc_type TEXT NOT NULL, doc_name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
  verified_by INTEGER, verified_at TEXT, notes TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claim_assessments (
  id INTEGER PRIMARY KEY, claim_id INTEGER NOT NULL REFERENCES claims(id),
  damage_summary TEXT, repair_cost REAL NOT NULL DEFAULT 0,
  assessor_id INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claim_history (
  id INTEGER PRIMARY KEY, claim_id INTEGER NOT NULL REFERENCES claims(id),
  stage TEXT NOT NULL, action TEXT NOT NULL, actor_id INTEGER, comment TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claim_exchanges (
  id INTEGER PRIMARY KEY, claim_id INTEGER NOT NULL REFERENCES claims(id),
  insurer_id INTEGER, direction TEXT NOT NULL, type TEXT NOT NULL,
  reference TEXT, notes TEXT, status TEXT NOT NULL DEFAULT 'sent',
  created_by INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settlements (
  id INTEGER PRIMARY KEY, claim_id INTEGER NOT NULL REFERENCES claims(id),
  amount REAL NOT NULL, payment_ref TEXT, status TEXT NOT NULL DEFAULT 'pending',
  reconciled_by INTEGER, reconciled_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS maintenance_records (
  id INTEGER PRIMARY KEY, job_card_id INTEGER, vehicle_plate TEXT NOT NULL,
  service_type TEXT, work_performed TEXT, parts_used TEXT, cost REAL DEFAULT 0,
  next_service_due TEXT, created_by INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS finance_entries (
  id INTEGER PRIMARY KEY, claim_id INTEGER, reference TEXT, entry_type TEXT NOT NULL,
  amount REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'recorded',
  created_by INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accident_forms (
  id INTEGER PRIMARY KEY, form_no TEXT UNIQUE NOT NULL, form_type TEXT NOT NULL,
  plate TEXT NOT NULL, car_type TEXT,
  work_unit TEXT, form_date TEXT, price REAL, paid_driver TEXT,
  insurance_paid REAL, examined_professional TEXT, garage_name TEXT, access_paid REAL,
  memeria TEXT, accident_place TEXT, accident_date TEXT, police_station TEXT,
  driver_rank TEXT, driver_name TEXT, accident_list TEXT, erroneousness TEXT,
  accident_type TEXT, accident_type_other TEXT, accident_by TEXT, driver_phone TEXT,
  department_id INTEGER, created_by INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS job_departments (
  id INTEGER PRIMARY KEY, job_card_id INTEGER NOT NULL REFERENCES job_cards(id),
  unit_key TEXT NOT NULL, unit_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', round INTEGER NOT NULL DEFAULT 1,
  assigned_to INTEGER, started_at TEXT, submitted_at TEXT,
  reviewed_by INTEGER, reviewed_at TEXT, review_note TEXT, created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dept_job_unit ON job_departments(job_card_id, unit_key);
CREATE TABLE IF NOT EXISTS job_checklists (
  id INTEGER PRIMARY KEY, job_card_id INTEGER NOT NULL REFERENCES job_cards(id),
  phase TEXT NOT NULL, item TEXT NOT NULL, checked INTEGER NOT NULL DEFAULT 0,
  checked_by INTEGER, checked_at TEXT, created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_checklist_item ON job_checklists(job_card_id, phase, item);
CREATE TABLE IF NOT EXISTS completion_reports (
  id INTEGER PRIMARY KEY, job_card_id INTEGER NOT NULL REFERENCES job_cards(id),
  job_department_id INTEGER NOT NULL REFERENCES job_departments(id),
  unit_key TEXT NOT NULL, work_performed TEXT NOT NULL, parts_used TEXT,
  labour_hours REAL NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0,
  road_test TEXT, remarks TEXT, status TEXT NOT NULL DEFAULT 'submitted',
  submitted_by INTEGER NOT NULL, created_at TEXT NOT NULL,
  reviewed_by INTEGER, reviewed_at TEXT, review_note TEXT
);
CREATE TABLE IF NOT EXISTS sms_messages (
  id INTEGER PRIMARY KEY, job_card_id INTEGER, vehicle_plate TEXT,
  recipient_name TEXT, phone TEXT NOT NULL, message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued', provider TEXT, reference TEXT,
  error TEXT, attempts INTEGER NOT NULL DEFAULT 0, created_by INTEGER,
  created_at TEXT NOT NULL, sent_at TEXT
);
CREATE TABLE IF NOT EXISTS vehicle_archives (
  id INTEGER PRIMARY KEY, job_card_id INTEGER NOT NULL, vehicle_plate TEXT NOT NULL,
  vehicle_model TEXT, summary TEXT, history TEXT, archived_by INTEGER, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_dept ON users(department_id);
CREATE INDEX IF NOT EXISTS idx_jc_status ON job_cards(status);
CREATE INDEX IF NOT EXISTS idx_claims_status ON claims(status);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_forms_type ON accident_forms(form_type);
CREATE INDEX IF NOT EXISTS idx_forms_plate ON accident_forms(plate);
CREATE INDEX IF NOT EXISTS idx_sms_job ON sms_messages(job_card_id);
CREATE INDEX IF NOT EXISTS idx_archives_plate ON vehicle_archives(vehicle_plate);
`);

/* ------------------------------------------------------------------ */
/* column migrations for databases created before a schema addition      */
/* ------------------------------------------------------------------ */
function addColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
function ensureColumns() {
  /* accident forms: free-text description when "Other" is selected as the type */
  addColumn('accident_forms', 'accident_type_other', 'TEXT');
  /* vehicle reception: the owner is the person notified when the vehicle is ready */
  addColumn('vehicles', 'owner_name', 'TEXT');
  addColumn('vehicles', 'owner_phone', 'TEXT');
  addColumn('vehicles', 'driver_name', 'TEXT');
  addColumn('job_cards', 'owner_name', 'TEXT');
  addColumn('job_cards', 'owner_phone', 'TEXT');
  /* release approval, SMS, collection and archive trail */
  addColumn('job_cards', 'release_approved_by', 'INTEGER');
  addColumn('job_cards', 'release_approved_at', 'TEXT');
  addColumn('job_cards', 'sms_sent_at', 'TEXT');
  addColumn('job_cards', 'collected_at', 'TEXT');
  addColumn('job_cards', 'collected_by', 'INTEGER');
  addColumn('job_cards', 'collected_by_name', 'TEXT');
  addColumn('job_cards', 'archived_at', 'TEXT');
  addColumn('job_cards', 'review_note', 'TEXT');
  addColumn('job_cards', 'reviewed_by', 'INTEGER');
  addColumn('job_cards', 'reviewed_at', 'TEXT');
  addColumn('job_cards', 'final_inspection_at', 'TEXT');
}
ensureColumns();

/* ------------------------------------------------------------------ */
/* seed: organization                                                  */
/* ------------------------------------------------------------------ */
const ORG = [
  ['GAR', 'Garage Management', 'Vehicle Maintenance', [
    ['Garage Operations', ['Workshop Registration', 'Workload Management']],
    ['Repair Job Management', ['Job Card Registration', 'Repair Assignment']],
    ['Mechanical Workshop', ['Engine Repair', 'Transmission Repair', 'General Mechanical Repair']],
    ['Body Repair Workshop', ['Body Damage Repair', 'Panel Beating', 'Painting']],
    ['Auto Electric Workshop', ['Electrical Diagnosis', 'Wiring', 'Battery and Charging']],
    ['Upholstery Workshop', ['Seat Repair', 'Interior Repair', 'Vehicle Accessories']],
    ['Quality Control and Inspection', ['Repair Inspection', 'Final Quality Check']],
    ['Garage Records', ['Repair Records', 'Workshop Reports', 'Job Card Archive']],
  ]],
  ['ICM', 'Insurance Claim Management', 'Insurance Management', [
    ['Claim Registration', ['New Claim Registration', 'Accident Report Registration']],
    ['Claim Assessment', ['Damage Assessment', 'Repair Cost Assessment']],
    ['Claim Verification', ['Document Verification', 'Policy Verification']],
    ['Claim Approval', ['Claim Review', 'Approval Processing']],
    ['Claim Settlement', ['Settlement Processing', 'Payment Reconciliation']],
    ['Claim Monitoring', ['Claim Follow-up', 'Claim Status Monitoring']],
  ]],
  ['ICI', 'Insurance Company Integration', 'Insurance Management', [
    ['Insurance Company Coordination', ['Company Registration', 'Contact Management']],
    ['Digital Claim Exchange', ['Claim Submission', 'Document Exchange']],
    ['Claim Response Management', ['Response Registration', 'Response Verification']],
    ['Insurance Reconciliation', ['Settlement Confirmation', 'Reconciliation Records']],
  ]],
  ['FLT', 'Fleet Management', 'Fleet and Transportation Management', [
    ['Vehicle Registration', ['New Vehicle Registration', 'Vehicle Information']],
    ['Vehicle Allocation', ['Vehicle Assignment', 'Vehicle Transfer']],
    ['Vehicle Administration', ['Registration and Licensing', 'Vehicle Documentation']],
    ['Vehicle Availability', ['Available Vehicle Monitoring', 'Out-of-Service Monitoring']],
    ['Fleet Monitoring', ['Vehicle Status', 'Vehicle Utilization']],
    ['Fleet Records', ['Vehicle History', 'Fleet Reports']],
  ]],
  ['VMT', 'Vehicle Maintenance', 'Vehicle Maintenance', [
    ['Maintenance Main Unit', ['Preventive Maintenance Unit', 'Corrective Maintenance Unit', 'Engine and Mechanical Maintenance Unit']],
    ['Body Repair and Panel Beating', ['Body Damage Assessment Unit', 'Panel Beating Unit', 'Painting and Finishing Unit']],
    ['Upholstery Maintenance and Support', ['Seat Repair Unit', 'Interior Repair Unit', 'Vehicle Trim and Accessories Unit']],
    ['Maintenance Records', ['Vehicle Service History Unit', 'Job Card and Work Order Records Unit', 'Maintenance Documentation Unit']],
    ['Inspection and Supervision', ['Initial Inspection Unit', 'Repair Quality Inspection Unit', 'Final Vehicle Inspection Unit']],
    ['Insurance', ['Accident and Damage Registration Unit', 'Insurance Assessment Unit', 'Insurance Follow-up Unit']],
    ['Auto Electric', ['Electrical Diagnosis Unit', 'Wiring and Lighting Unit', 'Battery and Charging System Unit']],
  ]],
  ['SPM', 'Spare Parts Management', 'Supply, Warehouse and Procurement Management', [
    ['Parts Registration', ['Parts Catalog', 'Parts Classification']],
    ['Parts Receiving', ['Parts Inspection', 'Receiving Registration']],
    ['Parts Issuing', ['Parts Request', 'Parts Distribution']],
    ['Parts Return', ['Returned Parts Registration', 'Return Inspection']],
    ['Stock Monitoring', ['Parts Availability', 'Minimum Stock Alerts']],
    ['Parts Records', ['Parts History', 'Parts Reports']],
  ]],
  ['WHM', 'Warehouse Management', 'Supply, Warehouse and Procurement Management', [
    ['Warehouse Administration', ['Warehouse Registration', 'Warehouse Assignment']],
    ['Goods Receiving', ['Receiving Inspection', 'Goods Registration']],
    ['Storage Management', ['Storage Allocation', 'Shelf and Location Management']],
    ['Goods Issuing', ['Issue Requests', 'Goods Distribution']],
    ['Stock Transfer', ['Inter-Warehouse Transfer', 'Transfer Confirmation']],
    ['Inventory Control', ['Stock Count', 'Stock Reconciliation']],
  ]],
  ['PRC', 'Procurement Management', 'Supply, Warehouse and Procurement Management', [
    ['Purchase Request', ['Request Registration', 'Request Verification']],
    ['Procurement Planning', ['Procurement Scheduling', 'Annual Procurement Plan']],
    ['Supplier Management', ['Supplier Registration', 'Supplier Records']],
    ['Tender and Quotation', ['Tender Preparation', 'Quotation Evaluation']],
    ['Purchase Order', ['Purchase Order Preparation', 'Order Follow-up']],
    ['Contract Administration', ['Contract Registration', 'Contract Monitoring']],
  ]],
  ['FUE', 'Fuel Management', 'Fuel Management', [
    ['Fuel Request Management', ['Fuel Request Registration', 'Request Verification']],
    ['Fuel Distribution', ['Fuel Allocation', 'Fuel Issuing']],
    ['Fuel Stock Management', ['Fuel Receiving', 'Fuel Stock Control']],
    ['Fuel Consumption Monitoring', ['Vehicle Fuel Consumption', 'Consumption Analysis']],
    ['Fuel Records', ['Fuel Transactions', 'Fuel Documentation']],
    ['Fuel Audit and Inspection', ['Fuel Inspection', 'Fuel Reconciliation']],
  ]],
  ['TRN', 'Transportation Management', 'Fleet and Transportation Management', [
    ['Transport Request Management', ['Request Registration', 'Request Verification']],
    ['Transport Planning', ['Route Planning', 'Schedule Planning']],
    ['Dispatch Management', ['Vehicle Dispatch', 'Dispatch Authorization']],
    ['Trip Management', ['Trip Registration', 'Trip Completion']],
    ['Transport Monitoring', ['Trip Monitoring', 'Vehicle Tracking']],
    ['Delivery Management', ['Delivery Registration', 'Delivery Confirmation']],
  ]],
  ['DRV', 'Driver Management', 'Fleet and Transportation Management', [
    ['Driver Registration', ['Driver Information', 'Driver Records']],
    ['License Management', ['License Registration', 'License Renewal Monitoring']],
    ['Driver Assignment', ['Driver Allocation', 'Driver Reassignment']],
    ['Driver Performance', ['Performance Monitoring', 'Incident Records']],
    ['Driver Administration', ['Driver Availability', 'Driver Documentation']],
  ]],
  ['AST', 'Asset Management', 'Asset Management', [
    ['Asset Registration', ['New Asset Registration', 'Asset Classification']],
    ['Asset Allocation', ['Asset Assignment', 'Asset Handover']],
    ['Asset Maintenance', ['Asset Service', 'Repair Follow-up']],
    ['Asset Inspection', ['Physical Inspection', 'Condition Assessment']],
    ['Asset Transfer', ['Transfer Request', 'Transfer Confirmation']],
    ['Asset Disposal', ['Disposal Request', 'Disposal Documentation']],
  ]],
  ['OPS', 'Logistics Operations', 'Logistics Operations Management', [
    ['Logistics Request Management', ['Request Registration', 'Request Verification']],
    ['Logistics Planning', ['Operational Planning', 'Resource Planning']],
    ['Resource Allocation', ['Vehicle Allocation', 'Equipment Allocation']],
    ['Logistics Coordination', ['Department Coordination', 'Operational Communication']],
    ['Operations Monitoring', ['Activity Monitoring', 'Progress Monitoring']],
    ['Logistics Reporting', ['Daily Reports', 'Operational Reports']],
  ]],
  ['FIN', 'Financial Management', 'Finance and Administration', [
    ['Budget Management', ['Budget Preparation', 'Budget Allocation']],
    ['Expense Management', ['Expense Registration', 'Expense Verification']],
    ['Payment Management', ['Payment Request', 'Payment Processing']],
    ['Cost Accounting', ['Vehicle Costing', 'Department Costing']],
    ['Financial Reporting', ['Financial Statements', 'Budget Reports']],
    ['Financial Control', ['Financial Verification', 'Financial Audit']],
  ]],
  ['STF', 'Staff Management', 'Finance and Administration', [
    ['Employee Registration', ['Employee Registration', 'Personal Records']],
    ['Department Assignment', ['Department Assignment', 'Unit Assignment']],
    ['Position Management', ['Position Registration', 'Position Changes']],
    ['Attendance Management', ['Attendance Registration', 'Leave Records']],
    ['Staff Performance', ['Performance Evaluation', 'Performance Records']],
    ['Staff Records', ['Employee Files', 'Employment History']],
  ]],
  ['DOC', 'Document Management', 'Document and Information Administration', [
    ['Document Registration', ['Incoming Documents', 'Outgoing Documents']],
    ['Document Classification', ['Document Categories', 'Security Classification']],
    ['Document Distribution', ['Document Assignment', 'Internal Distribution']],
    ['Document Archiving', ['Digital Archiving', 'Physical Archive Records']],
    ['Document Verification', ['Document Authenticity', 'Document Review']],
    ['Records Management', ['Records Retention', 'Records Retrieval']],
  ]],
  ['REP', 'Reports and Analytics', 'Document and Information Administration', [
    ['Garage and Maintenance Reporting', ['Repair Reports', 'Maintenance Reports']],
    ['Insurance Reporting', ['Claim Reports', 'Settlement Reports']],
    ['Fleet and Transport Reporting', ['Fleet Reports', 'Trip Reports']],
    ['Inventory Reporting', ['Spare Parts Reports', 'Warehouse Reports']],
    ['Financial Reporting Analytics', ['Budget Analysis', 'Expense Analysis']],
    ['Management Analytics', ['Performance Dashboards', 'Executive Reports']],
  ]],
  ['ADM', 'Administration and Security', 'Document and Information Administration', [
    ['User Administration', ['Account Creation', 'Account Suspension']],
    ['Role and Permission Management', ['Role Registration', 'Permission Assignment']],
    ['Organizational Structure Management', ['Department Setup', 'Main Unit and Unit Setup']],
    ['System Configuration', ['ERP Configuration', 'Workflow Configuration']],
    ['Audit and Compliance', ['User Activity Audit', 'Transaction Audit']],
    ['Technical Administration', ['Database Administration', 'Backup and Recovery', 'Server Monitoring']],
  ]],
];

function seedOrg() {
  if (get('SELECT COUNT(*) AS n FROM departments').n > 0) return;
  const insD = db.prepare('INSERT INTO departments (code,name,deputy,sort) VALUES (?,?,?,?)');
  const insM = db.prepare('INSERT INTO main_units (department_id,name) VALUES (?,?)');
  const insU = db.prepare('INSERT INTO units (main_unit_id,name) VALUES (?,?)');
  ORG.forEach(([code, name, deputy, mains], di) => {
    const d = insD.run(code, name, deputy, di + 1);
    mains.forEach(([mName, units]) => {
      const m = insM.run(Number(d.lastInsertRowid), mName);
      units.forEach((u) => insU.run(Number(m.lastInsertRowid), u));
    });
  });
}

function seedReference() {
  if (get('SELECT COUNT(*) AS n FROM workshops').n === 0) {
    const ins = db.prepare('INSERT INTO workshops (name,type,main_unit_id,capacity) VALUES (?,?,?,?)');
    const garageMain = (n) => get('SELECT mu.id FROM main_units mu JOIN departments d ON d.id=mu.department_id WHERE d.code=? AND mu.name=?', 'GAR', n)?.id;
    ins.run('Mechanical Workshop', 'mechanical', garageMain('Mechanical Workshop'), 12);
    ins.run('Body Repair Workshop', 'body', garageMain('Body Repair Workshop'), 8);
    ins.run('Auto Electric Workshop', 'electric', garageMain('Auto Electric Workshop'), 6);
    ins.run('Upholstery Workshop', 'upholstery', garageMain('Upholstery Workshop'), 6);
    ins.run('Support / General Service', 'support', garageMain('Garage Operations'), 10);
  }
  if (get('SELECT COUNT(*) AS n FROM vehicles').n === 0) {
    const ins = db.prepare(
      'INSERT INTO vehicles (plate,make,model,year,vehicle_type,status,mileage,owner_name,owner_phone) VALUES (?,?,?,?,?,?,?,?,?)'
    );
    [
      ['EPF-2101', 'Toyota', 'Land Cruiser 79', 2021, 'Patrol', 'available', 84210, 'C/Sgt. Abebe Kebede', '+251 91 220 1101'],
      ['EPF-2102', 'Toyota', 'Hilux Double Cab', 2020, 'Pickup', 'available', 132500, 'Sgt. Dawit Alemu', '+251 91 123 4567'],
      ['EPF-2103', 'Nissan', 'Patrol Y61', 2019, 'Patrol', 'in_workshop', 176300, 'Insp. Hana Girma', '+251 92 344 7788'],
      ['EPF-2104', 'Hyundai', 'H1 Van', 2022, 'Van', 'available', 61200, 'Cpl. Selam Bekele', '+251 93 556 3311'],
      ['EPF-2105', 'Isuzu', 'NPR Truck', 2018, 'Truck', 'available', 244800, 'Sgt. Mulu Tesfaye', '+251 94 771 2299'],
      ['EPF-2106', 'Toyota', 'Corolla', 2023, 'Sedan', 'available', 28900, 'Officer Yonas Haile', '+251 91 665 4433'],
    ].forEach((v) => ins.run(...v));
  }
  if (get('SELECT COUNT(*) AS n FROM parts').n === 0) {
    const ins = db.prepare('INSERT INTO parts (code,name,category,unit_price,stock,min_stock) VALUES (?,?,?,?,?,?)');
    [
      ['SP-1001', 'Engine oil filter', 'Filters', 850, 24, 10],
      ['SP-1002', 'Brake pad set (front)', 'Brakes', 4200, 12, 6],
      ['SP-1003', 'Clutch disc assembly', 'Transmission', 18500, 4, 3],
      ['SP-1004', 'Radiator hose', 'Cooling', 1250, 18, 8],
      ['SP-1005', 'Headlamp assembly', 'Electrical', 9600, 6, 4],
      ['SP-1006', 'Battery 12V 100Ah', 'Electrical', 14500, 5, 4],
      ['SP-1007', 'Front bumper panel', 'Body', 22000, 3, 2],
      ['SP-1008', 'Seat upholstery kit', 'Upholstery', 7800, 5, 3],
      ['SP-1009', 'Windscreen glass', 'Body', 16800, 2, 2],
      ['SP-1010', 'Alternator belt', 'Engine', 1450, 20, 8],
    ].forEach((p) => ins.run(...p));
  }
  if (get('SELECT COUNT(*) AS n FROM insurers').n === 0) {
    const ins = db.prepare('INSERT INTO insurers (name,contact_person,phone,email,policy_prefix) VALUES (?,?,?,?,?)');
    [
      ['Ethiopian Insurance Corporation', 'Abebe Tadesse', '+251 11 551 8800', 'claims@eic.com.et', 'EIC'],
      ['Awash Insurance Company', 'Marta Girma', '+251 11 466 2288', 'claims@awashinsurance.com', 'AIC'],
      ['Nile Insurance Company', 'Yonas Haile', '+251 11 470 7700', 'claims@nileinsurance.com.et', 'NIC'],
      ['Nyala Insurance S.C.', 'Selam Bekele', '+251 11 552 1122', 'claims@nyalainsurance.com', 'NIS'],
    ].forEach((i) => ins.run(...i));
  }
  const defaultSettings = {
    approval_threshold_1: '25000',
    approval_threshold_2: '100000',
    approval_threshold_3: '500000',
    org_name: 'Ethiopia Federal Police Commission',
    system_name: 'Integrated Logistics Management System',
    auto_backup: '1',
    session_hours: '12',
  };
  const insS = db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)');
  Object.entries(defaultSettings).forEach(([k, v]) => insS.run(k, v));
}

module.exports = { db, all, get, run, now, DB_PATH, ORG, seedOrg, seedReference };
