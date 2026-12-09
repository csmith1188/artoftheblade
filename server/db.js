const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const sqlite3 = require('sqlite3').verbose();
const formbarInventory = require('./formbarInventory');

const dbFile = process.env.DATABASE_FILE || './db/database.db';
const dbDir = path.dirname(dbFile);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new sqlite3.Database(dbFile, (err) => {
  if (err) {
    console.error('Error connecting to database:', err);
  } else {
    console.log('Connected to database:', dbFile);
  }
});

const CHEST_GRADE_WEIGHTS = [
  { grade: 'low', weight: 72 },
  { grade: 'medium', weight: 22 },
  { grade: 'high', weight: 6 },
];

const STARTER_PART_IDS = [
  'layer-balanced-balanced-low',
  'disk-balanced-balanced-low',
  'driver-balanced-balanced-low',
];

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) return reject(err);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row || null);
    });
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows || []);
    });
  });
}

function exec(sql) {
  return new Promise((resolve, reject) => {
    db.exec(sql, (err) => {
      if (err) return reject(err);
      resolve();
    });
  });
}

async function loadPartsModule() {
  const partsPath = path.join(__dirname, '..', 'public', 'js', 'shared', 'parts.js');
  return import(pathToFileURL(partsPath).href);
}

async function seedItems() {
  const { ALL_PARTS } = await loadPartsModule();
  await exec('BEGIN TRANSACTION');
  try {
    for (const part of ALL_PARTS) {
      await run(
        `INSERT OR REPLACE INTO items (
          id, name, slot, category, focus, focus_label, grade, grade_order,
          burst, edge, max_spin, armor, stability, mass, launch, grip, bank
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          part.id,
          part.name,
          part.slot,
          part.category,
          part.focus,
          part.focusLabel,
          part.grade,
          part.gradeOrder,
          part.burst,
          part.edge,
          part.maxSpin,
          part.armor,
          part.stability,
          part.mass,
          part.launch,
          part.grip,
          part.bank,
        ]
      );
    }
    await exec('COMMIT');
  } catch (err) {
    await exec('ROLLBACK');
    throw err;
  }
}

async function ensureStarterInventory(userId) {
  for (const itemId of STARTER_PART_IDS) {
    await run(
      `INSERT OR IGNORE INTO user_inventory (user_id, item_id, quantity)
       VALUES (?, ?, 1)`,
      [userId, itemId]
    );
  }
}

async function initSchema() {
  const schemaPath = path.join(__dirname, '..', 'db', 'init.sql');
  const sql = fs.readFileSync(schemaPath, 'utf-8');
  await exec(sql);

  // Legacy column kept for schema compatibility; Blade Chests live on Formbar only.
  const userCols = await all('PRAGMA table_info(users)');
  const hasChests = userCols.some((c) => c.name === 'chests');
  if (!hasChests) {
    await run('ALTER TABLE users ADD COLUMN chests INTEGER NOT NULL DEFAULT 0');
  }

  await run(`
    CREATE TABLE IF NOT EXISTS formbar_chest_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      local_user_id INTEGER NOT NULL,
      formbar_user_id INTEGER NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('grant', 'consume')),
      quantity INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL,
      source_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      last_error TEXT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      synced_at DATETIME,
      UNIQUE (source, source_key)
    )
  `);

  await seedItems();

  // Backfill starter inventory for any existing users
  const existingUsers = await all('SELECT id FROM users');
  for (const u of existingUsers) {
    await ensureStarterInventory(u.id);
  }
}

async function markChestEventSynced(eventId) {
  await run(
    `UPDATE formbar_chest_events
     SET status = 'synced', last_error = NULL, synced_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
    [eventId]
  );
}

async function markChestEventFailed(eventId, errorMessage) {
  await run(
    `UPDATE formbar_chest_events
     SET status = 'failed', last_error = ?
     WHERE id = ?`,
    [String(errorMessage || 'Unknown error').slice(0, 500), eventId]
  );
}

async function listFailedChestEvents() {
  return all(
    `SELECT * FROM formbar_chest_events
     WHERE status IN ('pending', 'failed')
     ORDER BY id ASC`
  );
}

async function listUsersWithFormbarId() {
  return all(
    `SELECT id, formbar_id, chests, username
     FROM users
     WHERE formbar_id IS NOT NULL`
  );
}

/**
 * Push a single ledger event to Formbar and update its status.
 * @param {Object} event
 * @returns {Promise<boolean>}
 */
