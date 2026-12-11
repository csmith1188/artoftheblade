const { get, run, all } = require('./db');
const { normalizeActiveClass } = require('./formbarAuth');

let _tablesReadyPromise = null;

function ensureTeacherSettingsTables() {
  if (!_tablesReadyPromise) {
    _tablesReadyPromise = (async () => {
      await run(`
        CREATE TABLE IF NOT EXISTS class_settings (
          scope_key TEXT PRIMARY KEY,
          quiz_override_enabled INTEGER NOT NULL DEFAULT 0,
          quiz_override_url TEXT NOT NULL DEFAULT '',
          all_players_quiz_bypass INTEGER NOT NULL DEFAULT 0,
          updated_by INTEGER,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
        )
      `);
      const cols = await all('PRAGMA table_info(class_settings)');
      const colNames = new Set((cols || []).map((c) => c.name));
      if (!colNames.has('all_players_quiz_bypass')) {
        await run(
          'ALTER TABLE class_settings ADD COLUMN all_players_quiz_bypass INTEGER NOT NULL DEFAULT 0'
        );
      }
      await run(`
        CREATE TABLE IF NOT EXISTS teacher_preferences (
          user_id INTEGER PRIMARY KEY,
          quiz_bypass_enabled INTEGER NOT NULL DEFAULT 1,
          special_unlock_all INTEGER NOT NULL DEFAULT 0,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
      `);
      const prefCols = await all('PRAGMA table_info(teacher_preferences)');
      const prefNames = new Set((prefCols || []).map((c) => c.name));
      if (!prefNames.has('special_unlock_all')) {
        await run(
          'ALTER TABLE teacher_preferences ADD COLUMN special_unlock_all INTEGER NOT NULL DEFAULT 0'
        );
      }
    })().catch((err) => {
      _tablesReadyPromise = null;
      throw err;
    });
  }
  return _tablesReadyPromise;
}

function scopeKeyForClass(activeClass) {
  const norm = normalizeActiveClass(activeClass);
  return norm ? `class:${norm}` : 'default';
}

function formatClassSettingsRow(row, scopeKey) {
  if (!row) {
    return {
      scopeKey,
      quizOverrideEnabled: false,
      quizOverrideUrl: '',
      allPlayersQuizBypass: false,
      updatedBy: null,
      updatedAt: null,
    };
  }
  return {
    scopeKey: row.scope_key || scopeKey,
    quizOverrideEnabled: Boolean(row.quiz_override_enabled),
    quizOverrideUrl: String(row.quiz_override_url || '').trim(),
    allPlayersQuizBypass: Boolean(row.all_players_quiz_bypass),
    updatedBy: row.updated_by ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

async function getEffectiveClassSettings(activeClass) {
  await ensureTeacherSettingsTables();
  const specificKey = scopeKeyForClass(activeClass);
  const selectCols =
    'scope_key, quiz_override_enabled, quiz_override_url, all_players_quiz_bypass, updated_by, updated_at';
  if (specificKey !== 'default') {
    const specific = await get(`SELECT ${selectCols} FROM class_settings WHERE scope_key = ?`, [
      specificKey,
    ]);
    if (specific) {
      return formatClassSettingsRow(specific, specificKey);
    }
  }
  const fallback = await get(`SELECT ${selectCols} FROM class_settings WHERE scope_key = ?`, [
    'default',
  ]);
  return formatClassSettingsRow(fallback, specificKey);
}

async function saveClassSettings({
  activeClass = null,
  quizOverrideEnabled = false,
  quizOverrideUrl = '',
  allPlayersQuizBypass = false,
  updatedBy = null,
}) {
  await ensureTeacherSettingsTables();
  const scopeKey = scopeKeyForClass(activeClass);
  const cleanUrl = String(quizOverrideUrl || '').trim();
  await run(
    `INSERT INTO class_settings (
       scope_key, quiz_override_enabled, quiz_override_url,
       all_players_quiz_bypass, updated_by, updated_at
     )
     VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(scope_key) DO UPDATE SET
       quiz_override_enabled = excluded.quiz_override_enabled,
       quiz_override_url = excluded.quiz_override_url,
       all_players_quiz_bypass = excluded.all_players_quiz_bypass,
       updated_by = excluded.updated_by,
       updated_at = CURRENT_TIMESTAMP`,
    [
      scopeKey,
      quizOverrideEnabled ? 1 : 0,
      cleanUrl,
      allPlayersQuizBypass ? 1 : 0,
      updatedBy ?? null,
    ]
  );
  return getEffectiveClassSettings(activeClass);
}

async function getTeacherQuizBypass(userId) {
  if (userId == null) return true;
  await ensureTeacherSettingsTables();
  const row = await get('SELECT quiz_bypass_enabled FROM teacher_preferences WHERE user_id = ?', [
    userId,
  ]);
  if (!row) return true;
  return Boolean(row.quiz_bypass_enabled);
}

async function setTeacherQuizBypass(userId, enabled) {
  if (userId == null) return true;
  await ensureTeacherSettingsTables();
  const val = enabled ? 1 : 0;
  await run(
    `INSERT INTO teacher_preferences (user_id, quiz_bypass_enabled, updated_at)
     VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       quiz_bypass_enabled = excluded.quiz_bypass_enabled,
       updated_at = CURRENT_TIMESTAMP`,
    [userId, val]
  );
  return Boolean(val);
}

async function getTeacherSpecialUnlockAll(userId) {
  if (userId == null) return false;
  await ensureTeacherSettingsTables();
  const row = await get('SELECT special_unlock_all FROM teacher_preferences WHERE user_id = ?', [
    userId,
  ]);
  if (!row) return false;
  return Boolean(row.special_unlock_all);
}

/**
 * Enable/disable teacher unlock-all for Special rings.
 * When enabling: flag only (ownership bypasses Formbar).
 * When disabling: clears any local inventory rows for special part ids.
 */
async function setTeacherSpecialUnlockAll(userId, enabled) {
  if (userId == null) return false;
  await ensureTeacherSettingsTables();
  const val = enabled ? 1 : 0;
  await run(
    `INSERT INTO teacher_preferences (user_id, quiz_bypass_enabled, special_unlock_all, updated_at)
     VALUES (?, 1, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       special_unlock_all = excluded.special_unlock_all,
       updated_at = CURRENT_TIMESTAMP`,
    [userId, val]
  );

  if (!val) {
    const { clearLocalSpecialInventory } = require('./db');
    await clearLocalSpecialInventory(userId);
  }

  return Boolean(val);
}

module.exports = {
  ensureTeacherSettingsTables,
  scopeKeyForClass,
  getEffectiveClassSettings,
  saveClassSettings,
  getTeacherQuizBypass,
  setTeacherQuizBypass,
  getTeacherSpecialUnlockAll,
  setTeacherSpecialUnlockAll,
};
