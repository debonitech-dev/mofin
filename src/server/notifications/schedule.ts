import 'server-only';
import { after } from 'next/server';
import type { Database, NotificationEvent } from '@/server/dal/context';

/**
 * Agenda o envio das notificações registradas num coletor (`ctx.events`)
 * para DEPOIS da resposta, via `after()` do Next 16. Chamado pelos pontos de
 * entrada que criam o coletor (`requireWalletContext`, `authenticateApiRequest`,
 * cron de recorrentes). O callback lê o array só quando roda — então pega
 * todos os eventos registrados durante a requisição, e nenhuma transação de
 * banco está mais aberta nesse momento.
 *
 * O envio é carregado sob demanda (`import('./push')`) para o DAL não puxar
 * `web-push` no grafo estático de import, e para requisições sem evento
 * (páginas) não pagarem nada além de um `length === 0`.
 */

export interface NotificationSink {
  /** Ausente (cron global) ⇒ o envio usa o banco padrão do DAL. */
  readonly db?: Database;
  readonly events?: NotificationEvent[];
}

type Scheduler = (sink: NotificationSink) => void;

let testScheduler: Scheduler | null = null;

/** Somente testes: substitui o `after()` (ex.: para capturar os coletores). `null` desfaz. */
export function setNotificationSchedulerForTests(scheduler: Scheduler | null): void {
  testScheduler = scheduler;
}

export function scheduleNotificationFlush(sink: NotificationSink): void {
  if (testScheduler) {
    testScheduler(sink);
    return;
  }
  try {
    after(async () => {
      if (!sink.events || sink.events.length === 0) return;
      const { flushNotificationEvents } = await import('./push');
      await flushNotificationEvents(sink);
    });
  } catch {
    // Fora de um escopo de requisição do Next (scripts, testes que chamam
    // Server Actions/rotas direto): não há "depois da resposta" — nada a
    // enviar. Nunca deixa a operação financeira falhar por isso.
  }
}
