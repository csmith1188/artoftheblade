require('dotenv').config();
const http = require('http');
const path = require('path');
const express = require('express');
const session = require('express-session');
const { Server: SocketIOServer } = require('socket.io');
const { io: ioClient } = require('socket.io-client');
const SQLiteStore = require('connect-sqlite3')(session);

const dbHelpers = require('./server/db');
const formbarInventory = require('./server/formbarInventory');
const { attachGameServer } = require('./server/gameManager');
const {
  extractActiveClassFromMe,
  isApiKeyOwner,
  verifyTeacherInClass,
} = require('./server/formbarAuth');
const {
  getEffectiveClassSettings,
  saveClassSettings,
  getTeacherQuizBypass,
  setTeacherQuizBypass,
  getTeacherSpecialUnlockAll,
  setTeacherSpecialUnlockAll,
  scopeKeyForClass,
} = require('./server/teacher-settings');
const { validateQuizOverrideUrl, fetchQuestionsFromOverrideUrl } = require('./server/quizbank-client');
const chestQuiz = require('./server/chestQuiz');
const tradeUp = require('./server/tradeUp');

const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server);

function stripTrailingSlash(value) {
  return String(value || '').replace(/\/+$/, '');
}

// Constants
const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || 'your_secret_key';
const FORMBAR_CLIENT_URL = stripTrailingSlash(
  process.env.FORMBAR_CLIENT_URL || process.env.AUTH_URL || 'https://formbeta.yorktechapps.com'
);
const FORMBAR_API_URL = stripTrailingSlash(
  process.env.FORMBAR_API_URL || 'https://formbarapi.yorktechapps.com'
);
const THIS_URL = process.env.THIS_URL || `http://localhost:${PORT}/login`;
const API_KEY = process.env.API_KEY || 'your_api_key';

// View engine & static assets
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Shared Express + Socket.IO session middleware
const sessionMiddleware = session({
  store: new SQLiteStore({ db: 'sessions.db', dir: './db' }),
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
});

app.use(sessionMiddleware);
io.engine.use(sessionMiddleware);

function isTeacherSession(req) {
  return Number(req.session?.token?.permissions) >= 4;
}

app.use((req, res, next) => {
  res.locals.isTeacher = Boolean(req.session?.user && isTeacherSession(req));
  res.locals.user = req.session?.user || null;
  next();
});

function isAuthenticated(req, res, next) {
  if (req.session && req.session.user && req.session.userId) {
    return next();
  }
  return res.redirect('/login');
}

function isAuthenticatedApi(req, res, next) {
  if (req.session && req.session.user && req.session.userId) {
    return next();
  }
  return res.status(401).json({ ok: false, error: 'Authentication required.' });
}

function requireTeacherPage(req, res, next) {
  if (!res.locals.isTeacher) {
    return res.status(403).send('Teacher permissions required.');
  }
  return next();
}

function requireTeacherApi(req, res, next) {
  if (!res.locals.isTeacher) {
    return res.status(403).json({ error: 'Teacher permissions required' });
  }
  return next();
}

async function resolveTeacherClassEditPermission(req, activeClass) {
  const teacherFormbarId = await chestQuiz.ensureSessionFormbarId(req);
  const apiKeyOwner = await isApiKeyOwner(teacherFormbarId);

  if (!activeClass) {
    if (apiKeyOwner) {
      return {
        canEditClassSettings: true,
        isApiKeyOwner: true,
        isClassOwner: false,
        isTeacherInClass: false,
        classEditBlockedReason: null,
      };
    }
    return {
      canEditClassSettings: false,
      isApiKeyOwner: false,
      isClassOwner: false,
      isTeacherInClass: false,
      classEditBlockedReason:
        'Join a Formbar class you own or teach to edit class settings. Only the server API key owner can edit Server Default.',
    };
  }

  const access = await verifyTeacherInClass(teacherFormbarId, activeClass);
  if (!access.ok) {
    return {
      canEditClassSettings: false,
      isApiKeyOwner: apiKeyOwner,
      isClassOwner: false,
      isTeacherInClass: false,
      classEditBlockedReason:
        access.error || 'Could not verify your teacher permissions for this Formbar class.',
    };
  }
  if (access.isOwner || access.isTeacherInClass) {
    return {
      canEditClassSettings: true,
      isApiKeyOwner: apiKeyOwner,
      isClassOwner: Boolean(access.isOwner),
      isTeacherInClass: Boolean(access.isTeacherInClass),
      classEditBlockedReason: null,
    };
  }
  return {
    canEditClassSettings: false,
    isApiKeyOwner: apiKeyOwner,
    isClassOwner: false,
    isTeacherInClass: false,
    classEditBlockedReason: `You are not the owner or a teacher of Formbar Class #${activeClass}. Class settings are read-only.`,
  };
}

