/**
 * Dynamic events page renderer — renders `/` and `/events/<slug>` HTML from D1
 * at request time, so admin edits appear on the next refresh with no rebuild.
 *
 * Strategy (owner-directed "instant" step): the worker renders ONLY the
 * events-driven parts; everything else (CSS, ClientRouter script, filter
 * script, static chrome) re-uses the built static page as a template cached
 * from the ASSETS binding. This keeps one source of truth for markup order
 * and the Tailwind build, while the event rows/detail content stay live.
 *
 * Fallback contract: any D1/parse failure → serve the static asset instead
 * (never break the page for a DB hiccup).
 */

import { normalizeEvents, computeLifecycle, MONTHS } from '../lib/events-core.js';
import { listEventRows, rowToEvent } from './d1-events.js';

// MONTHS imported from events-core (single source of truth — the filter
// script matches `data-date`.includes(value), and the built selects use the
// 3-letter abbreviations, NOT full names. A full-name list here hid every
// row at default filter state.)

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pick(row, keys) {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return '';
}

const TITLE_KEYS = ['title', 'Title', 'Event', 'event'];

/** Event rows → normalized shape, identical to the build pipeline. */
function dbRowsToEvents(rows) {
  return normalizeEvents(rows.map(rowToEvent).filter((row) => pick(row, TITLE_KEYS) || row.title));
}

/** Get live events from D1, or null on any failure (caller falls back to static). */
export async function fetchEventsOrThrow(env) {
  const listing = await listEventRows(env);
  if (!listing.ok || listing.rows.length === 0) {
    throw new Error(listing.error || 'no events');
  }
  return dbRowsToEvents(listing.rows);
}

// --- Homepage pieces ---------------------------------------------------------

function homepageRow(event, sectionKey) {
  const n = event._normalized ?? {};
  const countryLine = n.country ? `${n.city || 'Location TBA'}, ${n.country}` : (n.city || 'Location TBA');
  const strike = event.status === 'sold_out' ? ' line-through decoration-4' : '';
  return `<a href="/events/${esc(event.slug)}" class="event-row group block border-b brutalist-border hover:bg-white transition-none"
                            data-lifecycle="${esc(sectionKey)}"
                            data-date-status="${esc(n.dateStatus || 'Confirmed')}"
                            data-date="${esc(event.dateDisplay.toUpperCase())}"
                            data-type="${esc(n.cleanType || 'Uncategorized')}"
                            data-scale="${esc(n.scaleTier || 'Scale TBA')}"
                            data-city="${esc(n.city || 'Location TBA')}"
                            data-venue="${esc(n.venue || 'Venue TBA')}"
                        >
                            <div class="grid grid-cols-1 lg:grid-cols-12 px-4 sm:px-6 md:px-8 py-6 md:py-10 items-center group-hover:text-black transition-none uppercase gap-4 lg:gap-0">
                                <div class="lg:col-span-2 mono text-base md:text-xl lg:text-2xl font-medium opacity-80 md:opacity-100 tracking-[0.08em]">${esc(event.dateDisplay)}</div>
                                <div class="lg:col-span-2 mono text-base md:text-xl lg:text-2xl tracking-[0.04em]">${esc(countryLine)}</div>
                                <div class="lg:col-span-4 text-4xl sm:text-5xl md:text-6xl font-black tracking-tighter${strike}">${esc(event.title)}</div>
                                <div class="lg:col-span-2 mono text-base md:text-xl lg:text-2xl font-medium opacity-70 group-hover:opacity-100">${esc(event.category)}</div>
                                <div class="lg:col-span-2 text-left lg:text-right mono text-base md:text-xl lg:text-2xl font-medium text-white/90 group-hover:text-white tracking-[0.04em]">//${esc(n.cleanType || 'General')}</div>
                            </div>
                        </a>`;
}

const SECTION_ORDER = [
  { key: 'ACTIVE', label: 'Active' },
  { key: 'UPCOMING', label: 'Upcoming' },
  { key: 'TENTATIVE', label: 'Tentative' },
  { key: 'HISTORY', label: 'History' },
];

// Public/_headers only applies to the static assets layer — NOT to responses
// the worker builds itself. Live-rendered pages must re-state the same policy.
const SECURITY_HEADERS = {
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
  'cross-origin-opener-policy': 'same-origin',
};

