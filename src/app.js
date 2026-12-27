// HTTP API, WebSocket hub and ball simulator in one Node process.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');
const { openDb } = require('./db');
const auth = require('./auth');
const cricket = require('./cricket');
const ai = require('./ai');

const MATCH_ID = 'demo';
const PUBLIC = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const KEEP_BALLS = 50000;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function createApp({ dbFile = 'data/krikbuzz.db', intervalMs = 2500, env = process.env, llm = ai.createLlm(env) } = {}) {
  const db = openDb(dbFile);
  const q = (sql) => db.prepare(sql);

  // ---------- setup ----------
  let secret = env.JWT_SECRET;
  if (!secret) {
    q('INSERT OR IGNORE INTO settings VALUES (?, ?)').run('secret', crypto.randomBytes(32).toString('hex'));
    secret = q('SELECT value FROM settings WHERE key = ?').get('secret').value;
  }
  function seed(email, password, name, role) {
    q('INSERT OR IGNORE INTO users (email, name, pass, role) VALUES (?, ?, ?, ?)').run(email, name, auth.hashPassword(password), role);
  }
  seed(env.ADMIN_EMAIL || 'admin@krikbuzz.test', env.ADMIN_PASSWORD || 'Admin@12345', 'Match Admin', 'admin');
  seed('fan@krikbuzz.test', 'Fan@12345', 'Demo Fan', 'fan');

  // Resume the match from the last stored ball, so a restart does not reset it.
  const lastRow = q('SELECT seq, data FROM balls WHERE match_id = ? ORDER BY seq DESC LIMIT 1').get(MATCH_ID);
  let seq = lastRow ? lastRow.seq : 0;
  let state = cricket.newInnings();
  if (lastRow) {
    const innings = q('SELECT data FROM balls WHERE match_id = ? AND game = ? AND innings = ? ORDER BY seq').all(MATCH_ID, JSON.parse(lastRow.data).game, JSON.parse(lastRow.data).innings).map((r) => JSON.parse(r.data));
    state = { ...cricket.newInnings(innings[0].game, innings[0].innings, innings[0].target) };
    for (const b of innings) state = cricket.applyBall(state, { batRuns: b.batRuns, extra: b.extra, wicket: b.wicket }).state;
  }
  let summary = null;
  let planned = []; // next few outcomes, with AI commentary when it arrives in time
  let writing = false;
  let aiDay = '';
  let aiCalls = 0;

  // ---------- realtime hub ----------
  const clients = new Set();
  function send(ws, text) {
    if (ws.readyState !== 1) return;
    if (ws.bufferedAmount > 8e6) return ws.terminate(); // drop a stuck client; it will replay on reconnect
    ws.send(text);
  }
  function broadcast(message) {
    const text = JSON.stringify(message); // serialise once for everyone
    for (const ws of clients) send(ws, text);
  }

  const ballsSince = (since) => q('SELECT data FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq').all(MATCH_ID, since).map((r) => JSON.parse(r.data));
  const inningsBalls = () => q('SELECT data FROM balls WHERE match_id = ? AND game = ? AND innings = ? ORDER BY seq').all(MATCH_ID, state.game, state.innings).map((r) => JSON.parse(r.data));

  const leaderboard = () => q(`
    SELECT u.id AS userId, u.name, SUM(p.points) AS points, COUNT(*) AS predictions
    FROM predictions p JOIN users u ON u.id = p.user_id
    WHERE p.match_id = ? AND p.points IS NOT NULL
    GROUP BY u.id ORDER BY points DESC, u.id LIMIT 50`).all(MATCH_ID).map((row, i) => ({ rank: i + 1, ...row }));

  function scoreOver(ball) {
    const runs = inningsBalls().filter((b) => b.over === ball.over).reduce((n, b) => n + b.runs, 0);
    const bucket = cricket.bucketFor(runs);
    const rows = q('SELECT rowid AS id, bucket FROM predictions WHERE match_id = ? AND game = ? AND innings = ? AND over = ? AND points IS NULL').all(MATCH_ID, ball.game, ball.innings, ball.over);
    const update = q('UPDATE predictions SET points = ? WHERE rowid = ?');
    for (const row of rows) update.run(cricket.pointsFor(row.bucket, bucket), row.id);
    broadcast({ type: 'over', innings: ball.innings, over: ball.over, runs, bucket });
    broadcast({ type: 'leaderboard', leaderboard: leaderboard() });
  }

  // Ask the model for upcoming lines in the background. The feed never waits for this.
  function planAhead() {
    while (planned.length < 8) planned.push({ outcome: cricket.randomOutcome(), line: null, asked: false });
    if (!llm || writing || !clients.size || planned[1].asked) return;
    const today = new Date().toISOString().slice(0, 10);
    if (today !== aiDay) { aiDay = today; aiCalls = 0; }
    if (aiCalls >= Number(env.LLM_COMMENTARY_PER_DAY || 200)) return;
    let preview = state;
    const slots = [];
    const balls = [];
    for (const slot of planned) {
      if (cricket.inningsOver(preview)) break;
      const next = cricket.applyBall(preview, slot.outcome);
      preview = next.state;
      slots.push(slot);
      balls.push(next.ball);
    }
    if (!slots.length) return;
    slots.forEach((s) => { s.asked = true; });
    writing = true;
    aiCalls += 1;
    ai.writeCommentary(llm, balls)
      .then((lines) => slots.forEach((s, i) => { s.line = lines[i]; }))
      .catch((err) => console.warn('commentary:', err.message))
      .finally(() => { writing = false; });
  }

  function step(forced) {
    if (cricket.inningsOver(state)) state = cricket.nextInnings(state);
    planAhead();
    const slot = planned.shift();
    const applied = cricket.applyBall(state, forced || slot.outcome);
    state = applied.state;
    seq += 1;
    const ball = { type: 'ball', seq, matchId: MATCH_ID, ...applied.ball };
    ball.commentary = (!forced && slot.line) || ai.templateCommentary(ball);
    ball.commentarySource = !forced && slot.line ? 'ai' : 'template';
    if (forced) planned = []; // the situation changed, so planned lines may be wrong
    q('INSERT INTO balls VALUES (?, ?, ?, ?, ?, ?)').run(MATCH_ID, seq, ball.game, ball.innings, ball.over, JSON.stringify(ball));
    broadcast(ball);
    if (ball.overComplete) scoreOver(ball);
    if (ball.inningsComplete) {
      summary = ai.inningsSummary(inningsBalls());
      broadcast({ type: 'summary', ...summary });
      planned = [];
    }
    if (seq % 1000 === 0) q('DELETE FROM balls WHERE match_id = ? AND seq <= ?').run(MATCH_ID, seq - KEEP_BALLS);
    return ball;
  }

  function matchInfo() {
    const next = cricket.inningsOver(state) ? cricket.nextInnings(state) : state;
    return {
      id: MATCH_ID,
      title: `${cricket.TEAMS[0].name} vs ${cricket.TEAMS[1].name}`,
      status: 'live',
      game: state.game,
      innings: state.innings,
      battingTeam: cricket.battingTeam(state).name,
      score: { runs: state.runs, wickets: state.wickets, overs: cricket.oversText(state.legalBalls), runRate: cricket.runRate(state.runs, state.legalBalls) },
      target: state.target,
      lastSeq: seq,
      // First over that can still be predicted.
      nextOver: nextOpenOver(next),
      summary,
    };
  }

  // Has any delivery (legal or not) been bowled in this over?
  const overStarted = (innings, over, game = state.game) => Boolean(q('SELECT 1 AS x FROM balls WHERE match_id = ? AND game = ? AND innings = ? AND over = ?').get(MATCH_ID, game, innings, over));

  function nextOpenOver(s) {
    let over = Math.floor(s.legalBalls / 6) + 1;
    if (overStarted(s.innings, over, s.game)) over += 1;
    if (over > cricket.MAX_OVERS) return { innings: s.innings === 1 ? 2 : 1, over: 1 };
    return { innings: s.innings, over };
  }

  // ---------- HTTP ----------
  const hits = new Map(); // userId -> recent chat times
  const attempts = new Map(); // ip -> recent login/ask times
  function limit(map, key, max, windowMs) {
    const now = Date.now();
    const recent = (map.get(key) || []).filter((t) => now - t < windowMs);
    if (recent.length >= max) throw new HttpError(429, 'Too many requests, slow down');
    recent.push(now);
    map.set(key, recent);
  }

  function userFrom(req) {
    const id = auth.readToken((req.headers.authorization || '').replace(/^Bearer /i, ''), secret);
    const user = id && q('SELECT id, email, name, role FROM users WHERE id = ?').get(id);
    if (!user) throw new HttpError(401, 'Please log in');
    return user;
  }

  const session = (user) => ({ token: auth.makeToken(user.id, secret), user: { id: user.id, email: user.email, name: user.name, role: user.role } });
  const str = (value, max) => (typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : null);

  const routes = {
    'GET health': () => ({ status: 'ok' }),

    'POST auth/signup': ({ body }) => {
      const email = str(body.email, 200)?.toLowerCase();
      const name = str(body.name, 50);
      const password = typeof body.password === 'string' && body.password.length >= 6 && body.password.length <= 200 ? body.password : null;
      if (!email || !/^\S+@\S+\.\S+$/.test(email) || !name || !password) throw new HttpError(400, 'Valid email, name and password (6+ characters) are required');
      if (q('SELECT 1 AS x FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'Email already registered');
      // Role is never read from the request: every signup is a fan.
      const { lastInsertRowid } = q('INSERT INTO users (email, name, pass) VALUES (?, ?, ?)').run(email, name, auth.hashPassword(password));
      return [201, session({ id: Number(lastInsertRowid), email, name, role: 'fan' })];
    },

    'POST auth/login': ({ body, req }) => {
      const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
      limit(attempts, `login:${ip}`, 60, 60000);
      const user = q('SELECT * FROM users WHERE email = ?').get(String(body.email || '').trim().toLowerCase());
      if (!user || !auth.checkPassword(String(body.password || '').slice(0, 200), user.pass)) throw new HttpError(401, 'Wrong email or password');
      return session(user);
    },

    'GET matches': () => ({ matches: [matchInfo()] }),
    'GET matches/:id': () => matchInfo(),
    'GET matches/:id/balls': ({ url }) => ({ balls: ballsSince(Number(url.searchParams.get('since')) || 0) }),
    'GET matches/:id/leaderboard': () => ({ leaderboard: leaderboard() }),
    'GET matches/:id/chat': () => ({ messages: q('SELECT id, name, text, at FROM chat WHERE match_id = ? ORDER BY id DESC LIMIT 50').all(MATCH_ID).reverse() }),

    'POST matches/:id/predictions': ({ body, req }) => {
      const user = userFrom(req);
      const innings = Number(body.innings);
      const over = Number(body.over);
      if (![1, 2].includes(innings) || !Number.isInteger(over) || over < 1 || over > cricket.MAX_OVERS || !cricket.BUCKETS.includes(body.bucket)) {
        throw new HttpError(400, 'Send innings (1 or 2), over (1-20) and bucket (0-5, 6-10 or 11+)');
      }
      const inningsDone = cricket.inningsOver(state);
      const past = innings < state.innings || (innings === state.innings && (inningsDone || over <= Math.floor(state.legalBalls / 6)));
      // After the second innings ends, predictions belong to the next game.
      const newGame = inningsDone && state.innings === 2;
      if (!newGame && (past || overStarted(innings, over))) throw new HttpError(409, 'Predictions for this over are locked');
      const game = newGame ? state.game + 1 : state.game;
      try {
        q('INSERT INTO predictions (user_id, match_id, game, innings, over, bucket) VALUES (?, ?, ?, ?, ?, ?)').run(user.id, MATCH_ID, game, innings, over, body.bucket);
      } catch (err) {
        if (/UNIQUE/.test(err.message)) throw new HttpError(409, 'You already predicted this over');
        throw err;
      }
      return [201, { prediction: { game, innings, over, bucket: body.bucket } }];
    },

    'POST matches/:id/chat': async ({ body, req }) => {
      const user = userFrom(req);
      const text = str(body.text, 300);
      if (!text) throw new HttpError(400, 'Message must be 1 to 300 characters');
      limit(hits, user.id, 5, 10000); // counted before moderation, so blocked messages count too
      if (await ai.isAbusive(llm, text)) throw new HttpError(422, 'Message blocked by moderation');
      const at = Date.now();
      const { lastInsertRowid } = q('INSERT INTO chat (match_id, user_id, name, text, at) VALUES (?, ?, ?, ?, ?)').run(MATCH_ID, user.id, user.name, text, at);
      const message = { id: Number(lastInsertRowid), name: user.name, text, at };
      broadcast({ type: 'chat', ...message });
      return [201, { message }];
    },

    'POST matches/:id/ask': async ({ body, req }) => {
      const question = str(body.question, 300);
      if (!question) throw new HttpError(400, 'Ask a question (up to 300 characters)');
      limit(attempts, `ask:${req.headers['x-forwarded-for'] || req.socket.remoteAddress}`, 30, 60000);
      return ai.askMatch(llm, question, inningsBalls);
    },

    'POST matches/:id/simulate': ({ body, req }) => {
      if (userFrom(req).role !== 'admin') throw new HttpError(403, 'Admins only');
      const extra = ['wide', 'noball'].includes(body.extra) ? body.extra : null;
      const batRuns = [0, 1, 2, 3, 4, 6].includes(body.runs) ? body.runs : null;
      const custom = batRuns !== null || extra || body.wicket === true;
      return { ball: step(custom ? { batRuns: batRuns || 0, extra, wicket: body.wicket === true && !extra } : undefined) };
    },
  };

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let data = '';
      req.on('data', (chunk) => {
        data += chunk;
        if (data.length > 10000) { reject(new HttpError(413, 'Body too large')); req.destroy(); }
      });
      req.on('end', () => {
        try {
          const body = data ? JSON.parse(data) : {};
          resolve(body && typeof body === 'object' ? body : {});
        } catch { reject(new HttpError(400, 'Invalid JSON')); }
      });
    });
  }

  function serveFile(pathname, res) {
    const file = path.join(PUBLIC, pathname === '/' ? 'index.html' : pathname);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Not found' }));
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'x-content-type-options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const reply = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify(data));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST' });
        return res.end();
      }
      if (!url.pathname.startsWith('/api/')) return serveFile(url.pathname, res);
      const parts = url.pathname.slice(5).split('/').filter(Boolean);
      let matchId = null;
      if (parts[0] === 'matches' && parts[1]) { matchId = parts[1]; parts[1] = ':id'; }
      const handler = routes[`${req.method} ${parts.join('/')}`];
      if (!handler) throw new HttpError(404, 'Not found');
      if (matchId && matchId !== MATCH_ID) throw new HttpError(404, 'Match not found');
      const body = req.method === 'POST' ? await readBody(req) : {};
      const result = await handler({ req, url, body });
      return Array.isArray(result) ? reply(...result) : reply(200, result);
    } catch (err) {
      if (!err.status) console.error(err);
      return reply(err.status || 500, { error: err.status ? err.message : 'Something went wrong' });
    }
  });

  // ---------- WebSocket: /ws?matchId=demo&since=<seq> ----------
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/ws' || url.searchParams.get('matchId') !== MATCH_ID) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      const since = url.searchParams.get('since');
      ws.alive = true;
      ws.on('pong', () => { ws.alive = true; });
      ws.on('error', () => ws.terminate());
      ws.on('close', () => clients.delete(ws));
      send(ws, JSON.stringify({ type: 'hello', lastSeq: seq }));
      // Replay and subscribe happen in one synchronous block: no ball can slip in
      // between them, so missed balls always arrive first, in order, with no gap.
      if (since !== null && since !== '') for (const ball of ballsSince(Number(since) || 0)) send(ws, JSON.stringify(ball));
      clients.add(ws);
    });
  });

  let ticker = null;
  let heartbeat = null;
  return {
    server,
    step,
    listen(port) {
      return new Promise((resolve) => server.listen(port, () => {
        if (intervalMs > 0) ticker = setInterval(() => { try { step(); } catch (err) { console.error(err); } }, intervalMs);
        heartbeat = setInterval(() => {
          for (const ws of clients) {
            if (!ws.alive) { ws.terminate(); continue; }
            ws.alive = false;
            ws.ping();
          }
        }, 30000);
        resolve(server.address().port);
      }));
    },
    close() {
      clearInterval(ticker);
      clearInterval(heartbeat);
      for (const ws of clients) ws.terminate();
      return new Promise((resolve) => { server.close(() => { db.close(); resolve(); }); server.closeAllConnections(); });
    },
  };
}

module.exports = { createApp };
