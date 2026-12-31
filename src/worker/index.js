/**
 * Calendar site worker: static assets (dist/) + admin at /admin.
 *
 * Static requests never reach this handler (only /admin* and /api/* are
 * routed to the worker via run_worker_first); everything else is served
 * straight from the edge asset manifest with 404-page fallback.
 *
 * Admin shares the SAME sheet pipeline as the build (src/lib/*-core.js) —
 * Google Sheets stays the single editorial master.
 *
 * Secrets (wrangler secret put):
 *   ADMIN_TOKEN   — bearer token for the admin UI/API (required)
 *   GITHUB_TOKEN  — contents:write + workflows:write (real publishes)
 *   GOOGLE_SERVICE_ACCOUNT_JSON — Editor service-account JSON (cell edits)
 *
 * Vars: GITHUB_OWNER/REPO/BRANCH/DEPLOY_WORKFLOW, EVENT_SHEET_ID,
 * COLLAB_SHEET_ID, PORTFOLIO_SHEET_ID, DRY_RUN ("1" = publish is a no-op).
 */

import { normalizeEvents, findNearDuplicateGroups } from '../lib/events-core.js';
import { normalizeCollaborationRows, COLLABORATION_SECTIONS } from '../lib/collaboration-core.js';
import { buildPortfolioOutput } from '../lib/portfolio-core.js';
import { toGoogleSheetCsvUrl } from '../lib/google-sheet-url.js';
import { parseCsvRows } from '../lib/csv.js';
import { adminHtml } from './admin-html.js';
import { mirrorSnapshots, readSnapshot as readSnapshotSection } from './d1-snapshots.js';
import { listContentRows, getContentRow, createContentRow, updateContentRow, setContentDeleted } from './d1-content.js';
import { renderHomepage, renderEventDetail } from './live-events.js';
import { renderCollaborationPage, renderPortfolioIndex, renderPortfolioCategory, renderActivationDetail, renderBestPractices } from './live-sections.js';
import { renderSitemap } from './live-sitemap.js';
import {
  listEventRows,
  getEventRow,
  createEvent,
  updateEvent,
  setEventDeleted,
  reorderEvents,
  rowToEvent,
} from './d1-events.js';
import { putMedia, deleteMedia, listMedia, mediaPublicUrl } from './r2-media.js';

const SHEET_TABS = {
  event: { sheetVar: 'EVENT_SHEET_ID', tab: null },
  brand: { sheetVar: 'COLLAB_SHEET_ID', tab: 'Brand' },
  artist: { sheetVar: 'COLLAB_SHEET_ID', tab: 'Artist' },
  playbook: { sheetVar: 'COLLAB_SHEET_ID', tab: 'Playbook' },
  influencer: { sheetVar: 'COLLAB_SHEET_ID', tab: 'Influencer' },
  category: { sheetVar: 'PORTFOLIO_SHEET_ID', tab: 'Category' },
  activation: { sheetVar: 'PORTFOLIO_SHEET_ID', tab: 'Activation' },
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extraHeaders },
  });
}

