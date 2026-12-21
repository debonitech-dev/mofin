import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  MAX_BODY_BYTES,
  createAccountSchema,
  resolveAmountCentsValue,
  resolveSignedAmountCentsValue,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeAccount } from '@/server/api/serialize';
import { createAccount, listAccounts } from '@/server/dal/accounts';

/** GET /api/v1/contas (escopo accounts:read) — lista contas/cartões da carteira, com saldo calculado. */
export const GET = apiRoute('v1.contas.list', 'accounts:read', async (_request, auth) => {
  const accounts = await listAccounts(auth.ctx);
  return apiSuccess({ data: accounts.map(serializeAccount), count: accounts.length });
});

/** POST /api/v1/contas (escopo accounts:write) — cria uma conta/cartão. */
export const POST = apiRoute('v1.contas.create', 'accounts:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;

  const parsed = createAccountSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  let initialBalanceCents: number | undefined;
  if (body.initial_balance !== undefined || body.initial_balance_cents !== undefined) {
    const resolved = resolveSignedAmountCentsValue(body.initial_balance, body.initial_balance_cents);
    if (resolved === null) return apiError(400, 'invalid_amount', 'initial_balance inválido.');
    initialBalanceCents = resolved;
  }

  let creditLimitCents: number | undefined;
  if (body.credit_limit !== undefined || body.credit_limit_cents !== undefined) {
    const resolved = resolveAmountCentsValue(body.credit_limit, body.credit_limit_cents);
    if (resolved === null) return apiError(400, 'invalid_amount', 'credit_limit inválido.');
    creditLimitCents = resolved;
  }

  const created = await createAccount(auth.ctx, {
    name: body.name,
    type: body.type,
    ...(body.currency ? { currency: body.currency.toUpperCase() } : {}),
    ...(initialBalanceCents !== undefined ? { initialBalanceCents } : {}),
    ...(creditLimitCents !== undefined ? { creditLimitCents } : {}),
    ...(body.closing_day !== undefined ? { closingDay: body.closing_day } : {}),
    ...(body.due_day !== undefined ? { dueDay: body.due_day } : {}),
    ...(body.is_default !== undefined ? { isDefault: body.is_default } : {}),
    ...(body.color !== undefined ? { color: body.color } : {}),
    ...(body.icon !== undefined ? { icon: body.icon } : {}),
  });

  return apiSuccess({ account: serializeAccount(created) }, 201);
});