// Routes
app.get('/', isAuthenticated, (req, res) => {
  res.redirect('/games');
});

app.get('/login', async (req, res) => {
  if (req.query.token) {
    const formbarToken = String(req.query.token);

    try {
      const meResponse = await fetch(`${FORMBAR_API_URL}/api/v1/user/me`, {
        headers: {
          Authorization: `Bearer ${formbarToken}`,
        },
      });

      if (!meResponse.ok) {
        req.session.destroy(() => {});
        return res.status(401).send('Invalid or expired Formbar login token.');
      }

      const mePayload = await meResponse.json();
      const me = mePayload?.data;
      if (!mePayload?.success || !me?.id || !me?.displayName) {
        req.session.destroy(() => {});
        return res.status(401).send('Unable to verify Formbar user.');
      }

      const userRecord = await dbHelpers.upsertUser({
        username: me.displayName,
        formbarId: me.id,
      });

      req.session.formbarToken = formbarToken;
      req.session.token = me;
      req.session.formbarId = Number(me.id);
      req.session.activeClass = extractActiveClassFromMe(me);
      req.session.user = userRecord.username;
      req.session.userId = userRecord.id;

      return req.session.save(() => {
        res.redirect('/games');
      });
    } catch (err) {
      console.error('Login error:', err);
      req.session.destroy(() => {});
      return res.status(500).send('Unable to complete Formbar login.');
    }
  }

  return res.redirect(
    `${FORMBAR_CLIENT_URL}/oauth?redirectURL=${encodeURIComponent(THIS_URL)}`
  );
});

app.get('/logout', (req, res) => {
  req.session.destroy(() => {
    res.redirect('/login');
  });
});

app.get('/games', isAuthenticated, async (req, res) => {
  try {
    const profile = await dbHelpers.getUserById(req.session.userId);
    res.render('games', {
      user: req.session.user,
      userId: req.session.userId,
      profile: profile || {
        username: req.session.user,
        wins: 0,
        losses: 0,
        bot_wins: 0,
        bot_losses: 0,
      },
      activeNav: 'games',
    });
  } catch (err) {
    console.error('Error loading /games:', err);
    res.status(500).send('Failed to load games page.');
  }
});

app.get('/play', isAuthenticated, (req, res) => {
  const mode = req.query.mode === 'pvp' ? 'pvp' : 'bot';
  const matchId = typeof req.query.matchId === 'string' ? req.query.matchId : '';
  const archetype = typeof req.query.archetype === 'string' ? req.query.archetype : 'random';
  const grade = typeof req.query.grade === 'string' ? req.query.grade : 'medium';

  if (mode === 'pvp' && !matchId) {
    return res.redirect('/games');
  }

  res.render('play', {
    user: req.session.user,
    userId: req.session.userId,
    activeNav: 'games',
    mode,
    matchId,
    archetype,
    grade,
  });
});

app.get('/inventory', isAuthenticated, async (req, res) => {
  try {
    await dbHelpers.ensureStarterInventory(req.session.userId);
    const profile = await dbHelpers.getUserById(req.session.userId);
    if (!profile) {
      return res.redirect('/logout');
    }
    const inventory = await dbHelpers.getUserInventoryMap(profile.id);
    const ownedSpecials = await dbHelpers.getFormbarSpecialOwnershipMap(profile.id);
    const chests = await dbHelpers.getFormbarChestCountForUser(profile.id);
    res.render('inventory', {
      user: req.session.user,
      userId: req.session.userId,
      activeNav: 'inventory',
      profile,
      inventory,
      ownedSpecials,
      chests,
      chestWeights: dbHelpers.CHEST_GRADE_WEIGHTS,
    });
  } catch (err) {
    console.error('Error loading /inventory:', err);
    res.status(500).send('Failed to load inventory.');
  }
});