async function syncChestEventToFormbar(event) {
  if (!event) return false;
  try {
    if (event.direction === 'grant') {
      await formbarInventory.grantBladeChest(event.formbar_user_id, event.quantity);
    } else if (event.direction === 'consume') {
      await formbarInventory.consumeBladeChest(event.formbar_user_id, event.quantity);
    } else {
      throw new Error(`Unknown chest sync direction: ${event.direction}`);
    }
    await markChestEventSynced(event.id);
    return true;
  } catch (err) {
    await markChestEventFailed(event.id, err.message);
    console.error('Formbar Blade Chest operation failed:', {
      eventId: event.id,
      localUserId: event.local_user_id,
      formbarUserId: event.formbar_user_id,
      direction: event.direction,
      source: event.source,
      sourceKey: event.source_key,
      error: err.message,
    });
    return false;
  }
}

/**
 * Insert an idempotent Formbar chest event.
 * @returns {Promise<Object|null>} inserted event, or null if duplicate/skipped
 */
async function enqueueChestSync({
  localUserId,
  formbarUserId,
  direction,
  quantity = 1,
  source,
  sourceKey,
  syncImmediately = true,
}) {
  if (formbarUserId == null) {
    console.warn(
      `Formbar Blade Chest skipped (no formbar_id): source=${source} localUserId=${localUserId}`
    );
    return null;
  }

  if (!formbarInventory.isConfigured(formbarInventory.getConfig())) {
    console.warn('Formbar Blade Chest skipped: inventory API not configured');
    return null;
  }

  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty <= 0) {
    return null;
  }

  const insert = await run(
    `INSERT OR IGNORE INTO formbar_chest_events (
      local_user_id, formbar_user_id, direction, quantity, source, source_key, status
    ) VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
    [localUserId, formbarUserId, direction, qty, source, sourceKey]
  );

  let event = await get(
    'SELECT * FROM formbar_chest_events WHERE source = ? AND source_key = ?',
    [source, sourceKey]
  );

  // Duplicate insert: return existing row so callers can retry failed/pending events.
  if (insert.changes === 0 && !event) {
    return null;
  }

  if (event && syncImmediately && event.status !== 'synced') {
    await syncChestEventToFormbar(event);
    event = await get(
      'SELECT * FROM formbar_chest_events WHERE source = ? AND source_key = ?',
      [source, sourceKey]
    );
  }

  return event;
}

/**
 * Grant Blade Chests on Formbar (authoritative inventory).
 * @returns {Promise<{ ok: boolean, skipped?: boolean, error?: string }>}
 */
async function awardBladeChests({ localUserId, formbarUserId, quantity = 1, source, sourceKey }) {
  if (formbarUserId == null) {
    return { ok: false, error: 'Formbar account required to earn chests.' };
  }
  if (!formbarInventory.isConfigured(formbarInventory.getConfig())) {
    return { ok: false, error: 'Formbar chest service unavailable.' };
  }

  const event = await enqueueChestSync({
    localUserId,
    formbarUserId,
    direction: 'grant',
    quantity,
    source,
    sourceKey,
    syncImmediately: false,
  });

  if (!event) {
    return { ok: false, error: 'Failed to record Blade Chest grant event.' };
  }

  if (event.status === 'synced') {
    return { ok: true, skipped: true };
  }

  const synced = await syncChestEventToFormbar(event);
  if (!synced) {
    return { ok: false, error: 'Failed to add Blade Chest to Formbar inventory.' };
  }
  return { ok: true };
}

/**
 * Read Blade Chest count from Formbar for a local user.
 * @param {number} localUserId
 * @returns {Promise<number>}
 */
async function getFormbarChestCountForUser(localUserId) {
  const user = await get('SELECT formbar_id FROM users WHERE id = ?', [localUserId]);
  if (!user?.formbar_id) return 0;
  if (!formbarInventory.isConfigured(formbarInventory.getConfig())) return 0;
  try {
    return await formbarInventory.getBladeChestQuantity(user.formbar_id);
  } catch (err) {
    console.error('Failed to read Formbar Blade Chest count:', err.message);
    return 0;
  }
}

async function clearLocalChestInventory(userId = null) {
  if (userId != null) {
    await run('UPDATE users SET chests = 0 WHERE id = ?', [userId]);
    return;
  }
  await run('UPDATE users SET chests = 0');
}

async function listUsersWithLocalChests() {
  return all(
    `SELECT id, formbar_id, username, chests
     FROM users
     WHERE chests > 0
     ORDER BY id ASC`
  );
}

async function retryFailedChestEvents() {
  const events = await listFailedChestEvents();
  let synced = 0;
  for (const event of events) {
    const ok = await syncChestEventToFormbar(event);
    if (ok) synced += 1;
  }
  return { attempted: events.length, synced };
}

async function upsertUser({ username, formbarId = null }) {
  const cleanName = String(username || '').trim().slice(0, 64);
  if (!cleanName) {
    throw new Error('Username is required');
  }

  let existing = null;
  if (formbarId != null) {
    existing = await get('SELECT * FROM users WHERE formbar_id = ?', [formbarId]);
  }
  if (!existing) {
    existing = await get('SELECT * FROM users WHERE username = ?', [cleanName]);
  }

  if (existing) {
    let record = existing;
    if (existing.username !== cleanName || (formbarId != null && existing.formbar_id !== formbarId)) {
      await run(
        'UPDATE users SET username = ?, formbar_id = COALESCE(?, formbar_id) WHERE id = ?',
        [cleanName, formbarId, existing.id]
      );
      record = await get('SELECT * FROM users WHERE id = ?', [existing.id]);
    }
    await ensureStarterInventory(record.id);
    return record;
  }

  const res = await run(
    'INSERT INTO users (formbar_id, username) VALUES (?, ?)',
    [formbarId, cleanName]
  );
  await ensureStarterInventory(res.lastID);
  const record = await get('SELECT * FROM users WHERE id = ?', [res.lastID]);

  // New users receive 3 Blade Chests on Formbar (not local).
  if (record?.formbar_id != null) {
    awardBladeChests({
      localUserId: record.id,
      formbarUserId: record.formbar_id,
      quantity: 3,
      source: 'starter',
      sourceKey: `starter:${record.id}`,
    }).catch((err) => {
      console.error('Failed to grant starter Blade Chests on Formbar:', err);
    });
  }

  return record;
}

async function getUserById(id) {
  return get('SELECT * FROM users WHERE id = ?', [id]);
}

async function getUserByUsername(username) {
  return get('SELECT * FROM users WHERE username = ?', [username]);
}

async function getUserInventoryMap(userId) {
  const rows = await all(
    'SELECT item_id, quantity FROM user_inventory WHERE user_id = ? AND quantity > 0',
    [userId]
  );
  /** @type {Record<string, number>} */
  const map = {};
  for (const row of rows) {
    map[row.item_id] = row.quantity;
  }
  return map;
}

async function getUserInventoryItems(userId) {
  return all(
    `SELECT ui.item_id, ui.quantity, ui.acquired_at, i.*
     FROM user_inventory ui
     JOIN items i ON i.id = ui.item_id
     WHERE ui.user_id = ? AND ui.quantity > 0
     ORDER BY i.slot ASC, i.grade_order DESC, i.name ASC`,
    [userId]
  );
}

async function userOwnsPart(userId, itemId) {
  if (!userId || !itemId) return false;
  const row = await get(
    'SELECT quantity FROM user_inventory WHERE user_id = ? AND item_id = ?',
    [userId, itemId]
  );
  return Boolean(row && row.quantity > 0);
}

async function addItemToInventory(userId, itemId, amount = 1) {
  await run(
    `INSERT INTO user_inventory (user_id, item_id, quantity)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id, item_id)
     DO UPDATE SET quantity = quantity + excluded.quantity`,
    [userId, itemId, amount]
  );
  const row = await get(
    'SELECT quantity FROM user_inventory WHERE user_id = ? AND item_id = ?',
    [userId, itemId]
  );
  return row ? row.quantity : amount;
}

function rollChestGrade() {
  const total = CHEST_GRADE_WEIGHTS.reduce((sum, entry) => sum + entry.weight, 0);
  let r = Math.random() * total;
  for (const entry of CHEST_GRADE_WEIGHTS) {
    r -= entry.weight;
    if (r < 0) return entry.grade;
  }
  return 'low';
}

async function openChest(userId) {
  const user = await get('SELECT id, formbar_id FROM users WHERE id = ?', [userId]);
  if (!user) {
    return { ok: false, error: 'User not found.' };
  }
  if (user.formbar_id == null) {
    return { ok: false, error: 'Formbar account required to open chests.' };
  }
  if (!formbarInventory.isConfigured(formbarInventory.getConfig())) {
    return { ok: false, error: 'Formbar chest service unavailable.' };
  }

  let available = 0;
  try {
    available = await formbarInventory.getBladeChestQuantity(user.formbar_id);
  } catch (err) {
    console.error('Failed to read Formbar chests before open:', err.message);
    return { ok: false, error: 'Unable to read Formbar chest inventory.' };
  }

  if (available < 1) {
    return { ok: false, error: 'No chests available to open.' };
  }

  const sourceKey = `open:${userId}:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
  const event = await enqueueChestSync({
    localUserId: userId,
    formbarUserId: user.formbar_id,
    direction: 'consume',
    quantity: 1,
    source: 'chest_open',
    sourceKey,
    syncImmediately: false,
  });

  if (!event) {
    return { ok: false, error: 'Failed to reserve Blade Chest on Formbar.' };
  }

  const consumed = await syncChestEventToFormbar(event);
  if (!consumed) {
    return { ok: false, error: 'Failed to consume Blade Chest on Formbar.' };
  }

  const grade = rollChestGrade();
  const candidates = await all('SELECT * FROM items WHERE grade = ?', [grade]);
  if (!candidates.length) {
    // Refund the Formbar chest if catalog is empty.
    await awardBladeChests({
      localUserId: userId,
      formbarUserId: user.formbar_id,
      quantity: 1,
      source: 'chest_open_refund',
      sourceKey: `refund:${sourceKey}`,
    });
    throw new Error(`No items found in catalog for grade "${grade}"`);
  }

  const picked = candidates[Math.floor(Math.random() * candidates.length)];
  const existing = await get(
    'SELECT quantity FROM user_inventory WHERE user_id = ? AND item_id = ?',
    [userId, picked.id]
  );
  const isDuplicate = Boolean(existing && existing.quantity > 0);
  const quantity = await addItemToInventory(userId, picked.id, 1);

  let chestsRemaining = Math.max(0, available - 1);
  try {
    chestsRemaining = await formbarInventory.getBladeChestQuantity(user.formbar_id);
  } catch (_) {
    // Keep optimistic remaining count.
  }

  return {
    ok: true,
    item: picked,
    quantity,
    isDuplicate,
    chestsRemaining,
  };
}

