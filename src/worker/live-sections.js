/**
 * Live collab/portfolio page renderer — the events live-render pattern
 * extended to the remaining sections.
 *
 * Owner model (2026-12-14): D1 is the delivery master for ALL sections. The
 * `snapshots` table stores each dataset's generated JSON (the exact shape the
 * Astro templates consume); this module splices fresh lists into the built
 * static HTML template at request time. Admin edits → Publish re-mirrors the
 * snapshot → pages update on next refresh, NO rebuild/GitHub round-trip.
 *
 * Fallback contract: any D1/parse failure → serve the built static asset
 * untouched (never break a page for a DB hiccup).
 */

import { readSnapshot } from './d1-snapshots.js';
import { listContentRows } from './d1-content.js';

const SECTION_TO_DB = { Brand: 'brand', Artist: 'artist', Playbook: 'playbook', Influencer: 'influencer', Category: 'category', Activation: 'activation', portfolio: 'activation' };

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function readSectionSnapshot(env, section) {
  // D1 content_items is the live master (admin Save writes it). The
  // `snapshots` projection is the fallback when the content table is empty.
  // 'portfolio' is a COMPOSITE of the category + activation content tables.
  if (section === 'portfolio') {
    const [cats, acts] = await Promise.all([
      listContentRows(env, 'category'),
      listContentRows(env, 'activation'),
    ]);
    if (cats.ok && cats.rows.length > 0 && acts.ok && acts.rows.length > 0) {
      return { Category: cats.rows, Activation: acts.rows };
    }
    // empty content table → snapshot fallback below
  } else {
    const dbSection = SECTION_TO_DB[section];
    if (dbSection) {
      const listing = await listContentRows(env, dbSection);
      if (listing.ok && listing.rows.length > 0) {
        return { [section]: listing.rows };
      }
    }
  }
  const parsed = await readSnapshot(env, section === 'portfolio' || SECTION_TO_DB[section] === 'category' || SECTION_TO_DB[section] === 'activation' ? 'portfolio' : 'collaboration');
  if (!parsed) throw new Error(`no snapshot for ${section}`);
  return parsed;
}

// --- Collaboration -----------------------------------------------------------
// The snapshot payload shape = collaboration.generated.json:
//   { Brand: [...], Artist: [...], Playbook: [...], Influencer: [...] }
// Each row is ALREADY normalized (slug/title/summary/category/...).

function collabLinkBlock(entry) {
  const btn = (href, label) =>
    `<a href="${esc(href)}" target="_blank" rel="noreferrer" class="collab-chip-link inline-flex items-center justify-center border brutalist-border px-5 py-2.5 mono text-xs uppercase hover:bg-black hover:text-white group-hover:bg-black group-hover:text-white">${esc(label)}</a>`;
  const parts = [];
  if (entry.instagramLink) parts.push(btn(entry.instagramLink, 'Instagram'));
  if (entry.otherLink) parts.push(btn(entry.otherLink, 'Other'));
  if (entry.deckLink && entry.deckLink !== entry.otherLink) parts.push(btn(entry.deckLink, 'Deck'));
  if (entry.brandLink) parts.push(btn(entry.brandLink, 'Open Link'));
  return parts.join('\n              ');
}

