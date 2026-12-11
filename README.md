# Warehouse47 Calendar

Astro app for browsing experiential events with brutalist monochrome styling and client-side filtering by location + month.

## Deployment (Cloudflare Workers Static Assets)

- Config: `wrangler.jsonc` — serves the built `dist/` from the edge; `not_found_handling: "404-page"` (requires `src/pages/404.astro`, built to `dist/404.html`).
- Local: `npm run cf:dev` (serves dist on a local workerd), `npm run deploy` (build + deploy), `npm run deploy:preview` (upload a preview version).
- First deploy must be run locally once (`npx wrangler deploy`, browser-login) to create the `w47-calendar` Worker; after that CI does it.
- CI: `.github/workflows/deploy-cloudflare.yml` — on push to `main` + manual dispatch. Required repo secrets:
  - `CLOUDFLARE_API_TOKEN` — Workers Scripts:Edit permission, scoped to the account.
  - `CLOUDFLARE_ACCOUNT_ID` — account GUID from the Cloudflare dashboard.
  - `PUBLIC_SITE_URL` — canonical origin (`https://calendar.warehouse47.com`).
- Custom domain (`calendar.warehouse47.com`) is deferred until the DNS zone moves to Cloudflare; until then everything serves from the `w47-calendar.<account>.workers.dev` URL — including the admin at `/admin`, which automatically becomes `calendar.warehouse47.com/admin` after the DNS cutover. Render (if connected separately) can keep serving in parallel.
- The worker additionally handles `/admin` + `/api/*` (and `/health`); all other routes are pure static assets.

## Admin UI (live at /admin)

- URL: <https://w47-calendar.empty-bar-0a9c.workers.dev/admin> (becomes `calendar.warehouse47.com/admin` when DNS moves). Source: `src/worker/index.js` + `src/worker/admin-html.js`.
- UX: **card boxes** per entry (not a spreadsheet) → **Open** opens a popup showing every field of that record (read-only today; editable once sheet credentials exist) → **drag ≡ handles** to reorder items (visual sequencing; the order write-back lands with sheet credentials). Load Latest / Validate / Publish → Site buttons run the same shared pipeline as the build.
- Secrets are already set on this worker: `ADMIN_TOKEN` (rotate: `npx wrangler secret put ADMIN_TOKEN`). Still missing (owner to add, then set `READ_ONLY`/`DRY_RUN` to `"0"` in wrangler.jsonc and redeploy):
  - `GITHUB_TOKEN` — fine-grained PAT with `contents:write` + `workflows:write` on `Warehouse-47/calendar` (enables real publishes).
  - `GOOGLE_SERVICE_ACCOUNT_JSON` — full JSON key of a service account added as **Editor** on all three sheets (enables popup edits + sequencing write-back).
- Safety: `READ_ONLY: "1"` blocks all `/api/edit` writes; `DRY_RUN: "1"` makes Publish a no-op that reports what it *would* write. Both flip to real mode together with the secrets.
- Credentials policy: sheet URLs are published/read-only CSVs; admin tokens and Google/GitHub credentials live ONLY in worker secrets — never in `PUBLIC_*` env vars, never in the client bundle.
- Docs: `docs/SHEET-SETUP.md` (tab schemas, sharing, edit flows, health checks) · `docs/D1-BACKUP.md` (optional same-origin snapshot layer; graceful no-op until created).

## Local development

- Copy `.env.example` to `.env`.
- Set `PUBLIC_SITE_URL` to the canonical production origin; it is required to generate canonical metadata and the sitemap. The build FAILS (with an actionable error) when it is missing or not an absolute http(s) URL — this is intentional so placeholder URLs never reach production. Current canonical origin: `https://calendar.warehouse47.com`. Set the same variable in your deployment build environment (CI secret or platform env vars; it must be present at build time, not runtime).
- Set `PUBLIC_GOOGLE_SHEET_CSV_URL` for runtime sheet fetch.
- Set `PUBLIC_COLLABORATION_SHEET_URL` for the Brand / Artist collaboration pages.
- Set `PUBLIC_INTEREST_APPS_SCRIPT_URL` to your Google Apps Script Web App URL for interest form submissions.
- Optional partner links for Seeding page:
	- `PUBLIC_BARCODE_DECK_URL`
	- `PUBLIC_BARCODE_WEBSITE_URL`
	- `PUBLIC_RARE_CLUB_DECK_URL`
	- `PUBLIC_RARE_CLUB_WEBSITE_URL`
- Each link button is shown only when that specific URL is set.
- `/seeding` now covers seeding, amplification, and long-term creator collaboration briefs.
- `/seeding` also links to dedicated `/collaboration/brands`, `/collaboration/artists`, and `/collaboration/influencers` pages.
- You can use either a normal Google Sheets viewer/edit link or a direct CSV link.
- Run `npm run dev`.

## Interest capture (Attend / Associate / Seeding)

- Event detail pages include a popup `Register Interest` form with two flows:
	- `Attend`: attendee name, people count, travel origin, preferred update channel, contact detail.
	- `Associate`: brand details, brand category, contact details, deliverable mandate, approximate budget range, and notes.
- `/seeding` includes a dedicated lead form for seeding, amplification, and influencer marketing briefs.
- Forms submit JSON via `POST` to `PUBLIC_INTEREST_APPS_SCRIPT_URL`.
- Recommended Apps Script setup:
	- Publish as Web App with access allowed for anonymous submissions (or your desired auth model).
	- In `doPost(e)`, parse JSON and append rows to the target Google Sheet.
	- Use separate tabs or an `interestType` column to split Attend vs Associate vs Seeding entries.
	- Optional Script Property: `SEEDING_SHEET_NAME` (defaults to `Interest - Seeding`).
