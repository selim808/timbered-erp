import { NextResponse } from 'next/server';
import { cleanOrderNumber } from '@/lib/orderNumber';

interface Round {
  Round: string;
  Round_Status: string;
  /** The sheet's own all-rounds total row. */
  isTotal: boolean;
  End_Date: string | null;
  Admin_Value: number;        Admin_Percent: number;
  FinanceCosts_Value: number; FinanceCosts_Percent: number;
  Losses_Value: number;       Losses_Percent: number;
  Assets_Value: number;       Assets_Percent: number;
  Start_Date: string | null;
  Start_Order: string | number | null;
  End_Order: string | number | null;
  Duration: number;
  Total_Orders_No: number;
  Total_Orders_Value: number;
  CashIn_Value: number;
  CashIn_No: number;
  Expenses: number;
  Orders_Ceiling: number;
  Ceiling_Gap: number;
  Processing_Value: number;
  Processing_No: number;
  Completed_Value: number;
  Completed_No: number;
  Cash_Minus_Com_Value: number;
  Cash_Minus_Com_No: number;
  Cancelled_Value: number;
  Cancelled_No: number;
  COGS_Value: number;      COGS_Percent: number;
  MRK_Value: number;       MRK_Percent: number;
  FixedCost_Value: number; FixedCost_Percent: number;
  Logistics_Value: number; Logistics_Percent: number;
  Others_Value: number;    Others_Percent: number;
}

// ── Finance rounds source ───────────────────────────────────────────
// The per-round finance breakdown lives in the "Rounds_DB" tab of the
// finance spreadsheet. Read via the gviz endpoint (same approach as
// /api/production) rather than the old Apps Script echo URL, which was an
// ephemeral redirect link that expired.
const SHEET_ID  = process.env.FINANCE_SHEET_ID  ?? '1K8nxRWyl6KjePKrvH0gn4dzF4qDa8OgmrAzp0Lp0Yd4';
const SHEET_GID = process.env.FINANCE_SHEET_GID ?? '1951233913';

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v) || 0);

// gviz date cells come back as "Date(YYYY,M,D)" (M is 0-indexed) — convert to ISO.
function gvizDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = v.match(/^Date\((\d+),(\d+),(\d+)\)$/);
  if (!m) return null;
  const [, y, mo, d] = m;
  return `${y}-${String(Number(mo) + 1).padStart(2, '0')}-${String(Number(d)).padStart(2, '0')}`;
}

async function fetchRounds(): Promise<Round[]> {
  const url = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:json&gid=${SHEET_GID}&sheet=Rounds_DB&headers=1`;
  const res = await fetch(url, { next: { revalidate: 300 } });
  const text = await res.text();

  // gviz wraps the JSON in a JSONP callback: /*O_o*/\ngoogle.visualization.Query.setResponse({…});
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < 0) throw new Error('Unexpected sheet response');
  const json = JSON.parse(text.slice(start, end + 1));

  // Columns are found by their heading, so adding or moving columns in the
  // sheet doesn't shift the numbers.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cols: any[] = json?.table?.cols ?? [];
  const idx = new Map<string, number>();
  cols.forEach((c, i) => { const label = String(c?.label ?? '').trim(); if (label) idx.set(label.toLowerCase(), i); });
  if (!idx.has('round')) throw new Error('Rounds_DB has no "Round" heading');

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows: any[] = json?.table?.rows ?? [];
  return rows
    .map((r): Round | null => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const c: any[] = r?.c ?? [];
      const raw = (name: string) => { const i = idx.get(name.toLowerCase()); return i === undefined ? null : c[i]?.v ?? null; };
      const n = (name: string) => num(raw(name));
      const round = raw('Round');
      if (!round) return null;
      const status = String(raw('Round_Status') ?? '');
      // Admin, finance costs, losses and assets have their own columns now;
      // the Finance section still shows them together as "Others".
      const others = ['Admin', 'FinanceCosts', 'Losses', 'Assets'];
      const othersValue = others.reduce((t, k) => t + n(`${k}_Value`), 0) || n('Others_Value');
      const othersPercent = others.reduce((t, k) => t + n(`${k}_Percent`), 0) || n('Others_Percent');
      return {
        Round: String(round),
        Round_Status: status,
        isTotal: /^all rounds?$/i.test(String(round).trim()) || /^continuous$/i.test(status),
        Start_Date: gvizDate(raw('Start_Date')),
        End_Date: gvizDate(raw('End_Date')),
        Start_Order: cleanOrderNumber(raw('Start_Order')),
        End_Order: cleanOrderNumber(raw('End_Order')),
        Duration: n('Duration'),
        Total_Orders_No: n('Total_Orders_No'),
        Total_Orders_Value: n('Total_Orders_Value'),
        Completed_No: n('Completed_No'),
        Completed_Value: n('Completed_Value'),
        Processing_No: n('Processing_No'),
        Processing_Value: n('Processing_Value'),
        Cancelled_No: n('Cancelled_No'),
        Cancelled_Value: n('Cancelled_Value'),
        Expenses: n('Expenses'),
        COGS_Value: n('COGS_Value'),           COGS_Percent: n('COGS_Percent'),
        MRK_Value: n('MRK_Value'),             MRK_Percent: n('MRK_Percent'),
        FixedCost_Value: n('FixedCost_Value'), FixedCost_Percent: n('FixedCost_Percent'),
        Logistics_Value: n('Logistics_Value'), Logistics_Percent: n('Logistics_Percent'),
        Admin_Value: n('Admin_Value'),               Admin_Percent: n('Admin_Percent'),
        FinanceCosts_Value: n('FinanceCosts_Value'), FinanceCosts_Percent: n('FinanceCosts_Percent'),
        Losses_Value: n('Losses_Value'),             Losses_Percent: n('Losses_Percent'),
        Assets_Value: n('Assets_Value'),             Assets_Percent: n('Assets_Percent'),
        Others_Value: othersValue,   Others_Percent: othersPercent,
        CashIn_Value: n('CashIn_Value'),
        CashIn_No: n('CashIn_No'),
        Cash_Minus_Com_No: n('Cash_Minus_Com_No'),
        Cash_Minus_Com_Value: n('Cash_Minus_Com_Value'),
        Orders_Ceiling: n('Orders_Ceiling'),
        Ceiling_Gap: n('Ceiling_Gap'),
      };
    })
    .filter((r): r is Round => r !== null);
}

export async function GET() {
  try {
    const rounds = await fetchRounds();
    return NextResponse.json(rounds);
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