function collabEntryHtml(entry, sheetName) {
  const isClosed = String(entry.status ?? '').toLowerCase() === 'closed';
  const tags = (entry.tags ?? [])
    .map((t) => `<span class="border brutalist-border px-3 py-1 mono text-xs uppercase tracking-[0.12em]">${esc(t)}</span>`)
    .join('\n              ');
  const metaRow =
    entry.instagramFollower || entry.instagramLink || (/open\.spotify\.com|spotify/i.test(String(entry.otherLink ?? ''))) || entry.previousBrandCollaboration
      ? `<div class="px-4 sm:px-6 md:px-8 pb-6 md:pb-8 mono text-xs uppercase opacity-70 grid gap-2 md:grid-cols-4 border-t brutalist-border/60 pt-4">
              ${entry.instagramFollower ? `<p>Instagram Followers: ${esc(entry.instagramFollower)}</p>` : ''}
              ${entry.instagramLink ? `<p>Instagram: ${esc(entry.instagramLink)}</p>` : ''}
              ${/open\.spotify\.com|spotify/i.test(String(entry.otherLink ?? '')) ? `<p>Spotify: ${esc(entry.otherLink)}</p>` : ''}
              ${entry.previousBrandCollaboration ? `<p>Previous Brands: ${esc(entry.previousBrandCollaboration)}</p>` : ''}
            </div>`
      : '';
  return `<article
          class="collaboration-entry group block border-b brutalist-border hover:bg-white transition-none"
          data-category="${esc(entry.category || sheetName)}"
        >
          <div class="grid grid-cols-1 lg:grid-cols-12 px-4 sm:px-6 md:px-8 py-6 md:py-8 items-start group-hover:text-black transition-none uppercase gap-4 lg:gap-0">
            <div class="lg:col-span-2 mono text-sm opacity-60 md:opacity-100">${esc(entry.status || 'Open')}</div>
            <div class="lg:col-span-3 mono text-xs leading-relaxed">
              <p>${esc(entry.category || sheetName)}</p>
              ${entry.location ? `<p class="opacity-60 mt-1">${esc(entry.location)}</p>` : ''}
            </div>
            <div class="lg:col-span-4 text-3xl sm:text-4xl md:text-5xl font-black tracking-tighter ${isClosed ? 'line-through decoration-4' : ''}">
              ${esc(entry.title)}
            </div>
            <div class="lg:col-span-3 text-left lg:text-right mono text-sm italic opacity-70 group-hover:opacity-100 leading-relaxed">
              ${esc(entry.summary || 'No summary shared yet.')}
            </div>
          </div>

          <div class="px-4 sm:px-6 md:px-8 pb-6 md:pb-8 pt-0 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div class="flex flex-wrap gap-2">
              ${tags}
            </div>

            <div class="flex flex-wrap gap-3">
              ${collabLinkBlock(entry)}
            </div>
          </div>
${metaRow}        </article>`;
}

function influencerRowHtml(entry, sheetName) {
  return `<article
        class="influencer-row group block border-b brutalist-border hover:bg-white transition-none"
        data-category="${esc(entry.category || sheetName)}"
        data-niche="${esc(entry.niche || '')}"
        data-tier="${esc(entry.tier || '')}"
      >
        <div class="grid grid-cols-1 lg:grid-cols-12 px-4 sm:px-6 md:px-8 py-6 md:py-8 items-center group-hover:text-black transition-none uppercase gap-4 lg:gap-0">
          <div class="lg:col-span-5">
            <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <h2 class="text-2xl md:text-3xl font-black tracking-tighter group-hover:text-black">${esc(entry.title)}</h2>
              <span class="mono text-xs opacity-60 group-hover:opacity-100">${esc(entry.handle)}</span>
            </div>
            <div class="flex flex-wrap gap-x-3 gap-y-1 mt-1 mono text-xs opacity-60 group-hover:opacity-100 uppercase">
              <span>${esc(entry.niche)}</span>
              <span class="opacity-30">/</span>
              <span>${esc(entry.category)}</span>
              <span class="opacity-30">/</span>
              <span class="font-bold">${esc(entry.tier)}</span>
            </div>
          </div>

          <div class="lg:col-span-3 mono text-sm opacity-60 group-hover:opacity-100">
            <span class="text-xs opacity-40 block">REACH</span>
            <span class="font-bold">${esc(entry.reach || 'N/A')}</span>
          </div>

          <div class="lg:col-span-4 flex flex-wrap justify-start lg:justify-end gap-2">
            ${entry.instagramLink ? `<a href="${esc(entry.instagramLink)}" target="_blank" rel="noreferrer" class="collab-chip-link border brutalist-border px-4 py-2 mono text-xs uppercase hover:bg-black hover:text-white group-hover:bg-black group-hover:text-white transition-all">Instagram</a>` : ''}
            ${entry.portfolioLink || entry.otherLink ? `<a href="${esc(entry.portfolioLink || entry.otherLink)}" target="_blank" rel="noreferrer" class="collab-chip-link border brutalist-border px-4 py-2 mono text-xs uppercase hover:bg-black hover:text-white group-hover:bg-black group-hover:text-white transition-all">Portfolio</a>` : ''}
          </div>
        </div>
      </article>`;
}

