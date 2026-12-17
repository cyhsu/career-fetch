-- One row per UTC day. No IP, user agent or install id is ever stored.
CREATE TABLE IF NOT EXISTS installs (
  day TEXT PRIMARY KEY,
  n INTEGER NOT NULL DEFAULT 0
);
