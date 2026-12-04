'use strict';
/**
 * Institution accident / insurance claim forms.
 *
 * The Insurance Claim Management institution supplied six paper/Excel forms. They are
 * recorded here exactly as supplied, in one register with a form type per sheet:
 *   general        – General registration form (memeria, driver and accident details)
 *   recovery       – Recovery found
 *   estimate       – Accident price estimation
 *   police_intake  – Police garage intake
 *   repair_out     – Out from repair
 *   private_intake – Selected private garage intake
 */
const express = require('express');
const { all, get, run, now } = require('../db');
const { isInsurance, isRecords, isInspection } = require('../auth');
const { audit, nextFormNo } = require('../workflow');
const ui = require('../ui');

const ICM = get("SELECT * FROM departments WHERE code='ICM'");

const MEMERIA = [
  'Crime Prevention',
  'Crime Investigation',
  'Commissioner General Administration and Development',
  'Police University',
];
const ACCIDENT_TYPES = [
  'Collision',
  'Rear-end collision',
  'Side collision',
  'Head-on collision',
  'Overturning',
  'Pedestrian accident',
  'Property damage',
  'Fire',
  'Theft',
  'Other',
];

const TYPES = {
  general: {
    label: 'General registration form',
    summary: 'General accident registration',
    desc: 'Registered by the memeria, including driver identity, accident cause and fault details.',
    fields: [
      'memeria', 'plate', 'car_type', 'accident_place', 'accident_date', 'police_station',
      'driver_rank', 'driver_name', 'driver_phone', 'accident_type', 'accident_by',
      'erroneousness', 'accident_list',
    ],
    requires: ['memeria', 'plate', 'accident_place', 'accident_date', 'driver_name'],
    dateKey: 'accident_date',
    tone: 'info',
  },
  recovery: {
    label: 'Recovery found',
    summary: 'Vehicle recovery record',
    desc: 'Records a recovered vehicle and the work unit that found it.',
    fields: ['plate', 'car_type', 'work_unit'],
    requires: ['plate', 'work_unit'],
    dateKey: 'created_at',
    tone: 'ok',
  },
  estimate: {
    label: 'Accident price estimation',
    summary: 'Accident repair price estimate',
    desc: 'Estimated accident price, the driver paid and the work unit handling the case.',
    fields: ['plate', 'car_type', 'form_date', 'price', 'paid_driver', 'work_unit'],
    requires: ['plate', 'form_date', 'price'],
    dateKey: 'form_date',
    tone: 'warn',
  },
  police_intake: {
    label: 'Police garage intake',
    summary: 'Police garage intake',
    desc: 'Vehicle received by the police garage, with the insurance money and the professional who examined it.',
    fields: ['plate', 'car_type', 'form_date', 'insurance_paid', 'examined_professional'],
    requires: ['plate', 'form_date', 'examined_professional'],
    dateKey: 'form_date',
    tone: 'info',
  },
  repair_out: {
    label: 'Out from repair',
    summary: 'Vehicle released from repair',
    desc: 'Vehicle leaving the repair garage, with the garage name and the access amount paid.',
    fields: ['plate', 'car_type', 'garage_name', 'form_date', 'access_paid'],
    requires: ['plate', 'garage_name', 'form_date'],
    dateKey: 'form_date',
    tone: 'ok',
  },
  private_intake: {
    label: 'Selected private garage intake',
    summary: 'Private garage intake',
    desc: 'Vehicle taken to a selected private garage, with the insurance money paid.',
    fields: ['plate', 'car_type', 'form_date', 'insurance_paid', 'garage_name'],
    requires: ['plate', 'form_date', 'garage_name'],
    dateKey: 'form_date',
    tone: 'muted',
  },
};

