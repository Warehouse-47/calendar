import slugify from 'slugify';
import { z } from 'zod';

export const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

const RawEventSchema = z.object({
  Event: z.any().optional(),
  Type: z.any().optional(),       // Column 2: Used for Filtering
  Category: z.any().optional(),     // Column 3: Used for Display
  Date: z.any().optional(),
  Location: z.any().optional(),
  Venue: z.any().optional(),
  'Audience Scale': z.any().optional(),
  Footfall: z.any().optional(),
  Format: z.any().optional(),
  'Relevant Brand Partnership Categories': z.any().optional(),
  'About the event': z.any().optional(),
  Remark: z.any().optional(),
  'Event Flyer': z.any().optional(),
});

const NormalizedEventSchema = z.object({
  slug: z.any().optional(),
  title: z.any().optional(),
  category: z.any().optional(),
  status: z.any().optional(),
  dateDisplay: z.any().optional(),
  dateUpper: z.any().optional(),
  locationDisplay: z.any().optional(),
  locationUpper: z.any().optional(),
  venue: z.any().optional(),
  footfall: z.any().optional(),
  format: z.any().optional(),
  partnershipCategories: z.any().optional(),
  about: z.any().optional(),
  remark: z.any().optional(),
  eventFlyer: z.any().optional(),
  links: z.any().optional(),
  is_hero: z.any().optional(),
  hero_rank: z.any().optional(),
  _normalized: z
    .object({
      dateStatus: z.any().optional(),
      cleanType: z.any().optional(),
      scaleTier: z.any().optional(),
      city: z.any().optional(),
      country: z.any().optional(),
      venue: z.any().optional(),
    })
    .optional(),
});

function text(value) {
  if (value === null || value === undefined) {
    return '';
  }

  return String(value).trim();
}

function textOrFallback(value, fallback) {
  const normalized = text(value);
  return normalized.length > 0 ? normalized : fallback;
}

function normalizeStatus(remark) {
  const remarkUpper = text(remark).toUpperCase();
  if (remarkUpper.includes('SOLD OUT') || remarkUpper.includes('CLOSED') || remarkUpper.includes('CANCELLED')) {
    return 'sold_out';
  }

  return 'open';
}

function isTbcOrTbd(value) {
  const upper = text(value).toUpperCase();
  return upper === 'TBC' || upper === 'TBD';
}

function normalizeDateStatus(dateValue, remark) {
  const dateText = text(dateValue);
  const remarkUpper = text(remark).toUpperCase();

  if (dateText.length === 0 || isTbcOrTbd(dateText) || remarkUpper.includes('TBC')) {
    return 'Not Confirmed';
  }

  return 'Confirmed';
}

function normalizeCity(locationValue) {
  const location = text(locationValue);
  if (location.length === 0 || isTbcOrTbd(location)) {
    return 'Location TBA';
  }

  const [city] = location.split(',');
  const cleanCity = text(city);
  return cleanCity.length > 0 ? cleanCity : 'Location TBA';
}

function normalizeCountry(locationValue) {
  const location = text(locationValue);
  if (location.length === 0 || isTbcOrTbd(location)) {
    return '';
  }

  const parts = location
    .split(',')
    .map((part) => text(part))
    .filter((part) => part.length > 0);

  if (parts.length < 2) {
    return '';
  }

  const country = parts[parts.length - 1];
  return isTbcOrTbd(country) ? '' : country;
}

function normalizeVenue(venueValue) {
  const venue = text(venueValue);
  if (venue.length === 0 || venue.toUpperCase() === 'TBC') {
    return 'Venue TBA';
  }

  return venue;
}

/** Known misspellings in the sheet's Audience Scale column → canonical tier.
 * Runs at the shared normalization choke-point so sheet, D1 and generated-JSON
 * paths all heal the same typo instead of multiplying filter options. */
function normalizeScale(scaleValue) {
  const scale = text(scaleValue);
  if (!scale) return scale;
  return scale.replace(/\bCULTURUAL\b/i, 'Cultural');
}

