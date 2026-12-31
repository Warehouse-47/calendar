import type { APIRoute } from 'astro';
import portfolioData from '../data/portfolio.generated.json';
import { getEvents, isImageUrl } from '../lib/events';

function getBaseUrl() {
  const configured = String(import.meta.env.PUBLIC_SITE_URL ?? '').trim();
  if (!configured) {
    throw new Error(
      'PUBLIC_SITE_URL is required to generate the sitemap and canonical URLs. ' +
        'Set it in .env (local) and as a build environment variable in your CI/deploy pipeline, ' +
        'e.g. PUBLIC_SITE_URL="https://calendar.warehouse47.com".',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(configured);
  } catch {
    throw new Error('PUBLIC_SITE_URL must be an absolute HTTP or HTTPS URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('PUBLIC_SITE_URL must be an absolute HTTP or HTTPS URL.');
  }

  return configured.replace(/\/+$/, '');
}

function xmlEscape(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export const GET: APIRoute = async () => {
  const baseUrl = getBaseUrl();

  const staticPaths = [
    '/',
    '/seeding',
    '/best-practices',
    '/portfolio',
    '/collaboration/brands',
    '/collaboration/artists',
    '/collaboration/influencers',
  ];

  const events = (await getEvents()) as Array<{ slug: string }>;
  const eventPaths = events.map((event) => `/events/${event.slug}`);
  // IMAGE GATE + image-sitemap entries (audit fix 2026-12-31): only true
  // image URLs (real image files, known image hosts, r2: keys) qualify. The
  // sheet's Flyer column stores webpages — those are links, not art.
  const mediaBaseRaw = String(import.meta.env.PUBLIC_R2_MEDIA_BASE ?? '').trim().replace(/\/$/, '');
  type EventWithMedia = { slug: string; eventFlyer?: string };
  const eventImages = new Map<string, string>();
  for (const event of events as EventWithMedia[]) {
    let raw = String(event.eventFlyer ?? '').trim();
    if (!raw || /^n\/?a$/i.test(raw)) continue;
    let url = raw;
    if (/^r2:/i.test(url)) {
      if (!mediaBaseRaw) continue;
      url = `${mediaBaseRaw}/${url.slice(3).replace(/^\//, '')}`;
    }
    if (isImageUrl(url)) eventImages.set(event.slug, url);
  }
  const portfolioCategories = portfolioData.Category ?? [];
  const categoryPaths = portfolioCategories.map((category) => {
    const categorySlug =
      category.Category_URL?.replace('/portfolio/', '') ||
      category.Category.toLowerCase().replace(/\s+/g, '-');
    return `/portfolio/${categorySlug}`;
  });
  const activationPaths = [
    ...new Set(
      (portfolioData.Activation ?? []).map(
        (activation) => `/portfolio/activation/${activation.slug}`,
      ),
    ),
  ];
  const allPaths = [
    ...new Set([
      ...staticPaths,
      ...eventPaths,
      ...categoryPaths,
      ...activationPaths,
    ]),
  ];

  const urls = allPaths
    .map((path) => {
      const loc = `${baseUrl}${path}`;
      const slug = path.startsWith('/events/') ? path.replace('/events/', '') : null;
      const imageUrl = slug ? eventImages.get(slug) : undefined;
      const imageLines = imageUrl
        ? [`    <image:image>`, `      <image:loc>${xmlEscape(imageUrl)}</image:loc>`, `    </image:image>`]
        : [];
      return [
        '  <url>',
        `    <loc>${xmlEscape(loc)}</loc>`,
        ...imageLines,
        '  </url>',
      ].join('\n');
    })
    .join('\n');

  const hasImages = eventImages.size > 0;
  const urlsetOpen = hasImages
    ? '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">'
    : '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">';

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    urlsetOpen,
    urls,
    '</urlset>',
  ].join('\n');

  return new Response(xml, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });
};