const FIELD_LABELS = {
  plate: 'Plate number',
  car_type: 'Car type',
  work_unit: 'Work unit',
  form_date: 'Date',
  price: 'Price (ETB)',
  paid_driver: 'Paid driver',
  insurance_paid: 'Insurance paid money (ETB)',
  examined_professional: 'Examined professional',
  garage_name: 'Garage name',
  access_paid: 'Access paid (ETB)',
  memeria: 'Memeria (directorate)',
  accident_place: 'Accident place',
  accident_date: 'Accident date',
  police_station: 'Accident registration police station',
  driver_rank: 'Driver rank',
  driver_name: 'Driver full name',
  accident_list: 'Accident list',
  erroneousness: 'Erroneousness (fault)',
  accident_type: 'Accident type',
  accident_type_other: 'Other accident type',
  accident_by: 'Accident by rank level',
  driver_phone: 'Driver phone number',
};
const MONEY_FIELDS = new Set(['price', 'insurance_paid', 'access_paid']);
const DATE_FIELDS = new Set(['form_date', 'accident_date']);
const LONG_FIELDS = new Set(['accident_list']);
const COLUMNS = [
  'form_type', 'plate', 'car_type', 'work_unit', 'form_date', 'price', 'paid_driver',
  'insurance_paid', 'examined_professional', 'garage_name', 'access_paid', 'memeria',
  'accident_place', 'accident_date', 'police_station', 'driver_rank', 'driver_name',
  'accident_list', 'erroneousness', 'accident_type', 'accident_type_other', 'accident_by', 'driver_phone',
];

const str = (v) => String(v === undefined || v === null ? '' : v).trim();