// --- Custom links (owner overhaul 2026-12-31) -------------------------------
// An event carries up to 5 custom-titled links (Instagram, Website, Venue,
// Deck, …) as a JSON array of { title, url }. The legacy single deck URL
// (media_url / 'Event Flyer' cell) back-compat-derives one extra link so
// pre-migration rows keep their deck button without an admin re-save.

// A cell that is blank / N/A / TBC-style placeholder carries no link.
function isNoLinkValue(value) {
  const upper = text(value).toUpperCase();
  return upper.length === 0 || /^(n\/a|tba|tbc|tbd)$/.test(upper);
}

/** External URL forms are acceptable; r2:<key> resolves to a public media
 *  URL upstream (same contract as eventFlyer). */
function isAcceptableLinkUrl(value) {
  const url = text(value);
  if (!url || isNoLinkValue(url)) return false;
  return /^https?:\/\//i.test(url) || /^r2:/i.test(url);
}

/** IMAGE-like URL heuristic (owner 2026-12-31): the sheet's Event Flyer
 *  column historically stored WEB PAGES (decks, Instagram profiles, hub
 *  pages) — 22 of 22 populated rows, zero actual image files. A webpage
 *  dropped into an <img> renders a broken glyph (the ORB-blocked "image not
 *  loading" case). Only extensions/content-hosts we KNOW serve pixels count
 *  as cover images; everything else stays link-only. R2 admin uploads always
 *  arrive as r2:<key> → trusted. */
