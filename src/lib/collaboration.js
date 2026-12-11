import generatedCollaboration from '../data/collaboration.generated.json';
import { COLLABORATION_SECTIONS, normalizeCollaborationRows } from './collaboration-core.js';
import { toGoogleSheetCsvUrl } from './google-sheet-url.js';
import { parseCsvRows, describeCsvIssues } from './csv.js';

const sheetInputUrl = import.meta.env.PUBLIC_COLLABORATION_SHEET_URL ?? import.meta.env.PUBLIC_GOOGLE_SHEET_CSV_URL;
const SHEET_CSV_URL = String(sheetInputUrl ?? '').trim();

const collaborationCache = new Map();

function getFallbackRows(sectionName) {
  const rawRows = generatedCollaboration?.[sectionName] ?? [];
  return normalizeCollaborationRows(rawRows, sectionName);
}

async function fetchSectionRows(sectionName) {
  if (!SHEET_CSV_URL) {
    return [];
  }

  const csvUrl = toGoogleSheetCsvUrl(SHEET_CSV_URL, sectionName);
  if (!csvUrl) {
    return [];
  }

  const response = await fetch(csvUrl);
  if (!response.ok) {
    throw new Error(`Could not fetch collaboration sheet CSV for ${sectionName}. Status: ${response.status}`);
  }

  const csvText = await response.text();
  // Strict parse, consistent with sync scripts: duplicate headers fail, blank
  // trailing columns are dropped, unnamed data columns are reported.
  const parsed = parseCsvRows(csvText, { context: `Collaboration/${sectionName}` });
  for (const message of describeCsvIssues(parsed, { context: `Collaboration/${sectionName}` })) {
    console.warn(message);
  }

  return normalizeCollaborationRows(parsed.rows, sectionName);
}

export async function getCollaborationEntries(sectionName) {
  const normalizedSection = COLLABORATION_SECTIONS.includes(sectionName) ? sectionName : 'Brand';

  if (collaborationCache.has(normalizedSection)) {
    return collaborationCache.get(normalizedSection);
  }

  try {
    const liveRows = await fetchSectionRows(normalizedSection);
    // Prefer live rows only when we actually received data. If the sheet URL
    // is present but fetch returns an empty array, fall back to the
    // generated JSON so the pages don't render an empty placeholder.
    if (liveRows.length > 0) {
      collaborationCache.set(normalizedSection, liveRows);
      return liveRows;
    }
  } catch (error) {
    console.warn(`Falling back to generated collaboration data for ${normalizedSection}.`, error);
  }

  const fallbackRows = getFallbackRows(normalizedSection);
  collaborationCache.set(normalizedSection, fallbackRows);
  return fallbackRows;
}