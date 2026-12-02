import crypto from 'crypto';

/** Reads a bank statement CSV into rows. Tolerates quoted commas, ₦ and thousand separators, (negative) brackets, and day-first dates. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  const s = text.replace(/^﻿/, '');
  const delim = ((s.split(/\r?\n/)[0] || '').match(/;/g) || []).length > (s.split(/\r?\n/)[0] || '').split(',').length - 1 ? ';' : ',';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); if (row.some((x) => x.trim() !== '')) rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

export function parseAmount(raw: any): number | null {
  if (raw === undefined || raw === null) return null; let s = String(raw).trim(); if (!s) return null;
  let neg = false; if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); } if (/\bDR\b$/i.test(s)) { neg = true; s = s.replace(/\bDR\b$/i, ''); } s = s.replace(/\bCR\b$/i, '');
  s = s.replace(/[₦$£€\s,]/g, ''); if (s.startsWith('-')) { neg = !neg; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  if (!/^\d+(\.\d+)?$/.test(s)) return null; const n = Math.round(Number(s) * 100) / 100; return neg ? -n : n;
}

const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** Dates are read as UTC midnight so the day on the statement is the day we store. */
export function parseDate(raw: any, order: 'dmy' | 'mdy' = 'dmy'): Date | null {
  const s = String(raw ?? '').trim(); if (!s) return null; let y: number, m: number, d: number; let x: RegExpMatchArray | null;
  if ((x = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) { y = +x[1]; m = +x[2]; d = +x[3]; }
  else if ((x = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3})[a-z]*[-/. ,]+(\d{2,4})/))) { d = +x[1]; m = MON.indexOf(x[2].toLowerCase()) + 1; y = +x[3]; if (y < 100) y += 2000; }
  else if ((x = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/))) { const a = +x[1], b = +x[2]; y = +x[3]; if (y < 100) y += 2000; if (order === 'dmy') { d = a; m = b; } else { m = a; d = b; } }
  else return null;
  if (!m || m > 12 || !d || d > 31 || y < 1990 || y > 2100) return null; const dt = new Date(Date.UTC(y, m - 1, d)); return dt.getUTCDate() === d ? dt : null;
}

export interface Mapping { date?: number; description?: number; reference?: number; debit?: number; credit?: number; amount?: number; balance?: number }
const find = (h: string[], ...names: RegExp[]) => { for (const n of names) { const i = h.findIndex((x) => n.test(x)); if (i >= 0) return i; } return undefined; };
/** Guesses which column is which from the header row. */
export function detectMapping(header: string[]): Mapping {
  const h = header.map((x) => x.trim().toLowerCase());
  return {
    date: find(h, /^(transaction |trans\.? |value |posting |post )?date/, /date/),
    description: find(h, /narrat|descri|details|particulars|remark|memo/),
    reference: find(h, /^ref|reference|cheque|chq|transaction id|txn id/),
    debit: find(h, /debit|withdraw|money out|paid out|\bdr\b/),
    credit: find(h, /credit|deposit|money in|paid in|\bcr\b/),
    amount: find(h, /^amount$|^amt$|transaction amount/),
    balance: find(h, /balance|bal\./),
  };
}

export interface ParsedRow { line: number; date: Date; description: string; reference?: string; amount: number; balance?: number }
export interface ParseResult { header: string[]; mapping: Mapping; rows: ParsedRow[]; errors: Array<{ line: number; error: string }> }

export function parseStatement(text: string, opts: { mapping?: Mapping; dateOrder?: 'dmy' | 'mdy'; hasHeader?: boolean } = {}): ParseResult {
  const all = parseCsv(text); if (!all.length) return { header: [], mapping: {}, rows: [], errors: [{ line: 0, error: 'The file is empty.' }] };
  const hasHeader = opts.hasHeader !== false; const header = hasHeader ? all[0] : all[0].map((_, i) => `Column ${i + 1}`);
  const mapping = { ...detectMapping(header), ...(opts.mapping || {}) }; const errors: ParseResult['errors'] = []; const rows: ParsedRow[] = [];
  if (mapping.date === undefined) return { header, mapping, rows, errors: [{ line: 0, error: 'Could not find a date column. Choose one.' }] };
  if (mapping.amount === undefined && mapping.debit === undefined && mapping.credit === undefined) return { header, mapping, rows, errors: [{ line: 0, error: 'Could not find amount columns. Choose an amount column, or debit and credit columns.' }] };
  (hasHeader ? all.slice(1) : all).forEach((r, idx) => {
    const line = idx + (hasHeader ? 2 : 1); const cell = (i?: number) => (i === undefined ? '' : (r[i] ?? '').trim());
    if (r.every((x) => !x.trim())) return;
    const date = parseDate(cell(mapping.date), opts.dateOrder || 'dmy'); if (!date) { errors.push({ line, error: `Unreadable date "${cell(mapping.date)}"` }); return; }
    let amount: number | null = null;
    if (mapping.amount !== undefined && cell(mapping.amount) !== '') amount = parseAmount(cell(mapping.amount));
    else { const dr = parseAmount(cell(mapping.debit)) ; const cr = parseAmount(cell(mapping.credit)); if (dr || cr) amount = Math.round(((cr || 0) - Math.abs(dr || 0)) * 100) / 100; else if (dr === 0 || cr === 0) amount = 0; }
    if (amount === null) { errors.push({ line, error: 'No readable amount' }); return; }
    if (amount === 0) { errors.push({ line, error: 'Zero amount skipped' }); return; }
    const bal = mapping.balance !== undefined ? parseAmount(cell(mapping.balance)) : null;
    rows.push({ line, date, description: cell(mapping.description).slice(0, 500), reference: cell(mapping.reference).slice(0, 120) || undefined, amount, ...(bal !== null ? { balance: bal } : {}) });
  });
  return { header, mapping, rows, errors };
}

/** Same bank line twice in one file is allowed (two identical card payments); the occurrence number keeps them apart across re-imports. */
export function fingerprints(bankAccountId: string, rows: ParsedRow[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = [bankAccountId, r.date.toISOString().slice(0, 10), r.amount.toFixed(2), r.description.toLowerCase().replace(/\s+/g, ' '), (r.reference || '').toLowerCase()].join('|');
    const n = (seen.get(base) || 0) + 1; seen.set(base, n);
    return crypto.createHash('sha1').update(`${base}|${n}`).digest('hex');
  });
}
