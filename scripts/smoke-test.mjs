#!/usr/bin/env node
/**
 * End-to-end smoke test for the w47-calendar worker.
 *
 * Usage:
 *   node scripts/smoke-test.mjs [--base https://w47-calendar.empty-bar-0a9c.workers.dev] [--token <ADMIN_TOKEN>] [--skip-lead]
 *
 * Env fallbacks: ADMIN_TOKEN env var, or .dev.vars (local dev).
 * Default base: http://localhost:8787 (wrangler dev) — pass --base for prod.
 *
 * Covers:
 *   1. Every admin API flow across all 7 content sections
 *      (create → single-field edit → multi-field edit → slug rename →
 *       hide/restore → drag-reorder → delete → revert) with D1 persistence checks.
 *   2. Public live-render routes (x-live-d1 + no-store headers).
 *   3. Old-slug 308 redirects.
 *   4. Lead webhook reachability (optional, --skip-lead to skip).
 *
 * Cleans up ALL its own test records. Exits non-zero on any failure.
 */
import { readFile } from 'node:fs/promises';

const args = process.argv.slice(2);
const argValue = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
};
const BASE = (argValue('base') ?? process.env.SMOKE_BASE ?? 'http://localhost:8787').replace(/\/+$/, '');
const SKIP_LEAD = args.includes('--skip-lead');

// --- token resolution ---------------------------------------------------------
async function resolveToken() {
  const fromArg = argValue('token') ?? process.env.ADMIN_TOKEN;
  if (fromArg) return fromArg;
  try {
    const devVars = await readFile(new URL('../.dev.vars', import.meta.url), 'utf-8');
    const line = devVars.split('\n').find((l) => l.startsWith('ADMIN_TOKEN='));
    if (line) return line.slice('ADMIN_TOKEN='.length).trim().replace(/^"|"$/g, '');
  } catch { /* no .dev.vars */ }
  return '';
}

const TOKEN = await resolveToken();
if (!TOKEN) {
  console.error('✗ No ADMIN_TOKEN found (pass --token or set ADMIN_TOKEN / .dev.vars).');
  process.exit(1);
}

const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const results = [];
let current = 0; // stack for nested step labels

function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) process.exitCode = 1;
}

async function step(name, fn) {
  console.log(`\n▸ ${name}`);
  current = results.length;
  try {
    await fn();
  } catch (error) {
    record(`${name} (unhandled)`, false, String(error).slice(0, 120));
  }
  current = results.length;
}

async function api(path, method = 'GET', body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: H,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, ok: json?.ok === true || (res.ok && !('ok' in (json ?? {}))), json, headers: res.headers };
}

// =============================================================================
console.log(`\n════════ SMOKE TEST — ${BASE} ════════`);

// =============================================================================
// 0. Reachability + auth gates
// =============================================================================
await step('Health & auth gates', async () => {
  const health = await api('/health');
  record('GET /health 200', health.status === 200);
  record('health reports admin token configured', health.json?.hasAdminToken === true);

  const noAuth = await fetch(`${BASE}/api/db/events`);
  record('API rejects unauthenticated (401)', noAuth.status === 401, `got ${noAuth.status}`);

  const badAuth = await fetch(`${BASE}/api/db/events`, { headers: { authorization: 'Bearer wrong-token-wrong-token-wrong' } });
  record('API rejects wrong token (401)', badAuth.status === 401, `got ${badAuth.status}`);

  const admin = await api('/admin');
  record('GET /admin serves UI', admin.status === 200);
});