/**
 * Splice a fresh entries list + filter buttons into a built collaboration page.
 * The caller passes the built HTML as a STRING (Response bodies are
 * single-use in Workers — the router reads them exactly once).
 */
export async function renderCollaborationPage(env, staticHtml, sectionName) {
  let data;
  try {
    const snapshot = await readSectionSnapshot(env, sectionName);
    data = (snapshot?.[sectionName] ?? []).filter((row) => row && row.title);
    if (data.length === 0) throw new Error('empty rows');
  } catch {
    return null; // D1 hiccup → caller serves the untouched static build
  }

  const isBrandLike = sectionName === 'Brand' || sectionName === 'Artist' || sectionName === 'Playbook';
  const rowsHtml = data
    .map((entry) => (isBrandLike ? collabEntryHtml(entry, sectionName) : influencerRowHtml(entry, sectionName)))
    .join('\n');

  const listId = isBrandLike ? 'collab-list' : 'influencer-list';
  const pattern = new RegExp(`(<div id="${listId}"[^>]*>)[\\s\\S]*?(</div>\\s*</section>)`);
  if (pattern.test(staticHtml)) {
    staticHtml = staticHtml.replace(pattern, (_m, open) => `${open}\n${rowsHtml}\n      </div>\n  </section>`);
  } else {
    return null; // template drift → static
  }

  // Filter chips depend on the live set
  const categories = [...new Set(data.map((e) => String(e.category ?? '').trim() || sectionName))];
  const chips = ['ALL', ...categories]
    .map((c) => `<button type="button" class="category-filter-button" ${isBrandLike ? `data-category-filter="${esc(c)}"` : `data-filter="${esc(c)}"`} data-active="${c === 'ALL' ? 'true' : 'false'}">
              ${c === 'ALL' ? (isBrandLike ? 'ALL_CATEGORIES' : 'ALL_FILTERS') : esc(c.toUpperCase())}
            </button>`)
    .join('\n          ');
  staticHtml = staticHtml.replace(
    /(<div class="category-filter-bar"[^>]*>)[\s\S]*?(<\/div>)/,
    (_m, open) => `${open}\n          ${chips}\n        ${'<'}/div>`,
  );

  // Stats bars: counts (collab: header; influencer: stats cards)
  const countBadge = String(data.length).padStart(2, '0');
  if (isBrandLike) {
    staticHtml = staticHtml.replace(/(<p class="text-3xl font-black mt-2">)\d{2,}(<\/p>)/, (_m, open, close) => `${open}${countBadge}${close}`);
  } else {
    // first stats card = Total_Records
    staticHtml = staticHtml.replace(/(<div class="lg:col-span-3[^"]*">\s*<p class="opacity-50 tracking-widest text-xs">\[Total_Records\]<\/p>\s*<p class="text-2xl font-black mt-1">)\d+(<\/p>)/, (_m, open, close) => `${open}${data.length}${close}`);
  }

  return htmlResponse(staticHtml);
}

function htmlResponse(html) {
  // NO EDGE CACHE: every response is re-rendered from D1 at request time
  // (owner: Save = instant). The earlier s-maxage=60 let the edge/dev cache
  // serve pre-Save pages — the exact "Save didn't update the site" failure.
  return new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-live-d1': '1' },
  });
}

// --- Portfolio ----------------------------------------------------------------
// Snapshot payload shape = portfolio.generated.json: { Category: [...], Activation: [...] }
// Category rows: Status/Execution_Count/Category/Context/Category_URL
// Activation rows: Title/Category/Location/Date/Type/ImageURL/Result/Cost/Engagement/Audience/Footfall/About/PresentationURL/slug

