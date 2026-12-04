'use strict';
/**
 * SVG diagrams used both on the /workflow page and in the generated DOCX.
 * Kept dependency-free so the same source renders in the browser and in resvg.
 */
const P = {
  ink: '#10231c',
  green: '#0b3d2e',
  green2: '#14684f',
  green3: '#e7f0eb',
  gold: '#b8912f',
  goldSoft: '#fdf3d8',
  line: '#b9c7c0',
  grey: '#5f6f68',
  white: '#ffffff',
  red: '#8a1c1c',
  blue: '#1f4e79',
  blueSoft: '#e8eff7',
};
const FONT = "'Segoe UI','Arial','Helvetica Neue',sans-serif";
const escXml = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function wrapText(text, maxChars) {
  const words = String(text || '').split(/\s+/);
  const lines = [];
  let line = '';
  words.forEach((w) => {
    if (!line) line = w;
    else if ((line + ' ' + w).length <= maxChars) line += ' ' + w;
    else {
      lines.push(line);
      line = w;
    }
  });
  if (line) lines.push(line);
  return lines;
}

function box(x, y, w, h, { title = '', sub = '', fill = P.white, stroke = P.line, titleColor = P.ink, subColor = P.grey, radius = 10, titleSize = 14, subSize = 11.5, bold = true } = {}) {
  const lines = sub ? wrapText(sub, Math.max(18, Math.floor((w - 24) / (subSize * 0.53)))) : [];
  const titleLines = wrapText(title, Math.max(14, Math.floor((w - 24) / (titleSize * 0.56))));
  const blockH = titleLines.length * (titleSize + 3) + (lines.length ? lines.length * (subSize + 3) + 3 : 0);
  let ty = y + h / 2 - blockH / 2 + titleSize;
  const out = [`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" fill="${fill}" stroke="${stroke}" stroke-width="1.4"/>`];
  titleLines.forEach((l) => {
    out.push(`<text x="${x + w / 2}" y="${ty}" text-anchor="middle" font-family="${FONT}" font-size="${titleSize}" font-weight="${bold ? 600 : 400}" fill="${titleColor}">${escXml(l)}</text>`);
    ty += titleSize + 3;
  });
  if (lines.length) {
    ty += 2;
    lines.forEach((l) => {
      out.push(`<text x="${x + w / 2}" y="${ty}" text-anchor="middle" font-family="${FONT}" font-size="${subSize}" fill="${subColor}">${escXml(l)}</text>`);
      ty += subSize + 3;
    });
  }
  return out.join('');
}

function chip(x, y, w, text, { fill = P.green3, stroke = '#cfe0d7', color = P.green, size = 10.5 } = {}) {
  return `<rect x="${x}" y="${y}" width="${w}" height="24" rx="12" fill="${fill}" stroke="${stroke}"/>
    <text x="${x + w / 2}" y="${y + 16}" text-anchor="middle" font-family="${FONT}" font-size="${size}" fill="${color}">${escXml(text)}</text>`;
}

function arrowDown(x, y1, y2, color = P.green2) {
  return `<line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke="${color}" stroke-width="2"/>
    <path d="M${x - 5} ${y2 - 7} L${x} ${y2} L${x + 5} ${y2 - 7}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round"/>`;
}
function arrowRight(x1, x2, y, color = P.green2) {
  return `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${color}" stroke-width="2"/>
    <path d="M${x2 - 7} ${y - 5} L${x2} ${y} L${x2 - 7} ${y + 5}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round"/>`;
}

