-- D1 migration 0002: event links + hero showcase (owner overhaul 2026-12-31).
--
-- 1) links = JSON array of { title, url } (up to 5 custom-titled links per
--    event: Instagram, Website, Venue, Deck, …). The legacy single deck URL
--    stays for back-compat: a row with media_url but no links still renders
--    its "Presentation Deck" button (deriveLinkList() at read time).
--
-- 2) Hero showcase: is_hero=1 + hero_rank selects which events sit in the
--    Showcase section on top of the homepage. A PARTIAL UNIQUE INDEX makes
--    two live events with the same position literally impossible at the DB
--    level (soft-deleted events release their rank automatically) — conflicts
--    return 409 naming the event that holds the slot.

ALTER TABLE events ADD COLUMN links TEXT NOT NULL DEFAULT '[]';
ALTER TABLE events ADD COLUMN is_hero INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN hero_rank INTEGER; -- NULL = auto-assign lowest free slot

-- Uniqueness lives ONLY on live, hero-flagged rows. deleted_at IS NULL keeps
-- hidden rows out of the constraint so restoring later never collides with a
-- newer event that took the slot.
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_hero_rank
  ON events (hero_rank)
  WHERE is_hero = 1 AND deleted_at IS NULL AND hero_rank IS NOT NULL;

INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (2, '2026-12-31');
