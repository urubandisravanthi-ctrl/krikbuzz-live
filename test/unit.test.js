const test = require('node:test');
const assert = require('node:assert');
const c = require('../src/cricket');
const ai = require('../src/ai');

const dot = { batRuns: 0, extra: null, wicket: false };

test('prediction buckets and points', () => {
  assert.deepStrictEqual([0, 5, 6, 10, 11].map(c.bucketFor), ['0-5', '0-5', '6-10', '6-10', '11+']);
  assert.strictEqual(c.pointsFor('6-10', '6-10'), 10);
  assert.strictEqual(c.pointsFor('0-5', '6-10'), 3);
  assert.strictEqual(c.pointsFor('0-5', '11+'), 0);
});

test('wides and no-balls add a run but not a ball', () => {
  const { state } = c.applyBall(c.newInnings(), { batRuns: 0, extra: 'wide', wicket: false });
  assert.deepStrictEqual([state.runs, state.legalBalls], [1, 0]);
});

test('over completes after six legal balls', () => {
  let state = c.newInnings();
  let ball;
  for (let i = 0; i < 6; i++) ({ state, ball } = c.applyBall(state, dot));
  assert.strictEqual(ball.overComplete, true);
  assert.strictEqual(ball.score.overs, '1.0');
});

test('ten wickets end the innings and the chase gets a target', () => {
  let state = c.newInnings();
  for (let i = 0; i < 10; i++) state = c.applyBall(state, { batRuns: 0, extra: null, wicket: true }).state;
  assert.ok(c.inningsOver(state));
  assert.strictEqual(c.nextInnings(state).target, 1);
});

test('AI commentary that invents facts is rejected', () => {
  const ball = { batter: 'Arjun Rao', bowler: 'Harsh Gupta', batRuns: 1, wicket: false };
  assert.ok(ai.isGrounded('Arjun Rao nudges it and scampers across.', ball));
  for (const line of ['That is his 50th run!', 'SIX! Into the stands.', 'He is out!', 'Kiran Reddy would be proud.']) {
    assert.ok(!ai.isGrounded(line, ball), line);
  }
});

test('ask refuses what the data cannot answer, even with a model saying otherwise', async () => {
  const eager = async () => 'score';
  const result = await ai.askMatch(eager, 'Who will win?', () => []);
  assert.strictEqual(result.answered, false);
});

test('ask takes its numbers from the balls', async () => {
  const { ball } = c.applyBall(c.newInnings(), { batRuns: 4, extra: null, wicket: false });
  const result = await ai.askMatch(null, 'Who is the top scorer?', () => [ball]);
  assert.match(result.answer, /Arjun Rao \(4 off 1\)/);
});

test('abuse is blocked without a model', async () => {
  assert.strictEqual(await ai.isAbusive(null, 'you are an idiot'), true);
  assert.strictEqual(await ai.isAbusive(null, 'what a shot'), false);
});
