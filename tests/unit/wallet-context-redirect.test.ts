import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `requireWalletContext` (DAL `server/dal/context.ts`) é o único ponto de
 * autorização de página/Server Action (§4.5): sem sessão → /login, sessão
 * sem carteira → /onboarding. Aqui mockamos `getDb`/`next/navigation` para
 * testar isoladamente os dois caminhos fail-closed sem precisar de Next.js
 * renderizando de verdade.
 */

const redirectMock = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});

vi.mock('next/navigation', () => ({
  redirect: (url: string) => redirectMock(url),
}));

let mockDb: unknown;
vi.mock('@/server/db/client', () => ({
  getDb: () => mockDb,
}));

describe('dal/context — requireWalletContext (fail-closed)', () => {
  beforeEach(() => {
    vi.resetModules();
    redirectMock.mockClear();
  });

  it('sem sessão (resolver não registrado ou retorna null) → redirect(/login)', async () => {
    const { requireWalletContext } = await import('@/server/dal/context');
    await expect(requireWalletContext()).rejects.toThrow('NEXT_REDIRECT:/login');
    expect(redirectMock).toHaveBeenCalledWith('/login');
  });

  it('sessão sem carteira (loadWalletContextForUser retorna null) → redirect(/onboarding)', async () => {
    const { registerSessionUserResolver, requireWalletContext } = await import('@/server/dal/context');
    mockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [],
          }),
        }),
      }),
    };
    registerSessionUserResolver(async () => 'user-sem-carteira');

    await expect(requireWalletContext()).rejects.toThrow('NEXT_REDIRECT:/onboarding');
    expect(redirectMock).toHaveBeenCalledWith('/onboarding');
  });

  it('sessão com carteira → retorna o WalletContext (sem redirecionar)', async () => {
    const { registerSessionUserResolver, requireWalletContext } = await import('@/server/dal/context');
    mockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: 'user-1', walletId: 'wallet-1', role: 'owner' }],
          }),
        }),
      }),
    };
    registerSessionUserResolver(async () => 'user-1');

    const ctx = await requireWalletContext();
    expect(ctx).toMatchObject({ walletId: 'wallet-1', userId: 'user-1', role: 'owner' });
    expect(redirectMock).not.toHaveBeenCalled();
  });
});
