// Cash in and expenses. Read from Supabase (schema "finance", see
// lib/accountingDb.ts); if that read fails, from the Google Sheets below:
// cash in from the "Accounting-Entry" sheet, expenses from the finance
// spreadsheet's "1.0 Expenses" tab.
//
// Both are shared as "anyone with the link can view", so each tab is read
// through its CSV export (what the sheet shows, so text-typed dates such as
// "15-October-26" survive). Columns are found by their heading, so reordering
// columns in the sheet doesn't break this.

import { cleanOrderNumber, cleanOrderNumbersInText } from '@/lib/orderNumber';
import { readAccountingFromSupabase } from '@/lib/accountingDb';

const SHEET_ID = process.env.ACCOUNTING_SHEET_ID ?? '1iToqTUU7m7B03UstNvavVt1MGoFzAmo_K88LcgtyU9o';
/** The finance spreadsheet (also behind the Finance section's Rounds_DB). */
const FINANCE_SHEET_ID = process.env.FINANCE_SHEET_ID ?? '1K8nxRWyl6KjePKrvH0gn4dzF4qDa8OgmrAzp0Lp0Yd4';

interface Tab { name: string; sheet: string; gid: string }

/** Cash in: the Accounting-Entry sheet's "Cash in" tab. */
const CASH_TABS: Tab[] = [{ name: 'Cash in', sheet: SHEET_ID, gid: '766490067' }];
/**
 * Expenses: the finance spreadsheet's "1.0 Expenses" tab, which already
 * collects every expense (Omar, Saied, marketing…) in one list.
 */
const EXPENSE_TABS: Tab[] = [{ name: '1.0 Expenses', sheet: FINANCE_SHEET_ID, gid: '1390453693' }];

const CACHE_MS = 3 * 60_000;

export interface AccountingEntry {
  kind: 'cash' | 'expense';
  /** YYYY-MM-DD */
  date: string;
  amount: number;
  description: string;
  /** Expenses: the Sub-Bucket (or Bucket); cash in: empty. */
  bucket: string;
  /** Expenses: the main bucket (COGS, Marketing, Fixed costs…). Cash in: payment method. */
  group: string;
  person: string;
  method: string;
  /** Cash in: the order number it pays for, when given. */
  order: string;
  tab: string;
  /** False only where the tab has a Confirmed column set to FALSE. */
  confirmed: boolean;
  /** Expenses bought on credit: the part of the amount not paid yet. */
  unpaid?: number;
  /** The ERP's own reference (ERP-123) when the entry came from it. */
  ref: string;
}

// ─── CSV ────────────────────────────────────────────────────────────────────

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// ─── Values ─────────────────────────────────────────────────────────────────

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');
const fullYear = (y: number) => (y < 100 ? 2000 + y : y);

/** "12-Nov-26", "1-Jul-26", "15-October-26", "4/20/2026" (month first), "2026-11-12" → YYYY-MM-DD. */
export function parseSheetDate(raw: string): string | null {
  const s = raw.trim();
  let m = s.match(/^(\d{1,2})[-\s]([A-Za-z]+)[-\s,]+(\d{2,4})$/);
  if (m) {
    const mon = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    return mon < 0 ? null : `${fullYear(Number(m[3]))}-${pad(mon + 1)}-${pad(Number(m[1]))}`;
  }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) return `${fullYear(Number(m[3]))}-${pad(Number(m[1]))}-${pad(Number(m[2]))}`;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}

const toAmount = (raw: string) => parseFloat(raw.replace(/[^0-9.-]/g, '')) || 0;

/** Old and new bucket names → one of the report's expense groups. */
export function expenseGroup(bucket: string): string {
  const b = bucket.trim().toLowerCase().replace(/^stop using\s+/, '');
  if (b.startsWith('cogs') || ['supplier', 'accessories', 'fab material', 'packing materials', 'assembly n painting', 'installation'].includes(b)) return 'COGS';
  if (b === 'marketing') return 'Marketing';
  if (b.startsWith('fixed') || b.startsWith('fc') || b === 'salaries') return 'Fixed costs';
  if (b.startsWith('logistics') || b === 'shipping') return 'Logistics';
  if (b === 'admin' || b === 'adminstation' || b === 'administration') return 'Admin';
  if (b.startsWith('finance') || b === 'fintech') return 'Finance costs';
  if (b.startsWith('losses') || ['unforeseen', 'cash back'].includes(b)) return 'Losses';
  if (b.startsWith('asset')) return 'Assets';
  return 'Other';
}


