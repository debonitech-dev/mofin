import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull } from 'drizzle-orm';
import { categories, financialAccounts, importBatches, transactions, users, wallets } from '@/server/db/schema';
import { seedDefaultCategories } from '@/server/db/seed/categories';
import { createTestWalletContext, type WalletContext } from '@/server/dal/context';
import {
  commitImportBatch,
  createImportBatch,
  discardImportBatch,
  getImportPreview,
  ImportError,
  listImportBatches,
  setImportRowDecision,
  undoImportBatch,
} from '@/server/dal/imports';
import { checkPossibleDuplicate, describeUniqueViolation } from '@/server/import/dedup';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';

let db: TestDb;
let seq = 0;

interface Fixture {
  ctx: WalletContext;
  walletId: string;
  userId: string;
  checkingId: string;
  cardId: string;
}

async function createFixture(): Promise<Fixture> {
  seq += 1;
  const [wallet] = await db.insert(wallets).values({ name: `W${seq}` }).returning();
  const [user] = await db
    .insert(users)
    .values({ email: `imp${seq}@example.test`, walletId: wallet!.id, role: 'owner' })
    .returning();
  const [checking] = await db
    .insert(financialAccounts)
    .values({ walletId: wallet!.id, name: 'Corrente', type: 'checking', isDefault: true })
    .returning();
  const [card] = await db
    .insert(financialAccounts)
    .values({ walletId: wallet!.id, name: 'Cartão', type: 'credit_card' })
    .returning();
  await seedDefaultCategories(db, wallet!.id);
  return {
    ctx: createTestWalletContext({ db, walletId: wallet!.id, userId: user!.id }),
    walletId: wallet!.id,
    userId: user!.id,
    checkingId: checking!.id,
    cardId: card!.id,
  };
}

/** Lançamento existente (WhatsApp/manual), inserido direto — createTransaction é de T2.2. */
async function insertTx(
  f: Fixture,
  values: Partial<typeof transactions.$inferInsert> & { amountCents: number; occurredOn: string },
) {
  const [tx] = await db
    .insert(transactions)
    .values({
      walletId: f.walletId,
      accountId: f.checkingId,
      createdByUserId: f.userId,
      type: 'expense',
      description: 'mercado',
      source: 'whatsapp',
      ...values,
    })
    .returning();
  return tx!;
}

function ofx(rows: Array<{ fitid: string; date: string; amount: string; memo: string }>): string {
  const body = rows
    .map(
      (r) =>
        `<STMTTRN>\n<TRNTYPE>OTHER\n<DTPOSTED>${r.date.replaceAll('-', '')}\n<TRNAMT>${r.amount}\n<FITID>${r.fitid}\n<MEMO>${r.memo}\n</STMTTRN>`,
    )
    .join('\n');
  return `OFXHEADER:100\nDATA:OFXSGML\n\n<OFX>\n<BANKTRANLIST>\n${body}\n</BANKTRANLIST>\n</OFX>\n`;
}

async function liveTxs(f: Fixture) {
  return db
    .select()
    .from(transactions)
    .where(and(eq(transactions.walletId, f.walletId), isNull(transactions.deletedAt)));
}

async function expectImportError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy((e: unknown) => e instanceof ImportError && e.code === code);
}

beforeAll(async () => {
  db = await createMigratedTestDb();
}, 60_000);

