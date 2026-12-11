const crypto = require('crypto');
const config = require('./config');
const dbHelpers = require('./db');
const {
  issueStudentMasteryAttempts,
  gradeStudentMasteryAnswer,
  fetchQuestionsFromOverrideUrl,
  fetchDefaultPickQuestions,
  normalizeSingleQuizQuestion,
} = require('./quizbank-client');
const {
  getEffectiveClassSettings,
  getTeacherQuizBypass,
} = require('./teacher-settings');
const {
  normalizeActiveClass,
  extractActiveClassFromMe,
  fetchUserActiveClass,
} = require('./formbarAuth');

const GRADE_ORDER = ['low', 'medium', 'high'];

/** Ladder weights keep High at 6% before the Special 1/6 split. */
function ladderWeights(weights) {
  return weights || dbHelpers.CHEST_LADDER_WEIGHTS || [
    { grade: 'low', weight: 72 },
    { grade: 'medium', weight: 22 },
    { grade: 'high', weight: 6 },
  ];
}

/** P(offer medium | at low) so always-correct distribution matches the ladder. */
function mediumUpgradeChance(weights = dbHelpers.CHEST_LADDER_WEIGHTS) {
  const w = ladderWeights(weights);
  const total = w.reduce((sum, e) => sum + e.weight, 0) || 100;
  const lowW = w.find((e) => e.grade === 'low')?.weight ?? 72;
  return Math.max(0, Math.min(1, (total - lowW) / total));
}

/** P(offer high | at medium). */
function highUpgradeChance(weights = dbHelpers.CHEST_LADDER_WEIGHTS) {
  const w = ladderWeights(weights);
  const medW = w.find((e) => e.grade === 'medium')?.weight ?? 22;
  const highW = w.find((e) => e.grade === 'high')?.weight ?? 6;
  const denom = medW + highW;
  if (denom <= 0) return 0;
  return Math.max(0, Math.min(1, highW / denom));
}

function nextGrade(grade) {
  const idx = GRADE_ORDER.indexOf(grade);
  if (idx < 0 || idx >= GRADE_ORDER.length - 1) return null;
  return GRADE_ORDER[idx + 1];
}

function shouldOfferUpgrade(currentGrade, rng = Math.random, weights = dbHelpers.CHEST_LADDER_WEIGHTS) {
  if (currentGrade === 'low') return rng() < mediumUpgradeChance(weights);
  if (currentGrade === 'medium') return rng() < highUpgradeChance(weights);
  return false;
}

/** P(offer Special | just reached High) = 1/6 → ~1% overall, ~5% High. */
function shouldOfferSpecial(rng = Math.random, chance = dbHelpers.SPECIAL_OFFER_CHANCE) {
  const p = Number.isFinite(chance) ? chance : 1 / 6;
  return rng() < p;
}

