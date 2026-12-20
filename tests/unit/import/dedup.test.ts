import { describe, expect, it } from 'vitest';
import type { UnreconciledTransaction } from '@/server/dal/dedupCandidates';
import {
  addDays,
  computeImportFingerprint,
  describeUniqueViolation,
  diffDaysAbs,
  isConfidentMatch,
  resolveCrossSourceMatches,
  stageImportRows,
} from '@/server/import/dedup';

const ACC = '11111111-1111-1111-1111-111111111111';
const OTHER_ACC = '22222222-2222-2222-2222-222222222222';

function candidate(overrides: Partial<UnreconciledTransaction> & { id: string }): UnreconciledTransaction {
  return {
    accountId: ACC,
    accountInferred: false,
    type: 'expense',
    amountCents: 4500,
    occurredOn: '2026-12-18',
    description: 'mercado',
    source: 'whatsapp',
    fitid: null,
    importFingerprint: null,
    ...overrides,
  };
}

describe('datas', () => {
  it('addDays/diffDaysAbs atravessam meses e anos', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(diffDaysAbs('2026-12-18', '2026-12-21')).toBe(3);
    expect(diffDaysAbs('2026-12-21', '2026-12-18')).toBe(3);
  });
});

describe('fingerprint e staging (camada 1)', () => {
  it('fingerprint ignora NSU/datas embutidas e caixa, mas muda com occurrence_index', () => {
    const base = { accountId: ACC, occurredOn: '2026-12-18', type: 'expense' as const, amountCents: 4500 };
    const a = computeImportFingerprint({ ...base, description: 'COMPRA CARTAO 1234 18/12', occurrenceIndex: 0 });
    const b = computeImportFingerprint({ ...base, description: 'compra cartão 9999', occurrenceIndex: 0 });
    const c = computeImportFingerprint({ ...base, description: 'COMPRA CARTAO 1234 18/12', occurrenceIndex: 1 });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('duas linhas idênticas legítimas recebem fingerprints distintos', () => {
    const row = { occurredOn: new Date(Date.UTC(2026, 11, 18)), amountCents: 500, type: 'expense' as const, description: 'CAFE' };
    const staged = stageImportRows(ACC, [row, row]);
    expect(staged.map((r) => r.occurredOn)).toEqual(['2026-12-18', '2026-12-18']);
    expect(staged[0]!.fingerprint).not.toBe(staged[1]!.fingerprint);
  });

  it('FITID vazio ou repetido no arquivo ⇒ fitid null (usa fingerprint)', () => {
    const base = { occurredOn: '2026-12-18', amountCents: 500, type: 'expense' as const, description: 'X' };
    const staged = stageImportRows(ACC, [
      { ...base, fitid: 'A' },
      { ...base, fitid: 'A' },
      { ...base, fitid: '  ' },
      { ...base, fitid: 'B' },
    ]);
    expect(staged.map((r) => r.fitid)).toEqual([null, null, null, 'B']);
  });
});

describe('resolveCrossSourceMatches (camada 2)', () => {
  const row = (rowIndex: number, overrides: Partial<ReturnType<typeof stageImportRows>[number]> = {}) => ({
    rowIndex,
    occurredOn: '2026-12-19',
    amountCents: 4500,
    type: 'expense' as const,
    description: 'COMPRA CARTAO SUPERMERCADO',
    fitid: `F${rowIndex}`,
    fingerprint: `fp${rowIndex}`.padEnd(64, '0'),
    ...overrides,
  });

  it('0 candidatos ⇒ new; 1 candidato com Δ≤1 ⇒ match', () => {
    const result = resolveCrossSourceMatches([row(1), row(2, { amountCents: 999 })], [candidate({ id: 'w1' })], ACC, 'ofx');
    expect(result.get(1)).toMatchObject({ decision: 'match', matchedTransactionId: 'w1' });
    expect(result.get(2)).toMatchObject({ decision: 'new', matchedTransactionId: null });
  });

  it('1 candidato com Δ=3 e descrição diferente ⇒ possible_match; descrição parecida ⇒ match', () => {
    const far = candidate({ id: 'w1', occurredOn: '2026-12-16', description: 'uber' });
    expect(resolveCrossSourceMatches([row(1)], [far], ACC, 'ofx').get(1)?.decision).toBe('possible_match');
    const similar = candidate({ id: 'w2', occurredOn: '2026-12-16', description: 'compra cartao supermercado' });
    expect(resolveCrossSourceMatches([row(1)], [similar], ACC, 'ofx').get(1)?.decision).toBe('match');
  });

  it('fora da janela de ±3 dias, outro valor/tipo ou outra conta não inferida ⇒ não é candidato', () => {
    const cands = [
      candidate({ id: 'a', occurredOn: '2026-12-15' }),
      candidate({ id: 'b', amountCents: 4501 }),
      candidate({ id: 'c', type: 'income' }),
      candidate({ id: 'd', accountId: OTHER_ACC }),
    ];
    expect(resolveCrossSourceMatches([row(1)], cands, ACC, 'ofx').get(1)?.decision).toBe('new');
  });

  it('conta inferida em outra conta ainda casa', () => {
    const inferred = candidate({ id: 'w', accountId: OTHER_ACC, accountInferred: true });
    expect(resolveCrossSourceMatches([row(1)], [inferred], ACC, 'ofx').get(1)?.decision).toBe('match');
  });

  it('≥2 candidatos ⇒ possible_match com a lista ordenada (menor Δ primeiro)', () => {
    const cands = [candidate({ id: 'far', occurredOn: '2026-12-21' }), candidate({ id: 'near', occurredOn: '2026-12-19' })];
    const result = resolveCrossSourceMatches([row(1)], cands, ACC, 'ofx').get(1)!;
    expect(result.decision).toBe('possible_match');
    expect(result.candidates.map((c) => c.candidate.id)).toEqual(['near', 'far']);
    expect(result.matchedTransactionId).toBe('near');
  });

  it('atribuição gulosa: um existente casa com no máximo uma linha', () => {
    const result = resolveCrossSourceMatches(
      [row(1, { occurredOn: '2026-12-20' }), row(2, { occurredOn: '2026-12-18' })],
      [candidate({ id: 'w1', occurredOn: '2026-12-18' })],
      ACC,
      'ofx',
    );
    expect(result.get(2)).toMatchObject({ decision: 'match', matchedTransactionId: 'w1' });
    expect(result.get(1)).toMatchObject({ decision: 'new' });
  });

  it('correção B2: casa com lançamento de import anterior de OUTRO formato', () => {
    const csvTx = candidate({ id: 'csv', source: 'import_csv', importFingerprint: 'f'.repeat(64), occurredOn: '2026-12-19' });
    expect(resolveCrossSourceMatches([row(1)], [csvTx], ACC, 'ofx').get(1)?.decision).toBe('match');
  });

  it('lançamento que já tem chave do mesmo formato não casa (outro FITID = outro lançamento)', () => {
    const ofxTx = candidate({ id: 'ofx', source: 'import_ofx', fitid: 'OUTRO', occurredOn: '2026-12-19' });
    expect(resolveCrossSourceMatches([row(1)], [ofxTx], ACC, 'ofx').get(1)?.decision).toBe('new');
    const csvTx = candidate({ id: 'csv', source: 'import_csv', importFingerprint: 'f'.repeat(64), occurredOn: '2026-12-19' });
    expect(resolveCrossSourceMatches([row(1, { fitid: null })], [csvTx], ACC, 'csv').get(1)?.decision).toBe('new');
  });

  it('isConfidentMatch', () => {
    expect(isConfidentMatch({ deltaDays: 1, similarity: 0 })).toBe(true);
    expect(isConfidentMatch({ deltaDays: 3, similarity: 0.5 })).toBe(true);
    expect(isConfidentMatch({ deltaDays: 2, similarity: 0.49 })).toBe(false);
  });
});

describe('describeUniqueViolation', () => {
  it('traduz 23505 (inclusive embrulhado em cause) e ignora outros erros', () => {
    const wrapped = { message: 'Failed query', cause: { code: '23505', constraint: 'transactions_account_fitid_uq' } };
    expect(describeUniqueViolation(wrapped)).toEqual({
      constraint: 'transactions_account_fitid_uq',
      message: 'Este lançamento do extrato (FITID) já existe nesta conta.',
    });
    expect(describeUniqueViolation({ code: '23505' })?.message).toBe('Registro duplicado.');
    expect(describeUniqueViolation({ code: '23503' })).toBeNull();
    expect(describeUniqueViolation(new Error('x'))).toBeNull();
  });
});
