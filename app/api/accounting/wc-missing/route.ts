import { NextResponse } from 'next/server';
import { fetchOrders } from '@/lib/commerce/orders';
import { readAll } from '@/lib/accountingDb';

export const maxDuration = 60;

export interface WcMissingRow {
  number: string;
  /** YYYY-MM-DD the order was completed (store's local date). */
  completed: string;
  total: number;
  customer: string;
  paymentMethod: string;
}

// GET (read-only): completed WooCommerce orders with no cash-in row at all in
// finance.cash_in (matched on order number). Writes nothing.
export async function GET() {
  try {
    const [orders, cash] = await Promise.all([
      fetchOrders({ status: 'completed' }),
      readAll('cash_in', 'order_no', 'source_row'),
    ]);
    const paid = new Set(cash.map(r => String(r.order_no ?? '').trim()).filter(Boolean));
    const rows: WcMissingRow[] = orders
      .filter(o => o.source === 'wc' && !paid.has(String(o.number)))
      .map(o => ({
        number: String(o.number),
        completed: (o.date_completed ?? o.date_modified ?? '').slice(0, 10),
        total: parseFloat(o.total) || 0,
        customer: `${o.billing.first_name} ${o.billing.last_name}`.trim(),
        paymentMethod: o.payment_method ?? '',
      }))
      .sort((a, b) => a.completed.localeCompare(b.completed) || a.number.localeCompare(b.number));
    const wcCompleted = orders.filter(o => o.source === 'wc').length;
    return NextResponse.json({
      wcCompleted,
      missing: rows.length,
      missingTotal: Math.round(rows.reduce((t, r) => t + r.total, 0)),
      rows,
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
