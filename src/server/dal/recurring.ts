import 'server-only';
import { and, asc, eq, lte } from 'drizzle-orm';
import { addToIsoDate } from '@/server/api/schemas';
import { getDb } from '@/server/db/client';
import { categories, financialAccounts, recurringRules, wallets } from '@/server/db/schema';
import { logger } from '@/server/security/logger';
import { isUniqueViolation } from './apiV1';
import { autoPayDueBills } from './bills';
import { closeDueCardInvoices, type CardInvoiceView } from './cardInvoices';
import type { Database, WalletContext } from './context';
import { accountSyncedError, PluggyError } from './pluggyCore';
import { createTransaction } from './transactions';

/**
 * CRUD de "Recorrentes" (§2.2 `recurring_rules`, §3.1/§3.4 do plano — T3.2)
 * e materialização idempotente das ocorrências vencidas.
 *
 * `next_occurrence` é sempre a PRÓXIMA data devida ainda não materializada;
 * ela só avança depois que a ocorrência correspondente é criada com sucesso
 * (ou já existia — ver `materializeDueRecurring`). Mudar `frequency`/
 * `interval`/`day_of_month` numa regra existente é seguro: só afeta o
 * cálculo das ocorrências futuras a partir da atual, nunca recalcula o
 * passado.
 */

/** Teto de ocorrências materializadas por regra em uma única execução do cron/fallback. */
const MAX_RECURRING_OCCURRENCES_PER_RUN = 60;

export type RecurringRule = typeof recurringRules.$inferSelect;

export interface RecurringRuleView extends RecurringRule {
  accountName: string;
  categoryName: string | null;
}

export interface NewRecurringRuleInput {
  accountId: string;
  categoryId?: string | null;
  type: RecurringRule['type'];
  amountCents: number;
  description: string;
  frequency: RecurringRule['frequency'];
  /** Padrão 1 (ex.: a cada 2 meses ⇒ `frequency='monthly'`, `interval=2`). */
  interval?: number;
  /** Só relevante para `frequency='monthly'`; clampado ao último dia do mês quando o mês é mais curto. */
  dayOfMonth?: number | null;
  /** `YYYY-MM-DD`. A primeira ocorrência é sempre `startDate`. */
  startDate: string;
  endDate?: string | null;
}

export interface RecurringRulePatch {
  accountId?: string;
  categoryId?: string | null;
  type?: RecurringRule['type'];
  amountCents?: number;
  description?: string;
  frequency?: RecurringRule['frequency'];
  interval?: number;
  dayOfMonth?: number | null;
  endDate?: string | null;
}

const viewColumns = {
  id: recurringRules.id,
  walletId: recurringRules.walletId,
  createdByUserId: recurringRules.createdByUserId,
  accountId: recurringRules.accountId,
  categoryId: recurringRules.categoryId,
  type: recurringRules.type,
  amountCents: recurringRules.amountCents,
  description: recurringRules.description,
  frequency: recurringRules.frequency,
  interval: recurringRules.interval,
  dayOfMonth: recurringRules.dayOfMonth,
  startDate: recurringRules.startDate,
  endDate: recurringRules.endDate,
  nextOccurrence: recurringRules.nextOccurrence,
  active: recurringRules.active,
  createdAt: recurringRules.createdAt,
  updatedAt: recurringRules.updatedAt,
  accountName: financialAccounts.name,
  categoryName: categories.name,
};

function viewQuery(ctx: WalletContext) {
  return ctx.db
    .select(viewColumns)
    .from(recurringRules)
    .innerJoin(
      financialAccounts,
      and(
        eq(financialAccounts.id, recurringRules.accountId),
        eq(financialAccounts.walletId, recurringRules.walletId),
      ),
    )
    .leftJoin(
      categories,
      and(eq(categories.id, recurringRules.categoryId), eq(categories.walletId, recurringRules.walletId)),
    );
}

/** Lista regras recorrentes da carteira (ativas por padrão; `includeInactive` traz todas). */
export async function listRecurringRules(
  ctx: WalletContext,
  options: { includeInactive?: boolean } = {},
): Promise<RecurringRuleView[]> {
  const where = options.includeInactive
    ? eq(recurringRules.walletId, ctx.walletId)
    : and(eq(recurringRules.walletId, ctx.walletId), eq(recurringRules.active, true));

  return viewQuery(ctx).where(where).orderBy(asc(recurringRules.nextOccurrence));
}

