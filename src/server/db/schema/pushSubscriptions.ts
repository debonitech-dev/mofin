import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn } from './_columns';
import { users } from './auth';

/**
 * Inscrições de Web Push (um registro por navegador/aparelho inscrito).
 *
 * `endpoint` é UNIQUE: o mesmo navegador assinando por outro usuário
 * (aparelho compartilhado / troca de conta) reatribui a linha via
 * `onConflictDoUpdate` no DAL, em vez de duplicar — o usuário anterior para
 * de receber ali. Destinatários são resolvidos na hora do envio pela
 * carteira atual do usuário (`users.wallet_id`), então um membro removido
 * para de receber sem precisar apagar estas linhas.
 */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: idColumn(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    /** Rótulo amigável derivado do user-agent (ex.: "Chrome no Android"). */
    deviceLabel: text('device_label'),
    createdAt: createdAtColumn(),
    /** Último envio aceito pelo push service — exibido na lista de dispositivos. */
    lastSuccessAt: timestamp('last_success_at', { withTimezone: true }),
  },
  (t) => [index('push_subscriptions_user_id_idx').on(t.userId)],
);
