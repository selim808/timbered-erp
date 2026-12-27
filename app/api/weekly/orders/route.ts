import { NextResponse } from 'next/server';
import { fetchOrders } from '@/lib/commerce/orders';
import type { CommerceOrder } from '@/lib/commerce/types';

export interface OrderRow {
  id: number;
  number: string;
  status: string;
  total: number;
  customer: string;
  items: number;
  /** When it was placed / completed / cancelled (matching the metric asked for), ISO. */
  at: string;
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const date    = searchParams.get('date');    // YYYY-MM-DD — single day
  const start   = searchParams.get('start');   // YYYY-MM-DD — range start (alt. to date)
  const end     = searchParams.get('end');     // YYYY-MM-DD — range end (inclusive)
  const metric  = searchParams.get('metric');  // created | completed | cancelled

  const rangeStart = date ?? start;
  const rangeEnd   = date ?? end;

  if (!rangeStart || !rangeEnd || !metric) {
    return NextResponse.json({ error: 'Missing date or metric' }, { status: 400 });
  }

  const after  = `${rangeStart}T00:00:00`;
  const before = `${rangeEnd}T23:59:59`;

  try {
    let raw: CommerceOrder[] = [];

    if (metric === 'created') {
      raw = await fetchOrders({ after, before });
      raw = raw.filter(o => ['completed', 'cancelled', 'processing'].includes(o.status));
    } else if (metric === 'completed') {
      raw = await fetchOrders({ status: 'completed', modifiedAfter: after, modifiedBefore: before });
      raw = raw.filter(o => {
        const d = o.date_completed?.slice(0, 10) ?? '';
        return d >= rangeStart && d <= rangeEnd;
      });
    } else if (metric === 'cancelled') {
      // Updated since the start, then kept by cancel time: an order cancelled in the
      // range may have been edited after it, which moves its last-modified date on.
      raw = await fetchOrders({ status: 'cancelled', modifiedAfter: after });
      raw = raw.filter(o => {
        const d = (o.date_cancelled ?? o.date_modified)?.slice(0, 10) ?? '';
        return d >= rangeStart && d <= rangeEnd;
      });
    } else {
      return NextResponse.json({ error: 'Invalid metric' }, { status: 400 });
    }

    const rows: OrderRow[] = raw.map(o => ({
      id: o.id,
      number: o.number,
      status: o.status,
      total: parseFloat(o.total) || 0,
      customer: `${o.billing.first_name} ${o.billing.last_name}`.trim(),
      items: o.line_items.reduce((s, i) => s + (i.quantity || 0), 0),
      at: (metric === 'completed' ? o.date_completed
        : metric === 'cancelled' ? (o.date_cancelled ?? o.date_modified)
        : o.date_created) ?? o.date_created,
    }));

    rows.sort((a, b) => b.total - a.total);

    return NextResponse.json(rows);
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