app.get('/api/inventory', isAuthenticatedApi, async (req, res) => {
  try {
    await dbHelpers.ensureStarterInventory(req.session.userId);
    const profile = await dbHelpers.getUserById(req.session.userId);
    if (!profile) {
      return res.status(404).json({ ok: false, error: 'User not found.' });
    }
    const inventory = await dbHelpers.getUserInventoryMap(profile.id);
    const ownedSpecials = await dbHelpers.getFormbarSpecialOwnershipMap(profile.id);
    const chests = await dbHelpers.getFormbarChestCountForUser(profile.id);
    return res.json({
      ok: true,
      chests,
      inventory,
      ownedSpecials,
    });
  } catch (err) {
    console.error('Error loading /api/inventory:', err);
    return res.status(500).json({ ok: false, error: 'Failed to load inventory.' });
  }
});

app.post('/api/chests/open/start', isAuthenticatedApi, async (req, res) => {
  try {
    const result = await chestQuiz.startChestOpen(req, res);
    if (!result.ok) {
      const status = result.status || (result.chestConsumed ? 502 : 400);
      return res.status(status).json(result);
    }
    return res.json(result);
  } catch (err) {
    console.error('Error starting chest open:', err);
    return res.status(500).json({ ok: false, error: 'Failed to start chest open.' });
  }
});

app.post('/api/chests/open/answer', isAuthenticatedApi, async (req, res) => {
  try {
    const result = await chestQuiz.answerChestOpen(req, res);
    if (!result.ok) {
      return res.status(result.status || 400).json(result);
    }
    return res.json(result);
  } catch (err) {
    console.error('Error answering chest quiz:', err);
    return res.status(500).json({ ok: false, error: 'Failed to process chest quiz answer.' });
  }
});

// Legacy endpoint — blocked so clients cannot skip the QuizBank gate.
app.post('/api/chests/open', isAuthenticatedApi, (_req, res) => {
  return res.status(410).json({
    ok: false,
    error: 'Use POST /api/chests/open/start and /api/chests/open/answer.',
  });
});

app.get('/trade-up', isAuthenticated, async (req, res) => {
  try {
    await dbHelpers.ensureStarterInventory(req.session.userId);
    const profile = await dbHelpers.getUserById(req.session.userId);
    if (!profile) {
      return res.redirect('/logout');
    }
    const inventory = await dbHelpers.getUserInventoryMap(profile.id);
    const ownedSpecials = await dbHelpers.getFormbarSpecialOwnershipMap(profile.id);
    res.render('trade-up', {
      user: req.session.user,
      userId: req.session.userId,
      activeNav: 'inventory',
      profile,
      inventory,
      ownedSpecials,
    });
  } catch (err) {
    console.error('Error loading /trade-up:', err);
    res.status(500).send('Failed to load trade-up.');
  }
});

app.post('/api/trade-up/start', isAuthenticatedApi, async (req, res) => {
  try {
    const result = await tradeUp.startTradeUp(req, res);
    if (!result.ok) {
      const status = result.status || (result.partsConsumed ? 502 : 400);
      return res.status(status).json(result);
    }
    return res.json(result);
  } catch (err) {
    console.error('Error starting trade-up:', err);
    return res.status(500).json({ ok: false, error: 'Failed to start trade-up.' });
  }
});

app.post('/api/trade-up/answer', isAuthenticatedApi, async (req, res) => {
  try {
    const result = await tradeUp.answerTradeUp(req, res);
    if (!result.ok) {
      return res.status(result.status || 400).json(result);
    }
    return res.json(result);
  } catch (err) {
    console.error('Error answering trade-up quiz:', err);
    return res.status(500).json({ ok: false, error: 'Failed to process trade-up answer.' });
  }
});

app.get('/profile', isAuthenticated, async (req, res) => {
  try {
    const profile = await dbHelpers.getUserById(req.session.userId);
    if (!profile) {
      return res.redirect('/logout');
    }
    const matches = await dbHelpers.getRecentMatches(profile.id, 25);
    const totalPvp = profile.wins + profile.losses;
    const winRate = totalPvp > 0 ? Math.round((profile.wins / totalPvp) * 100) : 0;

    res.render('profile', {
      user: req.session.user,
      userId: req.session.userId,
      activeNav: 'profile',
      profile,
      totalPvp,
      winRate,
      matches,
      tokenData: req.session.token || {},
    });
  } catch (err) {
    console.error('Error loading /profile:', err);
    res.status(500).send('Failed to load profile.');
  }
});

