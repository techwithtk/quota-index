-- One row per contributor, tool, plan, window kind and week. A resubmission replaces the row.
CREATE TABLE points (
  contributor_hash     TEXT    NOT NULL,  -- SHA-256 of the random id the CLI generated; never shown
  tool                 TEXT    NOT NULL,  -- claude-code | codex
  plan                 TEXT    NOT NULL,
  plan_source          TEXT    NOT NULL,  -- log | declared
  win                  TEXT    NOT NULL,  -- weekly | 5h
  week                 TEXT    NOT NULL,  -- Monday (UTC) of the week the window started
  pct_used             REAL    NOT NULL,
  pct_resolution       REAL    NOT NULL,
  other_use            TEXT    NOT NULL,  -- yes | no | unsure
  calls                INTEGER NOT NULL,
  tokens_all           INTEGER NOT NULL,
  tokens_no_cache_read INTEGER NOT NULL,
  tokens_output        INTEGER NOT NULL,
  tokens_json          TEXT    NOT NULL,  -- {model: {input, cache_write, cache_read, output}}
  client               TEXT    NOT NULL,
  received_day         TEXT    NOT NULL,  -- YYYY-MM-DD only
  PRIMARY KEY (contributor_hash, tool, plan, win, week)
);
CREATE INDEX points_series ON points (win, tool, plan, week);

-- Rate limiting. key = SHA-256(salt + day + client IP); rows older than 2 hours are deleted.
CREATE TABLE rate (
  key  TEXT    NOT NULL,
  hour INTEGER NOT NULL,
  n    INTEGER NOT NULL,
  PRIMARY KEY (key, hour)
);
