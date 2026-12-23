import { apiRoute } from '@/server/api/bearer';
import { resolveInvoiceAccount } from '@/server/api/invoices';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  faturaAtualQuerySchema,
  searchParamsToObject,
  todayIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeCardInvoice, serializeInvoiceWarning } from '@/server/api/serialize';
import { getCurrentCardInvoice, listRecurringOverlapWarnings } from '@/server/dal/cardInvoices';

/**
 * GET /api/v1/faturas/atual?account|account_id (escopo invoices:read) —
 * fatura aberta corrente do cartão com o total parcial, mais as faturas
 * fechadas aguardando pagamento (`pending_payment`).
 */
export const GET = apiRoute('v1.faturas.atual', 'invoices:read', async (request, auth) => {
  const parsed = faturaAtualQuerySchema.safeParse(
    searchParamsToObject(request.nextUrl.searchParams),
  );
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));

  const resolved = await resolveInvoiceAccount(auth.ctx, parsed.data);
  if (!resolved.ok) return resolved.response;

  const today = todayIso();
  const { current, pendingPayment } = await getCurrentCardInvoice(
    auth.ctx,
    resolved.account.id,
    today,
  );
  const warnings = await listRecurringOverlapWarnings(auth.ctx, resolved.account.name);
  return apiSuccess({
    today,
    invoice: current ? serializeCardInvoice(current, today) : null,
    pending_payment: pendingPayment.map((i) => serializeCardInvoice(i, today)),
    warnings: warnings.map(serializeInvoiceWarning),
  });
});