describe('import — camada 1 (exata)', () => {
  it('AC4(1): mesmo OFX 2x ⇒ 0 novos + aviso de arquivo já importado; commit recusado', async () => {
    const f = await createFixture();
    const file = readFileSync(path.resolve(__dirname, '../fixtures/ofx/xml.ofx'));

    const first = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'ofx', content: file });
    expect(first.counts).toMatchObject({ new: 2, duplicate: 0 });
    expect(first.alreadyImported).toBe(false);
    const committed = await commitImportBatch(f.ctx, first.batch.id);
    expect(committed).toMatchObject({ status: 'committed', duplicates: 0 });
    if (committed.status === 'committed') expect(committed.insertedTransactionIds).toHaveLength(2);

    const second = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'ofx', content: file });
    expect(second.counts).toMatchObject({ new: 0, duplicate: 2, match: 0, possible_match: 0 });
    expect(second.alreadyImported).toBe(true);
    await expectImportError(commitImportBatch(f.ctx, second.batch.id), 'file_already_imported');
    expect(await liveTxs(f)).toHaveLength(2);
  });

  it('AC4(2): OFX com período sobreposto ⇒ só as linhas novas', async () => {
    const f = await createFixture();
    const a = { fitid: 'A', date: '2026-12-01', amount: '-10.00', memo: 'LOJA A' };
    const b = { fitid: 'B', date: '2026-12-05', amount: '-20.00', memo: 'LOJA B' };
    const c = { fitid: 'C', date: '2026-12-10', amount: '-30.00', memo: 'LOJA C' };

    const p1 = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'ofx', content: ofx([a, b]) });
    await commitImportBatch(f.ctx, p1.batch.id);
    const p2 = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'ofx', content: ofx([b, c]) });
    expect(p2.counts).toMatchObject({ new: 1, duplicate: 1, match: 0 });
    const r2 = await commitImportBatch(f.ctx, p2.batch.id);
    expect(r2).toMatchObject({ status: 'committed', duplicates: 1 });
    expect((await liveTxs(f)).map((t) => t.fitid).sort()).toEqual(['A', 'B', 'C']);
  });

  it('AC4(3): CSV com 2 linhas idênticas legítimas ⇒ 2 inseridos; reimport (arquivo maior) ⇒ só a nova', async () => {
    const f = await createFixture();
    const lines = ['Data;Descrição;Valor', '18/12/2026;CAFE DA ESQUINA;-5,00', '18/12/2026;CAFE DA ESQUINA;-5,00'];
    const p1 = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'csv', content: lines.join('\n') });
    expect(p1.counts.new).toBe(2);
    await commitImportBatch(f.ctx, p1.batch.id);
    expect(await liveTxs(f)).toHaveLength(2);

    const bigger = [...lines, '19/12/2026;PADARIA;-12,00'].join('\n');
    const p2 = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'csv', content: bigger });
    expect(p2.counts).toMatchObject({ new: 1, duplicate: 2 });
    await commitImportBatch(f.ctx, p2.batch.id);
    const txs = await liveTxs(f);
    expect(txs).toHaveLength(3);
    expect(txs.every((t) => t.source === 'import_csv' && t.importFingerprint && !t.fitid)).toBe(true);
  });

  it('AC4(7)(8): OFX SGML Latin-1 com acentos e CSV com 1.234,56 ⇒ 123456 centavos', async () => {
    const f = await createFixture();
    const sgml = readFileSync(path.resolve(__dirname, '../fixtures/ofx/sgml-latin1.ofx'));
    const preview = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'ofx', content: sgml });
    expect(preview.rows.length).toBeGreaterThan(0);
    expect(preview.rows.some((r) => /[À-ú]/.test(r.description))).toBe(true);

    const csv = 'Data;Descrição;Valor\n10/12/2026;ALUGUEL;-1.234,56\n';
    const p = await createImportBatch(f.ctx, { accountId: f.cardId, format: 'csv', content: csv });
    expect(p.rows[0]).toMatchObject({ amountCents: 123456, type: 'expense' });
    const moradia = await db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.walletId, f.walletId), eq(categories.nameNormalized, 'moradia')));
    expect(p.rows[0]!.suggestedCategoryId).toBe(moradia[0]!.id);
  });
});

