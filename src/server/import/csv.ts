/**
 * Parser de extratos/faturas em CSV.
 *
 * Suporta: delimitador `;` ou `,` (auto-detectado), número BR com vírgula
 * decimal, BOM UTF-8/Latin-1 (via encoding.ts), e dois esquemas de colunas:
 * valor único com sinal, ou débito/crédito em colunas separadas.
 *
 * Mapeamento de colunas por preset de conta (Nubank, Inter, Itaú, BB) é P2 —
 * aqui a resolução de colunas é por nome de cabeçalho (normalizado, sem
 * acento), cobrindo os nomes mais comuns de extrato brasileiro.
 */

import Papa from 'papaparse';
import { parseBRL } from '@/lib/money';
import { decodeBuffer } from './encoding';

export interface ParsedRowBase {
  occurredOn: Date;
  amountCents: number;
  type: 'expense' | 'income';
  description: string;
}

export interface ParsedRow extends ParsedRowBase {
  fitid?: never;
}

interface ColumnMap {
  date: string;
  description: string;
  amount?: string;
  debit?: string;
  credit?: string;
}

const DATE_ALIASES = ['data', 'date', 'dt', 'dt lancamento', 'data lancamento', 'data da compra'];
const DESCRIPTION_ALIASES = [
  'descricao',
  'description',
  'historico',
  'memo',
  'lancamento',
  'title',
];
const AMOUNT_ALIASES = ['valor', 'amount', 'valor (r$)', 'valor r$', 'valor transacao'];
const DEBIT_ALIASES = ['debito', 'valor debito', 'saida'];
const CREDIT_ALIASES = ['credito', 'valor credito', 'entrada'];

/** Parseia um CSV (buffer bruto do arquivo, ou já decodificado em texto) para `ParsedRow[]`. */
export function parseCsv(input: Buffer | string): ParsedRow[] {
  const text = typeof input === 'string' ? input : decodeBuffer(input);
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new Error('CSV vazio: nenhum conteúdo encontrado');
  }

  const result = Papa.parse<Record<string, string>>(trimmed, {
    header: true,
    skipEmptyLines: true,
    delimiter: '',
  });

  if (result.errors.length > 0) {
    const first = result.errors[0]!;
    const line = typeof first.row === 'number' ? first.row + 2 : '?';
    throw new Error(`CSV inválido: ${first.message} (linha ${line})`);
  }

  const headers = result.meta.fields ?? [];
  if (headers.length === 0) {
    throw new Error('CSV inválido: não foi possível identificar o cabeçalho das colunas');
  }

  const columns = resolveColumns(headers);

  if (result.data.length === 0) {
    throw new Error('CSV sem linhas de dados (apenas cabeçalho)');
  }

  return result.data.map((row, index) => parseRow(row, columns, index));
}

function normalizeHeader(header: string): string {
  return header
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function findColumn(headers: string[], aliases: string[]): string | undefined {
  const byNormalized = new Map(headers.map((header) => [normalizeHeader(header), header]));
  for (const alias of aliases) {
    const match = byNormalized.get(alias);
    if (match !== undefined) {
      return match;
    }
  }
  return undefined;
}

function resolveColumns(headers: string[]): ColumnMap {
  const date = findColumn(headers, DATE_ALIASES);
  const description = findColumn(headers, DESCRIPTION_ALIASES);
  if (!date) {
    throw new Error('CSV: coluna de data não encontrada no cabeçalho');
  }
  if (!description) {
    throw new Error('CSV: coluna de descrição não encontrada no cabeçalho');
  }

  const amount = findColumn(headers, AMOUNT_ALIASES);
  const debit = findColumn(headers, DEBIT_ALIASES);
  const credit = findColumn(headers, CREDIT_ALIASES);

  if (!amount && !debit && !credit) {
    throw new Error(
      'CSV: nenhuma coluna de valor encontrada (nem valor único, nem débito/crédito)',
    );
  }

  return { date, description, amount, debit, credit };
}

function parseRow(row: Record<string, string>, columns: ColumnMap, index: number): ParsedRow {
  const lineNumber = index + 2; // +1 cabeçalho, +1 índice baseado em 1

  const rawDate = row[columns.date]?.trim();
  const rawDescription = row[columns.description]?.trim();
  if (!rawDate) {
    throw new Error(`CSV: data ausente na linha ${lineNumber}`);
  }
  if (!rawDescription) {
    throw new Error(`CSV: descrição ausente na linha ${lineNumber}`);
  }

  const occurredOn = parseDate(rawDate, lineNumber);
  const { amountCents, type } = parseAmount(row, columns, lineNumber);

  return { occurredOn, amountCents, type, description: rawDescription };
}

function parseDate(raw: string, lineNumber: number): Date {
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  if (br) {
    const [, day, month, year] = br;
    return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (iso) {
    const [, year, month, day] = iso;
    return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  }
  throw new Error(`CSV: data inválida "${raw}" na linha ${lineNumber}`);
}

function parseAmount(
  row: Record<string, string>,
  columns: ColumnMap,
  lineNumber: number,
): { amountCents: number; type: 'expense' | 'income' } {
  if (columns.amount) {
    const raw = row[columns.amount]?.trim();
    if (!raw) {
      throw new Error(`CSV: valor ausente na linha ${lineNumber}`);
    }
    const cents = parseAmountField(raw, lineNumber);
    if (cents === 0) {
      throw new Error(`CSV: valor zero na linha ${lineNumber}`);
    }
    return cents < 0
      ? { amountCents: Math.abs(cents), type: 'expense' }
      : { amountCents: cents, type: 'income' };
  }

  const rawDebit = columns.debit ? row[columns.debit]?.trim() : undefined;
  const rawCredit = columns.credit ? row[columns.credit]?.trim() : undefined;
  const hasDebit = Boolean(rawDebit);
  const hasCredit = Boolean(rawCredit);

  if (hasDebit === hasCredit) {
    throw new Error(
      `CSV: linha ${lineNumber} deve ter exatamente uma das colunas débito/crédito preenchida`,
    );
  }

  if (hasDebit) {
    return { amountCents: Math.abs(parseAmountField(rawDebit!, lineNumber)), type: 'expense' };
  }
  return { amountCents: Math.abs(parseAmountField(rawCredit!, lineNumber)), type: 'income' };
}

function parseAmountField(raw: string, lineNumber: number): number {
  try {
    return parseBRL(raw);
  } catch {
    throw new Error(`CSV: valor inválido "${raw}" na linha ${lineNumber}`);
  }
}
