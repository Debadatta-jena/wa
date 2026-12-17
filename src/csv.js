// Minimal CSV serialisation for admin exports. RFC 4180 quoting, CRLF rows.

export function csvCell(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * @param {string[]} headers
 * @param {Array<Array<unknown>>} rows
 * @returns {string} CSV text (CRLF line endings)
 */
export function toCsv(headers, rows) {
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) lines.push(row.map(csvCell).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Parse RFC 4180-style CSV (quoted fields, escaped quotes, CRLF or LF) into a
 * table of objects keyed by the normalised header row. Empty trailing lines are
 * ignored. Bounded by the caller before this is used on untrusted input.
 */
export function parseCsvTable(text, { maxRows = 10000, maxColumns = 40 } = {}) {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
      if (rows.length > maxRows + 1) throw new Error(`CSV has more than ${maxRows} rows`);
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  if (inQuotes) throw new Error('CSV has an unterminated quoted field');

  if (!rows.length) return { headers: [], rows: [] };
  const headers = rows[0].map((header) => header.trim().toLowerCase().replace(/\s+/g, '_'));
  if (headers.length > maxColumns) throw new Error(`CSV has more than ${maxColumns} columns`);
  if (new Set(headers).size !== headers.length) throw new Error('CSV has duplicate column names');

  return {
    headers,
    rows: rows.slice(1).map((cells) => {
      const record = {};
      headers.forEach((header, index) => {
        record[header] = (cells[index] ?? '').trim();
      });
      return record;
    }),
  };
}

/** ISO timestamp for exports; empty for missing values. */
export function isoOrEmpty(value) {
  if (value === undefined || value === null || value === '') return '';
  const date = new Date(Number(value));
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}
