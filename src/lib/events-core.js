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

function buildNormalizedFields({ date, type, scale, location, venue, remark }) {
  return {
    dateStatus: normalizeDateStatus(date, remark),
    cleanType: textOrFallback(type, 'Uncategorized'),
    scaleTier: textOrFallback(normalizeScale(scale), 'Scale TBA'),
    city: normalizeCity(location),
    country: normalizeCountry(location),
    venue: normalizeVenue(venue),
  };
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

/** Classify one event for the homepage sections + admin badges. */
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
    return 'ACTIVE';
  }
  return 'UPCOMING';
}

/** Group events into the four homepage sections, ordered for display. */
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
  if (rawRow && typeof rawRow === 'object' && ('title' in rawRow || 'dateDisplay' in rawRow)) {
    const row = NormalizedEventSchema.parse(rawRow);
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

    if (currentCount === 0) {
      return { ...event, slug: baseSlug };
    }

    return { ...event, slug: `${baseSlug}-${currentCount + 1}` };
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
