'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('csv-parse/sync');
const config = require('../server/config');
const { initialize, closeDatabase } = require('../server/db');
const items = require('../server/services/items');

const file = path.resolve(process.argv[2] || '');

async function main() {
  if (!process.argv[2] || !fs.existsSync(file)) {
    console.error('Usage: npm run import:csv -- path/to/items.csv');
    process.exitCode = 1;
    return;
  }
  initialize(config.dbPath);
  try {
    const rows = parse(fs.readFileSync(file, 'utf8'), {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      bom: true
    });
    const result = items.importItems(rows, { email: 'system', name: 'CSV Import', role: 'Admin' });
    console.log('Imported: ' + result.inserted);
    console.log('Skipped: ' + result.skipped);
    if (result.errors.length) {
      console.log('Errors:');
      result.errors.forEach((entry) => console.log('  Row ' + entry.row + ': ' + entry.message));
    }
  } catch (error) {
    console.error('Import failed: ' + (error.message || error));
    process.exitCode = 1;
  } finally {
    closeDatabase();
  }
}

main();