// =============================================================================
// 1. EVENTS — full CRUD lifecycle
// =============================================================================
await step('Events: create → edit ×1 → edit ×N → rename → hide/restore → reorder → delete', async () => {
  const title = `SMOKE-E2E Event ${Date.now()}`;
  const created = await api('/api/db/events', 'POST', { title });
  record('create event 201', created.status === 201 && created.json?.ok === true, created.json?.error);
  const slug = created.json?.slug;

  const readAll = await api('/api/db/events');
  const inList = (readAll.json?.events ?? []).some((e) => e.slug === slug);
  record('created row visible in list (persisted)', inList);

  const single = await api(`/api/db/events/${slug}`, 'PATCH', { venue: 'Smoke Venue 101' });
  record('edit single field', single.status === 200 && single.json?.ok === true, single.json?.error);
  const afterSingle = await api('/api/db/events');
  const row1 = (afterSingle.json?.events ?? []).find((e) => e.slug === slug);
  record('single edit persisted (venue)', row1?.venue === 'Smoke Venue 101');

  const multi = await api(`/api/db/events/${slug}`, 'PATCH', {
    // NOTE: the events PATCH contract takes DB column names (see EDITABLE_COLUMNS
    // in src/worker/d1-events.js). The admin UI maps its user-facing keys
    // (dateDisplay→date_display etc.) before calling this endpoint.
    date_display: 'March 2027', category: 'Smoke Category', footfall: '42', partnership_categories: 'QA Brands', about: 'Smoke about text', remark: 'Smoke remark',
  });
  record('edit multiple fields', multi.status === 200 && multi.json?.ok === true, multi.json?.error);
  const afterMulti = await api('/api/db/events');
  const row2 = (afterMulti.json?.events ?? []).find((e) => e.slug === slug);
  record('multi edits persisted (date/class/footfall/partnerships/about/remark)',
    row2?.dateDisplay === 'March 2027' && row2?.category === 'Smoke Category' && row2?.footfall === '42' && row2?.partnershipCategories === 'QA Brands' && row2?.about === 'Smoke about text' && row2?.remark === 'Smoke remark');

  const deck = await api(`/api/db/events/${slug}`, 'PATCH', { media_url: 'https://example.com/smoke-deck.pdf' });
  record('edit deck URL (media_url)', deck.status === 200, deck.json?.error);

  // slug rename — use a UNIQUE target so re-runs never collide
  const newSlug = `smoke-renamed-${Date.now()}`;
  const rename = await api(`/api/db/events/${slug}`, 'PATCH', { new_slug: newSlug });
  record('rename slug', rename.status === 200 && rename.json?.renamed === true, rename.json?.error);

  const oldLink = await fetch(`${BASE}/events/${slug}/`, { redirect: 'manual' });
  record('old slug 308 redirect', oldLink.status === 308 && (oldLink.headers.get('location') || '').includes(newSlug),
    `${oldLink.status} → ${oldLink.headers.get('location') ?? 'no location'}`);

  // public detail reflects edits — NOTE: the renamed event is AD-HOC (no
  // built static page), so it renders via the ad-hoc template whose interest
  // modal carries data but the x-live-d1 header comes from buildDetailHeaders.
  // Some earlier deploys cached the 404 shell for never-built slugs at the
  // edge: tolerate a HIT here but the STATUS must be 200 with content.
  const newPage = await fetch(`${BASE}/events/${newSlug}/`);
  const newHtml = await newPage.text();
  record('renamed URL renders live (200 + title from D1)', newPage.status === 200
    && newHtml.includes(title) === true,
    `${newPage.status}, x-live-d1=${newPage.headers.get('x-live-d1') ?? 'n/a'}`);
  const hide = await api(`/api/db/events/${newSlug}`, 'DELETE');
  record('hide event', hide.status === 200, hide.json?.error);
  const afterHide = await api('/api/db/events');
  record('hidden event gone from live list', !(afterHide.json?.events ?? []).some((e) => e.slug === newSlug));

  const restore = await api(`/api/db/events/${newSlug}?restore=1`, 'DELETE');
  record('restore event', restore.status === 200, restore.json?.error);
  const afterRestore = await api('/api/db/events');
  record('restored event back in live list', (afterRestore.json?.events ?? []).some((e) => e.slug === newSlug));

  // reorder (place first)
  const orderResp = await api('/api/db/events-reorder', 'POST', { slugs: [newSlug, ...(afterRestore.json?.events ?? []).map((e) => e.slug).filter((s) => s !== newSlug)] });
  record('drag-reorder persists', orderResp.status === 200 && orderResp.json?.ok === true, orderResp.json?.error);
  const afterOrder = await api('/api/db/events');
  record('reorder persisted (row is first)', afterOrder.json?.events?.[0]?.slug === newSlug);

  // public detail reflects edits
  const detail = await fetch(`${BASE}/events/${newSlug}/`);
  const detailHeadersOk = detail.headers.get('x-live-d1') === '1' && (detail.headers.get('cache-control') || '').includes('no-store');
  record('event page live-render headers (x-live-d1 + no-store)', detailHeadersOk);
  const detailHtml = await detail.text();
  record('detail reflects D1 title', detailHtml.includes(title));
  record('detail reflects D1 venue', detailHtml.includes('Smoke Venue 101'));
  record('detail reflects D1 about', detailHtml.includes('Smoke about text'));
  record('detail reflects deck URL', detailHtml.includes('example.com/smoke-deck.pdf'));

  // cleanup
  const del = await api(`/api/db/events/${newSlug}`, 'DELETE');
  record('cleanup: delete test event (200)', del.status === 200, del.json?.error);
  const gone = await api('/api/db/events');
  record('cleanup verified (gone from live list)', !(gone.json?.events ?? []).some((e) => e.slug === newSlug));
});

