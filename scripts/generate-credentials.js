'use strict';
/**
 * Generates the standalone demo credential sheet without starting the web server.
 *   node scripts/generate-credentials.js
 * Output: docs/EPF-Garage-Credentials.docx
 */
const fs = require('fs');
const path = require('path');
const { seedOrg, seedReference } = require('../src/db');
const { seedUsers, credentials } = require('../src/seed');
const { buildCredentialsDocx } = require('../src/docx-builder');

seedOrg();
seedReference();
seedUsers();

(async () => {
  const outDir = path.join(__dirname, '..', 'docs');
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, 'EPF-Garage-Credentials.docx');
  const buffer = await buildCredentialsDocx();
  fs.writeFileSync(out, buffer);
  console.log(`Wrote ${out} (${(buffer.length / 1024).toFixed(1)} KB) — ${credentials().length} accounts`);
})();
