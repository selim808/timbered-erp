import { NextResponse, type NextRequest } from 'next/server';
import { isOwnerRequest } from '@/lib/supabase/tables';
import { productionDo, productionRead } from '@/lib/production/db';

export const dynamic = 'force-dynamic';
const READS = ['board', 'line', 'waiting', 'products', 'parts', 'output'];
const fail = (e: unknown, status = 400) => NextResponse.json({ error: e instanceof Error ? e.message : 'Something went wrong.' }, { status });

/** GET /api/workshop?what=board  (options as JSON in `p`) */
export async function GET(req: NextRequest) {
  if (!(await isOwnerRequest())) return fail(new Error('Please sign in again.'), 401);
  const what = req.nextUrl.searchParams.get('what') ?? 'board';
  if (!READS.includes(what)) return fail(new Error('Unknown request.'));
  try {
    return NextResponse.json(await productionRead(what, JSON.parse(req.nextUrl.searchParams.get('p') || '{}')), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) { return fail(e); }
}

/** POST { who, action, p }: one change, saved whole or not at all. */
export async function POST(req: NextRequest) {
  if (!(await isOwnerRequest())) return fail(new Error('Please sign in again.'), 401);
  try {
    const { who, action, p } = await req.json();
    if (!Number.isInteger(who) || typeof action !== 'string') return fail(new Error('Choose your name first.'));
    return NextResponse.json(await productionDo(who, action, p ?? {}));
  } catch (e) { return fail(e); }
}
