import { NextResponse, type NextRequest } from 'next/server';
import { OWNER_COOKIE, createOwnerToken, ownerCookieOptions, readOwnerToken, shouldRenew } from '@/lib/ownerSession';

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname.startsWith('/owner')) {
    const session = await readOwnerToken(request.cookies.get(OWNER_COOKIE)?.value);
    if (!session) {
      return NextResponse.redirect(new URL('/login', request.url));
    }
    // A remembered device stays logged in while it is used.
    if (shouldRenew(session)) {
      const res = NextResponse.next();
      res.cookies.set(OWNER_COOKIE, await createOwnerToken(true), ownerCookieOptions(true));
      return res;
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
};
