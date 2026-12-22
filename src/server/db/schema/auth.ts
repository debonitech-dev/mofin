import { boolean, integer, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AdapterAccountType } from 'next-auth/adapters';
import { createdAtColumn } from './_columns';
import { userRole } from './enums';
import { wallets } from './wallets';

// §2.1 — Tabelas do Auth.js com nomes customizados (evita colisão com
// "contas" financeiras). Os nomes das PROPRIEDADES TS seguem o formato que o
// @auth/drizzle-adapter espera (emailVerified, providerAccountId, ...); os
// nomes das colunas no banco seguem snake_case.

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name'),
  /** Sempre lowercase (normalizado na escrita pelo fluxo de auth). */
  email: text('email').notNull().unique(),
  emailVerified: timestamp('email_verified', { withTimezone: true, mode: 'date' }),
  image: text('image'),
  /**
   * Carteira do usuário. Anulável: sem carteira o usuário só acessa
   * /onboarding; remover um membro zera este campo sem apagar o usuário.
   */
  walletId: uuid('wallet_id').references(() => wallets.id),
  role: userRole('role').notNull().default('member'),
  /**
   * Interruptor único "Receber notificações" (Web Push). Preferência do
   * servidor, independente de o aparelho estar inscrito.
   */
  pushEnabled: boolean('push_enabled').notNull().default(true),
  createdAt: createdAtColumn(),
});

/**
 * Contas OAuth. As colunas de token existem porque o adapter as exige, mas
 * devem ficar SEMPRE nulas (§7.1: o wrapper de linkAccount zera os tokens).
 */
export const authAccounts = pgTable(
  'auth_accounts',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').$type<AdapterAccountType>().notNull(),
    provider: text('provider').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
    refresh_token: text('refresh_token'),
    access_token: text('access_token'),
    expires_at: integer('expires_at'),
    token_type: text('token_type'),
    scope: text('scope'),
    id_token: text('id_token'),
    session_state: text('session_state'),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerAccountId] })],
);

export const authSessions = pgTable('auth_sessions', {
  sessionToken: text('session_token').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expires: timestamp('expires', { withTimezone: true, mode: 'date' }).notNull(),
});

export const authVerificationTokens = pgTable(
  'auth_verification_tokens',
  {
    /** E-mail normalizado. */
    identifier: text('identifier').notNull(),
    /** Auth.js grava o hash SHA-256 de token+secret, nunca o código em claro. */
    token: text('token').notNull(),
    expires: timestamp('expires', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);