function activationRowHtml(entry) {
  const specCell = (label, value) =>
    value && String(value).trim() && String(value).trim().toUpperCase() !== 'N/A'
      ? `<div class="group">
          <p class="opacity-40 tracking-tighter group-hover:opacity-100 transition-opacity">[ ${esc(label)} ]</p>
          <p class="text-sm font-bold">${esc(value)}</p>
        </div>`
      : '';
  return `<a href="/portfolio/activation/${esc(entry.slug)}" class="group block border-b brutalist-border hover:bg-white transition-none">
          <div class="grid grid-cols-1 lg:grid-cols-12 px-4 sm:px-6 md:px-8 py-6 md:py-8 items-center group-hover:text-black transition-none uppercase gap-4 lg:gap-0">
            <div class="lg:col-span-4">
              <h2 class="text-3xl md:text-4xl font-black tracking-tighter group-hover:text-black">${esc(entry.Title)}</h2>
              <p class="mono text-xs opacity-60 mt-2 group-hover:opacity-100">${esc(entry.Type || '')}</p>
            </div>
            <div class="lg:col-span-2 mono text-sm opacity-70">${esc(entry.Location || 'N/A')}</div>
            <div class="lg:col-span-2 mono text-sm opacity-70">${esc(entry.Date || 'TBA')}</div>
            <div class="lg:col-span-2 mono text-sm opacity-70">${esc(entry.footfallDisplay || entry.Footfall || entry.Engagement || 'N/A')}</div>
            <div class="lg:col-span-2 text-left lg:text-right">
              <span class="inline-flex items-center justify-center border brutalist-border px-5 py-2.5 mono text-xs uppercase group-hover:bg-black group-hover:text-white transition-all">Open Report</span>
            </div>
          </div>
        </a>`;
}

function categoryCardHtml(cat) {
  return `<article class="w-full md:w-[calc(50%-0.75rem)] lg:w-[calc(33.333%-1rem)] border brutalist-border bg-[#050505] p-6 flex flex-col hover:bg-white/5 transition-colors">
          <div class="flex justify-between items-start mb-6 border-b brutalist-border/30 pb-4">
            <p class="mono text-xs uppercase opacity-55 tracking-widest">
              [ ${esc(cat.Status || 'LIVE')} ]
            </p>
            <div class="text-right">
              <p class="text-3xl font-black leading-none">${esc(String(cat.Execution_Count ?? '0').padStart(2, '0'))}</p>
              <p class="mono text-xs uppercase opacity-50 mt-1 tracking-widest">Reports</p>
            </div>
          </div>

          <div class="flex-grow">
            <h2 class="text-2xl font-black tracking-tight uppercase mb-3">${esc(cat.Category)}</h2>
            <p class="mono text-xs uppercase opacity-70 leading-relaxed">
              ${esc(cat.Context || 'Context pending.')}
            </p>
          </div>

          <div class="mt-8 pt-4">
            <a
              href="${esc(cat.Category_URL)}"
              class="w-full inline-flex items-center justify-center border brutalist-border px-5 py-3 mono text-xs uppercase hover:bg-white hover:text-black transition-colors"
            >
              Open Category Feed
            </a>
          </div>
        </article>`;
}

export async function renderPortfolioIndex(env, staticHtml) {
  let categories;
  try {
    const snapshot = await readSectionSnapshot(env, 'portfolio');
    categories = snapshot?.Category ?? [];
    if (categories.length === 0) throw new Error('empty');
  } catch {
    return null;
  }
  const cards = categories.map(categoryCardHtml).join('\n      ');
  const wrap = /(<div class="flex flex-wrap justify-center gap-6 max-w-7xl mx-auto">)[\s\S]*?(<\/div>\s*<\/section>)/;
  if (!wrap.test(staticHtml)) return null;
  staticHtml = staticHtml.replace(wrap, (_m, open) => `${open}\n      ${cards}\n    ${'</div>'}\n  ${'</section>'}`);
  return htmlResponse(staticHtml);
}

