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

  // Safely migrate existing databases that predate the chests column
  const userCols = await all('PRAGMA table_info(users)');
  const hasChests = userCols.some((c) => c.name === 'chests');
  if (!hasChests) {
    await run('ALTER TABLE users ADD COLUMN chests INTEGER NOT NULL DEFAULT 3');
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
 */
async function syncChestEventToFormbar(event) {
  if (!event) return;
  try {
    if (event.direction === 'grant') {
      await formbarInventory.grantBladeChest(event.formbar_user_id, event.quantity);
    } else if (event.direction === 'consume') {
      await formbarInventory.consumeBladeChest(event.formbar_user_id, event.quantity);
    } else {
      throw new Error(`Unknown chest sync direction: ${event.direction}`);
    }
    await markChestEventSynced(event.id);
  } catch (err) {
    await markChestEventFailed(event.id, err.message);
    console.error('Formbar Blade Chest sync failed:', {
      eventId: event.id,
      localUserId: event.local_user_id,
      formbarUserId: event.formbar_user_id,
      direction: event.direction,
      source: event.source,
      sourceKey: event.source_key,
      error: err.message,
    });
  }
}

/**
 * Insert an idempotent sync event and fire Formbar API asynchronously.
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
      `Formbar Blade Chest sync skipped (no formbar_id): source=${source} localUserId=${localUserId}`
    );
    return null;
  }

  if (!formbarInventory.isConfigured(formbarInventory.getConfig())) {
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

  if (insert.changes === 0) {
    return null;
  }

  const event = await get(
    'SELECT * FROM formbar_chest_events WHERE source = ? AND source_key = ?',
    [source, sourceKey]
  );

  if (event && syncImmediately) {
    syncChestEventToFormbar(event).catch((err) => {
      console.error('Unexpected Formbar chest sync error:', err);
    });
  }

  return event;
}

/**
 * Align Formbar Blade Chest qty to local authoritative chests count.
 */
async function reconcileUserChests({ localUserId, formbarUserId, localChests }) {
  if (formbarUserId == null) {
    return { ok: false, reason: 'missing_formbar_id', delta: 0 };
  }
  if (!formbarInventory.isConfigured(formbarInventory.getConfig())) {
    return { ok: false, reason: 'unconfigured', delta: 0 };
  }

  try {
    const remote = await formbarInventory.getBladeChestQuantity(formbarUserId);
    const delta = formbarInventory.computeReconcileDelta(localChests, remote);
    if (delta === 0) {
      return { ok: true, delta: 0, remote };
    }

    const direction = delta > 0 ? 'grant' : 'consume';
    const quantity = Math.abs(delta);
    const sourceKey = `reconcile:${localUserId}:${direction}:${Date.now()}`;
    const event = await enqueueChestSync({
      localUserId,
      formbarUserId,
      direction,
      quantity,
      source: 'reconcile',
      sourceKey,
      syncImmediately: false,
    });

    if (event) {
      await syncChestEventToFormbar(event);
    }

    return { ok: true, delta, remote };
  } catch (err) {
    console.error('Formbar Blade Chest reconcile failed:', {
      localUserId,
      formbarUserId,
      error: err.message,
    });
    return { ok: false, reason: err.message, delta: 0 };
  }
}

async function retryFailedChestEvents() {
  const events = await listFailedChestEvents();
  let synced = 0;
  for (const event of events) {
    await syncChestEventToFormbar(event);
    const refreshed = await get('SELECT status FROM formbar_chest_events WHERE id = ?', [
      event.id,
    ]);
    if (refreshed?.status === 'synced') synced += 1;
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

  // New users start with 3 local chests — mirror that grant to Formbar once.
  if (record?.formbar_id != null) {
    enqueueChestSync({
      localUserId: record.id,
      formbarUserId: record.formbar_id,
      direction: 'grant',
      quantity: 3,
      source: 'starter',
      sourceKey: `starter:${record.id}`,
    }).catch((err) => {
      console.error('Failed to enqueue starter Blade Chest sync:', err);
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
  const dec = await run(
    'UPDATE users SET chests = chests - 1 WHERE id = ? AND chests > 0',
    [userId]
  );
  if (dec.changes === 0) {
    return { ok: false, error: 'No chests available to open.' };
  }

  const grade = rollChestGrade();
  const candidates = await all('SELECT * FROM items WHERE grade = ?', [grade]);
  if (!candidates.length) {
    // Refund chest if catalog unexpectedly empty
    await run('UPDATE users SET chests = chests + 1 WHERE id = ?', [userId]);
    throw new Error(`No items found in catalog for grade "${grade}"`);
  }

  const picked = candidates[Math.floor(Math.random() * candidates.length)];
  const existing = await get(
    'SELECT quantity FROM user_inventory WHERE user_id = ? AND item_id = ?',
    [userId, picked.id]
  );
  const isDuplicate = Boolean(existing && existing.quantity > 0);
  const quantity = await addItemToInventory(userId, picked.id, 1);
  const user = await get('SELECT id, chests, formbar_id FROM users WHERE id = ?', [userId]);
  const chestsRemaining = user ? user.chests : 0;

  if (user?.formbar_id != null) {
    enqueueChestSync({
      localUserId: userId,
      formbarUserId: user.formbar_id,
      direction: 'consume',
      quantity: 1,
      source: 'chest_open',
      sourceKey: `open:${userId}:${chestsRemaining}:${Date.now()}`,
    }).catch((err) => {
      console.error('Failed to enqueue Blade Chest open sync:', err);
    });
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
    await run(
      'UPDATE users SET wins = wins + 1, chests = chests + 1 WHERE id = ?',
      [winnerUserId]
    );
    if (loserUserId != null && loserUserId !== winnerUserId) {
      await run('UPDATE users SET losses = losses + 1 WHERE id = ?', [loserUserId]);
    }

    const winner = await get('SELECT formbar_id FROM users WHERE id = ?', [winnerUserId]);
    if (winner?.formbar_id != null) {
      enqueueChestSync({
        localUserId: winnerUserId,
        formbarUserId: winner.formbar_id,
        direction: 'grant',
        quantity: 1,
        source: 'pvp_match',
        sourceKey: `pvp:${matchInsert.lastID}`,
      }).catch((err) => {
        console.error('Failed to enqueue PvP Blade Chest sync:', err);
      });
    }
  }
}

async function recordBotRound(userId, playerWon) {
  if (!userId) return;
  if (playerWon) {
    await run(
      'UPDATE users SET bot_wins = bot_wins + 1, chests = chests + 1 WHERE id = ?',
      [userId]
    );
    const user = await get('SELECT formbar_id, bot_wins FROM users WHERE id = ?', [userId]);
    if (user?.formbar_id != null) {
      enqueueChestSync({
        localUserId: userId,
        formbarUserId: user.formbar_id,
        direction: 'grant',
        quantity: 1,
        source: 'bot_round',
        sourceKey: `bot:${userId}:${user.bot_wins}`,
      }).catch((err) => {
        console.error('Failed to enqueue bot Blade Chest sync:', err);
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
  reconcileUserChests,
  retryFailedChestEvents,
};
