/**
 * R2 media layer — uploads land in the w47-calendar-media bucket, metadata in
 * the `media` D1 table. Public reads go through the bucket's r2.dev public
 * endpoint (rate-limited, fine at current volume) until the DNS cutover lets
 * us attach a custom domain (assets.warehouse47.com).
 */

const R2_BINDING = 'MEDIA';
const PUBLIC_BASE_VAR = 'R2_PUBLIC_BASE'; // e.g. https://pub-xxxx.r2.dev — set after enabling the public endpoint

/** Public URL for an object key, or null when R2 isn't configured. */
export function mediaPublicUrl(env, key) {
  if (!env[R2_BINDING] || !key) return null;
  const base = String(env[PUBLIC_BASE_VAR] ?? '').trim().replace(/\/$/, '');
  if (!base) return null; // not enabled yet — admin UI shows a warning
  return `${base}/${key}`;
}

function sanitizeName(name) {
  const clean = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9.\-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return clean || 'upload';
}

/**
 * Store an uploaded file in R2 + register it in D1.
 * @param {ReadableStream|ArrayBuffer} body raw bytes
 * @param {{folder: string, filename: string, mime: string, label?: string}} meta
 */
export async function putMedia(env, body, { folder, filename, mime, label }) {
  const bucket = env[R2_BINDING];
  if (!bucket) return { ok: false, error: `No R2 binding (${R2_BINDING}).` };
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  if (!body) return { ok: false, error: 'Empty upload body.', status: 400 };

  const safeFolder = sanitizeName(folder || 'misc').replace(/\./g, '');
  const cleanName = sanitizeName(filename);
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const key = `${safeFolder}/${stamp}-${cleanName}`;

  try {
    await bucket.put(key, body, {
      httpMetadata: mime ? { contentType: mime } : undefined,
    });

    let size = 0;
    try {
      const head = await bucket.head(key);
      size = head?.size ?? 0;
    } catch {
      // size is informational
    }

    await env.DB.prepare(
      'INSERT INTO media (key, bucket, mime, size, label, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
    )
      .bind(key, 'w47-calendar-media', String(mime ?? ''), size, String(label ?? ''), new Date().toISOString())
      .run();

    return { ok: true, key, url: mediaPublicUrl(env, key), size, mime: String(mime ?? '') };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Delete an object + its metadata row (best-effort on both). */
export async function deleteMedia(env, key) {
  const bucket = env[R2_BINDING];
  if (!bucket) return { ok: false, error: `No R2 binding (${R2_BINDING}).` };
  try {
    await bucket.delete(String(key));
    if (env.DB) {
      await env.DB.prepare('DELETE FROM media WHERE key = ?1').bind(String(key)).run();
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** List media metadata (admin browse). */
export async function listMedia(env, { limit = 100 } = {}) {
  if (!env.DB) return { ok: false, error: 'No D1 binding (DB).' };
  try {
    const { results } = await env.DB.prepare(
      'SELECT key, bucket, mime, size, label, created_at FROM media ORDER BY created_at DESC LIMIT ?1',
    )
      .bind(limit)
      .all();
    return {
      ok: true,
      items: (results ?? []).map((r) => ({ ...r, url: mediaPublicUrl(env, r.key) })),
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
