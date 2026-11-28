// Shopify order numbers are written in the Google Sheets with a leading 4
// (order 1253 appears as 41253) to keep them apart from old WooCommerce
// numbers. Old Woo orders are 5 digits starting with 1 or 2, so a 5-digit
// number starting with 4 is always such a Shopify number. Remove this once the
// sheets are corrected.

/** "41253" → "1253"; anything else unchanged. */
export function cleanOrderNumber<T extends string | number | null>(n: T): T | string {
  if (n == null) return n;
  const s = String(n).trim();
  return /^4\d{4}$/.test(s) ? s.slice(1) : (n as T);
}

/**
 * Fixes such numbers inside text: "#41399" → "#1399". A bare leading number is
 * only fixed when it is the row's own order number ("41253 Name" with order
 * 41253), since descriptions can also start with an amount ("45000 x 1 …").
 */
export function cleanOrderNumbersInText(text: string, rawOrder = ''): string {
  let out = text.replace(/#4(\d{4})(?!\d)/g, '#$1');
  const o = rawOrder.trim();
  if (/^4\d{4}$/.test(o) && out.startsWith(o) && !/\d/.test(out.charAt(o.length))) out = o.slice(1) + out.slice(o.length);
  return out;
}
