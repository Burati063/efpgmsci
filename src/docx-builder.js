'use strict';
/**
 * Generates the formal Word documents:
 *   - buildWorkflowDocx()     workflow, roles, screens and the credential table
 *   - buildCredentialsDocx()  standalone demo credential sheet
 *
 * The system has seven flat roles, so the documents describe roles and screens
 * rather than a departmental hierarchy.
 */
const {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType,
  HeadingLevel, ImageRun, BorderStyle, ShadingType, Footer, Header, PageNumber, VerticalAlign, PageBreak,
} = require('docx');
const { Resvg } = require('@resvg/resvg-js');
const { settings } = require('./workflow');
const { roleLabel, ROLES } = require('./auth');
const { credentials, PASSWORD } = require('./seed');
const { orgDiagram, garageDiagram, claimDiagram, exchangeDiagram } = require('./diagrams');

const GREEN = '0B3D2E';
const GREEN2 = '14684F';
const GOLD = 'B8912F';
const GREY = '5F6F68';
const BORDER = 'C9D5CF';
const CONTENT_WIDTH = 9026; // twips for A4 with 1" margins

const FONT = 'Calibri';
const cellMargin = { top: 60, bottom: 60, left: 90, right: 90 };
const thin = { style: BorderStyle.SINGLE, size: 4, color: BORDER };

function p(text, { bold = false, size = 21, color = '1F2A25', align = AlignmentType.LEFT, spacing = 60, italics = false, breakBefore = false } = {}) {
  return new Paragraph({
    alignment: align,
    spacing: { after: spacing, line: 276 },
    pageBreakBefore: breakBefore,
    children: [new TextRun({ text, bold, italics, size, color, font: FONT })],
  });
}
function bullets(items, { size = 20 } = {}) {
  return items.map(
    (t) =>
      new Paragraph({
        bullet: { level: 0 },
        spacing: { after: 60, line: 264 },
        children: [new TextRun({ text: t, size, font: FONT, color: '1F2A25' })],
      })
  );
}
function h1(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_1,
    spacing: { before: 320, after: 140 },
    children: [new TextRun({ text, bold: true, size: 30, color: GREEN, font: FONT })],
  });
}
function h2(text) {
  return new Paragraph({
    heading: HeadingLevel.HEADING_2,
    spacing: { before: 240, after: 100 },
    children: [new TextRun({ text, bold: true, size: 23, color: GREEN2, font: FONT })],
  });
}
function caption(text) {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 40, after: 160 },
    children: [new TextRun({ text, italics: true, size: 18, color: GREY, font: FONT })],
  });
}

function cell(text, { header = false, width = 25, align = AlignmentType.LEFT, bold = false, fill = '', size = 18 } = {}) {
  const lines = Array.isArray(text) ? text : [text];
  return new TableCell({
    width: { size: width, type: WidthType.PERCENTAGE },
    shading: header ? { type: ShadingType.CLEAR, fill: GREEN } : fill ? { type: ShadingType.CLEAR, fill } : undefined,
    margins: cellMargin,
    verticalAlign: VerticalAlign.CENTER,
    children: lines.map(
      (line) =>
        new Paragraph({
          alignment: align,
          spacing: { after: 0, line: 240 },
          children: [
            new TextRun({ text: String(line === null || line === undefined ? '' : line), bold: header || bold, size, font: FONT, color: header ? 'FFFFFF' : '1F2A25' }),
          ],
        })
    ),
  });
}

function table(headers, rows, widths, { font = 18, align = [] } = {}) {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: { top: thin, bottom: thin, left: thin, right: thin, insideHorizontal: thin, insideVertical: thin },
    rows: [
      new TableRow({
        tableHeader: true,
        children: headers.map((h, i) => cell(h, { header: true, width: widths[i], size: font })),
      }),
      ...rows.map(
        (row) =>
          new TableRow({
            children: row.map((v, i) =>
              cell(v, { width: widths[i], align: align[i] || AlignmentType.LEFT, size: font, fill: i === 0 ? 'F7FAF8' : '' })
            ),
          })
      ),
    ],
  });
}

