import { timestamp, uuid } from 'drizzle-orm/pg-core';

// Colunas padrão (convenções da §2): PK uuid + created_at/updated_at timestamptz.

export const idColumn = () => uuid('id').primaryKey().defaultRandom();

export const createdAtColumn = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const updatedAtColumn = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
