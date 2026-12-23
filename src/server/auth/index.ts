import 'server-only';
import NextAuth from 'next-auth';
import { cookies } from 'next/headers';
import {
  ACTIVE_WALLET_COOKIE,
  registerActiveWalletResolver,
  registerSessionUserResolver,
} from '@/server/dal/context';
import { buildAuthConfig } from './config';

/**
 * Ponto único do Auth.js (§4). Importar este módulo também registra o
 * resolver de sessão usado por `requireWalletContext()` — enquanto ninguém o
 * importar, o DAL fica fail-closed (redireciona a /login).
 *
 * Quem chama `requireWalletContext()` fora da árvore `(app)` (cujo layout já
 * importa este módulo) deve fazer `import '@/server/auth'`.
 */
// Config nova a cada chamada: o next-auth muta o objeto (setEnvDefaults).
export const { handlers, auth, signIn, signOut } = NextAuth(() => buildAuthConfig());

registerSessionUserResolver(async () => {
  const session = await auth();
  return session?.user?.id ?? null;
});

// Carteira ativa da UI (por dispositivo). Valor não confiável: o DAL só o
// aceita se o usuário for membro dela; caso contrário cai na carteira home.
registerActiveWalletResolver(async () => (await cookies()).get(ACTIVE_WALLET_COOKIE)?.value ?? null);

export { OTP_EMAIL_COOKIE, OTP_PROVIDER_ID } from './config';