/** Busca uma regra da carteira por id, ou `null` se não existir/for de outra carteira. */
export async function getRecurringRule(ctx: WalletContext, ruleId: string): Promise<RecurringRule | null> {
  const [row] = await ctx.db
    .select()
    .from(recurringRules)
    .where(and(eq(recurringRules.walletId, ctx.walletId), eq(recurringRules.id, ruleId)))
    .limit(1);
  return row ?? null;
}

/**
 * Conta da regra: existe na carteira e NÃO é sincronizada (Open Finance) —
 * conta `provider='pluggy'` só recebe lançamentos pelo sync, então uma regra
 * nela falharia (409 `account_synced`) a cada materialização.
 */
async function assertAccountBelongsToWallet(ctx: WalletContext, accountId: string): Promise<void> {
  const [row] = await ctx.db
    .select({ id: financialAccounts.id, provider: financialAccounts.provider })
    .from(financialAccounts)
    .where(and(eq(financialAccounts.walletId, ctx.walletId), eq(financialAccounts.id, accountId)))
    .limit(1);
  if (!row) throw new Error('Conta não encontrada.');
  if (row.provider !== 'manual') throw accountSyncedError();
}

async function assertCategoryBelongsToWallet(ctx: WalletContext, categoryId: string): Promise<void> {
  const [row] = await ctx.db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.walletId, ctx.walletId), eq(categories.id, categoryId)))
    .limit(1);
  if (!row) throw new Error('Categoria não encontrada.');
}

function assertValidAmount(amountCents: number): void {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw new Error('O valor da regra precisa ser maior que zero.');
  }
}

function assertValidInterval(interval: number): void {
  if (!Number.isInteger(interval) || interval < 1) {
    throw new Error('O intervalo precisa ser um número inteiro maior que zero.');
  }
}

function assertValidDayOfMonth(dayOfMonth: number): void {
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
    throw new Error('O dia do mês precisa estar entre 1 e 31.');
  }
}

/** Cria uma regra recorrente. A primeira ocorrência (`next_occurrence`) é sempre `startDate`. */
export async function createRecurringRule(
  ctx: WalletContext,
  input: NewRecurringRuleInput,
): Promise<RecurringRule> {
  assertValidAmount(input.amountCents);
  const interval = input.interval ?? 1;
  assertValidInterval(interval);
  if (input.dayOfMonth !== undefined && input.dayOfMonth !== null) {
    assertValidDayOfMonth(input.dayOfMonth);
  }
  if (input.endDate && input.endDate < input.startDate) {
    throw new Error('A data final não pode ser anterior à data de início.');
  }
  await assertAccountBelongsToWallet(ctx, input.accountId);
  if (input.categoryId) await assertCategoryBelongsToWallet(ctx, input.categoryId);
  if (!input.description.trim()) throw new Error('Descrição é obrigatória.');

  const [row] = await ctx.db
    .insert(recurringRules)
    .values({
      walletId: ctx.walletId,
      createdByUserId: ctx.userId,
      accountId: input.accountId,
      categoryId: input.categoryId ?? null,
      type: input.type,
      amountCents: input.amountCents,
      description: input.description.trim(),
      frequency: input.frequency,
      interval,
      dayOfMonth: input.dayOfMonth ?? null,
      startDate: input.startDate,
      endDate: input.endDate ?? null,
      nextOccurrence: input.startDate,
      active: true,
    })
    .returning();
  if (!row) throw new Error('Falha ao criar regra recorrente.');
  return row;
}

