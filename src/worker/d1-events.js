/**
 * D1 events master — CRUD + read models for the events table.
 *
 * D1 is the editorial master (owner decision 2026-12-11). This module:
 *  - maps DB rows ↔ the site's normalized event shape via normalizeEventRow
 *    (so render code keeps consuming the exact same shape);
 *  - stores SOURCE vocabulary (type/category/date_display/...), never derived
 *    fields — lifecycle, filters, slugs are re-derived at read time;
 *  - never throws on missing tables: every consumer degrades gracefully.
 */

import { deriveNormalizedFields, deriveLinkList, parseLinksJson } from '../lib/events-core.js';

const EVENT_COLUMNS = [
  'slug',
  'title',
  'type',
  'category',
  'date_display',
  'location',
  'venue',
  'footfall',
  'audience_scale',
  'format',
  'partnership_categories',
  'about',
  'remark',
  'media_url',
  'flyer_media_key',
  'links',
  'is_hero',
  'hero_rank',
  'order_index',
  'created_at',
  'updated_at',
  'deleted_at',
];

const EDITABLE_COLUMNS = new Set([
  'title',
  'type',
  'category',
  'date_display',
  'location',
  'venue',
  'footfall',
  'audience_scale',
  'format',
  'partnership_categories',
  'about',
  'remark',
  'media_url',
  'flyer_media_key',
  'links',
  'is_hero',
  'hero_rank',
  'order_index',
]);

export const MAX_EVENT_LINKS = 5;

function rowToEvent(dbRow) {
  // NormalizeD shape (title/dateDisplay/slug/…) so normalizeEventRow takes its
  // "already normalized" branch — the DB's stable slug survives verbatim there
  // (the raw branch re-derives slug from title+date, which broke admin-created
  // events with empty/TBD dates: api-smoke-test-event → api-smoke-test-event-tbd).
  const dateDisplay = String(dbRow.date_display ?? '').trim() || 'TBA';
  const remark = String(dbRow.remark ?? '').trim();
  return {
    slug: dbRow.slug,
    title: String(dbRow.title ?? '').trim(),
    category: String(dbRow.category ?? '').trim(),
    status: remark.toUpperCase().includes('SOLD OUT') || remark.toUpperCase().includes('CANCELLED') ? 'sold_out' : 'open',
    dateDisplay,
    dateUpper: dateDisplay.toUpperCase(),
    locationDisplay: String(dbRow.location ?? '').trim() || 'TBC',
    locationUpper: (String(dbRow.location ?? '').trim() || 'TBC').toUpperCase(),
    venue: String(dbRow.venue ?? '').trim(),
    footfall: String(dbRow.footfall ?? '').trim(),
    format: String(dbRow.format ?? '').trim(),
    partnershipCategories: String(dbRow.partnership_categories ?? '').trim(),
    about: String(dbRow.about ?? '').trim(),
    remark,
    eventFlyer: dbRow.flyer_media_key ? `r2:${dbRow.flyer_media_key}` : String(dbRow.media_url ?? '').trim(),
    _normalized: deriveNormalizedFields({
      date: dateDisplay,
      type: String(dbRow.type ?? '').trim(),
      scale: String(dbRow.audience_scale ?? '').trim(),
      location: String(dbRow.location ?? '').trim() || 'TBC',
      venue: String(dbRow.venue ?? '').trim(),
      remark,
    }),
    // passthroughs for admin/editing consumers
    type: String(dbRow.type ?? '').trim(),
    media_url: String(dbRow.media_url ?? '').trim(),
    flyer_media_key: String(dbRow.flyer_media_key ?? '').trim(),
    // Custom links: the canonical FINAL list for consumers (legacy single URL
    // derives a "Presentation Deck" entry when no custom list exists).
    links: deriveLinkList({
      links: String(dbRow.links ?? '').trim(),
      mediaUrl: String(dbRow.media_url ?? '').trim(),
      flyerMediaKey: String(dbRow.flyer_media_key ?? '').trim(),
    }),
    links_raw: String(dbRow.links ?? '[]').trim() || '[]',
    is_hero: dbRow.is_hero ? 1 : 0,
    hero_rank: dbRow.hero_rank === null || dbRow.hero_rank === undefined ? null : Number(dbRow.hero_rank),
    order_index: dbRow.order_index ?? 0,
    created_at: dbRow.created_at,
    updated_at: dbRow.updated_at,
    deleted_at: dbRow.deleted_at,
  };
}