module.exports = function formRoutes({ notify }) {
  const r = express.Router();

  const deny = (res, msg = 'You do not have permission to perform this action.') => res.status(403).send(msg);
  const canView = (user) => isInsurance(user) || isRecords(user) || isInspection(user);
  const canWrite = (user) => isInsurance(user) || isRecords(user);
  const canModify = (user, form) =>
    canWrite(user) && Number(form.created_by) === Number(user.id);

  const load = (id) =>
    get(
      `SELECT f.*, u.full_name AS creator_name, d.name AS department_name
       FROM accident_forms f LEFT JOIN users u ON u.id=f.created_by
       LEFT JOIN departments d ON d.id=f.department_id WHERE f.id=?`,
      id
    );

  const fieldHtml = (key, value, required) => {
    const label = FIELD_LABELS[key];
    switch (key) {
      case 'memeria':
        return ui.select(label, key, MEMERIA, {
          value, required, placeholder: 'Select the memeria', hint: 'Memeria registering the accident',
        });
      case 'accident_type':
        return ui.select(label, key, ACCIDENT_TYPES, { value, required, placeholder: 'Select the accident type' });
      case 'accident_type_other':
        return `<label class="field other-type" data-other-type hidden><span>Other accident type</span>
          <input type="text" name="accident_type_other" value="${ui.esc(value || '')}" placeholder="Describe the accident type">
          <small>Shown when “Other” is selected as the accident type</small></label>`;
      case 'accident_by':
        return ui.select(label, key, ['Leader', 'Driver'], { value, required, placeholder: 'Select the rank level' });
      case 'driver_rank':
        return ui.field(label, key, { value, required, placeholder: 'e.g. Sergeant' });
      case 'form_date':
      case 'accident_date':
        return ui.field(label, key, { value: value || (key === 'form_date' ? ui.today() : ''), type: 'date', required });
      case 'plate':
        return ui.field(label, key, { value, required, placeholder: 'EPF-2101', hint: 'Vehicle plate as recorded' });
      case 'car_type':
        return ui.field(label, key, { value, placeholder: 'Toyota Land Cruiser' });
      case 'price':
      case 'insurance_paid':
      case 'access_paid':
        return ui.field(label, key, { value, type: 'number', step: '0.01', min: '0', required });
      case 'driver_phone':
        return ui.field(label, key, { value, placeholder: '+251 91 123 4567' });
      case 'accident_list':
        return ui.textarea(label, key, { value, rows: 3, required, placeholder: 'Damaged parts / items and estimated loss' });
      case 'erroneousness':
        return ui.field(label, key, { value, placeholder: 'Party at fault / degree of fault' });
      default:
        return ui.field(label, key, { value, required });
    }
  };

  const otherTypeScript = `<script>
    (function () {
      var select = document.querySelector('select[name="accident_type"]');
      var wrap = document.querySelector('[data-other-type]');
      if (!select || !wrap) return;
      var input = wrap.querySelector('input');
      function sync(focus) {
        var other = select.value === 'Other';
        wrap.hidden = !other;
        input.required = other;
        if (other && focus) input.focus();
      }
      select.addEventListener('change', function () { sync(true); });
      sync(false);
    })();
  </script>`;

  const renderFields = (type, values) => {
    const spec = TYPES[type];
    const required = (k) => spec.requires.includes(k);
    const fields = spec.fields.flatMap((k) =>
      k === 'accident_type' ? [k, 'accident_type_other'] : [k]
    );
    const grid = fields.filter((k) => !LONG_FIELDS.has(k)).map((k) => fieldHtml(k, values[k], required(k))).join('');
    const long = fields.filter((k) => LONG_FIELDS.has(k)).map((k) => fieldHtml(k, values[k], required(k))).join('');
    return `<div class="form-grid">${grid}</div>${long}${spec.fields.includes('accident_type') ? otherTypeScript : ''}`;
  };

  const collect = (type, body) => {
    const v = {};
    COLUMNS.forEach((k) => (v[k] = null));
    v.form_type = type;
    TYPES[type].fields.forEach((k) => {
      const raw = str(body[k]);
      v[k] = raw === '' ? null : MONEY_FIELDS.has(k) ? Number(raw) : raw;
    });
    v.plate = str(body.plate).toUpperCase();
    return v;
  };

  const validate = (type, v) => {
    const missing = TYPES[type].requires.find((k) => v[k] === null || v[k] === '');
    if (missing) return `${FIELD_LABELS[missing]} is required.`;
    if (v.accident_type === 'Other' && !v.accident_type_other) return 'Describe the other accident type.';
    if (type === 'estimate' && !(Number(v.price) > 0)) return 'Price must be greater than zero.';
    for (const key of MONEY_FIELDS) {
      if (v[key] !== null && !(Number(v[key]) >= 0)) return `${FIELD_LABELS[key]} must be a positive amount.`;
    }
    return '';
  };

  /** Fields shown on the detail and print pages, including the free-text
   *  description when "Other" was selected as the accident type. */
  const displayFields = (type, form) => {
    const keys = TYPES[type].fields.slice();
    const at = keys.indexOf('accident_type');
    if (at >= 0 && form.accident_type_other) keys.splice(at + 1, 0, 'accident_type_other');
    return keys;
  };

  const showValue = (key, row) => {
    const v = row[key];
    if (v === null || v === undefined || v === '') return '—';
    if (MONEY_FIELDS.has(key)) return ui.money(v);
    if (DATE_FIELDS.has(key)) return ui.dOnly(v);
    return ui.esc(v);
  };

  const summary = (row) => {
    switch (row.form_type) {
      case 'general':
        return `${ui.esc(row.memeria || '—')}${row.accident_place ? ' · ' + ui.esc(row.accident_place) : ''}`;
      case 'recovery':
        return ui.esc(row.work_unit || '—');
      case 'estimate':
        return `${ui.money(row.price)}${row.paid_driver ? ' · paid driver ' + ui.esc(row.paid_driver) : ''}`;
      case 'police_intake':
        return `${ui.money(row.insurance_paid)} · ${ui.esc(row.examined_professional || 'not examined')}`;
      case 'repair_out':
        return `${ui.esc(row.garage_name || '—')} · access ${ui.money(row.access_paid)}`;
      case 'private_intake':
        return `${ui.esc(row.garage_name || '—')} · ${ui.money(row.insurance_paid)}`;
      default:
        return '—';
    }
  };

  const filters = (query) => {
    const where = ['1=1'];
    const params = [];
    const type = TYPES[query.type] ? query.type : '';
    const q = str(query.q);
    const plate = str(query.plate).toUpperCase();
    if (type) {
      where.push('f.form_type=?');
      params.push(type);
    }
    if (plate) {
      where.push('f.plate LIKE ?');
      params.push(`%${plate}%`);
    }
    if (q) {
      where.push('(f.form_no LIKE ? OR f.plate LIKE ? OR f.car_type LIKE ? OR f.garage_name LIKE ? OR f.driver_name LIKE ? OR f.work_unit LIKE ?)');
      params.push(...Array(6).fill(`%${q}%`));
    }
    return { type, q, plate, where, params };
  };

  /* ---------------------------------------------------------------- */
  /* register                                                         */
  /* ---------------------------------------------------------------- */
  r.get('/', (req, res) => {
    if (!canView(req.user)) return deny(res, 'These forms belong to the insurance claim institution.');
    const f = filters(req.query);
    const rows = all(
      `SELECT f.*, u.full_name AS creator_name FROM accident_forms f
       LEFT JOIN users u ON u.id=f.created_by
       WHERE ${f.where.join(' AND ')} ORDER BY f.id DESC LIMIT 300`,
      ...f.params
    );
    const counts = all('SELECT form_type, COUNT(*) n FROM accident_forms GROUP BY form_type');
    const countOf = (t) => Number(counts.find((c) => c.form_type === t)?.n || 0);
    const total = counts.reduce((s, c) => s + Number(c.n), 0);
    const estimateTotal = get('SELECT COALESCE(SUM(price),0) n FROM accident_forms').n;
    const insuranceTotal = get('SELECT COALESCE(SUM(insurance_paid),0) n FROM accident_forms').n;
    const body = `
    <div class="kpi-row">
      ${ui.kpi('Forms recorded', ui.num(total), `${countOf('general')} general registrations`)}
      ${ui.kpi('Recovery found', ui.num(countOf('recovery')), `${countOf('police_intake')} police garage intakes`)}
      ${ui.kpi('Estimated accident price', ui.money(estimateTotal), 'Across all price estimation forms', 'gold')}
      ${ui.kpi('Insurance money paid', ui.money(insuranceTotal), 'Police and private garage intakes', 'accent')}
    </div>
    <div class="page-tools">
      <p class="muted small">Six institution forms recorded exactly as supplied: general registration, recovery found, accident price estimation, police garage intake, out from repair and selected private garage intake.</p>
      <div class="btn-row">
        <a class="btn btn-ghost btn-sm" href="/accident-forms/export.csv${f.type || f.q || f.plate ? '?' + new URLSearchParams(Object.fromEntries(Object.entries({ type: f.type, q: f.q, plate: f.plate }).filter(([, v]) => v))) : ''}">Export CSV</a>
        ${canWrite(req.user) ? '<a class="btn btn-primary" href="/accident-forms/new">＋ Record form</a>' : ''}
      </div>
    </div>
    <section class="card">
      <div class="card-head"><h2>Institution accident forms</h2><span class="muted small">${ui.num(rows.length)} shown</span></div>
      <form method="get" action="/accident-forms" class="filter-bar">
        <select name="type"><option value="">All form types</option>${Object.entries(TYPES).map(([k, t]) => `<option value="${k}" ${f.type === k ? 'selected' : ''}>${ui.esc(t.label)}</option>`).join('')}</select>
        <input name="q" value="${ui.esc(f.q)}" placeholder="Search form no, plate, driver, garage">
        <input name="plate" value="${ui.esc(f.plate)}" placeholder="Plate number">
        <button class="btn btn-secondary">Filter</button><a class="link" href="/accident-forms">Reset</a>
      </form>
      ${rows.length ? `<table class="data"><thead><tr><th>Form</th><th>Vehicle</th><th>Detail</th><th>Date</th><th>Recorded by</th><th></th></tr></thead><tbody>
        ${rows.map((row) => `<tr>
          <td><a href="/accident-forms/${row.id}"><strong>${ui.esc(row.form_no)}</strong></a>
            <div class="tiny muted">${ui.esc(TYPES[row.form_type]?.label || row.form_type)}</div></td>
          <td>${ui.esc(row.plate)}<div class="tiny muted">${ui.esc(row.car_type || '—')}</div></td>
          <td class="tiny">${summary(row)}</td>
          <td class="tiny">${row.form_type === 'general' ? ui.dOnly(row.accident_date) : ui.dOnly(row.form_date || row.created_at)}</td>
          <td class="tiny">${ui.esc(row.creator_name || '—')}<div class="tiny muted">${ui.dOnly(row.created_at)}</div></td>
          <td><a class="link" href="/accident-forms/${row.id}">Open</a></td></tr>`).join('')}
      </tbody></table>` : ui.emptyState('No forms recorded', 'Record one of the six institution forms to start the accident file.', canWrite(req.user) ? '<a class="btn btn-primary" href="/accident-forms/new">Record form</a>' : '')}
    </section>`;
    res.send(ui.layout(req, { title: 'Institution Accident Forms', active: 'accident-forms', body, wide: true }));
  });

  /* ---------------------------------------------------------------- */
  /* chooser and form                                                 */
  /* ---------------------------------------------------------------- */
  r.get('/new', (req, res) => {
    if (!canWrite(req.user)) return deny(res, 'Only Insurance Claim Management or Garage Management staff may record these forms.');
    const type = TYPES[req.query.type] ? req.query.type : '';
    if (!type) {
      const body = `
      <div class="page-tools"><p class="muted">Choose the institution form you are recording. All six forms share one register and one reference series.</p>
        <a class="btn btn-ghost" href="/accident-forms">Back to register</a></div>
      <div class="grid-3">
        ${Object.entries(TYPES).map(([key, t]) => `<section class="card">
          <div class="card-head"><h2>${ui.esc(t.label)}</h2><span class="badge badge-${t.tone}">Form</span></div>
          <p class="muted small">${ui.esc(t.desc)}</p>
          <p class="tiny muted">${t.fields.map((k) => ui.esc(FIELD_LABELS[k])).join(' · ')}</p>
          <a class="btn btn-secondary" href="/accident-forms/new?type=${key}">Open form</a>
        </section>`).join('')}
      </div>`;
      return res.send(ui.layout(req, { title: 'Record Institution Form', active: 'accident-forms', body, wide: true }));
    }
    const body = `
    <form method="post" action="/accident-forms" class="card form-card">
      ${ui.csrfInput(req)}
      <input type="hidden" name="form_type" value="${type}">
      <div class="card-head"><h2>${ui.esc(TYPES[type].label)}</h2><a class="link" href="/accident-forms/new">Change form type</a></div>
      <p class="muted small">${ui.esc(TYPES[type].desc)}</p>
      ${renderFields(type, {})}
      <div class="form-actions"><a class="btn btn-ghost" href="/accident-forms">Cancel</a>${ui.submit('Record form')}</div>
    </form>`;
    res.send(ui.layout(req, { title: TYPES[type].label, active: 'accident-forms', body }));
  });

  r.post('/', (req, res) => {
    if (!canWrite(req.user)) return deny(res);
    const type = TYPES[req.body.form_type] ? req.body.form_type : '';
    if (!type) return notify(res, '/accident-forms/new', 'Choose the institution form type.', 'bad');
    const values = collect(type, req.body);
    const problem = validate(type, values);
    if (problem) {
      const v = { ...values };
      Object.keys(v).forEach((k) => (v[k] = v[k] === null ? '' : v[k]));
      const body = `
      <form method="post" action="/accident-forms" class="card form-card">
        ${ui.csrfInput(req)}
        <input type="hidden" name="form_type" value="${type}">
        <div class="card-head"><h2>${ui.esc(TYPES[type].label)}</h2><span class="badge badge-bad">Check the form</span></div>
        <div class="flash flash-bad">${ui.esc(problem)}</div>
        ${renderFields(type, v)}
        <div class="form-actions"><a class="btn btn-ghost" href="/accident-forms">Cancel</a>${ui.submit('Record form')}</div>
      </form>`;
      return res.status(400).send(ui.layout(req, { title: TYPES[type].label, active: 'accident-forms', body }));
    }
    const formNo = nextFormNo();
    const id = run(
      `INSERT INTO accident_forms (form_no, ${COLUMNS.join(',')}, department_id, created_by, created_at)
       VALUES (?, ${COLUMNS.map(() => '?').join(',')}, ?, ?, ?)`,
      formNo, ...COLUMNS.map((k) => values[k]), ICM.id, req.user.id, now()
    ).id;
    audit(req.user, 'recorded', 'claims', 'accident_form', id, `${formNo} · ${TYPES[type].label} · ${values.plate}`, req.ipAddress);
    notify(res, `/accident-forms/${id}`, `${TYPES[type].label} ${formNo} recorded.`);
  });

  /* ---------------------------------------------------------------- */
  /* CSV                                                              */
  /* ---------------------------------------------------------------- */
  r.get('/export.csv', (req, res) => {
    if (!canView(req.user)) return deny(res);
    const f = filters(req.query);
    const rows = all(
      `SELECT f.*, u.full_name AS creator_name FROM accident_forms f
       LEFT JOIN users u ON u.id=f.created_by
       WHERE ${f.where.join(' AND ')} ORDER BY f.id`, ...f.params
    );
    const headerList = [
      ['Form No', 'form_no'], ['Form type', 'form_type'], ['Plate number', 'plate'], ['Car type', 'car_type'],
      ['Work unit', 'work_unit'], ['Date', 'form_date'], ['Price ETB', 'price'], ['Paid driver', 'paid_driver'],
      ['Insurance paid ETB', 'insurance_paid'], ['Examined professional', 'examined_professional'],
      ['Garage name', 'garage_name'], ['Access paid ETB', 'access_paid'], ['Memeria', 'memeria'],
      ['Accident place', 'accident_place'], ['Accident date', 'accident_date'],
      ['Police station', 'police_station'], ['Driver rank', 'driver_rank'], ['Driver name', 'driver_name'],
      ['Driver phone', 'driver_phone'], ['Accident type', 'accident_type'],
      ['Other accident type', 'accident_type_other'], ['Accident by', 'accident_by'],
      ['Erroneousness', 'erroneousness'], ['Accident list', 'accident_list'],
      ['Recorded by', 'creator_name'], ['Recorded at', 'created_at'],
    ];
    const cell = (v) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[\",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const typeLabel = (v) => TYPES[v]?.label || v;
    const text = [
      headerList.map(([label]) => cell(label)).join(','),
      ...rows.map((row) =>
        headerList
          .map(([label, key]) => cell(key === 'form_type' ? typeLabel(row[key]) : row[key]))
          .join(',')
      ),
    ].join('\r\n');
    audit(req.user, 'report_exported', 'claims', 'accident_form', null, 'Accident forms CSV export', req.ipAddress);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="institution-accident-forms-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send('\uFEFF' + text);
  });

  /* ---------------------------------------------------------------- */
  /* detail and print                                                 */
  /* ---------------------------------------------------------------- */
  r.get('/:id', (req, res) => {
    if (!canView(req.user)) return deny(res, 'These forms belong to the insurance claim institution.');
    const form = load(Number(req.params.id));
    if (!form) return res.status(404).send('Form not found.');
    const spec = TYPES[form.form_type];
    if (!spec) return res.status(404).send('Form type not recognized.');
    const related = all(
      'SELECT * FROM accident_forms WHERE plate=? AND id<>? ORDER BY id DESC LIMIT 10',
      form.plate, form.id
    );
    const body = `
    <div class="detail-head">
      <div>
        <div class="eyebrow">${ui.esc(form.form_no)} · ${ui.esc(spec.label)}</div>
        <h2 class="detail-title">${ui.esc(form.plate)} <span class="muted">· ${ui.esc(form.car_type || 'Vehicle')}</span></h2>
        <div class="pills"><span class="badge badge-${spec.tone}">${ui.esc(spec.summary)}</span>
          <a class="pill-link" href="/accident-forms?plate=${encodeURIComponent(form.plate)}">Other forms for this vehicle →</a></div>
      </div>
      <div class="detail-actions">
        <a class="btn btn-secondary" href="/accident-forms/${form.id}/print">Print form</a>
        ${canModify(req.user, form) ? `<a class="btn btn-primary" href="/accident-forms/${form.id}/edit">Edit form</a>` : ''}
      </div>
    </div>
    <section class="card">
      <div class="card-head"><h2>${ui.esc(spec.label)}</h2><span class="small muted">Recorded ${ui.dt(form.created_at)} by ${ui.esc(form.creator_name || '—')}</span></div>
      <div class="kv-grid">
        ${displayFields(form.form_type, form).map((key) => `<div><span>${ui.esc(FIELD_LABELS[key])}</span><strong ${LONG_FIELDS.has(key) ? 'style="white-space:pre-wrap"' : ''}>${showValue(key, form)}</strong></div>`).join('')}
      </div>
      ${form.updated_at ? `<p class="tiny muted" style="margin-top:12px">Last updated ${ui.dt(form.updated_at)}</p>` : ''}
    </section>
    <section class="card">
      <div class="card-head"><h2>Other forms for ${ui.esc(form.plate)}</h2><span class="muted small">${related.length} related</span></div>
      ${related.length ? `<table class="data compact"><thead><tr><th>Form</th><th>Type</th><th>Detail</th><th>Date</th></tr></thead><tbody>
        ${related.map((r2) => `<tr><td><a href="/accident-forms/${r2.id}">${ui.esc(r2.form_no)}</a></td>
          <td class="tiny">${ui.esc(TYPES[r2.form_type]?.label || r2.form_type)}</td>
          <td class="tiny">${summary(r2)}</td>
          <td class="tiny">${r2.form_type === 'general' ? ui.dOnly(r2.accident_date) : ui.dOnly(r2.form_date || r2.created_at)}</td></tr>`).join('')}
      </tbody></table>` : '<p class="muted small">No other form has been recorded for this vehicle.</p>'}
    </section>`;
    res.send(ui.layout(req, { title: `Form ${form.form_no}`, active: 'accident-forms', body }));
  });

  r.get('/:id/print', (req, res) => {
    if (!canView(req.user)) return deny(res);
    const form = load(Number(req.params.id));
    if (!form) return res.status(404).send('Form not found.');
    const spec = TYPES[form.form_type];
    if (!spec) return res.status(404).send('Form type not recognized.');
    res.send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${ui.esc(form.form_no)} · ${ui.esc(spec.label)}</title>
<style>
  body { font-family: "Segoe UI", Arial, sans-serif; color: #1c2b24; margin: 0; padding: 28px; background: #f2f4f2; }
  .sheet { background: #fff; max-width: 820px; margin: 0 auto; padding: 34px 40px; border: 1px solid #d7ddd8; }
  .head { display: flex; justify-content: space-between; border-bottom: 2px solid #0b3d2e; padding-bottom: 10px; font-size: 12px; }
  .head strong { font-size: 15px; color: #0b3d2e; }
  .ref { text-align: right; }
  h1 { font-size: 18px; text-align: center; margin: 22px 0 6px; color: #0b3d2e; text-transform: uppercase; letter-spacing: .04em; }
  .type { text-align: center; font-size: 11px; color: #5b6c63; text-transform: uppercase; letter-spacing: .08em; margin-bottom: 20px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { border: 1px solid #c9d2cc; padding: 8px 10px; text-align: left; vertical-align: top; white-space: pre-wrap; }
  th { width: 34%; background: #f4f7f4; color: #33463c; font-weight: 600; }
  .sign { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: 46px; font-size: 12px; }
  .sign div { border-top: 1px solid #4c5c53; padding-top: 6px; }
  .sign span { display: block; color: #6b7a72; font-size: 10.5px; margin-top: 2px; }
  .actions { max-width: 820px; margin: 18px auto 0; display: flex; justify-content: flex-end; gap: 8px; }
  button { background: #0b6b4f; color: #fff; border: 0; padding: 9px 18px; border-radius: 6px; font-size: 13px; cursor: pointer; }
  @media print { body { background: #fff; padding: 0; } .sheet { border: 0; padding: 0; } .actions { display: none; } }
</style></head>
<body>
<div class="sheet">
  <div class="head">
    <div><strong>Ethiopia Federal Police Commission</strong><div>Integrated Logistics Management System</div><div>Insurance Claim Management</div></div>
    <div class="ref"><strong>${ui.esc(form.form_no)}</strong><div>${ui.dOnly(form.created_at)}</div></div>
  </div>
  <h1>${ui.esc(spec.label)}</h1>
  <div class="type">${ui.esc(spec.summary)}</div>
  <table><tbody>
    ${displayFields(form.form_type, form).map((key) => `<tr><th>${ui.esc(FIELD_LABELS[key])}</th><td>${showValue(key, form)}</td></tr>`).join('')}
    <tr><th>Recorded by</th><td>${ui.esc(form.creator_name || '—')}</td></tr>
  </tbody></table>
  <div class="sign">
    <div>Examined / recorded officer<span>Name, rank and signature</span></div>
    <div>Authorized officer<span>Name, rank, signature and date</span></div>
  </div>
</div>
<div class="actions"><button onclick="window.print()">Print this form</button></div>
</body></html>`);
  });

  /* ---------------------------------------------------------------- */
  /* edit                                                             */
  /* ---------------------------------------------------------------- */
  r.get('/:id/edit', (req, res) => {
    if (!canWrite(req.user)) return deny(res);
    const form = load(Number(req.params.id));
    if (!form) return res.status(404).send('Form not found.');
    const spec = TYPES[form.form_type];
    if (!spec) return res.status(404).send('Form type not recognized.');
    if (!canModify(req.user, form)) return deny(res, 'Only the officer who recorded the form or a supervisor may edit it.');
    const body = `
    <form method="post" action="/accident-forms/${form.id}" class="card form-card">
      ${ui.csrfInput(req)}
      <div class="card-head"><h2>Edit ${ui.esc(spec.label)}</h2><span class="muted small">${ui.esc(form.form_no)}</span></div>
      ${renderFields(form.form_type, form)}
      <div class="form-actions"><a class="btn btn-ghost" href="/accident-forms/${form.id}">Cancel</a>${ui.submit('Save changes')}</div>
    </form>`;
    res.send(ui.layout(req, { title: `Edit ${form.form_no}`, active: 'accident-forms', body }));
  });

  r.post('/:id', (req, res) => {
    if (!canWrite(req.user)) return deny(res);
    const form = load(Number(req.params.id));
    if (!form) return res.status(404).send('Form not found.');
    if (!canModify(req.user, form)) return deny(res, 'Only the officer who recorded the form or a supervisor may edit it.');
    const values = collect(form.form_type, req.body);
    const problem = validate(form.form_type, values);
    if (problem) return notify(res, `/accident-forms/${form.id}/edit`, problem, 'bad');
    run(
      `UPDATE accident_forms SET ${COLUMNS.map((k) => `${k}=?`).join(', ')}, updated_at=? WHERE id=?`,
      ...COLUMNS.map((k) => values[k]), now(), form.id
    );
    audit(req.user, 'updated', 'claims', 'accident_form', form.id, `${form.form_no} · ${values.plate}`, req.ipAddress);
    notify(res, `/accident-forms/${form.id}`, `${form.form_no} updated.`);
  });

  return r;
};
