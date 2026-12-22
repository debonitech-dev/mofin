import { pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn } from './_columns';
import { users } from './auth';
import { wallets } from './wallets';

/**
 * Telefones de WhatsApp → membro da carteira. Permite que o assistente
 * (integração "Muse") descubra quem mandou a mensagem e envie o
 * `author_user_id` correto, em vez de o lançamento cair sempre no dono da
 * chave de API.
 *
 * `phone_number` é sempre E.164 (ex. "+5511999998888"), normalizado no DAL.
 * O mesmo número pode existir em carteiras diferentes, mas nunca duplicado
 * dentro da mesma carteira.
 *
 * `user_id → users` é FK SIMPLES (mesma ressalva de `api_keys`): membro
 * removido zera users.wallet_id sem apagar o usuário; o DAL só resolve
 * contatos cujo usuário ainda é membro da carteira.
 */
export const walletPhoneContacts = pgTable(
  'wallet_phone_contacts',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    phoneNumber: text('phone_number').notNull(),
    createdAt: createdAtColumn(),
  },
  (t) => [unique('wallet_phone_contacts_wallet_phone_uq').on(t.walletId, t.phoneNumber)],
);
