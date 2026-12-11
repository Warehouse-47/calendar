/**
 * D1 snapshot layer — a READ-ONLY projection of the Google Sheets data.
 *
 * NOT a second editorial master: the only writer is the ADMIN publish flow.
 *   Sheet (master)  →  validate  →  src/data/*.generated.json  →  build/deploy
 *                                        └→ same JSON mirrored into D1 ┘
 *
 * Purpose: when Google's gviz/CSV endpoints stall or rate-limit, the site's
 * build-runtime fetch can fall back to this D1 snapshot (same-origin, fast,
 * no third-party dependency) instead of only the committed JSON files.
 *
 * Schema (run once — see docs/D1-BACKUP.md for the command):
 *   CREATE TABLE IF NOT EXISTS snapshots (
 *     section   TEXT PRIMARY KEY,         -- 'events' | 'collaboration' | 'portfolio'
 *     payload   TEXT NOT NULL,            -- the generated JSON, exactly as committed
 *     updated_at TEXT NOT NULL            -- ISO timestamp of the mirror write
 *   );
 */

const SNAPSHOT_SECTIONS = {
  events: 'src/data/events.generated.json',
  collaboration: 'src/data/collaboration.generated.json',
  portfolio: 'src/data/portfolio.generated.json',
};

/**
 * Mirror the freshly-built generated JSON into D1 (called by the publish
 * flow AFTER GitHub commits succeed). Never throws into the caller's success
 * path — a failed mirror shouldn't fail a publish; the next one heals it.
 */
export async function mirrorSnapshots(env, fileMap) {
  if (!env.DB) {
    return { mirrored: [], skipped: 'no D1 binding (DB)' };
  }

  const mirrored = [];
  for (const [section, fileName] of Object.entries(SNAPSHOT_SECTIONS)) {
    const content = fileMap.get(fileName);
    if (!content) continue;
    try {
      await env.DB.prepare(
        'INSERT INTO snapshots (section, payload, updated_at) VALUES (?1, ?2, ?3) ' +
          'ON CONFLICT (section) DO UPDATE SET payload = ?2, updated_at = ?3',
      )
        .bind(section, content, new Date().toISOString())
        .run();
      mirrored.push(section);
    } catch (error) {
      // Non-fatal: commit already succeeded; log observability-side.
      console.warn(`D1 mirror skipped for ${section}:`, error instanceof Error ? error.message : error);
    }
  }
  return { mirrored };
}

/**
 * Fetch a section snapshot. Builds an events-like array from the stored JSON
 * so src/lib consumers see the same shape as the generated files.
 */
export async function readSnapshot(env, section) {
  if (!env.DB) {
    return null;
  }
  try {
    const row = await env.DB.prepare('SELECT payload FROM snapshots WHERE section = ?1')
      .bind(section)
      .first();
    return row ? JSON.parse(row.payload) : null;
  } catch {
    return null;
  }
}
