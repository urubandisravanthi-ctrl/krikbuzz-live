const { createApp } = require('./src/app');

const app = createApp({
  dbFile: process.env.DB_PATH || 'data/krikbuzz.db',
  intervalMs: Number(process.env.SIM_INTERVAL_MS) || 2500,
});

app.listen(Number(process.env.PORT) || 3000).then((port) => console.log(`Krikbuzz Live on http://localhost:${port}`));
