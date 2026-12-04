'use strict';
const { all, get, run, now } = require('./db');


/* ------------------------------------------------------------------ */
/* audit                                                               */
/* ------------------------------------------------------------------ */
function audit(user, action, module, entity, entityId, detail = '', ip = '') {
  run(
    'INSERT INTO audit_log (user_id,username,action,module,entity,entity_id,detail,ip,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    user?.id || null, user?.username || 'system', action, module, entity, entityId || null, detail, ip, now()
  );
}

/* ------------------------------------------------------------------ */
/* settings                                                            */
/* ------------------------------------------------------------------ */
function settings() {
  const rows = all('SELECT key,value FROM settings');
  const map = {};
  rows.forEach((r) => (map[r.key] = r.value));
  return map;
}
const threshold = (n) => Number(settings()[`approval_threshold_${n}`] || 0);

/** No hierarchy and no value-based approval chain: operational work is authorised by role alone. */
function approvalChainFor() {
  return [];
}

function startApproval(entityType, entityId, value, { actor = null } = {}) {
  run('DELETE FROM approvals WHERE entity_type=? AND entity_id=? AND status=?', entityType, entityId, 'pending');
  run(
    'INSERT INTO approvals (entity_type,entity_id,level,required_role,status,actor_id,comment,acted_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    entityType, entityId, 0, 'auto', 'approved', actor?.id || null, 'Recorded by role', now(), now()
  );
  return 'auto';
}

function approvalRows(entityType, entityId) {
  return all(
    `SELECT a.*, u.full_name AS actor_name FROM approvals a LEFT JOIN users u ON u.id=a.actor_id
     WHERE a.entity_type=? AND a.entity_id=? ORDER BY a.level, a.id`,
    entityType, entityId
  );
}

function currentPending(entityType, entityId) {
  return get(
    'SELECT * FROM approvals WHERE entity_type=? AND entity_id=? AND status=? ORDER BY level LIMIT 1',
    entityType, entityId, 'pending'
  );
}

function queueFor() {
  return [];
}

function decide() {
  return { ok: false, error: 'Approval queues are not used in this system.' };
}

function approvalProgress(entityType, entityId) {
  const rows = approvalRows(entityType, entityId);
  const pending = rows.filter((r) => r.status === 'pending');
  const rejected = rows.find((r) => r.status === 'rejected');
  return { rows, pending, rejected, done: !pending.length && !rejected };
}

/* ------------------------------------------------------------------ */
/* numbering                                                           */
/* ------------------------------------------------------------------ */
function nextNumber(prefix, table, column) {
  const year = new Date().getFullYear();
  const like = `${prefix}-${year}-%`;
  const row = get(`SELECT ${column} AS n FROM ${table} WHERE ${column} LIKE ? ORDER BY id DESC LIMIT 1`, like);
  let seq = 1;
  if (row && row.n) {
    const tail = String(row.n).split('-').pop();
    seq = (Number(tail) || 0) + 1;
  }
  return `${prefix}-${year}-${String(seq).padStart(4, '0')}`;
}
const nextJobNo = () => nextNumber('JC', 'job_cards', 'job_no');
const nextClaimNo = () => nextNumber('CLM', 'claims', 'claim_no');
const nextFormNo = () => nextNumber('AF', 'accident_forms', 'form_no');

/* ------------------------------------------------------------------ */
/* claim history                                                       */
/* ------------------------------------------------------------------ */
function claimLog(claimId, stage, action, userId, comment = '') {
  run(
    'INSERT INTO claim_history (claim_id,stage,action,actor_id,comment,created_at) VALUES (?,?,?,?,?,?)',
    claimId, stage, action, userId || null, comment, now()
  );
}
function claimHistory(claimId) {
  return all(
    `SELECT h.*, u.full_name AS actor_name FROM claim_history h LEFT JOIN users u ON u.id=h.actor_id
     WHERE h.claim_id=? ORDER BY h.id`,
    claimId
  );
}

/* ------------------------------------------------------------------ */
/* derived numbers                                                     */
/* ------------------------------------------------------------------ */
function jobPartsTotal(jobCardId) {
  return get('SELECT COALESCE(SUM(qty*unit_price),0) AS t FROM job_parts WHERE job_card_id=?', jobCardId).t;
}
function jobCardCost(jobCardId) {
  const jc = get('SELECT * FROM job_cards WHERE id=?', jobCardId);
  if (!jc) return 0;
  const rate = Number(settings().labour_rate || 500);
  return Math.round((jobPartsTotal(jobCardId) + Number(jc.labour_hours || 0) * rate) * 100) / 100;
}

function statusCounts(table, column, extraWhere = '1=1', params = []) {
  return all(`SELECT ${column} AS status, COUNT(*) AS n FROM ${table} WHERE ${extraWhere} GROUP BY ${column}`, ...params);
}

module.exports = {
  audit, settings, threshold, approvalChainFor, startApproval, approvalRows, currentPending,
  queueFor, decide, approvalProgress, nextJobNo, nextClaimNo, nextFormNo, claimLog, claimHistory,
  jobPartsTotal, jobCardCost, statusCounts,
};
