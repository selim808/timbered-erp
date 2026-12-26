import wc from '@/lib/woocommerce/client';
import type { CommerceLineItem, CommerceOrder, CommerceStatus, OrderQuery } from './types';
import { parseKanban, WC_META } from '@/lib/phases/kanban';

interface RawWcLineItem {
  id: number; name: string; product_id: number; quantity: number;
  price: number; total: string; sku: string; image: { src: string } | null;
}
interface RawWcOrder {
  id: number; number: string; status: string;
  date_created: string; date_modified: string; date_completed: string | null;
  total: string; payment_method_title?: string; customer_note?: string;
  shipping_total?: string; discount_total?: string;
  shipping_lines?: { method_title: string }[];
  fee_lines?: { name: string; total: string }[];
  billing?: {
    email?: string;
    first_name?: string; last_name?: string; address_1?: string;
    address_2?: string; city?: string; state?: string; phone?: string;
  };
  line_items?: RawWcLineItem[];
  meta_data?: { key: string; value: unknown }[];
}

/** The store page of a Woo product: WordPress resolves ?post_type=product&p=<id> to it. */
function wooProductUrl(id: number): string | undefined {
  const base = process.env.WC_BASE_URL;
  if (!base || !id) return undefined;
  try { return `${new URL(base).origin}/?post_type=product&p=${id}`; } catch { return undefined; }
}

const KNOWN: CommerceStatus[] = ['processing', 'completed', 'cancelled', 'on-hold', 'pending'];

function mapStatus(status: string): CommerceStatus {
  return (KNOWN as string[]).includes(status) ? status as CommerceStatus : 'pending';
}

function metaOf(o: RawWcOrder, key: string): string | null {
  const m = o.meta_data?.find(x => x.key === key);
  return m && typeof m.value === 'string' ? m.value : null;
}

function normalize(o: RawWcOrder): CommerceOrder {
  return {
    source: 'wc',
    gid: null,
    id: o.id,
    number: String(o.number ?? o.id),
    status: mapStatus(o.status),
    date_created: o.date_created,
    date_modified: o.date_modified,
    date_completed: o.date_completed,
    // Woo records no cancellation timestamp; the last edit is the closest proxy.
    date_cancelled: o.status === 'cancelled' ? o.date_modified : null,
    // Set when the ERP cancelled it (timbered_cancel_reason); Woo itself keeps none.
    cancel_reason: metaOf(o, WC_META.cancelReason),
    cancel_timing: metaOf(o, WC_META.cancelTiming),
    cancel_impact: metaOf(o, WC_META.cancelImpact),
    total: o.total ?? '0',
    payment_method: o.payment_method_title ?? '',
    customer_note: o.customer_note ?? '',
    email: o.billing?.email ?? '',
    shipping_method: o.shipping_lines?.[0]?.method_title ?? '',
    shipping_total: o.shipping_total ?? '0',
    discount_total: o.discount_total ?? '0',
    fee_lines: (o.fee_lines ?? []).map(f => ({ name: f.name, total: f.total })),
    billing: {
      first_name: o.billing?.first_name ?? '',
      last_name: o.billing?.last_name ?? '',
      address_1: o.billing?.address_1 ?? '',
      address_2: o.billing?.address_2 ?? '',
      city: o.billing?.city ?? '',
      state: o.billing?.state ?? '',
      phone: o.billing?.phone ?? '',
    },
    line_items: (o.line_items ?? []).map((li): CommerceLineItem => ({
      id: li.id,
      name: li.name,
      product_id: li.product_id,
      quantity: li.quantity,
      price: Number(li.price ?? 0),
      total: li.total ?? '0',
      sku: li.sku ?? '',
      image: li.image?.src ? { src: li.image.src } : null,
      url: wooProductUrl(li.product_id),
    })),
    // Same kanban data as Shopify orders, kept in order meta (Custom Fields).
    kanban: parseKanban(metaOf(o, WC_META.phase)),
    kanban_summary: metaOf(o, WC_META.status),
    kanban_history: metaOf(o, WC_META.history),
  };
}

const LITE_FIELDS = 'id,number,status,total,date_created,date_modified,date_completed';

export async function fetchWcOrderById(id: string): Promise<CommerceOrder | null> {
  try {
    const { data } = await wc.get(`/orders/${id}`);
    return data ? normalize(data) : null;
  } catch {
    return null;
  }
}

export async function fetchWcOrders(
  { status, after, before, modifiedAfter, modifiedBefore, lite }: OrderQuery = {},
): Promise<CommerceOrder[]> {
  const params: Record<string, string | number> = { per_page: 100, status: status ?? 'any' };
  if (after) params.after = after;
  if (before) params.before = before;
  if (modifiedAfter) params.modified_after = modifiedAfter;
  if (modifiedBefore) params.modified_before = modifiedBefore;
  if (lite) params._fields = LITE_FIELDS;

  const all: RawWcOrder[] = [];
  let page = 1;
  for (;;) {
    const { data } = await wc.get('/orders', { params: { ...params, page } });
    all.push(...data);
    if (data.length < 100) break;
    page++;
  }
  return all.map(normalize);
}
