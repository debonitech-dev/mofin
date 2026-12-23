import { apiRoute } from '@/server/api/bearer';
import { resolveInvoiceAccount } from '@/server/api/invoices';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  faturasQuerySchema,
  searchParamsToObject,
  todayIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeCardInvoice } from '@/server/api/serialize';
import { listCardInvoices } from '@/server/dal/cardInvoices';

/**
 * GET /api/v1/faturas?account|account_id&status=open|closed|paid|all&limit
 * (escopo invoices:read) — faturas de cartão, mais recentes primeiro. Sem
 * `account`/`account_id`, lista as de todos os cartões.
 */
export const GET = apiRoute('v1.faturas.list', 'invoices:read', async (request, auth) => {
  const parsed = faturasQuerySchema.safeParse(searchParamsToObject(request.nextUrl.searchParams));
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const q = parsed.data;

  let accountId: string | undefined;
  if (q.account || q.account_id) {
    const resolved = await resolveInvoiceAccount(auth.ctx, q, { requireActive: false });
    if (!resolved.ok) return resolved.response;
    accountId = resolved.account.id;
  }

  const today = todayIso();
  const invoices = await listCardInvoices(auth.ctx, {
    status: q.status,
    limit: q.limit,
    ...(accountId ? { accountId } : {}),
  });
  return apiSuccess({
    today,
    data: invoices.map((i) => serializeCardInvoice(i, today)),
    count: invoices.length,
  });
});