async function getRecentMatches(userId, limit = 20) {
  return all(
    `SELECT * FROM matches
     WHERE p1_user_id = ? OR p2_user_id = ?
     ORDER BY created_at DESC, id DESC
     LIMIT ?`,
    [userId, userId, limit]
  );
}

async function recordPvpMatch({
  p1UserId,
  p2UserId,
  p1Username,
  p2Username,
  p1Score,
  p2Score,
  winnerUserId,
  p1Loadout,
  p2Loadout,
  endedReason = 'completed',
}) {
  const matchInsert = await run(
    `INSERT INTO matches (
      p1_user_id, p2_user_id, p1_username, p2_username,
      p1_score, p2_score, winner_user_id,
      p1_loadout_json, p2_loadout_json, ended_reason
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      p1UserId,
      p2UserId,
      p1Username,
      p2Username,
      p1Score,
      p2Score,
      winnerUserId,
      JSON.stringify(p1Loadout || {}),
      JSON.stringify(p2Loadout || {}),
      endedReason,
    ]
  );

  if (winnerUserId != null) {
    const loserUserId = winnerUserId === p1UserId ? p2UserId : p1UserId;
    await run('UPDATE users SET wins = wins + 1 WHERE id = ?', [winnerUserId]);
    if (loserUserId != null && loserUserId !== winnerUserId) {
      await run('UPDATE users SET losses = losses + 1 WHERE id = ?', [loserUserId]);
    }

    const winner = await get('SELECT formbar_id FROM users WHERE id = ?', [winnerUserId]);
    if (winner?.formbar_id != null) {
      await awardBladeChests({
        localUserId: winnerUserId,
        formbarUserId: winner.formbar_id,
        quantity: 1,
        source: 'pvp_match',
        sourceKey: `pvp:${matchInsert.lastID}`,
      });
    }
  }
}

async function recordBotRound(userId, playerWon) {
  if (!userId) return;
  if (playerWon) {
    await run('UPDATE users SET bot_wins = bot_wins + 1 WHERE id = ?', [userId]);
    const user = await get('SELECT formbar_id, bot_wins FROM users WHERE id = ?', [userId]);
    if (user?.formbar_id != null) {
      await awardBladeChests({
        localUserId: userId,
        formbarUserId: user.formbar_id,
        quantity: 1,
        source: 'bot_round',
        sourceKey: `bot:${userId}:${user.bot_wins}`,
      });
    }
  } else {
    await run('UPDATE users SET bot_losses = bot_losses + 1 WHERE id = ?', [userId]);
  }
}

module.exports = {
  db,
  CHEST_GRADE_WEIGHTS,
  STARTER_PART_IDS,
  initSchema,
  seedItems,
  ensureStarterInventory,
  upsertUser,
  getUserById,
  getUserByUsername,
  getUserInventoryMap,
  getUserInventoryItems,
  userOwnsPart,
  addItemToInventory,
  openChest,
  getRecentMatches,
  recordPvpMatch,
  recordBotRound,
  enqueueChestSync,
  syncChestEventToFormbar,
  markChestEventSynced,
  markChestEventFailed,
  listFailedChestEvents,
  listUsersWithFormbarId,
  listUsersWithLocalChests,
  clearLocalChestInventory,
  getFormbarChestCountForUser,
  awardBladeChests,
  retryFailedChestEvents,
};