/** Edita uma regra recorrente. Não altera `startDate`/`next_occurrence` (ver nota no topo do arquivo). */
export async function updateRecurringRule(
  ctx: WalletContext,
  ruleId: string,
  patch: RecurringRulePatch,
): Promise<RecurringRule> {
  const current = await getRecurringRule(ctx, ruleId);
  if (!current) throw new Error('Regra recorrente não encontrada.');

  if (patch.amountCents !== undefined) assertValidAmount(patch.amountCents);
  if (patch.interval !== undefined) assertValidInterval(patch.interval);
  if (patch.dayOfMonth !== undefined && patch.dayOfMonth !== null) assertValidDayOfMonth(patch.dayOfMonth);
  if (patch.accountId) await assertAccountBelongsToWallet(ctx, patch.accountId);
  if (patch.categoryId) await assertCategoryBelongsToWallet(ctx, patch.categoryId);

  const endDate = patch.endDate !== undefined ? patch.endDate : current.endDate;
  if (endDate && endDate < current.startDate) {
    throw new Error('A data final não pode ser anterior à data de início.');
  }

  const values: Partial<typeof recurringRules.$inferInsert> = {};
  if (patch.accountId !== undefined) values.accountId = patch.accountId;
  if (patch.categoryId !== undefined) values.categoryId = patch.categoryId;
  if (patch.type !== undefined) values.type = patch.type;
  if (patch.amountCents !== undefined) values.amountCents = patch.amountCents;
  if (patch.description !== undefined) {
    const description = patch.description.trim();
    if (!description) throw new Error('Descrição é obrigatória.');
    values.description = description;
  }
  if (patch.frequency !== undefined) values.frequency = patch.frequency;
  if (patch.interval !== undefined) values.interval = patch.interval;
  if (patch.dayOfMonth !== undefined) values.dayOfMonth = patch.dayOfMonth;
  if (patch.endDate !== undefined) values.endDate = patch.endDate;

  const [row] = await ctx.db
    .update(recurringRules)
    .set(values)
    .where(and(eq(recurringRules.walletId, ctx.walletId), eq(recurringRules.id, ruleId)))
    .returning();
  if (!row) throw new Error('Regra recorrente não encontrada.');
  return row;
}

async function setRecurringRuleActive(ctx: WalletContext, ruleId: string, active: boolean): Promise<void> {
  const [row] = await ctx.db
    .update(recurringRules)
    .set({ active })
    .where(and(eq(recurringRules.walletId, ctx.walletId), eq(recurringRules.id, ruleId)))
    .returning({ id: recurringRules.id });
  if (!row) throw new Error('Regra recorrente não encontrada.');
}

/** Desativa (soft) uma regra recorrente — nunca exclusão. Ela para de gerar novas ocorrências. */
export async function deactivateRecurringRule(ctx: WalletContext, ruleId: string): Promise<void> {
  await setRecurringRuleActive(ctx, ruleId, false);
}

/** Reativa uma regra recorrente desativada. */
export async function reactivateRecurringRule(ctx: WalletContext, ruleId: string): Promise<void> {
  await setRecurringRuleActive(ctx, ruleId, true);
}

// ---------------------------------------------------------------------------
// Materialização (§3.4, §5.1) — cron diário + fallback no layout
// ---------------------------------------------------------------------------

/**
 * Avança uma data `YYYY-MM-DD` para a próxima ocorrência, dado
 * `frequency`/`interval`/`dayOfMonth`. Mensal com `dayOfMonth` clampa ao
 * último dia do mês quando ele é mais curto (ex.: dia 31 em abril → 30).
 */
function advanceOccurrence(
  current: string,
  frequency: RecurringRule['frequency'],
  interval: number,
  dayOfMonth: number | null,
): string {
  if (frequency === 'weekly') {
    return addToIsoDate(current, { days: 7 * interval });
  }
  if (frequency === 'yearly') {
    return addToIsoDate(current, { years: interval });
  }

  // Mensal: avança a partir do dia 1 do mês, nunca do dia de `current`.
  // `addToIsoDate` soma mês e dia num único `Date.UTC`, então partir do
  // dia real (ex. 31) rola direto para o mês seguinte quando o mês de
  // destino é mais curto (31/jan + 1 mês ⇒ 3/mar, pulando fevereiro
  // inteiro) — o clamp abaixo nunca chegava a rodar no mês certo. Âncora
  // no dia 1 evita esse overflow; o dia efetivo é sempre clampado aqui.
  const anchor = `${current.slice(0, 7)}-01`;
  const nextMonthStart = addToIsoDate(anchor, { months: interval });
  const [y, m] = nextMonthStart.split('-').map(Number) as [number, number];
  const lastDayOfMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const targetDay = dayOfMonth ?? Number(current.slice(8, 10));
  const day = Math.min(targetDay, lastDayOfMonth);
  return `${nextMonthStart.slice(0, 7)}-${String(day).padStart(2, '0')}`;
}

/**
 * Data em que a regra ocorre dentro do mês `YYYY-MM` informado (ou `null` se
 * nenhuma ocorrência cai nesse mês — ex.: mês já passou do `endDate`, ou é
 * anterior a `startDate`/`nextOccurrence`). Simula a partir de
 * `rule.nextOccurrence` (nunca recalcula o passado — mesma regra de
 * `advanceOccurrence`), então é só para exibição (ex.: seção "Recorrentes"
 * em `/lancamentos` ao navegar entre meses — ver `recurring-rules-section.tsx`),
 * nunca para decidir o que materializar.
 */
