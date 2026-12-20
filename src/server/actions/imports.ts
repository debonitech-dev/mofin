'use server';

import Papa from 'papaparse';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireWalletContext } from '@/server/dal/context';
import {
  commitImportBatch,
  createImportBatch,
  discardImportBatch,
  ImportError,
  setImportRowDecision,
  undoImportBatch,
} from '@/server/dal/imports';
import { deleteCsvImportPreset, saveCsvImportPreset, type CsvImportPreset } from '@/server/dal/importPresets';
import { decodeBuffer } from '@/server/import/encoding';
import { createRateLimiter } from '@/server/security/ratelimit';

/**
 * Server Actions de `/importar` (T3.1, §3.2, §5.3): `requireWalletContext()`
 * → zod → DAL de T2.4 (`dal/imports.ts`, não editado aqui). Nenhuma action
 * aceita `walletId` do cliente.
 *
 * Mapeamento de colunas CSV: em vez de alterar `server/import/csv.ts` (fora
 * do escopo desta tarefa), o arquivo enviado é relido aqui com Papaparse e
 * reescrito com os cabeçalhos canônicos que `parseCsv` já reconhece
 * ("Data"/"Descricao"/"Valor" ou "Debito"/"Credito") antes de chamar
 * `createImportBatch`.
 */

const writeLimiter = createRateLimiter({
  name: 'action-imports',
  limit: 60,
  window: '1 h',
  mode: 'fail-open',
});

/** AC8: upload ≤ 2 MB. */
const MAX_FILE_BYTES = 2 * 1024 * 1024;

const uuidSchema = z.uuid();
const formatSchema = z.enum(['csv', 'ofx']);

const csvMappingSchema = z
  .object({
    dateColumn: z.string().trim().min(1),
    descriptionColumn: z.string().trim().min(1),
    mode: z.enum(['single', 'split']),
    amountColumn: z.string().trim().min(1).optional(),
    debitColumn: z.string().trim().min(1).optional(),
    creditColumn: z.string().trim().min(1).optional(),
    invertAmountSign: z.boolean().optional().default(false),
  })
  .refine(
    (v) => (v.mode === 'single' ? Boolean(v.amountColumn) : Boolean(v.debitColumn && v.creditColumn)),
    { message: 'Mapeamento de colunas incompleto.' },
  );

export type CsvMapping = z.infer<typeof csvMappingSchema>;

const presetSchema = z.object({
  name: z.string().trim().min(1, 'Dê um nome ao preset.').max(60, 'Nome muito longo.'),
  dateColumn: z.string().trim().min(1),
  descriptionColumn: z.string().trim().min(1),
  mode: z.enum(['single', 'split']),
  amountColumn: z.string().trim().min(1).optional(),
  debitColumn: z.string().trim().min(1).optional(),
  creditColumn: z.string().trim().min(1).optional(),
  invertAmountSign: z.boolean().optional().default(false),
});

function invertSign(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '') return trimmed;
  return trimmed.startsWith('-') ? trimmed.slice(1) : `-${trimmed}`;
}

/**
 * Reescreve o CSV com cabeçalhos canônicos a partir do mapeamento escolhido
 * pelo usuário. `parseCsv` (T1.3) resolve "Data"→data, "Descricao"→descricao,
 * "Valor"→valor, "Debito"→debito, "Credito"→credito por nome normalizado —
 * ver `server/import/csv.ts` `DATE_ALIASES`/`DESCRIPTION_ALIASES`/etc.
 */
function remapCsv(text: string, mapping: CsvMapping): string {
  const parsed = Papa.parse<Record<string, string>>(text.trim(), {
    header: true,
    skipEmptyLines: true,
    delimiter: '',
  });
  if (parsed.errors.length > 0) {
    throw new ImportError('parse_error', `CSV inválido: ${parsed.errors[0]!.message}`);
  }

  const headers = parsed.meta.fields ?? [];
  const required =
    mapping.mode === 'single'
      ? [mapping.dateColumn, mapping.descriptionColumn, mapping.amountColumn!]
      : [mapping.dateColumn, mapping.descriptionColumn, mapping.debitColumn!, mapping.creditColumn!];
  for (const column of required) {
    if (!headers.includes(column)) {
      throw new ImportError('parse_error', `Coluna "${column}" não encontrada no arquivo.`);
    }
  }

  const columns = mapping.mode === 'single' ? ['Data', 'Descricao', 'Valor'] : ['Data', 'Descricao', 'Debito', 'Credito'];
  const rows = parsed.data.map((row) => {
    if (mapping.mode === 'single') {
      const raw = row[mapping.amountColumn!] ?? '';
      return [row[mapping.dateColumn] ?? '', row[mapping.descriptionColumn] ?? '', mapping.invertAmountSign ? invertSign(raw) : raw];
    }
    return [
      row[mapping.dateColumn] ?? '',
      row[mapping.descriptionColumn] ?? '',
      row[mapping.debitColumn!] ?? '',
      row[mapping.creditColumn!] ?? '',
    ];
  });

  return Papa.unparse({ fields: columns, data: rows });
}

// ---------------------------------------------------------------------------
// Criação da prévia (upload)
// ---------------------------------------------------------------------------

export type CreateImportState =
  | { status: 'idle' }
  | { status: 'error'; message: string }
  | { status: 'ok'; batchId: string };