describe('import — camada 2 (entre origens)', () => {
  it('AC4(4): WhatsApp R$45 em 18/12 (conta inferida) + extrato R$45 em 19/12 ⇒ match, total inalterado, conta corrigida', async () => {
    const f = await createFixture();
    const whatsapp = await insertTx(f, { amountCents: 4500, occurredOn: '2026-12-18', accountInferred: true });

    const content = ofx([{ fitid: 'X1', date: '2026-12-19', amount: '-45,00', memo: 'COMPRA SUPERMERCADO' }]);
    const preview = await createImportBatch(f.ctx, { accountId: f.cardId, format: 'ofx', content });
    expect(preview.counts).toMatchObject({ match: 1, new: 0 });
    expect(preview.rows[0]!.matchedTransactionId).toBe(whatsapp.id);
    expect(preview.rows[0]!.candidates).toEqual([
      { transactionId: whatsapp.id, occurredOn: '2026-12-18', amountCents: 4500, source: 'whatsapp' },
    ]);

    const result = await commitImportBatch(f.ctx, preview.batch.id);
    expect(result).toMatchObject({ status: 'committed', insertedTransactionIds: [], matchedTransactionIds: [whatsapp.id] });

    const txs = await liveTxs(f);
    expect(txs).toHaveLength(1);
    expect(txs[0]).toMatchObject({
      id: whatsapp.id,
      accountId: f.cardId,
      accountInferred: false,
      fitid: 'X1',
      source: 'whatsapp',
      importBatchId: preview.batch.id,
    });
    expect(txs[0]!.reconciledAt).toBeInstanceOf(Date);
  });

  it('AC4(5): dois candidatos ⇒ possible_match; commit exige revisão; após decidir, casa o escolhido', async () => {
    const f = await createFixture();
    const w1 = await insertTx(f, { amountCents: 4500, occurredOn: '2026-12-18' });
    const w2 = await insertTx(f, { amountCents: 4500, occurredOn: '2026-12-20', source: 'manual' });

    const content = ofx([{ fitid: 'P1', date: '2026-12-19', amount: '-45.00', memo: 'COMPRA' }]);
    const preview = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'ofx', content });
    expect(preview.counts.possible_match).toBe(1);
    const row = preview.rows[0]!;
    expect(row.candidates.map((c) => c.transactionId).sort()).toEqual([w1.id, w2.id].sort());

    expect(await commitImportBatch(f.ctx, preview.batch.id)).toEqual({ status: 'needs_review', rowIds: [row.id] });

    await setImportRowDecision(f.ctx, { batchId: preview.batch.id, rowId: row.id, decision: 'match', matchedTransactionId: w2.id });
    const result = await commitImportBatch(f.ctx, preview.batch.id);
    expect(result).toMatchObject({ status: 'committed', matchedTransactionIds: [w2.id] });
    expect(await liveTxs(f)).toHaveLength(2);
  });

  it('correção B2: CSV e depois OFX do mesmo período ⇒ OFX casa (não duplica) e as duas chaves ficam gravadas', async () => {
    const f = await createFixture();
    const csv = 'Data;Descrição;Valor\n15/12/2026;COMPRA CARTAO PADARIA TESTE;-45,00\n18/12/2026;SALARIO DEZEMBRO;1.500,00\n';
    const p1 = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'csv', content: csv });
    await commitImportBatch(f.ctx, p1.batch.id);

    const ofxFile = readFileSync(path.resolve(__dirname, '../fixtures/ofx/xml.ofx'));
    const p2 = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'ofx', content: ofxFile });
    expect(p2.counts).toMatchObject({ new: 0, match: 2 });
    await commitImportBatch(f.ctx, p2.batch.id);

    const txs = await liveTxs(f);
    expect(txs).toHaveLength(2);
    expect(txs.every((t) => t.source === 'import_csv' && t.fitid && t.importFingerprint && t.reconciledAt)).toBe(true);

    // Terceiro import de qualquer um dos formatos bate na camada 1.
    const p3 = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'csv', content: `${csv}\n` });
    expect(p3.counts).toMatchObject({ new: 0, duplicate: 2 });
  });

  it('extrato sobreposto com 2º lançamento igual legítimo (FITID diferente) não é engolido', async () => {
    const f = await createFixture();
    const cafe1 = { fitid: 'C1', date: '2026-12-18', amount: '-5.00', memo: 'CAFE' };
    const cafe2 = { fitid: 'C2', date: '2026-12-18', amount: '-5.00', memo: 'CAFE' };
    const p1 = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'ofx', content: ofx([cafe1]) });
    await commitImportBatch(f.ctx, p1.batch.id);
    const p2 = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'ofx', content: ofx([cafe1, cafe2]) });
    expect(p2.counts).toMatchObject({ duplicate: 1, new: 1, match: 0 });
  });
});