export function occurrenceInMonth(rule: RecurringRule, month: string): string | null {
  const monthStart = `${month}-01`;
  const monthEnd = `${month}-31`;
  let occurrence = rule.nextOccurrence;
  // Regra semanal pode ter várias ocorrências por mês — a primeira já basta
  // para exibição. Limite de iterações evita loop infinito em dados
  // corrompidos (ex.: interval = 0, que a validação já impede na criação).
  for (let i = 0; i < 400; i++) {
    if (rule.endDate && occurrence > rule.endDate) return null;
    if (occurrence > monthEnd) return null;
    if (occurrence >= monthStart) return occurrence;
    occurrence = advanceOccurrence(occurrence, rule.frequency, rule.interval, rule.dayOfMonth);
  }
  return null;
}

export interface MaterializeResult {
  /** Lançamentos efetivamente inseridos (exclui ocorrências já materializadas noutra chamada). */
  created: number;
  /** Regras com ao menos uma ocorrência vencida nesta chamada. */
  rulesProcessed: number;
  /** Contas com `auto_pay` pagas sozinhas nesta chamada (ver `dal/bills.ts` `autoPayDueBills`). */
  autoPaid: number;
  /**
   * Faturas de cartão fechadas automaticamente nesta chamada (ver
   * `dal/cardInvoices.ts` `closeDueCardInvoices`) — o orquestrador monta 1
   * evento push `card_invoice_closed` por fatura.
   */
  closedInvoices: CardInvoiceView[];
}

/**
 * Materializa as ocorrências vencidas (`next_occurrence <= today`) das
 * regras ativas da carteira do contexto, em lançamentos reais via
 * `createTransaction` (nunca duplica `dal/transactions.ts`). Processa cada
 * regra em loop até `next_occurrence` ficar no futuro ou passar de
 * `end_date` (cobre atraso de vários ciclos, ex.: cron fora do ar por dias);
 * `end_date` ultrapassada desativa a regra sozinha.
 *
 * Idempotência (requisito do T3.2): a chave `external_id =
 * "recurring:<ruleId>:<dueDate>"` com `source='recurring'` bate no UNIQUE
 * parcial `(wallet_id, source, external_id) WHERE external_id IS NOT NULL
 * AND deleted_at IS NULL` do schema de `transactions`. Rodar esta função 2x
 * para a mesma ocorrência (cron + fallback do layout, ou corrida de duas
 * instâncias) faz a segunda tentativa receber a violação de UNIQUE do
 * Postgres — tratada aqui via `isUniqueViolation` (mesmo helper que
 * `dal/apiV1.ts` já usa para o mesmo propósito) e nunca propagada: para
 * recorrentes a duplicata é sempre "a mesma ocorrência rodando de novo".
 */