function diagram(svg, width = 560) {
  const m = /<svg[^>]*width="(\d+(?:\.\d+)?)"[^>]*height="(\d+(?:\.\d+)?)"/.exec(svg);
  const w = m ? Number(m[1]) : 940;
  const hh = m ? Number(m[2]) : 600;
  const height = Math.round((width * hh) / w);
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: Math.min(2000, Math.round(width * 3)) } }).render().asPng();
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 100, after: 60 },
    children: [new ImageRun({ type: 'png', data: png, transformation: { width, height } })],
  });
}

const ROLE_SCOPE = {
  mechanical: 'Its own mechanical work orders, completion reports and parts requests',
  body_paint: 'Its own body and paint work orders, completion reports and parts requests',
  upholstery: 'Its own upholstery work orders, completion reports and parts requests',
  electrical: 'Its own electrical work orders, completion reports and parts requests',
  inspection_control: 'Vehicle reception with the entry checklist, control queue, completion-report review, final inspection, release approval and vehicle history',
  garage_records: 'Job card register, vehicle reception, assignment, parts issuing, collection, archive, vehicle history, accounts, audit and backups',
  insurance_officer: 'Claims register, documents, assessment, verification, insurer exchange, settlement, insurer registry and institution forms',
};

const screens = [
  ['Dashboard', '/', 'Every role, shaped to the account'],
  ['My Work Orders', '/garage/unit', 'Four repair units (own work only)'],
  ['Job Cards', '/garage', 'Inspection & Control, Garage Records'],
  ['New Job Card', '/garage/new', 'Garage Records, Inspection & Control'],
  ['Inspection & Control', '/garage/flow', 'Inspection & Control, Garage Records'],
  ['Parts Requests', '/garage/parts', 'Repair units, Garage Records'],
  ['Vehicle History', '/garage/history', 'Inspection & Control, Garage Records'],
  ['Claims Register', '/claims', 'Insurance'],
  ['Register Claim', '/claims/new', 'Insurance'],
  ['Claim detail', '/claims/:id', 'Insurance'],
  ['Insurance Companies', '/insurers', 'Insurance'],
  ['Accident Forms', '/accident-forms', 'Insurance (record and view), Garage Records (record and view), Inspection & Control (view)'],
  ['User Accounts', '/admin/users', 'Garage Records'],
  ['Audit Log', '/admin/audit', 'Garage Records'],
  ['Backups', '/admin/backups', 'Garage Records'],
  ['Credential DOCX', '/credentials.docx', 'Garage Records'],
];

function standardSection(children) {
  return {
    properties: {
      page: {
        size: { width: 11906, height: 16838 },
        margin: { top: 1000, right: 1000, bottom: 1000, left: 1000 },
      },
    },
    headers: {
      default: new Header({
        children: [
          new Paragraph({
            alignment: AlignmentType.RIGHT,
            border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: BORDER, space: 4 } },
            children: [
              new TextRun({ text: 'Ethiopia Federal Police Commission · Garage & Insurance Management System', size: 15, color: GREY, font: FONT }),
            ],
          }),
        ],
      }),
    },
    footers: {
      default: new Footer({
        children: [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({ text: 'Restricted · Internal use · Page ', size: 15, color: GREY, font: FONT }),
              new TextRun({ children: [PageNumber.CURRENT], size: 15, color: GREY, font: FONT }),
              new TextRun({ text: ' of ', size: 15, color: GREY, font: FONT }),
              new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 15, color: GREY, font: FONT }),
            ],
          }),
        ],
      }),
    },
    children,
  };
}

