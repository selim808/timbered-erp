import { shopifyGql } from './client';
import type { CommerceLineItem, CommerceOrder, CommerceStatus, OrderQuery } from '@/lib/commerce/types';
import { parseKanban } from '@/lib/phases/kanban';

// Page size is bounded by the 1000-point query cost ceiling, which line items
// dominate; without them a page can be far larger.
const ORDERS_PAGE = 15;
const ORDERS_PAGE_LITE = 100;
const LINE_ITEMS = 50;

const LINE_ITEMS_FRAGMENT = `
      lineItems(first: $li) {
        nodes {
          id title quantity currentQuantity sku
          variant { id }
          product {
            id handle
            featuredImage { url }
            metafield(namespace: "timbered", key: "product_id") { value }
          }
          image { url }
          discountedUnitPriceSet { shopMoney { amount } }
          originalUnitPriceSet { shopMoney { amount } }
        }
      }`;

function ordersQuery(lite: boolean): string {
  // $li must not be declared when the line-items selection is omitted —
  // Shopify rejects a query that declares a variable it never uses.
  return `
query Orders($first: Int!, ${lite ? '' : '$li: Int!, '}$cursor: String, $q: String) {
  orders(first: $first, after: $cursor, query: $q, sortKey: CREATED_AT, reverse: true) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt updatedAt cancelledAt cancelReason closed closedAt note email phone
      displayFulfillmentStatus
      fulfillments(first: 1) { createdAt }
      cancellation { staffNote }
      paymentGatewayNames
      currentTotalPriceSet { shopMoney { amount } }
      currentShippingPriceSet { shopMoney { amount } }
      currentTotalDiscountsSet { shopMoney { amount } }
      totalPriceSet { shopMoney { amount } }
      totalShippingPriceSet { shopMoney { amount } }
      totalDiscountsSet { shopMoney { amount } }
      shippingLine { title }
      customer { firstName lastName phone }
      billingAddress { firstName lastName phone }
      shippingAddress { firstName lastName name phone address1 address2 city province }
      kanban: metafield(namespace: "timbered", key: "kanban_phase") { value compareDigest }
      cancelReasonMf: metafield(namespace: "timbered", key: "cancel_reason") { value }
      cancelTimingMf: metafield(namespace: "timbered", key: "cancel_timing") { value }
      cancelImpactMf: metafield(namespace: "timbered", key: "cancel_impact") { value }
      kanbanSummary: metafield(namespace: "timbered", key: "kanban_status") { value }
      kanbanHistory: metafield(namespace: "timbered", key: "kanban_timeline") { value }${lite ? '' : LINE_ITEMS_FRAGMENT}
    }
  }
}`;
}

interface RawMoney { shopMoney: { amount: string } }
interface RawLineItem {
  id: string;
  title: string;
  quantity: number;
  /** Quantity after order edits: 0 once the item was removed or swapped for another. */
  currentQuantity: number;
  sku: string | null;
  variant: { id: string } | null;
  product: {
    id: string;
    handle: string | null;
    featuredImage: { url: string } | null;
    metafield: { value: string } | null;
  } | null;
  image: { url: string } | null;
  discountedUnitPriceSet: RawMoney | null;
  originalUnitPriceSet: RawMoney | null;
}
interface RawAddress {
  firstName?: string | null; lastName?: string | null; name?: string | null;
  phone?: string | null; address1?: string | null; address2?: string | null;
  city?: string | null; province?: string | null;
}
interface RawOrder {
  id: string; name: string; createdAt: string; updatedAt: string;
  cancelledAt: string | null; cancelReason: string | null;
  cancellation: { staffNote: string | null } | null;
  closed: boolean; closedAt: string | null;
  displayFulfillmentStatus: string | null;
  fulfillments: { createdAt: string }[] | null;
  note: string | null; email: string | null; phone: string | null;
  paymentGatewayNames: string[];
  currentTotalPriceSet: RawMoney;
  currentShippingPriceSet: RawMoney | null;
  currentTotalDiscountsSet: RawMoney | null;
  // Before returns/refunds. Cancelling refunds everything, so a cancelled
  // order's "current" figures are all 0; these keep what it was worth.
  totalPriceSet: RawMoney | null;
  totalShippingPriceSet: RawMoney | null;
  totalDiscountsSet: RawMoney | null;
  shippingLine: { title: string | null } | null;
  customer: { firstName: string | null; lastName: string | null; phone: string | null } | null;
  billingAddress: RawAddress | null;
  shippingAddress: RawAddress | null;
  kanban: { value: string; compareDigest: string } | null;
  cancelReasonMf: { value: string } | null;
  cancelTimingMf: { value: string } | null;
  cancelImpactMf: { value: string } | null;
  kanbanSummary: { value: string } | null;
  kanbanHistory: { value: string } | null;
  lineItems?: { nodes: RawLineItem[] };
}

