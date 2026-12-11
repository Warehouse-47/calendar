import generatedEvents from '../data/events.generated.json';
import { MONTHS, getUniqueLocations, normalizeEvents, groupEventsByLifecycle, computeLifecycle, parseEventDate } from './events-core.js';
import { toGoogleSheetCsvUrl } from './google-sheet-url.js';
import { parseCsvRows } from './csv.js';

const sheetInputUrl = import.meta.env.GOOGLE_SHEET_CSV_URL ?? import.meta.env.PUBLIC_GOOGLE_SHEET_CSV_URL;
const SHEET_CSV_URL = toGoogleSheetCsvUrl(sheetInputUrl);

let cachedEvents;

async function fetchSheetEvents() {
  if (!SHEET_CSV_URL) {
    return [];
  }

  const response = await fetch(SHEET_CSV_URL);
  if (!response.ok) {
    throw new Error(`Could not fetch Google Sheet CSV. Status: ${response.status}`);
  }

  const csvText = await response.text();
  // Strict parse keeps build behavior identical to the sync scripts: blank
  // trailing columns are dropped, duplicate meaningful headers fail loudly,
  // unnamed data columns are reported instead of silently renamed.
  const parsed = parseCsvRows(csvText, { context: 'Events sheet' });

  return normalizeEvents(parsed.rows);
}

export async function getEvents() {
  if (cachedEvents) {
    return cachedEvents;
  }

  try {
    const sheetEvents = await fetchSheetEvents();
    if (sheetEvents.length > 0) {
      cachedEvents = sheetEvents;
      return cachedEvents;
    }
  } catch (error) {
    console.warn('Falling back to generated JSON event data.', error);
  }

  cachedEvents = normalizeEvents(generatedEvents);
  return cachedEvents;
}

export { MONTHS, getUniqueLocations, groupEventsByLifecycle, computeLifecycle, parseEventDate };