import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { users, wallets } from '@/server/db/schema';
import { createAccount } from '@/server/dal/accounts';
import { createTestWalletContext, registerSessionUserResolver } from '@/server/dal/context';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

/** Testa `src/server/actions/imports.ts` ponta a ponta contra PGlite (AC4). */

let testDb: TestDb;

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/server/db/client', () => ({ getDb: () => testDb }));

let userId: string;
let walletId: string;
let accountId: string;

const CSV_CONTENT = [
  'Data;Descricao;Valor',
  '15/12/2026;Padaria Actions;-45,00',
  '18/12/2026;Salario Actions;1500,00',
].join('\n');
const OFX_CONTENT = readFileSync(path.resolve(__dirname, '../fixtures/ofx/xml.ofx'), 'utf8');

function csvFile(content = CSV_CONTENT, name = 'extrato.csv'): File {
  return new File([content], name, { type: 'text/csv' });
}
function ofxFile(content = OFX_CONTENT, name = 'extrato.ofx'): File {
  return new File([content], name, { type: 'application/x-ofx' });
}

function buildImportFormData(fields: {
  accountId: string;
  format: 'csv' | 'ofx';
  file: File;
  mapping?: object;
  presetName?: string;
}): FormData {
  const fd = new FormData();
  fd.append('accountId', fields.accountId);
  fd.append('format', fields.format);
  fd.append('file', fields.file);
  if (fields.mapping) fd.append('mapping', JSON.stringify(fields.mapping));
  if (fields.presetName) fd.append('presetName', fields.presetName);
  return fd;
}

const singleMapping = {
  dateColumn: 'Data',
  descriptionColumn: 'Descricao',
  mode: 'single' as const,
  amountColumn: 'Valor',
  invertAmountSign: false,
};

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper';
  testDb = await createMigratedTestDb();
  const [wallet] = await testDb.insert(wallets).values({ name: 'Carteira actions imports' }).returning();
  const [owner] = await testDb
    .insert(users)
    .values({ email: 'owner@actions-imports.test', walletId: wallet!.id, role: 'owner' })
    .returning();
  userId = owner!.id;
  walletId = wallet!.id;
  registerSessionUserResolver(async () => userId);
  accountId = (
    await createAccount(createTestWalletContext({ db: testDb, walletId, userId }), {
      name: 'Conta actions imports',
      type: 'checking',
    })
  ).id;
}, 60_000);

describe('server/actions/imports — upload e prévia', () => {
  it('createImportBatchAction: sem conta, sem formato ou sem arquivo retorna erro', async () => {
    const { createImportBatchAction } = await import('@/server/actions/imports');
    expect(
      await createImportBatchAction({ status: 'idle' }, buildImportFormData({ accountId: 'x', format: 'csv', file: csvFile() })),
    ).toMatchObject({ status: 'error', message: 'Selecione a conta de destino.' });

    const noFormatFd = new FormData();
    noFormatFd.append('accountId', accountId);
    expect(await createImportBatchAction({ status: 'idle' }, noFormatFd)).toMatchObject({
      status: 'error',
      message: 'Selecione um arquivo CSV ou OFX.',
    });
  });

  it('createImportBatchAction (csv): sem mapeamento retorna erro; com mapeamento cria prévia e salva preset', async () => {
    const { createImportBatchAction } = await import('@/server/actions/imports');

    const noMapping = await createImportBatchAction(
      { status: 'idle' },
      buildImportFormData({ accountId, format: 'csv', file: csvFile() }),
    );
    expect(noMapping).toMatchObject({ status: 'error', message: 'Mapeie as colunas do arquivo antes de importar.' });

    const ok = await createImportBatchAction(
      { status: 'idle' },
      buildImportFormData({ accountId, format: 'csv', file: csvFile(), mapping: singleMapping, presetName: 'Preset Actions' }),
    );
    expect(ok.status).toBe('ok');
    expect((ok as { batchId: string }).batchId).toBeTruthy();

    const { listCsvImportPresets } = await import('@/server/dal/importPresets');
    const ctx = createTestWalletContext({ db: testDb, walletId, userId });
    const presets = await listCsvImportPresets(ctx, accountId);
    expect(presets.find((p) => p.name === 'Preset Actions')).toBeDefined();
  });

  it('createImportBatchAction (csv): coluna de mapeamento inexistente no arquivo retorna erro', async () => {
    const { createImportBatchAction } = await import('@/server/actions/imports');
    const result = await createImportBatchAction(
      { status: 'idle' },
      buildImportFormData({
        accountId,
        format: 'csv',
        file: csvFile(),
        mapping: { ...singleMapping, amountColumn: 'ColunaQueNaoExiste' },
      }),
    );
    expect(result.status).toBe('error');
  });

  it('createImportBatchAction (ofx): cria prévia a partir do fixture real', async () => {
    const { createImportBatchAction } = await import('@/server/actions/imports');
    const result = await createImportBatchAction(
      { status: 'idle' },
      buildImportFormData({ accountId, format: 'ofx', file: ofxFile() }),
    );
    expect(result.status).toBe('ok');
  });
});