/* ------------------------------------------------------------------ */
/* workflow, roles and access document                                 */
/* ------------------------------------------------------------------ */
function buildWorkflowDocx() {
  const s = settings();
  const dateText = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' });
  const creds = credentials();
  const children = [];

  /* cover */
  children.push(
    new Paragraph({ spacing: { before: 1600, after: 0 }, children: [] }),
    p('ETHIOPIA FEDERAL POLICE COMMISSION', { bold: true, size: 24, color: GREEN2, align: AlignmentType.CENTER, spacing: 40 }),
    p('Garage & Insurance Management System', { size: 20, color: GREY, align: AlignmentType.CENTER, spacing: 400 }),
    p('Garage Management &', { bold: true, size: 52, color: GREEN, align: AlignmentType.CENTER, spacing: 0 }),
    p('Insurance Claim Management', { bold: true, size: 52, color: GREEN, align: AlignmentType.CENTER, spacing: 200 }),
    p('Workflow, Roles and Access Guide', { bold: true, size: 28, color: GOLD, align: AlignmentType.CENTER, spacing: 700 }),
    p('How a vehicle moves from reception through repair, inspection, release, collection and archive — and how an insurance claim moves from registration to settlement and closure. Who acts at each step, and how every action is audited.', {
      size: 21,
      color: GREY,
      align: AlignmentType.CENTER,
      spacing: 600,
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 200, after: 140 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: GOLD, space: 8 } },
      children: [],
    }),
    p(`Generated from the live system registry on ${dateText}`, { size: 19, color: GREEN2, align: AlignmentType.CENTER, spacing: 60 }),
    p('Restricted · Internal use · Authorized personnel only', { bold: true, size: 18, color: '8A1C1C', align: AlignmentType.CENTER, spacing: 0 }),
    new Paragraph({ children: [new PageBreak()] })
  );

  /* document control */
  children.push(
    h1('Document control'),
    table(
      ['Item', 'Detail'],
      [
        ['System', `${s.org_name || 'Ethiopia Federal Police Commission'} — Garage & Insurance Management`],
        ['Document', 'Workflow, roles and access guide'],
        ['Modules covered', 'Garage Management, Insurance Claim Management and the insurer exchange'],
        ['Generated', `${dateText} from the live database`],
        ['Classification', 'Restricted — official use only'],
        ['Owner', 'Garage Records'],
        ['Review cycle', 'On every workflow, role or interface change'],
      ],
      [26, 74],
      { font: 19 }
    ),
    p(''),
    h2('How to read this document'),
    ...bullets([
      'Section 2 lists the seven roles and the screens each role reaches.',
      'Section 3 describes the garage repair chain from reception to archive.',
      'Section 4 describes the insurance claim lifecycle.',
      'Section 5 describes the insurer registry and the claim exchange ledger.',
      'Section 6 lists the six institution accident forms.',
      'Section 7 maps every screen to the roles that use it.',
      'Section 8 contains the demo credential table.',
      'Section 9 lists the control points enforced by the system.',
    ])
  );

  /* purpose */
  children.push(
    h1('1. Purpose and scope'),
    p('This system is a single, integrated operational platform for the Ethiopia Federal Police Commission garage and its insurance claim work. A vehicle received by the garage is repaired through four specialist units, inspected and controlled by an independent control point, released with an automatic SMS notification to the owner, collected and finally archived with its complete history.'),
    p('Where a repair results from an accident, the garage forwards the damage report and estimate to the Insurance account, which registers the claim, verifies the policy and documents, assesses the repair cost, exchanges the claim with the insurer and settles and reconciles the payment.'),
    h2('Design rules applied throughout'),
    ...bullets([
      'One employee has one account and one role.',
      'The role alone decides every screen, queue and task the account can reach.',
      'A repair unit sees only its own work orders and completion reports.',
      'Every important action is written to the central audit log with the acting user and timestamp.',
      'The owner phone number captured at reception is the number used for the release notification.',
    ])
  );

  /* roles */
  children.push(
    h1('2. Roles and access'),
    p('There is no department, main unit, unit, deputy or command layer. Access is flat: each of the seven roles is a single operational position, and no account can act outside its own role.'),
    diagram(orgDiagram(), 610),
    caption('Figure 1 — The seven operational roles'),
    table(
      ['Role', 'Screens and tasks'],
      Object.keys(ROLES).map((key) => [roleLabel(key), ROLE_SCOPE[key] || '']),
      [26, 74],
      { font: 17 }
    ),
    p(''),
    p('Garage Records is also the accounts office: it creates and suspends the other accounts, issues temporary passwords, reads the audit log and manages database backups. The Insurance account never opens garage screens, and garage accounts never open the claims register, the insurer registry or the institution forms.', { size: 19 })
  );

  /* garage */
  children.push(
    new Paragraph({ children: [new PageBreak()] }),
    h1('3. Garage Management'),
    p('Garage Records receives the vehicle. The Inspection and Control role is the independent control point for every repair. The four repair units each own one work order per vehicle.'),
    h2('3.1 Workflow'),
    diagram(garageDiagram(), 615),
    caption('Figure 2 — Garage repair and release workflow'),
    h2('3.2 Step-by-step'),
    ...bullets([
      'Garage Records registers the job card with the plate, make/model, complaint, priority, estimated cost, owner name and owner phone number. A job number (JC-YYYY-NNNN) is issued automatically.',
      'The job card is authorised by role: Garage Records releases it and all four repair unit work orders are opened.',
      'Garage Records assigns the workshop and technician and starts the repair work.',
      'Each repair unit accepts its own work order from My Work Orders, performs the repair and submits a completion report with the work performed, parts used, labour hours, cost and road test.',
      'Inspection and Control reviews every completion report. “All work completed” forwards the vehicle to the final inspection; “Return for additional work” reopens the reported units in a new round.',
      'The final inspection checks road test, safety, repair quality and cleanliness. A failure returns every unit for additional work; a pass completes the repair.',
      'Inspection and Control approves the vehicle release.',
      'The system sends the owner the SMS notification and records every attempt in the notification outbox: “Your vehicle has successfully completed the required maintenance and inspection at the Ethiopian Federal Police Garage. You may now collect your vehicle.”',
      'Garage Records records who collected the vehicle; the maintenance history and next service date are written and the fleet vehicle becomes available again.',
      'Garage Records archives the complete vehicle history snapshot, which stays searchable by plate under Vehicle History.',
      'If the repair was caused by an accident, Garage Records records the damage report and forwards it to Insurance, which creates the linked claim.',
    ]),
    h2('3.3 Record states'),
    table(
      ['State', 'Meaning'],
      [
        ['registered', 'Vehicle received; work orders not yet issued'],
        ['assigned', 'Workshop assigned; repair units may accept their work orders'],
        ['in_progress', 'Repair work performed or reworked after a return'],
        ['awaiting_review', 'Completion reports submitted to Inspection and Control'],
        ['awaiting_qc', 'All completion reports accepted; awaiting the final inspection'],
        ['completed', 'Final inspection passed; awaiting release approval'],
        ['released', 'Release approved and the owner notified by SMS; awaiting collection'],
        ['collected', 'Vehicle collected; maintenance history and fleet availability updated'],
        ['archived', 'Complete vehicle history archived'],
        ['cancelled', 'Job card withdrawn by Garage Records'],
      ],
      [24, 76],
      { font: 17 }
    ),
    h2('3.4 Unit work order states'),
    table(
      ['State', 'Meaning'],
      [
        ['pending', 'Work order issued; awaiting acceptance by the unit'],
        ['in_progress', 'Unit accepted the work order and is performing the repair'],
        ['completion_submitted', 'Unit submitted its completion report to Inspection and Control'],
        ['approved', 'Completion report accepted at the control review'],
        ['returned', 'Returned for additional work; the round is incremented'],
      ],
      [24, 76],
      { font: 17 }
    )
  );

  /* claims */
  children.push(
    new Paragraph({ children: [new PageBreak()] }),
    h1('4. Insurance Claim Management'),
    p('The Insurance account owns the claim record from registration through assessment, verification, insurer submission, settlement and closure.'),
    h2('4.1 Workflow'),
    diagram(claimDiagram(), 615),
    caption('Figure 3 — Insurance claim lifecycle'),
    h2('4.2 Step-by-step'),
    ...bullets([
      'The claim is registered from the garage hand-off or directly, with the policy number, insurer, vehicle, accident date, location and claimed amount. A claim number (CLM-YYYY-NNNN) is issued automatically.',
      'Supporting documents are attached and each one is verified individually. Policy verification only becomes available when every document is verified.',
      'The damage summary and repair cost are assessed; the assessed amount becomes the approved payable cap.',
      'The claim is approved by the Insurance role and submitted to the insurer; the outbound exchange is written to the ledger.',
      'The insurer response (approved in full, partially approved or rejected) is recorded with the insurer reference and payable amount.',
      'Settlement is processed within the approved amount, then reconciled; the claim is closed.',
    ]),
    h2('4.3 Record states'),
    table(
      ['State', 'Meaning'],
      [
        ['registered', 'Claim created, awaiting assessment and documents'],
        ['assessed', 'Damage and repair cost assessed'],
        ['verified', 'Every document and the policy verified'],
        ['approved', 'Approved for submission to the insurer'],
        ['submitted', 'Sent to the insurer and recorded in the exchange ledger'],
        ['insurer_response', 'Insurer response recorded, awaiting settlement'],
        ['settled', 'Settlement processed and awaiting reconciliation'],
        ['closed', 'Payment reconciled and the claim closed'],
        ['rejected', 'Rejected by the insurer or by the Insurance account'],
      ],
      [24, 76],
      { font: 17 }
    ),
    h2('4.4 Guarantees enforced by the system'),
    ...bullets([
      'Policy verification is refused until every attached document is verified.',
      'The payable amount recorded from the insurer cannot exceed the approved amount.',
      'A settlement requires a recorded insurer response.',
      'A settlement cannot exceed the approved amount and cannot be recorded twice.',
      'Every step writes to the claim history and the central audit log.',
    ])
  );

  /* insurer registry */
  children.push(
    h1('5. Insurer registry and claim exchange'),
    p('The Insurance account maintains the insurer registry and performs the exchange with the insurance company. Every submission and every response is written to the claim exchange ledger with the officer, reference and timestamp.'),
    diagram(exchangeDiagram(), 620),
    caption('Figure 4 — Insurance information exchange'),
    h2('5.1 Registry rules'),
    ...bullets([
      'Only active insurers can be selected when a claim is registered or forwarded from the garage.',
      'A suspended insurer keeps its history but can no longer receive new claims.',
      'Registering or suspending an insurer is written to the audit log.',
    ])
  );

  /* forms */
  children.push(
    new Paragraph({ children: [new PageBreak()] }),
    h1('6. Institution accident forms'),
    p('The six forms supplied by the insurance claim institution are recorded in one register with a single reference series (AF-YYYY-NNNN). Each record shows every related form for the same plate and prints as an official A4 form with signature lines.'),
    table(
      ['Form', 'Fields recorded'],
      [
        ['General registration form', 'Memeria (directorate), plate, car type, accident place and date, police station, driver rank and name, driver phone, accident type, accident by rank level, erroneousness, accident list'],
        ['Recovery found', 'Plate, car type, work unit'],
        ['Accident price estimation', 'Plate, car type, date, price, paid driver, work unit'],
        ['Police garage intake', 'Plate, car type, date, insurance paid money, examined professional'],
        ['Out from repair', 'Plate, car type, garage name, date, access paid'],
        ['Selected private garage intake', 'Plate, car type, date, insurance paid money, garage name'],
      ],
      [30, 70],
      { font: 17 }
    ),
    p(''),
    p('Insurance and Garage Records may record and correct these forms; Inspection and Control has read access. The register exports to CSV.', { size: 19 })
  );

  /* screens */
  children.push(
    h1('7. Screens and roles'),
    table(['Screen', 'Path', 'Roles'], screens, [26, 22, 52], { font: 17 })
  );

  /* credentials */
  children.push(
    new Paragraph({ children: [new PageBreak()] }),
    h1('8. Demo credentials'),
    p(`The system is seeded with seven accounts, one per role. The initial password for every account is ${PASSWORD}.`, { bold: true, size: 19, color: '8A1C1C' }),
    p('The demo accounts are created without the forced password change so the workflow can be demonstrated. Change every password before operational use.'),
    table(
      ['#', 'Username', 'Password', 'Role', 'Name and position', 'Section'],
      creds.map((c, i) => [
        String(i + 1),
        c.username,
        c.password,
        roleLabel(c.role),
        `${c.full_name}\n${c.position || ''}`,
        c.section,
      ]),
      [4, 18, 12, 18, 30, 18],
      { font: 15 }
    )
  );

  /* controls */
  children.push(
    h1('9. Control points'),
    table(
      ['Control', 'How the system enforces it'],
      [
        ['Identity', 'One employee, one account; usernames are unique'],
        ['Role access', 'Every screen checks the signed-in role; cross-role requests return 403'],
        ['Repair unit isolation', 'My Work Orders queries only the work orders of the account unit'],
        ['Repair workflow gates', 'No final inspection before every unit report is accepted; no release without a passed final inspection; no collection before release; no archive before collection'],
        ['Insurance gates', 'No policy verification before every document is verified; no settlement before an insurer response; payable and settlement amounts capped at the approved amount'],
        ['Insurer registry', 'Only active insurers can be selected for a new claim; suspension is audited'],
        ['SMS notification', 'The owner phone captured at reception is used; every attempt is stored in the outbox and can be retried'],
        ['Traceability', 'Claim history, approval rows and the central audit log'],
        ['Account security', 'Five failed sign-ins lock the account for 15 minutes; a password reset invalidates every session'],
        ['Recoverability', 'SQLite backups with VACUUM INTO, manual restore and a pre-restore safety backup'],
      ],
      [26, 74],
      { font: 17 }
    ),
    p(''),
    p('End of document', { italics: true, size: 18, color: GREY, align: AlignmentType.CENTER, spacing: 200 })
  );

  const doc = new Document({
    creator: 'EPF Garage & Insurance Management System',
    title: 'Garage Management & Insurance Claim Management — Workflow, Roles and Access',
    description: 'Generated workflow document',
    styles: { default: { document: { run: { font: FONT, size: 21 } } } },
    sections: [standardSection(children)],
  });

  return Packer.toBuffer(doc);
}

