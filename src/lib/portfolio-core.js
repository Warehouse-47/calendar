/**
 * Shared portfolio transformation pipeline.
 *
 * Used by BOTH:
 *   - scripts/sync-portfolio.mjs (Node, CLI/CI)
 *   - admin worker adapters (Workers runtime)
 *
 * so the validate-before-write contract lives in exactly one place. The
 * Events/Collaboration equivalents already live in src/lib/events-core.js and
 * src/lib/collaboration-core.js.
 */
import { toGoogleSheetCsvUrl } from './google-sheet-url.js';
import { parseCsvRows, describeCsvIssues } from './csv.js';
import { normalizeSlug, stableRowId, validateRoutes } from './slug.js';

export const PORTFOLIO_SECTIONS = ['Category', 'Activation'];
export const REQUIRED_ACTIVATION_FIELDS = ['Title', 'Category', 'slug'];

export function normalizeActivationRow(row, index) {
  const title = String(row.Title ?? '').trim();
  const slug = normalizeSlug(row.slug || title, {
    fallbackSeed: `case-study-${index}`,
  });

  return {
    ...row,
    Title: title,
    slug,
    rowId: stableRowId('port', { Title: title, Category: row.Category }, index),
  };
}

export function dedupeActivations(rows) {
  // DEDUPE MODEL (owner decision 2026-12-10): the same project listed twice
  // under two categories is a DUPLICATE TO REMOVE. Keep the FIRST row; report
  // every dropped repeat to the caller.
  const output = [];
  const seenTitles = new Map();
  const dropped = [];

  rows.forEach((row, index) => {
    const key = String(row.Title).toLowerCase();
    if (seenTitles.has(key)) {
      dropped.push(
        `row ${index + 1} ("${row.Title}" in "${row.Category}") duplicates row ${seenTitles.get(key) + 1} — kept the first listing`,
      );
      return;
    }
    seenTitles.set(key, index);
    output.push(row);
  });

  return { activations: output, dropped };
}

export function diffSummaries(before, after, keyField) {
  const toMap = (list) =>
    new Map((list || []).map((item) => [String(item[keyField] ?? ''), item]));
  const beforeMap = toMap(before);
  const afterMap = toMap(after);
  const lines = [];

  for (const [key, item] of afterMap) {
    if (!beforeMap.has(key)) {
      lines.push(`+ ${key}`);
      continue;
    }
    if (JSON.stringify(beforeMap.get(key)) !== JSON.stringify(item)) {
      lines.push(`~ ${key}`);
    }
  }
  for (const key of beforeMap.keys()) {
    if (!afterMap.has(key)) {
      lines.push(`- ${key}`);
    }
  }
  return lines;
}

/**
 * Fetch + parse + normalize one portfolio section. Pure (no fs / no process) —
 * safe for the Workers runtime.
 */
export async function fetchPortfolioSection(baseSheetUrl, sectionName) {
  const csvUrl = toGoogleSheetCsvUrl(baseSheetUrl, sectionName);
  const response = await fetch(csvUrl);
  if (!response.ok) {
    throw new Error(`Fetch failed for ${sectionName}. Status: ${response.status}`);
  }

  const csvText = await response.text();
  const parsed = parseCsvRows(csvText, { context: `Portfolio/${sectionName}` });
  const warnings = describeCsvIssues(parsed, { context: `Portfolio/${sectionName}` });

  if (sectionName === 'Activation') {
    const rawRows = parsed.rows
      .filter((row) => String(row.Title ?? '').trim().length > 0)
      .map(normalizeActivationRow);

    const { activations, dropped } = dedupeActivations(rawRows);
    if (dropped.length > 0) {
      warnings.push(
        `Portfolio/Activation: ${dropped.length} duplicate project row(s) dropped (same project listed under multiple categories):`,
        ...dropped.map((line) => `  - ${line}`),
      );
    }

    return {
      sectionName,
      rows: validateRoutes(activations, {
        label: 'Portfolio activation',
        requiredFields: REQUIRED_ACTIVATION_FIELDS,
      }),
      warnings,
    };
  }

  return {
    sectionName,
    rows: parsed.rows.filter((row) => String(row.Category ?? '').trim().length > 0),
    warnings,
  };
}

/** Full portfolio fetch: { output: {Category, Activation}, warnings: string[] } */
export async function buildPortfolioOutput(baseSheetUrl) {
  const output = {};
  const warnings = [];

  for (const sectionName of PORTFOLIO_SECTIONS) {
    const section = await fetchPortfolioSection(baseSheetUrl, sectionName);
    output[sectionName] = section.rows;
    warnings.push(...section.warnings);
  }

  return { output, warnings };
}
