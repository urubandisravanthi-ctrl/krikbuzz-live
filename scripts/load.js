// 50 live clients: does every ball reach every client within 1 second?
// Usage: node scripts/load.js https://your-app.onrender.com [clients] [seconds]
const WebSocket = require('ws');

const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const count = Number(process.argv[3]) || 50;
const seconds = Number(process.argv[4]) || 30;
const url = `${base.replace(/^http/, 'ws')}/ws?matchId=demo`;

const seen = new Map(); // seq -> arrival times
let open = 0;
let failed = 0;
const sockets = Array.from({ length: count }, () => {
  const ws = new WebSocket(url);
  ws.on('open', () => { open += 1; });
  ws.on('error', () => { failed += 1; });
  ws.on('message', (data) => {
    const m = JSON.parse(data);
    if (m.type === 'ball') seen.set(m.seq, [...(seen.get(m.seq) || []), Date.now()]);
  });
  return ws;
});

setTimeout(() => {
  // Skip the first and last ball: clients may still be connecting or closing.
  const rows = [...seen.values()].slice(1, -1);
  const complete = rows.filter((t) => t.length === count).length;
  const spread = Math.max(0, ...rows.map((t) => Math.max(...t) - Math.min(...t)));
  console.log(`connected ${open}/${count}, errors ${failed}`);
  console.log(`balls ${rows.length}, delivered to all clients ${complete}`);
  console.log(`worst gap between first and last client: ${spread} ms`);
  sockets.forEach((ws) => ws.terminate());
  process.exit(rows.length && complete === rows.length && spread < 1000 ? 0 : 1);
}, seconds * 1000);