export async function materializeDueRecurring(
  ctx: WalletContext,
  options: { today: string },
): Promise<MaterializeResult> {
  const { today } = options;
  const rules = await ctx.db
    .select()
    .from(recurringRules)
    .where(
      and(
        eq(recurringRules.walletId, ctx.walletId),
        eq(recurringRules.active, true),
        lte(recurringRules.nextOccurrence, today),
      ),
    );

  let created = 0;
  for (const rule of rules) {
    let occurrence = rule.nextOccurrence;
    let iterations = 0;

    // Teto defensivo: mesmo com `start_date` validada na criação, uma regra
    // antiga (ou dados legados) não pode materializar dezenas de milhares de
    // ocorrências numa única execução e travar o cron para as outras
    // carteiras. `nextOccurrence` é salvo com o que já avançou, então o
    // restante é retomado na próxima execução.
    while (
      occurrence <= today &&
      (!rule.endDate || occurrence <= rule.endDate) &&
      iterations++ < MAX_RECURRING_OCCURRENCES_PER_RUN
    ) {
      // Autor da ocorrência = quem criou a regra (atribuição por pessoa,
      // §2.3), nunca quem disparou a materialização (cron ou visitante).
      const ruleCtx: WalletContext = { ...ctx, userId: rule.createdByUserId };
      try {
        await createTransaction(ruleCtx, {
          type: rule.type,
          amountCents: rule.amountCents,
          occurredOn: occurrence,
          description: rule.description,
          categoryId: rule.categoryId,
          accountId: rule.accountId,
          source: 'recurring',
          externalId: `recurring:${rule.id}:${occurrence}`,
          recurringRuleId: rule.id,
          recurringOccurrence: occurrence,
        });
        created++;
      } catch (error) {
        // Conta da regra virou sincronizada (Open Finance — vinculada depois
        // da regra, ou dado legado): pula SÓ esta regra, sem avançar
        // `next_occurrence` (nenhuma ocorrência é perdida se o usuário mover
        // a regra para uma conta manual), e segue para as demais regras,
        // faturas e baixa automática da carteira.
        if (error instanceof PluggyError && error.code === 'account_synced') {
          logger.warn({ event: 'recurring_rule_skipped_synced_account', walletId: ctx.walletId });
          break;
        }
        if (!isUniqueViolation(error)) throw error;
      }
      occurrence = advanceOccurrence(occurrence, rule.frequency, rule.interval, rule.dayOfMonth);
    }

    const active = !(rule.endDate && occurrence > rule.endDate);
    await ctx.db
      .update(recurringRules)
      .set({ nextOccurrence: occurrence, active })
      .where(and(eq(recurringRules.walletId, ctx.walletId), eq(recurringRules.id, rule.id)));
  }

  // Fechamento automático de faturas de cartão (só cartões com ciclo ativo).
  // Isolado: uma falha aqui não impede a baixa automática das contas.
  let closedInvoices: CardInvoiceView[] = [];
  try {
    closedInvoices = await closeDueCardInvoices(ctx, today);
  } catch {
    logger.error({ event: 'card_invoice_close_due_failed', walletId: ctx.walletId });
  }

  const { paid: autoPaid } = await autoPayDueBills(ctx, today);

  return { created, rulesProcessed: rules.length, autoPaid, closedInvoices };
}

/** Resultado do cron global: totais + o resultado por carteira (para o resumo push por carteira). */
export interface AllWalletsMaterializeResult extends MaterializeResult {
  perWallet: Array<{ walletId: string; created: number; autoPaid: number; closedInvoices: CardInvoiceView[] }>;
}

/**
 * Chama `materializeDueRecurring` para TODAS as carteiras existentes (cron
 * global — §3.4). Usada apenas pela rota `/api/cron/recorrentes`; o
 * fallback do layout usa `materializeDueRecurring` direto, só para a
 * carteira do usuário logado.
 */
export async function materializeDueRecurringForAllWallets(
  db: Database,
  today: string,
): Promise<AllWalletsMaterializeResult> {
  const walletRows: { id: string }[] = await db.select({ id: wallets.id }).from(wallets);

  let created = 0;
  let rulesProcessed = 0;
  let autoPaid = 0;
  const closedInvoices: CardInvoiceView[] = [];
  const perWallet: AllWalletsMaterializeResult['perWallet'] = [];
  for (const wallet of walletRows) {
    // `userId` é sempre sobrescrito por regra dentro de `materializeDueRecurring`
    // (autor = `created_by_user_id` da regra ou da conta) — este valor nunca
    // chega a ser usado para criar lançamentos, só precisa satisfazer o tipo
    // `WalletContext`.
    const ctx: WalletContext = { db, walletId: wallet.id, userId: wallet.id, role: 'owner' };
    try {
      const result = await materializeDueRecurring(ctx, { today });
      created += result.created;
      rulesProcessed += result.rulesProcessed;
      autoPaid += result.autoPaid;
      closedInvoices.push(...result.closedInvoices);
      perWallet.push({
        walletId: wallet.id,
        created: result.created,
        autoPaid: result.autoPaid,
        closedInvoices: result.closedInvoices,
      });
    } catch {
      // Isola falhas por carteira: uma regra/conta com dado inválido numa
      // carteira nunca pode travar o cron global e deixar as demais
      // carteiras sem materialização/baixa automática no dia.
      logger.error({ event: 'cron_wallet_failed', walletId: wallet.id });
    }
  }
  return { created, rulesProcessed, autoPaid, closedInvoices, perWallet };
}

/**
 * Mesma coisa que `materializeDueRecurringForAllWallets`, mas resolve o
 * banco internamente (`getDb()`) — usada pela rota `/api/cron/recorrentes`,
 * que não pode importar `@/server/db/client` diretamente (regra ESLint
 * `no-restricted-imports`: acesso a banco só através do DAL).
 */
export async function runCronMaterialization(today: string): Promise<AllWalletsMaterializeResult> {
  return materializeDueRecurringForAllWallets(getDb(), today);
}