export async function renderPortfolioCategory(env, staticHtml, categoryName) {
  let entries;
  try {
    const snapshot = await readSectionSnapshot(env, 'portfolio');
    entries = (snapshot?.Activation ?? []).filter((e) => (e.Category || 'General') === categoryName);
    if (entries.length === 0) throw new Error('empty');
  } catch {
    return null;
  }
  const rows = entries.map(activationRowHtml).join('\n      ');
  // Anchor on the header-row tail: …Action</div> closes the header cells div,
  // then </div> closes the grid, then the entries <div> opens. Whitespace-
  // tolerant (\s*): the built page has no pretty-printed newlines.
  const anchor = /(<div class="col-span-2 text-right">Action<\/div>\s*<\/div>\s*<div>)[\s\S]*?(<\/div>\s*<\/section>)/;
  if (!anchor.test(staticHtml)) return null;
  staticHtml = staticHtml.replace(anchor, (_m, open) => `${open}\n      ${rows}\n    ${'</div>'}\n  ${'</section>'}`);
  return htmlResponse(staticHtml);
}

export async function renderActivationDetail(env, staticHtml, slug) {  let entry;
  try {
    const snapshot = await readSectionSnapshot(env, 'portfolio');
    entry = (snapshot?.Activation ?? []).find((e) => e.slug === slug);
    if (!entry) throw new Error('not found');
  } catch {
    return null;
  }

  // Refresh data-driven fields in place (same contract as live-detail pages).
  const fields = {
    date: entry.Date,
    location: entry.Location,
    audience: entry.Audience,
    engagement: entry.Engagement,
    footfall: entry.Footfall,
    result: entry.Result,
    about: entry.About,
    title: entry.Title,
    category: entry.Category,
    pres: entry.PresentationURL,
  };

  // Targeted label→value swaps with the real template structure
  const swap = (label, value, fallback) => {
    staticHtml = staticHtml.replace(
      new RegExp(`(\\[ ${label} \\]</p>\\s*<p class="text-sm font-bold">)[^<]*(</p>)`),
      (_m, open, close) => `${open}${esc(value || fallback)}${close}`,
    );
  };
  swap('Date', fields.date, 'TBA');
  swap('Location', fields.location, 'N/A');
  swap('Audience', fields.audience, 'N/A');
  swap('Engagement', fields.engagement, 'N/A');
  swap('Footfall', fields.footfall, 'TBA');
  swap('Result', fields.result, 'N/A');

  // Hero title + category line
  staticHtml = staticHtml.replace(
    /(<p class="mono text-xs opacity-60 mb-3 tracking-widest">)[^<]*(<\/p>)/,
    (_m, open, close) => `${open}${esc(fields.category)} // ${esc(fields.location)}${close}`,
  );
  staticHtml = staticHtml.replace(
    /(<h1 class="text-5xl md:text-8xl font-black tracking-tighter leading-none">)[^<]*(<\/h1>)/,
    (_m, open, close) => `${open}${esc(fields.title)}${close}`,
  );

  // Executive summary
  staticHtml = staticHtml.replace(
    /(<h3 class="mono text-xs uppercase opacity-40 mb-6 tracking-widest">\[ Executive_Summary \]<\/h3>\s*<p class="text-2xl md:text-4xl leading-relaxed uppercase font-black tracking-tighter">)[^<]*(<\/p>)/,
    (_m, open, close) => `${open}${esc(fields.about || 'Detailed summary of the activation is currently being compiled.')}${close}`,
  );

  // Presentation link swap (or leave the built one when the live row lost it)
  if (fields.pres) {
    staticHtml = staticHtml.replace(
      /(href=")[^"]*("[^>]*>\s*<span class="group-hover:translate-x-1)/,
      (_m, open, close) => `${open}${esc(fields.pres)}${close}`,
    );
  }

  // Cover image (ImageURL column): the template always emits the cover
  // <section> (hidden when the build row had no image). Swap src + reveal,
  // or hide entirely when the live row lost its image. Cost stays internal —
  // never rendered on public pages.
  const coverRe = /(<section class="[^"]*"[^>]*data-cover[^>]*>\s*<img src="?)[^" >]*("?[^>]*>)/;
  const coverMatch = coverRe.exec(staticHtml);
  if (coverMatch) {
    const imgUrl = String(entry.ImageURL ?? '').trim();
    const hasImg = Boolean(imgUrl && /^https?:\/\//i.test(imgUrl));
    staticHtml = staticHtml.slice(0, coverMatch.index)
      + coverMatch[1] + (hasImg ? esc(imgUrl) : 'https://example.com/placeholder') + coverMatch[2]
      + staticHtml.slice(coverMatch.index + coverMatch[0].length);
    const openTagRe = /(<section class="border-b brutalist-border" data-cover)( style="display:none")?/;
    const openMatch = openTagRe.exec(staticHtml);
    if (openMatch) {
      const openTag = hasImg ? openMatch[1] : openMatch[1] + ' style="display:none"';
      staticHtml = staticHtml.slice(0, openMatch.index) + openTag + staticHtml.slice(openMatch.index + openMatch[0].length);
    }
  }

  return htmlResponse(staticHtml);
}

