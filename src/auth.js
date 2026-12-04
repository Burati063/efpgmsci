'use strict';
const crypto = require('crypto');
const { all, get, run, now } = require('./db');

/* ------------------------------------------------------------------ */
/* roles                                                               */
/* ------------------------------------------------------------------ */
/**
 * Seven flat roles: four repair units, Inspection and Control, Garage
 * Records and Insurance. There is no department/main-unit/unit hierarchy
 * and no deputy or command layer.
 */
const ROLES = {
  mechanical: { label: 'Mechanical Unit', level: 1, module: 'garage', unit: 'mechanical' },
  body_paint: { label: 'Body & Paint Unit', level: 1, module: 'garage', unit: 'body' },
  upholstery: { label: 'Upholstery Unit', level: 1, module: 'garage', unit: 'upholstery' },
  electrical: { label: 'Electrical Unit', level: 1, module: 'garage', unit: 'electrical' },
  inspection_control: { label: 'Inspection & Control', level: 3, module: 'garage' },
  garage_records: { label: 'Garage Records', level: 2, module: 'garage' },
  insurance_officer: { label: 'Insurance', level: 2, module: 'insurance' },
};

const ROLE_KEYS = Object.keys(ROLES);
const roleLabel = (r) => (ROLES[r] ? ROLES[r].label : r);
const roleLevel = (user) => (user ? (ROLES[user.role]?.level ?? 0) : 0);
const isAdmin = () => false;
const isAuditor = () => false;
const isCommand = () => false;
const readOnly = () => false;

const unitKeyFor = (user) => ROLES[user?.role]?.unit || null;
const isRepairUnit = (user) => Boolean(unitKeyFor(user));
const isInspection = (user) => user?.role === 'inspection_control';
const isRecords = (user) => user?.role === 'garage_records';
const isInsurance = (user) => user?.role === 'insurance_officer';

/* ------------------------------------------------------------------ */
/* passwords / sessions                                                */
/* ------------------------------------------------------------------ */
const SCRYPT_KEYLEN = 64;
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(password, stored) {
  try {
    const [scheme, salt, hash] = String(stored).split('$');
    if (scheme !== 'scrypt' || !salt || !hash) return false;
    const calc = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN);
    const expected = Buffer.from(hash, 'hex');
    return expected.length === calc.length && crypto.timingSafeEqual(calc, expected);
  } catch {
    return false;
  }
}
function randomPassword() {
  return 'Tmp-' + crypto.randomBytes(5).toString('hex') + '!';
}
function createSession(userId, hours = 12) {
  const id = crypto.randomBytes(32).toString('hex');
  const created = new Date();
  const expires = new Date(created.getTime() + hours * 3600 * 1000);
  run('INSERT INTO sessions (id,user_id,created_at,expires_at) VALUES (?,?,?,?)', id, userId, created.toISOString(), expires.toISOString());
  return id;
}
function deleteSession(id) {
  if (id) run('DELETE FROM sessions WHERE id=?', id);
}
function userSessions(userId) {
  run('DELETE FROM sessions WHERE user_id=?', userId);
}
function sessionUser(token) {
  if (!token) return null;
  const row = get(
    `SELECT s.id AS session_id, s.expires_at, u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=?`,
    token
  );
  if (!row) return null;
  if (new Date(row.expires_at) < new Date()) {
    deleteSession(token);
    return null;
  }
  if (!row.active) return null;
  const user = { ...row };
  delete user.password_hash;
  return user;
}

/* ------------------------------------------------------------------ */
/* flat scope and permissions                                          */
/* ------------------------------------------------------------------ */
/* Every authenticated account can see its own module only; there is no
   organizational subtree to filter by. */
function scopeDepartmentIds() {
  return all('SELECT id FROM departments').map((d) => d.id);
}
function scopeSql() {
  return { sql: '1=1', params: [] };
}
function canWriteIn(user) {
  return Boolean(user) && ROLES[user.role]?.module === 'garage';
}
function canApproveEntity(user) {
  return Boolean(user);
}
function approverRoleForLevel() {
  return 'inspection_control';
}
function canApprove() {
  return false;
}

/** Sidebar/task permissions for the seven roles. */
function permissions(user) {
  const role = user?.role;
  const garage = ROLES[role]?.module === 'garage';
  return {
    manageUsers: false,
    viewAudit: false,
    manageSettings: false,
    viewAllDepts: true,
    viewGarage: garage,
    registerJob: role === 'garage_records' || role === 'inspection_control',
    writeGarage: role === 'garage_records',
    viewUnitQueue: Boolean(ROLES[role]?.unit),
    viewRepairUnit: Boolean(ROLES[role]?.unit),
    viewControlQueue: role === 'inspection_control' || role === 'garage_records',
    viewVehicleHistory: role === 'inspection_control' || role === 'garage_records',
    forwardClaim: role === 'garage_records',
    viewClaims: role === 'insurance_officer',
    writeClaims: role === 'insurance_officer',
    viewAccidentForms: role === 'insurance_officer',
    viewInsurers: role === 'insurance_officer',
    businessApprover: false,
  };
}

module.exports = {
  ROLES, ROLE_KEYS, roleLabel, roleLevel, isAdmin, isAuditor, isCommand, readOnly,
  unitKeyFor, isRepairUnit, isInspection, isRecords, isInsurance,
  hashPassword, verifyPassword, randomPassword, createSession, deleteSession, userSessions,
  sessionUser, scopeDepartmentIds, scopeSql, canWriteIn, canApprove, canApproveEntity, approverRoleForLevel,
  permissions,
};
