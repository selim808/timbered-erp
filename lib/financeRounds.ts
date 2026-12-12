// Per-round finance figures for the Finance section, built from:
//   finance.rounds            ← round order ranges and start dates (master)
//   finance.expenses          ← expenses, each tagged with its round
//   finance.marketing_expenses← Meta spend (with VAT), put in a round by date
//   finance.cash_in           ← collections, put in a round by order number
//   WooCommerce + Shopify     ← orders placed / completed / processing / cancelled
//
// Order numbers share one number line: Woo orders keep their number, Shopify
// orders use 4 + number (#1519 → 41519), as the rounds and cash-in data do.
import { fetchOrders } from '@/lib/commerce/orders';
import { readAll } from '@/lib/accountingDb';
import { expenseGroup } from '@/lib/accounting';

export interface FinanceRound {
  Round: string;
  Round_Status: string;
  /** The all-rounds total row. */
  isTotal: boolean;
  Start_Date: string | null;
  End_Date: string | null;
  Start_Order: number | null;
  End_Order: number | null;
  /** Months, start to end. */
  Duration: number;
  Total_Orders_No: number;   Total_Orders_Value: number;
  Completed_No: number;      Completed_Value: number;
  Processing_No: number;     Processing_Value: number;
  Cancelled_No: number;      Cancelled_Value: number;
  CashIn_No: number;         CashIn_Value: number;
  Cash_Minus_Com_No: number; Cash_Minus_Com_Value: number;
  Expenses: number;
  COGS_Value: number;         COGS_Percent: number;
  MRK_Value: number;          MRK_Percent: number;
  FixedCost_Value: number;    FixedCost_Percent: number;
  Logistics_Value: number;    Logistics_Percent: number;
  Admin_Value: number;        Admin_Percent: number;
  FinanceCosts_Value: number; FinanceCosts_Percent: number;
  Losses_Value: number;       Losses_Percent: number;
  Assets_Value: number;       Assets_Percent: number;
  Others_Value: number;       Others_Percent: number;
  /** Net orders (completed + processing). */
  Orders_Ceiling: number;
  /** Ceiling minus expenses. */
  Ceiling_Gap: number;
}

interface RoundDef { name: string; start: string | null; from: number; to: number | null }

/** Expense group → the Finance section's field prefix. */
const GROUP_FIELD: Record<string, string> = {
  'COGS': 'COGS', 'Marketing': 'MRK', 'Fixed costs': 'FixedCost', 'Logistics': 'Logistics',
  'Admin': 'Admin', 'Finance costs': 'FinanceCosts', 'Losses': 'Losses', 'Assets': 'Assets',
};
const OTHER_PARTS = ['Admin', 'FinanceCosts', 'Losses', 'Assets', 'Other'];

const n = (v: unknown) => Number(v) || 0;
const s = (v: unknown) => (v == null ? '' : String(v).trim());

/** The shared order-number line: Shopify #1519 → 41519; Woo numbers as they are. */
function orderKey(number: string, source: string): number {
  const num = parseInt(number, 10);
  if (!num) return 0;
  return source === 'shopify' && num < 10000 ? 40000 + num : num;
}

function monthsBetween(a: string, b: string): number {
  const days = (new Date(b).getTime() - new Date(a).getTime()) / 86_400_000;
  return Math.max(0, Math.round(days / 30.44));
}

const cairoToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });

function emptyRound(def: RoundDef | null, name: string): FinanceRound & { _cash: Set<string>; _groups: Record<string, number>; _last: string } {
  return {
    Round: name, Round_Status: 'Completed', isTotal: !def,
    Start_Date: def?.start ?? null, End_Date: null, Start_Order: def?.from ?? null, End_Order: def?.to ?? null,
    Duration: 0,
    Total_Orders_No: 0, Total_Orders_Value: 0, Completed_No: 0, Completed_Value: 0,
    Processing_No: 0, Processing_Value: 0, Cancelled_No: 0, Cancelled_Value: 0,
    CashIn_No: 0, CashIn_Value: 0, Cash_Minus_Com_No: 0, Cash_Minus_Com_Value: 0, Expenses: 0,
    COGS_Value: 0, COGS_Percent: 0, MRK_Value: 0, MRK_Percent: 0, FixedCost_Value: 0, FixedCost_Percent: 0,
    Logistics_Value: 0, Logistics_Percent: 0, Admin_Value: 0, Admin_Percent: 0,
    FinanceCosts_Value: 0, FinanceCosts_Percent: 0, Losses_Value: 0, Losses_Percent: 0,
    Assets_Value: 0, Assets_Percent: 0, Others_Value: 0, Others_Percent: 0,
    Orders_Ceiling: 0, Ceiling_Gap: 0,
    _cash: new Set(), _groups: {}, _last: '',
  };
}

