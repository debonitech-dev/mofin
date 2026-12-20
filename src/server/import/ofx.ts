/**
 * Parser de extratos em OFX.
 *
 * Cobre os dois formatos usados por bancos brasileiros:
 * - SGML antigo (OFXHEADER:100): tags de agregado (`<STMTTRN>`) fechadas
 *   normalmente, mas tags de dado (`<FITID>`, `<DTPOSTED>`, `<TRNAMT>`,
 *   `<MEMO>`) sem fechamento — o valor vai até a próxima tag.
 * - OFX XML (versão 2.x): todas as tags fechadas normalmente.
 *
 * A extração de campos funciona para os dois formatos: o valor é tudo que
 * vem depois de `<TAG>` até o próximo `<` (seja o início da próxima tag de
 * dado, seja a tag de fechamento `</TAG>`).
 */

import { parseBRL } from '@/lib/money';
import type { ParsedRowBase } from './csv';
import { decodeBuffer } from './encoding';

export interface OfxParsedRow extends ParsedRowBase {
  fitid: string;
}

/** Parseia um arquivo OFX (buffer bruto, ou já decodificado em texto) para `OfxParsedRow[]`. */
export function parseOfx(input: Buffer | string): OfxParsedRow[] {
  const text = typeof input === 'string' ? input : decodeBuffer(input);

  const blocks = [...text.matchAll(/<STMTTRN>([\s\S]*?)<\/STMTTRN>/gi)];
  if (blocks.length === 0) {
    throw new Error('OFX inválido: nenhuma transação (<STMTTRN>) encontrada');
  }

  return blocks.map((match, index) => parseTransaction(match[1] ?? '', index + 1));
}

function parseTransaction(block: string, transactionNumber: number): OfxParsedRow {
  const dtposted = extractField(block, 'DTPOSTED');
  const trnamt = extractField(block, 'TRNAMT');
  const fitid = extractField(block, 'FITID');
  const memo = extractField(block, 'MEMO') ?? extractField(block, 'NAME');

  if (!dtposted) {
    throw new Error(`OFX: DTPOSTED ausente na transação ${transactionNumber}`);
  }
  if (!trnamt) {
    throw new Error(`OFX: TRNAMT ausente na transação ${transactionNumber}`);
  }
  if (!fitid) {
    throw new Error(`OFX: FITID ausente na transação ${transactionNumber}`);
  }
  if (!memo) {
    throw new Error(`OFX: MEMO/NAME ausente na transação ${transactionNumber}`);
  }

  const occurredOn = parseOfxDate(dtposted, transactionNumber);
  const signedCents = parseOfxAmount(trnamt, transactionNumber);
  const type: 'expense' | 'income' = signedCents < 0 ? 'expense' : 'income';

  return {
    occurredOn,
    amountCents: Math.abs(signedCents),
    type,
    description: memo,
    fitid,
  };
}

function extractField(block: string, tag: string): string | undefined {
  const regex = new RegExp(`<${tag}>\\s*([^<\\r\\n]*)`, 'i');
  const value = regex.exec(block)?.[1]?.trim();
  return value ? value : undefined;
}

function parseOfxDate(raw: string, transactionNumber: number): Date {
  const match = /^(\d{4})(\d{2})(\d{2})/.exec(raw.trim());
  if (!match) {
    throw new Error(`OFX: DTPOSTED inválido "${raw}" na transação ${transactionNumber}`);
  }
  const [, year, month, day] = match;
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
}

function parseOfxAmount(raw: string, transactionNumber: number): number {
  let cents: number;
  try {
    cents = parseBRL(raw.trim());
  } catch {
    throw new Error(`OFX: TRNAMT inválido "${raw}" na transação ${transactionNumber}`);
  }
  if (cents === 0) {
    throw new Error(`OFX: TRNAMT zero na transação ${transactionNumber}`);
  }
  return cents;
}
