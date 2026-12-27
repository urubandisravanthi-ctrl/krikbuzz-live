// Checks the required contract against a real server on a random port.
const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const { createApp } = require('../src/app');

let app;
let base;
let port;
let token;

test.before(async () => {
  app = createApp({ dbFile: ':memory:', intervalMs: 0, env: {}, llm: null });
  port = await app.listen(0);
  base = `http://localhost:${port}/api`;
});
test.after(() => app.close());

async function call(method, path, body, auth) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

// Collects WebSocket messages until `count` balls have arrived.
function balls(since, count, onOpen) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws?matchId=demo&since=${since}`);
    const got = [];
    ws.on('open', () => onOpen?.());
    ws.on('error', reject);
    ws.on('message', (data) => {
      const m = JSON.parse(data);
      if (m.type !== 'ball') return;
      got.push(m.seq);
      if (got.length === count) { ws.close(); resolve(got); }
    });
  });
}

test('health', async () => {
  assert.deepStrictEqual((await call('GET', '/health')).body, { status: 'ok' });
});

test('matches lists the demo match', async () => {
  const { status, body } = await call('GET', '/matches');
  assert.strictEqual(status, 200);
  assert.strictEqual(body.matches[0].id, 'demo');
});

test('signup, login and server-side roles', async () => {
  const signup = await call('POST', '/auth/signup', { email: 'a@b.com', password: 'secret1', name: 'A', role: 'admin' });
  assert.strictEqual(signup.body.user.role, 'fan');
  token = (await call('POST', '/auth/login', { email: 'a@b.com', password: 'secret1' })).body.token;
  assert.ok(token);
  assert.strictEqual((await call('POST', '/matches/demo/simulate', {}, token)).status, 403);
  assert.strictEqual((await call('POST', '/matches/demo/simulate', {})).status, 401);
  const admin = (await call('POST', '/auth/login', { email: 'admin@krikbuzz.test', password: 'Admin@12345' })).body.token;
  assert.strictEqual((await call('POST', '/matches/demo/simulate', {}, admin)).status, 200);
});

test('predictions lock, reject duplicates and are scored', async () => {
  const send = (over, bucket) => call('POST', '/matches/demo/predictions', { innings: 1, over, bucket }, token);
  assert.strictEqual((await send(1, '0-5')).status, 409); // over 1 has started
  assert.strictEqual((await send(2, '0-5')).status, 201);
  assert.strictEqual((await send(2, '11+')).status, 409);
  assert.strictEqual((await send(3, 'lots')).status, 400);
  for (let i = 0; i < 30; i++) app.step({ batRuns: 0, extra: null, wicket: false });
  const board = (await call('GET', '/matches/demo/leaderboard')).body.leaderboard;
  assert.strictEqual(board[0].points, 10);
});

test('balls since seq, and WebSocket replay comes before live balls in order', async () => {
  const all = (await call('GET', '/matches/demo/balls?since=0')).body.balls.map((b) => b.seq);
  const since = all.at(-4);
  const later = (await call('GET', `/matches/demo/balls?since=${since}`)).body.balls;
  assert.deepStrictEqual(later.map((b) => b.seq), all.slice(-3));
  const got = await balls(since, 5, () => { app.step(); app.step(); });
  assert.deepStrictEqual(got, [1, 2, 3, 4, 5].map((n) => since + n));
});

test('chat: moderation 422 and rate limit 429', async () => {
  const say = (text) => call('POST', '/matches/demo/chat', { text }, token);
  assert.strictEqual((await say('great shot')).status, 201);
  assert.strictEqual((await say('you idiot')).status, 422);
  for (let i = 0; i < 3; i++) await say('go hawks');
  assert.strictEqual((await say('go hawks')).status, 429);
});

test('ask answers from data and refuses the rest', async () => {
  const ask = async (question) => (await call('POST', '/matches/demo/ask', { question })).body;
  assert.match((await ask('who is the top scorer?')).answer, /Top scorer/);
  assert.strictEqual((await ask('what is the weather?')).answered, false);
});
