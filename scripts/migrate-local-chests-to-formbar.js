#!/usr/bin/env node
/**
 * One-time patch: move every user's local in-game chests to Formbar inventory,
 * then zero the local users.chests column.
 *
 * For each user with chests > 0 and a formbar_id:
 *   1. Grant that quantity of Blade Chests on Formbar
 *   2. Only after all grants succeed, clear local chests to 0
 *
 * Grants are rate-limited to 5 per second to avoid Formbar 429s.
 * Users without a formbar_id are reported and left untouched until linked.
 *
 * Usage: npm run migrate-local-chests-to-formbar
 */
require('dotenv').config();

const dbHelpers = require('../server/db');
const formbarInventory = require('../server/formbarInventory');

const GRANTS_PER_SECOND = 5;
const MIN_INTERVAL_MS = Math.ceil(1000 / GRANTS_PER_SECOND);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ensures at most GRANTS_PER_SECOND Formbar grant/consume calls.
 * @returns {() => Promise<void>}
 */
function createGrantRateLimiter() {
  let lastGrantAt = 0;
  return async function waitForGrantSlot() {
    const now = Date.now();
    const waitMs = Math.max(0, lastGrantAt + MIN_INTERVAL_MS - now);
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    lastGrantAt = Date.now();
  };
}

async function main() {
  if (!formbarInventory.isConfigured(formbarInventory.getConfig())) {
    console.error(
      'Missing Formbar config. Set FORMBAR_API_URL, API_KEY, and FORMBAR_BLADE_CHEST_ITEM_ID.'
    );
    process.exit(1);
  }

  await dbHelpers.initSchema();

  const users = await dbHelpers.listUsersWithLocalChests();
  if (!users.length) {
    console.log('No local chests to migrate. Clearing local column anyway.');
    await dbHelpers.clearLocalChestInventory();
    process.exit(0);
  }

  const waitForGrantSlot = createGrantRateLimiter();

  console.log(
    `Migrating local chests for ${users.length} user(s) to Formbar (max ${GRANTS_PER_SECOND}/sec)...`
  );

  const skipped = [];
  const failed = [];
  let migrated = 0;
  let totalGranted = 0;

  for (const user of users) {
    const qty = Number(user.chests) || 0;
    if (qty <= 0) continue;

    if (user.formbar_id == null) {
      skipped.push(user);
      console.warn(
        `  SKIP user ${user.id} (${user.username}): ${qty} local chest(s), no formbar_id`
      );
      continue;
    }

    await waitForGrantSlot();
    const result = await dbHelpers.awardBladeChests({
      localUserId: user.id,
      formbarUserId: user.formbar_id,
      quantity: qty,
      source: 'local_migrate',
      sourceKey: `local_migrate:${user.id}:${qty}`,
    });

    if (!result.ok) {
      failed.push({ user, error: result.error });
      console.error(
        `  FAIL user ${user.id} (${user.username}): grant ${qty} — ${result.error}`
      );
      continue;
    }

    migrated += 1;
    totalGranted += qty;
    console.log(
      `  OK  user ${user.id} (${user.username}): granted ${qty} Blade Chest(s) to Formbar${
        result.skipped ? ' (already migrated)' : ''
      }`
    );
  }

  if (failed.length) {
    console.error(
      `\nAborting local clear: ${failed.length} grant(s) failed. Fix Formbar access and re-run.`
    );
    process.exit(1);
  }

  if (skipped.length) {
    console.warn(
      `\n${skipped.length} user(s) still have local chests (no formbar_id). Local clear will only zero users that were migrated.`
    );
    // Zero only successfully migrated users so unlinked balances are preserved.
    for (const user of users) {
      if (user.formbar_id == null) continue;
      await dbHelpers.clearLocalChestInventory(user.id);
    }
  } else {
    await dbHelpers.clearLocalChestInventory();
  }

  const pending = await dbHelpers.listFailedChestEvents();
  let retriedSynced = 0;
  for (const event of pending) {
    await waitForGrantSlot();
    const ok = await dbHelpers.syncChestEventToFormbar(event);
    if (ok) retriedSynced += 1;
  }

  console.log(
    `\nDone. migrated=${migrated} chestsGranted=${totalGranted} skippedNoFormbar=${skipped.length}; retried events attempted=${pending.length} synced=${retriedSynced}`
  );
  console.log('Local in-game chest inventory cleared for migrated users.');

  process.exit(skipped.length ? 2 : 0);
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
