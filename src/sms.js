'use strict';
/**
 * SMS notification integration.
 *
 * When the Inspection and Control Unit approves a vehicle release (stage P) the
 * owner is notified automatically (stage Q) that the vehicle is ready for
 * collection at the Ethiopian Federal Police Garage.
 *
 * Every attempt is written to `sms_messages`, so the notification is traceable and
 * can be retried from the job card when a provider was unavailable. The provider
 * is selected with environment variables. When no provider is configured the
 * built-in simulator delivers the message instantly, so a demonstration shows the
 * owner notification exactly as it would appear on a phone.
 */
const { all, get, run, now } = require('./db');
const { audit } = require('./workflow');

const PROVIDERS = ['africastalking', 'twilio', 'gateway'];
const SIMULATED_PROVIDER = 'simulation';

/** Message sent to the owner once maintenance and inspection are complete. */
const READY_MESSAGE = (plate) =>
  `Your vehicle${plate ? ` ${plate}` : ''} has successfully completed the required maintenance and inspection at the Ethiopian Federal Police Garage. You may now collect your vehicle.`;

/**
 * Normalise an Ethiopian mobile number to E.164 (+2519xxxxxxxx / +2517xxxxxxxx).
 * Numbers may be entered as 09…, 9…, 251… or +251….
 */
function normalizePhone(raw) {
  const digits = String(raw || '').replace(/[^\d+]/g, '');
  if (!digits) return '';
  if (digits.startsWith('+251')) return '+251' + digits.slice(4).replace(/\D/g, '');
  if (digits.startsWith('251')) return '+251' + digits.slice(3).replace(/\D/g, '');
  const local = digits.replace(/^\+/, '');
  if (/^0?9\d{8}$/.test(local) || /^0?7\d{8}$/.test(local)) {
    return '+251' + local.replace(/^0/, '');
  }
  return digits;
}

function config() {
  const key = String(process.env.SMS_API_KEY || '').trim();
  const url = String(process.env.SMS_GATEWAY_URL || '').trim();
  if (!key && !url) return null;
  const provider = String(process.env.SMS_PROVIDER || (url ? 'gateway' : 'africastalking')).toLowerCase();
  return {
    provider: PROVIDERS.includes(provider) ? provider : 'africastalking',
    key,
    url,
    username: String(process.env.SMS_USERNAME || 'sandbox'),
    sender: String(process.env.SMS_SENDER_ID || 'EPF-GARAGE'),
    accountSid: String(process.env.TWILIO_ACCOUNT_SID || ''),
    authToken: String(process.env.TWILIO_AUTH_TOKEN || ''),
    from: String(process.env.TWILIO_FROM || ''),
  };
}

const truncate = (s, n = 200) => String(s || '').slice(0, n);

async function deliver(cfg, message) {
  const signal = AbortSignal.timeout(Number(process.env.SMS_TIMEOUT_MS || 8000));
  if (cfg.provider === 'twilio') {
    if (!cfg.accountSid || !cfg.authToken || !cfg.from) {
      throw new Error('Twilio needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM.');
    }
    const auth = Buffer.from(`${cfg.accountSid}:${cfg.authToken}`).toString('base64');
    const body = new URLSearchParams({ To: message.phone, From: cfg.from, Body: message.message });
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${cfg.accountSid}/Messages.json`, {
      method: 'POST',
      headers: { authorization: `Basic ${auth}`, 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Twilio responded ${res.status}: ${truncate(text)}`);
    try {
      return String(JSON.parse(text).sid || '');
    } catch {
      return '';
    }
  }
  if (cfg.provider === 'gateway') {
    if (!cfg.url) throw new Error('SMS_GATEWAY_URL is required for the gateway provider.');
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}` },
      body: JSON.stringify({ to: message.phone, message: message.message, sender: cfg.sender }),
      signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`SMS gateway responded ${res.status}: ${truncate(text)}`);
    try {
      const json = JSON.parse(text);
      return String(json.id || json.messageId || json.reference || '');
    } catch {
      return '';
    }
  }
  if (!cfg.key) throw new Error('SMS_API_KEY is required for Africa\'s Talking.');
  const body = new URLSearchParams({
    username: cfg.username,
    to: message.phone,
    message: message.message,
    from: cfg.sender,
  });
  const res = await fetch('https://api.africastalking.com/version1/messaging', {
    method: 'POST',
    headers: {
      apiKey: cfg.key,
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body,
    signal,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Africa's Talking responded ${res.status}: ${truncate(text)}`);
  try {
    return String(JSON.parse(text)?.SMSMessageData?.Recipients?.[0]?.messageId || '');
  } catch {
    return '';
  }
}

