#!/usr/bin/env node
/**
 * Dependency-free focused validation for the generated data projections.
 * Runs the same contracts the sync scripts enforce (unique slugs, required
 * fields, CSV header rules) against the committed generated files plus
 * synthetic fixtures for the parser/validator edge cases.
 *
 * Usage: node scripts/validate-data.mjs  (npm run validate:data)
 * Exit code is non-zero on any failure — wire into CI after sync, before build.
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsvRows, describeCsvIssues } from '../src/lib/csv.js';
import { extractDuplicates, normalizeSlug, stableRowId, hasDuplicates, validateRoutes } from '../src/lib/slug.js';
import { parseEventDate, computeLifecycle } from '../src/lib/events-core.js';

const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

let failures = 0;
let checks = 0;

function check(name, condition, detail = '') {
  checks += 1;
  if (!condition) {
    failures += 1;
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    console.log(`  ok    ${name}`);
  }
}

function assertThrows(name, fn, matchSubstring = '') {
  checks += 1;
  try {
    fn();
    failures += 1;
    console.error(`  FAIL  ${name} — expected an error but none was thrown`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (matchSubstring && !message.includes(matchSubstring)) {
      failures += 1;
      console.error(`  FAIL  ${name} — error message did not include "${matchSubstring}": ${message}`);
    } else {
      console.log(`  ok    ${name}`);
    }
  }
}

const CSV_DUPLICATE = `Event,Type,Event,Date\nA,X,B,2026`; // "Event" appears twice
const CSV_OK_WITH_BLANK_TRAILING = `Event,Type,,,\nA,X,,\nB,Y,,`;
const CSV_BLANK_HEADER_WITH_DATA = `Event,,Date\nA,x,2026`;

console.log('csv.js: duplicate headers');
assertThrows(
  'duplicate meaningful headers fail',
  () => parseCsvRows(CSV_DUPLICATE),
  'must be fixed in the sheet',
);

console.log('csv.js: blank columns');
{
  const ok = parseCsvRows(CSV_OK_WITH_BLANK_TRAILING, { context: 't' });
  check('blank trailing columns dropped', ok.droppedBlankColumns.length === 3, String(ok.droppedBlankColumns));
  check('kept headers keep order', ok.headers.join(',') === 'Event,Type', ok.headers.join(','));
  check('row keys have no empty strings', !ok.rows.some((row) => Object.keys(row).some((k) => k.trim() === '')));
  const unnamed = parseCsvRows(CSV_BLANK_HEADER_WITH_DATA, { context: 't' });
  check(
    'blank header WITH data becomes __unnamed_2',
    unnamed.headers.includes('__unnamed_2') && unnamed.unnamedColumns.length === 1,
    unnamed.headers.join(','),
  );
  const issues = describeCsvIssues({ droppedBlankColumns: [2], unnamedColumns: [1] }, { context: 'x' });
  check('describeCsvIssues reports both classes', issues.length === 2);
}

console.log('slug.js: normalization + duplicate detection');
{
  check('normalizeSlug lowercases and strips', normalizeSlug(' HotSheets — Deck! ') === 'hotsheets-deck', normalizeSlug(' HotSheets — Deck! '));
  check('normalizeSlug fallback on empty', normalizeSlug('', { fallbackSeed: 'Case Study 3' }) === 'case-study-3');
  check(
    'stableRowId uses title+category',
    stableRowId('port', { Title: 'HotSheets', Category: 'IP Activation (Warehouse47)' }, 2) ===
      'port-hotsheets-ip-activation-warehouse47',
    stableRowId('port', { Title: 'HotSheets', Category: 'IP Activation (Warehouse47)' }, 2),
  );
  check('hasDuplicates finds one', hasDuplicates(['a', 'b', 'a']));
  check('hasDuplicates ignores blank', !hasDuplicates(['a', '', '']));
  check('extractDuplicates returns unique dup list', JSON.stringify(extractDuplicates(['a', 'b', 'a', 'b', 'c'])) === '["a","b"]');
  assertThrows(
    'validateRoutes fails duplicate slug',
    () =>
      validateRoutes([{ slug: 'x', title: '1' }, { slug: 'x', title: '2' }], { label: 'T' }),
    'duplicate slug',
  );
  assertThrows(
    'validateRoutes fails missing required field',
    () => validateRoutes([{ slug: 'x', title: '' }], { label: 'T', requiredFields: ['title'] }),
    'missing required field',
  );
  assertThrows(
    'validateRoutes fails empty slug',
    () => validateRoutes([{ slug: '', title: 'y' }], { label: 'T' }),
    'missing slug',
  );
}

async function validateGeneratedFile(name, rows, slugField, requiredFields) {
  console.log(`${name}: generated data integrity`);
  const data = JSON.parse(await readFile(resolve(PROJECT_ROOT, `src/data/${name}`), 'utf-8'));
  const list = rows ? rows(data) : [];
  check(`${name} is a non-empty list`, Array.isArray(list) && list.length > 0);
  check(`${name} slugs are unique`, !hasDuplicates(list.map((item) => String(item[slugField] ?? ''))));
  const missing = list.filter((item) => requiredFields.some((field) => String(item[field] ?? '').trim() === ''));
  check(`${name} required fields present (${requiredFields.join(', ')})`, missing.length === 0, missing.length ? JSON.stringify(missing[0]).slice(0, 160) : '');
}

try {
  await validateGeneratedFile('portfolio.generated.json', (d) => d.Activation, 'slug', ['Title', 'Category', 'slug']);
  await validateGeneratedFile('events.generated.json', (d) => d, 'slug', ['slug', 'title']);
  await validateGeneratedFile('collaboration.generated.json', (d) => d.Artist, 'slug', ['title', 'slug']);
  await validateGeneratedFile('collaboration.generated.json', (d) => d.Influencer, 'slug', ['title', 'slug']);
  await validateGeneratedFile('collaboration.generated.json', (d) => d.Brand, 'slug', ['title', 'slug']);
} catch (error) {
  failures += 1;
  console.error(`  FAIL  reading generated data — ${error instanceof Error ? error.message : error}`);
}

console.log('events-core.js: lifecycle engine (spec 2026-12-10)');
{
  const NOW = new Date('2026-12-10T12:00:00Z');
  const mk = (dateDisplay, remark = '') => ({
    dateDisplay,
    remark,
    _normalized: {
      dateStatus: /TBA|TBD|TBC/i.test(dateDisplay) || /TENTATIVE|TBD|TBC/i.test(remark)
        ? 'Not Confirmed'
        : 'Confirmed',
    },
  });

  check('parse day date', parseEventDate('Sunday, 15 November 2026').precision === 'day');
  check('parse ordinals', parseEventDate('06th June 2026').date?.getUTCDate() === 6);
  check('parse month precision', parseEventDate('December 2026').precision === 'month');
  check('parse year', parseEventDate('2026').precision === 'year');
  check('TBA unparseable', parseEventDate('TBA').date === null);

  // Owner 2026-12-31: ACTIVE section removed — near-date events are UPCOMING.
  check('≤3 days = UPCOMING (ACTIVE section retired)', computeLifecycle(mk('Sunday, 13 December 2026'), { now: NOW }) === 'UPCOMING');
  check('4+ days = UPCOMING', computeLifecycle(mk('Monday, 14 December 2026'), { now: NOW }) === 'UPCOMING');
  check('yesterday = HISTORY', computeLifecycle(mk('Wednesday, 09 December 2026'), { now: NOW }) === 'HISTORY');
  check('TBA = TENTATIVE', computeLifecycle(mk('TBA'), { now: NOW }) === 'TENTATIVE');
  check('Tentative remark wins over real date', computeLifecycle(mk('January 2027', 'Tentative - January 2027'), { now: NOW }) === 'TENTATIVE');
  check('coarse month never ACTIVE', computeLifecycle(mk('December 2026'), { now: NOW }) === 'UPCOMING');
  check('past month = HISTORY', computeLifecycle(mk('November 2026'), { now: NOW }) === 'HISTORY');
}

// Live generated events must classify without throwing; every event lands in exactly one bucket.
try {
  const { groupEventsByLifecycle } = await import('../src/lib/events-core.js');
  const eventsData = JSON.parse(await readFile(resolve(PROJECT_ROOT, 'src/data/events.generated.json'), 'utf-8'));
  const groups = groupEventsByLifecycle(eventsData);
  const total = Object.values(groups).reduce((sum, list) => sum + list.length, 0);
  check('lifecycle groups partition all events', total === eventsData.length, `${total} vs ${eventsData.length}`);
} catch (error) {
  failures += 1;
  console.error(`  FAIL  lifecycle partition — ${error instanceof Error ? error.message : error}`);
}

console.log('');
if (failures > 0) {
  console.error(`validate-data: ${failures} failure(s) of ${checks} checks`);
  process.exit(1);
}
console.log(`validate-data: all ${checks} checks passed`);
