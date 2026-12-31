import generatedEvents from '../data/events.generated.json';
import { MONTHS, getUniqueLocations, normalizeEvents, groupEventsByLifecycle, computeLifecycle, parseEventDate, isImageUrl } from './events-core.js';
import { toGoogleSheetCsvUrl } from './google-sheet-url.js';
import { parseCsvRows } from './csv.js';

const sheetInputUrl = import.meta.env.GOOGLE_SHEET_CSV_URL ?? import.meta.env.PUBLIC_GOOGLE_SHEET_CSV_URL;
const SHEET_CSV_URL = toGoogleSheetCsvUrl(sheetInputUrl);

let cachedEvents;

/**
 * D1-as-master build path (owner model 2026-12-11): the site build reads the
 * events table through Cloudflare's D1 REST API. Requires D1_REST_BASE
 * (https://api.cloudflare.com/client/v4/accounts/<acct>/d1/database/<db-id>)
 * + CLOUDFLARE_API_TOKEN env vars at build time. No creds / any failure →
 * silent skip, sheet + generated.json fallbacks stay intact.
 */
async function fetchD1Events() {
  const restBase = String(import.meta.env.D1_REST_BASE ?? '').trim().replace(/\/$/, '');
  // NOTE: deliberately NOT named CLOUDFLARE_API_TOKEN — wrangler reserves that
  // var for its own deploy auth and refuses OAuth login when it is present.
  const token = String(import.meta.env.D1_REST_TOKEN ?? '').trim();
  if (!restBase || !token) {
    throw new Error('D1_REST_BASE / CLOUDFLARE_API_TOKEN not configured — D1 build source disabled.');
  }
  const response = await fetch(`${restBase}/query`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sql: "SELECT * FROM events WHERE deleted_at IS NULL ORDER BY order_index ASC, updated_at DESC" }),
  });
  if (!response.ok) {
    throw new Error(`D1 query failed: ${response.status}`);
  }
  const payload = await response.json();
  const rows = payload?.result?.[0]?.results;
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('D1 returned no events.');
  }
  return rows.map((dbRow) => ({
    Event: dbRow.title,
    Type: dbRow.type,
    Category: dbRow.category,
    Date: dbRow.date_display,
    Location: dbRow.location,
    Venue: dbRow.venue,
    Footfall: dbRow.footfall,
    'Audience Scale': dbRow.audience_scale,
    Format: dbRow.format,
    'Relevant Brand Partnership Categories': dbRow.partnership_categories,
    'About the event': dbRow.about,
    Remark: dbRow.remark,
    'Event Flyer': dbRow.flyer_media_key ? `r2:${dbRow.flyer_media_key}` : dbRow.media_url,
    slug: dbRow.slug,
    links: dbRow.links ?? '[]',
    is_hero: dbRow.is_hero ?? 0,
    hero_rank: dbRow.hero_rank ?? null,
  }));
}

async function fetchSheetEvents() {
  if (!SHEET_CSV_URL) {
    return [];
  }

  const response = await fetch(SHEET_CSV_URL);
  if (!response.ok) {
    throw new Error(`Could not fetch Google Sheet CSV. Status: ${response.status}`);
  }

  const csvText = await response.text();
  // Strict parse keeps build behavior identical to the sync scripts: blank
  // trailing columns are dropped, duplicate meaningful headers fail loudly,
  // unnamed data columns are reported instead of silently renamed.
  const parsed = parseCsvRows(csvText, { context: 'Events sheet' });

  return normalizeEvents(parsed.rows);
}

export async function getEvents() {
  if (cachedEvents) {
    return cachedEvents;
  }

  // 1. D1 master (when build credentials exist) — this is the owner's primary
  //    editing surface; it must win over the sheet.
  try {
    const d1Rows = await fetchD1Events();
    const d1Events = normalizeEvents(d1Rows);
    if (d1Events.length > 0) {
      cachedEvents = d1Events;
      return cachedEvents;
    }
  } catch (error) {
    console.warn('D1 events source unavailable, trying sheet.', error instanceof Error ? error.message : error);
  }

  // 2. Live sheet (legacy import master).
  try {
    const sheetEvents = await fetchSheetEvents();
    if (sheetEvents.length > 0) {
      cachedEvents = sheetEvents;
      return cachedEvents;
    }
  } catch (error) {
    console.warn('Falling back to generated JSON event data.', error);
  }

  // 3. Last committed JSON.
  cachedEvents = normalizeEvents(generatedEvents);
  return cachedEvents;
}

export { MONTHS, getUniqueLocations, groupEventsByLifecycle, computeLifecycle, parseEventDate, isImageUrl };