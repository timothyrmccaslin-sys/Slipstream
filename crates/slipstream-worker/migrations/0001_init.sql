-- Slipstream API schema (D1 / SQLite).
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,               -- Twitch user id
  login TEXT NOT NULL UNIQUE,        -- lower-case Twitch login
  display_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,       -- unix seconds
  last_login_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cars (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  login TEXT NOT NULL UNIQUE,
  primary_color TEXT NOT NULL,
  secondary_color TEXT NOT NULL,
  number INTEGER NOT NULL CHECK (number BETWEEN 1 AND 99),
  helmet_primary TEXT NOT NULL,
  helmet_secondary TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS races (
  race_id TEXT PRIMARY KEY,          -- client-generated, makes POST /results idempotent
  track_id TEXT NOT NULL,
  track_name TEXT NOT NULL,
  laps INTEGER NOT NULL,
  entrants INTEGER NOT NULL,         -- including bots
  submitted_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- One row per human driver per race (bots are not stored).
CREATE TABLE IF NOT EXISTS race_results (
  race_id TEXT NOT NULL REFERENCES races(race_id),
  login TEXT NOT NULL,
  name TEXT NOT NULL,
  pos INTEGER NOT NULL,
  classified INTEGER NOT NULL,
  points INTEGER NOT NULL,
  best_lap_s REAL,
  PRIMARY KEY (race_id, login)
);
CREATE INDEX IF NOT EXISTS race_results_login ON race_results(login);