/** Trailing digits of a Shopify gid, e.g. gid://shopify/Product/123 -> 123. */
function gidNumber(gid: string | null | undefined): number {
  if (!gid) return 0;
  return Number(gid.split('/').pop()) || 0;
}

/** Shopify's cancellation buckets, as the ERP shows them. */
const CANCEL_REASONS: Record<string, string> = {
  CUSTOMER: 'Customer', DECLINED: 'Declined', FRAUD: 'Fraud',
  INVENTORY: 'Inventory', STAFF: 'Staff error', OTHER: 'Other',
};

/** The staff note is the specific reason; the enum is the bucket it fell into. */
function cancelReasonOf(o: RawOrder): string | null {
  if (!o.cancelledAt) return null;
  const note  = (o.cancellation?.staffNote ?? '').trim();
  const label = o.cancelReason ? (CANCEL_REASONS[o.cancelReason] ?? o.cancelReason) : '';
  if (note && label) return `${label} — ${note}`;
  return note || label || null;
}

function statusFilter(status: CommerceStatus | undefined): string | null {
  switch (status) {
    // A fulfilled order is done as far as the ERP is concerned, whether or not
    // it was archived afterwards. "closed" is Shopify's archive flag — the
    // other way an order reaches the Woo "completed" equivalent.
    case 'completed':  return '(status:closed OR fulfillment_status:fulfilled) AND -status:cancelled';
    case 'processing': return 'status:open AND -fulfillment_status:fulfilled';
    case 'cancelled':  return 'status:cancelled';
    case 'on-hold':
    case 'pending':    return 'financial_status:pending';
    default:           return null;
  }
}

function buildQuery({ status, after, before, modifiedAfter, modifiedBefore }: OrderQuery): string | null {
  const parts: string[] = [];
  const st = statusFilter(status);
  if (st) parts.push(st);
  if (after) parts.push(`created_at:>='${new Date(after).toISOString()}'`);
  if (before) parts.push(`created_at:<='${new Date(before).toISOString()}'`);
  if (modifiedAfter) parts.push(`updated_at:>='${new Date(modifiedAfter).toISOString()}'`);
  if (modifiedBefore) parts.push(`updated_at:<='${new Date(modifiedBefore).toISOString()}'`);
  return parts.length ? parts.join(' AND ') : null;
}

function fullName(o: RawOrder): string {
  const join = (a?: string | null, b?: string | null) => [a, b].filter(Boolean).join(' ').trim();
  const name =
    join(o.customer?.firstName, o.customer?.lastName) ||
    join(o.billingAddress?.firstName, o.billingAddress?.lastName) ||
    join(o.shippingAddress?.firstName, o.shippingAddress?.lastName) ||
    (o.shippingAddress?.name ?? '').trim();
  // Orders imported without customer records come back nameless; the email's
  // local part at least keeps the column usable.
  if (name) return name;
  return o.email ? String(o.email).split('@')[0].split('+')[0] : '';
}

function mapLineItem(li: RawLineItem, idx: number, cancelled: boolean): CommerceLineItem {
  // Cancelling sets every item's current quantity to 0, so a cancelled order
  // keeps what was ordered; otherwise use the quantity after order edits.
  const qty = cancelled ? li.quantity : li.currentQuantity;
  const price = Number((li.discountedUnitPriceSet ?? li.originalUnitPriceSet)?.shopMoney.amount ?? 0);

  // Migrated products keep their WooCommerce id in a metafield. Preferring it
  // keeps stockcount, BOM and item_phase — all keyed on Woo product ids —
  // working for Shopify orders without a data migration.
  const wooId = Number(li.product?.metafield?.value) || 0;

  return {
    // Stable per line item, so item_phase rows survive edits to the order.
    id: gidNumber(li.id) || idx + 1,
    name: li.title,
    product_id: wooId || gidNumber(li.product?.id),
    shopify_product_id: gidNumber(li.product?.id) || undefined,
    quantity: qty,
    price,
    total: String(price * qty),
    sku: li.sku ?? '',
    // The myshopify address forwards to the store's own domain.
    url: li.product?.handle && process.env.SHOPIFY_SHOP
      ? `https://${process.env.SHOPIFY_SHOP}.myshopify.com/products/${li.product.handle}`
      : undefined,
    image: li.image?.url
      ? { src: li.image.url }
      : li.product?.featuredImage?.url
        ? { src: li.product.featuredImage.url }
        : null,
  };
}

