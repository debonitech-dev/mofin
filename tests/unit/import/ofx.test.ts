import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseOfx } from '@/server/import/ofx';

const fixturesDir = path.join(process.cwd(), 'tests/fixtures/ofx');

function loadFixture(name: string): Buffer {
  return fs.readFileSync(path.join(fixturesDir, name));
}

describe('parseOfx', () => {
  it('parseia OFX XML (versão 2.x)', () => {
    const rows = parseOfx(loadFixture('xml.ofx'));
    expect(rows).toHaveLength(2);

    expect(rows[0]).toMatchObject({
      amountCents: 4500,
      type: 'expense',
      description: 'COMPRA CARTAO PADARIA TESTE',
      fitid: '2026121500001',
    });
    expect(rows[0]!.occurredOn.toISOString()).toBe('2026-12-15T00:00:00.000Z');

    expect(rows[1]).toMatchObject({
      amountCents: 150000,
      type: 'income',
      description: 'SALARIO DEZEMBRO',
      fitid: '2026121800002',
    });
  });

  it('parseia OFX SGML antigo em Latin-1, com acentos no MEMO', () => {
    const rows = parseOfx(loadFixture('sgml-latin1.ofx'));
    expect(rows).toHaveLength(2);

    expect(rows[0]).toMatchObject({
      amountCents: 3890,
      type: 'expense',
      description: 'PADARIA SÃO JOÃO',
      fitid: '2026121600010',
    });
    expect(rows[1]).toMatchObject({
      amountCents: 12000,
      type: 'expense',
      description: 'FARMÁCIA AÇAÍ SAÚDE',
      fitid: '2026121700011',
    });
  });

  it('rejeita arquivo corrompido sem nenhuma transação', () => {
    expect(() => parseOfx(loadFixture('corrupted.ofx'))).toThrow(/nenhuma transação/);
  });

  it('rejeita transação sem FITID', () => {
    expect(() => parseOfx(loadFixture('missing-fitid.ofx'))).toThrow(/FITID ausente/);
  });

  it('rejeita TRNAMT inválido', () => {
    const ofx = `<OFX><STMTTRN><DTPOSTED>20261215<TRNAMT>abc<FITID>1<MEMO>teste</STMTTRN></OFX>`;
    expect(() => parseOfx(Buffer.from(ofx))).toThrow(/TRNAMT inválido/);
  });

  it('rejeita DTPOSTED inválido', () => {
    const ofx = `<OFX><STMTTRN><DTPOSTED>notadate<TRNAMT>-10.00<FITID>1<MEMO>teste</STMTTRN></OFX>`;
    expect(() => parseOfx(Buffer.from(ofx))).toThrow(/DTPOSTED inválido/);
  });
});
