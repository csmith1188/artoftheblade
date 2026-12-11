const crypto = require('crypto');
const dbHelpers = require('./db');
const chestQuiz = require('./chestQuiz');

const GRADE_ORDER = chestQuiz.GRADE_ORDER;
const TRADE_UP_COUNT = 10;

function newSessionId() {
  return crypto.randomBytes(16).toString('hex');
}

/**
 * Reward tier one step above the lowest selected local grade.
 * high → special (Formbar).
 * @param {string} lowestGrade
 * @returns {'medium'|'high'|'special'|null}
 */
function nextTradeGrade(lowestGrade) {
  if (lowestGrade === 'high') return 'special';
  const idx = GRADE_ORDER.indexOf(lowestGrade);
  if (idx < 0 || idx >= GRADE_ORDER.length - 1) return null;
  return GRADE_ORDER[idx + 1];
}

/**
 * @param {string[]} grades
 * @returns {string|null}
 */
function lowestGradeAmong(grades) {
  let bestIdx = Infinity;
  let best = null;
  for (const g of grades) {
    const idx = GRADE_ORDER.indexOf(g);
    if (idx < 0) continue;
    if (idx < bestIdx) {
      bestIdx = idx;
      best = g;
    }
  }
  return best;
}

/**
 * @param {unknown} raw
 * @returns {string[]|{ error: string }}
 */
function parseItemIds(raw) {
  if (!Array.isArray(raw)) {
    return { error: 'itemIds must be an array of 10 part ids.' };
  }
  if (raw.length !== TRADE_UP_COUNT) {
    return { error: `Select exactly ${TRADE_UP_COUNT} parts.` };
  }
  const ids = [];
  for (const entry of raw) {
    const id = String(entry || '').trim();
    if (!id) {
      return { error: 'Invalid item id in selection.' };
    }
    ids.push(id);
  }
  return ids;
}

/**
 * Resolve catalog rows for selected ids; reject unknown / special slots.
 * @param {string[]} itemIds
 */
async function resolveSelectedParts(itemIds) {
  /** @type {object[]} */
  const parts = [];
  for (const id of itemIds) {
    const item = await dbHelpers.getItemById(id);
    if (!item) {
      return { ok: false, error: `Unknown part "${id}".` };
    }
    if (item.slot === 'special' || item.grade === 'special') {
      return { ok: false, error: 'Special parts cannot be used in trade-ups.' };
    }
    if (!GRADE_ORDER.includes(item.grade)) {
      return { ok: false, error: `Part "${id}" has an invalid grade.` };
    }
    parts.push(item);
  }
  return { ok: true, parts };
}

async function grantTradeReward(userId, targetGrade) {
  if (targetGrade === 'special') {
    const grant = await dbHelpers.grantSpecialPart(userId);
    if (!grant.ok) return grant;
    return {
      ok: true,
      done: true,
      failed: false,
      kind: 'special',
      item: grant.item,
      quantity: grant.quantity,
      isDuplicate: grant.isDuplicate,
      grade: 'special',
      targetGrade: 'special',
    };
  }

  const grant = await dbHelpers.grantChestPart(userId, targetGrade);
  if (!grant.ok) return grant;
  return {
    ok: true,
    done: true,
    failed: false,
    item: grant.item,
    quantity: grant.quantity,
    isDuplicate: grant.isDuplicate,
    grade: grant.grade || targetGrade,
    targetGrade,
  };
}

async function startTradeUp(req, res) {
  const userId = req.session.userId;
  if (req.session.activeTradeUp) {
    return { ok: false, error: 'A trade-up quiz is already in progress.', status: 409 };
  }

  const parsed = parseItemIds(req.body?.itemIds);
  if (!Array.isArray(parsed)) {
    return { ok: false, error: parsed.error, status: 400 };
  }

  const resolved = await resolveSelectedParts(parsed);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error, status: 400 };
  }

  const grades = resolved.parts.map((p) => p.grade);
  const lowestGrade = lowestGradeAmong(grades);
  const targetGrade = nextTradeGrade(lowestGrade);
  if (!lowestGrade || !targetGrade) {
    return { ok: false, error: 'Unable to determine trade-up reward grade.', status: 400 };
  }

  const consumed = await dbHelpers.consumeInventoryItems(userId, parsed);
  if (!consumed.ok) {
    return { ok: false, error: consumed.error, status: 400 };
  }

  const bypass = await chestQuiz.shouldBypassQuiz(req, res);
  if (bypass) {
    req.session.activeTradeUp = null;
    const grant = await grantTradeReward(userId, targetGrade);
    if (!grant.ok) {
      return {
        ...grant,
        status: 502,
        partsConsumed: true,
        lowestGrade,
        targetGrade,
      };
    }
    return {
      ...grant,
      bypassed: true,
      lowestGrade,
      targetGrade,
    };
  }

  let prepared;
  try {
    prepared = await chestQuiz.loadPreparedQuestion(req);
  } catch (err) {
    return {
      ok: false,
      error: err.message || 'Unable to load QuizBank question.',
      code: err.code || 'QUIZBANK_ERROR',
      status: err.status || 502,
      partsConsumed: true,
      lowestGrade,
      targetGrade,
    };
  }

  const sessionId = newSessionId();
  req.session.activeTradeUp = {
    sessionId,
    userId,
    lowestGrade,
    targetGrade,
    question: prepared.question,
    scope: prepared.scope,
    createdAt: Date.now(),
  };

  return {
    ok: true,
    done: false,
    failed: false,
    sessionId,
    scope: prepared.scope,
    question: chestQuiz.sanitizeQuestionForClient(prepared.question),
    lowestGrade,
    targetGrade,
  };
}

async function answerTradeUp(req, _res) {
  const active = req.session.activeTradeUp;
  const sessionId = String(req.body?.sessionId || '').trim();
  const choiceIdx = Number.parseInt(req.body?.choiceIdx, 10);

  if (!active || !sessionId || active.sessionId !== sessionId) {
    return { ok: false, error: 'No active trade-up quiz session.', status: 400 };
  }
  if (active.userId !== req.session.userId) {
    req.session.activeTradeUp = null;
    return { ok: false, error: 'Trade-up session mismatch.', status: 403 };
  }
  if (!Number.isInteger(choiceIdx)) {
    return { ok: false, error: 'Invalid answer choice.', status: 400 };
  }

  let correct;
  try {
    const graded = await chestQuiz.resolveQuestionCorrectness(req, active.question, choiceIdx);
    correct = graded.isCorrect;
  } catch (err) {
    return {
      ok: false,
      error: err.message || 'Unable to grade QuizBank answer.',
      code: err.code || 'QUIZBANK_ERROR',
      status: err.status || 502,
    };
  }
  const { lowestGrade, targetGrade } = active;

  if (!correct) {
    req.session.activeTradeUp = null;
    return {
      ok: true,
      done: true,
      failed: true,
      lowestGrade,
      targetGrade,
      message: 'Incorrect — the traded parts are gone.',
    };
  }

  req.session.activeTradeUp = null;
  const grant = await grantTradeReward(req.session.userId, targetGrade);
  if (!grant.ok) {
    return {
      ...grant,
      status: 502,
      partsConsumed: true,
      lowestGrade,
      targetGrade,
    };
  }

  return {
    ...grant,
    lowestGrade,
    targetGrade,
  };
}

module.exports = {
  TRADE_UP_COUNT,
  GRADE_ORDER,
  nextTradeGrade,
  lowestGradeAmong,
  parseItemIds,
  startTradeUp,
  answerTradeUp,
};
