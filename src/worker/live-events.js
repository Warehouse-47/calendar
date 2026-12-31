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

import { normalizeEvents, computeLifecycle, MONTHS, isImageUrl, parseEventDate } from '../lib/events-core.js';
import { listEventRows, rowToEvent } from './d1-events.js';
// Structured data parity (audit fix 2026-12-31): ad-hoc pages were the ONLY
// pages without ld+json — the compiled-markup splice can't run on them (they
// have no built head), so the per-event Event schema is constructed here in
// worker-side code instead. Falls back gracefully; never 500s over metadata.
const SITE_URL = 'https://calendar.warehouse47.com';

function eventLdJson(event) {
  const startDateIso = parseDateToIsoWorker(event.dateDisplay);
  const lifecycle = computeLifecycle(event);
  const isHistory = lifecycle === 'HISTORY';
  const parts = String(event.locationDisplay ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: event.title,
    url: `${SITE_URL}/events/${event.slug}`,
    description: event.about || event.remark || `Discover ${event.title} on Warehouse47 Calendar.`,
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    eventStatus: 'https://schema.org/EventScheduled',
    ...(startDateIso && !isHistory ? { startDate: startDateIso } : {}),
    ...(isHistory && startDateIso ? { previousStartDate: startDateIso } : {}),
    location: {
      '@type': 'Place',
      name: event.venue || event._normalized?.venue || parts[0] || 'Venue TBA',
      address: {
        '@type': 'PostalAddress',
        addressLocality: event._normalized?.city || parts[0] || '',
        addressCountry: event._normalized?.country || parts[1] || '',
      },
    },
    organizer: { '@type': 'Organization', name: 'Warehouse47', url: `${SITE_URL}/` },
    keywords: [event.category, event.partnershipCategories].filter(Boolean).join(', '),
  }).replace(/</g, '\\u003c');
}

/** Worker-side ISO date parse (mirrors seo.js parseDateToIso): the site's
 *  date grammar ("06th June 2026", "December 2026", TBA) is locale-fragile
 *  under naive Date.parse, so events-core's engine runs first. */
function parseDateToIsoWorker(dateInput) {
  try {
    const parsed = parseEventDate(dateInput);
    if (parsed?.date) return parsed.date.toISOString();
  } catch {}
  const text = String(dateInput ?? '').trim();
  if (!text) return '';
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? '' : new Date(ms).toISOString();
}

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

/** Event rows → normalized shape, identical to the build pipeline. The D1
 *  read model already carries links (final list), is_hero + hero_rank. */
function dbRowsToEvents(rows) {
  const mapped = rows.map(rowToEvent).filter((row) => pick(row, TITLE_KEYS) || row.title);
  // Re-run the slug-dedup + link-derivation pipeline for shape parity.
  return normalizeEvents(mapped);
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
                            data-date-key="${esc(n.dateKey || '')}"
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

// Owner 2026-12-31: ACTIVE section removed — computeLifecycle maps near-date
// events to UPCOMING, so ACTIVE stays empty and is skipped when rendering.
const HOMEPAGE_SECTIONS = SECTION_ORDER.filter((s) => s.key !== 'ACTIVE');

// Build-time PUBLIC_INTEREST_APPS_SCRIPT_URL is baked into static pages; the
// worker builds ad-hoc pages at request time, so the runtime var (set in
// wrangler vars or inherited from the build env) feeds the interest modal here.
let interestEndpointGlobal = '';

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
  for (const section of HOMEPAGE_SECTIONS) {
    const list = sections[section.key];
    parts.push(`<div class="lifecycle-section" data-lifecycle-section="${esc(section.key)}">
                    <div class="lifecycle-divider flex items-center gap-4 px-4 sm:px-6 md:px-8 py-5 border-b brutalist-border bg-white/[0.03] sticky top-0 z-10 uppercase">
                        <span class="mono text-xs tracking-[0.3em] uppercase">${esc(section.label)}</span>
                        <span class="mono text-xs opacity-40 tracking-[0.2em]">${list.length} RECORDS</span>
                        <span class="flex-1 border-t brutalist-border opacity-40" aria-hidden="true"></span>
                    </div>`);
    parts.push(list.map((e) => homepageRow(e, section.key)).join('\n'));
    // CLOSE each lifecycle section — during my earlier "empty-state rows are
    // gone" edit this closer was dropped, so every live-rendered section
    // nested inside the previous one (sticky dividers all shared one giant
    // parent rect → they piled at top:0 AND the is-scrolled-past boundary
    // logic could never fire). Section closers are load-bearing.
    parts.push('</div>');
  }
  return parts.join('\n');
}

