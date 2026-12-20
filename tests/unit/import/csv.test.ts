import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCsv } from '@/server/import/csv';

const fixturesDir = path.join(process.cwd(), 'tests/fixtures/csv');

function loadFixture(name: string): Buffer {
  return fs.readFileSync(path.join(fixturesDir, name));
}

describe('parseCsv', () => {
  it('parseia CSV com delimitador ";" e vírgula decimal, valor único com sinal', () => {
    const rows = parseCsv(loadFixture('semicolon-decimal-comma.csv'));
    expect(rows).toHaveLength(3);

    expect(rows[0]).toMatchObject({
      amountCents: 4500,
      type: 'expense',
      description: 'COMPRA CARTAO 1234 PADARIA',
    });
    expect(rows[0]!.occurredOn.toISOString()).toBe('2026-12-18T00:00:00.000Z');

    expect(rows[1]).toMatchObject({ amountCents: 320050, type: 'income' });

    // Duas linhas idênticas (mesma data/valor/descrição) devem ambas aparecer —
    // dedup por occurrence_index é responsabilidade de outra camada (§5.1), não do parser.
    expect(rows[2]).toMatchObject({ amountCents: 4500, type: 'expense' });
  });

  it('parseia CSV com colunas de débito/crédito separadas', () => {
    const rows = parseCsv(loadFixture('debit-credit-columns.csv'));
    expect(rows).toHaveLength(3);

    expect(rows[0]).toMatchObject({ amountCents: 12090, type: 'expense' });
    expect(rows[1]).toMatchObject({ amountCents: 50000, type: 'income' });
    expect(rows[2]).toMatchObject({ amountCents: 3875, type: 'expense' });
  });

  it('parseia CSV com BOM UTF-8', () => {
    const rows = parseCsv(loadFixture('bom-utf8.csv'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      amountCents: 2990,
      type: 'expense',
      description: 'ASSINATURA STREAMING',
    });
  });

  it('rejeita CSV sem coluna de valor reconhecível', () => {
    expect(() => parseCsv(loadFixture('no-value-column.csv'))).toThrow(/coluna de valor/);
  });

  it('rejeita linha com descrição ausente', () => {
    expect(() => parseCsv(loadFixture('missing-description.csv'))).toThrow(
      /descrição ausente na linha 2/,
    );
  });

  it('rejeita arquivo vazio', () => {
    expect(() => parseCsv(Buffer.from(''))).toThrow(/vazio/);
  });

  it('rejeita CSV com apenas cabeçalho (sem linhas de dados)', () => {
    expect(() => parseCsv(Buffer.from('Data;Descricao;Valor\n'))).toThrow(
      /sem linhas de dados/,
    );
  });

  it('rejeita data em formato inválido', () => {
    const csv = 'Data;Descricao;Valor\n15-Dez-2026;TESTE;-10,00\n';
    expect(() => parseCsv(Buffer.from(csv))).toThrow(/data inválida/);
  });

  it('rejeita valor em formato inválido', () => {
    const csv = 'Data;Descricao;Valor\n10/12/2026;TESTE;abc\n';
    expect(() => parseCsv(Buffer.from(csv))).toThrow(/valor inválido/);
  });

  it('rejeita linha com débito e crédito preenchidos ao mesmo tempo', () => {
    const csv = 'Data;Descricao;Debito;Credito\n10/12/2026;TESTE;10,00;20,00\n';
    expect(() => parseCsv(Buffer.from(csv))).toThrow(/débito\/crédito/);
  });

  it('rejeita valor zero', () => {
    const csv = 'Data;Descricao;Valor\n10/12/2026;TESTE;0,00\n';
    expect(() => parseCsv(Buffer.from(csv))).toThrow(/zero/);
  });
});