describe('import — commit transacional e revalidação FOR UPDATE', () => {
  it('AC4(9): duplo clique em confirmar ⇒ 1 commit', async () => {
    const f = await createFixture();
    const content = ofx([{ fitid: 'D1', date: '2026-12-10', amount: '-10.00', memo: 'X' }]);
    const preview = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'ofx', content });

    const results = await Promise.allSettled([commitImportBatch(f.ctx, preview.batch.id), commitImportBatch(f.ctx, preview.batch.id)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected && rejected.status === 'rejected' && (rejected.reason as ImportError).code).toBe('invalid_status');
    expect(await liveTxs(f)).toHaveLength(1);
  });

  it('candidato reconciliado entre a prévia e o commit ⇒ linha cai para possible_match e nada é gravado', async () => {
    const f = await createFixture();
    const w = await insertTx(f, { amountCents: 4500, occurredOn: '2026-12-18' });
    const content = ofx([{ fitid: 'R1', date: '2026-12-18', amount: '-45.00', memo: 'MERCADO' }]);
    const preview = await createImportBatch(f.ctx, { accountId: f.checkingId, format: 'ofx', content });
    expect(preview.counts.match).toBe(1);

    // Concorrente (API/outro batch) reconcilia o candidato.
    await db.update(transactions).set({ reconciledAt: new Date() }).where(eq(transactions.id, w.id));

    const result = await commitImportBatch(f.ctx, preview.batch.id);
    expect(result).toEqual({ status: 'needs_review', rowIds: [preview.rows[0]!.id] });
    const after = await getImportPreview(f.ctx, preview.batch.id);
    expect(after.batch.status).toBe('preview');
    expect(after.rows[0]!.decision).toBe('possible_match');
    expect(after.rows[0]!.candidates).toEqual([]);
    expect((await liveTxs(f)).map((t) => t.id)).toEqual([w.id]);
  });

  it('dois batches concorrentes casando o mesmo lançamento ⇒ só um casa, o outro vai para revisão', async () => {
    const f = await createFixture();
    const w = await insertTx(f, { amountCents: 7000, occurredOn: '2026-12-18' });
    const pa = await createImportBatch(f.ctx, {
      accountId: f.checkingId,
      format: 'ofx',
      content: ofx([{ fitid: 'A1', date: '2026-12-18', amount: '-70.00', memo: 'MERCADO' }]),
    });
    const pb = await createImportBatch(f.ctx, {
      accountId: f.checkingId,
      format: 'csv',
      content: 'Data;Descrição;Valor\n18/12/2026;MERCADO;-70,00\n',
    });
    expect(pa.counts.match).toBe(1);
    expect(pb.counts.match).toBe(1);

    const [ra, rb] = await Promise.all([commitImportBatch(f.ctx, pa.batch.id), commitImportBatch(f.ctx, pb.batch.id)]);
    expect([ra.status, rb.status].sort()).toEqual(['committed', 'needs_review']);
    const txs = await liveTxs(f);
    expect(txs).toHaveLength(1);
    expect(txs[0]!.id).toBe(w.id);
  });

  it('duas linhas do mesmo batch apontando para o mesmo lançamento ⇒ a segunda é rebaixada', async () => {
    const f = await createFixture();
    const w = await insertTx(f, { amountCents: 1000, occurredOn: '2026-12-18' });
    const preview = await createImportBatch(f.ctx, {
      accountId: f.checkingId,
      format: 'ofx',
      content: ofx([
        { fitid: 'S1', date: '2026-12-18', amount: '-10.00', memo: 'X' },
        { fitid: 'S2', date: '2026-12-18', amount: '-10.00', memo: 'X' },
      ]),
    });
    const newRow = preview.rows.find((r) => r.decision === 'new')!;
    await setImportRowDecision(f.ctx, { batchId: preview.batch.id, rowId: newRow.id, decision: 'match', matchedTransactionId: w.id });
    const result = await commitImportBatch(f.ctx, preview.batch.id);
    expect(result).toEqual({ status: 'needs_review', rowIds: [newRow.id] });
  });
});