// ─── Reading ────────────────────────────────────────────────────────────────

async function readTab(tab: Tab): Promise<string[][]> {
  const url = `https://docs.google.com/spreadsheets/d/${tab.sheet}/export?format=csv&gid=${tab.gid}`;
  const res = await fetch(url, { cache: 'no-store' });
  const text = await res.text();
  if (!res.ok || text.trimStart().startsWith('<')) {
    throw new Error(`Could not read "${tab.name}" — check its spreadsheet is shared as "Anyone with the link can view"`);
  }
  return parseCsv(text);
}

function toEntries(rows: string[][], tab: string, kind: 'cash' | 'expense'): AccountingEntry[] {
  const head = (rows[0] ?? []).map(h => h.trim().toLowerCase());
  const col = (...names: string[]) => head.findIndex(h => names.includes(h));
  const iDate = col('date'), iDesc = col('description'), iMainBucket = col('bucket'), iSubBucket = col('sub-bucket');
  const iPerson = col('person', 'from'), iMethod = col('method'), iRef = col('erp ref'), iConfirmed = col('confirmed');
  const iOrder = col('order');
  // Cash in: what was actually Collected. Expenses: the full Amount, with
  // anything not yet Paid (credit purchases) flagged as unpaid.
  const iAmount = kind === 'cash' ? col('collected') : col('amount');
  const iPaid = kind === 'cash' ? -1 : col('paid');
  if (iDate < 0 || iAmount < 0) throw new Error(`"${tab}" is missing its Date or ${kind === 'cash' ? 'Collected' : 'Amount'} column`);

  const out: AccountingEntry[] = [];
  for (const r of rows.slice(1)) {
    const date = parseSheetDate(r[iDate] ?? '');
    const amount = toAmount(r[iAmount] ?? '');
    if (!date || !amount) continue;
    const mainBucket = iMainBucket >= 0 ? (r[iMainBucket] ?? '').trim() : '';
    const subBucket = iSubBucket >= 0 ? (r[iSubBucket] ?? '').trim() : '';
    const method = iMethod >= 0 ? (r[iMethod] ?? '').trim() : '';
    const paid = iPaid >= 0 ? toAmount(r[iPaid] ?? '') : amount;
    out.push({
      kind, date, amount,
      description: cleanOrderNumbersInText((iDesc >= 0 ? r[iDesc] : '')?.trim() ?? '', iOrder >= 0 ? r[iOrder] ?? '' : ''),
      bucket: subBucket || mainBucket,
      group: kind === 'cash' ? (method || 'Unspecified') : expenseGroup(mainBucket),
      ...(paid < amount ? { unpaid: amount - paid } : {}),
      person: iPerson >= 0 ? (r[iPerson] ?? '').trim() : '',
      method,
      order: iOrder >= 0 ? String(cleanOrderNumber((r[iOrder] ?? '').trim())) : '',
      tab,
      confirmed: iConfirmed >= 0 ? (r[iConfirmed] ?? '').trim().toUpperCase() !== 'FALSE' : true,
      ref: iRef >= 0 ? (r[iRef] ?? '').trim() : '',
    });
  }
  return out;
}

let cache: { at: number; entries: AccountingEntry[] } | null = null;

/** Every cash-in and expense entry, re-read at most every few minutes. */
export async function getAccountingEntries(): Promise<AccountingEntry[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.entries;
  try {
    cache = { at: Date.now(), entries: await readAccountingFromSupabase(expenseGroup) };
    return cache.entries;
  } catch (e) {
    console.error('[accounting] Supabase finance read failed; using the Google Sheets:', e);
  }
  const tabs = await Promise.all([
    ...CASH_TABS.map(async t => toEntries(await readTab(t), t.name, 'cash')),
    ...EXPENSE_TABS.map(async t => toEntries(await readTab(t), t.name, 'expense')),
  ]);
  cache = { at: Date.now(), entries: tabs.flat() };
  return cache.entries;
}
