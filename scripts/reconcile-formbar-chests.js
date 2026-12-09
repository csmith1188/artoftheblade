#!/usr/bin/env node
/**
 * Retry pending/failed Formbar Blade Chest ledger events.
 * Blade Chests are Formbar-authoritative; this no longer mirrors local users.chests.
 *
 * Usage: npm run reconcile-formbar-chests
 */
require('dotenv').config();

const dbHelpers = require('../server/db');
const formbarInventory = require('../server/formbarInventory');

async function main() {
  if (!formbarInventory.isConfigured(formbarInventory.getConfig())) {
    console.error(
      'Missing Formbar config. Set FORMBAR_API_URL, API_KEY, and FORMBAR_BLADE_CHEST_ITEM_ID.'
    );
    process.exit(1);
  }

  await dbHelpers.initSchema();

  const retry = await dbHelpers.retryFailedChestEvents();
  console.log(
    `Done. retried events attempted=${retry.attempted} synced=${retry.synced}`
  );

  process.exit(retry.attempted > 0 && retry.synced < retry.attempted ? 1 : 0);
}

main().catch((err) => {
  console.error('Reconcile failed:', err);
  process.exit(1);
});
