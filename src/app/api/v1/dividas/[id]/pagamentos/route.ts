import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { apiError, apiNotFound, apiSuccess } from '@/server/api/respond';
import { MAX_BODY_BYTES, idParamSchema, registerDebtPaymentSchema, resolveAmountCentsValue, todayIso, zodErrorMessage } from '@/server/api/schemas';
import { serializeDebt } from '@/server/api/serialize';
import { getDebt, getPendingDebtBill, recomputeDebtStatus } from '@/server/dal/debts';
import { markBillStatus, updateBill } from '@/server/dal/bills';
import { createTransaction } from '@/server/dal/transactions';

/**
 * POST /api/v1/dividas/{id}/pagamentos (escopo debts:write) — registra um
 * pagamento da dívida. Quando há parcela pendente, paga ESSA parcela (mesmo
 * caminho de PATCH /bills/{id}): se o valor informado for diferente do
 * previsto, ajusta a parcela antes, o que já recalcula a próxima
 * automaticamente. Sem parcela pendente (dívida sem conta gerada), lança
 * direto na categoria e reavalia se quitou.
 */
export const POST = apiRoute<{ id: string }>('v1.dividas.pagamentos.create', 'debts:write', async (request, auth, params) => {
  // Este endpoint sempre cria (ou paga) um lançamento real: `debts:write`
  // sozinho deixaria uma chave "só para dívidas" lançar despesas arbitrárias.
  if (!auth.scopes.includes('transactions:write')) {
    return apiError(403, 'forbidden', 'Registrar pagamento requer também o escopo transactions:write.');
  }

  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const debt = await getDebt(auth.ctx, idParsed.data.id);
  if (!debt) return apiNotFound();
  if (debt.status === 'paid_off') return apiError(409, 'already_paid_off', 'Dívida já quitada.');

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = registerDebtPaymentSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  const amountCents = resolveAmountCentsValue(body.amount, body.amount_cents);
  if (amountCents === null) return apiError(400, 'invalid_amount', 'amount inválido.');
  const paidOn = body.paid_on ?? todayIso();

  const pendingBill = await getPendingDebtBill(auth.ctx, debt.id);
  let transactionId: string;

  if (pendingBill) {
    if (amountCents !== pendingBill.amountCents) {
      await updateBill(auth.ctx, pendingBill.id, { amountCents });
    }
    const result = await markBillStatus(auth.ctx, pendingBill.id, { status: 'paid', paidDate: paidOn, accountId: body.account_id }, todayIso());
    if (result.outcome === 'account_not_found') return apiError(422, 'account_not_found', 'Conta não encontrada.');
    if (result.outcome === 'not_found') return apiNotFound();
    if (result.outcome === 'conflict') return apiError(409, 'already_paid', 'Parcela já paga ou cancelada.');
    if (!result.bill.paidTransactionId) return apiError(422, 'invalid_payment', 'Falha ao registrar o pagamento.');
    transactionId = result.bill.paidTransactionId;
  } else {
    const created = await createTransaction(auth.ctx, {
      type: 'expense',
      amountCents,
      occurredOn: paidOn,
      description: `Pagamento: ${debt.name}`,
      categoryId: debt.categoryId,
      source: 'whatsapp',
      apiKeyId: auth.ctx.apiKeyId ?? null,
      ...(body.account_id ? { accountId: body.account_id } : {}),
    });
    transactionId = created.id;
    await recomputeDebtStatus(auth.ctx, debt.id);
  }

  const refreshed = await getDebt(auth.ctx, debt.id);
  return apiSuccess({ payment: { transaction_id: transactionId, amount_cents: amountCents, paid_on: paidOn }, debt: serializeDebt(refreshed!) }, 201);
});
