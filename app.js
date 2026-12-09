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
      req.session.user = userRecord.username;
      req.session.userId = userRecord.id;

      // Soft reconcile Formbar Blade Chests to match local authoritative count.
      if (userRecord.formbar_id != null) {
        dbHelpers
          .reconcileUserChests({
            localUserId: userRecord.id,
            formbarUserId: userRecord.formbar_id,
            localChests: userRecord.chests ?? 0,
          })
          .catch((err) => {
            console.error('Login Blade Chest reconcile failed:', err);
          });
      }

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
    res.render('inventory', {
      user: req.session.user,
      userId: req.session.userId,
      activeNav: 'inventory',
      profile,
      inventory,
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
    return res.json({
      ok: true,
      chests: profile.chests ?? 0,
      inventory,
    });
  } catch (err) {
    console.error('Error loading /api/inventory:', err);
    return res.status(500).json({ ok: false, error: 'Failed to load inventory.' });
  }
});

app.post('/api/chests/open', isAuthenticatedApi, async (req, res) => {
  try {
    const result = await dbHelpers.openChest(req.session.userId);
    if (!result.ok) {
      return res.status(400).json(result);
    }
    return res.json(result);
  } catch (err) {
    console.error('Error opening chest:', err);
    return res.status(500).json({ ok: false, error: 'Failed to open chest.' });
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
