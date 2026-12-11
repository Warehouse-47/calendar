# D1 snapshot backup — faster reads + sheet-outage resilience

## What it is (and is not)

D1 holds a **read-only projection** of the three generated JSON files that the
site builds from. Google Sheets stays the single editorial master — D1 is
never editable from the admin, never a second truth. Think of it as a
same-origin cache with history:

- **Quicker:** D1 reads from the edge in ~1ms (no Google handshake, no third
 -party latency), no gviz rate limits.
- **Backup:** if Google's CSV export stalls (it periodically does), the site
  build/admin can serve from the snapshot instead of failing.
- **Sync safety:** the snapshot is written by the same validated publish flow
  that commits to GitHub — so it always matches a real, validated import.

```
Sheet ──(validate)──> generated JSON ──> GitHub commit → site deploy
                                          └→ D1 mirror (same payload)
```

**STATUS 2026-12-10: DONE and LIVE.** Database `w47-calendar-backup`
(id `bf6734c3-8c5d-499a-8712-dff71bad5df0`), bound as `DB`, table created,
initial snapshots seeded (events/collaboration/portfolio). The steps below are
kept for reproduction on a fresh environment.

```sh
# 1. Create the database (APAC region recommended)
npx wrangler d1 create w47-calendar-backup
#    → note the database_id it prints

# 2. Create the table
npx wrangler d1 execute w47-calendar-backup --remote --command "
CREATE TABLE IF NOT EXISTS snapshots (
  section TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL
);"

# 3. Bind it to the worker (add to wrangler.jsonc):
#   "d1_databases": [
#     { "binding": "DB", "database_name": "w47-calendar-backup", "database_id": "<id>" }
#   ]
# 4. Deploy: npx wrangler deploy
```

Until step 3 is done, every D1 code path is a graceful no-op — the site and
admin behave exactly as today, and `/api/backup-status` reports
`configured: false`.

## How the snapshot fills

Every admin **Publish → Site** (after GitHub commits succeed) mirrors the same
validated JSON into D1. `DRY_RUN` publishes don't touch it. Manual fills are
possible too:

```sh
npx wrangler d1 execute w47-calendar-backup --remote --file=<snapshot.sql>
```

## Read paths that use it

| Endpoint | Purpose |
|---|---|
| `GET /api/backup-status` | Lists sections + when each was mirrored |
| `GET /api/backup/events` (also `collaboration`, `portfolio`) | Full snapshot JSON, same-origin |
| (future) build fallback | `src/lib/events.js` can try D1 before falling back to committed JSON — planned, not wired yet |

## Failure modes handled

| Symptom | Behaviour |
|---|---|
| Sheets CSV stalls at build time | Build falls back to committed JSON (existing behaviour) |
| Sheets CSV stalls in admin preview | Admin shows the error; the site itself keeps serving |
| D1 unavailable | `mirrorSnapshots` logs a warning; publish still succeeds |
| Payload corruption in D1 | `readSnapshot` returns null; callers fall back |

## Restore drill (if you ever need it)

1. `npx wrangler d1 execute w47-calendar-backup --remote --command "SELECT section, updated_at FROM snapshots"`
2. Compare timestamps against the GitHub commit history of `src/data/*.generated.json` —
   D1 never contains content that wasn't already committed to the repo.
