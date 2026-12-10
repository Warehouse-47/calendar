# Warehouse47 Calendar

Astro app for browsing experiential events with brutalist monochrome styling and client-side filtering by location + month.

## Local development

- Copy `.env.example` to `.env`.
- Set `PUBLIC_SITE_URL` to the canonical production origin; it is required to generate canonical metadata and the sitemap.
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
- `Type`
- `Date`
- `Location`
- `Venue`
- `Footfall`
- `Format`
- `Relevant Brand Partnership Categories`
- `About the event`
- `Remark`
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
