# Ethiopia Federal Police Commission — Garage & Insurance Management System

An integrated web application for the Commission garage and its insurance claim work: **Garage Management** (vehicle reception, repair units, inspection and control, release, SMS notification, collection, archive) and **Insurance Claim Management** (claims, documents, assessment, insurer exchange, settlement, institution accident forms).

Built with Node.js + Express + SQLite (`node:sqlite`, no native modules). Server-rendered pages, no frontend build step.

## Quick start

```bash
npm install
npm start                 # http://localhost:3000
```

Requirements: **Node.js 22.5+** (uses the built-in `node:sqlite` module) and npm.

On first start the database is created at `data/police-logistics.db` and seeded with the seven role accounts, workshops, fleet vehicles, spare parts, insurers and the institution form reference series.

### Other commands

```bash
npm run docx                # regenerate docs/EPF-Garage-Insurance-Workflow.docx
npm run docx:credentials    # regenerate docs/EPF-Garage-Credentials.docx
npm test                    # end-to-end workflow test on a throw-away database
npm run dev                 # restart on file change
```

## Interface and language

The sign-in screen is a centred card with the Federal Police emblem, the system title, the supplied photograph as a blue-toned background, and a show/hide control on the password field.

The whole application uses the Federal Police blue palette. Every page is available in **English** and **አማርኛ**: use the **EN / አማ** switch on the sign-in screen or in the top bar. The choice is stored in the `epf_lang` cookie, so it follows the browser between pages and sessions. Interface text is translated from `src/i18n-am.json`; record values are shown exactly as entered.

## Roles and demo accounts

Access is flat: one account per role, and the role alone decides the screens, queues and tasks the account can reach. All seeded accounts use the password **`Police@2026`**.

| Username | Role | Position |
|---|---|---|
| `garage.mechanical` | Mechanical Unit | Tech. Yohannes Kebede |
| `garage.body` | Body & Paint Unit | Insp. Tsegaye Bekele |
| `garage.upholstery` | Upholstery Unit | Officer Selamawit Girma |
| `garage.electrical` | Electrical Unit | Tech. Getnet Ayele |
| `garage.inspection` | Inspection & Control | Insp. Rahel Mulugeta |
| `garage.records` | Garage Records | Officer Kalkidan Fikru |
| `insurance.officer` | Insurance | W/ro Hana Bekele |

- **Repair units** see only their own work orders, completion reports and parts requests (`/garage/unit`).
- **Inspection & Control** receives the vehicle with the car entry checklist (`/garage/new`), owns the control queue (`/garage/flow`), the review decision, the final inspection, the release approval and vehicle history.
- **Garage Records** registers job cards, assigns workshops, issues parts, records collection and archive, searches vehicle history, and is also the accounts office: user accounts, audit log and backups.
- **Insurance** owns the claims register, the insurer registry and the institution accident forms.

Change every password before operational use.

## What is implemented

### Garage Management
- Job card registration with automatic numbering (`JC-YYYY-NNNN`), vehicle linkage, priority, estimated cost, owner name and owner phone.
- Work orders opened for the four repair units: Mechanical, Body & Paint, Upholstery, Electrical.
- Each unit accepts its own work order and submits a completion report (work performed, parts used, labour hours, cost, road test).
- **Inspection and Control review** — accept all work for the final inspection, or return the reported units for additional work in a new round.
- **Final inspection** — pass completes the repair; fail returns every unit for additional work.
- **Approve vehicle release** — sends the owner the SMS notification and records every attempt in the outbox with retry.
- **Collection** — writes the maintenance history and next service date and restores fleet availability.
- **Archive** — stores a complete snapshot (units, reports, inspections, parts, claim, SMS) that stays searchable by plate under **Vehicle History**.
- Parts requests from the catalog, store issuing with stock decrement and insufficient-stock protection.
- Damage report capture and one-click forwarding to the Insurance account, creating the linked claim.

### Insurance Claim Management
- Claim registration from the garage hand-off or directly, with policy and insurer linkage (`CLM-YYYY-NNNN`).
- Supporting documents with individual verification; policy verification only after every document is verified.
- Damage assessment and repair cost, which becomes the approved payable cap.
- Insurer submission and response (approved in full, partially approved, rejected), recorded in the claim exchange ledger.
- Settlement within the approved amount, then reconciliation and closure.
- Claim history and audit trail for every step.

