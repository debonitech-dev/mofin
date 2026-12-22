import 'server-only';
import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { todayIso } from '@/server/api/schemas';
import type { NotificationEvent } from '@/server/dal/context';
import { runCronMaterialization } from '@/server/dal/recurring';
import { scheduleNotificationFlush } from '@/server/notifications/schedule';
import { logger } from '@/server/security/logger';

/**
 * GET /api/cron/recorrentes — cron diário da Vercel (§3.4 do plano, T3.2).
 *
 * Global: materializa ocorrências vencidas de regras recorrentes ativas de
 * TODAS as carteiras (não há um usuário logado aqui). Exige
 * `Authorization: Bearer ${CRON_SECRET}` (comparação em tempo constante);
 * sem isso ou com valor errado ⇒ 401. `vercel.json` agenda a chamada 1x/dia.
 *
 * `materializeDueRecurringForAllWallets` é idempotente por natureza (ver
 * `dal/recurring.ts`), então uma repetição acidental deste cron, ou a
 * corrida com o fallback do layout (ver `components/recurring-materializer.tsx`),
 * nunca duplica lançamentos.
 */
export async function GET(request: Request): Promise<Response> {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json(
      { error: { code: 'unauthorized', message: 'CRON_SECRET ausente ou inválido.' } },
      { status: 401 },
    );
  }

  const today = todayIso();
  const result = await runCronMaterialization(today);

  // Notificação push: UM resumo por carteira com algo novo no lote
  // (lançamentos recorrentes + baixas automáticas), nunca um por item — as
  // escritas individuais do lote não registram evento (ver
  // `createTransaction` com `source: 'recurring'` e `autoPayDueBills`).
  // Enviado via `after()`, depois da resposta.
  const events: NotificationEvent[] = result.perWallet
    .filter((w) => w.created > 0 || w.autoPaid > 0)
    .map((w): NotificationEvent => ({
      kind: 'recurring_batch',
      walletId: w.walletId,
      createdCount: w.created,
      autoPaidCount: w.autoPaid,
    }));
  scheduleNotificationFlush({ events });
  logger.info({
    event: 'cron_recurring',
    route: 'cron.recorrentes',
    count: result.created,
    autoPaid: result.autoPaid,
  });

  return NextResponse.json({
    ok: true,
    created: result.created,
    rulesProcessed: result.rulesProcessed,
    autoPaid: result.autoPaid,
  });
}

/** `Authorization: Bearer <CRON_SECRET>`, comparado em tempo constante. */
function isAuthorizedCronRequest(request: Request): boolean {
  const expected = process.env.CRON_SECRET;
  if (!expected) return false;

  const match = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get('authorization') ?? '');
  const token = match?.[1];
  if (!token) return false;

  const provided = Buffer.from(token);
  const secret = Buffer.from(expected);
  if (provided.length !== secret.length) return false;
  return crypto.timingSafeEqual(provided, secret);
}