/* ------------------------------------------------------------------ */
/* standalone credential sheet                                         */
/* ------------------------------------------------------------------ */
function buildCredentialsDocx() {
  const creds = credentials();
  const dateText = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' });
  const roleRows = Object.keys(ROLES).map((key) => [
    roleLabel(key),
    String(creds.filter((c) => c.role === key).length),
    ROLE_SCOPE[key] || '',
  ]);

  const children = [
    new Paragraph({ spacing: { before: 500, after: 0 }, children: [] }),
    p('ETHIOPIA FEDERAL POLICE COMMISSION', { bold: true, size: 24, color: GREEN2, align: AlignmentType.CENTER, spacing: 40 }),
    p('Garage & Insurance Management System', { size: 20, color: GREY, align: AlignmentType.CENTER, spacing: 300 }),
    p('Demo Account Credentials', { bold: true, size: 46, color: GREEN, align: AlignmentType.CENTER, spacing: 100 }),
    p('Garage Management & Insurance Claim Management', { bold: true, size: 24, color: GOLD, align: AlignmentType.CENTER, spacing: 300 }),
    p(`Generated from the live system registry on ${dateText}`, { size: 19, color: GREEN2, align: AlignmentType.CENTER, spacing: 60 }),
    p('Restricted · Internal use · Authorized personnel only', { bold: true, size: 18, color: '8A1C1C', align: AlignmentType.CENTER, spacing: 400 }),
    p(
      `This sheet lists all ${creds.length} seeded accounts, one per role. Sign in at /login on the running system with the username and password below. Every account uses the same initial password: ${PASSWORD}.`,
      { size: 20 }
    ),
    p('Change every password before operational use and keep this file with Garage Records.', {
      bold: true,
      size: 19,
      color: '8A1C1C',
    }),
    h1('Accounts'),
    table(
      ['#', 'Username', 'Password', 'Role', 'Name and position', 'Section'],
      creds.map((c, i) => [
        String(i + 1),
        c.username,
        c.password,
        roleLabel(c.role),
        `${c.full_name}\n${c.position || ''}`,
        c.section,
      ]),
      [4, 18, 12, 18, 30, 18],
      { font: 15 }
    ),
    h1('Roles on this system'),
    table(
      ['Role', 'Accounts', 'Access scope'],
      roleRows,
      [26, 10, 64],
      { font: 17, align: [AlignmentType.LEFT, AlignmentType.CENTER, AlignmentType.LEFT] }
    ),
    h2('Signing in'),
    ...bullets([
      'Open the system URL and sign in with the username and password above.',
      'The EN / አማ switch on the sign-in screen selects the interface language; the choice follows the browser.',
      'Change the initial password from My Profile after the first sign-in.',
      'Five failed attempts lock the account for 15 minutes; Garage Records then issues a temporary password.',
    ]),
  ];

  const doc = new Document({
    creator: 'Ethiopia Federal Police Commission · Garage & Insurance Management System',
    title: 'Demo Account Credentials',
    description: 'Seeded account credentials for Garage Management and Insurance Claim Management',
    styles: {
      default: {
        document: { run: { font: FONT, size: 20, color: '1F2A25' } },
      },
    },
    sections: [standardSection(children)],
  });

  return Packer.toBuffer(doc);
}

module.exports = { buildWorkflowDocx, buildCredentialsDocx, CONTENT_WIDTH };
