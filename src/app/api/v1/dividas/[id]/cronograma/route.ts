import { apiNotFound, apiSuccess } from '@/server/api/respond';
import { apiRoute } from '@/server/api/bearer';
import { idParamSchema } from '@/server/api/schemas';
import { getDebt, simulateInstallments } from '@/server/dal/debts';

/**
 * GET /api/v1/dividas/{id}/cronograma (escopo debts:read) — projeção
 * mês a mês da parcela pendente até a quitação (boost-aware). Dívida
 * quitada ou sem parcela gerada ⇒ lista vazia.
 */
export const GET = apiRoute<{ id: string }>('v1.dividas.cronograma.get', 'debts:read', async (_request, auth, params) => {
  const idParsed = idParamSchema.safeParse(params);
  if (!idParsed.success) return apiNotFound();

  const debt = await getDebt(auth.ctx, idParsed.data.id);
  if (!debt) return apiNotFound();

  const installments =
    debt.remainingCents > 0 && debt.nextDueDate !== null ? simulateInstallments(debt, debt.remainingCents, debt.nextDueDate) : [];

  return apiSuccess({
    installments: installments.map((i) => ({ due_date: i.dueDate, amount_cents: i.amountCents, amount: (i.amountCents / 100).toFixed(2) })),
    payoff_date: debt.projectedPayoffDate,
    installments_remaining: debt.remainingInstallments,
  });
});
