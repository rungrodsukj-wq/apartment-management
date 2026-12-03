// proxy.ts
import { NextRequest, NextResponse } from 'next/server';

export default async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;

  // Static and public asset paths to bypass completely
  if (
    path.startsWith('/_next') ||
    path.startsWith('/api') ||
    path.includes('.')
  ) {
    return NextResponse.next();
  }

  // Note: Auth sessions are stored in per-tab window.sessionStorage (see src/lib/supabase.ts)
  // to allow independent Production/Demo mode switching per tab, so Supabase auth cookies
  // are not available here. Route protection and role checks are enforced in ClientLayoutWrapper
  // and Supabase RLS policies.
  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico|.*\\.png$).*)'],
};
