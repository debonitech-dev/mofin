import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  MAX_BODY_BYTES,
  addToIsoDate,
  billsQuerySchema,
  createBillSchema,
  isOccurredOnInRange,
  resolveAmountCents,
  searchParamsToObject,
  todayIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeBill } from '@/server/api/serialize';
import { createBill, createRecurringBill, getBill, listBills } from '@/server/dal/bills';
import { type CategoryRef, findCategoryById, resolveCategoryByName } from '@/server/dal/apiV1';

/**
 * GET /api/v1/bills?status=pending|paid|overdue|canceled|all&due_within_days=
 * (escopo bills:read). Mesmo contrato de `/api/v1/pendencias` (§3.3) —
 * mantido também sob o nome em inglês do contrato original.
 */
export const GET = apiRoute('v1.bills.list', 'bills:read', async (request, auth) => {
  const parsed = billsQuerySchema.safeParse(searchParamsToObject(request.nextUrl.searchParams));
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));

  const today = todayIso();
  const q = parsed.data;
  const bills = await listBills(auth.ctx, {
    status: q.status,
    today,
    limit: q.limit,
    ...(q.due_within_days !== undefined ? { dueUntil: addToIsoDate(today, { days: q.due_within_days }) } : {}),
  });

  return apiSuccess({
    today,
    data: bills.map((b) => serializeBill(b, today)),
    count: bills.length,
    total_cents: bills.reduce((sum, b) => sum + b.amountCents, 0),
  });
});

/**
 * POST /api/v1/bills (escopo bills:write) — cria uma conta a pagar
 * (`status='pending'`). `amount`/`amount_cents` e `category`/`category_id`
 * seguem a mesma convenção de `POST /api/v1/lancamentos` (exatamente um dos
 * dois). Categoria não encontrada por nome não bloqueia a criação — fica
 * sem categoria (`needs_review`), com sugestões na resposta.
 */
export const POST = apiRoute('v1.bills.create', 'bills:write', async (request, auth) => {
  const { ctx } = auth;
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;

  const parsed = createBillSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  const amountCents = resolveAmountCents(body);
  if (amountCents === null) {
    return apiError(400, 'invalid_amount', 'Valor inválido: deve ser positivo e no máximo 10000000.00.');
  }

  const today = todayIso();
  if (!isOccurredOnInRange(body.due_date, today)) {
    return apiError(400, 'invalid_date', 'due_date deve estar entre hoje−3 anos e hoje+1 ano.');
  }

  let category: CategoryRef | null = null;
  let suggestions: CategoryRef[] = [];
  if (body.category_id) {
    category = await findCategoryById(ctx, body.category_id, 'expense');
    if (!category) return apiError(422, 'category_not_found', 'category_id não encontrada para despesa.');
  } else if (body.category) {
    const resolved = await resolveCategoryByName(ctx, body.category, 'expense');
    if (resolved.status === 'matched') category = resolved.category;
    else suggestions = resolved.suggestions;
  }

  const billFields = {
    description: body.description,
    amountCents,
    dueDate: body.due_date,
    categoryId: category?.id ?? null,
    accountId: body.account_id ?? null,
    autoPay: body.auto_pay ?? false,
  };

  let created;
  let recurrence: { recurrence_id: string; occurrences_created: number } | undefined;
  try {
    if (body.recurrence) {
      const result = await createRecurringBill(ctx, { ...billFields, recurrence: body.recurrence });
      created = result.first;
      recurrence = { recurrence_id: result.recurrenceId, occurrences_created: result.occurrencesCreated };
    } else {
      created = await createBill(ctx, billFields);
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'Conta não encontrada.') {
      return apiError(422, 'account_not_found', 'account_id não encontrada.');
    }
    throw error;
  }

  const view = await getBill(ctx, created.id, today);

  return apiSuccess(
    {
      bill: view ? serializeBill(view, today) : { id: created.id },
      category_status: category ? 'matched' : 'needs_review',
      category_suggestions: category ? [] : suggestions,
      ...(recurrence ?? {}),
    },
    201,
  );
});
