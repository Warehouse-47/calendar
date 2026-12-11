function parseSheetId(url) {
  const match = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match?.[1] ?? null;
}

function parseGid(url) {
  const parsed = new URL(url);
  const gidFromQuery = parsed.searchParams.get('gid');
  const gidFromHash = parsed.hash.startsWith('#gid=') ? parsed.hash.replace('#gid=', '') : null;
  return gidFromQuery ?? gidFromHash ?? '0';
}

function cleanEnvValue(value) {
  if (!value) {
    return '';
  }

  return String(value).trim().replace(/^"|"$/g, '');
}

function normalizeSheetName(sheetNameOrOptions) {
  if (!sheetNameOrOptions) {
    return '';
  }

  if (typeof sheetNameOrOptions === 'string') {
    return cleanEnvValue(sheetNameOrOptions);
  }

  return cleanEnvValue(sheetNameOrOptions.sheetName);
}

export function toGoogleSheetCsvUrl(rawUrl, sheetNameOrOptions) {
  const input = cleanEnvValue(rawUrl);
  if (!input) {
    return '';
  }

  const sheetName = normalizeSheetName(sheetNameOrOptions);
  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('Invalid Google Sheet URL format.');
  }

  if (!parsed.hostname.includes('docs.google.com')) {
    return input;
  }

  // Named tab (collaboration/portfolio): the /export endpoint IGNORES
  // `?sheet=` (verified — it serves the first tab instead), so those must
  // stay on the gviz path where `sheet=` works. Those tabs are not affected
  // by the filter truncation problem below.
  if (sheetName) {
    if (parsed.searchParams.get('tqx') === 'out:csv') {
      parsed.searchParams.set('sheet', sheetName);
      parsed.searchParams.delete('gid');
      return parsed.toString();
    }

    const sheetId = parseSheetId(input);
    if (!sheetId) {
      throw new Error('Could not extract Google Sheet ID from URL.');
    }

    const gviz = new URL(`https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq`);
    gviz.searchParams.set('tqx', 'out:csv');
    gviz.searchParams.set('sheet', sheetName);
    return gviz.toString();
  }

  // Unnamed tab (events, gid-based): use the CSV /export endpoint, NOT gviz.
  // LANDMINE (2026-12-11): gviz serves the sheet through the USER'S VIEW —
  // when a view filter is applied (even accidentally left on, and invisible
  // in "Anyone with the link" mode), gviz returns only the FILTERED rows. The
  // events sheet went 48 rows → 15 rows overnight because of this, silently
  // hiding a third of the live events from every build. The /export endpoint
  // always returns the full used range regardless of view state.
  const isExportCsv =
    parsed.pathname.includes('/export') && parsed.searchParams.get('format') === 'csv';
  if (isExportCsv) {
    return input;
  }

  const sheetId = parseSheetId(input);
  if (!sheetId) {
    throw new Error('Could not extract Google Sheet ID from URL.');
  }

  const output = new URL(`https://docs.google.com/spreadsheets/d/${sheetId}/export`);
  output.searchParams.set('format', 'csv');
  output.searchParams.set('gid', parseGid(input));

  return output.toString();
}