function timingSafeEqual(a, b) {
  let mismatch = 0;
  for (let i = 0; i < b.length; i += 1) {
    mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return mismatch === 0;
}

function checkAuth(request, env) {
  const token = String(env.ADMIN_TOKEN ?? '');
  if (!token) return { ok: false, error: 'ADMIN_TOKEN secret is not configured.' };
  const header = request.headers.get('authorization') ?? '';
  const expected = `Bearer ${token}`;
  if (header.length !== expected.length || !timingSafeEqual(header, expected)) {
    return { ok: false, error: 'Unauthorized' };
  }
  return { ok: true };
}

function sheetId(env, sectionKey) {
  return String(env[SHEET_TABS[sectionKey].sheetVar] ?? '').trim();
}

const COLLAB_TABS = { brand: 'Brand', artist: 'Artist', playbook: 'Playbook', influencer: 'Influencer' };

async function fetchSectionCsv(env, sectionKey) {
  const sheetIdValue = sheetId(env, sectionKey);
  if (!sheetIdValue) {
    throw new Error(`${SHEET_TABS[sectionKey].sheetVar} is not configured.`);
  }
  const base = `https://docs.google.com/spreadsheets/d/${sheetIdValue}/edit`;
  const tab = SHEET_TABS[sectionKey].tab;
  const csvUrl = toGoogleSheetCsvUrl(base, tab ? { sheetName: tab, } : undefined);
  const response = await fetch(csvUrl, { headers: { 'user-agent': 'W47-Admin' }, cf: { cacheTtl: 0 } });
  if (!response.ok) {
    throw new Error(`Sheet fetch failed for ${sectionKey}: status ${response.status}`);
  }
  return response.text();
}

function parseSheetCsv(csvText) {
  return parseCsvRows(csvText, { context: 'admin' }).rows;
}

async function buildSectionRows(env, sectionKey) {
  // D1 content_items is the master; the live sheet is the fallback/import
  // source (owner model 2026-12-14). This keeps Validate/preview honest about
  // what's actually live.
  if (sectionKey !== 'event') {
    const listing = await listContentRows(env, sectionKey);
    if (listing.ok && listing.rows.length > 0) {
      return { rows: listing.rows, warnings: [] };
    }
  }
  if (sectionKey === 'event') {
    const csvText = await fetchSectionCsv(env, 'event');
    return { rows: normalizeEvents(parseSheetCsv(csvText)), warnings: [] };
  }
  if (COLLAB_TABS[sectionKey]) {
    const csvText = await fetchSectionCsv(env, sectionKey);
    return { rows: normalizeCollaborationRows(parseSheetCsv(csvText), COLLAB_TABS[sectionKey]), warnings: [] };
  }
  if (sectionKey === 'activation' || sectionKey === 'category') {
    const { output, warnings } = await buildPortfolioOutput(`https://docs.google.com/spreadsheets/d/${sheetId(env, 'activation')}/edit`);
    return {
      rows: sectionKey === 'activation' ? output.Activation : output.Category,
      warnings: sectionKey === 'activation' ? warnings : [],
    };
  }
  throw new Error(`Unknown section: ${sectionKey}`);
}

// --- Sheets write-back (only used when GOOGLE_SERVICE_ACCOUNT_JSON is set) ---

function b64UrlFromBytes(bytes) {
  let bin = '';
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function stripPem(keyText) {
  return String(keyText)
    .replace(/-----BEGIN PRIVATE KEY-----/, '')
    .replace(/-----END PRIVATE KEY-----/, '')
    .replace(/\s+/g, '');
}

/** Standard base64 (with padding) — GitHub contents API requirement. */
function standardBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin);
}

async function getAccessToken(env) {
  const credsJson = String(env.GOOGLE_SERVICE_ACCOUNT_JSON ?? '');
  if (!credsJson) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON secret not configured.');
  const creds = JSON.parse(credsJson);
  const now = Math.floor(Date.now() / 1000);
  const encoder = new TextEncoder();
  const header = b64UrlFromBytes(encoder.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const payload = b64UrlFromBytes(
    encoder.encode(
      JSON.stringify({
        iss: creds.client_email,
        scope: 'https://www.googleapis.com/auth/spreadsheets',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600,
      }),
    ),
  );

  const jwk = {
    kty: 'RSA',
    e: 'AQAB',
    n: stripPem(creds.private_key),
    d: stripPem(creds.private_key),
    p: stripPem(creds.private_key),
    q: stripPem(creds.private_key),
    dp: stripPem(creds.private_key),
    dq: stripPem(creds.private_key),
    qi: stripPem(creds.private_key),
  };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(`${header}.${payload}`));
  const jwt = `${header}.${payload}.${b64UrlFromBytes(new Uint8Array(sig))}`;

  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
  });
  if (!tokenResponse.ok) {
    throw new Error(`Google token exchange failed: ${await tokenResponse.text()}`);
  }
  return (await tokenResponse.json()).access_token;
}

/** Re-read the live sheet via the authenticated API; map slug → real row. */
async function locateRow(env, sectionKey, slug) {
  const conf = SHEET_TABS[sectionKey];
  const token = await getAccessToken(env);
  const tab = conf.tab ?? 'Sheet1';
  const response = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${sheetId(env, sectionKey)}/values/${encodeURIComponent(`${tab}!A1:ZZ`)}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  if (!response.ok) throw new Error(`Sheets locate read failed: ${response.status}`);
  const values = (await response.json()).values ?? [];
  const headers = (values[0] ?? []).map((c) => String(c ?? '').trim());
  const titleHeader = headers.find((h) => /^(event|title|artist|brand name|influencer name)$/i.test(h)) ?? headers[0];

  const wanted = String(slug ?? '').toLowerCase();
  for (let r = 1; r < values.length; r += 1) {
    const row = values[r] ?? [];
    const titleCell = String(row[headers.indexOf(titleHeader)] ?? '').trim();
    const titleSlug = titleCell.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (titleSlug === wanted || titleCell.toLowerCase() === wanted || `#${r + 1}` === wanted) {
      return { rowNumber: r + 1, headers };
    }
  }
  return null;
}