app.get('/teacher', isAuthenticated, requireTeacherPage, (req, res) => {
  res.render('teacher', {
    user: req.session.user,
    userId: req.session.userId,
    activeNav: 'teacher',
  });
});

app.get('/api/teacher/settings', isAuthenticatedApi, requireTeacherApi, async (req, res) => {
  try {
    const userId = req.session.userId;
    const activeClass = await chestQuiz.resolveSessionActiveClass(req);
    const scopeKey = scopeKeyForClass(activeClass);
    const perm = await resolveTeacherClassEditPermission(req, activeClass);
    const classSettings = await getEffectiveClassSettings(activeClass);
    const quizBypassEnabled = await getTeacherQuizBypass(userId);
    const specialUnlockAll = await getTeacherSpecialUnlockAll(userId);

    return res.json({
      user: req.session.user,
      activeClass,
      scopeKey,
      canEditClassSettings: perm.canEditClassSettings,
      isApiKeyOwner: perm.isApiKeyOwner,
      isClassOwner: perm.isClassOwner,
      isTeacherInClass: perm.isTeacherInClass,
      classEditBlockedReason: perm.classEditBlockedReason,
      quizOverrideEnabled: Boolean(classSettings.quizOverrideEnabled),
      quizOverrideUrl: classSettings.quizOverrideUrl || '',
      allPlayersQuizBypass: Boolean(classSettings.allPlayersQuizBypass),
      quizBypassEnabled: Boolean(quizBypassEnabled),
      specialUnlockAll: Boolean(specialUnlockAll),
    });
  } catch (err) {
    console.error('[API] GET /api/teacher/settings error:', err);
    return res.status(500).json({ error: 'Failed to load teacher settings' });
  }
});

app.post('/api/teacher/test-quiz-url', isAuthenticatedApi, requireTeacherApi, async (req, res) => {
  try {
    const url = String(req.body?.url || '').trim();
    const result = await fetchQuestionsFromOverrideUrl({ url, count: 1, testOnly: true });
    const sample = result.questions[0];
    return res.json({
      ok: true,
      count: result.questions.length,
      scope: result.scope || null,
      sampleQuestion: {
        prompt: sample.prompt,
        answers: sample.answers,
        correctIndex: sample.correctIndex,
        correctAnswer: sample.correctAnswer,
      },
    });
  } catch (err) {
    const status = err.status || 400;
    return res.status(status).json({
      ok: false,
      error: err.message || 'Failed to verify QuizBank URL',
      code: err.code || 'QUIZ_URL_TEST_FAILED',
    });
  }
});

app.post('/api/teacher/grant-chests', isAuthenticatedApi, requireTeacherApi, async (req, res) => {
  try {
    const quantity = Number(req.body?.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      return res.status(400).json({
        ok: false,
        error: 'Enter a whole number of chests between 1 and 100.',
      });
    }

    const formbarUserId = await chestQuiz.ensureSessionFormbarId(req);
    if (formbarUserId == null) {
      return res.status(400).json({
        ok: false,
        error: 'Your account is missing a Formbar id. Re-login and try again.',
      });
    }

    if (!formbarInventory.isConfigured(formbarInventory.getConfig())) {
      return res.status(503).json({
        ok: false,
        error: 'Formbar chest inventory is not configured on this server.',
      });
    }

    const result = await dbHelpers.awardBladeChests({
      localUserId: req.session.userId,
      formbarUserId,
      quantity,
      source: 'teacher_grant',
      sourceKey: `teacher_grant:${req.session.userId}:${Date.now()}:${quantity}`,
    });

    if (!result.ok) {
      return res.status(502).json({
        ok: false,
        error: result.error || 'Failed to add Blade Chests to Formbar inventory.',
      });
    }

    const chests = await dbHelpers.getFormbarChestCountForUser(req.session.userId);
    return res.json({
      ok: true,
      granted: quantity,
      chests,
    });
  } catch (err) {
    console.error('[API] POST /api/teacher/grant-chests error:', err);
    return res.status(500).json({ ok: false, error: 'Failed to grant Blade Chests.' });
  }
});

