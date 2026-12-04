'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { all, get, run, now, seedOrg, seedReference } = require('./src/db');
const { seedUsers } = require('./src/seed');
const {
  sessionUser, deleteSession, createSession, permissions, roleLabel, ROLES,
} = require('./src/auth');
const { audit } = require('./src/workflow');
const i18n = require('./src/i18n');

const app = express();
const PORT = process.env.PORT || 3000;
const COOKIE = 'epf_session';
const CSRF_SECRET = process.env.CSRF_SECRET || crypto.randomBytes(24).toString('hex');

seedOrg();
seedReference();
seedUsers();

app.disable('x-powered-by');
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

/* ------------------------------------------------------------------ */
/* cookies, csrf, session                                              */
/* ------------------------------------------------------------------ */
function parseCookies(header = '') {
  const out = {};
  String(header)
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean)
    .forEach((part) => {
      const idx = part.indexOf('=');
      if (idx > 0) out[part.slice(0, idx)] = decodeURIComponent(part.slice(idx + 1));
    });
  return out;
}
const csrfFor = (token) =>
  crypto.createHmac('sha256', CSRF_SECRET).update(String(token || 'anonymous')).digest('hex').slice(0, 32);

app.use((req, res, next) => {
  const cookies = parseCookies(req.headers.cookie);
  req.cookies = cookies;
  req.lang = i18n.pickLang(cookies, req.query);
  req.t = (text) => i18n.t(req.lang, text);
  req.sessionToken = cookies[COOKIE] || null;
  req.user = sessionUser(req.sessionToken);
  req.csrf = csrfFor(req.sessionToken);
  req.csrfField = () => `<input type="hidden" name="_csrf" value="${req.csrf}">`;
  req.permissions = permissions(req.user);
  req.flash = req.query.msg ? { message: String(req.query.msg), type: String(req.query.type || 'info') } : null;
  req.ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
  if (!req.user && req.sessionToken) res.clearCookie(COOKIE);

  /* Every rendered page is translated on the way out when Amharic is active,
     so no route has to repeat its English labels. */
  const send = res.send.bind(res);
  res.send = (body) => {
    if (
      req.lang === 'am' &&
      typeof body === 'string' &&
      /^\s*<!doctype html>/i.test(body) &&
      !/^\s*<!doctype html>[\s\S]*?<\?xml/i.test(body)
    ) {
      body = i18n.translateHtml(body);
    }
    return send(body);
  };
  next();
});

const PUBLIC = ['/login', '/forgot-password', '/styles.css', '/health'];
app.use((req, res, next) => {
  if (PUBLIC.includes(req.path) || req.path.startsWith('/assets/') || req.path.startsWith('/lang/')) return next();
  if (!req.user) return res.redirect('/login');
  next();
});

app.use((req, res, next) => {
  if (req.method !== 'POST') return next();
  if (req.path === '/login' || req.path === '/forgot-password') return next();
  const token = req.body && req.body._csrf;
  if (!token || token !== req.csrf) {
    return res.status(403).send('Invalid or expired form token. Reload the page and try again.');
  }
  next();
});

/* ------------------------------------------------------------------ */
/* routing helpers                                                     */
/* ------------------------------------------------------------------ */
const notify = (res, target, message, type = 'ok') => {
  const sep = target.includes('?') ? '&' : '?';
  return res.redirect(`${target}${sep}msg=${encodeURIComponent(message)}&type=${type}`);
};
const requirePerm = (perm) => (req, res, next) => {
  if (!req.permissions[perm]) return res.status(403).send('You do not have permission to perform this action.');
  next();
};
app.locals.notify = notify;
app.locals.requirePerm = requirePerm;

/* ------------------------------------------------------------------ */
/* mounts                                                             */
/* ------------------------------------------------------------------ */
app.use(require('./src/routes/core')({ notify }));
app.use('/garage', require('./src/routes/garage')({ notify }));
app.use('/claims', require('./src/routes/claims')({ notify }));
app.use('/accident-forms', require('./src/routes/forms')({ notify }));
app.use(require('./src/routes/insurance')({ notify }));
app.use(require('./src/routes/admin')({ notify }));

app.get('/health', (req, res) => res.json({ ok: true, time: now() }));

app.use((req, res) => {
  res.status(404).send(`<!doctype html><html><body style="font-family:Segoe UI,sans-serif;padding:60px;background:#f4f6f4">
    <h1 style="color:#0b2a5b">404 · Page not found</h1>
    <p>The page <code>${req.path.replace(/</g, '&lt;')}</code> does not exist.</p>
    <p><a href="/" style="color:#1b56b3">Return to the dashboard</a></p></body></html>`);
});

app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  if (req.user) audit(req.user, 'error', 'system', 'request', null, String(err.message || err), req.ipAddress);
  res.status(500).send(`<!doctype html><html><body style="font-family:Segoe UI,sans-serif;padding:60px;background:#f4f6f4">
    <h1 style="color:#a11d2d">System error</h1><p>${String(err.message || 'Unexpected error').replace(/</g, '&lt;')}</p>
    <p><a href="/" style="color:#1b56b3">Return to the dashboard</a></p></body></html>`);
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`EPF Logistics running on http://localhost:${PORT}`);
    console.log(`Database: ${require('./src/db').DB_PATH}`);
  });
}

module.exports = { app };