// --- Best Practices ------------------------------------------------------------
// Snapshot: collaboration JSON's Playbook array (same rows the built page
// consumed from the generated file at build time).
function playbookCardHtml(entry) {
  const deckBtn = entry.primaryLink
    ? `<a href="${esc(entry.primaryLink)}" target="_blank" rel="noreferrer" class="w-full inline-flex items-center justify-center border brutalist-border px-5 py-3 mono text-xs uppercase hover:bg-white hover:text-black transition-colors">Open Deck</a>`
    : `<button disabled class="w-full inline-flex items-center justify-center border border-dashed border-white/30 px-5 py-3 mono text-xs uppercase opacity-50 cursor-not-allowed">Compiling...</button>`;
  return `<article class="w-full md:w-[calc(50%-0.75rem)] lg:w-[calc(33.333%-1rem)] border brutalist-border bg-[#050505] p-6 flex flex-col hover:bg-white/5 transition-colors">
          <div class="flex justify-between items-start mb-6 border-b brutalist-border/30 pb-4">
            <p class="mono text-xs uppercase opacity-55 tracking-widest">
              [ ${esc(entry.status || 'LIVE')} ]
            </p>
            <div class="text-right">
              <p class="text-3xl font-black leading-none">${esc(String(entry.executionCount ?? '0').padStart(2, '0'))}</p>
              <p class="mono text-xs uppercase opacity-50 mt-1 tracking-widest">Executions</p>
            </div>
          </div>

          <div class="flex-grow">
            <h2 class="text-2xl font-black tracking-tight uppercase mb-3">${esc(entry.title)}</h2>
            <p class="mono text-xs uppercase opacity-70 leading-relaxed">
              ${esc(entry.summary || 'Context pending.')}
            </p>
          </div>

          <div class="mt-8 pt-4">
            ${deckBtn}
          </div>
        </article>`;
}

export async function renderBestPractices(env, staticHtml) {
  let playbookEntries;
  try {
    const snapshot = await readSectionSnapshot(env, 'collaboration');
    playbookEntries = snapshot?.Playbook ?? [];
    if (playbookEntries.length === 0) throw new Error('empty');
  } catch {
    return null;
  }
  const cards = playbookEntries.map(playbookCardHtml).join('\n      ');
  const wrap = /(<div class="flex flex-wrap justify-center gap-6 max-w-7xl mx-auto">)[\s\S]*?(<\/div>\s*<\/section>)/;
  if (!wrap.test(staticHtml)) return null;
  staticHtml = staticHtml.replace(wrap, (_m, open) => `${open}\n      ${cards}\n    ${'</div>'}\n  ${'</section>'}`);
  return htmlResponse(staticHtml);
}
