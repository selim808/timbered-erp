// Cash in and expenses from Supabase (schema "finance"), which mirrors the
// Google Sheets:
//   finance.cash_in             ← Accounting-Entry "Cash in" tab
//   finance.expenses            ← finance sheet "1.0 Expenses" (minus Meta Ads rows)
//   finance.marketing_expenses  ← daily Meta Ads pull
//
// Read with the service-role key. Needs the "finance" schema exposed in the
// Supabase API settings and USAGE/SELECT granted to service_role; until then
// the reads fail and lib/accounting.ts falls back to the sheets.
import { createAdminClient } from '@/lib/supabase/admin';
import { cleanOrderNumber, cleanOrderNumbersInText } from '@/lib/orderNumber';
import type { AccountingEntry } from '@/lib/accounting';

/**
 * Which Meta spend figure counts as the expense: 'amount_plus_vat' (with VAT,
 * as paid) or 'amount' (before VAT, what finance.all_expenses uses).
 */
const MARKETING_AMOUNT: 'amount' | 'amount_plus_vat' = 'amount_plus_vat';

const PAGE = 1000; // PostgREST's default row cap per request

type Row = Record<string, unknown>;

export async function readAll(table: string, columns: string, orderBy: string): Promise<Row[]> {
  const db = createAdminClient().schema('finance');
  const out: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from(table).select(columns).order(orderBy).range(from, from + PAGE - 1);
    if (error) throw new Error(`finance.${table}: ${error.message}`);
    const rows = (data ?? []) as unknown as Row[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

const str = (v: unknown) => (v == null ? '' : String(v).trim());
const num = (v: unknown) => Number(v) || 0;
const day = (v: unknown) => str(v).slice(0, 10);

export async function readAccountingFromSupabase(
  expenseGroup: (bucket: string) => string,
): Promise<AccountingEntry[]> {
  const [cash, expenses, marketing] = await Promise.all([
    readAll('cash_in', 'source_row, txn_date, order_no, description, collected, collected_by, method, erp_ref', 'source_row'),
    readAll('expenses', 'id, date, description, amount, paid, bucket, sub_bucket, from_person, method, erp_ref', 'id'),
    readAll('marketing_expenses', `id, spend_date, description, ${MARKETING_AMOUNT}, bucket, sub_bucket, person, erp_ref`, 'id'),
  ]);

  const entries: AccountingEntry[] = [];

  for (const r of cash) {
    const amount = num(r.collected);
    const date = day(r.txn_date);
    if (!date || !amount) continue;
    const rawOrder = str(r.order_no);
    const method = str(r.method);
    entries.push({
      kind: 'cash', date, amount,
      description: cleanOrderNumbersInText(str(r.description), rawOrder),
      bucket: '', group: method || 'Unspecified',
      person: str(r.collected_by), method,
      order: String(cleanOrderNumber(rawOrder)),
      tab: 'Cash in', confirmed: true, ref: str(r.erp_ref),
    });
  }

  for (const r of expenses) {
    const amount = num(r.amount);
    const date = day(r.date);
    if (!date || !amount) continue;
    const paid = r.paid == null ? amount : num(r.paid);
    const main = str(r.bucket);
    entries.push({
      kind: 'expense', date, amount,
      description: cleanOrderNumbersInText(str(r.description)),
      bucket: str(r.sub_bucket) || main, group: expenseGroup(main),
      person: str(r.from_person), method: str(r.method), order: '',
      tab: 'Expenses', confirmed: true, ref: str(r.erp_ref),
      ...(paid < amount ? { unpaid: amount - paid } : {}),
    });
  }

  for (const r of marketing) {
    const amount = num(r[MARKETING_AMOUNT]);
    const date = day(r.spend_date);
    if (!date || !amount) continue;
    const main = str(r.bucket) || 'Marketing';
    entries.push({
      kind: 'expense', date, amount,
      description: str(r.description) || 'Meta ad spend',
      bucket: str(r.sub_bucket) || 'Meta Ads', group: expenseGroup(main),
      person: str(r.person), method: '', order: '',
      tab: 'Meta Ads', confirmed: true, ref: str(r.erp_ref),
    });
  }

  return entries;
}