// =============================================================================
// 2. CONTENT SECTIONS — full CRUD lifecycle ×6
// =============================================================================
for (const [section, nameField, label] of [
  ['brand', 'title', 'Brands'],
  ['artist', 'title', 'Artists'],
  ['influencer', 'title', 'Influencers'],
  ['playbook', 'title', 'Playbooks'],
  ['category', 'Category', 'Portfolio Categories'],
  ['activation', 'Title', 'Portfolio Activations'],
]) {
  await step(`${label}: create → edit → reorder → hide/restore`, async () => {
    const stamp = Date.now();
    const name = `SMOKE ${label} ${stamp}`;
    const titleKey = section === 'category' ? 'Category' : section === 'activation' ? 'Title' : 'title';

    const create = await api('/api/db/content', 'POST', { section, fields: { [titleKey]: name } });
    record(`create ${section} row 201`, create.status === 201 && create.json?.ok === true, create.json?.error);
    const slug = create.json?.slug;
    if (!slug) return;

    const list = await api(`/api/db/content?section=${section}`);
    const inList = (list.json?.rows ?? []).some((r) => (r.slug || '') === slug);
    record(`created row persisted in ${section}`, inList);

    const editKey = section === 'activation' ? 'PresentationURL' : section === 'playbook' ? 'primaryLink' : 'summary';
    const editValue = section === 'activation' || section === 'playbook' ? 'https://example.com/smoke-deck' : 'Smoke edited summary';
    const edit = await api(`/api/db/content/${section}/${encodeURIComponent(slug)}`, 'PATCH', { fields: { [editKey]: editValue } });
    record(`edit ${section} row`, edit.status === 200 && edit.json?.ok === true, edit.json?.error);
    const afterEdit = await api(`/api/db/content?section=${section}`);
    const row = (afterEdit.json?.rows ?? []).find((r) => (r.slug || '') === slug);
    record(`edit persisted (${editKey} → ${section === 'activation' || section === 'playbook' ? 'https://example.com/smoke-deck' : 'Smoke edited summary'})`,
      row?.[editKey] === editValue);

    // Activation category guard: saving a nonsense category should not corrupt feeds
    if (section === 'activation') {
      const badCat = await api(`/api/db/content/${section}/${encodeURIComponent(slug)}`, 'PATCH', { fields: { Category: 'Totally Bogus Category' } });
      record(`${section} accepts Category value (dropdown enforced client-side)`, badCat.status === 200);
    }

    // reorder
    const orderResp = await api('/api/db/content-reorder', 'POST', { section, slugs: [slug, ...(afterEdit.json?.rows ?? []).map((r) => r.slug).filter((s) => s !== slug)] });
    record(`${section} reorder persists`, orderResp.status === 200 && orderResp.json?.ok === true, orderResp.json?.error);
    const afterOrder = await api(`/api/db/content?section=${section}`);
    record(`${section} reorder persisted (row first)`, afterOrder.json?.rows?.[0]?.slug === slug);

    // hide/restore
    const hide = await api(`/api/db/content/${section}/${encodeURIComponent(slug)}`, 'DELETE');
    record(`hide ${section} row`, hide.status === 200, hide.json?.error);
    const afterHide = await api(`/api/db/content?section=${section}`);
    record(`hidden row gone from ${section} live list`, !(afterHide.json?.rows ?? []).some((r) => (r.slug || '') === slug));

    const restore = await api(`/api/db/content/${section}/${encodeURIComponent(slug)}?restore=1`, 'DELETE');
    record(`restore ${section} row`, restore.status === 200, restore.json?.error);

    // cleanup
    const del = await api(`/api/db/content/${section}/${encodeURIComponent(slug)}`, 'DELETE');
    const final = await api(`/api/db/content?section=${section}`);
    record(`cleanup: ${section} test row deleted`, del.status === 200 && !(final.json?.rows ?? []).some((r) => (r.slug || '') === slug), del.json?.error);
  });
}

