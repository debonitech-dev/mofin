import { index, pgTable, smallint, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { users } from './auth';
import { pluggyConnectionStatus } from './enums';
import { wallets } from './wallets';

/**
 * Open Finance via Pluggy Passport (spec `.omc/specs/spec-openfinance-pluggy.md`).
 *
 * `pluggy_connections`: um "item" da Pluggy (login do usuário numa
 * instituição) vinculado à carteira. Um item pode alimentar várias contas
 * (`financial_accounts.pluggy_item_id`).
 */
export const pluggyConnections = pgTable(
  'pluggy_connections',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    /** Dono da credencial Passport usada nesta conexão. */
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    itemId: text('item_id').notNull(),
    institutionName: text('institution_name'),
    status: pluggyConnectionStatus('status').notNull().default('active'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    // Alvo de FKs compostas (wallet_id, connection_id).
    unique('pluggy_connections_wallet_id_id_uq').on(t.walletId, t.id),
    unique('pluggy_connections_wallet_item_uq').on(t.walletId, t.itemId),
    index('pluggy_connections_user_status_idx').on(t.userId, t.status),
  ],
);

/**
 * Credencial Pluggy Passport do próprio usuário (client_id/client_secret),
 * criptografada com AES-256-GCM (`server/security/pluggyCrypto.ts`, chave em
 * `PLUGGY_CRED_KEY`). NUNCA retornada em resposta de API/Server Action — só
 * descriptografada no momento da chamada à Pluggy.
 */
export const pluggyCredentials = pgTable('pluggy_credentials', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  clientIdEnc: text('client_id_enc').notNull(),
  clientSecretEnc: text('client_secret_enc').notNull(),
  /** Versão da chave usada (rotação futura de `PLUGGY_CRED_KEY`). */
  keyVersion: smallint('key_version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
