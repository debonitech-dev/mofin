import { char, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { createdAtColumn, idColumn } from './_columns';
import { users } from './auth';
import { wallets } from './wallets';

/**
 * Chaves do assistente de WhatsApp (1 assistente por pessoa — §7.4).
 *
 * `user_id → users` é FK SIMPLES (não composta): users.wallet_id é anulável
 * (membro removido zera wallet_id sem apagar o usuário) e uma FK composta
 * bloquearia essa remoção. O isolamento por carteira desta coluna é garantido
 * no DAL — ressalva aceita pelo Critic (§2.2).
 */
export const apiKeys = pgTable(
  'api_keys',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    /** Autor padrão dos lançamentos criados com esta chave. */
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    name: text('name').notNull(),
    /** Parte exibível, ex. "fin_live_ab12". */
    prefix: varchar('prefix', { length: 16 }).notNull(),
    /** HMAC-SHA256(API_KEY_PEPPER, chave) em hex — a chave em claro nunca é persistida. */
    keyHash: char('key_hash', { length: 64 }).notNull().unique(),
    scopes: text('scopes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAtColumn(),
  },
  (t) => [
    // Necessária para as FKs compostas que apontam para api_keys.
    unique('api_keys_wallet_id_id_uq').on(t.walletId, t.id),
  ],
);
