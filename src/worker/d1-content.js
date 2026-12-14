/**
 * D1 content master for collaboration + portfolio — the events pattern
 * generalized.
 *
 * OWNER MODEL (2026-12-14, confirmed after the Save-failure diagnosis):
 * admin edits on Brand/Artist/Playbook/Influencer/Category/Activation write to
 * D1 directly (the previous sheet write-back required GOOGLE_SERVICE_ACCOUNT
 * creds that were never configured → READ_ONLY 409 → edits silently didn't
 * land). D1 is now the master for ALL sections; the Google sheets are a
 * one-way import source for the nightly CI sync + a recovery channel.
 */

const SECTION_KEYS = {
  brand: 'brand',
  artist: 'artist',
  playbook: 'playbook',
  influencer: 'influencer',
  category: 'category',
  activation: 'activation',
};

function validSection(section) {
  return section in SECTION_KEYS;
}

/**
 * All live rows for a section, ordered. Returns normalized row objects (the
 * exact shape the site templates consume).
 */
export async function listContentRows(env, section, { includeDeleted = false } = {}) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  if (!validSection(section)) return { ok: false, error: `Unknown section "${section}".` };
  try {
    const sql = includeDeleted
      ? 'SELECT slug, data, order_index FROM content_items WHERE section = ?1 ORDER BY order_index ASC, updated_at DESC'
      : 'SELECT slug, data, order_index FROM content_items WHERE section = ?1 AND deleted_at IS NULL ORDER BY order_index ASC, updated_at DESC';
    const { results } = await env.DB.prepare(sql).bind(section).all();
    const rows = (results ?? []).map((r) => {
      try {
        const parsed = JSON.parse(r.data);
        parsed.order_index = r.order_index;
        return parsed;
      } catch {
        return null;
      }
    }).filter(Boolean);
    return { ok: true, rows };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function getContentRow(env, section, slug) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  try {
    const row = await env.DB.prepare('SELECT data FROM content_items WHERE section = ?1 AND slug = ?2 AND deleted_at IS NULL')
      .bind(section, slug)
      .first();
    return row?.data ? { ok: true, row: JSON.parse(row.data) } : { ok: false, error: 'Not found.' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function safeSlug(value, fallback) {
  const slug = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}

function makeUniqueSlug(base, existing) {
  const set = new Set(existing);
  if (!set.has(base)) return base;
  let n = 2;
  while (set.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

const TITLE_FIELD_BY_SECTION = {
  brand: 'title',
  artist: 'title',
  playbook: 'title',
  influencer: 'title',
  category: 'Category',
  activation: 'Title',
};

/**
 * Create a new content row. `fields` = the normalized shape (title/summary/
 * category/...). Returns the created row.
 */
export async function createContentRow(env, section, fields = {}) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  if (!validSection(section)) return { ok: false, error: `Unknown section "${section}".` };
  try {
    const titleField = TITLE_FIELD_BY_SECTION[section];
    const title = String(fields[titleField] ?? fields.title ?? '').trim();
    if (!title) return { ok: false, error: `${titleField} is required.`, status: 400 };
    const listing = await listContentRows(env, section);
    const existing = listing.ok ? listing.rows.map((r) => r.slug) : [];
    const base = safeSlug(fields.slug || title, section + '-entry');
    const slug = makeUniqueSlug(base, existing);
    const row = { ...fields };
    row[titleField] = title;
    row.slug = slug;
    if (section === 'category' && !row.Category_URL) row.Category_URL = `/portfolio/${slug}`;
    const now = new Date().toISOString();
    const maxOrder = await env.DB.prepare('SELECT COALESCE(MAX(order_index), -1) AS m FROM content_items WHERE section = ?1').bind(section).first();
    await env.DB.prepare(
      'INSERT INTO content_items (section, slug, data, order_index, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)',
    ).bind(section, slug, JSON.stringify(row), (maxOrder?.m ?? -1) + 1, now).run();
    return { ok: true, slug, row };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Update an existing row by slug — merge patch over the stored JSON.
 */
export async function updateContentRow(env, section, slug, patch = {}) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  if (!validSection(section)) return { ok: false, error: `Unknown section "${section}".` };
  try {
    const existing = await env.DB.prepare('SELECT data FROM content_items WHERE section = ?1 AND slug = ?2')
      .bind(section, slug)
      .first();
    if (!existing?.data) return { ok: false, error: `Row not found: ${slug}`, status: 404 };
    const row = { ...JSON.parse(existing.data), ...patch };
    row.slug = slug;
    const now = new Date().toISOString();
    await env.DB.prepare('UPDATE content_items SET data = ?1, updated_at = ?2 WHERE section = ?3 AND slug = ?4')
      .bind(JSON.stringify(row), now, section, slug)
      .run();
    return { ok: true, slug, row };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function setContentDeleted(env, section, slug, deleted) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  try {
    const now = new Date().toISOString();
    await env.DB.prepare('UPDATE content_items SET deleted_at = ?1 WHERE section = ?2 AND slug = ?3')
      .bind(deleted ? now : null, section, slug)
      .run();
    return { ok: true, slug };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * MIRROR: rebuild the mirror snapshots for a section (called by Save when the
 * owner wants the repo/archive JSON refreshed from the D1 content master).
 */
export async function buildSectionJsonFromContent(env, sectionKey) {
  const listing = await listContentRows(env, sectionKey);
  if (!listing.ok) throw new Error(listing.error);
  return listing.rows.map(({ order_index, ...rest }) => rest);
}