// --- Hero showcase (owner 2026-12-31) ---------------------------------------

function r2Url(value, r2Base) {
  let raw = String(value ?? '').trim();
  if (!raw || /^n\/?a$/i.test(raw)) return '';
  if (/^r2:/i.test(raw)) {
    if (!r2Base) return '';
    return `${r2Base}/${raw.slice(3).replace(/^\//, '')}`;
  }
  return /^https?:\/\//i.test(raw) ? raw : '';
}

/** Cover-image URL with the IMAGE GATE applied: webpages (decks, IG) are
 *  links, not art. Falls back to the brand-mark placeholder URL. */
function coverImgUrl(event, r2Base) {
  const resolved = r2Url(event.eventFlyer, r2Base);
  // r2 resolutions are trusted; external URLs need the extension/host gate.
  if (/^r2:/i.test(String(event.eventFlyer ?? '').trim())) return resolved;
  return resolved && isImageUrl(resolved) ? resolved : '/og-default.png';
}

/** Showcase card markup — MUST match src/pages/index.astro's .hero-card
 *  structure (scoped CSS keys on the hash, so class names here survive).
 *  data-hero-rank + data-* filter attrs mirror the built cards. */
function heroCardHtml(event, r2Base) {
  const n = event._normalized ?? {};
  const resolvedMedia = r2Url(event.eventFlyer, r2Base);
  const isR2 = /^r2:/i.test(String(event.eventFlyer ?? '').trim());
  const mediaUrl = (resolvedMedia && (isR2 || isImageUrl(resolvedMedia))) ? resolvedMedia : '';
  const countryLine = n.country ? `${n.city || 'Location TBA'}, ${n.country}` : (n.city || 'Location TBA');
  const strike = event.status === 'sold_out' ? '<span class="absolute top-2 right-2 mono text-[11px] bg-black/80 border border-white/40 px-2 py-1 tracking-[0.2em] line-through">Sold out</span>' : '';
  return `<a href="/events/${esc(event.slug)}" class="hero-card group flex flex-col" data-hero-rank="${esc(event.hero_rank ?? '')}"
                            data-date-status="${esc(n.dateStatus || 'Confirmed')}"
                            data-date="${esc(event.dateDisplay.toUpperCase())}"
                            data-date-key="${esc(n.dateKey || '')}"
                            data-type="${esc(n.cleanType || 'Uncategorized')}"
                            data-scale="${esc(n.scaleTier || 'Scale TBA')}"
                            data-city="${esc(n.city || 'Location TBA')}"
                            data-venue="${esc(n.venue || 'Venue TBA')}"
                        >
                            <div class="hero-card__media">
                                ${mediaUrl ? `<img src="${esc(mediaUrl)}" alt="${esc(event.title)}" loading="lazy" class="absolute inset-0 h-full w-full object-cover grayscale group-hover:grayscale-0">` : `<div class="media-placeholder" aria-hidden="true"><span class="media-placeholder__mark">W·47</span></div>`}
                                <span class="absolute top-2 left-2 mono text-[11px] bg-black/80 border border-white/40 px-2 py-1 tracking-[0.2em]">#${esc(event.hero_rank ?? '—')}</span>
                                ${strike}
                            </div>
                            <div class="hero-card__body flex-1 flex flex-col justify-between">
                                <div>
                                    <div class="mono text-xs opacity-60 tracking-[0.08em] uppercase">${esc(event.dateDisplay)}</div>
                                    <div class="text-2xl md:text-3xl font-black tracking-tighter uppercase mt-2">${esc(event.title)}</div>
                                </div>
                                <div class="mono text-xs opacity-60 tracking-[0.08em] uppercase mt-4 flex items-center justify-between gap-2">
                                    <span>${esc(countryLine)}</span>
                                    <span class="opacity-50">//${esc(n.cleanType || 'General')}</span>
                                </div>
                            </div>
                        </a>`;
}

/** The <section aria-label="Showcase">…</section> block, or '' when no hero
 *  events exist (template collapses back to the sections-only layout). */
