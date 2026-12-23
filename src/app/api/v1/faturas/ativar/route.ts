import { apiRoute, readJsonBody } from '@/server/api/bearer';
import { resolveInvoiceAccount } from '@/server/api/invoices';
import { apiError, apiSuccess } from '@/server/api/respond';
import {
  MAX_BODY_BYTES,
  ativarFaturaSchema,
  todayIso,
  zodErrorMessage,
} from '@/server/api/schemas';
import { serializeCardCycleActivation, serializeInvoiceWarning } from '@/server/api/serialize';
import { activateCardCycle, listRecurringOverlapWarnings } from '@/server/dal/cardInvoices';

/**
 * POST /api/v1/faturas/ativar (escopos invoices:write + accounts:write) —
 * ativa o ciclo de fatura num cartão (opt-in explícito, um cartão por vez).
 *
 * Sem `confirm: true` devolve só a PRÉVIA (nada é gravado): primeira fatura,
 * lançamentos do ciclo corrente que entram nela e o ajuste de saldo. Com
 * `confirm: true`: cria a fatura aberta, liga os lançamentos do ciclo
 * corrente e reconcilia o saldo do cartão (ajuste em
 * `initial_balance_cents`) para que saldo = −(fatura aberta) — compras de
 * ciclos anteriores são tratadas como já pagas.
 */
export const POST = apiRoute('v1.faturas.ativar', 'invoices:write', async (request, auth) => {
  // Reconciliação altera o saldo inicial do cartão.
  if (!auth.scopes.includes('accounts:write')) {
    return apiError(
      403,
      'forbidden',
      'Ativar o ciclo de fatura requer também o escopo accounts:write.',
    );
  }
  const read = await readJsonBody(request, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = ativarFaturaSchema.safeParse(read.body);
  if (!parsed.success) return apiError(400, 'invalid_request', zodErrorMessage(parsed.error));
  const body = parsed.data;

  const resolved = await resolveInvoiceAccount(auth.ctx, body, { requireActive: false });
  if (!resolved.ok) return resolved.response;

  const today = todayIso();
  const result = await activateCardCycle(auth.ctx, resolved.account.id, {
    confirm: body.confirm === true,
    today,
  });
  const warnings = await listRecurringOverlapWarnings(auth.ctx, resolved.account.name);
  return apiSuccess({
    ...serializeCardCycleActivation(result, today),
    preview: !result.activated && !result.alreadyActive,
    warnings: warnings.map(serializeInvoiceWarning),
  });
});
