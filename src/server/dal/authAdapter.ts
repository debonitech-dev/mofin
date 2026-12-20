import 'server-only';
import { DrizzleAdapter } from '@auth/drizzle-adapter';
import { eq, sql } from 'drizzle-orm';
import type { Adapter, AdapterAccount, VerificationToken } from 'next-auth/adapters';
import { getDb } from '@/server/db/client';
import { authAccounts, authSessions, authVerificationTokens, users } from '@/server/db/schema';
import type { Database } from './context';

/**
 * Adapter do Auth.js sobre Drizzle (§4.1) com dois endurecimentos:
 *
 * 1. `linkAccount` zera tokens OAuth (§7.1): o Google só é usado para login;
 *    `access_token`/`refresh_token`/`id_token` nunca são persistidos.
 * 2. `createVerificationToken` apaga TODOS os tokens anteriores do mesmo
 *    `identifier` antes de gravar o novo (correção do Critic): sem isso cada
 *    reenvio deixaria vários códigos válidos ao mesmo tempo, multiplicando a
 *    chance de acerto por força bruta. Um advisory lock por identifier
 *    serializa reenvios concorrentes para que no máximo 1 código sobreviva.
 */
export function createAuthAdapter(db: Database = getDb()): Adapter {
  const base = DrizzleAdapter(db, {
    usersTable: users,
    accountsTable: authAccounts,
    sessionsTable: authSessions,
    verificationTokensTable: authVerificationTokens,
  });

  return {
    ...base,

    async linkAccount(account: AdapterAccount) {
      const stripped: AdapterAccount = {
        ...account,
        access_token: undefined,
        refresh_token: undefined,
        id_token: undefined,
        expires_at: undefined,
        token_type: undefined,
        scope: undefined,
        session_state: undefined,
      };
      await base.linkAccount?.(stripped);
    },

    async createVerificationToken(token: VerificationToken) {
      return replaceVerificationToken(db, token);
    },
  };
}

/** Apaga os tokens anteriores do identifier e grava o novo, atomicamente. */
export async function replaceVerificationToken(db: Database, token: VerificationToken): Promise<VerificationToken> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`otp:${token.identifier}`}))`);
    await tx.delete(authVerificationTokens).where(eq(authVerificationTokens.identifier, token.identifier));
    const [row] = await tx.insert(authVerificationTokens).values(token).returning();
    if (!row) throw new Error('Failed to create verification token');
    return row;
  });
}