/** The <div id="events-container">…</div> HTML for live events. */
function buildEventsContainer(events) {
  const sections = { ACTIVE: [], UPCOMING: [], TENTATIVE: [], HISTORY: [] };
  for (const event of events) {
    sections[computeLifecycle(event)].push(event);
  }
  const parts = [];
  for (const section of SECTION_ORDER) {
    const list = sections[section.key];
    parts.push(`<div class="lifecycle-section" data-lifecycle-section="${esc(section.key)}">
                    <div class="lifecycle-divider flex items-center gap-4 px-4 sm:px-6 md:px-8 py-5 border-b brutalist-border bg-white/[0.03] sticky top-0 z-10 uppercase">
                        <span class="mono text-xs tracking-[0.3em] uppercase">${esc(section.label)}</span>
                        <span class="mono text-[10px] opacity-40 tracking-[0.2em]">${list.length} RECORDS</span>
                        <span class="flex-1 border-t brutalist-border opacity-40" aria-hidden="true"></span>
                    </div>`);
    parts.push(list.map((e) => homepageRow(e, section.key)).join('\n'));
    if (list.length === 0) {
      parts.push(`<div class="px-4 sm:px-6 md:px-8 py-8 mono text-[11px] opacity-35 uppercase tracking-widest border-b brutalist-border">[ NO ${esc(section.key)} RECORDS ]</div>`);
    }
    parts.push('</div>');
  }
  return parts.join('\n');
}

/** Filter selects + type chips (they depend on the live event set). Mirrors
 * the static build's construction exactly — leading ALL options included. */
function buildFilterControls(events) {
  const uniqueSorted = (values) => [...new Set(values.filter((v) => String(v).trim().length > 0))].sort((a, b) => String(a).localeCompare(String(b)));
  const typeOpts = uniqueSorted(events.map((e) => String(e._normalized?.cleanType || 'Uncategorized').trim()));
  const scaleOpts = uniqueSorted(events.map((e) => String(e._normalized?.scaleTier || 'Scale TBA').trim()));
  const cityOpts = uniqueSorted(events.map((e) => String(e._normalized?.city || 'Location TBA').trim()));

  const dateOptions = [`<option value="ALL">ALL_DATES</option>`]
    .concat(MONTHS.map((m) => `<option value="${esc(m)}">${esc(m.toUpperCase())}</option>`))
    .concat([`<option value="Not Confirmed">NOT CONFIRMED</option>`])
    .join('');
  const scaleOptions = ['<option value="ALL">ALL_SCALES</option>'].concat(scaleOpts.map((s) => `<option value="${esc(s)}">${esc(s.toUpperCase())}</option>`)).join('');
  const cityOptions = ['<option value="ALL">ALL_CITIES</option>'].concat(cityOpts.map((c) => `<option value="${esc(c)}">${esc(c.toUpperCase())}</option>`)).join('');
  const typeButtons = [['ALL', 'ALL_TYPES']].concat(typeOpts.map((t) => [t, t.toUpperCase()]))
    .map(([value, label]) => `<button
                        type="button"
                        class="type-filter-button"
                        data-type-filter="${esc(value)}"
                        data-active="${value === 'ALL' ? 'true' : 'false'}"
                        aria-pressed="${value === 'ALL' ? 'true' : 'false'}"
                    >
                        ${esc(label)}
                    </button>`).join('');
  return { dateOptions, scaleOptions, cityOptions, typeButtons };
}

