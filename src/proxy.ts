import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { buildCspHeaderValue } from '@/server/security/headers';

/**
 * Proxy (ver .omc/plans/autopilot-impl.md §7.6; Next.js 16 renomeou
 * `middleware` para `proxy` — API confirmada em
 * `node_modules/next/dist/docs/app/api-reference/file-conventions/proxy.md`
 * e `node_modules/next/dist/docs/app/guides/content-security-policy.md`).
 *
 * Gera um nonce novo por requisição e injeta o Content-Security-Policy
 * (com o nonce) tanto na requisição (`x-nonce`, para Server Components
 * lerem via `headers()`) quanto na resposta.
 */
// Redirect otimista para /login quando não há cookie de sessão (§4.5) — só
// UX: a autorização real é feita no DAL (`requireWalletContext`), que também
// cobre cookie presente porém inválido/revogado.
const SESSION_COOKIES = ['__Secure-authjs.session-token', 'authjs.session-token'];
const PUBLIC_PREFIXES = ['/login', '/serwist', '/manifest', '/icon', '/apple-icon'];

function isPublicPath(pathname: string): boolean {
  if (pathname.includes('.')) return true; // arquivos estáticos (sw.js, robots.txt, ...)
  return PUBLIC_PREFIXES.some((p) => pathname.startsWith(p));
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (!isPublicPath(pathname) && !SESSION_COOKIES.some((name) => request.cookies.has(name))) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const isDev = process.env.NODE_ENV === 'development';
  const csp = buildCspHeaderValue(nonce, isDev);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  const response = NextResponse.next({
    request: { headers: requestHeaders },
  });
  response.headers.set('Content-Security-Policy', csp);

  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!api|_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