describe('import — undo e reimport', () => {
  it('AC4(6): undo restaura o estado anterior exato; reimport do mesmo arquivo volta a funcionar', async () => {
    const f = await createFixture();
    const whatsapp = await insertTx(f, { amountCents: 4500, occurredOn: '2026-12-18', accountInferred: true });
    const before = (await liveTxs(f))[0]!;
    const content = ofx([
      { fitid: 'U1', date: '2026-12-19', amount: '-45.00', memo: 'MERCADO' },
      { fitid: 'U2', date: '2026-12-19', amount: '-99.00', memo: 'FARMACIA' },
    ]);

    const p1 = await createImportBatch(f.ctx, { accountId: f.cardId, format: 'ofx', content });
    const r1 = await commitImportBatch(f.ctx, p1.batch.id);
    expect(r1.status).toBe('committed');
    expect(await liveTxs(f)).toHaveLength(2);

    const undone = await undoImportBatch(f.ctx, p1.batch.id);
    expect(undone.status).toBe('undone');
    const afterUndo = await liveTxs(f);
    expect(afterUndo).toHaveLength(1);
    expect(afterUndo[0]).toMatchObject({
      id: whatsapp.id,
      accountId: before.accountId,
      accountInferred: true,
      reconciledAt: null,
      fitid: null,
      importFingerprint: null,
      importBatchId: null,
    });
    await expectImportError(undoImportBatch(f.ctx, p1.batch.id), 'invalid_status');

    // Reimport do MESMO arquivo: UNIQUE parciais ignoram o soft-delete (B1).
    const p2 = await createImportBatch(f.ctx, { accountId: f.cardId, format: 'ofx', content });
    expect(p2.alreadyImported).toBe(false);
    expect(p2.counts).toMatchObject({ new: 1, match: 1, duplicate: 0 });
    const r2 = await commitImportBatch(f.ctx, p2.batch.id);
    expect(r2).toMatchObject({ status: 'committed', matchedTransactionIds: [whatsapp.id] });
    if (r2.status === 'committed') expect(r2.insertedTransactionIds).toHaveLength(1);
    expect(await liveTxs(f)).toHaveLength(2);
  });

  it('undo após 7 dias é recusado', async () => {
    const f = await createFixture();
    const p = await createImportBatch(f.ctx, {
      accountId: f.checkingId,
      format: 'ofx',
      content: ofx([{ fitid: 'E1', date: '2026-12-01', amount: '-1.00', memo: 'X' }]),
    });
    await commitImportBatch(f.ctx, p.batch.id);
    await db
      .update(importBatches)
      .set({ committedAt: new Date(Date.now() - 8 * 86_400_000) })
      .where(eq(importBatches.id, p.batch.id));
    await expectImportError(undoImportBatch(f.ctx, p.batch.id), 'undo_expired');
  });

  it('descartar prévia apaga o staging e impede commit', async () => {
    const f = await createFixture();
    const p = await createImportBatch(f.ctx, {
      accountId: f.checkingId,
      format: 'ofx',
      content: ofx([{ fitid: 'Z1', date: '2026-12-01', amount: '-1.00', memo: 'X' }]),
    });
    await discardImportBatch(f.ctx, p.batch.id);
    const after = await getImportPreview(f.ctx, p.batch.id);
    expect(after.batch.status).toBe('discarded');
    expect(after.rows).toEqual([]);
    await expectImportError(commitImportBatch(f.ctx, p.batch.id), 'invalid_status');
    expect((await listImportBatches(f.ctx)).map((b) => b.id)).toContain(p.batch.id);
  });
});

describe('import — validações e isolamento', () => {
  it('conta de outra carteira, arquivo inválido e batch de outra carteira', async () => {
    const f1 = await createFixture();
    const f2 = await createFixture();
    await expectImportError(
      createImportBatch(f1.ctx, { accountId: f2.checkingId, format: 'csv', content: 'Data;Descrição;Valor\n' }),
      'account_not_found',
    );
    await expectImportError(
      createImportBatch(f1.ctx, { accountId: f1.checkingId, format: 'ofx', content: 'lixo' }),
      'parse_error',
    );
    const p = await createImportBatch(f1.ctx, {
      accountId: f1.checkingId,
      format: 'ofx',
      content: ofx([{ fitid: 'I1', date: '2026-12-01', amount: '-1.00', memo: 'X' }]),
    });
    await expectImportError(getImportPreview(f2.ctx, p.batch.id), 'batch_not_found');
    await expectImportError(commitImportBatch(f2.ctx, p.batch.id), 'batch_not_found');
    expect(await listImportBatches(f2.ctx)).toEqual([]);
  });

  it('revisão: linha duplicate só pode virar skip; match exige lançamento da carteira', async () => {
    const f1 = await createFixture();
    const f2 = await createFixture();
    const other = await insertTx(f2, { amountCents: 100, occurredOn: '2026-12-01' });
    const content = ofx([{ fitid: 'V1', date: '2026-12-01', amount: '-1.00', memo: 'X' }]);
    const p1 = await createImportBatch(f1.ctx, { accountId: f1.checkingId, format: 'ofx', content });
    await commitImportBatch(f1.ctx, p1.batch.id);
    const p2 = await createImportBatch(f1.ctx, { accountId: f1.checkingId, format: 'ofx', content: `${content}\n` });
    const dupRow = p2.rows[0]!;
    expect(dupRow.decision).toBe('duplicate');
    await expectImportError(
      setImportRowDecision(f1.ctx, { batchId: p2.batch.id, rowId: dupRow.id, decision: 'new' }),
      'invalid_decision',
    );
    await expectImportError(
      setImportRowDecision(f1.ctx, { batchId: p2.batch.id, rowId: dupRow.id, decision: 'match', matchedTransactionId: other.id }),
      'invalid_decision',
    );
    const skipped = await setImportRowDecision(f1.ctx, { batchId: p2.batch.id, rowId: dupRow.id, decision: 'skip' });
    expect(skipped.decision).toBe('skip');

    const p3 = await createImportBatch(f1.ctx, {
      accountId: f1.checkingId,
      format: 'ofx',
      content: ofx([{ fitid: 'V2', date: '2026-12-01', amount: '-1.00', memo: 'Y' }]),
    });
    await expectImportError(
      setImportRowDecision(f1.ctx, { batchId: p3.batch.id, rowId: p3.rows[0]!.id, decision: 'match', matchedTransactionId: other.id }),
      'transaction_not_found',
    );
  });
});