export async function createImportBatchAction(
  _prev: CreateImportState,
  formData: FormData,
): Promise<CreateImportState> {
  const ctx = await requireWalletContext();

  const accountId = uuidSchema.safeParse(formData.get('accountId'));
  if (!accountId.success) return { status: 'error', message: 'Selecione a conta de destino.' };
  const format = formatSchema.safeParse(formData.get('format'));
  if (!format.success) return { status: 'error', message: 'Selecione um arquivo CSV ou OFX.' };

  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) {
    return { status: 'error', message: 'Selecione um arquivo.' };
  }
  if (file.size > MAX_FILE_BYTES) {
    return {
      status: 'error',
      message: 'Arquivo maior que 2 MB. Divida o extrato em arquivos menores (ex.: por mês).',
    };
  }

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    let content: Buffer | string = buffer;

    if (format.data === 'csv') {
      const rawMapping = formData.get('mapping');
      const mappingParsed = csvMappingSchema.safeParse(
        typeof rawMapping === 'string' && rawMapping.length > 0 ? JSON.parse(rawMapping) : null,
      );
      if (!mappingParsed.success) {
        return { status: 'error', message: 'Mapeie as colunas do arquivo antes de importar.' };
      }
      content = remapCsv(decodeBuffer(buffer), mappingParsed.data);

      const presetName = String(formData.get('presetName') ?? '').trim();
      if (presetName) {
        const preset: CsvImportPreset = {
          name: presetName,
          delimiter: ';',
          dateColumn: mappingParsed.data.dateColumn,
          descriptionColumn: mappingParsed.data.descriptionColumn,
          amountColumn: mappingParsed.data.amountColumn,
          debitColumn: mappingParsed.data.debitColumn,
          creditColumn: mappingParsed.data.creditColumn,
          invertAmountSign: mappingParsed.data.invertAmountSign,
        };
        await saveCsvImportPreset(ctx, accountId.data, preset);
      }
    }

    const preview = await createImportBatch(ctx, { accountId: accountId.data, format: format.data, content });
    revalidatePath('/importar');
    return { status: 'ok', batchId: preview.batch.id };
  } catch (error) {
    if (error instanceof ImportError) return { status: 'error', message: error.message };
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível importar o arquivo.',
    };
  }
}

// ---------------------------------------------------------------------------
// Presets de mapeamento CSV
// ---------------------------------------------------------------------------

export async function saveImportPresetAction(
  accountId: string,
  preset: z.infer<typeof presetSchema>,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = uuidSchema.safeParse(accountId);
  const parsed = presetSchema.safeParse(preset);
  if (!id.success) return { ok: false, message: 'Conta não encontrada.' };
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  try {
    await saveCsvImportPreset(ctx, id.data, { ...parsed.data, delimiter: ';' });
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Não foi possível salvar o preset.' };
  }
  revalidatePath('/importar');
  return { ok: true };
}

export async function deleteImportPresetAction(
  accountId: string,
  name: string,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = uuidSchema.safeParse(accountId);
  if (!id.success || !name.trim()) return { ok: false, message: 'Preset não encontrado.' };

  try {
    await deleteCsvImportPreset(ctx, id.data, name);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Não foi possível remover o preset.' };
  }
  revalidatePath('/importar');
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Revisão (camada 3)
// ---------------------------------------------------------------------------

const setDecisionSchema = z.object({
  batchId: uuidSchema,
  rowId: uuidSchema,
  decision: z.enum(['new', 'match', 'skip']),
  matchedTransactionId: uuidSchema.optional(),
  categoryId: z.union([uuidSchema, z.null()]).optional(),
});

export async function setImportRowDecisionAction(
  input: z.infer<typeof setDecisionSchema>,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const parsed = setDecisionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    await setImportRowDecision(ctx, parsed.data);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Não foi possível atualizar a linha.' };
  }
  revalidatePath(`/importar/${parsed.data.batchId}`);
  return { ok: true };
}

export type CommitImportState =
  | { status: 'error'; message: string }
  | { status: 'committed'; inserted: number; matched: number; duplicates: number }
  | { status: 'needs_review'; rowIds: string[] };

export async function commitImportBatchAction(batchId: string): Promise<CommitImportState> {
  const ctx = await requireWalletContext();
  const id = uuidSchema.safeParse(batchId);
  if (!id.success) return { status: 'error', message: 'Importação não encontrada.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const result = await commitImportBatch(ctx, id.data);
    revalidatePath('/lancamentos');
    revalidatePath('/contas');
    revalidatePath(`/importar/${id.data}`);
    revalidatePath('/importar');
    if (result.status === 'committed') {
      return {
        status: 'committed',
        inserted: result.insertedTransactionIds.length,
        matched: result.matchedTransactionIds.length,
        duplicates: result.duplicates,
      };
    }
    return { status: 'needs_review', rowIds: result.rowIds };
  } catch (error) {
    return {
      status: 'error',
      message: error instanceof Error ? error.message : 'Não foi possível confirmar a importação.',
    };
  }
}

export async function discardImportBatchAction(batchId: string): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = uuidSchema.safeParse(batchId);
  if (!id.success) return { ok: false, message: 'Importação não encontrada.' };

  try {
    await discardImportBatch(ctx, id.data);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Não foi possível descartar a importação.' };
  }
  revalidatePath('/importar');
  return { ok: true };
}

export async function undoImportBatchAction(batchId: string): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = uuidSchema.safeParse(batchId);
  if (!id.success) return { ok: false, message: 'Importação não encontrada.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    await undoImportBatch(ctx, id.data);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Não foi possível desfazer a importação.' };
  }
  revalidatePath('/lancamentos');
  revalidatePath('/contas');
  revalidatePath(`/importar/${id.data}`);
  revalidatePath('/importar');
  return { ok: true };
}
