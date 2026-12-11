import Papa from 'papaparse';

/**
 * Strict CSV parsing used by both the build runtime and the sync scripts.
 *
 * Papa.parse with `header: true` silently renames duplicate headers
 * ("Duplicate headers found and renamed.") and keeps unnamed columns as "" or
 * "_1"…"_N" keys. That corrupts row objects in ways downstream schema mapping
 * cannot see. We parse without header mapping, then validate the header row
 * ourselves:
 *
 * - blank TRAILING columns whose data is entirely empty are dropped (reported);
 * - blank headers whose column HAS data become `__unnamed_<index>` (warning);
 * - duplicate meaningful headers are a hard error (never silently renamed).
 */

function isBlankHeader(value) {
  return String(value ?? '').trim().length === 0;
}

function columnHasData(parsedRows, columnIndex) {
  return parsedRows.some((row) => String(Array.isArray(row) ? row[columnIndex] ?? '' : '').trim().length > 0);
}

export function parseCsvRows(csvText, { context = 'CSV' } = {}) {
  const parsed = Papa.parse(String(csvText ?? ''), { header: false, skipEmptyLines: 'greedy' });

  if (parsed.errors.length > 0) {
    const first = parsed.errors[0];
    throw new Error(`${context}: CSV parse failed: ${first.message} (row ${first.row ?? '?'})`);
  }

  const rawRows = parsed.data ?? [];
  if (rawRows.length === 0) {
    return { headers: [], rows: [], droppedBlankColumns: [], unnamedColumns: [] };
  }

  const headerRow = rawRows[0].map((cell) => String(cell ?? '').trim());
  const dataRows = rawRows.slice(1);

  // 1. Duplicate meaningful headers are a hard failure.
  const seen = new Map();
  const duplicates = [];
  headerRow.forEach((name, index) => {
    if (isBlankHeader(name) || seen.has(name)) {
      if (seen.has(name)) {
        duplicates.push({ header: name, firstIndex: seen.get(name), duplicateIndex: index });
      }
      return;
    }
    seen.set(name, index);
  });

  if (duplicates.length > 0) {
    const detail = duplicates
      .map(
        ({ header, firstIndex, duplicateIndex }) =>
          `"${header}" (column ${firstIndex + 1}) vs column ${duplicateIndex + 1}`,
      )
      .join('; ');
    throw new Error(
      `${context}: duplicate CSV headers are ambiguous and must be fixed in the sheet instead of being renamed. ${detail}`,
    );
  }

  // 2. Blank trailing columns with no data are dropped; blank headers WITH data
  //    get a reserved name and a warning (ambiguous, needs editorial review).
  const droppedBlankColumns = [];
  const unnamedColumns = [];
  const keepColumns = [];
  headerRow.forEach((name, index) => {
    const hasData = columnHasData(dataRows, index);
    if (isBlankHeader(name)) {
      if (hasData) {
        unnamedColumns.push(index);
        keepColumns.push({ index, header: `__unnamed_${index + 1}` });
      } else {
        droppedBlankColumns.push(index);
      }
      return;
    }
    keepColumns.push({ index, header: name });
  });

  const rows = dataRows.map((row) => {
    const record = {};
    for (const { index, header } of keepColumns) {
      record[header] = String(Array.isArray(row) ? row[index] ?? '' : '').trim();
    }
    return record;
  });

  return {
    headers: keepColumns.map(({ header }) => header),
    rows,
    droppedBlankColumns,
    unnamedColumns,
  };
}

export function describeCsvIssues(result, { context = 'CSV' } = {}) {
  const messages = [];
  if (result.droppedBlankColumns.length > 0) {
    messages.push(
      `${context}: dropped ${result.droppedBlankColumns.length} blank trailing column(s) with no data (index ${result.droppedBlankColumns.join(', ')}).`,
    );
  }
  if (result.unnamedColumns.length > 0) {
    messages.push(
      `${context}: ${result.unnamedColumns.length} column(s) have data but no header; exposed as ${result.unnamedColumns.map((i) => `__unnamed_${i + 1}`).join(', ')} — fix the header row in the sheet.`,
    );
  }
  return messages;
}
