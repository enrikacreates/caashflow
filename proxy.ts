import { getSessionCookie } from 'better-auth/cookies'
import { NextResponse, type NextRequest } from 'next/server'

/**
 * A fast gate in front of every page: no session cookie, off to login. This only checks
 * that the cookie is there; pages and server actions still verify the session for real
 * (getAuthUser / getUserTeamId) before touching any data.
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  const isPublic =
    pathname === '/login' ||
    pathname.startsWith('/auth/') ||
    pathname.startsWith('/api/auth/') ||
    pathname.startsWith('/join/') ||
    pathname.startsWith('/request/') ||
    pathname.startsWith('/api/connect/') // connected apps: their own key, checked in each route

  const signedIn = !!getSessionCookie(request)

  if (!isPublic && !signedIn) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    url.search = ''
    return NextResponse.redirect(url)
  }
  if (signedIn && pathname === '/login' && !request.nextUrl.searchParams.get('invite')) {
    const url = request.nextUrl.clone()
    url.pathname = '/'
    url.search = ''
    return NextResponse.redirect(url)
  }
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)'],
}