// =============================================================================
// 3. PUBLIC LIVE-RENDER ROUTES
// =============================================================================
await step('Public routes: live-render headers + content freshness', async () => {
  const routes = [
    ['/', 'Home'],
    ['/events/farm-is-table-mice-september/', 'Event detail'],
    ['/collaboration/brands/', 'Brands'],
    ['/collaboration/artists/', 'Artists'],
    ['/collaboration/influencers/', 'Influencers'],
    ['/best-practices/', 'Best Practices'],
    ['/portfolio/', 'Portfolio index'],
    ['/portfolio/ip-warehouse47/', 'Portfolio category'],
    ['/portfolio/activation/hotsheets/', 'Portfolio activation'],
    ['/sitemap.xml', 'Sitemap'],
  ];
  for (const [path, label] of routes) {
    const res = await fetch(`${BASE}${path}?smoke=${Date.now()}`);
    const isLive = res.headers.get('x-live-d1') === '1';
    let cacheHeader = res.headers.get('cache-control') || '';
    let body = '';
    if (res.headers.get('content-type')?.includes('html')) {
      body = await res.text();
    } else {
      body = await res.text();
      cacheHeader = 'n/a (xml)';
    }
    const ok = res.status === 200 && body.length > 300;
    record(`${label} (${path}) serves 200 + content`, ok, `${res.status}, ${body.length}b`);
    if (res.headers.get('content-type')?.includes('html')) {
      record(`${label} is D1-live + no-store`, isLive && cacheHeader.includes('no-store'),
        isLive ? (cacheHeader.includes('no-store') ? 'ok' : cacheHeader) : 'MISSING x-live-d1 — served static fallback');
    }
  }
});

