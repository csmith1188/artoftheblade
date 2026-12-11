const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  mediumUpgradeChance,
  highUpgradeChance,
  nextGrade,
  shouldOfferUpgrade,
  shouldOfferSpecial,
  prepareServerQuestion,
  prepareMasteryQuestion,
  sanitizeQuestionForClient,
} = require('../chestQuiz');
const { normalizeSingleQuizQuestion } = require('../quizbank-client');

describe('chest upgrade odds', () => {
  it('matches CHEST_LADDER_WEIGHTS for medium and high offers', () => {
    assert.equal(mediumUpgradeChance(), 0.28);
    assert.equal(highUpgradeChance(), 6 / 28);
  });

  it('nextGrade walks low → medium → high', () => {
    assert.equal(nextGrade('low'), 'medium');
    assert.equal(nextGrade('medium'), 'high');
    assert.equal(nextGrade('high'), null);
  });

  it('shouldOfferUpgrade respects thresholds', () => {
    assert.equal(shouldOfferUpgrade('low', () => 0.279), true);
    assert.equal(shouldOfferUpgrade('low', () => 0.28), false);
    assert.equal(shouldOfferUpgrade('medium', () => 6 / 28 - 0.001), true);
    assert.equal(shouldOfferUpgrade('medium', () => 6 / 28), false);
    assert.equal(shouldOfferUpgrade('high', () => 0), false);
  });

  it('shouldOfferSpecial is 1/6 after High', () => {
    assert.equal(shouldOfferSpecial(() => 0), true);
    assert.equal(shouldOfferSpecial(() => 1 / 6 - 0.0001), true);
    assert.equal(shouldOfferSpecial(() => 1 / 6), false);
  });

  it('always-correct simulation approximates 72/22/5/1 with Special split', () => {
    const N = 30000;
    const counts = { low: 0, medium: 0, high: 0, special: 0 };
    let i = 0;
    const rng = () => {
      i += 1;
      const x = Math.sin(i * 12.9898) * 43758.5453;
      return x - Math.floor(x);
    };

    for (let n = 0; n < N; n++) {
      let grade = 'low';
      while (shouldOfferUpgrade(grade, rng)) {
        const nxt = nextGrade(grade);
        if (!nxt) break;
        grade = nxt;
      }
      if (grade === 'high' && shouldOfferSpecial(rng)) {
        counts.special += 1;
      } else {
        counts[grade] += 1;
      }
    }

    const pct = (g) => (counts[g] / N) * 100;
    assert.ok(Math.abs(pct('low') - 72) < 2.5, `low ~72 got ${pct('low')}`);
    assert.ok(Math.abs(pct('medium') - 22) < 2.5, `medium ~22 got ${pct('medium')}`);
    assert.ok(Math.abs(pct('high') - 5) < 2, `high ~5 got ${pct('high')}`);
    assert.ok(Math.abs(pct('special') - 1) < 1.2, `special ~1 got ${pct('special')}`);
  });
});

describe('quiz question prep', () => {
  it('shuffles answers and hides correctIndex from client', () => {
    const prepared = prepareServerQuestion({
      id: 1,
      prompt: '2+2?',
      answers: ['3', '4', '5'],
      correctIndex: 1,
    });
    assert.equal(prepared.choices.length, 3);
    assert.ok(prepared.choices.includes('4'));
    assert.equal(prepared.choices[prepared.correctIndex], '4');

    const client = sanitizeQuestionForClient(prepared);
    assert.equal(client.prompt, '2+2?');
    assert.deepEqual(client.choices, prepared.choices);
    assert.equal(client.correctIndex, undefined);
  });

  it('normalizes QuizBank-shaped polls', () => {
    const q = normalizeSingleQuizQuestion({
      question: 'Pick one',
      answers: [
        { text: 'A', correct: false },
        { text: 'B', correct: true },
      ],
    });
    assert.equal(q.prompt, 'Pick one');
    assert.equal(q.correctIndex, 1);
    assert.equal(q.correctAnswer, 'B');
  });

  it('prepareMasteryQuestion keeps attemptId and omits correctIndex', () => {
    const prepared = prepareMasteryQuestion({
      attemptId: 42,
      id: 7,
      prompt: 'Mastery q?',
      answers: ['A', 'B', 'C'],
    });
    assert.equal(prepared.attemptId, 42);
    assert.equal(prepared.choices.length, 3);
    assert.equal(prepared.correctIndex, undefined);

    const client = sanitizeQuestionForClient(prepared);
    assert.equal(client.attemptId, undefined);
    assert.equal(client.correctIndex, undefined);
  });
});
