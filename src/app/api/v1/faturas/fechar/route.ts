import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { resolveInvoiceAccount } from '@/server/api/invoices';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  MAX_BODY_BYTES,
  fecharFaturaSchema,
  resolveSignedAmountCentsValue,
  todayIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeCardInvoice, serializeInvoiceWarning } from '@/server/api/serialize';
import {
  closeCardInvoice,
  findClosableInvoiceId,
  getCardInvoiceView,
  listRecurringOverlapWarnings,
} from '@/server/dal/cardInvoices';

/**
 * POST /api/v1/faturas/fechar (escopo invoices:write) — fecha a fatura aberta
 * mais antiga do cartão (ou `invoice_id`).
 * - Idempotente: fatura já fechada/paga ⇒ 200 `changed: false`.
 * - Antes do dia de fechamento ⇒ 409 `invoice_not_due_to_close`; `force:
 *   true` antecipa o fechamento.
 * - Total > 0 ⇒ cria a conta a pagar da fatura; total ≤ 0 ⇒ fatura `paid`
 *   e o crédito vai para a próxima.
 * - `expected_total` (valor do app do banco) só compara: `difference_cents`.
 */
export const POST = apiRoute('v1.faturas.fechar', 'invoices:write', async (request, auth) => {
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = fecharFaturaSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  let expectedTotalCents: number | undefined;
  if (body.expected_total !== undefined || body.expected_total_cents !== undefined) {
    const resolved = resolveSignedAmountCentsValue(body.expected_total, body.expected_total_cents);
    if (resolved === null) return apiError(400, 'invalid_amount', 'expected_total inválido.');
    expectedTotalCents = resolved;
  }

  const resolved = await resolveInvoiceAccount(auth.ctx, body);
  if (!resolved.ok) return resolved.response;
  const account = resolved.account;

  let invoiceId = body.invoice_id;
  if (invoiceId) {
    const target = await getCardInvoiceView(auth.ctx, invoiceId);
    if (!target || target.accountId !== account.id)
      return apiError(404, 'not_found', 'Fatura não encontrada neste cartão.');
  } else {
    invoiceId = (await findClosableInvoiceId(auth.ctx, account.id)) ?? undefined;
    if (!invoiceId)
      return apiError(422, 'no_closable_invoice', 'Não há fatura aberta para fechar neste cartão.');
  }

  const today = todayIso();
  const result = await closeCardInvoice(auth.ctx, {
    invoiceId,
    today,
    ...(body.force !== undefined ? { force: body.force } : {}),
    ...(expectedTotalCents !== undefined ? { expectedTotalCents } : {}),
  });
  const warnings = await listRecurringOverlapWarnings(auth.ctx, account.name);
  return apiSuccess({
    changed: result.changed,
    invoice: serializeCardInvoice(result.invoice, today),
    difference_cents: result.differenceCents,
    warnings: warnings.map(serializeInvoiceWarning),
  });
});