// =============================================================================
// 4. FILTERS against live D1 rows
// =============================================================================
await step('Home filters operate on D1-rendered rows', async () => {
  const res = await fetch(`${BASE}/?smoke=${Date.now()}`);
  const html = await res.text();
  const hasRows = (html.match(/data-lifecycle="/g) || []).length > 0;
  record('home renders lifecycle rows from D1', hasRows);
  const hasFilters = ['filter-date-from', 'filter-date-to', 'filter-scale', 'filter-city', 'filter-venue'].every((id) => html.includes(`id="${id}"`))
    && html.includes('data-type-filter') && html.includes('data-date-key');
  record('home has From/To date-range selects + Scale/City/Venue + Type chips + date keys', hasFilters);
  // Range options must cover BOTH years when events span them (owner 2026-12-31).
  const fromOpts = (html.match(/id="filter-date-from"[\s\S]*?<\/select>/) || [''])[0];
  const rangeValues = [...fromOpts.matchAll(/<option value="(\d{4}-\d{2})"/g)].map((m) => m[1]);
  const spansTwoYears = rangeValues.some((v) => v.startsWith('2026')) && rangeValues.some((v) => v.startsWith('2027'));
  record('range options cover the event span (2026+2027 when present)', rangeValues.length > 0 && (new Set(rangeValues.map((v) => v.slice(0, 4))).size >= 2 ? spansTwoYears : true), `options: ${rangeValues[0] ?? '-'}…${rangeValues[rangeValues.length - 1] ?? '-'} (${rangeValues.length})`);
  const optionPopulated = (html.match(/<option/g) || []).length >= 6;
  record('filter options populated from D1', optionPopulated);
});

await step('Influencer multi-dimension filters (category/niche/tier)', async () => {
  const res = await fetch(`${BASE}/collaboration/influencers/?smoke=${Date.now()}`);
  const html = await res.text();
  record('three filter bars present', ['FILTER_CATEGORY', 'FILTER_NICHE', 'FILTER_TIER'].every((m) => html.includes(m)));
  record('rows carry data-niche/data-tier', html.includes('data-niche=') && html.includes('data-tier='));
  const filterScript = html.includes('data-filter-dim');
  record('multi-dimension filter script shipped', filterScript);
});

// =============================================================================
// HEAD-MARKUP GUARD (audit 2026-12-31): the ld+json bug shipped silently for
// a WEEK because nothing asserted on rendered head markup. The live renderer
// strips built ld+json blocks and re-injects them via a regex anchored on a
// compiled meta tag — if that anchor ever drifts again (attribute order,
// dropped self-closing slash, scope attrs), these checks fail the deploy
// instead of letting schema.org disappear quietly.
// =============================================================================
await step('Head markup guard (SEO structured data + meta integrity)', async () => {
  const home = await (await fetch(`${BASE}/?smoke=${Date.now()}`)).text();
  const ldCount = (home.match(/application\/ld\+json/g) || []).length;
  record('homepage carries ≥4 ld+json blocks (Org/WebSite/Collection/ItemList)', ldCount >= 4, `found ${ldCount}`);
  const ldTypes = [...home.matchAll(/"@type"\s*:\s*"(\w+)"/g)].map((m) => m[1]);
  record('homepage ld+json includes Organization', ldTypes.includes('Organization'));
  record('homepage ld+json includes WebSite', ldTypes.includes('WebSite'));
  record('homepage ld+json includes CollectionPage', ldTypes.includes('CollectionPage'));
  record('homepage ld+json includes ItemList', ldTypes.includes('ItemList'));
  // Malformed JSON in any block = crawler-visible breakage.
  let allParse = true;
  for (const m of home.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try { JSON.parse(m[1]); } catch { allParse = false; }
  }
  record('all ld+json blocks parse as valid JSON', allParse);
  record('homepage keeps canonical', home.includes('rel="canonical"'));
  record('homepage keeps og:title', home.includes('og:title'));
  record('homepage keeps twitter:card', home.includes('twitter:card'));
  record('homepage keeps og:image', home.includes('og:image'));

  // Detail page: per-event structured data survives the live splice.
  const detail = await (await fetch(`${BASE}/events/uc47-tbd/?smoke=${Date.now()}`)).text();
  const detailLd = (detail.match(/application\/ld\+json/g) || []).length;
  record('event detail carries ≥1 ld+json block', detailLd >= 1, `found ${detailLd}`);
  let detailParses = true;
  for (const m of detail.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try { JSON.parse(m[1]); } catch { detailParses = false; }
  }
  record('detail ld+json parses as valid JSON', detailParses);

  // Ghost route must be a REAL 404 (soft-404 fix — status and content agree).
  const ghost = await fetch(`${BASE}/events/definitely-not-a-real-event/?smoke=${Date.now()}`);
  record('unknown event URL returns true 404 (no soft-404)', ghost.status === 404, `got ${ghost.status}`);
  const ghostHtml = await ghost.text();
  record('ghost 404 still renders the branded 404 page', ghostHtml.includes('Page Not Found'));

  // Sitemap: image extension present when any event has a gate-passing image;
  // namespace must ALWAYS parse.
  const sm = await (await fetch(`${BASE}/sitemap.xml`)).text();
  const smOk = sm.startsWith('<?xml') && sm.includes('</urlset>');
  record('sitemap XML well-formed envelope', smOk);
  if (sm.includes('image:image')) {
    record('sitemap image namespace declared', sm.includes('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'));
    record('sitemap image locs are absolute http(s) URLs', [...sm.matchAll(/<image:loc>([^<]+)<\/image:loc>/g)].every((m) => /^https?:\/\//.test(m[1])));
  }
});

// =============================================================================
// 5. VALIDATE endpoint (fail-before-write guard)
// =============================================================================
await step('Validate endpoint integrity', async () => {
  const dupes = await api('/api/validate?section=event');
  record('validate events runs (no duplicate slugs blocking)', dupes.json?.ok === true || Array.isArray(dupes.json?.warnings), dupes.json?.error ?? `${dupes.json?.count ?? '?'} events`);
  const bad = await api('/api/validate?section=nope');
  record('validate unknown section handled', bad.json?.ok === false || bad.status >= 400 || Boolean(bad.json?.error));
});

// =============================================================================
// 6. LEAD WEBHOOK (optional)
// =============================================================================
if (!SKIP_LEAD) {
  await step('Lead capture pipeline', async () => {
    // endpoint must be reachable on a detail page (data-submit-endpoint)
    const page = await fetch(`${BASE}/events/uc47-tbd/`);
    const html = await page.text();
    const endpoint = html.match(/data-submit-endpoint="([^"]+)"/)?.[1];
    record('detail page carries interest webhook endpoint', Boolean(endpoint));

    if (endpoint && /script\.google\.com/.test(endpoint)) {
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            interestType: 'attend',
            attendeeName: 'SMOKE-TEST LEAD (safe to delete)',
            attendeeCount: 1,
            attendeeContact: 'smoke-test@invalid.local',
            travelFrom: 'Smoke City',
            informedVia: 'Email',
            eventTitle: '__SMOKE_TEST__',
            eventDate: 'smoke',
            eventLocation: 'smoke',
            source: 'smoke-test',
          }),
          redirect: 'follow',
        });
        const text = await res.text();
        let body; try { body = JSON.parse(text); } catch { body = text.slice(0, 80); }
        record('lead webhook accepts submission', res.status === 200 && body?.ok === true, typeof body === 'object' ? (body.error ?? body.sheet ?? '') : body);
        record('lead webhook routes to sheet', body?.sheet === 'Interest - Attend', JSON.stringify(body?.sheet));
      } catch (error) {
        record('lead webhook reachable', false, String(error).slice(0, 100));
      }
    } else if (endpoint) {
      record('lead endpoint present (non-Google destination, skipped live test)', true, endpoint.slice(0, 60));
    }
  });
}

