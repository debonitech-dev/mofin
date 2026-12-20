import { connection, type NextRequest } from 'next/server';
import { tryNormalizeEmail } from '@/server/auth/allowlist';
import { isTestMailboxEnabled, readTestMailbox } from '@/server/auth/otp-mailer';

/**
 * SOMENTE dev/E2E: lê o último código OTP da mailbox em memória
 * (`AUTH_TEST_MAILBOX=1`). Responde 404 sempre que a mailbox está desativada
 * — e `isTestMailboxEnabled()` é falso em qualquer deploy da Vercel
 * (`VERCEL_ENV=production` inclusive), então esta rota não existe em produção.
 */
export async function GET(request: NextRequest): Promise<Response> {
  // Sempre em tempo de requisição (nunca pré-renderizado no build).
  await connection();
  if (!isTestMailboxEnabled()) return new Response('Not found', { status: 404 });

  const email = tryNormalizeEmail(request.nextUrl.searchParams.get('email'));
  const entry = email ? readTestMailbox(email) : null;
  if (!entry) return new Response('Not found', { status: 404 });

  return Response.json({ code: entry.code, sentAt: entry.sentAt }, { headers: { 'Cache-Control': 'no-store' } });
}