/** A fulfilled order counts as completed everywhere, archived or not. */
function isFulfilled(o: RawOrder): boolean {
  return o.displayFulfillmentStatus === 'FULFILLED';
}

/** When the order became completed: the fulfilment, else the archive. */
function completedAt(o: RawOrder): string | null {
  const fulfilledAt = isFulfilled(o) ? (o.fulfillments?.[0]?.createdAt ?? null) : null;
  return fulfilledAt ?? o.closedAt;
}

function normalize(o: RawOrder): CommerceOrder {
  const ship = o.shippingAddress ?? {};
  const cancelled = Boolean(o.cancelledAt);
  const money = (current: RawMoney | null, beforeRefunds: RawMoney | null) =>
    String((cancelled ? beforeRefunds ?? current : current)?.shopMoney.amount ?? '0');
  const name = fullName(o);
  const [first, ...rest] = name.split(' ');

  return {
    source: 'shopify',
    gid: o.id,
    id: Number(String(o.name).replace('#', '')) || 0,
    number: String(o.name).replace('#', ''),
    status: cancelled ? 'cancelled' : (isFulfilled(o) || o.closed) ? 'completed' : 'processing',
    date_created: o.createdAt,
    date_modified: o.updatedAt,
    date_completed: completedAt(o),
    date_cancelled: o.cancelledAt,
    // The ERP's own reason (timbered.cancel_reason) wins over Shopify's bucket + note.
    cancel_reason: o.cancelledAt ? (o.cancelReasonMf?.value || cancelReasonOf(o)) : null,
    cancel_timing: o.cancelledAt ? (o.cancelTimingMf?.value ?? null) : null,
    cancel_impact: o.cancelledAt ? (o.cancelImpactMf?.value ?? null) : null,
    total: money(o.currentTotalPriceSet, o.totalPriceSet),
    payment_method: (o.paymentGatewayNames ?? []).join(', '),
    customer_note: o.note ?? '',
    email: o.email ?? '',
    shipping_method: o.shippingLine?.title ?? '',
    shipping_total: money(o.currentShippingPriceSet, o.totalShippingPriceSet),
    discount_total: money(o.currentTotalDiscountsSet, o.totalDiscountsSet),
    // Shopify models custom charges as line items, not separate fee lines.
    fee_lines: [],
    billing: {
      first_name: first ?? '',
      last_name: rest.join(' '),
      address_1: ship.address1 ?? '',
      address_2: ship.address2 ?? '',
      city: ship.city ?? '',
      // Shopify returns province names ("Cairo"), not Woo's numeric codes.
      state: ship.province ?? '',
      phone: o.billingAddress?.phone ?? o.customer?.phone ?? ship.phone ?? o.phone ?? '',
    },
    // Items removed or replaced in an order edit stay on the order with a
    // current quantity of 0; they're no longer part of it, so drop them.
    // (Filter after mapping so the index fallback ids stay stable.)
    line_items: (o.lineItems?.nodes ?? [])
      .map((li, idx) => mapLineItem(li, idx, cancelled))
      .filter(li => li.quantity > 0),
    kanban: parseKanban(o.kanban?.value),
    kanban_digest: o.kanban?.compareDigest ?? null,
    kanban_summary: o.kanbanSummary?.value ?? null,
    kanban_history: o.kanbanHistory?.value ?? null,
  };
}

export async function fetchShopifyOrderByName(name: string): Promise<CommerceOrder | null> {
  const data = await shopifyGql<{ orders: { nodes: RawOrder[] } }>(
    ordersQuery(false),
    { first: 1, li: LINE_ITEMS, cursor: null, q: `name:${String(name).replace('#', '')}` },
  );
  const node = data.orders.nodes[0];
  return node ? normalize(node) : null;
}

export async function fetchShopifyOrders(query: OrderQuery = {}): Promise<CommerceOrder[]> {
  const q = buildQuery(query);
  const lite = query.lite === true;
  const gql = ordersQuery(lite);
  const first = lite ? ORDERS_PAGE_LITE : ORDERS_PAGE;
  const out: CommerceOrder[] = [];
  let cursor: string | null = null;

  for (;;) {
    const data: { orders: { pageInfo: { hasNextPage: boolean; endCursor: string }; nodes: RawOrder[] } } =
      await shopifyGql(gql, { first, cursor, q, ...(lite ? {} : { li: LINE_ITEMS }) });

    out.push(...data.orders.nodes.map(normalize));
    if (!data.orders.pageInfo.hasNextPage) break;
    cursor = data.orders.pageInfo.endCursor;
  }
  return out;
}
