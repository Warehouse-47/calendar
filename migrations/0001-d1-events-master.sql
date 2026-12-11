-- D1 editorial master schema (owner decision 2026-12-11: D1 becomes the master
-- for Events; Google Sheet demoted to optional import).
--
-- Design rules:
--  * Store the SOURCE vocabulary (the same column names the sheet used), NOT
--    derived fields. normalizeEventRow() in events-core.js re-derives
--    _normalized.* at read time, so the site's render code is untouched.
--  * Slug is the stable public key (routes, admin cards). Sheet order is an
--    import-time-only concept.
--  * `order_index` preserves explicit sequencing from the admin UI.
--  * `flyer_media_key` holds the R2 object key for images uploaded via the
--    admin; `media_url` holds an arbitrary external URL (past links). The site
--    resolves: flyer_media_key → public R2 URL first, else media_url.
--  * `deleted_at` = soft delete so publishes can exclude without losing data.

CREATE TABLE IF NOT EXISTS events (
  slug                TEXT PRIMARY KEY,
  title               TEXT NOT NULL,
  type                TEXT NOT NULL DEFAULT '',        -- filter vocabulary (sheet "Type")
  category            TEXT NOT NULL DEFAULT '',        -- display grouping (sheet "Category")
  date_display        TEXT NOT NULL DEFAULT '',        -- free text, lifecycle engine parses it
  location            TEXT NOT NULL DEFAULT '',
  venue               TEXT NOT NULL DEFAULT '',
  footfall            TEXT NOT NULL DEFAULT '',
  audience_scale      TEXT NOT NULL DEFAULT '',        -- sheet "Audience Scale"
  format              TEXT NOT NULL DEFAULT '',
  partnership_categories TEXT NOT NULL DEFAULT '',     -- sheet "Relevant Brand Partnership Categories"
  about               TEXT NOT NULL DEFAULT '',
  remark              TEXT NOT NULL DEFAULT '',
  media_url           TEXT NOT NULL DEFAULT '',        -- external image/flyer URL
  flyer_media_key     TEXT NOT NULL DEFAULT '',        -- R2 object key (admin uploads)
  order_index         INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  deleted_at          TEXT                             -- NULL = live
);

CREATE INDEX IF NOT EXISTS idx_events_order ON events (order_index, slug);

-- Import provenance: which sheet row (if any) seeded this event, so a future
-- sheet re-import can UPSERT without clobbering admin-made edits blindly.
CREATE TABLE IF NOT EXISTS events_import_meta (
  slug            TEXT PRIMARY KEY REFERENCES events(slug),
  source_sheet_id TEXT NOT NULL DEFAULT '',
  source_row      INTEGER NOT NULL DEFAULT 0,        -- sheet row number at import time
  imported_at     TEXT NOT NULL
);

-- Media library: every admin upload lands here first; events reference keys.
CREATE TABLE IF NOT EXISTS media (
  key         TEXT PRIMARY KEY,                      -- R2 object key, e.g. events/<slug>/<ts>-name.jpg
  bucket      TEXT NOT NULL,
  mime        TEXT NOT NULL DEFAULT '',
  size        INTEGER NOT NULL DEFAULT 0,
  label       TEXT NOT NULL DEFAULT '',              -- human caption set in admin
  created_at  TEXT NOT NULL
);

-- Schema version marker for future migrations.
CREATE TABLE IF NOT EXISTS schema_version (
  version    INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);
INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (1, '2026-12-11');