export function isImageUrl(value) {
  const url = text(value);
  if (!url) return false;
  if (/^r2:/i.test(url)) return true;
  if (!/^https?:\/\//i.test(url)) return false;
  if (/\.(jpe?g|png|webp|gif|avif|bmp|svg)(\?|#|$)/i.test(url)) return true;
  // Known image-serving hosts (CDN-style URLs without file extensions).
  // Boundary includes '/' — the host is preceded by the protocol's '//'
  // (https://images…), which neither ^ nor \. matches.
  return /(^|\.|\/)(images\.unsplash\.com|pub-[a-f0-9]{32}\.r2\.dev|res\.cloudinary\.com|images\.ctfassets\.net|cdn\.shopify\.com|i\.imgur\.com)\//i.test(url);
}

/** Parse links input (JSON string OR already-parsed array) into validated
 *  [{ title, url }], max 5. Never throws — corrupt input degrades to []. */
export function parseLinksJson(raw, { max = 5 } = {}) {
  let parsed = raw;
  if (typeof parsed === 'string') {
    const listRaw = text(parsed);
    if (!listRaw || listRaw === '[]') return [];
    try {
      parsed = JSON.parse(listRaw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const out = [];
  for (const item of parsed) {
    if (out.length >= max) break;
    const entry = item && typeof item === 'object' ? item : {};
    const title = text(entry.title ?? entry.label ?? entry.name);
    const urlRaw = entry.url ?? entry.href ?? entry.link;
    // r2:<key> arrives as plain text; JSON-encoded r2 keys may carry the
    // raw key — accept both shapes so admin round-trips stay lossless.
    const url = /^r2:/i.test(text(urlRaw)) || isAcceptableLinkUrl(urlRaw) ? text(urlRaw) : '';
    if (!title || !url) continue;
    // Trailing duplicates (same URL twice) are noise — keep first.
    if (out.some((existing) => existing.url === url)) continue;
    out.push({ title, url });
  }
  return out;
}

var warnLinksOnce = false;

/** Raw sheet/DB link values (legacy single URL + new JSON column) → final
 *  list. Legacy URL derives "Presentation Deck" — the old button label — so
 *  pre-migration links survive without re-saving every row. */
export function deriveLinkList({ links, mediaUrl, flyerMediaKey } = {}) {
  const list = parseLinksJson(links);
  if (list.length > 0) return list;
  const legacy = text(flyerMediaKey) ? `r2:${text(flyerMediaKey)}` : text(mediaUrl);
  if (!isNoLinkValue(legacy) && isAcceptableLinkUrl(legacy)) {
    if (!warnLinksOnce) {
      warnLinksOnce = true;
      console.warn('[links] event carries a legacy single URL — deriveLinkList back-compat is active.');
    }
    return [{ title: 'Presentation Deck', url: legacy }];
  }
  return [];
}

function buildNormalizedFields({ date, type, scale, location, venue, remark }) {
  const fields = {
    dateStatus: normalizeDateStatus(date, remark),
    cleanType: textOrFallback(type, 'Uncategorized'),
    scaleTier: textOrFallback(normalizeScale(scale), 'Scale TBA'),
    city: normalizeCity(location),
    country: normalizeCountry(location),
    venue: normalizeVenue(venue),
  };
  // Range-filter key (owner 2026-12-31): 'YYYY-MM' from the parsed date;
  // null when unparseable/TBA (NOT CONFIRMED filter state covers those).
  const parsedDate = parseEventDate(date);
  fields.dateKey = parsedDate.date
    ? `${parsedDate.date.getUTCFullYear()}-${String(parsedDate.date.getUTCMonth() + 1).padStart(2, '0')}`
    : null;
  return fields;
}

/**
 * Derive `_normalized` outside this module (D1 read model). Same logic the
 * sheet path applies, so DB rows and sheet rows normalize identically.
 */
export function deriveNormalizedFields({ date, type, scale, location, venue, remark }) {
  return buildNormalizedFields({ date, type, scale, location, venue, remark });
}

// --- Event date parsing + lifecycle classification --------------------------
// Lifecycle (owner spec 2026-12-10):
//   ACTIVE    — confirmed date within the next 3 days (or today)
//   UPCOMING  — confirmed date in the future beyond 3 days
//   HISTORY   — confirmed date in the past
//   TENTATIVE — date is TBA/TBC or remark says TBD/Tentative (rest are upcoming)

/** Parse the free-form Date column ("Sunday, 15 November 2026", "December 2026",
 *  "06th June 2026", "TBA"). Returns { date: Date|null, precision: 'day'|'month'|'year'|null }. */
export function parseEventDate(raw) {
  const text = String(raw ?? '').trim();
  if (!text || /^(tba|tbd|tbc)$/i.test(text)) {
    return { date: null, precision: null };
  }

  const cleaned = text.replace(/(\d)(st|nd|rd|th)\b/gi, '$1').replace(/,/g, ' ');
  const monthNames = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';

  // "15 November 2026" / "November 15 2026" / "November 2026" / "2026"
  const dayMonthYear = new RegExp(`(\\d{1,2})\\s+(${monthNames})[a-z]*\\s+(\\d{4})`, 'i');
  const monthDayYear = new RegExp(`(${monthNames})[a-z]*\\s+(\\d{1,2})\\s+(\\d{4})`, 'i');
  const monthYear = new RegExp(`(${monthNames})[a-z]*\\s+(\\d{4})`, 'i');
  const bareYear = /^(\d{4})$/;

  let m = cleaned.match(dayMonthYear);
  if (m) {
    return checkedUtcDate(Number(m[3]), monthIndex(m[2]), Number(m[1]));
  }
  m = cleaned.match(monthDayYear);
  if (m) {
    return checkedUtcDate(Number(m[3]), monthIndex(m[1]), Number(m[2]));
  }
  m = cleaned.match(monthYear);
  if (m) {
    // Month-only precision: the event happens SOMETIME that month — treat as
    // UPCOMING/HISTORY by month-end vs month-start (never ACTIVE — too coarse).
    const year = Number(m[2]);
    const month = monthIndex(m[1]);
    if (month < 0 || year < 1970 || year > 2999) {
      return { date: null, precision: null };
    }
    return { date: new Date(Date.UTC(year, month, 1)), precision: 'month' };
  }
  m = cleaned.match(bareYear);
  if (m) {
    const year = Number(m[1]);
    if (year < 1970 || year > 2999) {
      return { date: null, precision: null };
    }
    return { date: new Date(Date.UTC(year, 0, 1)), precision: 'year' };
  }
  // Last resort: native parsing. Only trust it when the string contains a
  // real month token — bare junk ("Foo 2026") relies on locale-sensitive
  // Date behavior and produced nonsense like 2025-12-31 on IST hosts.
  if (!new RegExp(`(${monthNames})`, 'i').test(cleaned)) {
    return { date: null, precision: null };
  }
  const parsed = new Date(cleaned);
  return Number.isNaN(parsed.getTime()) ? { date: null, precision: null } : { date: parsed, precision: 'day' };
}

/**
 * Build a UTC date but REJECT rollover artifacts (31 February silently
 * becoming 3 March). If the calendar overflowed, the source date was invalid
 * — return null so the event classifies as TENTATIVE instead of lying.
 */
function checkedUtcDate(year, month, day) {
  if (month < 0 || year < 1970 || year > 2999 || day < 1 || day > 31) {
    return { date: null, precision: null };
  }
  const date = new Date(Date.UTC(year, month, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) {
    return { date: null, precision: null }; // rolled over — impossible date
  }
  return { date, precision: 'day' };
}

function monthIndex(name) {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  return months.indexOf(name.toLowerCase().slice(0, 3));
}

/** Classify one event for the homepage sections + admin badges.
 *  Owner overhaul 2026-12-31: the old ACTIVE bucket is GONE from the homepage
 *  — events within the window just fall in UPCOMING (the ≤3-day spec is not
 *  worth its own mostly-empty section). Hero-flagged events surface in the
 *  SHOWCASE section instead (the caller checks is_hero + hero_rank; a hero
 *  event may ALSO be live in these sections — dedupe is a UI concern). */
export function computeLifecycle(event, { now = new Date(), activeWindowDays = 3 } = {}) {
  const remark = String(event?.remark ?? '').toUpperCase();
  const remarkTentative = /TENTATIVE|TBD|TBC|SUBJECT TO CHANGE/.test(remark);
  const dateStatus = String(event?._normalized?.dateStatus ?? '').toLowerCase();
  const isTentative = dateStatus === 'not confirmed' || remarkTentative;

  const { date, precision } = parseEventDate(event?.dateDisplay);
  if (isTentative || !date) {
    return 'TENTATIVE';
  }

  const nowMs = now.getTime();
  if (precision === 'month' || precision === 'year') {
    // Coarse precision can never be ACTIVE.
    const monthEnd = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0, 23, 59, 59);
    return monthEnd >= nowMs - 24 * 3600 * 1000 ? 'UPCOMING' : 'HISTORY';
  }

  const diffDays = (date.getTime() - nowMs) / 86400000;
  if (diffDays < -1) {
    return 'HISTORY';
  }
  if (diffDays <= activeWindowDays) {
    return 'UPCOMING';
  }
  return 'UPCOMING';
}

/** Group events into the homepage sections. ACTIVE no longer exists as a
 *  section (owner 2026-12-31): near-date events classify as UPCOMING, so the
 *  map keeps the key (existing callers/destructures stay valid) but it stays
 *  permanently empty. */
export function groupEventsByLifecycle(events, options = {}) {
  const groups = { ACTIVE: [], UPCOMING: [], TENTATIVE: [], HISTORY: [] };
  for (const event of events) {
    groups[computeLifecycle(event, options)].push(event);
  }
  return groups;
}

function makeSlug(title, date, index) {
  const seed = `${title}-${date}`;
  const slug = slugify(seed, { lower: true, strict: true, trim: true });
  if (slug.length > 0) {
    return slug;
  }

  return `event-${index + 1}`;
}

// Ghost sheet rows (used-range padding from Google's gviz export) carry no real
// event data — only stray cell noise like 'N/A'. An event row must have a real
// Event title or, at minimum, real content beyond TBC/TBD placeholder text.
function isGhostEventRow(row) {
  const title = text(row.Event);
  if (title.length > 0) {
    return false;
  }

  return Object.values(row).every((value) => {
    const cell = text(value).toUpperCase();
    return cell.length === 0 || cell === 'N/A' || isTbcOrTbd(cell);
  });
}

export function normalizeEventRow(rawRow, index) {
  // Handle already normalized data
  if (rawRow && typeof rawRow === 'object' && ('title' in rawRow || 'dateDisplay' in rawRow)) {    const row = NormalizedEventSchema.parse(rawRow);
    const title = textOrFallback(row.title, `Untitled Event ${index + 1}`);
    const dateDisplay = textOrFallback(row.dateDisplay, 'TBA');
    const category = textOrFallback(row.category, 'GENERAL');
    const remark = text(row.remark);
    
    const normalized = buildNormalizedFields({
      date: dateDisplay,
      type: row._normalized?.cleanType ?? category,
      scale: row._normalized?.scaleTier,
      location: textOrFallback(row.locationDisplay, 'TBC'),
      venue: row._normalized?.venue ?? row.venue,
      remark,
    });
    // Range-filter key (same derivation as deriveNormalizedFields).
    {
      const parsedDate = parseEventDate(dateDisplay);
      normalized.dateKey = parsedDate.date
        ? `${parsedDate.date.getUTCFullYear()}-${String(parsedDate.date.getUTCMonth() + 1).padStart(2, '0')}`
        : null;
    }

    return {
      slug: textOrFallback(row.slug, makeSlug(title, dateDisplay, index)),
      title,
      category,
      status: normalizeStatus(remark),
      dateDisplay,
      dateUpper: dateDisplay.toUpperCase(),
      locationDisplay: textOrFallback(row.locationDisplay, 'TBC'),
      locationUpper: textOrFallback(row.locationUpper, 'TBC'),
      venue: text(row.venue),
      footfall: text(row.footfall),
      format: text(row.format),
      partnershipCategories: text(row.partnershipCategories),
      about: text(row.about),
      remark,
      eventFlyer: text(row.eventFlyer),
      // Custom links + hero showcase passthrough (already-normalized branch:
      // the D1 read model passes rowToEvent's PARSED array — encode back to
      // JSON so the final deriveLinkList() re-parse never stringifies an
      // array into "[object Object]" (the custom-links loss bug).
      links: Array.isArray(row.links) ? JSON.stringify(row.links) : text(row.links),
      is_hero: row.is_hero ? 1 : 0,
      hero_rank: row.hero_rank === null || row.hero_rank === undefined ? null : Number(row.hero_rank),
      _normalized: normalized,
    };
  }

  // PRIMARY FIX: Map based on your provided column order
  const row = RawEventSchema.parse(rawRow);

  const title = textOrFallback(row.Event, `Untitled Event ${index + 1}`);
  const dateDisplay = textOrFallback(row.Date, 'TBA');
  const locationDisplay = textOrFallback(row.Location, 'TBC');
  
  // Column 3 -> Display Category
  const category = textOrFallback(row.Category, 'GENERAL'); 
  
  // Column 2 -> Type (Used for Filtering via cleanType)
  const eventType = textOrFallback(row.Type, 'Uncategorized');
  
  const remark = text(row.Remark);
  
  const normalized = buildNormalizedFields({
    date: row.Date,
    type: eventType, // Map "Type" column to the filter logic
    scale: row['Audience Scale'],
    location: row.Location,
    venue: row.Venue,
    remark,
  });

  return {
    slug: makeSlug(title, dateDisplay, index),
    title,
    category, // Now correctly using "Category" column
    status: normalizeStatus(remark),
    dateDisplay,
    dateUpper: dateDisplay.toUpperCase(),
    locationDisplay,
    locationUpper: locationDisplay.toUpperCase(),
    venue: text(row.Venue),
    footfall: text(row.Footfall),
    format: text(row.Format),
    partnershipCategories: text(row['Relevant Brand Partnership Categories']),
    about: text(row['About the event']),
    remark,
    eventFlyer: text(row['Event Flyer']),
    // Raw sheet rows carry links as a JSON string; arrays (never produced by
    // this branch) would also be safely encoded.
    links: Array.isArray(row.links) ? JSON.stringify(row.links) : text(row.links),
    is_hero: row.is_hero ? 1 : 0,
    hero_rank: row.hero_rank === null || row.hero_rank === undefined ? null : Number(row.hero_rank),
    _normalized: normalized,
  };
}

export function normalizeEvents(rows) {
  const normalized = rows
    .filter((row) => row && typeof row === 'object')
    .filter((row) => !isGhostEventRow(row))
    .map((row, index) => normalizeEventRow(row, index))
    .filter((event) => event.title.length > 0);

  const seen = new Map();

  return normalized.map((event, index) => {
    const providedSlug = slugify(text(event.slug), { lower: true, strict: true, trim: true });
    const baseSlug = providedSlug || makeSlug(event.title, event.dateDisplay, index);
    const currentCount = seen.get(baseSlug) ?? 0;
    seen.set(baseSlug, currentCount + 1);

    const withSlug = currentCount === 0
      ? { ...event, slug: baseSlug }
      : { ...event, slug: `${baseSlug}-${currentCount + 1}` };
    // Final links shape: legacy single URL (media_url/eventFlyer) derives a
    // "Presentation Deck" entry unless a custom list exists. Every consumer
    // (homepage, detail page, live renderers) can just read event.links.
    return {
      ...withSlug,
      links: deriveLinkList({ links: withSlug.links, mediaUrl: withSlug.eventFlyer, flyerMediaKey: '' }),
    };
  });
}

export function getUniqueLocations(events) {
  return [...new Set(events.map((event) => event.locationUpper))]
    .filter((location) => location !== 'TBC' && location !== 'TBA' && location !== '')
    .sort((a, b) => a.localeCompare(b));
}
/**
 * Near-duplicate detection for editorial review: same normalized title AND
 * parseable dates within WINDOW_DAYS (or both unparseable) = likely the same
 * event imported twice. Returns groups of slugs to merge (first = keeper).
 * Exact slug dupes never reach here (normalizeEvents suffixes them), so this
 * catches the "-2/-3" clones while they are still distinct rows.
 */
const NEAR_DUP_WINDOW_DAYS = 45;

export function findNearDuplicateGroups(events, { windowDays = NEAR_DUP_WINDOW_DAYS } = {}) {
  const normTitle = (t) =>
    String(t ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

  const dayKey = (event) => {
    const { date, precision } = parseEventDate(event?.dateDisplay);
    if (!date || precision === null) return null;
    return Math.floor(date.getTime() / 86400000);
  };

  // Bucket by normalized title, then compare date keys inside each bucket.
  const buckets = new Map();
  for (const event of events) {
    const key = normTitle(event?.title);
    if (!key) continue;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(event);
  }

  const groups = [];
  for (const [, members] of buckets) {
    if (members.length < 2) continue;
    const remaining = [...members];
    while (remaining.length > 1) {
      const seed = remaining.shift();
      const seedDay = dayKey(seed);
      const cluster = [seed];
      for (let i = remaining.length - 1; i >= 0; i -= 1) {
        const otherDay = dayKey(remaining[i]);
        const bothUnknown = seedDay === null && otherDay === null;
        const withinWindow =
          seedDay !== null &&
          otherDay !== null &&
          Math.abs(seedDay - otherDay) <= windowDays;
        if (bothUnknown || withinWindow) {
          cluster.push(remaining.splice(i, 1)[0]);
        }
      }
      if (cluster.length > 1) groups.push(cluster);
    }
  }
  return groups;
}