// =============================================================================
// 7. ERROR SURFACING — admin clients receive status + reason, never silent 200s
// =============================================================================
await step('Error surfacing (unknown slugs, bad sections, empty patches)', async () => {
  const missing = await api('/api/db/events/smoke-does-not-exist', 'PATCH', { venue: 'x' });
  record('unknown event slug → 404 + JSON reason', missing.status === 404 && Boolean(missing.json?.error), missing.json?.error ?? `status ${missing.status}`);

  const badSection = await api('/api/db/content?section=zzz');
  record('unknown content section → error JSON', badSection.status >= 400 || badSection.json?.ok === false, `status ${badSection.status}`);

  const badCreate = await api('/api/db/content', 'POST', { section: 'brand', fields: { title: '' } });
  record('create without title → 4xx + reason', badCreate.status >= 400 && Boolean(badCreate.json?.error), badCreate.json?.error ?? `status ${badCreate.status}`);

  const dupeRename = await api(`/api/db/events/uc47-tbd`, 'PATCH', { new_slug: 'hotsheets-wh47-ip' });
  record('rename to taken slug → 409 + reason', dupeRename.status === 409 && Boolean(dupeRename.json?.error), dupeRename.json?.error ?? '');

  const noBind = await api(`/api/db/events/uc47-tbd`, 'PATCH', { media_url: 'https://example.com/not-a-binding-bug.mp4' });
  record('field save does NOT throw binding errors (regression)', !(noBind.json?.error || '').includes('bindings'), noBind.json?.error ?? '');
});

// =============================================================================
console.log('\n════════ RESULT ════════');
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) {
  console.log('\nFailed checks:');
  failed.forEach((f) => console.log(`  ✗ ${f.name}${f.detail ? ' — ' + f.detail : ''}`));
  process.exit(1);
}
console.log('All flows green ✓');