function homepageJsonLd(events) {
  return [
    { '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'Warehouse47 Event Calendar', url: 'https://calendar.warehouse47.com/' },
    {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: 'Featured event opportunities',
      itemListElement: events.slice(0, 20).map((e, i) => ({ '@type': 'ListItem', position: i + 1, url: `https://calendar.warehouse47.com/events/${e.slug}`, name: e.title })),
    },
  ];
}

/**
 * Render the homepage from a cached static template + live D1 events.
 * @param {Response} staticResponse fresh <Response> of the built index.html
 */
export async function renderHomepage(env, staticResponse) {
  let staticHtml = await staticResponse.text();
  let events;
  try {
    events = await fetchEventsOrThrow(env);
  } catch {
    return staticResponse; // D1 hiccup → untouched static build
  }

  const container = buildEventsContainer(events);
  if (/<div id="events-container"[\s\S]*?<\/div>\s*<div id="no-results"/.test(staticHtml)) {
    staticHtml = staticHtml.replace(
      /(<div id="events-container"[^>]*>)[\s\S]*?(<div id="no-results")/,
      (_m, open, tail) => `${open}\n${container}\n${tail}`,
    );
  } else {
    // Template drift — refuse to half-render, serve static.
    return staticResponse;
  }

  const controls = buildFilterControls(events);
  staticHtml = staticHtml.replace(/(<select id="filter-date"[^>]*>)[\s\S]*?(<\/select>)/, (_m, open, close) => `${open}${controls.dateOptions}${close}`);
  staticHtml = staticHtml.replace(/(<select id="filter-scale"[^>]*>)[\s\S]*?(<\/select>)/, (_m, open, close) => `${open}${controls.scaleOptions}${close}`);
  staticHtml = staticHtml.replace(/(<select id="filter-city"[^>]*>)[\s\S]*?(<\/select>)/, (_m, open, close) => `${open}${controls.cityOptions}${close}`);
  staticHtml = staticHtml.replace(/(<div class="type-filter-bar"[^>]*>)[\s\S]*?(<\/div>\s*<\/div>)/, (_m, open, close) => `${open}${controls.typeButtons}${close}`);

  // Replace ALL ld+json blocks (Org/WebSite are static; Collection/ItemList are data-driven)
  staticHtml = staticHtml.replace(
    /<script type="application\/ld\+json">[\s\S]*?<\/script>/g,
    (_m, offset) => offset === 0 ? _m : _m,
  );
  const ldBlocks = [
    `{"@context":"https://schema.org","@type":"Organization","name":"Warehouse47","url":"https://calendar.warehouse47.com"}`,
    `{"@context":"https://schema.org","@type":"WebSite","name":"Warehouse47 Calendar","url":"https://calendar.warehouse47.com"}`,
    ...homepageJsonLd(events).map((obj) => JSON.stringify(obj)),
  ];
  staticHtml = staticHtml.replace(
    /<script type="application\/ld\+json">[\s\S]*?<\/script>/g,
    () => '', // drop all, re-add below in order
  );
  staticHtml = staticHtml.replace(
    /(<meta name="twitter:image"[^>]*\/>)/,
    (_m, meta) => `${meta}\n${ldBlocks.map((block) => `<script type="application/ld+json">${block}</script>`).join('\n')}`,
  );

  return new Response(staticHtml, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'public, max-age=0, s-maxage=15',
      ...SECURITY_HEADERS,
      'x-live-d1': '1',
    },
  });
}

// --- Event detail piece ------------------------------------------------------

function flyerLink(event, r2Base) {
  let raw = String(event.eventFlyer ?? '').trim();
  if (!raw || /^n\/?a$/i.test(raw)) return '';
  if (/^r2:/.test(raw)) {
    if (!r2Base) return '';
    return `${r2Base}/${raw.slice(3).replace(/^\//, '')}`;
  }
  return raw;
}

function buildDetailEventFragment(event, r2Base) {
  const n = event._normalized ?? {};
  const flyerUrl = flyerLink(event, r2Base);
  const rows = [
    ['Category', event.category],
    ['Type', String(n.cleanType || '')],
    ['Date', event.dateDisplay],
    ['Location', event.locationDisplay],
    ['Venue', String(n.venue || '')],
    ['Footfall', event.footfall],
    ['Audience Scale', String(n.scaleTier || '')],
    ['Format', event.format],
    ['Remark', event.remark],
  ];
  return `<div class="p-4 sm:px-6 md:px-8 border-b brutalist-border bg-white/5 mono text-xs uppercase" data-live-d1-detail="1">
        ${rows.filter(([, v]) => v && String(v).trim() && String(v).trim().toUpperCase() !== 'TBA').map(([label, value]) => `<p><span class="opacity-50">[ ${esc(label)} ]</span> ${esc(value)}</p>`).join('\n')}
        ${event.partnershipCategories ? `<p class="opacity-50">[ RELEVANT BRAND PARTNERSHIP CATEGORIES ]</p><p class="normal-case">${esc(event.partnershipCategories)}</p>` : ''}
        ${event.about ? `<p class="opacity-50 mt-4">[ ABOUT ]</p><p class="normal-case">${esc(event.about)}</p>` : ''}
        ${flyerUrl ? `<p class="mt-4"><a href="${esc(flyerUrl)}" target="_blank" rel="noreferrer" class="inline-block border border-white px-3 py-2 uppercase hover:bg-white hover:text-black">Open Presentation Deck</a></p>` : ''}
        <p class="mt-4 opacity-40">[ LIVE FROM D1 ]</p>
    </div>`;
}

