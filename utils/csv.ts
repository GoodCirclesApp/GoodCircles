/**
 * Read a spreadsheet export (comma, semicolon or tab separated).
 *
 * Handles quoted cells, doubled quotes, line breaks inside quotes, Windows line
 * endings and the invisible marker Excel puts at the start of a file.
 */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.slice(0, (src + '\n').search(/\r?\n/));
  const delimiter = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endRow = () => { row.push(cell); cell = ''; if (row.some(c => c.trim() !== '')) rows.push(row); row = []; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n') endRow();
    else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || row.length) endRow();
  return rows.map(r => r.map(c => c.trim()));
}

/** Best guess at which column is which. The merchant can always change it. */
export function guessColumns(header: string[]): { sku: number; name: number; quantity: number } {
  const h = header.map(c => c.toLowerCase());
  const find = (...tests: RegExp[]) => {
    for (const t of tests) { const i = h.findIndex(c => t.test(c)); if (i >= 0) return i; }
    return -1;
  };
  return {
    sku: find(/^(variant )?sku$/, /\bsku\b/, /item code|product code|^code$/),
    name: find(/^(item |product )?(name|title)$/, /\b(name|title)\b/, /^(item|product)$/),
    // Order matters: what is sellable first, then what is on the shelf, then anything counted.
    quantity: find(/^available/, /on hand.*current/, /current quantity/, /^on hand/, /inventory qty/, /^(quantity|qty|stock|count)$/, /quantity|qty|stock|on hand|count/),
  };
}

/** "12", "1,200" and "12.0" are counts. Blank, negative or fractional are not; they are returned as null and reported. */
export function readCount(cell: string | undefined): number | null {
  const n = Number(String(cell ?? '').replace(/,(?=\d{3}(\D|$))/g, '').trim() || NaN);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** One cell for a download. A leading = + - @ would run as a formula in Excel, so it is made plain text. */
export const csvCell = (v: unknown): string => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
