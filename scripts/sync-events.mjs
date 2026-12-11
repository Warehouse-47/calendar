import { readFile, writeFile, rename } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeEvents } from '../src/lib/events-core.js';
import { toGoogleSheetCsvUrl } from '../src/lib/google-sheet-url.js';
import { parseCsvRows } from '../src/lib/csv.js';

function extractDuplicateSlugs(events) {
  const seen = new Map();
  const duplicates = [];
  events.forEach((event) => {
    const slug = String(event.slug ?? '');
    if (slug.length === 0) return;
    if (seen.has(slug)) {
      if (!duplicates.includes(slug)) duplicates.push(slug);
      return;
    }
    seen.set(slug, 1);
  });
  return duplicates;
}

const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUTPUT_PATH = resolve(PROJECT_ROOT, 'src/data/events.generated.json');

function parseArgs(argv) {
  const args = { url: '', envFile: '.env' };

  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--url' && argv[index + 1]) {
      args.url = argv[index + 1];
      index += 1;
    }

    if (value === '--env-file' && argv[index + 1]) {
      args.envFile = argv[index + 1];
      index += 1;
    }
  }

  return args;
}

async function readEnvFile(filePath) {
  try {
    const content = await readFile(resolve(PROJECT_ROOT, filePath), 'utf-8');
    const values = {};

    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) {
        continue;
      }

      const separatorIndex = line.indexOf('=');
      if (separatorIndex <= 0) {
        continue;
      }

      const key = line.slice(0, separatorIndex).trim();
      const rawValue = line.slice(separatorIndex + 1).trim();
      values[key] = rawValue.replace(/^"|"$/g, '');
    }

    return values;
  } catch {
    return {};
  }
}

async function resolveSheetUrl() {
  const args = parseArgs(process.argv.slice(2));
  const envFromFile = await readEnvFile(args.envFile);

  const sourceUrl =
    args.url ||
    process.env.GOOGLE_SHEET_CSV_URL ||
    process.env.PUBLIC_GOOGLE_SHEET_CSV_URL ||
    envFromFile.GOOGLE_SHEET_CSV_URL ||
    envFromFile.PUBLIC_GOOGLE_SHEET_CSV_URL ||
    '';

  return toGoogleSheetCsvUrl(sourceUrl);
}

const csvUrl = await resolveSheetUrl();

if (!csvUrl) {
  throw new Error('Missing Google Sheet URL. Use --url, env vars, or set in .env file.');
}

const response = await fetch(csvUrl);
if (!response.ok) {
  throw new Error(`Unable to fetch Google Sheet CSV. Status: ${response.status}`);
}

const csvText = await response.text();
// Strict parse: duplicate meaningful headers FAIL the sync (never silently
// renamed); blank trailing columns are dropped; blank headers with data are
// reported for editorial review.
const parsed = parseCsvRows(csvText, { context: 'Events' });
const events = normalizeEvents(parsed.rows);

// Validate the FULL import before touching published data.
const slugDuplicates = extractDuplicateSlugs(events);
if (slugDuplicates.length > 0) {
  // Two DIFFERENT events colliding on a slug is an editorial problem; resolve
  // it in the sheet instead of auto-suffixing routes here.
  console.error(
    `Events sync failed: duplicate event slugs after normalization: ${slugDuplicates.join(', ')}. Fix the Event/Date columns in the sheet.`,
  );
  process.exit(1);
}

const nextJson = `${JSON.stringify(events, null, 2)}\n`;

let currentJson = '';
try {
  currentJson = await readFile(OUTPUT_PATH, 'utf-8');
} catch {
  currentJson = '';
}

if (currentJson === nextJson) {
  console.log(`No changes. ${events.length} events already up-to-date in src/data/events.generated.json`);
  process.exit(0);
}

// Atomic replace: write to a temp file, then rename, so a failed sync never
// leaves a truncated events.generated.json behind.
const tempPath = `${OUTPUT_PATH}.tmp`;
await writeFile(tempPath, nextJson, 'utf-8');
await rename(tempPath, OUTPUT_PATH);

console.log(`Synced ${events.length} events to src/data/events.generated.json`);