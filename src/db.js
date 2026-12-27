// Storage: SQLite, built into Node (node:sqlite).
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      pass TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'fan');
    CREATE TABLE IF NOT EXISTS balls (
      match_id TEXT NOT NULL, seq INTEGER NOT NULL, game INTEGER NOT NULL,
      innings INTEGER NOT NULL, over INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (match_id, seq));
    CREATE INDEX IF NOT EXISTS balls_innings ON balls (match_id, game, innings, over);
    CREATE TABLE IF NOT EXISTS predictions (
      user_id INTEGER NOT NULL, match_id TEXT NOT NULL, game INTEGER NOT NULL,
      innings INTEGER NOT NULL, over INTEGER NOT NULL, bucket TEXT NOT NULL, points INTEGER,
      UNIQUE (user_id, match_id, game, innings, over));
    CREATE TABLE IF NOT EXISTS chat (
      id INTEGER PRIMARY KEY, match_id TEXT NOT NULL, user_id INTEGER NOT NULL,
      name TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  return db;
}

module.exports = { openDb };