async function finalizeSpecialGrant(session, userId) {
  const grant = await dbHelpers.grantSpecialPart(userId);
  if (!grant.ok) {
    return grant;
  }
  let chestsRemaining = session.chestsRemaining;
  try {
    chestsRemaining = await dbHelpers.getFormbarChestCountForUser(userId);
  } catch {
    // keep optimistic
  }
  return {
    ok: true,
    done: true,
    failed: false,
    kind: 'special',
    item: grant.item,
    quantity: grant.quantity,
    isDuplicate: grant.isDuplicate,
    grade: 'special',
    chestsRemaining,
    upgraded: true,
  };
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function prepareServerQuestion(q) {
  const rawAnswers = Array.isArray(q.answers) ? q.answers : [];
  let correctIdx = Number.isInteger(q.correctIndex) ? q.correctIndex : -1;
  if ((correctIdx < 0 || correctIdx >= rawAnswers.length) && q.correctAnswer != null) {
    correctIdx = rawAnswers.indexOf(String(q.correctAnswer));
  }
  if (correctIdx < 0) correctIdx = 0;

  const indexed = rawAnswers.map((text, idx) => ({
    text: String(text),
    isCorrect: idx === correctIdx,
  }));
  const shuffled = shuffleArray(indexed);
  const newCorrectIdx = shuffled.findIndex((item) => item.isCorrect);

  return {
    id: q.id ?? null,
    prompt: String(q.prompt || ''),
    choices: shuffled.map((item) => item.text),
    correctIndex: newCorrectIdx >= 0 ? newCorrectIdx : 0,
    hierarchy: q.hierarchy || null,
  };
}

/**
 * Prepare a QuizBank graded-attempt question for display.
 * No local correctIndex — QuizBank grades via chosenAnswer after shuffle.
 */
function prepareMasteryQuestion(q) {
  const rawAnswers = Array.isArray(q.answers) ? q.answers.map((a) => String(a)) : [];
  const choices = shuffleArray(rawAnswers.slice());
  return {
    attemptId: q.attemptId != null ? Number(q.attemptId) : null,
    id: q.id ?? null,
    prompt: String(q.prompt || ''),
    choices,
    hierarchy: q.hierarchy || null,
  };
}

function sanitizeQuestionForClient(q) {
  return {
    id: q.id,
    prompt: q.prompt,
    choices: q.choices,
    hierarchy: q.hierarchy,
  };
}

/**
 * Grade the current session question. Mastery path uses QuizBank; local uses correctIndex.
 * Throws QuizBank errors (caller must not mutate game state on throw).
 */
async function resolveQuestionCorrectness(req, currentQ, choiceIdx) {
  if (currentQ && currentQ.attemptId != null) {
    const chosenAnswer = currentQ.choices[choiceIdx];
    if (chosenAnswer == null || String(chosenAnswer).trim() === '') {
      const err = new Error('Valid choiceIdx required');
      err.status = 400;
      throw err;
    }
    const formbarId = await ensureSessionFormbarId(req);
    const graded = await gradeStudentMasteryAnswer({
      formbarId,
      attemptId: currentQ.attemptId,
      chosenAnswer: String(chosenAnswer),
    });
    return {
      isCorrect: Boolean(graded.correct),
      correctAnswerText:
        graded.correctAnswer != null ? String(graded.correctAnswer) : '',
      taskMastery: graded.taskMastery || null,
    };
  }

  const isCorrect = choiceIdx === currentQ.correctIndex;
  return {
    isCorrect,
    correctAnswerText: currentQ.choices[currentQ.correctIndex] || '',
    taskMastery: null,
  };
}

async function ensureSessionFormbarId(req) {
  if (!req || !req.session) return null;
  if (req.session.formbarId != null && Number.isFinite(Number(req.session.formbarId))) {
    return Number(req.session.formbarId);
  }
  if (req.session.token?.id != null && Number.isFinite(Number(req.session.token.id))) {
    req.session.formbarId = Number(req.session.token.id);
    return req.session.formbarId;
  }
  if (req.session.userId != null) {
    try {
      const row = await dbHelpers.getUserById(req.session.userId);
      if (row && row.formbar_id != null && Number.isFinite(Number(row.formbar_id))) {
        req.session.formbarId = Number(row.formbar_id);
        return req.session.formbarId;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

async function resolveSessionActiveClass(req) {
  if (!req || !req.session) return null;

  const fromToken = extractActiveClassFromMe(req.session.token);
  if (fromToken) {
    req.session.activeClass = fromToken;
  }

  const formbarId = await ensureSessionFormbarId(req);
  if (formbarId != null) {
    try {
      const apiRes = await fetchUserActiveClass(formbarId);
      if (apiRes.ok) {
        req.session.activeClass = apiRes.activeClass;
        return normalizeActiveClass(apiRes.activeClass);
      }
    } catch {
      // Fall back to cached session activeClass
    }
  }

  return normalizeActiveClass(req.session.activeClass);
}

/**
 * Pick quiz questions in strict priority order:
 * 1. Class override URL (local grade).
 * 2. QuizBank graded mastery attempts (one attempt per question; writeback on answer).
 * 3. DEFAULT_URL_PICK fallback when mastery unavailable (local grade).
 * 4. Not in a class → DEFAULT_URL_PICK (local grade).
 *
 * Returns { source: 'mastery'|'local', scope, questions }.
 */
async function fetchQuestionsForRequest(req, count = 1, options = {}) {
  const hasPreloadedClass = Object.prototype.hasOwnProperty.call(options, 'activeClass');
  const rawActiveClass = hasPreloadedClass
    ? options.activeClass
    : await resolveSessionActiveClass(req);
  const activeClass = normalizeActiveClass(rawActiveClass);
  const formbarId = await ensureSessionFormbarId(req);

  if (activeClass) {
    const settings = options.classSettings || (await getEffectiveClassSettings(activeClass));
    if (settings && settings.quizOverrideEnabled && settings.quizOverrideUrl) {
      try {
        const override = await fetchQuestionsFromOverrideUrl({
          url: settings.quizOverrideUrl,
          count,
        });
        return { ...override, source: 'local' };
      } catch (err) {
        console.warn(
          `[ChestQuiz] Quiz override URL failed for class ${activeClass}; falling back to mastery:`,
          err.message || err
        );
      }
    }
    try {
      return await issueStudentMasteryAttempts({
        formbarId,
        classId: activeClass,
        count,
        sourceApp: 'artoftheblade',
      });
    } catch (err) {
      if (config.defaultUrlPick) {
        console.warn(
          `[ChestQuiz] Mastery unavailable for user ${formbarId} in class ${activeClass} (${err.code || err.status || 'ERROR'}: ${err.message || err}); falling back to DEFAULT_URL_PICK.`
        );
        return fetchDefaultPickQuestions({ count });
      }
      throw err;
    }
  }

  return fetchDefaultPickQuestions({ count });
}

async function shouldBypassQuiz(req, res) {
  const activeClass = await resolveSessionActiveClass(req);
  const classSettings = await getEffectiveClassSettings(activeClass);
  if (classSettings.allPlayersQuizBypass) return true;
  if (res.locals.isTeacher && (await getTeacherQuizBypass(req.session.userId))) return true;
  return false;
}

function newSessionId() {
  return crypto.randomBytes(16).toString('hex');
}

async function loadPreparedQuestion(req) {
  const fetched = await fetchQuestionsForRequest(req, 1);
  const raw = fetched.questions[0];
  if (!raw) {
    const err = new Error('No quiz questions available.');
    err.status = 502;
    err.code = 'NO_QUESTIONS';
    throw err;
  }

  if (fetched.source === 'mastery') {
    const prepared = prepareMasteryQuestion(raw);
    if (prepared.attemptId == null || !Array.isArray(prepared.choices) || prepared.choices.length < 2) {
      const err = new Error('QuizBank returned an invalid mastery question.');
      err.status = 502;
      err.code = 'INVALID_QUESTION';
      throw err;
    }
    return {
      scope: fetched.scope || null,
      source: 'mastery',
      question: prepared,
    };
  }

  const normalized =
    normalizeSingleQuizQuestion(raw) ||
    (Array.isArray(raw.answers) && Number.isInteger(raw.correctIndex)
      ? {
          id: raw.id ?? null,
          prompt: String(raw.prompt || ''),
          answers: raw.answers.map(String),
          correctIndex: raw.correctIndex,
          correctAnswer: raw.answers[raw.correctIndex],
          hierarchy: raw.hierarchy || null,
        }
      : null);
  if (!normalized) {
    const err = new Error('QuizBank returned an invalid question.');
    err.status = 502;
    err.code = 'INVALID_QUESTION';
    throw err;
  }
  return {
    scope: fetched.scope || null,
    source: 'local',
    question: prepareServerQuestion(normalized),
  };
}

async function finalizeGrant(session, userId) {
  const grant = await dbHelpers.grantChestPart(userId, session.grade, session.family);
  if (!grant.ok) {
    return grant;
  }
  let chestsRemaining = session.chestsRemaining;
  try {
    chestsRemaining = await dbHelpers.getFormbarChestCountForUser(userId);
  } catch {
    // keep optimistic
  }
  return {
    ok: true,
    done: true,
    failed: false,
    item: grant.item,
    quantity: grant.quantity,
    isDuplicate: grant.isDuplicate,
    grade: session.grade,
    chestsRemaining,
    upgraded: session.grade !== 'low',
  };
}

/**
 * Auto-pass unlock + probabilistic upgrades (teacher / class bypass).
 */
async function resolveBypassOpen(userId, chestsRemaining) {
  const family = await dbHelpers.pickRandomPartFamily();
  if (!family) {
    return { ok: false, error: 'Part catalog is empty.' };
  }
  let grade = 'low';
  while (shouldOfferUpgrade(grade)) {
    const nxt = nextGrade(grade);
    if (!nxt) break;
    grade = nxt;
  }

  if (grade === 'high' && shouldOfferSpecial()) {
    const grant = await dbHelpers.grantSpecialPart(userId);
    if (!grant.ok) {
      // Fall back to High local part if Formbar Special grant fails.
      const fallback = await dbHelpers.grantChestPart(userId, 'high', family);
      if (!fallback.ok) return grant;
      let remaining = chestsRemaining;
      try {
        remaining = await dbHelpers.getFormbarChestCountForUser(userId);
      } catch {
        // keep optimistic
      }
      return {
        ok: true,
        done: true,
        failed: false,
        bypassed: true,
        item: fallback.item,
        quantity: fallback.quantity,
        isDuplicate: fallback.isDuplicate,
        grade: 'high',
        chestsRemaining: remaining,
        specialSkipped: true,
        specialSkipReason: grant.error,
      };
    }
    let remaining = chestsRemaining;
    try {
      remaining = await dbHelpers.getFormbarChestCountForUser(userId);
    } catch {
      // keep optimistic
    }
    return {
      ok: true,
      done: true,
      failed: false,
      bypassed: true,
      kind: 'special',
      item: grant.item,
      quantity: grant.quantity,
      isDuplicate: grant.isDuplicate,
      grade: 'special',
      chestsRemaining: remaining,
    };
  }

  const grant = await dbHelpers.grantChestPart(userId, grade, family);
  if (!grant.ok) return grant;
  let remaining = chestsRemaining;
  try {
    remaining = await dbHelpers.getFormbarChestCountForUser(userId);
  } catch {
    // keep optimistic
  }
  return {
    ok: true,
    done: true,
    failed: false,
    bypassed: true,
    item: grant.item,
    quantity: grant.quantity,
    isDuplicate: grant.isDuplicate,
    grade,
    chestsRemaining: remaining,
  };
}

async function startChestOpen(req, res) {
  const userId = req.session.userId;
  const consumed = await dbHelpers.consumeChestForOpen(userId);
  if (!consumed.ok) {
    return consumed;
  }

  const bypass = await shouldBypassQuiz(req, res);
  if (bypass) {
    req.session.activeChestOpen = null;
    return resolveBypassOpen(userId, consumed.chestsRemaining);
  }

  let prepared;
  try {
    prepared = await loadPreparedQuestion(req);
  } catch (err) {
    // Chest already consumed — surface quiz error; do not refund (per product rules).
    return {
      ok: false,
      error: err.message || 'Unable to load QuizBank question.',
      code: err.code || 'QUIZBANK_ERROR',
      status: err.status || 502,
      chestsRemaining: consumed.chestsRemaining,
      chestConsumed: true,
    };
  }

  const sessionId = newSessionId();
  req.session.activeChestOpen = {
    sessionId,
    userId,
    phase: 'unlock',
    sourceKey: consumed.sourceKey,
    chestsRemaining: consumed.chestsRemaining,
    family: null,
    grade: null,
    targetGrade: null,
    question: prepared.question,
    scope: prepared.scope,
    createdAt: Date.now(),
  };

  return {
    ok: true,
    done: false,
    failed: false,
    phase: 'unlock',
    sessionId,
    scope: prepared.scope,
    question: sanitizeQuestionForClient(prepared.question),
    chestsRemaining: consumed.chestsRemaining,
  };
}

async function answerChestOpen(req, res) {
  const active = req.session.activeChestOpen;
  const sessionId = String(req.body?.sessionId || '').trim();
  const choiceIdx = Number.parseInt(req.body?.choiceIdx, 10);

  if (!active || !sessionId || active.sessionId !== sessionId) {
    return { ok: false, error: 'No active chest quiz session.', status: 400 };
  }
  if (active.userId !== req.session.userId) {
    req.session.activeChestOpen = null;
    return { ok: false, error: 'Chest quiz session mismatch.', status: 403 };
  }
  if (!Number.isInteger(choiceIdx) || choiceIdx < 0) {
    return { ok: false, error: 'Invalid answer choice.', status: 400 };
  }

  let correct;
  try {
    const graded = await resolveQuestionCorrectness(req, active.question, choiceIdx);
    correct = graded.isCorrect;
  } catch (err) {
    return {
      ok: false,
      error: err.message || 'Unable to grade QuizBank answer.',
      code: err.code || 'QUIZBANK_ERROR',
      status: err.status || 502,
    };
  }
  const userId = req.session.userId;

  if (active.phase === 'unlock') {
    if (!correct) {
      req.session.activeChestOpen = null;
      return {
        ok: true,
        done: true,
        failed: true,
        correct: false,
        phase: 'unlock',
        message: 'Incorrect — the Blade Chest was discarded.',
        chestsRemaining: active.chestsRemaining,
      };
    }

    const family = await dbHelpers.pickRandomPartFamily();
    if (!family) {
      req.session.activeChestOpen = null;
      return { ok: false, error: 'Part catalog is empty.', status: 500 };
    }

    active.family = family;
    active.grade = 'low';

    if (shouldOfferUpgrade('low')) {
      try {
        const prepared = await loadPreparedQuestion(req);
        active.phase = 'upgrade';
        active.targetGrade = 'medium';
        active.question = prepared.question;
        active.scope = prepared.scope;
        req.session.activeChestOpen = active;
        return {
          ok: true,
          done: false,
          failed: false,
          correct: true,
          phase: 'upgrade',
          targetGrade: 'medium',
          sessionId: active.sessionId,
          scope: prepared.scope,
          question: sanitizeQuestionForClient(prepared.question),
          chestsRemaining: active.chestsRemaining,
          message: 'Correct! Answer to upgrade this part to Medium grade.',
        };
      } catch (err) {
        // Can't load upgrade question — grant at current grade.
        req.session.activeChestOpen = null;
        const result = await finalizeGrant(active, userId);
        return {
          ...result,
          correct: true,
          upgradeSkipped: true,
          upgradeSkipReason: err.message || 'QuizBank unavailable for upgrade.',
        };
      }
    }

    req.session.activeChestOpen = null;
    const result = await finalizeGrant(active, userId);
    return { ...result, correct: true };
  }

  if (active.phase === 'upgrade') {
    if (correct) {
      active.grade = active.targetGrade || nextGrade(active.grade) || active.grade;
    }

    const canOfferNext = correct && shouldOfferUpgrade(active.grade);
    const nxt = canOfferNext ? nextGrade(active.grade) : null;

    if (nxt) {
      try {
        const prepared = await loadPreparedQuestion(req);
        active.targetGrade = nxt;
        active.question = prepared.question;
        active.scope = prepared.scope;
        req.session.activeChestOpen = active;
        const label = nxt.charAt(0).toUpperCase() + nxt.slice(1);
        return {
          ok: true,
          done: false,
          failed: false,
          correct,
          phase: 'upgrade',
          targetGrade: nxt,
          currentGrade: active.grade,
          sessionId: active.sessionId,
          scope: prepared.scope,
          question: sanitizeQuestionForClient(prepared.question),
          chestsRemaining: active.chestsRemaining,
          message: correct
            ? `Upgraded! Answer to upgrade this part to ${label} grade.`
            : `Kept ${active.grade} grade.`,
        };
      } catch {
        // Fall through to grant
      }
    }

    // After correctly reaching High, optionally offer the Special fourth tier.
    if (correct && active.grade === 'high' && shouldOfferSpecial()) {
      try {
        const prepared = await loadPreparedQuestion(req);
        active.phase = 'special';
        active.targetGrade = 'special';
        active.question = prepared.question;
        active.scope = prepared.scope;
        req.session.activeChestOpen = active;
        return {
          ok: true,
          done: false,
          failed: false,
          correct: true,
          phase: 'special',
          targetGrade: 'special',
          currentGrade: 'high',
          sessionId: active.sessionId,
          scope: prepared.scope,
          question: sanitizeQuestionForClient(prepared.question),
          chestsRemaining: active.chestsRemaining,
          message: 'High grade secured! Answer for a chance at a Special Ring.',
        };
      } catch (err) {
        req.session.activeChestOpen = null;
        const result = await finalizeGrant(active, userId);
        return {
          ...result,
          correct: true,
          specialSkipped: true,
          specialSkipReason: err.message || 'QuizBank unavailable for Special.',
        };
      }
    }

    req.session.activeChestOpen = null;
    const result = await finalizeGrant(active, userId);
    return {
      ...result,
      correct,
      message: correct
        ? undefined
        : `Incorrect — keeping ${active.grade} grade part.`,
    };
  }

  if (active.phase === 'special') {
    if (correct) {
      req.session.activeChestOpen = null;
      const result = await finalizeSpecialGrant(active, userId);
      if (!result.ok) {
        // Keep the pending High local part if Special grant fails.
        active.grade = 'high';
        const fallback = await finalizeGrant(active, userId);
        return {
          ...fallback,
          correct: true,
          specialSkipped: true,
          specialSkipReason: result.error,
        };
      }
      return { ...result, correct: true };
    }

    req.session.activeChestOpen = null;
    active.grade = 'high';
    const result = await finalizeGrant(active, userId);
    return {
      ...result,
      correct: false,
      message: 'Incorrect — keeping High grade part.',
    };
  }

  req.session.activeChestOpen = null;
  return { ok: false, error: 'Invalid chest quiz phase.', status: 400 };
}

module.exports = {
  GRADE_ORDER,
  mediumUpgradeChance,
  highUpgradeChance,
  nextGrade,
  shouldOfferUpgrade,
  shouldOfferSpecial,
  prepareServerQuestion,
  prepareMasteryQuestion,
  sanitizeQuestionForClient,
  resolveQuestionCorrectness,
  ensureSessionFormbarId,
  resolveSessionActiveClass,
  fetchQuestionsForRequest,
  shouldBypassQuiz,
  loadPreparedQuestion,
  startChestOpen,
  answerChestOpen,
};
