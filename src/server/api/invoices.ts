import 'server-only';
import type { NextResponse } from 'next/server';
import { findInvoiceAccount, isCardCycleActive, listCreditCards } from '@/server/dal/cardInvoices';
import type { CardCycleAccount } from '@/server/dal/cardInvoiceCore';
import type { WalletContext } from '@/server/dal/context';
import { apiError, apiSuccess, type ApiErrorBody } from './respond';

/**
 * Resolução do cartão nas rotas `/api/v1/faturas*`: `account_id` ou `account`
 * (nome). Sem nenhum dos dois, usa o único cartão com ciclo ativo da carteira
 * (com mais de um ⇒ 422 `account_required` + lista de nomes).
 */
export async function resolveInvoiceAccount(
  ctx: WalletContext,
  ref: { account?: string; account_id?: string },
  options: { requireActive: boolean } = { requireActive: true },
): Promise<
  { ok: true; account: CardCycleAccount } | { ok: false; response: NextResponse<ApiErrorBody> }
> {
  let account: CardCycleAccount | null;
  if (ref.account_id || ref.account) {
    account = await findInvoiceAccount(
      ctx,
      ref.account_id ? { id: ref.account_id } : { name: ref.account ?? '' },
    );
    if (!account) {
      const cards = await listCreditCards(ctx);
      return {
        ok: false,
        response: apiSuccess(
          {
            error: { code: 'account_not_found', message: 'Cartão não encontrado.' },
            available_cards: cards.map((c) => c.name),
          },
          422,
        ) as unknown as NextResponse<ApiErrorBody>,
      };
    }
  } else {
    const cards = await listCreditCards(ctx);
    const candidates = options.requireActive ? cards.filter(isCardCycleActive) : cards;
    if (candidates.length !== 1) {
      return {
        ok: false,
        response: apiSuccess(
          {
            error: {
              code: candidates.length === 0 ? 'card_cycle_not_configured' : 'account_required',
              message:
                candidates.length === 0
                  ? 'Nenhum cartão com ciclo de fatura ativo. Configure closing_day/due_day e ative com POST /api/v1/faturas/ativar.'
                  : 'Há mais de um cartão: informe account (nome) ou account_id.',
            },
            available_cards: cards.map((c) => c.name),
          },
          422,
        ) as unknown as NextResponse<ApiErrorBody>,
      };
    }
    account = candidates[0]!;
  }

  if (account.type !== 'credit_card') {
    return {
      ok: false,
      response: apiError(422, 'not_a_credit_card', `"${account.name}" não é um cartão de crédito.`),
    };
  }
  if (!account.closingDay || !account.dueDay) {
    return {
      ok: false,
      response: apiError(
        422,
        'card_cycle_not_configured',
        `O cartão "${account.name}" não tem dia de fechamento/vencimento. Configure com PATCH /api/v1/contas/{id} (closing_day, due_day).`,
      ),
    };
  }
  if (options.requireActive && !account.cardInvoicesStartedOn) {
    return {
      ok: false,
      response: apiError(
        422,
        'card_cycle_not_active',
        `O ciclo de fatura do cartão "${account.name}" ainda não foi ativado. Ative com POST /api/v1/faturas/ativar.`,
      ),
    };
  }
  return { ok: true, account };
}
