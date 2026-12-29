import { DatabaseSync } from 'node:sqlite';

// Holds numbers, tool names, titles and folder names. Never prompts, replies,
// commands, tool output or file contents.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, offset INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  id TEXT PRIMARY KEY, project TEXT, title TEXT, title_rank INTEGER DEFAULT 0, branch TEXT,
  version TEXT, first_ts INTEGER, last_ts INTEGER, pr_url TEXT);
CREATE TABLE IF NOT EXISTS agents(
  id TEXT PRIMARY KEY, session_id TEXT, type TEXT, description TEXT, tool_use_id TEXT,
  finished INTEGER DEFAULT 0, first_ts INTEGER, last_ts INTEGER);
CREATE TABLE IF NOT EXISTS messages(
  id TEXT PRIMARY KEY, session_id TEXT, agent_id TEXT, ts INTEGER, model TEXT,
  input INTEGER, output INTEGER, cache_read INTEGER, cache_write INTEGER);
CREATE TABLE IF NOT EXISTS tools(
  id TEXT PRIMARY KEY, session_id TEXT, agent_id TEXT, name TEXT,
  ts INTEGER, called_ts INTEGER, end_ts INTEGER, error INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS events(
  id TEXT PRIMARY KEY, session_id TEXT, ts INTEGER, kind TEXT);
CREATE TABLE IF NOT EXISTS issues(kind TEXT PRIMARY KEY, count INTEGER);
CREATE INDEX IF NOT EXISTS m_s ON messages(session_id, ts);
CREATE INDEX IF NOT EXISTS m_t ON messages(ts);
CREATE INDEX IF NOT EXISTS t_s ON tools(session_id, ts);
CREATE INDEX IF NOT EXISTS e_s ON events(session_id, ts);
CREATE INDEX IF NOT EXISTS a_s ON agents(session_id);
`;

export function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
  db.exec(SCHEMA);
  return db;
}
