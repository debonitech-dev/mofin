import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, createDebtSchema, resolveAmountCentsValue, zodErrorMessage } from '@/server/api/schemas';
import { serializeDebt } from '@/server/api/serialize';
import { createDebt, DebtFieldError, getDebt, listDebts } from '@/server/dal/debts';

/** GET /api/v1/dividas (escopo debts:read) — lista dívidas ativas com saldo devedor. */
export const GET = apiRoute('v1.dividas.list', 'debts:read', async (_request, auth) => {
  const debts = await listDebts(auth.ctx);
  return apiSuccess({ data: debts.map(serializeDebt), count: debts.length });
});

/** POST /api/v1/dividas (escopo debts:write) — cria a dívida, sua categoria dedicada e a primeira parcela. */
export const POST = apiRoute('v1.dividas.create', 'debts:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;

  const parsed = createDebtSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  const totalAmountCents = resolveAmountCentsValue(body.target, body.target_cents);
  if (totalAmountCents === null) return apiError(400, 'invalid_amount', 'target inválido.');

  let monthlyAmountCents: number | null = null;
  if (body.monthly_amount !== undefined || body.monthly_amount_cents !== undefined) {
    monthlyAmountCents = resolveAmountCentsValue(body.monthly_amount, body.monthly_amount_cents);
    if (monthlyAmountCents === null) return apiError(400, 'invalid_amount', 'monthly_amount inválido.');
  }

  let boostAmountCents: number | null = null;
  if (body.boost_amount !== undefined || body.boost_amount_cents !== undefined) {
    boostAmountCents = resolveAmountCentsValue(body.boost_amount, body.boost_amount_cents);
    if (boostAmountCents === null) return apiError(400, 'invalid_amount', 'boost_amount inválido.');
  }

  try {
    const created = await createDebt(auth.ctx, {
      name: body.name,
      totalAmountCents,
      targetDate: body.target_date ?? null,
      monthlyAmountCents,
      dueDay: body.due_day,
      boostMonths: body.boost_months ?? null,
      boostAmountCents,
      accountId: body.account_id ?? null,
      firstDueDate: body.first_due_date ?? null,
    });
    const debt = await getDebt(auth.ctx, created.id);
    return apiSuccess({ debt: serializeDebt(debt!) }, 201);
  } catch (error) {
    if (error instanceof DebtFieldError) {
      return apiError(error.code === 'invalid_transition' ? 409 : 400, error.code, error.message);
    }
    if (error instanceof Error) return apiError(422, 'invalid_debt', error.message);
    throw error;
  }
});
