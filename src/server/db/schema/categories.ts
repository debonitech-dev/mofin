import { boolean, foreignKey, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAtColumn, idColumn, updatedAtColumn } from './_columns';
import { entryKind } from './enums';
import { wallets } from './wallets';

export const categories = pgTable(
  'categories',
  {
    id: idColumn(),
    walletId: uuid('wallet_id')
      .notNull()
      .references(() => wallets.id),
    name: text('name').notNull(),
    /** lower + sem acento (ver normalizeCategoryName em server/db/seed/categories.ts). */
    nameNormalized: text('name_normalized').notNull(),
    kind: entryKind('kind').notNull(),
    /** Categoria pai na MESMA carteira (FK composta). */
    parentId: uuid('parent_id'),
    color: text('color'),
    icon: text('icon'),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /** "Outros"/"A revisar" criadas no onboarding. */
    isSystem: boolean('is_system').notNull().default(false),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    unique('categories_wallet_id_id_uq').on(t.walletId, t.id),
    unique('categories_wallet_kind_name_uq').on(t.walletId, t.kind, t.nameNormalized),
    foreignKey({
      name: 'categories_parent_fk',
      columns: [t.walletId, t.parentId],
      foreignColumns: [t.walletId, t.id],
    }),
  ],
);
