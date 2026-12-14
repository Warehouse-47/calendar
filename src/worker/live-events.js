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
  for (const section of SECTION_ORDER) {
    const list = sections[section.key];
    parts.push(`<div class="lifecycle-section" data-lifecycle-section="${esc(section.key)}">
                    <div class="lifecycle-divider flex items-center gap-4 px-4 sm:px-6 md:px-8 py-5 border-b brutalist-border bg-white/[0.03] sticky top-0 z-10 uppercase">
                        <span class="mono text-xs tracking-[0.3em] uppercase">${esc(section.label)}</span>
                        <span class="mono text-xs opacity-40 tracking-[0.2em]">${list.length} RECORDS</span>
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

  // Flyer/deck link: swap href on the marked anchor regardless of attribute
  // order. When D1 has NO deck URL but the build page has one, hide the
  // button (a wrong link is worse than none).
  if (fields.flyer) {
    out = swapAttrOnMarkedTag(out, 'flyer', 'href', fields.flyer);
    if (/style="display:none"/.test((/<a[^>]*data-live="flyer"[^>]*>/.exec(out) || [''])[0])) {
      out = out.replace(/(<a [^>]*data-live="flyer"[^>]*?) style="display:none"/, '$1');
    }
  } else {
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
  const interestEndpoint = String(interestEndpointGlobal ?? '').trim();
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
  const dataBand = `<section class="grid grid-cols-1 md:grid-cols-12 gap-0 min-h-[40vh]">
    <div class="p-4 sm:px-6 md:px-8 border-b brutalist-border bg-white/5 mono text-xs uppercase md:col-span-12">
      ${rows.filter(([, v]) => v && String(v).trim() && String(v).trim().toUpperCase() !== 'TBA').map(([label, value]) => `<p><span class="opacity-50">[ ${esc(label)} ]</span> ${esc(value)}</p>`).join('\n')}
      ${event.partnershipCategories ? `<p class="opacity-50">[ RELEVANT BRAND PARTNERSHIP CATEGORIES ]</p><p class="normal-case">${esc(event.partnershipCategories)}</p>` : ''}
      ${event.about ? `<p class="opacity-50 mt-4">[ ABOUT ]</p><p class="normal-case">${esc(event.about)}</p>` : ''}
      ${flyerUrl ? `<p class="mt-4"><a href="${esc(flyerUrl)}" target="_blank" rel="noreferrer" class="inline-block border border-white px-3 py-2 uppercase hover:bg-white hover:text-black action-button">Open Presentation Deck</a></p>` : ''}
      <div class="mt-6 flex flex-wrap items-center gap-3 action-row">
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
<title>W47 // ${esc(event.title)}</title>
</head>
<body>
<div class="grain-overlay"></div>
<main>
<header class="p-4 sm:p-6 md:p-8 border-b brutalist-border flex flex-col md:flex-row md:justify-between md:items-end gap-4">
<a href="/" class="mono text-xs uppercase opacity-60 hover:opacity-100">[ ← BACK_TO_MANIFEST ]</a>
</header>
<section class="border-b brutalist-border px-4 sm:px-6 md:px-8 py-7 md:py-10 uppercase">
<p class="mono text-xs opacity-60 mb-3">${esc(event.dateDisplay)} // ${esc(event.locationDisplay)}</p>
<h1 class="text-5xl md:text-7xl font-black tracking-tighter leading-none">${esc(event.title)}</h1>
<p class="mono text-xs mt-4 opacity-70">// ${esc(event.category)}</p>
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
    if (!event2) return staticResponse;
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
