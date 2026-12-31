/**
 * Live sitemap — rendered by the worker from D1 at request time so events
 * created after the last static build still appear, with lastmod reflecting
 * each event's updated_at. Static build pages remain in the set (they're the
 * template source), duplicates of soft-deleted events are excluded.
 *
 * The static /sitemap.xml.ts endpoint stays as a build-time fallback, but the
 * worker intercepts GET /sitemap.xml first (run_worker_first) and serves the
 * live one; any D1 failure falls back to the built asset.
 */
import { listEventRows } from './d1-events.js';
import { isImageUrl } from '../lib/events-core.js';

const STATIC_PATHS = [
  '/',
  '/seeding',
  '/best-practices',
  '/portfolio',
  '/collaboration/brands',
  '/collaboration/artists',
  '/collaboration/influencers',
];

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function siteBaseUrl(env) {
  return String(env.PUBLIC_SITE_URL ?? '').trim().replace(/\/+$/, '') || 'https://w47-calendar.empty-bar-0a9c.workers.dev';
}

/** Event rows → <image:image> block for the sitemap (image sitemap ext).
 *  Applies the same image gate as the site: webpages in the Flyer column are
 *  links, not art. Returns '' when the event carries no real image URL. */
function eventImageBlock(row, r2Base) {
  let raw = String(row.flyer_media_key ?? '').trim();
  let url = '';
  if (raw) {
    // r2 keys are trusted images; resolve to the public base.
    url = r2Base ? `${r2Base}/${raw.replace(/^\//, '')}` : '';
  } else {
    raw = String(row.media_url ?? '').trim();
    if (raw && isImageUrl(raw)) url = raw;
  }
  if (!url || /^n\/?a$/i.test(url)) return '';
  return `\n    <image:image>\n      <image:loc>${xmlEscape(url)}</image:loc>\n    </image:image>`;
}

export async function renderSitemap(env) {
  const baseUrl = siteBaseUrl(env);
  const r2Base = String(env.R2_PUBLIC_BASE ?? '').trim().replace(/\/$/, '');
  const listing = await listEventRows(env);
  if (!listing.ok) {
    return null; // caller falls back to the built sitemap asset
  }
  const hasImages = listing.rows.some((row) => !row.deleted_at && eventImageBlock(row, r2Base) !== '');

  const urlEntries = [];
  const nowIso = new Date().toISOString().slice(0, 10);
  for (const path of STATIC_PATHS) {
    urlEntries.push(`  <url>\n    <loc>${xmlEscape(`${baseUrl}${path}`)}</loc>\n    <lastmod>${nowIso}</lastmod>\n  </url>`);
  }

  for (const row of listing.rows) {
    if (row.deleted_at) continue;
    const loc = `${baseUrl}/events/${row.slug}`;
    const lastmod = String(row.updated_at ?? '').slice(0, 10) || nowIso;
    const imageBlock = eventImageBlock(row, r2Base);
    urlEntries.push(`  <url>\n    <loc>${xmlEscape(loc)}</loc>\n    <lastmod>${xmlEscape(lastmod)}</lastmod>${imageBlock}\n  </url>`);
  }

  const rootOpen = hasImages
    ? '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">'
    : '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    rootOpen,
    urlEntries.join('\n'),
    '</urlset>',
    '',
  ].join('\n');
}