describe('server/actions/imports — presets avulsos', () => {
  it('saveImportPresetAction: dados inválidos e sucesso', async () => {
    const { saveImportPresetAction } = await import('@/server/actions/imports');
    expect(await saveImportPresetAction('not-a-uuid', { name: 'x', ...singleMapping })).toMatchObject({
      ok: false,
    });
    expect(await saveImportPresetAction(accountId, { name: '', ...singleMapping })).toMatchObject({ ok: false });

    const result = await saveImportPresetAction(accountId, { name: 'Preset Avulso', ...singleMapping });
    expect(result).toEqual({ ok: true });
  });

  it('deleteImportPresetAction: dados inválidos e sucesso removendo o preset criado', async () => {
    const { deleteImportPresetAction } = await import('@/server/actions/imports');
    expect(await deleteImportPresetAction('not-a-uuid', 'Preset Avulso')).toMatchObject({ ok: false });
    expect(await deleteImportPresetAction(accountId, '')).toMatchObject({ ok: false });

    const result = await deleteImportPresetAction(accountId, 'Preset Avulso');
    expect(result).toEqual({ ok: true });
  });
});

describe('server/actions/imports — revisão e confirmação (AC4)', () => {
  it('setImportRowDecisionAction, commitImportBatchAction, discardImportBatchAction e undoImportBatchAction', async () => {
    const { createImportBatchAction, commitImportBatchAction, discardImportBatchAction, setImportRowDecisionAction, undoImportBatchAction } =
      await import('@/server/actions/imports');
    const { getImportPreview } = await import('@/server/dal/imports');
    const ctx = createTestWalletContext({ db: testDb, walletId, userId });

    const created = await createImportBatchAction(
      { status: 'idle' },
      buildImportFormData({ accountId, format: 'csv', file: csvFile(undefined, 'revisao.csv'), mapping: singleMapping }),
    );
    expect(created.status).toBe('ok');
    const batchId = (created as { batchId: string }).batchId;

    const preview = await getImportPreview(ctx, batchId);
    const row = preview.rows[0]!;

    expect(await setImportRowDecisionAction({ batchId, rowId: row.id, decision: 'skip' })).toEqual({ ok: true });
    expect(
      await setImportRowDecisionAction({ batchId: crypto.randomUUID(), rowId: row.id, decision: 'skip' }),
    ).toMatchObject({ ok: false });

    const commitResult = await commitImportBatchAction(batchId);
    expect(commitResult.status).toBe('committed');
    expect(await commitImportBatchAction('not-a-uuid')).toMatchObject({ status: 'error' });

    const undone = await undoImportBatchAction(batchId);
    expect(undone).toEqual({ ok: true });
    expect(await undoImportBatchAction('not-a-uuid')).toMatchObject({ ok: false });

    // Descartar um batch novo (ainda em preview).
    const second = await createImportBatchAction(
      { status: 'idle' },
      buildImportFormData({ accountId, format: 'csv', file: csvFile(undefined, 'descarte.csv'), mapping: singleMapping }),
    );
    const secondBatchId = (second as { batchId: string }).batchId;
    expect(await discardImportBatchAction(secondBatchId)).toEqual({ ok: true });
    expect(await discardImportBatchAction('not-a-uuid')).toMatchObject({ ok: false });
  });
});