async function writeSheetCell(env, sectionKey, { rowNumber, columnHeader, value }) {
  const conf = SHEET_TABS[sectionKey];
  const tab = conf.tab ?? 'Sheet1';
  const token = await getAccessToken(env);
  const range = `${tab}!${columnHeader}${rowNumber}`;
  const response = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${sheetId(env, sectionKey)}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ values: [[value]] }),
    },
  );
  if (!response.ok) {
    throw new Error(`Sheets write failed: ${response.status} ${await response.text()}`);
  }
  return response.json();
}

// --- Publish: commit generated JSON to GitHub, dispatch site deploy ---

async function publishToRepo(env, fileMap) {
  const owner = String(env.GITHUB_OWNER ?? '');
  const repo = String(env.GITHUB_REPO ?? '');
  const branch = String(env.GITHUB_BRANCH ?? 'main');
  const token = String(env.GITHUB_TOKEN ?? '');
  if (!owner || !repo || !token) {
    return { ok: false, error: 'GitHub publish is not configured (GITHUB_OWNER/GITHUB_REPO/GITHUB_TOKEN).' };
  }

  const api = `https://api.github.com/repos/${owner}/${repo}`;
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'content-type': 'application/json',
  };

  const refResponse = await fetch(`${api}/git/ref/heads/${branch}`, { headers });
  if (!refResponse.ok) return { ok: false, error: `Cannot read ${branch}: ${refResponse.status}` };

  const commits = [];
  for (const [path, content] of fileMap) {
    const fileResponse = await fetch(`${api}/contents/${path}?ref=${branch}`, { headers });
    const fileSha = fileResponse.ok ? (await fileResponse.json()).sha : undefined;

    const putResponse = await fetch(`${api}/contents/${path}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        message: `chore(data): admin publish ${path.split('/').pop()}`,
        // GitHub contents API requires STANDARD base64 (URL-safe alphabet is rejected).
        content: standardBase64(content),
        branch,
        sha: fileSha,
      }),
    });
    if (!putResponse.ok) {
      return { ok: false, error: `GitHub commit failed for ${path}: ${putResponse.status} ${await putResponse.text()}` };
    }
    commits.push(path);
  }

  const workflow = String(env.GITHUB_DEPLOY_WORKFLOW ?? 'deploy-cloudflare.yml');
  const dispatchResponse = await fetch(`${api}/actions/workflows/${workflow}/dispatches`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ref: branch }),
  });

  if (!dispatchResponse.ok && dispatchResponse.status !== 204) {
    return {
      ok: true,
      committed: commits,
      warning: `Data committed but deploy dispatch returned ${dispatchResponse.status} — the push itself may already have triggered a deploy.`,
    };
  }
  return { ok: true, committed: commits, dispatched: workflow };
}

// --- Router: only /admin and /api/* reach here ---

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'GET' && (path === '/admin' || path === '/admin/')) {
      return new Response(adminHtml(env), {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    if (path === '/health') {
      return json({
        ok: true,
        service: 'w47-calendar',
        hasAdminToken: Boolean(env.ADMIN_TOKEN),
        hasGithub: Boolean(env.GITHUB_TOKEN),
        hasGoogleCreds: Boolean(env.GOOGLE_SERVICE_ACCOUNT_JSON),
        hasLiveRender: true,
      });
    }
    // --- Live sitemap from D1: post-build events appear immediately with
    // lastmod = updated_at. D1 failure → built static sitemap asset.
    if (request.method === 'GET' && path === '/sitemap.xml' && env.DB) {
      try {
        const xml = await renderSitemap(env);
        if (xml) {
          return new Response(xml, {
            status: 200,
            headers: {
              'content-type': 'application/xml; charset=utf-8',
              // 60s: sitemap content is crawler-facing; brief staleness OK
              'cache-control': 'public, max-age=0, s-maxage=60',
            },
          });
        }
      } catch {
        // fall through to the built asset
      }
    }
    // --- LIVE D1 rendering for the events-driven pages (owner model:
    // admin edit → next refresh shows it, no republish needed). Any failure
    // falls back to the built static assets via ASSETS.fetch(request).
    // fallbackToStatic: serve the built asset but strip cacheability — an
    // edge-cached static response would pin pre-edit content (Save=live break)
    const fallbackToStatic = async () => {
      try {
        const res = await env.ASSETS.fetch(request);
        const headers = new Headers(res.headers);
        headers.set('cache-control', 'no-store');
        return new Response(res.body, { status: res.status, headers });
      } catch {
        return json({ ok: false, error: 'Not found' }, 404);
      }
    };
    if (request.method === 'GET' && env.DB && (path === '/' || path === '/events' || path === '/events/' || path.startsWith('/events/'))) {
      try {
        const eventSlug = path === '/events/' || path === '/events'
          ? ''
          : decodeURIComponent(path.replace(/^\/events\//, '').replace(/\/$/, ''));
        if (eventSlug && env.DB) {
          // Slug renamed? Redirect old links (browser + SEO) BEFORE anything
          // else — the built page for the old slug may still exist, but D1 is
          // the master and the row has moved.
          try {
            const redirect = await env.DB.prepare('SELECT new_slug FROM slug_redirects WHERE old_slug = ?1')
              .bind(eventSlug)
              .first();
            if (redirect?.new_slug) {
              return Response.redirect(new URL(`/events/${redirect.new_slug}/`, url.origin).toString(), 308);
            }
          } catch {
            // redirect table hiccup → continue to normal flow
          }
        }
        if (eventSlug) {
          // Try the matching static page first (full template); fall back to
          // the 404 template for genuinely new events.
          let staticResponse = await env.ASSETS.fetch(new Request(new URL(`/events/${eventSlug}/`, url.origin)));
          const exists = staticResponse.status === 200;
          if (!exists) {
            staticResponse = await env.ASSETS.fetch(new Request(new URL('/404.html', url.origin)));
          }
          return await renderEventDetail(env, eventSlug, staticResponse, exists);
        }
        const homepage = await env.ASSETS.fetch(new Request(new URL('/index.html', url.origin)));
        return await renderHomepage(env, homepage);
      } catch (error) {
        console.error('[live-render] homepage/detail render failed:', error instanceof Error ? `${error.message}\n${error.stack}` : error, '| ASSETS present:', Boolean(env.ASSETS));
        return await fallbackToStatic();
      }
    }

    // --- LIVE D1 rendering for the collaboration + portfolio pages (owner
    // model 2026-12-14: every section delivers from D1; publish only refreshes
    // the snapshot — no GitHub/build needed for content to go live).
    if (request.method === 'GET' && env.DB && /^\/(collaboration|portfolio|best-practices)(\/|$)/.test(path)) {
      // Workers Response bodies are single-use: fetch the built page once and
      // pass its HTML string to the renderer; a null render = serve the
      // untouched static asset via a FRESH fetch.
      const renderedFromStatic = async (assetPath, render) => {
        let staticResponse = await env.ASSETS.fetch(new Request(new URL(assetPath, url.origin)));
        if (staticResponse.status !== 200) return staticResponse;
        const html = await staticResponse.text();
        let rendered = null;
        try {
          rendered = await render(html);
        } catch (error) {
          console.error('[live-render] section render failed:', error instanceof Error ? `${error.message}\n${error.stack}` : error);
        }
        if (rendered) return rendered;
        // Static fallback: MUST be a fresh fetch with no-store — the old
        // public/must-revalidate fallback here let the edge cache pin
        // pre-render pages, breaking Save=live after any render hiccup.
        try {
          const res = await env.ASSETS.fetch(request);
          const headers = new Headers(res.headers);
          headers.set('cache-control', 'no-store');
          return new Response(res.body, { status: res.status, headers });
        } catch {
          return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
        }
      };
      try {
        const cleaned = path.replace(/\/$/, '') || path;
        if (cleaned === '/best-practices') {
          return await renderedFromStatic('/best-practices/', (html) => renderBestPractices(env, html));
        }
        if (cleaned === '/collaboration/brands' || cleaned === '/collaboration/artists' || cleaned === '/collaboration/influencers') {
          const sub = cleaned.split('/')[2];
          const sectionName = sub === 'brands' ? 'Brand' : sub === 'artists' ? 'Artist' : 'Influencer';
          return await renderedFromStatic(`${cleaned}/`, (html) => renderCollaborationPage(env, html, sectionName));
        }
        if (cleaned === '/portfolio') {
          return await renderedFromStatic('/portfolio/', (html) => renderPortfolioIndex(env, html));
        }
        const activationMatch = cleaned.match(/^\/portfolio\/activation\/([^/]+)$/);
        if (activationMatch) {
          const slug = decodeURIComponent(activationMatch[1]);
          return await renderedFromStatic(`/portfolio/activation/${encodeURIComponent(slug)}/`, (html) => renderActivationDetail(env, html, slug));
        }
        // /portfolio/<categorySlug>
        const categoryMatch = cleaned.match(/^\/portfolio\/([^/]+)$/);
        if (categoryMatch && !['activation'].includes(categoryMatch[1])) {
          const categorySlug = decodeURIComponent(categoryMatch[1]);
          // D1 content tables are the master; snapshot only as fallback.
          const catListing = await listContentRows(env, 'category');
          const cats = (catListing.ok && catListing.rows.length > 0)
            ? catListing.rows
            : (await readSnapshotSection(env, 'portfolio'))?.Category ?? [];
          const cat = cats.find((c) => String(c.Category_URL ?? '').replace(/\/$/, '') === `/portfolio/${categorySlug}` || String(c.Category_URL ?? '').endsWith(`/${categorySlug}`));
          if (!cat) {
            try {
              return await env.ASSETS.fetch(request);
            } catch {
              return json({ ok: false, error: 'Not found' }, 404);
            }
          }
          return await renderedFromStatic(`/portfolio/${categorySlug}/`, (html) => renderPortfolioCategory(env, html, cat.Category));
        }
      } catch (error) {
        console.error('[live-render] collab/portfolio routing failed:', error instanceof Error ? `${error.message}\n${error.stack}` : error);
        try {
          return await env.ASSETS.fetch(request);
        } catch {
          return json({ ok: false, error: 'Not found' }, 404);
        }
      }
    }

    if (!path.startsWith('/api/')) {
      try {
        return await env.ASSETS.fetch(request);
      } catch (error) {
        console.error('[live-render] static fallback failed:', error instanceof Error ? error.message : error);
        return json({ ok: false, error: 'Not found' }, 404);
      }
    }

    const auth = checkAuth(request, env);
    if (!auth.ok) return json({ ok: false, error: auth.error }, 401);

    if (request.method === 'GET' && path === '/api/preview') {
      const section = url.searchParams.get('section') ?? 'event';
      try {
        const { rows, warnings } = await buildSectionRows(env, section);
        return json({ ok: true, section, count: rows.length, rows, warnings });
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 502);
      }
    }

    // --- D1 events master (owner model 2026-12-11): the admin's editable store ---

    if (request.method === 'GET' && path === '/api/db/events') {
      const includeDeleted = url.searchParams.get('deleted') === '1';
      const listing = await listEventRows(env, { includeDeleted });
      if (!listing.ok) return json({ ok: false, error: listing.error }, 502);
      const events = normalizeEvents(listing.rows.map(rowToEvent).filter((row) => row['title']));
      return json({ ok: true, count: events.length, events });
    }

    if (request.method === 'POST' && path === '/api/db/events') {
      try {
        const body = await request.json();
        const result = await createEvent(env, body ?? {});
        return json(result, result.ok ? 201 : (result.status ?? 500));
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
      }
    }

    if (request.method === 'PATCH' && /^\/api\/db\/events\/.+/.test(path)) {
      const slug = decodeURIComponent(path.replace('/api/db/events/', ''));
      try {
        const body = await request.json();
        const result = await updateEvent(env, slug, body ?? {});
        return json(result, result.ok ? 200 : (result.status ?? 500));
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
      }
    }

    if (request.method === 'DELETE' && /^\/api\/db\/events\/.+/.test(path)) {
      const slug = decodeURIComponent(path.replace('/api/db/events/', ''));
      const restore = url.searchParams.get('restore') === '1';
      const result = await setEventDeleted(env, slug, !restore);
      return json(result, result.ok ? 200 : (result.status ?? 500));
    }

    if (request.method === 'POST' && path === '/api/db/events-reorder') {
      try {
        const body = await request.json();
        const result = await reorderEvents(env, body?.slugs);
        return json(result, result.ok ? 200 : (result.status ?? 500));
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
      }
    }

    // --- D1 content master for collab/portfolio (owner model 2026-12-14) ---
    const CONTENT_SECTIONS = ['brand', 'artist', 'playbook', 'influencer', 'category', 'activation'];
    if (request.method === 'GET' && path === '/api/db/content') {
      const section = url.searchParams.get('section') ?? '';
      if (!CONTENT_SECTIONS.includes(section)) {
        return json({ ok: false, error: `Unknown section "${section}".` }, 400);
      }
      const listing = await listContentRows(env, section, { includeDeleted: url.searchParams.get('deleted') === '1' });
      if (!listing.ok) return json(listing, 502);
      return json({ ok: true, section, count: listing.rows.length, rows: listing.rows });
    }

    if (request.method === 'POST' && path === '/api/db/content') {
      try {
        const body = await request.json();
        const result = await createContentRow(env, body?.section, body?.fields ?? {});
        return json(result, result.ok ? 201 : (result.status ?? 500));
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
      }
    }

    if (request.method === 'PATCH' && /^\/api\/db\/content\/.+/.test(path)) {
      try {
        // /api/db/content/<section>/<slug>  — merge-patch the row JSON
        const rest = decodeURIComponent(path.replace('/api/db/content/', ''));
        const [section, ...slugParts] = rest.split('/');
        const slug = slugParts.join('/');
        if (!CONTENT_SECTIONS.includes(section) || !slug) {
          return json({ ok: false, error: `Bad content path (need /api/db/content/<section>/<slug>).` }, 400);
        }
        const body = await request.json();
        const result = await updateContentRow(env, section, slug, body?.fields ?? body ?? {});
        return json(result, result.ok ? 200 : (result.status ?? 500));
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
      }
    }

    if (request.method === 'DELETE' && /^\/api\/db\/content\/.+/.test(path)) {
      const rest = decodeURIComponent(path.replace('/api/db/content/', ''));
      const [section, ...slugParts] = rest.split('/');
      const slug = slugParts.join('/');
      if (!CONTENT_SECTIONS.includes(section) || !slug) {
        return json({ ok: false, error: `Bad content path (need /api/db/content/<section>/<slug>).` }, 400);
      }
      const result = await setContentDeleted(env, section, slug, url.searchParams.get('restore') === '1' ? false : true);
      return json(result, result.ok ? 200 : 500);
    }

    if (request.method === 'POST' && path === '/api/db/content-reorder') {
      try {
        const body = await request.json();
        const section = body?.section;
        const slugs = Array.isArray(body?.slugs) ? body.slugs : [];
        if (!section || !slugs.length) return json({ ok: false, error: 'section and slugs are required.' }, 400);
        const now = new Date().toISOString();
        for (let i = 0; i < slugs.length; i += 1) {
          await env.DB.prepare('UPDATE content_items SET order_index = ?1, updated_at = ?2 WHERE section = ?3 AND slug = ?4')
            .bind(i, now, section, slugs[i])
            .run();
        }
        return json({ ok: true, section, reordered: slugs.length });
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400);
      }
    }

    if (request.method === 'POST' && path === '/api/publish') {
      // Deprecated alias: forwards to /api/archive semantics. Kept so older
      // bookmarks/flows don't 404, but the admin UI no longer calls this.
      const forwarded = new Request(new URL('/api/archive', request.url), { method: 'POST', headers: request.headers, body: await request.text() });
      return self.fetch(forwarded);
    }

    // --- R2 media uploads ---

    if (request.method === 'POST' && path === '/api/media') {
      try {
        const url2 = new URL(request.url);
        const slug = url2.searchParams.get('slug') ?? '';
        if (!slug) return json({ ok: false, error: 'slug query param is required.' }, 400);
        // Keep the raw content-type before the synthetic read below.
        const mime = request.headers.get('content-type') ?? 'application/octet-stream';
        const filename = url2.searchParams.get('filename') ?? `${slug}-${Date.now()}`;
        const formHint = url2.searchParams.get('kind') ?? 'events';
        const body = await request.arrayBuffer();
        if (!body || body.byteLength === 0) return json({ ok: false, error: 'Empty upload.' }, 400);
        // 25 MB cap — video decks should be hosted separately for now.
        if (body.byteLength > 25 * 1024 * 1024) {
          return json({ ok: false, error: 'File too large (25 MB cap for event media).' }, 413);
        }
        // Reject non-media uploads at the door.
        if (!/^image\//.test(mime)) {
          return json({ ok: false, error: `Only image/* uploads are accepted here (got ${mime}).` }, 415);
        }
        const result = await putMedia(env, body, { folder: formHint, filename, mime, label: slug });
        if (!result.ok) return json(result, 502);
        // Auto-link onto the event (flyer_media_key) unless ?nolink=1.
        if (url2.searchParams.get('nolink') !== '1') {
          await updateEvent(env, slug, { flyer_media_key: result.key, media_url: '' });
        }
        return json({ ok: true, key: result.key, url: result.url, size: result.size }, 201);
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 500);
      }
    }

    if (request.method === 'GET' && path === '/api/media') {
      const listing = await listMedia(env, { limit: 200 });
      if (!listing.ok) return json(listing, 502);
      return json(listing);
    }

    if (request.method === 'DELETE' && /^\/api\/media\/.+/.test(path)) {
      const key = decodeURIComponent(path.replace('/api/media/', ''));
      const result = await deleteMedia(env, key);
      return json(result, result.ok ? 200 : 502);
    }

    if (request.method === 'GET' && path === '/api/validate') {
      const section = url.searchParams.get('section') ?? 'event';
      try {
        const { rows, warnings } = await buildSectionRows(env, section);
        const slugs = rows.map((row) => String(row.slug ?? ''));
        const dups = [...new Set(slugs.filter((s, i) => slugs.indexOf(s) !== i))];
        let nearDuplicates = [];
        if (section === 'event') {
          // Editorial near-dupes: same title within ±45 days = likely the same
          // event imported twice (the -2/-3 slug clones). Report, don't fail.
          nearDuplicates = findNearDuplicateGroups(rows).map((group) => ({
            titles: group.map((e) => e.title),
            slugs: group.map((e) => e.slug),
          }));
        }
        return json({ ok: dups.length === 0, section, count: rows.length, duplicateSlugs: dups, nearDuplicates, warnings });
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 200);
      }
    }

    if (request.method === 'GET' && path === '/api/export') {
      const section = url.searchParams.get('section') ?? 'event';
      try {
        const { rows } = await buildSectionRows(env, section);
        return new Response(toCsv(rows), {
          headers: { 'content-type': 'text/csv; charset=utf-8', 'cache-control': 'no-store' },
        });
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 502);
      }
    }

    if (request.method === 'POST' && path === '/api/edit') {
      try {
        const body = await request.json();
        const { section, slug, columnHeader, value } = body ?? {};
        if (!section || !columnHeader || typeof value !== 'string') {
          return json({ ok: false, error: 'section, columnHeader and value are required.' }, 400);
        }
        if (String(env.READ_ONLY ?? '') === '1') {
          return json({ ok: false, error: 'Admin is in READ_ONLY mode — sheet credentials not configured yet. Edits are disabled.' }, 409);
        }
        const target = await locateRow(env, section, slug);
        if (!target) {
          return json({ ok: false, error: `Row not found for slug "${slug}" in ${section}.` }, 404);
        }
        if (!target.headers.includes(columnHeader)) {
          return json({ ok: false, error: `"${columnHeader}" is not a real header in the ${section} tab.` }, 400);
        }
        const result = await writeSheetCell(env, section, { rowNumber: target.rowNumber, columnHeader, value });
        return json({ ok: true, updated: result });
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 502);
      }
    }

    if (request.method === 'POST' && path === '/api/save') {
      // OWNER MODEL (2026-12-14): Save = live. Rebuild the canonical JSON for
      // each section from its master (D1 events / live sheets for collab +
      // portfolio) and mirror it straight into D1 — the live renderers pick it
      // up on the visitor's next refresh. NO GitHub, NO build.
      try {
        const body = await request.json().catch(() => ({}));
        const wants = Array.isArray(body?.sections) && body.sections.length > 0 ? body.sections : ['events', 'collaboration', 'portfolio'];
        const fileMap = new Map();

        if (wants.includes('events')) {
          const listing = await listEventRows(env);
          if (listing.ok && listing.rows.length > 0) {
            const events = normalizeEvents(listing.rows.map(rowToEvent).filter((row) => row['title']));
            fileMap.set('src/data/events.generated.json', `${JSON.stringify(events, null, 2)}\n`);
          } else {
            const { rows } = await buildSectionRows(env, 'event');
            fileMap.set('src/data/events.generated.json', `${JSON.stringify(rows, null, 2)}\n`);
          }
        }
        if (wants.includes('collaboration')) {
          // D1 content_items is the master (admin edits land here); fall back
          // to the live sheet when the table is empty (fresh installs).
          const output = {};
          for (const name of COLLABORATION_SECTIONS) {
            const dbKey = name.toLowerCase();
            const listing = await listContentRows(env, dbKey);
            if (listing.ok && listing.rows.length > 0) {
              output[name] = listing.rows.map(({ order_index, ...rest }) => rest);
            } else {
              const csvText = await fetchSectionCsv(env, dbKey);
              output[name] = normalizeCollaborationRows(parseSheetCsv(csvText), name);
            }
          }
          fileMap.set('src/data/collaboration.generated.json', `${JSON.stringify(output, null, 2)}\n`);
        }
        if (wants.includes('portfolio')) {
          // Same D1-first policy for portfolio sections.
          const catListing = await listContentRows(env, 'category');
          const actListing = await listContentRows(env, 'activation');
          let output, warnings = [];
          if (catListing.ok && catListing.rows.length > 0 && actListing.ok && actListing.rows.length > 0) {
            output = {
              Category: catListing.rows.map(({ order_index, ...rest }) => rest),
              Activation: actListing.rows.map(({ order_index, ...rest }) => rest),
            };
          } else {
            const built = await buildPortfolioOutput(`https://docs.google.com/spreadsheets/d/${sheetId(env, 'activation')}/edit`);
            output = built.output;
            warnings = built.warnings;
          }
          fileMap.set('src/data/portfolio.generated.json', `${JSON.stringify(output, null, 2)}\n`);
          if (warnings.length) {
            return json({ ok: true, mirrored: (await mirrorSnapshots(env, fileMap)).mirrored, warnings });
          }
        }

        const mirrored = (await mirrorSnapshots(env, fileMap)).mirrored;
        return json({ ok: true, mirrored, note: 'Saved to D1 — live on the site immediately. GitHub archive is a separate action.' });
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 502);
      }
    }

    if (request.method === 'POST' && path === '/api/archive') {
      // OPTIONAL backup/sync-archive action: commit the same JSON to GitHub
      // (repo archive + deploy pipeline). Explicitly separate from going live.
      try {
        const body = await request.json().catch(() => ({}));
        const wants = Array.isArray(body?.sections) && body.sections.length > 0 ? body.sections : ['events', 'collaboration', 'portfolio'];
        const fileMap = new Map();

        if (wants.includes('events')) {
          const listing = await listEventRows(env);
          if (listing.ok && listing.rows.length > 0) {
            const events = normalizeEvents(listing.rows.map(rowToEvent).filter((row) => row['title']));
            fileMap.set('src/data/events.generated.json', `${JSON.stringify(events, null, 2)}\n`);
          } else {
            const { rows } = await buildSectionRows(env, 'event');
            fileMap.set('src/data/events.generated.json', `${JSON.stringify(rows, null, 2)}\n`);
          }
        }
        if (wants.includes('collaboration')) {
          const output = {};
          for (const name of COLLABORATION_SECTIONS) {
            const csvText = await fetchSectionCsv(env, name.toLowerCase());
            output[name] = normalizeCollaborationRows(parseSheetCsv(csvText), name);
          }
          fileMap.set('src/data/collaboration.generated.json', `${JSON.stringify(output, null, 2)}\n`);
        }
        if (wants.includes('portfolio')) {
          const { output, warnings } = await buildPortfolioOutput(`https://docs.google.com/spreadsheets/d/${sheetId(env, 'activation')}/edit`);
          fileMap.set('src/data/portfolio.generated.json', `${JSON.stringify(output, null, 2)}\n`);
          if (warnings.length) fileMap.set('.admin-portfolio-warnings.txt', warnings.join('\n'));
        }

        if (String(env.DRY_RUN ?? '1') === '1') {
          return json({ ok: true, dryRun: true, wouldWrite: [...fileMap.keys()] });
        }

        const result = await publishToRepo(env, fileMap);
        if (result.ok) {
          result.mirrored = (await mirrorSnapshots(env, fileMap)).mirrored;
        } else if (String(env.DRY_RUN ?? '1') !== '1') {
          result.mirrored = (await mirrorSnapshots(env, fileMap)).mirrored;
          result.note = 'GitHub commit failed; D1 mirrors refreshed (live site updated).';
        }
        return json(result, result.ok ? 200 : 502);
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 502);
      }
    }

    if (request.method === 'GET' && path === '/api/backup-status') {
      if (!env.DB) {
        return json({ ok: true, configured: false, note: 'No D1 binding. Add the DB binding + snapshots table (docs/D1-BACKUP.md).' });
      }
      try {
        const { results } = await env.DB.prepare('SELECT section, updated_at, LENGTH(payload) AS bytes FROM snapshots').all();
        return json({ ok: true, configured: true, snapshots: results });
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 502);
      }
    }

    if (request.method === 'GET' && path.startsWith('/api/backup/')) {
      const section = path.replace('/api/backup/', '').split('/')[0] ?? '';
      const { readSnapshot } = await import('./d1-snapshots.js');
      const data = await readSnapshot(env, section);
      if (!data) return json({ ok: false, error: `No snapshot for ${section}` }, 404);
      return new Response(JSON.stringify(data, null, 2), {
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }

    return json({ ok: false, error: `No route: ${request.method} ${path}` }, 404);
  },
};

function toCsv(rows) {
  if (!rows.length) return '';
  const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const escape = (value) => {
    const text = String(value ?? '');
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [headers.join(',')];
  rows.forEach((row) => {
    lines.push(headers.map((h) => escape(row[h])).join(','));
  });
  return `${lines.join('\n')}\n`;
}
