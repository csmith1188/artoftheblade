const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

function openDb(filePath) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(filePath, (err) => {
      if (err) reject(err);
      else resolve(db);
    });
  });
}

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row || null);
    });
  });
}

describe('formbar_chest_events uniqueness', () => {
  let db;
  let tempDir;
  let dbPath;

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aotb-chest-sync-'));
    dbPath = path.join(tempDir, 'test.db');
    db = await openDb(dbPath);
    await run(
      db,
      `CREATE TABLE formbar_chest_events (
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
      )`
    );
  });

  after(async () => {
    await new Promise((resolve) => db.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('INSERT OR IGNORE skips duplicate source_key', async () => {
    const first = await run(
      db,
      `INSERT OR IGNORE INTO formbar_chest_events (
        local_user_id, formbar_user_id, direction, quantity, source, source_key, status
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
      [1, 100, 'grant', 1, 'pvp_match', 'pvp:55']
    );
    assert.equal(first.changes, 1);

    const second = await run(
      db,
      `INSERT OR IGNORE INTO formbar_chest_events (
        local_user_id, formbar_user_id, direction, quantity, source, source_key, status
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
      [1, 100, 'grant', 1, 'pvp_match', 'pvp:55']
    );
    assert.equal(second.changes, 0);

    const row = await get(
      db,
      `SELECT COUNT(*) AS c FROM formbar_chest_events WHERE source = ? AND source_key = ?`,
      ['pvp_match', 'pvp:55']
    );
    assert.equal(row.c, 1);
  });

  it('allows the same source_key under a different source', async () => {
    const result = await run(
      db,
      `INSERT OR IGNORE INTO formbar_chest_events (
        local_user_id, formbar_user_id, direction, quantity, source, source_key, status
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
      [1, 100, 'grant', 1, 'reconcile', 'pvp:55']
    );
    assert.equal(result.changes, 1);
  });
});
