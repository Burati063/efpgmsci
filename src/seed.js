'use strict';
const { all, get, run, now } = require('./db');
const { hashPassword } = require('./auth');

const PASSWORD = 'Police@2026';

/**
 * Seven accounts, one per role: the four repair units, Inspection and
 * Control, Garage Records, and Insurance. No department, main unit, unit
 * or supervisor is assigned — access comes from the role alone.
 */
const STAFF = [
  {
    username: 'garage.mechanical', full_name: 'Tech. Yohannes Kebede', role: 'mechanical',
    position: 'Mechanical Unit', email: 'yohannes.kebede@epf.gov.et',
  },
  {
    username: 'garage.body', full_name: 'Insp. Tsegaye Bekele', role: 'body_paint',
    position: 'Body & Paint Unit', email: 'tsegaye.bekele@epf.gov.et',
  },
  {
    username: 'garage.upholstery', full_name: 'Officer Selamawit Girma', role: 'upholstery',
    position: 'Upholstery Unit', email: 'selamawit.girma@epf.gov.et',
  },
  {
    username: 'garage.electrical', full_name: 'Tech. Getnet Ayele', role: 'electrical',
    position: 'Electrical Unit', email: 'getnet.ayele@epf.gov.et',
  },
  {
    username: 'garage.inspection', full_name: 'Insp. Rahel Mulugeta', role: 'inspection_control',
    position: 'Inspection & Control', email: 'rahel.mulugeta@epf.gov.et',
  },
  {
    username: 'garage.records', full_name: 'Officer Kalkidan Fikru', role: 'garage_records',
    position: 'Garage Records', email: 'kalkidan.fikru@epf.gov.et',
  },
  {
    username: 'insurance.officer', full_name: 'W/ro Hana Bekele', role: 'insurance_officer',
    position: 'Insurance', email: 'hana.bekele@epf.gov.et',
  },
];

/** Remove the old hierarchy roster once, then seed the seven flat accounts. */
function resetLegacyRoster() {
  const marker = get("SELECT value FROM settings WHERE key='roster_version'");
  if (marker && marker.value === '2') return;
  run('UPDATE users SET supervisor_id=NULL');
  run('UPDATE job_cards SET technician_id=NULL');
  run('DELETE FROM sessions');
  run('DELETE FROM password_resets');
  run('DELETE FROM users');
  run("INSERT OR REPLACE INTO settings (key,value) VALUES ('roster_version','2')");
}

function seedUsers() {
  resetLegacyRoster();
  const hash = hashPassword(PASSWORD);
  const stmt = require('./db').db.prepare(
    `INSERT INTO users (username,password_hash,full_name,email,role,position,active,must_change_password,created_at)
     VALUES (?,?,?,?,?,?,1,0,?)`
  );
  STAFF.forEach((s) => {
    if (get('SELECT id FROM users WHERE username=?', s.username)) return;
    stmt.run(s.username, hash, s.full_name, s.email || null, s.role, s.position, now());
  });
}

function credentials() {
  return all(
    `SELECT username, full_name, role, position, email FROM users WHERE active=1 ORDER BY id`
  ).map((r) => ({
    ...r,
    password: PASSWORD,
    section: r.role === 'insurance_officer' ? 'Insurance' : 'Garage',
  }));
}

module.exports = { seedUsers, credentials, PASSWORD, STAFF };
