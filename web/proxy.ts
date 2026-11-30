import { NextRequest, NextResponse } from 'next/server';
/** Addresses that moved for good, by their path after the language prefix.
 * Each answers one permanent redirect to its new address, query kept. */
const MOVED: ReadonlyMap<string, string> = new Map([['/search', '/watches'], ['/messages/photos', '/messages']]);
/** The old Dashboard, with anything under it, has no page: the bare address sends each person to their own landing. */
const movedTo = (path: string) => MOVED.get(path) ?? (/^\/dashboard(?:\/|$)/.test(path) ? '' : undefined);
const savedLocale = (request: NextRequest) => (request.cookies.get('bt-locale')?.value === 'ar' ? 'ar' : 'en');
export function proxy(request: NextRequest) {
  // Classify the public URL, not a mutable/normalized NextURL from routing.
  const publicUrl = new URL(request.url);
  const path = publicUrl.pathname;
  const match = /^\/(en|ar)(?=\/|$)/.exec(path);
  const moved = movedTo(match ? path.slice(match[0].length) : path);
  if (moved !== undefined) {
    const locale = match ? match[1] : savedLocale(request);
    const destination = new URL(publicUrl);
    destination.pathname = `/${locale}${moved}`;
    const response = NextResponse.redirect(destination, 308);
    // Without a language prefix the destination follows the saved language, so no cache may keep it.
    if (!match) response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }
  if (!match) {
    const locale = savedLocale(request);
    const destination = new URL(publicUrl);
    destination.pathname = `/${locale}${path === '/' ? '' : path}`;
    return NextResponse.redirect(destination);
  }
  const locale = match[1];
  const internalPath = path.slice(match[0].length) || '/';
  const headers = new Headers(request.headers);
  headers.set('x-bt-locale', locale);
  headers.set('x-bt-path', internalPath);
  // Forward the same nonce into rendering and the response policy.
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  headers.set('x-nonce', nonce);
  const dev = process.env.NODE_ENV !== 'production';
  const csp = `default-src 'self'; script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'${dev ? ' ws: http:' : ''}; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`;
  headers.set('Content-Security-Policy', csp);
  const destination = new URL(publicUrl);
  destination.pathname = internalPath;
  const response = NextResponse.rewrite(destination, { status: 200, request: { headers } });
  response.headers.set('Content-Security-Policy', csp);
  return response;
}
export const config = { matcher: ['/((?!api|_next|icons|watch3d|sw.js|push-events.js|favicon.ico).*)'] };