- Ready template is available at `scripts/interest-webhook.gs`.

## Data source

Expected Google Sheet columns:

- `Event`
- `Type` (filter vocabulary — drives the type filter chips)
- `Category` (display grouping — shown on cards + detail pages)
- `Date`
- `Location`
- `Venue`
- `Footfall`
- `Audience Scale` (normalised to `_normalized.scaleTier`)
- `Format`
- `Relevant Brand Partnership Categories`
- `About the event`
- `Remark` (sold-out/cancelled markers + TBC flags read from here)
- `Event Flyer`

CSV URL format example:

- `https://docs.google.com/spreadsheets/d/<SHEET_ID>/gviz/tq?tqx=out:csv&sheet=<TAB_NAME>`
- `https://docs.google.com/spreadsheets/d/<SHEET_ID>/edit?gid=0#gid=0`

## Collaboration sync pipeline

- The Brand and Artist pages read from a public Google Sheet with two tabs: `Brand` and `Artist`.
- Brand tab columns: `Brand Name`, `Category`, `About Brand`, `Link`.
- Artist tab columns: `Artist`, `Type`, `Genre`, `About the Artist`, `Instagram Follower`, `Instagram Link`, `Other Link`, `Deck Link`, `Previous Brand Collaboration`.
- Link buttons on Artist entries will show as: Instagram, Other (if provided), Deck (if provided).
- Link buttons on Brand entries will show as: Open Link.
- Run `npm run sync:collaboration:local` to read the URL from `.env` automatically.
- Run `npm run sync:collaboration` in CI or when env vars are already set.
- You can also override the URL directly: `node scripts/sync-collaboration.mjs --url "<sheet-link>"`.
- This writes normalized output to `src/data/collaboration.generated.json`.
- Runtime falls back to this JSON when live fetch is unavailable.

## JSON sync pipeline

- Run `npm run sync:events:local` to read URL from `.env` automatically.
- Run `npm run sync:events` in CI or when env vars are already set.
- You can also override URL directly: `node scripts/sync-events.mjs --url "<sheet-link>"`.
- This writes normalized output to `src/data/events.generated.json`.
- If output is unchanged, the script skips writing (faster local runs and cleaner CI commits).
- Runtime falls back to this JSON when live fetch is unavailable.

## GitHub Actions

Workflow: `.github/workflows/sync-events.yml`

- Triggers every 6 hours and on manual dispatch.
- Requires repo secret: `GOOGLE_SHEET_CSV_URL`.
- Commits updated `src/data/events.generated.json` automatically.

## Sitemap

- `/sitemap.xml` includes the live static pages, event detail pages, portfolio categories and activation reports, and collaboration collections.
- Event and portfolio detail URLs are derived from their generated JSON data so the sitemap stays aligned with the pages produced at build time. Collaboration collection URLs are listed explicitly.
- Set `PUBLIC_SITE_URL` to the canonical production origin when building. The sitemap fails clearly if it is missing or invalid rather than publishing placeholder URLs.

## Sync pipeline summary

| Data | Command | Source of truth | Output (fallback projection) |
|---|---|---|---|
| Events | `npm run sync:events` (CI) / `sync:events:local` | Google Sheet (Events tab) | `src/data/events.generated.json` |
| Collaboration | `npm run sync:collaboration` (CI) / `sync:collaboration:local` | Google Sheet (Brand/Artist/Playbook/Influencer tabs) | `src/data/collaboration.generated.json` |
| Portfolio | `npm run sync:portfolio` / `sync:portfolio:local` | Google Sheet (Category + Activation tabs) | `src/data/portfolio.generated.json` |

After syncing, run `npm run validate:data` (focused checks: unique slugs, required fields, CSV parsing edge cases) — non-zero exit on any failure, safe to wire into CI after sync and before build.

Sync behavior (all three scripts):

- **Validate before replace** — required fields and slug uniqueness are checked across the whole import; any failure exits non-zero and leaves the previous generated file untouched.
- **Atomic writes** — output is written to a `.tmp` file and renamed, so a crashed sync can never truncate published data.
- **Diff report** — the portfolio sync prints added/changed/removed rows (keyed by stable `rowId`) before replacing the file; events/collaboration only write when content changed.
- **Strict CSV parsing** (shared `src/lib/csv.js`, also used at build time): duplicate meaningful headers FAIL the import/sync instead of being silently renamed; blank trailing columns with no data are dropped (logged); blank headers with data are reported for editorial review.
- **Duplicate projects** — an activation listed twice under two categories (same project content) keeps its FIRST listing and logs a warning; delete the redundant sheet row to resolve. Two different projects colliding on a slug fail the sync.
- Credentials: sheet URLs are read-only published CSVs fetched server-side at sync/build time and are never bundled into client assets. The only client-facing credential, `PUBLIC_INTEREST_APPS_SCRIPT_URL`, is the public Apps Script endpoint for the interest form. Keep any future admin/Sheets-write credentials out of `PUBLIC_*` vars entirely.

## Recommended admin flow (proposed, not implemented)

Preview latest → Validate → Publish. Because Google Sheets is the single editorial master, an admin UI (if added later) should never become a second independently editable copy: edits write back to the sheet through an authenticated server-side integration (e.g. Google Sheets API with a service account in a server/Worker secret), then re-run the same sync + validation before publishing. Link checks should flag issues for review, never auto-rewrite links.
