import { beforeAll, describe, expect, it } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createAccount } from '@/server/dal/accounts';
import { createTestWalletContext, type WalletContext } from '@/server/dal/context';
import {
  deleteCsvImportPreset,
  listCsvImportPresets,
  saveCsvImportPreset,
  type CsvImportPreset,
} from '@/server/dal/importPresets';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

let db: TestDb;
let ctx: WalletContext;
let accountId: string;

const nubankPreset: CsvImportPreset = {
  name: 'Nubank',
  delimiter: ',',
  dateColumn: 'Data',
  descriptionColumn: 'Descrição',
  amountColumn: 'Valor',
};

beforeAll(async () => {
  db = await createMigratedTestDb();
  const [wallet] = await db.insert(wallets).values({ name: 'Carteira presets' }).returning();
  const [owner] = await db
    .insert(users)
    .values({ email: 'owner@presets.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  ctx = createTestWalletContext({ db, walletId: wallet!.id, userId: owner!.id });
  const account = await createAccount(ctx, { name: 'Conta presets', type: 'checking' });
  accountId = account.id;
}, 60_000);

describe('dal/importPresets', () => {
  it('lista vazia por padrão', async () => {
    expect(await listCsvImportPresets(ctx, accountId)).toEqual([]);
  });

  it('saveCsvImportPreset cria e lista o preset', async () => {
    const saved = await saveCsvImportPreset(ctx, accountId, nubankPreset);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ name: 'Nubank' });

    const listed = await listCsvImportPresets(ctx, accountId);
    expect(listed).toHaveLength(1);
  });

  it('salvar com o mesmo nome (case-insensitive) substitui o preset existente', async () => {
    await saveCsvImportPreset(ctx, accountId, {
      ...nubankPreset,
      name: 'nubank', // mesmo nome, caixa diferente
      amountColumn: 'Valor (R$)',
    });

    const listed = await listCsvImportPresets(ctx, accountId);
    expect(listed).toHaveLength(1); // substituiu, não duplicou
    expect(listed[0]?.amountColumn).toBe('Valor (R$)');
    expect(listed[0]?.name).toBe('nubank'); // nome salvo é o da última chamada (trim, não normalizado)
  });

  it('saveCsvImportPreset com nome diferente adiciona um segundo preset', async () => {
    await saveCsvImportPreset(ctx, accountId, {
      name: '  Itaú  ',
      delimiter: ';',
      dateColumn: 'Data Lançamento',
      descriptionColumn: 'Histórico',
      debitColumn: 'Débito',
      creditColumn: 'Crédito',
      invertAmountSign: true,
    });

    const listed = await listCsvImportPresets(ctx, accountId);
    expect(listed).toHaveLength(2);
    const itau = listed.find((p) => p.name === 'Itaú'); // nome salvo sempre trimado
    expect(itau).toBeDefined();
    expect(itau?.invertAmountSign).toBe(true);
  });

  it('deleteCsvImportPreset remove por nome (case-insensitive) e é no-op se não existir', async () => {
    await deleteCsvImportPreset(ctx, accountId, 'NUBANK');
    const listed = await listCsvImportPresets(ctx, accountId);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.name).toBe('Itaú');

    // Remover de novo (já removido) não lança e não altera a lista.
    const afterNoop = await deleteCsvImportPreset(ctx, accountId, 'nubank');
    expect(afterNoop).toHaveLength(1);
  });

  it('lança ao operar sobre conta inexistente/de outra carteira', async () => {
    await expect(listCsvImportPresets(ctx, crypto.randomUUID())).rejects.toThrow('Conta não encontrada.');
    await expect(saveCsvImportPreset(ctx, crypto.randomUUID(), nubankPreset)).rejects.toThrow(
      'Conta não encontrada.',
    );
    await expect(deleteCsvImportPreset(ctx, crypto.randomUUID(), 'Itaú')).rejects.toThrow(
      'Conta não encontrada.',
    );

    const otherCtx = createTestWalletContext({ db, walletId: crypto.randomUUID(), userId: ctx.userId });
    await expect(listCsvImportPresets(otherCtx, accountId)).rejects.toThrow('Conta não encontrada.');
  });
});
