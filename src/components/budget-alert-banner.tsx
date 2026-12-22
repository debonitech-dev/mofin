import { AlertTriangle } from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { MoneyValue } from '@/components/money-value';
import { formatBRL } from '@/lib/money';
import { currentBudgetMonth, getBudgetStatus } from '@/server/dal/budgets';
import { requireWalletContext } from '@/server/dal/context';

/**
 * Banner de alerta de orçamento (T3.3, AC6) — Server Component autocontido:
 * resolve `requireWalletContext()` e o status de orçamento do mês corrente
 * por conta própria, sem receber nada por prop além de `className` opcional.
 *
 * Pensado para ser importado por `dashboard/page.tsx` (T3.4), sem que esta
 * tarefa precise editar aquele arquivo: basta `<BudgetAlertBanner />`.
 *
 * Props:
 * - `className?: string` — classes extras aplicadas ao contêiner externo
 *   (ex.: espaçamento no layout de quem o compõe). Opcional.
 *
 * Renderiza `null` quando nenhuma categoria está em `warning`/`exceeded`
 * neste mês (sem orçamento cadastrado, ou tudo dentro do limite).
 *
 * Nenhum envio externo (canais externos) — só leitura de dados + JSX.
 */
export async function BudgetAlertBanner({ className }: { className?: string }) {
  const ctx = await requireWalletContext();
  const statuses = await getBudgetStatus(ctx, { month: currentBudgetMonth() });

  const exceeded = statuses.filter((s) => s.health === 'exceeded');
  const warning = statuses.filter((s) => s.health === 'warning');

  if (exceeded.length === 0 && warning.length === 0) return null;

  return (
    <div className={className}>
      {exceeded.map((status) => (
        <Alert key={status.budgetId} variant="destructive" className="mb-2">
          <AlertTriangle aria-hidden="true" />
          <AlertTitle>Orçamento de {status.categoryName} estourado</AlertTitle>
          <AlertDescription>
            <MoneyValue>{formatBRL(status.spentCents)}</MoneyValue> de{' '}
            <MoneyValue>{formatBRL(status.limitCents)}</MoneyValue> ({status.ratioPct}% do
            limite) neste mês.
          </AlertDescription>
        </Alert>
      ))}
      {warning.map((status) => (
        <Alert key={status.budgetId} className="mb-2">
          <AlertTriangle aria-hidden="true" />
          <AlertTitle>Orçamento de {status.categoryName} perto do limite</AlertTitle>
          <AlertDescription>
            <MoneyValue>{formatBRL(status.spentCents)}</MoneyValue> de{' '}
            <MoneyValue>{formatBRL(status.limitCents)}</MoneyValue> ({status.ratioPct}% do
            limite) neste mês.
          </AlertDescription>
        </Alert>
      ))}
    </div>
  );
}
