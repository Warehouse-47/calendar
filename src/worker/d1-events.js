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

import { deriveNormalizedFields } from '../lib/events-core.js';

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
  'order_index',
]);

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

  try {
    const { results } = await env.DB.prepare('SELECT slug FROM events').all();
    const existing = new Set((results ?? []).map((r) => r.slug));
    const slug = makeSlug(values.title, existing);
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO events (slug, title, type, category, date_display, location, venue, footfall, audience_scale, format, partnership_categories, about, remark, media_url, flyer_media_key, order_index, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)`,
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
        0,
        now,
        now,
      )
      .run();
    return { ok: true, slug };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Patch editable columns of one event. Unknown keys are ignored (not an error). */
export async function updateEvent(env, slug, fields) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  const sets = [];
  const binds = [];
  let param = 1;
  // Slug rename is handled separately below (redirect chain + PK).
  const { new_slug: newSlug, ...editableFields } = fields ?? {};
  for (const [key, rawValue] of Object.entries(editableFields)) {
    if (!EDITABLE_COLUMNS.has(key)) continue;
    if (key === 'title' && String(rawValue ?? '').trim() === '') continue; // never blank a title
    sets.push(`${key} = ?${param}`);
    binds.push(String(rawValue ?? '').trim());
    param += 1;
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
    const result = await env.DB.prepare(
      `UPDATE events SET deleted_at = ?1, updated_at = ?2 WHERE slug = ?3`,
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

export { EVENT_COLUMNS, EDITABLE_COLUMNS, rowToEvent };
