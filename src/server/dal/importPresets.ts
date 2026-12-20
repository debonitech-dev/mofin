import 'server-only';
import { and, eq } from 'drizzle-orm';
import { financialAccounts, type CsvImportPreset } from '@/server/db/schema';
import type { WalletContext } from './context';

/**
 * Presets de mapeamento de colunas CSV por conta (T3.1, §5.5).
 *
 * Decisão de schema: reaproveita `financial_accounts.csv_import_presets`
 * (jsonb, array) em vez de uma tabela nova — o preset só faz sentido
 * associado a uma conta, não precisa de índice próprio nem é referenciado
 * por outra tabela, então uma coluna é suficiente (migração
 * `0001_financial_accounts_csv_import_presets.sql`).
 */

export type { CsvImportPreset };

async function loadAccountPresets(
  ctx: WalletContext,
  accountId: string,
): Promise<{ id: string; csvImportPresets: CsvImportPreset[] }> {
  const [row] = await ctx.db
    .select({ id: financialAccounts.id, csvImportPresets: financialAccounts.csvImportPresets })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
    .limit(1);
  if (!row) throw new Error('Conta não encontrada.');
  return row;
}

/** Lista os presets salvos para a conta (mesma carteira). */
export async function listCsvImportPresets(
  ctx: WalletContext,
  accountId: string,
): Promise<CsvImportPreset[]> {
  const row = await loadAccountPresets(ctx, accountId);
  return row.csvImportPresets;
}

/** Upsert por nome (case-insensitive): salvar com o mesmo nome substitui o preset existente. */
export async function saveCsvImportPreset(
  ctx: WalletContext,
  accountId: string,
  preset: CsvImportPreset,
): Promise<CsvImportPreset[]> {
  const row = await loadAccountPresets(ctx, accountId);
  const key = preset.name.trim().toLowerCase();
  const next: CsvImportPreset[] = [
    ...row.csvImportPresets.filter((p) => p.name.trim().toLowerCase() !== key),
    { ...preset, name: preset.name.trim() },
  ];

  const [updated] = await ctx.db
    .update(financialAccounts)
    .set({ csvImportPresets: next })
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
    .returning({ csvImportPresets: financialAccounts.csvImportPresets });
  if (!updated) throw new Error('Conta não encontrada.');
  return updated.csvImportPresets;
}

/** Remove um preset pelo nome (case-insensitive). Não falha se já não existir. */
export async function deleteCsvImportPreset(
  ctx: WalletContext,
  accountId: string,
  name: string,
): Promise<CsvImportPreset[]> {
  const row = await loadAccountPresets(ctx, accountId);
  const key = name.trim().toLowerCase();
  const next = row.csvImportPresets.filter((p) => p.name.trim().toLowerCase() !== key);

  const [updated] = await ctx.db
    .update(financialAccounts)
    .set({ csvImportPresets: next })
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
    .returning({ csvImportPresets: financialAccounts.csvImportPresets });
  if (!updated) throw new Error('Conta não encontrada.');
  return updated.csvImportPresets;
}
