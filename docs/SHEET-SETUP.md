# Google Sheet Setup — single source of truth

One spreadsheet (or three, as today) drives the whole site. This is the
canonical guide for what each tab must look like, how the site reads it, and
what the admin UI writes back.

## Current sheet IDs (already wired)

| Tab(s) | Sheet ID | Feeds |
|---|---|---|
| `gid=0` (Events) | `16kLww8NzN7nKozbTrGiDabN5nz3fEBKup4OL3HHCank` | `/`, `/events/[slug]`, sitemap |
| `Brand` / `Artist` / `Playbook` / `Influencer` | `1TNe_WmpZD-kc-exx4g0Jbw4k9Pu8OFpwbj14B7tyR5E` | `/collaboration/*` |
| `Category` / `Activation` | `1Z89zT2GJMLYnNZUgeeqwnfk0ApvqgU2pf6Jdn_ld8IQ` | `/portfolio/*` |

You can consolidate into ONE spreadsheet later; the only change needed is
swapping the ID in `wrangler.jsonc` vars + `.env` — the tab names are what
matter, not which file they live in.

## Sharing & access

- **Reading (site build + admin preview):** the tab must be accessible via
  *File → Share → Anyone with the link → Viewer*. The CSV export uses the
  public gviz endpoint — that's what `toGoogleSheetCsvUrl()` generates.
- **Editing (admin popups):** create a Google Cloud service account
  (IAM & Admin → Service Accounts → Keys → JSON), then File → Share → add
  `client_email@…iam.gserviceaccount.com` as **Editor** on each sheet. Paste
  the whole JSON key file into `GOOGLE_SERVICE_ACCOUNT_JSON`:
  `npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON`

## Tab schemas (header row must match EXACTLY)

### Events (`gid=0`)

```
Event | Type | Category | Date | Location | Venue | Footfall | Audience Scale | Format | Relevant Brand Partnership Categories | About the event | Remark | Event Flyer
```

- **Event** — required. Title; blank + all-blank rows are dropped as ghost rows.
- **Type** — the filter vocabulary (chips under [TYPE]).
- **Category** — display grouping on cards.
- **Date** — free text; the lifecycle engine parses:
  - `Sunday, 15 November 2026` (best — enables Active/History)
  - `15 November 2026` / `November 15 2026` (also day-precision)
  - `December 2026` (month-precision → Upcoming/History, never Active)
  - `TBA` / `TBD` → Tentative
  - ordinal suffixes (`06th June 2026`) are normalized automatically.
- **Remark** — contains `Tentative` / `TBD` / `TBC` → Tentative regardless of date.
- **Event Flyer** — URL; literal `N/A` is hidden.
- Optional future columns are ignored; **duplicate headers fail the import** —
  fix the sheet rather than expect a rename.

### Brand / Artist / Playbook / Influencer tabs

```
Brand:     Brand Name | Category | About Brand | Link
Artist:    Artist | Type | Genre | About the Artist | Instagram Follower | Instagram Link | Other Link | Deck Link | Previous Brand Collaboration
Playbook:  Category | Context | Playbook_URL | Status
Influencer: Influencer Name | Category | About | Niche | Tier | Reach | Handle | Instagram Link | Portfolio Link
```

### Portfolio `Category` tab

```
Category | Execution_Count | Context | Category_URL | Status
```

### Portfolio `Activation` tab

```
Title | Category | Location | Date | Type | ImageURL | Result | Cost | Engagement | Audience | Footfall | About | PresentationURL
```

- Same project under two categories = keep ONE row (the sync drops identical
  repeats loudly; owner decision 2026-12-10).
- Adding an **Order** column (number per row) is the future home of admin
  drag-sequencing — create it now and the admin UI will use it when write-back
  lands.

## How edits flow

1. **Sheet editor** (the old way): works as always; site picks it up on next
   build/sync.
2. **Admin popup** (`/admin`): writes the single cell via the Sheets API —
   the sheet is always the master, the admin is a friendly viewport.
3. **Publish → Site**: rebuilds the three generated JSONs from live sheets,
   commits them to GitHub (visible diff), dispatches the Cloudflare deploy,
   and mirrors the same JSON into D1 as a backup (see `docs/D1-BACKUP.md`).

## Health checklist (when something looks stale)

1. Visit the gviz CSV URL in a browser — do you see the rows you expect?
   (Stale CSV is a Google-side cache: re-publishing the sheet or waiting a few
   minutes resolves it; nothing to fix client-side.)
2. `/admin` → Load Latest: does the admin preview agree with the sheet?
3. `/admin` → Validate: duplicate titles/slugs + parse warnings show here.
4. GitHub: did the last `chore(data): admin publish …` commit land?
5. `/health` on the site worker shows which credentials the admin has.