### Insurer registry
- Insurance companies with contact person, phone, email and policy prefix.
- Per-insurer claim, open-claim and settled-value totals.
- Suspension, so a company keeps its history but can no longer receive new claims.

### Institution accident forms
- The six supplied forms in one register with a single reference series (`AF-YYYY-NNNN`): general registration, recovery found, accident price estimation, police garage intake, out from repair, selected private garage intake.
- Each record links the other forms for the same plate, prints as an official A4 form with signature lines, and exports to CSV.
- Insurance and Garage Records may record and correct forms; Inspection & Control has read access.

### Cross-cutting
- **RBAC:** every route checks the signed-in role; cross-role write and read attempts return 403.
- **Audit:** every meaningful action records user, module, entity, detail, IP and timestamp.
- **Accounts:** one employee, one account; failed sign-ins lock after 5 attempts for 15 minutes; password reset issues a temporary password, invalidates sessions and optionally emails it through Resend (`RESEND_API_KEY`, `MAIL_FROM`).
- **Backups:** SQLite `VACUUM INTO`; restore replaces live data after a pre-restore safety backup and ends all sessions.
- **Language:** English and Amharic across every page, including the generated documents.

## Generated Word documents

`docs/EPF-Garage-Insurance-Workflow.docx` (generated locally with `npm run docx`) contains:

1. Document control
2. Purpose and scope
3. The seven roles and the screens each role reaches — rendered role diagram
4. Garage workflow — rendered diagram, steps, record states, unit work order states
5. Insurance claim lifecycle — rendered diagram, steps, states, guarantees
6. Insurer registry and claim exchange — rendered exchange diagram
7. The six institution accident forms
8. Screen map
9. Demo credential table
10. Control points

Diagrams are drawn as SVG and embedded as PNG images at print resolution.

`docs/EPF-Garage-Credentials.docx` is a standalone credential sheet — username, password, role, position and section, plus the access scope of each role. Generate it with `npm run docx:credentials`.

## Project layout

```
server.js                  Express app, cookies, CSRF, session middleware, mounts
src/db.js                  Schema, settings, organization/reference seed
src/auth.js                Password hashing, sessions, roles, permissions
src/workflow.js            Audit log, numbering, claim history
src/flow.js                Repair unit work orders, control review, release, collection, archive
src/sms.js                 SMS provider integration and notification outbox
src/ui.js                  Layout, navigation, badges, tables, forms
src/i18n.js                English/Amharic rendering, language selection, HTML translation
src/i18n-am.json           Amharic dictionary for every interface label
src/seed.js                Seven role accounts and demo credentials
src/diagrams.js            SVG workflow diagrams (web + DOCX)
src/docx-builder.js        Word document generator
src/routes/core.js         Sign-in, dashboards, profile
src/routes/garage.js       Garage Management
src/routes/claims.js       Insurance Claim Management
src/routes/insurance.js    Insurer registry
src/routes/forms.js        Institution accident forms register
src/routes/admin.js        Users, audit, backups, generated documents
public/styles.css          Application styling (Federal Police blue theme)
public/assets/             Logo and sign-in background image
scripts/generate-docx.js   CLI document generation
scripts/generate-credentials.js  CLI credential sheet generation
scripts/smoke.js           End-to-end workflow test
```

## Notes and limitations

- This is a single-node SQLite deployment intended for a department-level server; the schema and services are separated so the data layer can be swapped for a networked database.
- Email delivery is optional and only active when `RESEND_API_KEY` is set.
- SMS delivery uses Africa's Talking by default (`SMS_API_KEY`, `SMS_USERNAME`, `SMS_SENDER_ID`), Twilio (`SMS_PROVIDER=twilio`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`) or a JSON gateway (`SMS_PROVIDER=gateway`, `SMS_GATEWAY_URL`, `SMS_API_KEY`). Without a provider the release still completes and the message stays in the outbox as queued so it can be retried from the job card.
- The demo accounts ship without the forced password change so the workflow can be demonstrated; production accounts are created with a forced change.
