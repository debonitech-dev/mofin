import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';

/**
 * Regressão para o achado C1 da revisão de segurança (T4.1): o handler POST
 * do catch-all do Auth.js repassava `/api/auth/callback/email-otp` direto
 * para `handlers.POST` sem aplicar `limitOtpVerify` — como @auth/core lê
 * `query.token`/`query.email` de `url.searchParams` em qualquer método, um
 * POST com os mesmos parâmetros da URL verificava o código sem rate limit
 * (força bruta de 10^6 códigos). O fluxo real só navega via GET para este
 * callback (`actions/auth.ts`), então POST é agora sempre 405 aqui.
 *
 * `@/server/auth` é mockado porque importar o `next-auth` real sob o
 * resolvedor de módulos do Vitest quebra em `next-auth/lib/env.js`
 * (`import ... from "next/server"` sem a extensão que o `exports` do
 * pacote `next` exige — um `@ts-expect-error` já reconhecido no próprio
 * next-auth, que só não aparece sob o bundler do Next). O handler sob
 * teste decide pelo método/caminho ANTES de chamar `handlers.*`, então o
 * mock só precisa provar que esse caminho real nunca é alcançado.
 */
vi.mock('@/server/auth', () => ({
  OTP_PROVIDER_ID: 'email-otp',
  handlers: {
    GET: vi.fn(() => {
      throw new Error('handlers.GET não deveria ser chamado neste teste');
    }),
    POST: vi.fn(() => {
      throw new Error('handlers.POST não deveria ser chamado neste teste');
    }),
  },
}));

const route = await import('@/app/api/auth/[...nextauth]/route');

const BASE = 'http://localhost';

describe('rota do Auth.js — callback do OTP', () => {
  it('POST em /api/auth/callback/email-otp é sempre 405, mesmo com token/email válidos na query', async () => {
    const url = `${BASE}/api/auth/callback/email-otp?token=123456&email=dono%40example.test`;
    const res = await route.POST(new NextRequest(url, { method: 'POST' }));
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET');
  });

  it('POST em /api/auth/signin/email-otp continua 404', async () => {
    const res = await route.POST(new NextRequest(`${BASE}/api/auth/signin/email-otp`, { method: 'POST' }));
    expect(res.status).toBe(404);
  });

  it('GET em /api/auth/signin/email-otp continua 404 (envio só pela Server Action)', async () => {
    const res = await route.GET(new NextRequest(`${BASE}/api/auth/signin/email-otp`, { method: 'GET' }));
    expect(res.status).toBe(404);
  });
});
