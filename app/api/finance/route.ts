import { NextResponse } from 'next/server';
import { buildFinanceRounds, type FinanceRound } from '@/lib/financeRounds';

export const maxDuration = 60;

// GET: per-round finance figures (plus an "All rounds" total row) built from
// Supabase (rounds, expenses, Meta spend, cash in) and the WooCommerce +
// Shopify orders. See lib/financeRounds.ts. Kept for 5 minutes; ?fresh=1
// rebuilds now.
const CACHE_MS = 5 * 60_000;
let cache: { at: number; rounds: FinanceRound[] } | null = null;

export async function GET(req: Request) {
  const fresh = new URL(req.url).searchParams.get('fresh') === '1';
  try {
    if (fresh || !cache || Date.now() - cache.at > CACHE_MS) {
      cache = { at: Date.now(), rounds: await buildFinanceRounds() };
    }
    return NextResponse.json(cache.rounds);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
