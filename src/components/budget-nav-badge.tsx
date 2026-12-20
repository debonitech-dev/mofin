import { Badge } from '@/components/ui/badge';
import { currentBudgetMonth, getBudgetStatus } from '@/server/dal/budgets';
import { requireWalletContext } from '@/server/dal/context';

/**
 * Indicador de orçamento para a navegação (T3.3) — Server Component
 * autocontido: resolve `requireWalletContext()` e o status de orçamento do
 * mês corrente por conta própria, sem receber nada por prop além de
 * `className` opcional.
 *
 * Pensado para ser importado por `components/nav.tsx` (T3.5), sem que esta
 * tarefa precise editar aquele arquivo: basta `<BudgetNavBadge />` ao lado do
 * item "Orçamentos".
 *
 * Props:
 * - `className?: string` — classes extras aplicadas ao `<Badge>` (ex.:
 *   posicionamento absoluto sobre um ícone). Opcional.
 *
 * Renderiza `null` quando nenhuma categoria está `exceeded` neste mês (sem
 * orçamento cadastrado, ou tudo dentro do limite — `warning` não conta para
 * este contador, só o indicador do dashboard mostra avisos).
 *
 * Nenhum envio externo (canais externos) — só leitura de dados + JSX.
 */
export async function BudgetNavBadge({ className }: { className?: string }) {
  const ctx = await requireWalletContext();
  const statuses = await getBudgetStatus(ctx, { month: currentBudgetMonth() });

  const exceededCount = statuses.filter((s) => s.health === 'exceeded').length;
  if (exceededCount === 0) return null;

  return (
    <Badge
      variant="destructive"
      className={className}
      aria-label={`${exceededCount} categoria(s) com orçamento estourado`}
    >
      {exceededCount}
    </Badge>
  );
}
