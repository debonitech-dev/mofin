#!/usr/bin/env node
/**
 * Backfill das novas categorias de receita (Bônus/13º, Aluguel recebido,
 * Reembolso, Presente/doação, Vendas, Cashback) para carteiras já existentes.
 *
 * `seedDefaultCategories()` só roda no onboarding de uma carteira nova — esta
 * carteiras criadas antes desta mudança não ganham as categorias novas
 * automaticamente. Este script insere apenas o que falta, por carteira,
 * usando o mesmo UNIQUE (wallet_id, kind, name_normalized) do schema
 * (ON CONFLICT DO NOTHING), então é seguro rodar mais de uma vez.
 *
 * Uso: node scripts/backfill-income-categories.mjs
 */

import { Pool } from '@neondatabase/serverless';

const NEW_INCOME_CATEGORIES = [
  'Bônus / 13º salário',
  'Aluguel recebido',
  'Reembolso',
  'Presente / doação',
  'Vendas',
  'Cashback',
];

function normalizeCategoryName(name) {
  return name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error('DATABASE_URL não definida.');
    process.exit(1);
  }
  const pool = new Pool({ connectionString });

  const { rows: wallets } = await pool.query('SELECT id FROM wallets');
  console.log(`Carteiras encontradas: ${wallets.length}`);

  let inserted = 0;
  for (const { id: walletId } of wallets) {
    for (const name of NEW_INCOME_CATEGORIES) {
      const result = await pool.query(
        `INSERT INTO categories (wallet_id, name, name_normalized, kind, is_system)
         VALUES ($1, $2, $3, 'income', false)
         ON CONFLICT (wallet_id, kind, name_normalized) DO NOTHING`,
        [walletId, name, normalizeCategoryName(name)],
      );
      inserted += result.rowCount ?? 0;
    }
  }

  console.log(`Categorias inseridas: ${inserted}`);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
