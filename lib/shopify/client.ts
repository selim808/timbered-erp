const SHOP = process.env.SHOPIFY_SHOP;
const API_VERSION = process.env.SHOPIFY_API_VERSION ?? '2026-07';

interface CachedToken { value: string; expiresAt: number }
let cached: CachedToken | null = null;

async function getToken(): Promise<string> {
  if (cached && Date.now() < cached.expiresAt - 300_000) return cached.value;

  const res = await fetch(`https://${SHOP}.myshopify.com/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: process.env.SHOPIFY_CLIENT_ID ?? '',
      client_secret: process.env.SHOPIFY_CLIENT_SECRET ?? '',
    }),
  });

  if (!res.ok) {
    throw new Error(`Shopify token request failed (${res.status}): ${await res.text()}`);
  }

  const body = await res.json() as { access_token: string; expires_in: number };
  cached = { value: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 };
  return cached.value;
}

// Total time one call may spend waiting out throttling; API routes run for up to 60s.
const THROTTLE_WAIT_BUDGET_MS = 40_000;

interface CostInfo {
  requestedQueryCost?: number;
  throttleStatus?: { currentlyAvailable: number; restoreRate: number };
}

/**
 * How long Shopify's cost bucket needs to refill enough for this query, plus a
 * little random spread so parallel dashboard calls don't all retry at once.
 * Falls back to a growing wait when Shopify sends no cost details.
 */
function throttleWaitMs(cost: CostInfo | undefined, attempt: number): number {
  const t = cost?.throttleStatus;
  const need = cost?.requestedQueryCost;
  const base = t && need && t.restoreRate > 0
    ? Math.max(0, (need - t.currentlyAvailable) / t.restoreRate) * 1000 + 250
    : 1000 * (attempt + 1);
  return Math.min(base, 10_000) + Math.random() * 750;
}

/** Admin GraphQL call. On Shopify's THROTTLED error it waits for the cost bucket to refill, then retries. */
export async function shopifyGql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const url = `https://${SHOP}.myshopify.com/admin/api/${API_VERSION}/graphql.json`;
  let waited = 0;

  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Access-Token': await getToken(),
      },
      body: JSON.stringify({ query, variables }),
    });

    // A rotated or rescoped app invalidates the cached grant; drop it and retry once.
    if (res.status === 401 || res.status === 403) {
      cached = null;
      if (attempt === 0) continue;
      throw new Error(`Shopify auth failed (${res.status}): ${await res.text()}`);
    }
    if (!res.ok) throw new Error(`Shopify HTTP ${res.status}: ${await res.text()}`);

    const body = await res.json() as {
      data?: T;
      errors?: { message: string; extensions?: { code?: string } }[];
      extensions?: { cost?: CostInfo };
    };

    if (body.errors?.length) {
      if (body.errors.some(e => e.extensions?.code === 'THROTTLED')) {
        const wait = throttleWaitMs(body.extensions?.cost, attempt);
        if (waited + wait > THROTTLE_WAIT_BUDGET_MS) {
          throw new Error(`Shopify is busy (throttled for ${Math.round(waited / 1000)}s), please try again in a minute`);
        }
        waited += wait;
        await new Promise(r => setTimeout(r, wait));
        continue;
      }
      throw new Error(`Shopify GraphQL: ${JSON.stringify(body.errors)}`);
    }
    return body.data as T;
  }
}