function buildHeroShowcase(events, r2Base) {
  const heroes = events
    .filter((e) => Number(e.is_hero) === 1)
    .sort((a, b) => Number(a.hero_rank ?? 99) - Number(b.hero_rank ?? 99))
    .slice(0, 6);
  if (heroes.length === 0) return '';
  return `<section class="border-b brutalist-border bg-white/5 px-4 sm:px-6 md:px-8 py-6 md:py-8" aria-label="Showcase">
            <div class="flex items-center gap-4 pb-5 uppercase">
                <span class="mono text-xs tracking-[0.3em]">Showcase</span>
                <span class="mono text-xs opacity-40 tracking-[0.2em]">${heroes.length} RECORDS</span>
                <span class="flex-1 border-t brutalist-border opacity-40" aria-hidden="true"></span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                ${heroes.map((e) => heroCardHtml(e, r2Base)).join('\n')}
            </div>
        </section>`;
}

/** Filter selects + type chips (they depend on the live event set). Mirrors
 *  the static build's construction exactly — leading ALL options included.
 *  DATE RANGE (owner 2026-12-31): From/To month-year options derived from the
 *  LIVE event set's dateKey values (a new year in D1 appears automatically). */
function buildFilterControls(events) {
  const uniqueSorted = (values) => [...new Set(values.filter((v) => String(v).trim().length > 0))].sort((a, b) => String(a).localeCompare(String(b)));
  const typeOpts = uniqueSorted(events.map((e) => String(e._normalized?.cleanType || 'Uncategorized').trim()));
  const scaleOpts = uniqueSorted(events.map((e) => String(e._normalized?.scaleTier || 'Scale TBA').trim()));
  const cityOpts = uniqueSorted(events.map((e) => String(e._normalized?.city || 'Location TBA').trim()));

  const MONTH_LABELS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const rangeKeys = uniqueSorted(events.map((e) => String(e._normalized?.dateKey || '').trim()).filter((k) => /^\d{4}-\d{2}$/.test(k)));
  const rangeOptions = rangeKeys
    .map((key) => {
      const year = key.slice(0, 4);
      const monthIdx = Number(key.slice(5, 7)) - 1;
      return { value: key, label: `${MONTH_LABELS[monthIdx] ?? monthIdx} ${year}` };
    });
  const rangeOptionHtml = rangeOptions.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
  const dateFromOptions = ['<option value="ALL">FROM — ANY</option>'].concat(rangeOptionHtml, ['<option value="Not Confirmed">NOT CONFIRMED</option>']).join('');
  const dateToOptions = ['<option value="ALL">TO — ANY</option>'].concat(rangeOptionHtml, ['<option value="Not Confirmed">NOT CONFIRMED</option>']).join('');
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
  return { dateFromOptions, dateToOptions, scaleOptions, cityOptions, typeButtons };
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
  const r2Base = String(env.R2_PUBLIC_BASE ?? '').trim().replace(/\/$/, '');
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

  // Hero showcase: replace the built one (if any) — anchored on the built
  // section's aria-label so it works whether or not heroes existed at build.
  const heroHtml = buildHeroShowcase(events, r2Base);
  const heroSectionRe = /<section[^>]*aria-label="Showcase"[\s\S]*?<\/section>/;
  if (heroSectionRe.test(staticHtml)) {
    if (heroHtml) {
      staticHtml = staticHtml.replace(heroSectionRe, heroHtml);
    } else {
      staticHtml = staticHtml.replace(heroSectionRe, '');
    }
  } else if (heroHtml) {
    // Built template has no showcase (build pre-dated this feature) — inject
    // before the lifecycle list section. LESSON (same class as the title-splice
    // landmine): compiled Astro tags carry extra attributes (data-astro-cid-…)
    // after class= — the anchored exact-match regex never fires, so [^>]* must
    // tolerate arbitrary attributes.
    staticHtml = staticHtml.replace(/<section class="min-h-screen"[^>]*>/, `${heroHtml}\n\n    <section class="min-h-screen">`);
  }

  const controls = buildFilterControls(events);
  staticHtml = staticHtml.replace(/(<select id="filter-date-from"[^>]*>)[\s\S]*?(<\/select>)/, (_m, open, close) => `${open}${controls.dateFromOptions}${close}`);
  staticHtml = staticHtml.replace(/(<select id="filter-date-to"[^>]*>)[\s\S]*?(<\/select>)/, (_m, open, close) => `${open}${controls.dateToOptions}${close}`);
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
  // Anchor: Astro 7 emits void metas WITHOUT the self-closing slash
  // (<meta … content="…">) — an earlier `\/>`-anchored regex never matched,
  // the pre-dropped blocks were never re-added, and structured data vanished
  // from EVERY live-rendered page. [^>]*> matches either form. If the anchor
  // is missing entirely (template drift), fail LOUD in the logs instead of a
  // silent drop: keep the static blocks (re-add before </title>).
  const ldAnchor = /(<meta name="twitter:image"[^>]*>|(<title>[^<]*<\/title>))/;
  const ldInjection = ldBlocks.map((block) => `<script type="application/ld+json">${block}</script>`).join('\n');
  if (ldAnchor.test(staticHtml)) {
    staticHtml = staticHtml.replace(ldAnchor, (_m, meta, titleTag) =>
      titleTag ? `${ldInjection}\n${titleTag}` : `${meta}\n${ldInjection}`);
  } else {
    console.error('[live-render] ld+json anchor missing from built homepage template — structured data not re-injected');
  }

  return new Response(staticHtml, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // no-store: homepage filters/rows change on admin Save instantly.
      'cache-control': 'no-store',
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

/**
 * Real live-event field values keyed by the data-live markers in the built
 * [slug].astro template. Values are HTML-escaped when spliced in; the interest
 * button's dataset attributes stay untouched (they carry the same title/date).
 */
/** Action-row buttons for one event's links list (up to 5). Used by both the
 *  built-template splice and the ad-hoc page renderer so both stay identical. */
function linkButtonsHtml(event) {
  const links = Array.isArray(event.links) ? event.links : [];
  return links
    .map(
      (link) => `<a href="${esc(link.url)}" target="_blank" rel="noreferrer" class="inline-block mono text-xs border border-white px-3 py-2 uppercase hover:bg-white hover:text-black action-button">${esc(link.title)}</a>`,
    )
    .join('\n        ');
}

function buildLiveFieldMap(event, r2Base) {
  const n = event._normalized ?? {};
  const flyerUrl = flyerLink(event, r2Base);
  return {
    badge: '[ EVENT_PROTOCOL ]',
    date: event.dateDisplay,
    location: event.locationDisplay,
    title: event.title,
    type: n.cleanType || event.type || '',
    scale: n.scaleTier || event.scaleTier || '',
    category: event.category,
    status: event.status === 'open' ? 'ACCESS OPEN' : 'CLOSED / SOLD OUT',
    venue: String(n.venue || '') || 'TBA',
    footfall: event.footfall || 'TBA',
    format: event.format || 'TBA',
    partnerships: event.partnershipCategories || 'TBA',
    about: event.about || 'No event brief shared yet.',
    remark: event.remark || '',
    flyer: flyerUrl,
  };
}

/** Swap one attribute value on the element carrying marker attrKey, no matter
 * what order href / data-live appear in the compiled tag. Astro emits
 * attributes in source order — the built page has `href` BEFORE `data-live`,
 * while the old regex assumed the reverse, so deck link swaps never fired. */
function swapAttrOnMarkedTag(html, marker, attr, value) {
  // Match the full <a …> / <button …> open tag that contains data-live="marker"
  const tagRe = new RegExp(`<(a|button|span)\\b[^>]*data-live="${marker}"[^>]*>`);
  const m = tagRe.exec(html);
  if (!m) return html;
  const tag = m[0];
  const attrRe = new RegExp(`(\\b${attr}=\\")([^\\"]*)(\\")`);
  if (attrRe.test(tag)) {
    const newTag = tag.replace(attrRe, (_a, open, _old, close) => `${open}${value}${close}`);
    return html.slice(0, m.index) + newTag + html.slice(m.index + tag.length);
  }
  // Element lacks the attribute → inject it (e.g. adding a deck to an event
  // built without one keeps the button present).
  const injected = tag.replace(/>$/, ` ${attr}="${value}">`);
  return html.slice(0, m.index) + injected + html.slice(m.index + tag.length);
}

/**
 * Splice live D1 values into the built page by replacing the CONTENT of each
 * [data-live=…] marker. Never appends, never duplicates: fields the template
 * doesn't have markers for keep their build-time values (stale but correct
 * structure); fields the DB doesn't know are left as-is.
 */
export function applyLiveFields(html, event, r2Base) {
  const fields = buildLiveFieldMap(event, r2Base);
  let out = html;

  // Simple text fields: replace inner content of [data-live=key].
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'flyer') continue;
    if (!value) continue;
    const pattern = new RegExp(`(data-live="${key}"[^>]*>)[\\s\\S]*?(</span>)`);
    out = out.replace(pattern, (_m, open) => `${open}${esc(value)}</span>`);
  }

  // Title (and other id-anchored markers): the built span carries extra Astro
  // attributes AFTER the id (`<span id="live-title" data-astro-cid-…>`), so the
  // anchored pattern must tolerate arbitrary attributes — an exact `id="…">`
  // match never fires and the title stays build-time (the "detail page shows
  // old values" bug). [^>]* tolerates any attribute order.
  out = out.replace(/(<span id="live-title"[^>]*>)[\s\S]*?(<\/span>)/, (_m, open) => `${open}${esc(event.title)}</span>`);

  // Interest button datasets: the modal script submits these attributes, so a
  // stale build-time date/location would prefill the lead with old values.
  out = out.replace(/(data-event-title=")[^"]*(")/, (_m, open, close) => `${open}${esc(event.title)}${close}`);
  out = out.replace(/(data-event-date=")[^"]*(")/, (_m, open, close) => `${open}${esc(event.dateDisplay ?? '')}${close}`);
  out = out.replace(/(data-event-location=")[^"]*(")/, (_m, open, close) => `${open}${esc(event.locationDisplay ?? '')}${close}`);

  // Flyer/deck link: when the built page has NO links container (pre-overhaul
  // build), fall back to swapping the legacy single deck anchor. When D1 has
  // NO deck URL but the build page has one, hide the button (a wrong link is
  // worse than none).
  if (fields.flyer) {
    if (/<div[^>]*data-live="links"/.test(out)) {
      // modern container handled below (applyLiveFields tail) — skip legacy swap
    } else {
      out = swapAttrOnMarkedTag(out, 'flyer', 'href', fields.flyer);
      if (/style="display:none"/.test((/<a[^>]*data-live="flyer"[^>]*>/.exec(out) || [''])[0])) {
        out = out.replace(/(<a [^>]*data-live="flyer"[^>]*?) style="display:none"/, '$1');
      }
    }
  } else if (!/<div[^>]*data-live="links"/.test(out)) {
    out = swapAttrOnMarkedTag(out, 'flyer', 'style', 'display:none');
  }

  // Remark row: the template always emits the row (hidden when empty at
  // build). Show it only when D1 carries a remark.
  const remarkRowRe = /(<p[^>]*data-remark-row[^>]*>)([\s\S]*?)(<\/p>)/;
  const remarkMatch = remarkRowRe.exec(out);
  if (remarkMatch) {
    let open = remarkMatch[1];
    if (fields.remark) {
      open = open.replace(/\s*style="display:none"/, ''); // reveal
    } else if (!/style="display:none"/.test(open)) {
      open = open.replace(/>$/, ' style="display:none">'); // hide
    }
    const body = `[ Remark ] <span data-live="remark">${esc(fields.remark || '')}</span>`;
    out = out.slice(0, remarkMatch.index) + open + body + remarkMatch[3] + out.slice(remarkMatch.index + remarkMatch[0].length);
  }

  // Custom links (owner 2026-12-31): only the LINK-BUTTON PART of the action
  // row is replaced. The regex anchors on the container open tag + the
  // interest button that FOLLOWS the links, so the interest button (and any
  // later siblings) always survive — a whole-container [\s\S]*?<\/div> match
  // would stop at the FIRST nested </div> and eat the button.
  const linksStripRe = /(<div[^>]*data-live="links"[^>]*>)([\s\S]*?)(<button[^>]*data-open-interest-modal)/;
  if (linksStripRe.test(out)) {
    const buttons = linkButtonsHtml(event);
    out = out.replace(linksStripRe, (_m, open, _old, tail) => `${open}${buttons}\n        ${tail}`);
  } else if (linkButtonsHtml(event)) {
    // Built page predates the links container — degrade to swapping the old
    // single deck anchor (keeps pre-migration builds functional).
    const first = event.links[0];
    if (first) out = swapAttrOnMarkedTag(out, 'flyer', 'href', first.url);
  }

  // Cover thumbnail (owner 2026-12-31): compact beside-title thumb on the
  // detail hero. No gate-passing image → the box collapses entirely via the
  // is-empty class (title takes full width). Image present → swap src on the
  // div's data-cover-src + the img (attribute order tolerated both ways).
  // REGEX NOTE: the thumb box contains a nested .media-placeholder div, so a
  // lazy [\s\S]*?<\/div> stops at the PLACEHOLDER's closer and never reaches
  // the img. Anchor through data-cover-img, then close BOTH divs.
  const coverRe = /<(?:section|div)[^>]*data-cover[^>]*>[\s\S]*?data-cover-img[\s\S]*?<\/div>\s*<\/(?:section|div)>|<(?:section|div)[^>]*data-cover[^>]*>[\s\S]*?<\/(?:section|div)>/;
  const coverMatch = coverRe.exec(out) || /<(?:section|div)[^>]*data-cover[^>]*>[\s\S]*?<\/(?:section|div)>/.exec(out);
  if (coverMatch) {
    const resolved = r2Url(event.eventFlyer, r2Base);
    const isR2 = /^r2:/i.test(String(event.eventFlyer ?? '').trim());
    const hasImage = Boolean(resolved && (isR2 || isImageUrl(resolved)));
    const coverUrl = hasImage ? resolved : '/og-default.png';
    let section = coverMatch[0];
    // is-empty: hide the whole thumb box. Removing the class is as important
    // as adding it (admin later uploads a real image → thumb reappears).
    const openTag = /^<(?:section|div)[^>]*>/.exec(section)?.[0] ?? '';
    let newOpen = openTag;
    const classAttrRe = /class="([^"]*)"/;
    const classMatch = classAttrRe.exec(openTag);
    if (classMatch) {
      const cleaned = classMatch[1].replace(/\s*is-empty/g, '');
      newOpen = openTag.replace(classAttrRe, `class="${hasImage ? cleaned : `${cleaned} is-empty`}"`);
    }
    if (newOpen !== openTag) {
      section = section.replace(openTag, newOpen);
    }
    section = section.replace(/(data-cover-src=")[^"]*(")/, (_a, open, close) => `${open}${esc(coverUrl)}${close}`);
    // Img src swap — attribute ORDER is not guaranteed in compiled markup
    // (established landmine, 5th instance): src may come BEFORE or AFTER
    // data-cover-img. Try both anchors.
    const srcFirstRe = /(<img[^>]*?\bsrc=")([^"]*)("[^>]*data-cover-img)/;
    const markerFirstRe = /(<img[^>]*data-cover-img[^>]*?\bsrc=")([^"]*)(")/;
    if (srcFirstRe.test(section)) {
      section = section.replace(srcFirstRe, (_b, open, _old, close) => `${open}${esc(coverUrl)}${close}`);
    } else if (markerFirstRe.test(section)) {
      section = section.replace(markerFirstRe, (_b, open, _old, close) => `${open}${esc(coverUrl)}${close}`);
    }
    out = out.slice(0, coverMatch.index) + section + out.slice(coverMatch.index + coverMatch[0].length);
  }

  return out;
}

/**
 * Full ad-hoc page for events created AFTER the last build. The built 404
 * page only carries the global Layout stylesheet — page-scoped CSS (_slug_
 * bundle: interest dialog, field grids) and the modal wiring script live on
 * built EVENT pages, so harvest the complete shell from one of those instead.
 * Cached per isolate: the built pages change only on deploy.
 */
let adHocShellCache = null; // { cssLinks, dialogHtml, scriptTags, origin }

async function getAdHocShell(env, origin) {
  if (adHocShellCache) return adHocShellCache;
  const shell = { cssLinks: '', dialogHtml: '', scriptTags: '' };

  // 1. Any built event page supplies dialog + scripts + every stylesheet.
  //    The asset manifest has no listing API — walk the D1 event list and try
  //    a few slugs until one resolves to a real built page.
  try {
    const listing = await listEventRows(env);
    const slugs = (listing.ok ? listing.rows : []).map((r) => r.slug).slice(0, 6);
    for (const slug of slugs) {
      let response;
      try {
        response = await env.ASSETS.fetch(new Request(new URL(`/events/${encodeURIComponent(slug)}/`, origin)));
      } catch {
        continue;
      }
      if (response.status !== 200) continue;
      const html = await response.text();
      const cssLinks = [...html.matchAll(/<link rel="stylesheet" href="[^"]*">/g)].map((m) => m[0]).join('\n');
      const dialogMatch = html.match(/<dialog class="interest-dialog"[\s\S]*?<\/dialog>/);
      const scripts = [...html.matchAll(/<script[^>]*\bsrc="[^"]*"[^>]*><\/script>/g)].map((m) => m[0]).join('\n');
      if (cssLinks) shell.cssLinks = cssLinks;
      if (dialogMatch) shell.dialogHtml = dialogMatch[0];
      if (scripts) shell.scriptTags = scripts;
      if (shell.cssLinks && shell.dialogHtml && shell.scriptTags) break;
    }
  } catch {
    // fall through to the 404-based shell below
  }

  // 2. Fallback: 404 template gives at least the global stylesheet.
  if (!shell.cssLinks) {
    try {
      const notFoundHtml = await (await env.ASSETS.fetch(new Request(new URL('/404.html', origin)))).text();
      const match = notFoundHtml.match(/<link rel="stylesheet" href="[^"]*">/);
      if (match) shell.cssLinks = match[0];
    } catch {}
  }

  adHocShellCache = shell;
  return shell;
}

export function buildAdHocDetailHtml(event, shell, r2Base) {
  const n = event._normalized ?? {};
  const flyerUrl = flyerLink(event, r2Base);
  const coverUrl = coverImgUrl(event, r2Base);
  const interestEndpoint = String(interestEndpointGlobal ?? '').trim();
  // Head parity with built pages: Organization + WebSite + per-event Event.
  const ldBlocks = [
    `{"@context":"https://schema.org","@type":"Organization","name":"Warehouse47","url":"${SITE_URL}"}`,
    `{"@context":"https://schema.org","@type":"WebSite","name":"Warehouse47 Calendar","url":"${SITE_URL}"}`,
    eventLdJson(event),
  ].join('\n');
  const rows = [
    ['Status', event.status === 'open' ? 'ACCESS OPEN' : 'CLOSED / SOLD OUT'],
    ['Type', String(n.cleanType || '')],
    ['Scale', String(n.scaleTier || '')],
    ['Venue', String(n.venue || '')],
    ['Footfall', event.footfall],
    ['Format', event.format],
    ['Brand Partnerships', event.partnershipCategories],
  ];
  // DESIGN PARITY (owner 2026-12-31 "make everything like the Hugel page"):
  // the ad-hoc data band previously stacked ALL fields in one 12-col block —
  // visibly different from built pages' 4-col spec sidebar + 8-col about
  // column. Mirror that exact two-column structure here.
  const specSidebar = rows
    .filter(([, v]) => v && String(v).trim() && String(v).trim().toUpperCase() !== 'TBA')
    .map(([label, value]) => `<p><span class="opacity-50">[${label}]</span><br /><span data-live="${label.toLowerCase().replace(/[^a-z]/g, '')}">${esc(value)}</span></p>`)
    .join('\n      ');
  const remarkRow = event.remark
    ? `<p class="mono text-xs uppercase mt-8 opacity-70" data-remark-row><span class="opacity-50">[ Remark ] </span><span data-live="remark">${esc(event.remark)}</span></p>`
    : '';
  const dataBand = `<section class="grid grid-cols-1 md:grid-cols-12 gap-0 min-h-[40vh]">
    <div class="md:col-span-4 border-b md:border-b-0 md:border-r brutalist-border p-4 sm:p-6 md:p-8 mono text-xs uppercase space-y-4">
      ${specSidebar}
    </div>

    <div class="md:col-span-8 p-4 sm:p-6 md:p-8 border-b brutalist-border">
      <h2 class="mono text-xs opacity-50 uppercase mb-4">[ About the event ]</h2>
      <p class="text-base leading-relaxed whitespace-pre-wrap"><span data-live="about">${esc(event.about || 'No event brief shared yet.')}</span></p>
      ${remarkRow}
      <div class="mt-8 flex flex-wrap items-center gap-3 action-row" data-live="links">
        ${linkButtonsHtml(event)}
        <button type="button" class="inline-block mono text-xs border border-white px-3 py-2 uppercase hover:bg-white hover:text-black action-button" data-open-interest-modal data-event-title="${esc(event.title)}" data-event-date="${esc(event.dateDisplay)}" data-event-location="${esc(event.locationDisplay)}" data-submit-endpoint="${esc(interestEndpoint)}">Register Interest</button>
      </div>
      <p class="mono text-xs uppercase opacity-55 mt-3">[ Interest options: Attend or Associate ]</p>
      <p class="mt-4 opacity-40">[ LIVE FROM D1 ]</p>
    </div>
  </section>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width" />
<meta name="description" content="${esc(String(event.about || event.title)).slice(0, 150)}" />
${shell.cssLinks}
<meta property="og:title" content="W47 // ${esc(event.title)}" />
<meta name="twitter:card" content="summary_large_image" />
${ldBlocks.split('\n').map((b) => `<script type="application/ld+json">${b}</script>`).join('\n')}
<title>W47 // ${esc(event.title)}</title>
</head>
<body>
<div class="grain-overlay"></div>
<main>
<header class="p-4 sm:p-6 md:p-8 border-b brutalist-border flex flex-col md:flex-row md:justify-between md:items-end gap-4">
<a href="/" class="mono text-xs uppercase opacity-60 hover:opacity-100 back-link">[ ← BACK_TO_MANIFEST ]</a>
</header>
<section class="border-b brutalist-border px-4 sm:px-6 md:px-8 py-7 md:py-10 uppercase">
<div class="detail-hero">
<div class="${esc(coverUrl && coverUrl !== '/og-default.png' ? 'detail-thumb' : 'detail-thumb is-empty')}" data-cover data-cover-src="${esc(coverUrl)}">${coverUrl && coverUrl !== '/og-default.png' ? '' : '<div class="media-placeholder" aria-hidden="true"><span class="media-placeholder__mark">W·47</span></div>'}<img src="${esc(coverUrl)}" alt="${esc(event.title)}" loading="lazy" data-cover-img class="detail-thumb__img"></div>
<div class="flex-1 min-w-0">
<p class="mono text-xs opacity-60 mb-3">${esc(event.dateDisplay)} // ${esc(event.locationDisplay)}</p>
<h1 class="text-4xl sm:text-5xl md:text-6xl font-black tracking-tighter leading-none">${esc(event.title)}</h1>
<p class="mono text-xs mt-4 opacity-70">// ${esc(event.category)}</p>
</div>
</div>
</section>
${dataBand}
</main>
${shell.dialogHtml}
${shell.scriptTags}
</body>
</html>`;
}

export async function renderEventDetail(env, slug, staticResponse, staticPageExists) {
  const r2Base = String(env.R2_PUBLIC_BASE ?? '').trim().replace(/\/$/, '');
  interestEndpointGlobal = String(env.PUBLIC_INTEREST_APPS_SCRIPT_URL ?? '').trim();
  let event;
  try {
    const events = await fetchEventsOrThrow(env);
    event = events.find((e) => e.slug === slug);
  } catch {
    return staticResponse; // D1 hiccup → untouched static build
  }

  if (!staticPageExists) {
    // Soft-404 GUARD (audit fix 2026-12-31): D1 lookup succeeded but the slug
    // is unknown AND no built page exists — this is a genuinely-unknown
    // event URL. Never serve the 404 template with HTTP 200 (crawlers read
    // the status, not the content — a soft-404 pollutes the index). 404 with
    // the styled 404 shell, no-store.
    if (!event) {
      let notFoundHtml;
      try {
        notFoundHtml = await (await env.ASSETS.fetch(new Request(new URL('/404.html', new URL(staticResponse.url).origin)))).text();
      } catch {
        return new Response(null, { status: 404, headers: buildDetailHeaders() });
      }
      return new Response(notFoundHtml, { status: 404, headers: { ...buildDetailHeaders(), 'cache-control': 'no-store' } });
    }
    // New event not in the last build: render a complete ad-hoc page using
    // the FULL built-page shell (all stylesheets + interest dialog + scripts)
    // so it matches the styled event pages instead of a bare 404-template.
    let event2 = event;
    if (!event2) {
      try {
        const events = await fetchEventsOrThrow(env);
        event2 = events.find((e) => e.slug === slug);
      } catch {
        return staticResponse;
      }
    }
    if (!event2) {
      // Belt-and-braces (shouldn't fire — event was found above).
      return new Response(null, { status: 404, headers: buildDetailHeaders() });
    }
    const shell = await getAdHocShell(env, new URL(staticResponse.url).origin);
    const html = buildAdHocDetailHtml(event2, shell, r2Base);
    return new Response(html, { status: 200, headers: buildDetailHeaders() });
  }

  if (!event) {
    // Soft deleted / renamed while the static page still exists → 404, but keep
    // the styled template shell instead of a bare response when possible.
    let staticHtml;
    try {
      staticHtml = await staticResponse.text();
    } catch {
      return new Response(null, { status: 404, headers: buildDetailHeaders() });
    }
    return new Response(staticHtml, { status: 404, headers: { ...buildDetailHeaders(), 'cache-control': 'no-store' } });
  }

  // Existing page: refresh the data-driven field values from D1 IN PLACE via
  // the [data-live=…] markers. Never appends — template drift degrades to
  // stale-but-single copy, never duplicates.
  let staticHtml;
  try {
    staticHtml = await staticResponse.text();
  } catch {
    return staticResponse;
  }
  const updatedHtml = applyLiveFields(staticHtml, event, r2Base);
  return new Response(updatedHtml, { status: 200, headers: buildDetailHeaders() });
}

function buildDetailHeaders() {
  return {
    'content-type': 'text/html; charset=utf-8',
    // no-store: detail pages must reflect admin edits INSTANTLY (the whole
    // Save=live model). s-maxage=15 delayed updates up to 15s.
    'cache-control': 'no-store',
    ...SECURITY_HEADERS,
    'x-live-d1': '1',
  };
}