function svgWrap(width, height, inner, { bg = '#ffffff' } = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="${bg}"/>
  <defs><marker id="a" markerWidth="10" markerHeight="10" refX="5" refY="5" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="${P.green2}"/></marker></defs>
  ${inner}</svg>`;
}

function heading(width, text, sub = '') {
  return `<text x="28" y="34" font-family="${FONT}" font-size="17" font-weight="700" fill="${P.green}">${escXml(text)}</text>
    ${sub ? `<text x="28" y="54" font-family="${FONT}" font-size="11" fill="${P.grey}">${escXml(sub)}</text>` : ''}`;
}

/* ------------------------------------------------------------------ */
/* 1. organizational hierarchy                                         */
/* ------------------------------------------------------------------ */
function orgDiagram() {
  const W = 940;
  const parts = [heading(W, 'Seven operational roles', 'One employee · one account · one role · access decided by the role alone')];
  const y = 96;
  const w = 430;
  const h = 78;
  parts.push(`<text x="30" y="${y - 14}" font-family="${FONT}" font-size="12" font-weight="700" fill="${P.green}">Garage section</text>`);
  parts.push(box(30, y, w, h, { title: 'Mechanical Unit', sub: 'Own mechanical work orders, completion reports and parts requests', fill: P.white, titleSize: 13, subSize: 10 }));
  parts.push(box(30, y + 96, w, h, { title: 'Body & Paint Unit', sub: 'Own body and paint work orders, completion reports and parts requests', fill: P.white, titleSize: 13, subSize: 10 }));
  parts.push(box(30, y + 192, w, h, { title: 'Upholstery Unit', sub: 'Own upholstery work orders, completion reports and parts requests', fill: P.white, titleSize: 13, subSize: 10 }));
  parts.push(box(30, y + 288, w, h, { title: 'Electrical Unit', sub: 'Own electrical work orders, completion reports and parts requests', fill: P.white, titleSize: 13, subSize: 10 }));
  parts.push(box(480, y, w, h, { title: 'Inspection & Control', sub: 'Control queue, review decision, final inspection and release approval', fill: P.green, stroke: P.green, titleColor: P.white, subColor: 'rgba(255,255,255,0.86)', titleSize: 13, subSize: 10 }));
  parts.push(box(480, y + 96, w, h, { title: 'Garage Records', sub: 'Job card register, assignment, release collection, archive, accounts, audit and backups', fill: P.white, titleSize: 13, subSize: 10 }));
  parts.push(`<text x="480" y="${y + 206}" font-family="${FONT}" font-size="12" font-weight="700" fill="${P.green}">Insurance section</text>`);
  parts.push(box(480, y + 220, w, h, { title: 'Insurance', sub: 'Claims register, assessment, verification, insurer exchange, settlement and institution forms', fill: P.goldSoft, stroke: '#e6cf94', titleColor: '#6b4f12', subColor: '#7a5f22', titleSize: 13, subSize: 10 }));
  parts.push(`<text x="30" y="${y + 414}" font-family="${FONT}" font-size="10.5" fill="${P.grey}">There is no department, main unit, unit, deputy or command layer. Each account reaches exactly the screens and tasks of its role.</text>`);
  const H = y + 440;
  return svgWrap(W, H, parts.join(''), { bg: '#ffffff' });
}

/* ------------------------------------------------------------------ */
/* 2. vertical workflow with role lane                                 */
/* ------------------------------------------------------------------ */
function flow(width, steps, { title, sub, footNote = '' }) {
  const W = width;
  const boxX = 40;
  const boxW = 590;
  const laneX = 672;
  const laneW = W - laneX - 34;
  const stepH = 78;
  const gap = 24;
  let y = 92;
  const parts = [heading(W, title, sub)];
  steps.forEach((s, i) => {
    const tone = s.tone || 'normal';
    const fill = tone === 'accent' ? P.green : tone === 'gold' ? P.goldSoft : P.white;
    const stroke = tone === 'accent' ? P.green : tone === 'gold' ? '#e6cf94' : P.line;
    const titleColor = tone === 'accent' ? P.white : P.ink;
    const subColor = tone === 'accent' ? 'rgba(255,255,255,0.85)' : P.grey;
    parts.push(box(boxX + 34, y, boxW - 34, stepH, { title: s.title, sub: s.sub, fill, stroke, titleColor, subColor, titleSize: 12.5, subSize: 10.5 }));
    parts.push(`<circle cx="${boxX + 16}" cy="${y + stepH / 2}" r="15" fill="${tone === 'accent' ? P.gold : P.green3}" stroke="${tone === 'accent' ? P.gold : '#cfe0d7'}"/>
      <text x="${boxX + 16}" y="${y + stepH / 2 + 4.5}" text-anchor="middle" font-family="${FONT}" font-size="12" font-weight="700" fill="${tone === 'accent' ? P.white : P.green}">${i + 1}</text>`);
    parts.push(chip(laneX, y + stepH / 2 - 12, laneW, s.role, { fill: tone === 'accent' ? '#eef6f1' : P.green3, color: P.green }));
    if (i < steps.length - 1) parts.push(arrowDown(boxX + 34 + (boxW - 34) / 2, y + stepH, y + stepH + gap));
    y += stepH + gap;
  });
  if (footNote) {
    parts.push(`<text x="${boxX}" y="${y + 4}" font-family="${FONT}" font-size="10.5" fill="${P.grey}">${escXml(footNote)}</text>`);
    y += 20;
  }
  const H = y + 22;
  return svgWrap(W, H, parts.join(''));
}

function garageDiagram() {
  return flow(940, [
    { title: 'Vehicle reception and job card registration', sub: 'Complaint, priority, estimated cost, owner name and phone captured', role: 'Garage Records' },
    { title: 'Work orders issued', sub: 'Mechanical · Body Repair and Painting · Upholstery · Auto Electrical', role: 'Garage Records' },
    { title: 'Repair work performed', sub: 'The unit accepts the work order and records tasks, labour hours and parts', role: 'Mechanical · Body · Upholstery · Electrical units' },
    { title: 'Submit completion report', sub: 'Work performed, parts used, hours, cost and road test recorded by the unit', role: 'Repair unit account' },
    { title: 'Inspection and Control review', sub: 'All work completed? No returns the unit for additional work in a new round; Yes continues', role: 'Inspection and Control Unit' },
    { title: 'Final inspection', sub: 'Road test, safety, repair quality and cleanliness; failure returns the units', role: 'Inspection and Control Unit' },
    { title: 'Approve vehicle release', sub: 'Release approved using the owner phone recorded at reception', role: 'Inspection and Control Unit' },
    { title: 'Send SMS notification', sub: '“Your vehicle has successfully completed the required maintenance and inspection … you may now collect your vehicle.”', role: 'SMS gateway · notification outbox' },
    { title: 'Vehicle collection', sub: 'Collected-by name recorded; maintenance history and next service date written', role: 'Garage Records' },
    { title: 'Archive complete vehicle history', sub: 'Snapshot of units, reports, inspections, parts, claim and SMS trail', role: 'Garage Records', tone: 'accent' },
  ], {
    title: 'Garage Management — repair and release workflow',
    sub: 'Repair units, Inspection and Control review, release, SMS notification, collection and archive',
    footNote: 'Return for additional work sends the unit back to repair with a new round; every decision is recorded with the user and timestamp.',
  });
}

function claimDiagram() {
  return flow(940, [
    { title: 'Accident / damage report received', sub: 'Garage forwards the damage report, repair estimate and accident evidence', role: 'Garage Records' },
    { title: 'Claim registered', sub: 'Policy number, insurer, vehicle, accident date and supporting documents captured', role: 'Insurance' },
    { title: 'Damage and repair cost assessed', sub: 'Technical assessment of damage and repair cost recorded against the claim', role: 'Insurance' },
    { title: 'Documents and policy verified', sub: 'Every supporting document verified; policy number confirmed with the insurer', role: 'Insurance' },
    { title: 'Claim approved', sub: 'The assessed amount becomes the approved payable cap; no approver levels', role: 'Insurance', tone: 'gold' },
    { title: 'Submitted to the insurer', sub: 'The claim and its documents are sent to the insurance company and recorded in the ledger', role: 'Insurance' },
    { title: 'Insurer response recorded', sub: 'Approval, partial approval or rejection captured with the insurer reference', role: 'Insurance' },
    { title: 'Settlement processed', sub: 'Settlement amount and payment reference recorded within the approved cap', role: 'Insurance' },
    { title: 'Payment reconciled and claim closed', sub: 'The settlement is reconciled and the claim closed with a full history', role: 'Insurance', tone: 'accent' },
  ], {
    title: 'Insurance Claim Management — claim lifecycle',
    sub: 'Assessment, verification, approval, insurer exchange and settlement',
    footNote: 'The insurer response can reduce the approved amount; settlement never exceeds the approved amount.',
  });
}

function exchangeDiagram() {
  const W = 1060;
  const H = 400;
  const parts = [heading(W, 'Insurance information exchange', 'Garage, Insurance and the insurer — one claim record, full traceability')];
  const y = 112;
  const h = 100;
  parts.push(box(30, y, 175, h, { title: 'Garage Records', sub: 'Damage report · repair estimate · evidence', fill: P.white, titleSize: 13, subSize: 10 }));
  parts.push(box(305, y, 220, h, { title: 'Insurance', sub: 'Claim register · assessment · verification · settlement', fill: P.green, stroke: P.green, titleColor: P.white, subColor: 'rgba(255,255,255,0.86)', titleSize: 13, subSize: 10 }));
  parts.push(box(610, y, 215, h, { title: 'Claim exchange ledger', sub: 'Submission · document exchange · response', fill: P.white, titleSize: 13, subSize: 10 }));
  parts.push(box(910, y, 110, h, { title: 'Insurer', sub: 'Response and settlement', fill: P.blueSoft, stroke: '#b9cde3', titleColor: P.blue, titleSize: 13, subSize: 9.5 }));
  parts.push(arrowRight(205, 305, y + 50));
  parts.push(arrowRight(525, 610, y + 50));
  parts.push(arrowRight(825, 910, y + 50));
  parts.push(`<text x="255" y="${y + 12}" text-anchor="middle" font-family="${FONT}" font-size="9.5" fill="${P.grey}">damage report</text>`);
  parts.push(`<text x="567" y="${y + 12}" text-anchor="middle" font-family="${FONT}" font-size="9.5" fill="${P.grey}">claim + docs</text>`);
  parts.push(`<text x="867" y="${y + 12}" text-anchor="middle" font-family="${FONT}" font-size="9.5" fill="${P.grey}">submit</text>`);
  parts.push(`<path d="M910 ${y + 86} L825 ${y + 86}" stroke="${P.blue}" stroke-width="2" marker-end="url(#a)"/>`);
  parts.push(`<text x="867" y="${y + 104}" text-anchor="middle" font-family="${FONT}" font-size="9.5" fill="${P.blue}">response</text>`);
  parts.push(box(305, y + 168, 360, 64, { title: 'Settlement and reconciliation', sub: 'Settlement amount, payment reference and reconciliation in one record', fill: P.goldSoft, stroke: '#e6cf94', titleColor: '#6b4f12', subColor: '#7a5f22', titleSize: 13, subSize: 10 }));
  parts.push(arrowDown(415, y + h, y + 168));
  parts.push(`<text x="430" y="${y + 140}" font-family="${FONT}" font-size="9.5" fill="${P.grey}">payable amount within the approved cap</text>`);
  return svgWrap(W, H, parts.join(''));
}

module.exports = { orgDiagram, garageDiagram, claimDiagram, exchangeDiagram, P, FONT };
