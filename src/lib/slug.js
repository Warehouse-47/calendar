import slugify from 'slugify';

/**
 * Slug normalization + duplicate validation shared by events, portfolio, and
 * collaboration data paths. Deduplication is deterministic: duplicates get a
 * `-2`, `-3` … suffix in row order, so generated route maps stay stable given
 * the same input order. Stable row identity comes from `stableRowId`.
 */

export function normalizeSlug(value, { fallbackSeed, fallbackIndex = 0 } = {}) {
  const slug = slugify(String(value ?? ''), { lower: true, strict: true, trim: true });
  if (slug.length > 0) {
    return slug;
  }

  const seed = slugify(String(fallbackSeed ?? ''), { lower: true, strict: true, trim: true });
  if (seed.length > 0) {
    return seed;
  }

  return `entry-${fallbackIndex + 1}`;
}

export function stableRowId(prefix, row, index) {
  const existing = String(row?.['Row ID'] ?? row?.rowId ?? '').trim();
  if (existing.length > 0) {
    return `${prefix}-${slugify(existing, { lower: true, strict: true, trim: true })}`;
  }

  const title = String(row?.Title ?? row?.title ?? row?.Event ?? '').trim();
  const category = String(row?.Category ?? row?.category ?? '').trim();
  const categoryPart = category ? `-${slugify(category, { lower: true, strict: true, trim: true })}` : '';
  const titlePart = slugify(title, { lower: true, strict: true, trim: true });

  if (titlePart.length > 0) {
    return `${prefix}-${titlePart}${categoryPart || `-${index + 1}`}`;
  }

  return `${prefix}-row-${index + 1}`;
}

export function hasDuplicates(values) {
  const seen = new Set();
  for (const value of values) {
    const key = String(value ?? '');
    if (key.length === 0) {
      continue;
    }
    if (seen.has(key)) {
      return true;
    }
    seen.add(key);
  }
  return false;
}

export function extractDuplicates(values) {
  const seen = new Map();
  const duplicates = [];
  values.forEach((value) => {
    const key = String(value ?? '');
    if (key.length === 0) {
      return;
    }
    if (seen.has(key)) {
      if (!duplicates.includes(key)) {
        duplicates.push(key);
      }
      return;
    }
    seen.set(key, 1);
  });
  return duplicates;
}

/**
 * Validate a collection of items that will become build routes. Throws when
 * required fields are missing or slugs collide after normalization — the whole
 * import is rejected BEFORE any generated file is replaced (no partial writes).
 */
export function validateRoutes(items, { label, requiredFields = [] } = {}) {
  const problems = [];

  items.forEach((item, index) => {
    for (const field of requiredFields) {
      const value = String(item[field] ?? '').trim();
      if (value.length === 0) {
        problems.push(`${label} row ${index + 1}: missing required field "${field}".`);
      }
    }
    const slug = String(item.slug ?? '').trim();
    if (slug.length === 0) {
      problems.push(`${label} row ${index + 1}: missing slug.`);
    }
  });

  const duplicates = extractDuplicates(items.map((item) => item.slug));
  for (const dup of duplicates) {
    problems.push(`${label}: duplicate slug "${dup}" would overwrite a route.`);
  }

  if (problems.length > 0) {
    throw new Error(
      `${label} validation failed:\n${problems.join('\n')}`,
    );
  }

  return items;
}
