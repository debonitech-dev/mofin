import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from '../schema';
import { categories } from '../schema';

/**
 * Categorias padrão criadas no onboarding da carteira (§4.4).
 * "Outros" e "A revisar" são `is_system` (o app depende delas).
 */
export const DEFAULT_CATEGORIES: ReadonlyArray<{
  name: string;
  kind: 'expense' | 'income';
  isSystem: boolean;
}> = [
  { name: 'Mercado', kind: 'expense', isSystem: false },
  { name: 'Restaurantes', kind: 'expense', isSystem: false },
  { name: 'Transporte', kind: 'expense', isSystem: false },
  { name: 'Moradia', kind: 'expense', isSystem: false },
  { name: 'Contas da casa', kind: 'expense', isSystem: false },
  { name: 'Saúde', kind: 'expense', isSystem: false },
  { name: 'Educação', kind: 'expense', isSystem: false },
  { name: 'Lazer', kind: 'expense', isSystem: false },
  { name: 'Assinaturas', kind: 'expense', isSystem: false },
  { name: 'Compras', kind: 'expense', isSystem: false },
  { name: 'Outros', kind: 'expense', isSystem: true },
  { name: 'A revisar', kind: 'expense', isSystem: true },
  { name: 'Salário', kind: 'income', isSystem: false },
  { name: 'Freelance', kind: 'income', isSystem: false },
  { name: 'Rendimentos', kind: 'income', isSystem: false },
  { name: 'Bônus / 13º salário', kind: 'income', isSystem: false },
  { name: 'Aluguel recebido', kind: 'income', isSystem: false },
  { name: 'Reembolso', kind: 'income', isSystem: false },
  { name: 'Presente / doação', kind: 'income', isSystem: false },
  { name: 'Vendas', kind: 'income', isSystem: false },
  { name: 'Cashback', kind: 'income', isSystem: false },
  { name: 'Outros', kind: 'income', isSystem: true },
];

/** Normalização de `categories.name_normalized`: minúsculas, sem acento, espaços colapsados. */
export function normalizeCategoryName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Insere as categorias padrão na carteira. Idempotente (ON CONFLICT DO
 * NOTHING sobre UNIQUE (wallet_id, kind, name_normalized)). Aceita tanto o
 * `db` quanto um `tx` de transação, para o onboarding rodar tudo atomicamente.
 */
export async function seedDefaultCategories(
  db: PgDatabase<PgQueryResultHKT, typeof schema>,
  walletId: string,
): Promise<void> {
  await db
    .insert(categories)
    .values(
      DEFAULT_CATEGORIES.map((c) => ({
        walletId,
        name: c.name,
        nameNormalized: normalizeCategoryName(c.name),
        kind: c.kind,
        isSystem: c.isSystem,
      })),
    )
    .onConflictDoNothing({ target: [categories.walletId, categories.kind, categories.nameNormalized] });
}
