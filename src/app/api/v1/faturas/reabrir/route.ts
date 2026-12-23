import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { resolveInvoiceAccount } from '@/server/api/invoices';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  MAX_BODY_BYTES,
  reabrirFaturaSchema,
  todayIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeCardInvoice } from '@/server/api/serialize';
import { reopenCardInvoice } from '@/server/dal/cardInvoices';

/**
 * POST /api/v1/faturas/reabrir (escopo invoices:write) — reabre a fatura
 * fechada mais recente do cartão (ou `invoice_id`) que ainda não foi paga:
 * apaga a conta a pagar dela e a fatura volta a `open`.
 */
export const POST = apiRoute('v1.faturas.reabrir', 'invoices:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = reabrirFaturaSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  const resolved = await resolveInvoiceAccount(auth.ctx, body);
  if (!resolved.ok) return resolved.response;

  const result = await reopenCardInvoice(auth.ctx, {
    accountId: resolved.account.id,
    ...(body.invoice_id ? { invoiceId: body.invoice_id } : {}),
  });
  return apiSuccess({
    changed: result.changed,
    invoice: serializeCardInvoice(result.invoice, todayIso()),
  });
});