app.post('/api/teacher/settings', isAuthenticatedApi, requireTeacherApi, async (req, res) => {
  try {
    const userId = req.session.userId;
    const body = req.body || {};
    const activeClass = await chestQuiz.resolveSessionActiveClass(req);
    const perm = await resolveTeacherClassEditPermission(req, activeClass);

    const quizBypassEnabled =
      body.quizBypassEnabled !== undefined ? Boolean(body.quizBypassEnabled) : true;
    const specialUnlockAll =
      body.specialUnlockAll !== undefined ? Boolean(body.specialUnlockAll) : false;

    let quizOverrideEnabled = false;
    let quizOverrideUrl = '';
    let allPlayersQuizBypass = false;

    if (perm.canEditClassSettings) {
      quizOverrideEnabled = Boolean(body.quizOverrideEnabled);
      quizOverrideUrl = String(body.quizOverrideUrl || '').trim();
      allPlayersQuizBypass = Boolean(body.allPlayersQuizBypass);

      if (quizOverrideUrl) {
        try {
          validateQuizOverrideUrl(quizOverrideUrl);
        } catch (err) {
          return res.status(400).json({ error: err.message });
        }
      }
      if (quizOverrideEnabled && !quizOverrideUrl) {
        return res
          .status(400)
          .json({ error: 'Please paste a QuizBank question pick API URL before enabling override.' });
      }
    }

    let effectiveClassSettings;
    let classSettingsSaved = false;
    if (perm.canEditClassSettings) {
      effectiveClassSettings = await saveClassSettings({
        activeClass,
        quizOverrideEnabled,
        quizOverrideUrl,
        allPlayersQuizBypass,
        updatedBy: userId,
      });
      classSettingsSaved = true;
    } else {
      effectiveClassSettings = await getEffectiveClassSettings(activeClass);
    }

    const savedBypass = await setTeacherQuizBypass(userId, quizBypassEnabled);
    const savedSpecialUnlock = await setTeacherSpecialUnlockAll(userId, specialUnlockAll);

    return res.json({
      ok: true,
      activeClass,
      scopeKey: effectiveClassSettings.scopeKey,
      canEditClassSettings: perm.canEditClassSettings,
      classSettingsSaved,
      isApiKeyOwner: perm.isApiKeyOwner,
      classEditBlockedReason: perm.classEditBlockedReason,
      quizOverrideEnabled: Boolean(effectiveClassSettings.quizOverrideEnabled),
      quizOverrideUrl: effectiveClassSettings.quizOverrideUrl || '',
      allPlayersQuizBypass: Boolean(effectiveClassSettings.allPlayersQuizBypass),
      quizBypassEnabled: Boolean(savedBypass),
      specialUnlockAll: Boolean(savedSpecialUnlock),
    });
  } catch (err) {
    console.error('[API] POST /api/teacher/settings error:', err);
    return res.status(500).json({ error: 'Failed to save teacher settings' });
  }
});

// Socket.IO client to Formbar.js API (status/logging only)
if (FORMBAR_API_URL && API_KEY && API_KEY !== 'your_api_key') {
  const formbarSocket = ioClient(FORMBAR_API_URL, {
    extraHeaders: {
      api: API_KEY,
    },
    reconnectionAttempts: 5,
  });

  formbarSocket.on('connect', () => {
    console.log('Connected to Formbar API');
  });

  formbarSocket.on('disconnect', () => {
    console.log('Disconnected from Formbar API');
  });

  formbarSocket.on('connect_error', (err) => {
    console.warn('Formbar API socket connection warning:', err.message);
  });

  formbarSocket.on('setClass', (classId) => {
    console.log('Formbar active class:', classId ?? null);
    if (classId != null) {
      formbarSocket.emit('classUpdate');
    }
  });

  formbarSocket.on('classUpdate', (classroomData) => {
    if (classroomData) {
      console.log(
        'Formbar class update:',
        classroomData.className || classroomData.id || classroomData
      );
    }
  });
}

// Start server after DB schema and game manager initialize
async function start() {
  await dbHelpers.initSchema();
  await attachGameServer(io, dbHelpers);

  if (formbarInventory.isConfigured(formbarInventory.getConfig())) {
    formbarInventory.verifyInventoryPermissions().catch((err) => {
      console.warn('Formbar permission check failed:', err.message);
    });
  }

  server.listen(PORT, () => {
    console.log(`Art of the Blade server running at http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
