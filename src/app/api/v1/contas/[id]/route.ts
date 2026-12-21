import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiNotFound, apiSuccess } from '@/server/api/respond';
import {
  MAX_BODY_BYTES,
  idParamSchema,
  patchAccountSchema,
  resolveAmountCentsValue,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeAccount } from '@/server/api/serialize';
import { archiveAccount, getAccount, updateAccount } from '@/server/dal/accounts';

/** GET /api/v1/contas/{id} (escopo accounts:read). */
export const GET = apiRoute<{ id: string }>('v1.contas.get', 'accounts:read', async (_request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const account = await getAccount(auth.ctx, idParsed.data.id);
  if (!account) return apiNotFound();
  return apiSuccess({ account: serializeAccount(account) });
});

/** PATCH /api/v1/contas/{id} (escopo accounts:write) — edita campos de uma conta/cartão existente. */
export const PATCH = apiRoute<{ id: string }>('v1.contas.update', 'accounts:write', async (request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = patchAccountSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  let creditLimitCents: number | null | undefined;
  if (body.credit_limit !== undefined || body.credit_limit_cents !== undefined) {
    if (body.credit_limit === null || body.credit_limit_cents === null) {
      creditLimitCents = null;
    } else {
      const resolved = resolveAmountCentsValue(body.credit_limit, body.credit_limit_cents);
      if (resolved === null) return apiError(400, 'invalid_amount', 'credit_limit inválido.');
      creditLimitCents = resolved;
    }
  }

  try {
    await updateAccount(auth.ctx, idParsed.data.id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.type !== undefined ? { type: body.type } : {}),
      ...(body.currency !== undefined ? { currency: body.currency.toUpperCase() } : {}),
      ...(creditLimitCents !== undefined ? { creditLimitCents } : {}),
      ...(body.closing_day !== undefined ? { closingDay: body.closing_day } : {}),
      ...(body.due_day !== undefined ? { dueDay: body.due_day } : {}),
      ...(body.is_default !== undefined ? { isDefault: body.is_default } : {}),
      ...(body.color !== undefined ? { color: body.color } : {}),
      ...(body.icon !== undefined ? { icon: body.icon } : {}),
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'Conta não encontrada.') return apiNotFound();
    throw error;
  }

  const account = await getAccount(auth.ctx, idParsed.data.id);
  return apiSuccess({ account: account ? serializeAccount(account) : { id: idParsed.data.id } });
});

/** DELETE /api/v1/contas/{id} (escopo accounts:write) — arquivamento soft, mantém histórico de lançamentos. */
export const DELETE = apiRoute<{ id: string }>('v1.contas.archive', 'accounts:write', async (_request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const current = await getAccount(auth.ctx, idParsed.data.id);
  if (!current) return apiNotFound();
  if (current.archivedAt) return apiError(409, 'already_archived', 'Conta já arquivada.');

  await archiveAccount(auth.ctx, idParsed.data.id);
  return apiSuccess({ archived: true });
});
