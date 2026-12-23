import { cache } from 'react';

import { Badge } from '@/components/ui/badge';
import { countPendingCardInvoiceBills } from '@/server/dal/cardInvoices';
import { requireWalletContext } from '@/server/dal/context';

/** Uma query por request, mesmo com o badge renderizado na bottom nav e nas abas do topo. */
const pendingInvoiceBills = cache(async () => {
  const ctx = await requireWalletContext();
  return countPendingCardInvoiceBills(ctx);
});

/**
 * Indicador de fatura de cartão aguardando pagamento no item "Contas a
 * pagar" do menu — Server Component autocontido, mesmo padrão de
 * `BudgetNavBadge` (injetado como `ReactNode` via `app/(app)/layout.tsx`,
 * porque `nav.tsx` é client component). `null` quando não há bill de fatura
 * pendente.
 */
export async function CardInvoiceNavBadge({ className }: { className?: string }) {
  const count = await pendingInvoiceBills();
  if (count === 0) return null;

  return (
    <Badge
      variant="destructive"
      className={className}
      aria-label={`${count} fatura(s) de cartão aguardando pagamento`}
    >
      {count}
    </Badge>
  );
}
