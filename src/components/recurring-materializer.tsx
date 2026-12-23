import { todayIso } from "@/server/api/schemas";
import { invoiceClosedEvent } from "@/server/dal/cardInvoices";
import { recordNotificationEvent, requireWalletContext } from "@/server/dal/context";
import { materializeDueRecurring } from "@/server/dal/recurring";
import { logger } from "@/server/security/logger";
import { createRateLimiter } from "@/server/security/ratelimit";

/**
 * Fallback do cron diário de recorrentes (§3.4 do plano, T3.2): se o cron da
 * Vercel falhar ou atrasar, esta materializa as ocorrências vencidas da
 * carteira do usuário logado toda vez que ele navega pelo app — mas no
 * máximo 1x/hora por carteira, para não virar um cron escondido a cada
 * clique.
 *
 * Mecanismo da trava "1x/hora": reaproveita o rate limiter existente
 * (`createRateLimiter`, Upstash Redis) como registro de "última execução"
 * — um limiter com `limit: 1` numa janela de 1h, cuja chave é o
 * `walletId`, É exatamente essa trava (a primeira chamada na janela
 * "consome" a cota; chamadas seguintes na mesma hora falham o `.limit()` e
 * não repetem o trabalho). Isso evita abrir uma segunda via de acesso ao
 * Redis só para guardar um timestamp — e herda o fail-open já decidido em
 * §7.3 para usuários autenticados: sem Redis configurado, roda sempre, o
 * que é inofensivo porque `materializeDueRecurring` já é idempotente
 * (UNIQUE em `(wallet_id, source, external_id)`).
 *
 * Renderizado dentro de `<Suspense fallback={null}>` em `(app)/layout.tsx`
 * para não atrasar o restante da página; nunca lança para o cliente — um
 * erro aqui só fica registrado no logger e a navegação segue normalmente.
 */

const fallbackLimiter = createRateLimiter({
  name: "recurring-fallback",
  limit: 1,
  window: "1 h",
  mode: "fail-open",
});

export async function RecurringMaterializer(): Promise<null> {
  const ctx = await requireWalletContext();

  const gate = await fallbackLimiter.limit(`wallet:${ctx.walletId}`);
  if (!gate.success) return null;

  try {
    const result = await materializeDueRecurring(ctx, { today: todayIso() });
    // Mesmo resumo agrupado do cron (um evento por carteira, nunca um por
    // lançamento/baixa): vai para o coletor da requisição, enviado via
    // `after()` por `requireWalletContext` depois da resposta.
    if (result.created > 0 || result.autoPaid > 0) {
      recordNotificationEvent(ctx, {
        kind: "recurring_batch",
        walletId: ctx.walletId,
        createdCount: result.created,
        autoPaidCount: result.autoPaid,
      });
    }
    // Faturas fechadas automaticamente: 1 evento por fatura (o fechamento
    // concorrente do cron não duplica — só quem fechou de fato recebe a fatura).
    for (const invoice of result.closedInvoices) {
      recordNotificationEvent(ctx, invoiceClosedEvent(ctx.walletId, null, invoice));
    }
  } catch {
    logger.error({ event: "recurring_fallback_error", walletId: ctx.walletId });
  }

  return null;
}