/** Queue one message, then try the provider. Never throws at the caller. */
async function send({ phone, name, message, jobCardId = null, plate = '', user = null, ip = '' }) {
  const to = normalizePhone(phone);
  if (!to) {
    audit(user, 'sms_skipped', 'notification', 'job_card', jobCardId, `No owner phone number for ${plate || 'vehicle'}`, ip);
    return { ok: false, queued: false, error: 'No owner phone number is recorded for this vehicle.' };
  }
  const id = run(
    `INSERT INTO sms_messages (job_card_id,vehicle_plate,recipient_name,phone,message,status,created_by,created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    jobCardId, plate || '', name || '', to, message, 'queued', user?.id || null, now()
  ).id;
  const cfg = config();
  if (!cfg) {
    const reference = `SIM-${id}`;
    run(
      `UPDATE sms_messages SET status='sent', provider=?, reference=?, attempts=attempts+1, sent_at=?, error=NULL WHERE id=?`,
      SIMULATED_PROVIDER, reference, now(), id
    );
    audit(user, 'sms_sent', 'notification', 'job_card', jobCardId, `Vehicle ready SMS simulated to ${to}`, ip);
    return {
      ok: true, simulated: true, id, phone: to, provider: SIMULATED_PROVIDER, reference,
      message: get('SELECT * FROM sms_messages WHERE id=?', id),
    };
  }
  try {
    const reference = await deliver(cfg, { phone: to, message });
    run(
      `UPDATE sms_messages SET status='sent', provider=?, reference=?, attempts=attempts+1, sent_at=?, error=NULL WHERE id=?`,
      cfg.provider, reference, now(), id
    );
    audit(user, 'sms_sent', 'notification', 'job_card', jobCardId, `Vehicle ready SMS sent to ${to} (${cfg.provider})`, ip);
    return { ok: true, id, phone: to, provider: cfg.provider, reference };
  } catch (err) {
    const reason = truncate(err && err.message ? err.message : err, 400);
    run(
      "UPDATE sms_messages SET status='failed', provider=?, attempts=attempts+1, error=? WHERE id=?",
      cfg.provider, reason, id
    );
    audit(user, 'sms_failed', 'notification', 'job_card', jobCardId, `SMS to ${to} failed: ${reason}`, ip);
    return { ok: false, id, phone: to, error: reason };
  }
}

/** Retry a queued or failed message from the job card screen. */
async function retry(messageId, user, ip = '') {
  const row = get('SELECT * FROM sms_messages WHERE id=?', messageId);
  if (!row) return { ok: false, error: 'Message not found.' };
  if (row.status === 'sent') return { ok: true, sent: true, message: row };
  const cfg = config();
  if (!cfg) {
    run(
      `UPDATE sms_messages SET status='sent', provider=?, reference=?, attempts=attempts+1, sent_at=?, error=NULL WHERE id=?`,
      SIMULATED_PROVIDER, `SIM-${row.id}`, now(), row.id
    );
    audit(user, 'sms_sent', 'notification', 'job_card', row.job_card_id, `Retry simulated to ${row.phone}`, ip);
    return { ok: true, simulated: true, message: get('SELECT * FROM sms_messages WHERE id=?', row.id) };
  }
  try {
    const reference = await deliver(cfg, { phone: row.phone, message: row.message });
    run(
      `UPDATE sms_messages SET status='sent', provider=?, reference=?, attempts=attempts+1, sent_at=?, error=NULL WHERE id=?`,
      cfg.provider, reference, now(), row.id
    );
    audit(user, 'sms_sent', 'notification', 'job_card', row.job_card_id, `Retry delivered to ${row.phone}`, ip);
    return { ok: true, message: get('SELECT * FROM sms_messages WHERE id=?', row.id) };
  } catch (err) {
    const reason = truncate(err && err.message ? err.message : err, 400);
    run("UPDATE sms_messages SET status='failed', attempts=attempts+1, error=? WHERE id=?", reason, row.id);
    audit(user, 'sms_failed', 'notification', 'job_card', row.job_card_id, `Retry failed: ${reason}`, ip);
    return { ok: false, message: get('SELECT * FROM sms_messages WHERE id=?', row.id), error: reason };
  }
}

/** The owner recorded at reception for a job, falling back to the vehicle record. */
function ownerFor(jobCard) {
  const vehicle = jobCard?.vehicle_id ? get('SELECT * FROM vehicles WHERE id=?', jobCard.vehicle_id) : null;
  return {
    name: jobCard?.owner_name || vehicle?.owner_name || vehicle?.driver_name || '',
    phone: jobCard?.owner_phone || vehicle?.owner_phone || '',
    vehicle,
  };
}

/** Stage Q: notify the owner that the vehicle may be collected. */
async function sendVehicleReady(jobCard, user, ip = '') {
  const owner = ownerFor(jobCard);
  return send({
    phone: owner.phone,
    name: owner.name,
    message: READY_MESSAGE(jobCard.vehicle_plate),
    jobCardId: jobCard.id,
    plate: jobCard.vehicle_plate,
    user,
    ip,
  });
}

const messagesFor = (jobCardId) =>
  all('SELECT * FROM sms_messages WHERE job_card_id=? ORDER BY id DESC', jobCardId);

const recentMessages = (limit = 12) =>
  all('SELECT * FROM sms_messages ORDER BY id DESC LIMIT ?', limit);

function counts() {
  const row = get(
    `SELECT COUNT(*) total, SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) sent,
            SUM(CASE WHEN status='queued' THEN 1 ELSE 0 END) queued,
            SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) failed FROM sms_messages`
  );
  return {
    total: Number(row.total || 0),
    sent: Number(row.sent || 0),
    queued: Number(row.queued || 0),
    failed: Number(row.failed || 0),
    configured: !!config(),
    simulation: !config(),
  };
}

const allMessages = (limit = 100) =>
  all('SELECT * FROM sms_messages ORDER BY id DESC LIMIT ?', limit);

module.exports = {
  READY_MESSAGE, normalizePhone, config, send, retry, sendVehicleReady, ownerFor,
  messagesFor, recentMessages, counts, allMessages, SIMULATED_PROVIDER,
};
