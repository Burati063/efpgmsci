'use strict';
/**
 * Generates the workflow DOCX without starting the web server.
 *   node scripts/generate-docx.js
 * Output: docs/EPF-Garage-Insurance-Workflow.docx
 */
const fs = require('fs');
const path = require('path');
const { seedOrg, seedReference } = require('../src/db');
const { seedUsers } = require('../src/seed');
const { buildWorkflowDocx } = require('../src/docx-builder');

seedOrg();
seedReference();
seedUsers();

(async () => {
  const outDir = path.join(__dirname, '..', 'docs');
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, 'EPF-Garage-Insurance-Workflow.docx');
  const buffer = await buildWorkflowDocx();
  fs.writeFileSync(out, buffer);
  console.log(`Wrote ${out} (${(buffer.length / 1024).toFixed(1)} KB)`);
})();