export async function buildFinanceRounds(): Promise<FinanceRound[]> {
  const [roundRows, expenses, meta, cash, orders] = await Promise.all([
    readAll('rounds', 'name, start_date, start_order, end_order', 'start_order'),
    readAll('expenses', 'id, date, amount, bucket, round', 'id'),
    readAll('marketing_expenses', 'id, spend_date, amount_plus_vat, bucket, round', 'id'),
    readAll('cash_in', 'source_row, txn_date, order_no, collected', 'source_row'),
    fetchOrders({ lite: true }),
  ]);

  // Rounds with an order range, in order; Round 7-style placeholders are skipped.
  const defs: RoundDef[] = roundRows
    .filter(r => r.start_order != null)
    .map(r => ({ name: s(r.name), start: s(r.start_date).slice(0, 10) || null, from: n(r.start_order), to: r.end_order == null ? null : n(r.end_order) }))
    .sort((a, b) => a.from - b.from);

  const rounds = defs.map(d => emptyRound(d, d.name));
  const byName = new Map(rounds.map(r => [r.Round, r]));
  const roundForOrder = (key: number) => {
    const i = defs.findIndex(d => key >= d.from && (d.to == null || key <= d.to));
    return i < 0 ? null : rounds[i];
  };
  // Spend with no order number: the latest round started on or before that
  // day; anything dated before the first round belongs to the first round.
  const roundForDate = (date: string) => {
    let hit: (typeof rounds)[number] | null = rounds[0] ?? null;
    defs.forEach((d, i) => { if (d.start && d.start <= date) hit = rounds[i]; });
    return hit;
  };

  // ── Orders ──
  for (const o of orders) {
    if (o.status === 'pending') continue; // unpaid web checkouts
    const r = roundForOrder(orderKey(String(o.number || o.id), o.source));
    if (!r) continue;
    const total = parseFloat(o.total) || 0;
    r.Total_Orders_No++; r.Total_Orders_Value += total;
    if (o.status === 'completed') {
      r.Completed_No++; r.Completed_Value += total;
      const d = s(o.date_completed).slice(0, 10);
      if (d > r._last) r._last = d;
    } else if (o.status === 'cancelled') {
      r.Cancelled_No++; r.Cancelled_Value += total;
    } else {
      r.Processing_No++; r.Processing_Value += total; // processing / on-hold
    }
  }

  // ── Expenses (their own round) and Meta (by date) ──
  const addExpense = (r: (typeof rounds)[number] | null | undefined, amount: number, bucket: string) => {
    if (!r || !amount) return;
    r.Expenses += amount;
    const field = GROUP_FIELD[expenseGroup(bucket)] ?? 'Other';
    r._groups[field] = (r._groups[field] ?? 0) + amount;
  };
  for (const e of expenses) {
    const r = byName.get(s(e.round)) ?? roundForDate(s(e.date).slice(0, 10));
    addExpense(r, n(e.amount), s(e.bucket));
  }
  // Meta spend: its own round when set, otherwise by date.
  for (const m of meta) addExpense(byName.get(s(m.round)) ?? roundForDate(s(m.spend_date).slice(0, 10)), n(m.amount_plus_vat), s(m.bucket) || 'Marketing');

  // ── Cash in (by order number, else by date) ──
  for (const c of cash) {
    const amount = n(c.collected);
    if (!amount) continue;
    const order = s(c.order_no);
    const key = parseInt(order, 10) || 0;
    const r = key ? roundForOrder(key) : roundForDate(s(c.txn_date).slice(0, 10));
    if (!r) continue;
    r.CashIn_Value += amount;
    r._cash.add(order || `row:${s(c.source_row)}`);
  }

  // ── Derived figures, then the all-rounds total ──
  const today = cairoToday();
  const finish = (r: (typeof rounds)[number]) => {
    r.CashIn_No = r._cash.size;
    r.Round_Status = r.isTotal ? 'Continuous' : r.Processing_No > 0 ? 'OnGoing' : 'Completed';
    r.End_Date = r.Round_Status === 'Completed' ? (r._last || null) : today;
    r.Duration = r.Start_Date && r.End_Date ? monthsBetween(r.Start_Date, r.End_Date) : 0;
    r.Cash_Minus_Com_No = r.CashIn_No - r.Completed_No;
    r.Cash_Minus_Com_Value = r.CashIn_Value - r.Completed_Value;
    r.Orders_Ceiling = r.Completed_Value + r.Processing_Value;
    r.Ceiling_Gap = r.Orders_Ceiling - r.Expenses;
    const exp = r.Expenses || 1;
    const rec = r as unknown as Record<string, number>;
    for (const f of [...Object.values(GROUP_FIELD), 'Other']) {
      const v = r._groups[f] ?? 0;
      if (f !== 'Other') { rec[`${f}_Value`] = v; rec[`${f}_Percent`] = v / exp; }
    }
    const others = OTHER_PARTS.reduce((t, f) => t + (r._groups[f] ?? 0), 0);
    r.Others_Value = others; r.Others_Percent = others / exp;
  };

  const total = emptyRound(null, 'All rounds');
  total.Start_Date = defs[0]?.start ?? null;
  total.Start_Order = defs[0]?.from ?? null;
  for (const r of rounds) {
    for (const k of ['Total_Orders_No', 'Total_Orders_Value', 'Completed_No', 'Completed_Value', 'Processing_No', 'Processing_Value',
      'Cancelled_No', 'Cancelled_Value', 'CashIn_Value', 'Expenses'] as const) total[k] += r[k];
    r._cash.forEach(x => total._cash.add(x));
    for (const [f, v] of Object.entries(r._groups)) total._groups[f] = (total._groups[f] ?? 0) + v;
    if (r._last > total._last) total._last = r._last;
  }
  rounds.forEach(finish);
  finish(total);
  total.End_Date = today;
  total.Duration = total.Start_Date ? monthsBetween(total.Start_Date, today) : 0;

  const clean = (r: (typeof rounds)[number]): FinanceRound => {
    const { _cash, _groups, _last, ...rest } = r;
    void _cash; void _groups; void _last;
    return rest;
  };
  return [clean(total), ...rounds.map(clean)];
}