describe('checkPossibleDuplicate (§5.4, direção inversa)', () => {
  it('acha lançamento não reconciliado de qualquer origem (±3 dias, mesmo valor/tipo) só na carteira do contexto', async () => {
    const f = await createFixture();
    const f2 = await createFixture();
    const imported = await insertTx(f, { amountCents: 4500, occurredOn: '2026-12-19', source: 'import_ofx', fitid: 'K1' });
    await insertTx(f2, { amountCents: 4500, occurredOn: '2026-12-19' });

    const base = { accountId: f.checkingId, type: 'expense' as const, amountCents: 4500, description: 'mercado' };
    expect(await checkPossibleDuplicate(f.ctx, { ...base, occurredOn: '2026-12-17' })).toEqual({
      transactionId: imported.id,
      occurredOn: '2026-12-19',
      amountCents: 4500,
      source: 'import_ofx',
    });
    expect(await checkPossibleDuplicate(f.ctx, { ...base, occurredOn: '2026-12-15' })).toBeNull();
    expect(await checkPossibleDuplicate(f.ctx, { ...base, occurredOn: '2026-12-19', amountCents: 4501 })).toBeNull();
    expect(await checkPossibleDuplicate(f.ctx, { ...base, occurredOn: '2026-12-19', type: 'income' })).toBeNull();
    expect(
      await checkPossibleDuplicate(f.ctx, { ...base, occurredOn: '2026-12-19', excludeTransactionId: imported.id }),
    ).toBeNull();

    // Outra conta: só casa se o novo lançamento tem conta inferida.
    expect(await checkPossibleDuplicate(f.ctx, { ...base, accountId: f.cardId, occurredOn: '2026-12-19' })).toBeNull();
    expect(
      await checkPossibleDuplicate(f.ctx, { ...base, accountId: f.cardId, accountInferred: true, occurredOn: '2026-12-19' }),
    ).toMatchObject({ transactionId: imported.id });

    // Reconciliado ou apagado não conta.
    await db.update(transactions).set({ reconciledAt: new Date() }).where(eq(transactions.id, imported.id));
    expect(await checkPossibleDuplicate(f.ctx, { ...base, occurredOn: '2026-12-19' })).toBeNull();
  });

  it('camada 1 no banco: violação de UNIQUE vira mensagem amigável', async () => {
    const f = await createFixture();
    await insertTx(f, { amountCents: 100, occurredOn: '2026-12-01', source: 'import_ofx', fitid: 'DUP' });
    let caught: unknown;
    try {
      await insertTx(f, { amountCents: 200, occurredOn: '2026-12-02', source: 'import_ofx', fitid: 'DUP' });
    } catch (error) {
      caught = error;
    }
    expect(describeUniqueViolation(caught)).toEqual({
      constraint: 'transactions_account_fitid_uq',
      message: 'Este lançamento do extrato (FITID) já existe nesta conta.',
    });
  });
});
