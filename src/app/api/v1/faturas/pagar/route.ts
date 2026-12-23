import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { resolveInvoiceAccount } from '@/server/api/invoices';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  MAX_BODY_BYTES,
  isOccurredOnInRange,
  pagarFaturaSchema,
  resolveAmountCentsValue,
  todayIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeBill, serializeCardInvoice } from '@/server/api/serialize';
import { findAccount } from '@/server/dal/apiV1';
import { payCardInvoice } from '@/server/dal/cardInvoices';

/**
 * POST /api/v1/faturas/pagar (escopos invoices:write + transactions:write) —
 * paga INTEGRALMENTE a fatura fechada mais antiga do cartão (ou
 * `invoice_id`). O pagamento é uma TRANSFERÊNCIA da conta de origem para o
 * cartão (nunca despesa: as compras já contaram no orçamento). Mesmo
 * caminho de `PATCH /api/v1/bills/{id}` com `status: "paid"`.
 *
 * Idempotente: fatura já paga ⇒ 200 `changed: false`; retry concorrente é
 * barrado pelo UNIQUE `invoice-paid:<id>` da transferência.
 */
export const POST = apiRoute('v1.faturas.pagar', 'invoices:write', async (request, auth) => {
  // Pagar cria lançamentos (as duas pernas da transferência).
  if (!auth.scopes.includes('transactions:write')) {
    return apiError(403, 'forbidden', 'Pagar fatura requer também o escopo transactions:write.');
  }
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = pagarFaturaSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  const today = todayIso();
  const paidDate = body.paid_date ?? today;
  if (!isOccurredOnInRange(paidDate, today)) {
    return apiError(400, 'invalid_date', 'paid_date deve estar entre hoje−3 anos e hoje+1 ano.');
  }

  let amountCents: number | undefined;
  if (body.amount !== undefined || body.amount_cents !== undefined) {
    const resolvedAmount = resolveAmountCentsValue(body.amount, body.amount_cents);
    if (resolvedAmount === null) return apiError(400, 'invalid_amount', 'Valor inválido.');
    amountCents = resolvedAmount;
  }

  const resolved = await resolveInvoiceAccount(auth.ctx, body);
  if (!resolved.ok) return resolved.response;

  let sourceAccountId: string | undefined;
  if (body.source_account_id || body.source_account) {
    const source = await findAccount(
      auth.ctx,
      body.source_account_id ? { id: body.source_account_id } : { name: body.source_account ?? '' },
    );
    if (!source) return apiError(422, 'invalid_source_account', 'Conta de origem não encontrada.');
    sourceAccountId = source.id;
  }

  const result = await payCardInvoice(auth.ctx, {
    accountId: resolved.account.id,
    paidDate,
    today,
    ...(body.invoice_id ? { invoiceId: body.invoice_id } : {}),
    ...(sourceAccountId ? { sourceAccountId } : {}),
    ...(amountCents !== undefined ? { amountCents } : {}),
  });
  if (result.outcome === 'account_not_found') {
    return apiError(422, 'invalid_source_account', 'Conta de origem não encontrada.');
  }
  return apiSuccess({
    changed: result.outcome === 'paid',
    invoice: serializeCardInvoice(result.invoice, today),
    bill: result.bill ? serializeBill(result.bill, today) : null,
  });
});
