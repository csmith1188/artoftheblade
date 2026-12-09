#!/usr/bin/env node
/**
 * Align Formbar Blade Chest inventory to local authoritative users.chests,
 * then retry any pending/failed sync ledger events.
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

  const users = await dbHelpers.listUsersWithFormbarId();
  console.log(`Reconciling Blade Chests for ${users.length} user(s)...`);

  let okCount = 0;
  let failCount = 0;
  for (const user of users) {
    const result = await dbHelpers.reconcileUserChests({
      localUserId: user.id,
      formbarUserId: user.formbar_id,
      localChests: user.chests ?? 0,
    });

    if (result.ok) {
      okCount += 1;
      if (result.delta !== 0) {
        console.log(
          `  user ${user.id} (${user.username}): local=${user.chests} remoteWas=${result.remote} delta=${result.delta}`
        );
      }
    } else {
      failCount += 1;
      console.warn(`  user ${user.id} (${user.username}): failed — ${result.reason}`);
    }
  }

  const retry = await dbHelpers.retryFailedChestEvents();
  console.log(
    `Done. reconcile ok=${okCount} fail=${failCount}; retried events attempted=${retry.attempted} synced=${retry.synced}`
  );

  process.exit(failCount > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Reconcile failed:', err);
  process.exit(1);
});
