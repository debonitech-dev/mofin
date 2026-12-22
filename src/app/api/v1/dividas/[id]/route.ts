import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiNotFound, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, idParamSchema, patchDebtSchema, resolveAmountCentsValue, zodErrorMessage } from '@/server/api/schemas';
import { serializeDebt } from '@/server/api/serialize';
import { archiveDebt, DebtFieldError, getDebt, hardDeleteDebt, updateDebt } from '@/server/dal/debts';

/** GET /api/v1/dividas/{id} (escopo debts:read). */
export const GET = apiRoute<{ id: string }>('v1.dividas.get', 'debts:read', async (_request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const debt = await getDebt(auth.ctx, idParsed.data.id);
  if (!debt) return apiNotFound();
  return apiSuccess({ debt: serializeDebt(debt) });
});

/** PATCH /api/v1/dividas/{id} (escopo debts:write) — categoria dedicada não muda; mudar prazo/parcela recalcula o outro lado do plano. */
export const PATCH = apiRoute<{ id: string }>('v1.dividas.update', 'debts:write', async (request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = patchDebtSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  let monthlyAmountCents: number | undefined;
  if (body.monthly_amount !== undefined || body.monthly_amount_cents !== undefined) {
    const resolved = resolveAmountCentsValue(body.monthly_amount, body.monthly_amount_cents);
    if (resolved === null) return apiError(400, 'invalid_amount', 'monthly_amount inválido.');
    monthlyAmountCents = resolved;
  }

  let boostAmountCents: number | null | undefined;
  if (body.boost_amount !== undefined || body.boost_amount_cents !== undefined) {
    const resolved = resolveAmountCentsValue(body.boost_amount, body.boost_amount_cents);
    if (resolved === null) return apiError(400, 'invalid_amount', 'boost_amount inválido.');
    boostAmountCents = resolved;
  } else if (body.boost_months !== undefined && body.boost_months.length === 0) {
    boostAmountCents = null;
  }

  try {
    await updateDebt(auth.ctx, idParsed.data.id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.due_day !== undefined ? { dueDay: body.due_day } : {}),
      // target_date e monthly_amount(_cents) são mutuamente exclusivos (zod refine);
      // escolher um explicitamente recalcula o outro no plano da dívida.
      ...(body.target_date !== undefined ? { targetDate: body.target_date, monthlyAmountCents: null } : {}),
      ...(monthlyAmountCents !== undefined ? { monthlyAmountCents, targetDate: null } : {}),
      ...(body.boost_months !== undefined ? { boostMonths: body.boost_months.length > 0 ? body.boost_months : null } : {}),
      ...(boostAmountCents !== undefined ? { boostAmountCents } : {}),
      ...(body.account_id !== undefined ? { accountId: body.account_id } : {}),
      ...(body.first_due_date !== undefined ? { firstDueDate: body.first_due_date } : {}),
    });
    const debt = await getDebt(auth.ctx, idParsed.data.id);
    return apiSuccess({ debt: serializeDebt(debt!) });
  } catch (error) {
    if (error instanceof Error && error.message === 'Dívida não encontrada.') return apiNotFound();
    if (error instanceof DebtFieldError) {
      return apiError(error.code === 'invalid_transition' ? 409 : 400, error.code, error.message);
    }
    if (error instanceof Error) return apiError(422, 'invalid_debt', error.message);
    throw error;
  }
});

/**
 * DELETE /api/v1/dividas/{id} (escopo debts:write).
 * - Sem `?force=true`: arquivamento soft; a categoria e o histórico ficam intactos.
 * - Com `?force=true`: remove a dívida do banco. Tem pagamento lançado ⇒
 *   `409 has_linked_records` (apague os lançamentos antes, um a um).
 */
export const DELETE = apiRoute<{ id: string }>('v1.dividas.delete', 'debts:write', async (request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  if (request.nextUrl.searchParams.get('force') === 'true') {
    try {
      const result = await hardDeleteDebt(auth.ctx, idParsed.data.id);
      if (!result.ok) {
        return apiError(409, 'has_linked_records', `Dívida tem ${result.linkedCount} pagamento(s) vinculado(s). Apague-os antes.`);
      }
      return apiSuccess({ deleted: true });
    } catch (error) {
      if (error instanceof Error && error.message === 'Dívida não encontrada.') return apiNotFound();
      throw error;
    }
  }

  const current = await getDebt(auth.ctx, idParsed.data.id);
  if (!current) return apiNotFound();
  if (current.archivedAt) return apiError(409, 'already_archived', 'Dívida já arquivada.');

  await archiveDebt(auth.ctx, idParsed.data.id);
  return apiSuccess({ archived: true });
});
