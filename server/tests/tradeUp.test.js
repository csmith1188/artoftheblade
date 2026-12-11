const { describe, it, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDb = path.join(
  os.tmpdir(),
  `artoftheblade-tradeup-${process.pid}-${Date.now()}.db`
);
process.env.DATABASE_FILE = tmpDb;

const dbHelpers = require('../db');
const tradeUp = require('../tradeUp');
const chestQuiz = require('../chestQuiz');

const {
  TRADE_UP_COUNT,
  nextTradeGrade,
  lowestGradeAmong,
  parseItemIds,
  startTradeUp,
  answerTradeUp,
} = tradeUp;

describe('tradeUp grade helpers', () => {
  it('nextTradeGrade walks low → medium → high → special', () => {
    assert.equal(nextTradeGrade('low'), 'medium');
    assert.equal(nextTradeGrade('medium'), 'high');
    assert.equal(nextTradeGrade('high'), 'special');
    assert.equal(nextTradeGrade('special'), null);
    assert.equal(nextTradeGrade('nope'), null);
  });

  it('lowestGradeAmong uses the floor of mixed grades', () => {
    assert.equal(lowestGradeAmong(['high', 'low', 'medium']), 'low');
    assert.equal(lowestGradeAmong(['high', 'medium']), 'medium');
    assert.equal(lowestGradeAmong(['high']), 'high');
    assert.equal(lowestGradeAmong([]), null);
  });

  it('parseItemIds requires exactly 10 ids', () => {
    assert.deepEqual(parseItemIds(null).error, 'itemIds must be an array of 10 part ids.');
    assert.match(parseItemIds(['a']).error, /exactly 10/);
    const ids = Array.from({ length: TRADE_UP_COUNT }, (_, i) => `part-${i}`);
    assert.deepEqual(parseItemIds(ids), ids);
  });
});

describe('tradeUp inventory consume', () => {
  before(async () => {
    await dbHelpers.initSchema();
    await dbHelpers.seedItems();
  });

  after(async () => {
    await new Promise((resolve) => dbHelpers.db.close(resolve));
    try {
      fs.unlinkSync(tmpDb);
    } catch {
      // ignore
    }
  });

  it('consumeInventoryItems removes tallied quantities', async () => {
    const user = await dbHelpers.upsertUser({
      username: 'tradeup-consume',
      formbarId: null,
    });
    // Avoid starter part ids so quantities are exact.
    const a = 'layer-attack-col1-low';
    const b = 'disk-attack-col0-medium';
    await dbHelpers.addItemToInventory(user.id, a, 8);
    await dbHelpers.addItemToInventory(user.id, b, 3);

    const itemIds = [a, a, a, a, a, a, a, b, b, b];
    assert.equal(itemIds.length, 10);

    const result = await dbHelpers.consumeInventoryItems(user.id, itemIds);
    assert.equal(result.ok, true);
    assert.equal(result.consumed[a], 7);
    assert.equal(result.consumed[b], 3);

    const map = await dbHelpers.getUserInventoryMap(user.id);
    assert.equal(map[a], 1);
    assert.equal(map[b], undefined);
  });

  it('consumeInventoryItems fails when quantity is insufficient', async () => {
    const user = await dbHelpers.upsertUser({
      username: 'tradeup-short',
      formbarId: null,
    });
    const id = 'driver-defense-col0-high';
    await dbHelpers.addItemToInventory(user.id, id, 2);
    const itemIds = Array(10).fill(id);
    const result = await dbHelpers.consumeInventoryItems(user.id, itemIds);
    assert.equal(result.ok, false);
    assert.match(result.error, /Not enough/);
    const map = await dbHelpers.getUserInventoryMap(user.id);
    assert.equal(map[id], 2);
  });

  it('startTradeUp consumes parts and wrong answer fails without grant', async () => {
    const user = await dbHelpers.upsertUser({
      username: 'tradeup-quiz',
      formbarId: null,
    });
    const fuel = 'layer-attack-col0-low';
    await dbHelpers.addItemToInventory(user.id, fuel, 12);
    const itemIds = Array(10).fill(fuel);

    const bypassMock = mock.method(chestQuiz, 'shouldBypassQuiz', async () => false);
    const questionMock = mock.method(chestQuiz, 'loadPreparedQuestion', async () => ({
      scope: 'test',
      question: {
        id: 1,
        prompt: '2+2?',
        choices: ['3', '4', '5'],
        correctIndex: 1,
      },
    }));

    const req = {
      session: { userId: user.id, activeTradeUp: null },
      body: { itemIds },
    };
    const res = { locals: {} };

    const started = await startTradeUp(req, res);
    assert.equal(started.ok, true);
    assert.equal(started.done, false);
    assert.equal(started.targetGrade, 'medium');
    assert.equal(started.lowestGrade, 'low');
    assert.ok(started.sessionId);
    assert.equal(req.session.activeTradeUp.targetGrade, 'medium');

    const mapAfterConsume = await dbHelpers.getUserInventoryMap(user.id);
    assert.equal(mapAfterConsume[fuel], 2);

    const wrong = await answerTradeUp(
      {
        session: req.session,
        body: { sessionId: started.sessionId, choiceIdx: 0 },
      },
      res
    );
    // Session was consumed by wrong path — need a fresh start for correct path.
    assert.equal(wrong.ok, true);
    assert.equal(wrong.failed, true);
    assert.equal(req.session.activeTradeUp, null);

    bypassMock.mock.restore();
    questionMock.mock.restore();
  });

  it('answerTradeUp grants medium on correct answer after start', async () => {
    const user = await dbHelpers.upsertUser({
      username: 'tradeup-correct',
      formbarId: null,
    });
    const fuel = 'disk-mobility-col1-low';
    await dbHelpers.addItemToInventory(user.id, fuel, 10);
    const itemIds = Array(10).fill(fuel);

    const bypassMock = mock.method(chestQuiz, 'shouldBypassQuiz', async () => false);
    const questionMock = mock.method(chestQuiz, 'loadPreparedQuestion', async () => ({
      scope: 'test',
      question: {
        id: 2,
        prompt: 'Capital of France?',
        choices: ['Paris', 'Lyon', 'Nice'],
        correctIndex: 0,
      },
    }));

    const req = {
      session: { userId: user.id, activeTradeUp: null },
      body: { itemIds },
    };
    const res = { locals: {} };
    const started = await startTradeUp(req, res);
    assert.equal(started.ok, true);

    const answered = await answerTradeUp(
      {
        session: req.session,
        body: { sessionId: started.sessionId, choiceIdx: 0 },
      },
      res
    );
    assert.equal(answered.ok, true);
    assert.equal(answered.done, true);
    assert.equal(answered.failed, false);
    assert.equal(answered.targetGrade, 'medium');
    assert.equal(answered.item.grade, 'medium');
    assert.ok(answered.item.id);

    const map = await dbHelpers.getUserInventoryMap(user.id);
    assert.equal(map[fuel], undefined);
    assert.equal(map[answered.item.id], answered.quantity);

    bypassMock.mock.restore();
    questionMock.mock.restore();
  });

  it('startTradeUp rejects unknown / empty selection early', async () => {
    const user = await dbHelpers.upsertUser({
      username: 'tradeup-bad',
      formbarId: null,
    });
    const req = {
      session: { userId: user.id, activeTradeUp: null },
      body: { itemIds: Array(10).fill('not-a-real-part') },
    };
    const result = await startTradeUp(req, { locals: {} });
    assert.equal(result.ok, false);
    assert.match(result.error, /Unknown part/);
  });
});