/**
 * Render an event detail page: static template provides the full layout;
 * live D1 replaces the data fragments.
 * @param {Response} staticResponse the built event page (same slug), or the 404 page
 */
export async function renderEventDetail(env, slug, staticResponse, staticPageExists) {
  if (!staticPageExists) {
    // New event not in the last build: render a complete ad-hoc page.
    try {
      const events = await fetchEventsOrThrow(env);
      const event = events.find((e) => e.slug === slug);
      if (!event) return staticResponse;
      const r2Base = String(env.R2_PUBLIC_BASE ?? '').trim().replace(/\/$/, '');
      const n = event._normalized ?? {};
      // Pull the current stylesheet link out of the built 404 template so the
      // hash follows every rebuild instead of being hardcoded.
      let cssLink = '';
      try {
        const notFoundHtml = await (await env.ASSETS.fetch(new Request(new URL('/404.html', new URL(staticResponse.url).origin)))).text();
        const cssMatch = notFoundHtml.match(/<link rel="stylesheet" href="[^"]*">/);
        if (cssMatch) cssLink = cssMatch[0];
      } catch {}
      const jsonLd = JSON.stringify({
        '@context': 'https://schema.org', '@type': 'Event', name: event.title,
        description: String(event.about || `Event ${event.title}`),
        url: `https://calendar.warehouse47.com/events/${event.slug}`,
      });
      const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width" />
<meta name="description" content="${esc(String(event.about || event.title)).slice(0, 150)}" />
${cssLink}
<meta property="og:title" content="W47 // ${esc(event.title)}" />
<meta name="twitter:card" content="summary_large_image" />
<script type="application/ld+json">${jsonLd}</script>
<title>W47 // ${esc(event.title)}</title>
</head>
<body>
<div class="grain-overlay"></div>
<main>
<header class="p-4 sm:p-6 md:p-8 border-b brutalist-border">
<a href="/" class="mono text-xs uppercase opacity-60 hover:opacity-100">&larr; Manifest</a>
<h1 class="text-[clamp(2.4rem,9vw,5.5rem)] font-black tracking-tighter uppercase mt-6">${esc(event.title)}</h1>
<p class="mono text-xs uppercase opacity-60 mt-2">${esc(n.dateStatus || '')}</p>
</header>
${buildDetailEventFragment(event, r2Base)}
</main>
</body>
</html>`;
      return new Response(html, { status: 200, headers: buildDetailHeaders() });
    } catch {
      return staticResponse;
    }
  }

  // Existing page: refresh the data-driven fragments from D1.
  let staticHtml = await staticResponse.text();
  let event;
  try {
    const events = await fetchEventsOrThrow(env);
    event = events.find((e) => e.slug === slug);
  } catch {
    return staticResponse;
  }
  if (!event) {
    // Soft deleted / renamed while the static page still exists → 410-ish via 404 page
    return new Response(null, { status: 404, headers: { ...buildDetailHeaders() } });
  }
  const r2Base = String(env.R2_PUBLIC_BASE ?? '').trim().replace(/\/$/, '');
  const fragment = buildDetailEventFragment(event, r2Base);
  const marker = '<div data-live-d1-detail="1"></div>';
  if (staticHtml.includes(marker)) {
    staticHtml = staticHtml.replace(marker, fragment);
    staticHtml = staticHtml.replace(/<span id="live-title">[\s\S]*?<\/span>/, `<span id="live-title">${esc(event.title)}</span>`);
    return new Response(staticHtml, { status: 200, headers: buildDetailHeaders() });
  }
  // Built page predates the live markers → append a live data band and fix the
  // flyer link if the built one went stale.
  staticHtml = staticHtml.replace('</main>', `${fragment}</main>`);
  return new Response(staticHtml, { status: 200, headers: buildDetailHeaders() });
}

function buildDetailHeaders() {
  return {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'public, max-age=0, s-maxage=15',
    ...SECURITY_HEADERS,
    'x-live-d1': '1',
  };
}
