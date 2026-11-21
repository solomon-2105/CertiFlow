import * as ExcelJS from 'exceljs';

export interface ParsedRow {
  name: string;
  phone: string;
  score: number;
}
export interface RowError {
  row: number;
  field: string;
  message: string;
}

const PHONE_RE = /^\+[1-9]\d{9,14}$/;
const MAX_ROWS = 2000;

export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

async function parseXlsx(buffer: Buffer): Promise<string[][]> {
  const wb = new ExcelJS.Workbook();
  // exceljs typings lag behind current Node Buffer types, so the cast avoids a false compile error.
  await wb.xlsx.load(buffer as any);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const table: string[][] = [];
  for (let r = 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const cells: string[] = [];
    for (let c = 1; c <= ws.columnCount; c++) {
      cells.push(String(row.getCell(c).text ?? ''));
    }
    table.push(cells);
  }
  return table;
}

export function validateTable(table: string[][]): { rows: ParsedRow[]; errors: RowError[] } {
  const rows: ParsedRow[] = [];
  const errors: RowError[] = [];

  if (table.length === 0) {
    return { rows, errors: [{ row: 1, field: 'file', message: 'File is empty' }] };
  }

  const header = table[0].map((h) => h.trim().toLowerCase());
  const idx = { name: header.indexOf('name'), phone: header.indexOf('phone'), score: header.indexOf('score') };
  const missing = (['name', 'phone', 'score'] as const).filter((k) => idx[k] === -1);
  if (missing.length > 0) {
    return {
      rows,
      errors: missing.map((k) => ({ row: 1, field: k, message: `Missing required column "${k}"` })),
    };
  }

  const seenPhones = new Map<string, number>();
  let dataRows = 0;

  for (let i = 1; i < table.length; i++) {
    const cells = table[i];
    if (cells.every((c) => c.trim() === '')) continue;

    dataRows++;
    if (dataRows > MAX_ROWS) {
      errors.push({ row: i + 1, field: 'file', message: `More than ${MAX_ROWS} candidate rows` });
      break;
    }

    const rowNo = i + 1; // spreadsheet row number (header is row 1)
    const name = (cells[idx.name] ?? '').trim();
    const phone = (cells[idx.phone] ?? '').trim();
    const scoreRaw = (cells[idx.score] ?? '').trim();
    const before = errors.length;

    if (!name) {
      errors.push({ row: rowNo, field: 'name', message: 'Name is required' });
    } else if (name.length > 100) {
      errors.push({ row: rowNo, field: 'name', message: 'Name must be 100 characters or fewer' });
    }

    if (!PHONE_RE.test(phone)) {
      errors.push({ row: rowNo, field: 'phone', message: 'Phone must be E.164, for example +919876543210' });
    } else if (seenPhones.has(phone)) {
      errors.push({
        row: rowNo,
        field: 'phone',
        message: `Duplicate phone (first seen on row ${seenPhones.get(phone)})`,
      });
    } else {
      seenPhones.set(phone, rowNo);
    }

    const score = Number(scoreRaw);
    if (!/^\d{1,3}$/.test(scoreRaw) || score < 0 || score > 100) {
      errors.push({ row: rowNo, field: 'score', message: 'Score must be a whole number from 0 to 100' });
    }

    if (errors.length === before) rows.push({ name, phone, score });
  }

  if (dataRows === 0 && errors.length === 0) {
    errors.push({ row: 2, field: 'file', message: 'No candidate rows found' });
  }
  return { rows, errors };
}

export async function parseUpload(
  filename: string,
  buffer: Buffer,
): Promise<{ rows: ParsedRow[]; errors: RowError[] } | null> {
  const lower = filename.toLowerCase();
  let table: string[][];
  try {
    if (lower.endsWith('.csv')) {
      table = parseCsv(buffer.toString('utf8'));
    } else if (lower.endsWith('.xlsx')) {
      table = await parseXlsx(buffer);
    } else {
      return null; // unsupported file type
    }
  } catch {
    return { rows: [], errors: [{ row: 1, field: 'file', message: 'Could not read the file' }] };
  }
  return validateTable(table);
}