function eventToDbValues(fields) {
  return {
    title: String(fields.title ?? '').trim(),
    type: String(fields.type ?? '').trim(),
    category: String(fields.category ?? '').trim(),
    date_display: String(fields.date_display ?? '').trim(),
    location: String(fields.location ?? '').trim(),
    venue: String(fields.venue ?? '').trim(),
    footfall: String(fields.footfall ?? '').trim(),
    audience_scale: String(fields.audience_scale ?? '').trim(),
    format: String(fields.format ?? '').trim(),
    partnership_categories: String(fields.partnership_categories ?? '').trim(),
    about: String(fields.about ?? '').trim(),
    remark: String(fields.remark ?? '').trim(),
    media_url: String(fields.media_url ?? '').trim(),
    flyer_media_key: String(fields.flyer_media_key ?? '').trim(),
  };
}

function makeSlug(title, existingSlugs) {
  const base =
    String(title ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'event';
  let slug = base;
  let n = 2;
  while (existingSlugs.has(slug)) {
    slug = `${base}-${n}`;
    n += 1;
  }
  existingSlugs.add(slug);
  return slug;
}

// --- Hero showcase (owner overhaul 2026-12-31) ------------------------------
// D1 enforces uniqueness via a partial unique index; these helpers make the
// API surface friendly: auto-assigning free ranks + 409s that name the
// conflicting event instead of leaking raw constraint errors.

/** Lowest positive integer not already held by a live hero event. */
function nextFreeRank(takenRanks) {
  let rank = 1;
  while (takenRanks.has(rank)) rank += 1;
  return rank;
}

/** Coerce + validate hero fields from an admin payload. Returns
 *  { is_hero, hero_rank } on success or { error, status } on rejection. */
function parseHeroFields(fields, { autoRank = null } = {}) {
  const isHero = fields.is_hero === undefined ? undefined : (fields.is_hero === true || fields.is_hero === 1 || String(fields.is_hero) === '1' ? 1 : 0);
  let heroRank = fields.hero_rank;
  if (heroRank !== undefined && heroRank !== null && String(heroRank).trim() !== '') {
    const num = Number(heroRank);
    if (!Number.isInteger(num) || num < 1) {
      return { error: 'hero_rank must be a positive integer (1, 2, 3…).', status: 400 };
    }
    heroRank = num;
  } else {
    heroRank = null;
  }
  if (isHero === 0) {
    // Un-flagging clears the slot so others can take it.
    return { is_hero: 0, hero_rank: null };
  }
  if (isHero === 1 && heroRank === null) {
    // Hero without explicit rank → auto-assign the lowest free slot when the
    // caller supplied it (updateEvent computes taken ranks; createEvent has
    // none — an event created with is_hero=1 but no rank is rejected with a
    // clear message instead of silently stacking on rank 1).
    if (autoRank) return { is_hero: 1, hero_rank: autoRank };
    return { error: 'is_hero=1 requires hero_rank (which showcase position, 1..N).', status: 400 };
  }
  return { is_hero: isHero ?? undefined, hero_rank: heroRank ?? undefined };
}

/** Build the links JSON column from an admin payload. Accepts either a JSON
 *  string (round-trip) or an array of { title, url }. Validates shape, cap,
 *  duplicate URLs. Returns { ok, value } or { ok: false, error, status }. */
function parseLinksField(raw) {
  if (raw === undefined) return { ok: true, skip: true };
  if (raw === null) return { ok: true, value: '[]' };
  let list = raw;
  if (typeof raw === 'string') {
    if (raw.trim() === '' || raw.trim() === '[]') return { ok: true, value: '[]' };
    try {
      list = JSON.parse(raw);
    } catch {
      return { ok: false, error: 'links must be a JSON array of { title, url } (or a valid JSON string).', status: 400 };
    }
  }
  if (!Array.isArray(list)) {
    return { ok: false, error: 'links must be an array of { title, url }, max 5.', status: 400 };
  }
  if (list.length > MAX_EVENT_LINKS) {
    return { ok: false, error: `Too many links (max ${MAX_EVENT_LINKS}, got ${list.length}).`, status: 400 };
  }
  const clean = [];
  for (const item of list) {
    const entry = item && typeof item === 'object' ? item : {};
    const title = String(entry.title ?? entry.label ?? '').trim();
    const url = String(entry.url ?? entry.href ?? '').trim();
    if (!title && !url) continue; // silently drop empty editor rows
    if (!title) return { ok: false, error: 'Every link needs a title (label shown on the button).', status: 400 };
    if (!/^https?:\/\//i.test(url) && !/^r2:/i.test(url)) {
      return { ok: false, error: `Link "${title}" needs an http(s):// or r2: URL.`, status: 400 };
    }
    if (clean.some((existing) => existing.url === url)) {
      return { ok: false, error: `Duplicate link URL: ${url}`, status: 409 };
    }
    clean.push({ title, url });
  }
  return { ok: true, value: JSON.stringify(clean) };
}

/**
 * All live events (deleted_at IS NULL), ordered by explicit order_index then
 * updated_at desc. Returns raw DB rows (not normalized).
 */
export async function listEventRows(env, { includeDeleted = false } = {}) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  try {
    const sql = includeDeleted
      ? 'SELECT * FROM events ORDER BY order_index ASC, updated_at DESC'
      : 'SELECT * FROM events WHERE deleted_at IS NULL ORDER BY order_index ASC, updated_at DESC';
    const { results } = await env.DB.prepare(sql).all();
    return { ok: true, rows: results ?? [] };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** One event (raw DB row) by slug, including soft-deleted. */
export async function getEventRow(env, slug) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  try {
    const row = await env.DB.prepare('SELECT * FROM events WHERE slug = ?1').bind(String(slug ?? '')).first();
    return row ? { ok: true, row } : { ok: false, error: `Event not found: ${slug}`, status: 404 };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Create an event. `fields` uses the DB column names (EDITABLE_COLUMNS).
 * Slug is derived from title; conflicts get numeric suffixes.
 */
export async function createEvent(env, fields) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  const values = eventToDbValues(fields);
  if (!values.title) return { ok: false, error: 'title is required.', status: 400 };

  // Custom links (validated before any write — fail-before-write).
  const linksResult = parseLinksField(fields?.links);
  if (linksResult.ok === false) return linksResult;
  const linksValue = linksResult.skip ? '[]' : linksResult.value;

  // Hero: creating directly into the showcase needs an explicit rank (the
  // normal flow is create-plain then flag via Edit, which auto-assigns).
  const heroResult = parseHeroFields(fields ?? {});
  if (heroResult.error) return heroResult;
  const isHero = heroResult.is_hero ?? 0;
  let heroRank = isHero ? (heroResult.hero_rank ?? null) : null;

  try {
    const { results } = await env.DB.prepare('SELECT slug FROM events').all();
    const existing = new Set((results ?? []).map((r) => r.slug));
    const slug = makeSlug(values.title, existing);
    const now = new Date().toISOString();

    if (isHero) {
      if (heroRank === null) {
        const takenRows = await env.DB.prepare('SELECT hero_rank FROM events WHERE is_hero = 1 AND deleted_at IS NULL').all();
        const taken = new Set((takenRows.results ?? []).map((r) => Number(r.hero_rank)).filter(Number.isFinite));
        heroRank = nextFreeRank(taken);
      } else {
        const holder = await env.DB.prepare(
          'SELECT slug FROM events WHERE is_hero = 1 AND deleted_at IS NULL AND hero_rank = ?1',
        ).bind(heroRank).first();
        if (holder) {
          return { ok: false, error: `Showcase position ${heroRank} is already held by "${holder.slug}". Pick another number or un-flag that event first.`, status: 409 };
        }
      }
    }

    await env.DB.prepare(
      `INSERT INTO events (slug, title, type, category, date_display, location, venue, footfall, audience_scale, format, partnership_categories, about, remark, media_url, flyer_media_key, links, is_hero, hero_rank, order_index, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)`,
    )
      .bind(
        slug,
        values.title,
        values.type,
        values.category,
        values.date_display,
        values.location,
        values.venue,
        values.footfall,
        values.audience_scale,
        values.format,
        values.partnership_categories,
        values.about,
        values.remark,
        values.media_url,
        values.flyer_media_key,
        linksValue,
        isHero,
        heroRank,
        0,
        now,
        now,
      )
      .run();
    return { ok: true, slug, is_hero: isHero, hero_rank: heroRank };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Patch editable columns of one event. Unknown keys are ignored (not an
 *  error), EXCEPT hero fields + links which get explicit validation. */
export async function updateEvent(env, slug, fields) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  const sets = [];
  const binds = [];
  let param = 1;
  // Slug rename is handled separately below (redirect chain + PK).
  const { new_slug: newSlug, ...editableFields } = fields ?? {};

  // links → validated JSON string (string or array payload both accepted).
  const linksResult = parseLinksField(editableFields.links);
  if (linksResult.ok === false) return linksResult;

  // hero → validate shape, auto-assign free rank, detect slot conflicts.
  let heroFields = null;
  if (editableFields.is_hero !== undefined || editableFields.hero_rank !== undefined) {
    const currentRow = await env.DB.prepare('SELECT is_hero, hero_rank FROM events WHERE slug = ?1').bind(String(slug ?? '')).first();
    if (!currentRow) return { ok: false, error: `Event not found: ${slug}`, status: 404 };
    const merged = {
      is_hero: editableFields.is_hero !== undefined ? editableFields.is_hero : currentRow.is_hero,
      hero_rank: editableFields.hero_rank !== undefined ? editableFields.hero_rank : currentRow.hero_rank,
    };
    const takenRows = await env.DB.prepare('SELECT hero_rank FROM events WHERE is_hero = 1 AND deleted_at IS NULL').all();
    const taken = new Set((takenRows.results ?? []).map((r) => Number(r.hero_rank)).filter(Number.isFinite));
    const parsed = parseHeroFields(merged, { autoRank: nextFreeRank(taken) });
    if (parsed.error) return parsed;
    heroFields = { is_hero: parsed.is_hero, hero_rank: parsed.hero_rank };
    // Conflict: ANOTHER live event holds that slot → 409 naming it.
    if (heroFields.is_hero === 1 && heroFields.hero_rank !== null) {
      const holder = await env.DB.prepare(
        'SELECT slug FROM events WHERE is_hero = 1 AND deleted_at IS NULL AND hero_rank = ?1 AND slug != ?2',
      ).bind(heroFields.hero_rank, String(slug ?? '')).first();
      if (holder) {
        return { ok: false, error: `Showcase position ${heroFields.hero_rank} is already held by "${holder.slug}". Pick a different slot or un-flag that event first.`, status: 409 };
      }
    }
  }

  for (const [key, rawValue] of Object.entries(editableFields)) {
    if (!EDITABLE_COLUMNS.has(key)) continue;
    if (key === 'links' || key === 'is_hero' || key === 'hero_rank') continue; // handled above
    if (key === 'title' && String(rawValue ?? '').trim() === '') continue; // never blank a title
    sets.push(`${key} = ?${param}`);
    binds.push(String(rawValue ?? '').trim());
    param += 1;
  }
  if (linksResult.value !== undefined) {
    sets.push(`links = ?${param}`);
    binds.push(linksResult.value);
    param += 1;
  }
  if (heroFields) {
    if (heroFields.is_hero !== undefined) {
      sets.push(`is_hero = ?${param}`);
      binds.push(heroFields.is_hero);
      param += 1;
    }
    if (heroFields.hero_rank !== undefined) {
      sets.push(`hero_rank = ?${param}`);
      binds.push(heroFields.hero_rank); // null → SQL NULL (release the slot)
      param += 1;
    }
  }
  if (sets.length === 0 && !newSlug) {
    return { ok: false, error: 'No editable fields provided.', status: 400 };
  }
  if (sets.length > 0) {
    sets.push(`updated_at = ?${param}`);
    binds.push(new Date().toISOString());
    param += 1;
  }

  try {
    let renamed = false;
    if (newSlug) {
      const target = String(newSlug).trim();
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(target)) {
        return { ok: false, error: 'Slug may only contain lowercase letters, numbers and dashes.', status: 400 };
      }
      // Uniqueness guard
      const existing = await env.DB.prepare('SELECT slug FROM events WHERE slug = ?1 AND slug != ?2')
        .bind(target, slug)
        .first();
      if (existing) {
        return { ok: false, error: `Slug "${target}" is already used by another event.`, status: 409 };
      }
      if (sets.length > 0) {
        // The WHERE-slug placeholder was counted by `param` but never pushed —
        // push it or D1 rejects with "wrong number of parameter bindings".
        binds.push(String(slug ?? ''));
        const resultPlain = await env.DB.prepare(`UPDATE events SET ${sets.join(', ')} WHERE slug = ?${param}`)
          .bind(...binds)
          .run();
        if ((resultPlain.meta?.changes ?? 0) === 0) return { ok: false, error: `Event not found: ${slug}`, status: 404 };
      }
      // Rename PK + record the redirect chain so old links keep working.
      await env.DB.prepare('UPDATE events SET slug = ?1, updated_at = ?2 WHERE slug = ?3')
        .bind(target, new Date().toISOString(), slug)
        .run();
      await env.DB.prepare(
        'INSERT INTO slug_redirects (old_slug, new_slug, created_at) VALUES (?1, ?2, ?3) ' +
          'ON CONFLICT (old_slug) DO UPDATE SET new_slug = ?2',
      )
        .bind(slug, target, new Date().toISOString())
        .run();
      renamed = true;
      return { ok: true, renamed: true, slug: target, updated: renamed ? ['slug'] : [] };
    }

    // Push the WHERE-slug bind (its placeholder was counted by `param` above).
    binds.push(String(slug ?? ''));
    const result = await env.DB.prepare(`UPDATE events SET ${sets.join(', ')} WHERE slug = ?${param}`)
      .bind(...binds)
      .run();
    if ((result.meta?.changes ?? 0) === 0) {
      return { ok: false, error: `Event not found: ${slug}`, status: 404 };
    }
    return { ok: true, updated: Object.keys(editableFields).filter((k) => EDITABLE_COLUMNS.has(k)) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Soft delete / restore. */
export async function setEventDeleted(env, slug, deleted) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  try {
    // Soft delete RELEASES the hero slot (unique index only covers live rows):
    // a hidden event can never block another event from taking its position.
    const result = await env.DB.prepare(
      `UPDATE events SET deleted_at = ?1, is_hero = CASE WHEN ?1 IS NULL THEN is_hero ELSE 0 END, hero_rank = CASE WHEN ?1 IS NULL THEN hero_rank ELSE NULL END, updated_at = ?2 WHERE slug = ?3`,
    )
      .bind(deleted ? new Date().toISOString() : null, new Date().toISOString(), String(slug ?? ''))
      .run();
    if ((result.meta?.changes ?? 0) === 0) {
      return { ok: false, error: `Event not found: ${slug}`, status: 404 };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Reorder: array of slugs in the desired display order. */
export async function reorderEvents(env, slugs) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  if (!Array.isArray(slugs) || slugs.length === 0) {
    return { ok: false, error: 'slugs array is required.', status: 400 };
  }
  const now = new Date().toISOString();
  try {
    const statements = slugs.map((slug, index) =>
      env.DB.prepare('UPDATE events SET order_index = ?1, updated_at = ?2 WHERE slug = ?3')
        .bind(index, now, String(slug ?? '')),
    );
    await env.DB.batch(statements);
    return { ok: true, count: slugs.length };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Site-facing read model: normalized events in the EXACT shape the pages
 * already consume (via normalizeEventRow). Used by the build (D1 source) and
 * the worker's live JSON API.
 */
export async function listEventsNormalized(env) {
  const listing = await listEventRows(env);
  if (!listing.ok) return listing;
  // Caller supplies normalizeEventRow to avoid a circular import.
  return { ok: true, events: listing.rows.map(rowToEvent) };
}

export { EVENT_COLUMNS, EDITABLE_COLUMNS, rowToEvent, parseLinksField, parseHeroFields, nextFreeRank };
