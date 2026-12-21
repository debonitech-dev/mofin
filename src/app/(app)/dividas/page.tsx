import { TrendingDown } from "lucide-react";
import type { Metadata } from "next";

import { DebtItem, NewDebtForm } from "@/components/forms/debt-forms";
import { PagePlaceholder } from "@/components/page-placeholder";
import { requireWalletContext } from "@/server/dal/context";
import { listDebts } from "@/server/dal/debts";

export const metadata: Metadata = { title: "Dívidas" };
export const instant = false;

export default async function DividasPage() {
  const ctx = await requireWalletContext();
  const debts = await listDebts(ctx);

  if (debts.length === 0) {
    return (
      <PagePlaceholder
        icon={TrendingDown}
        title="Dívidas"
        description="Nenhuma dívida cadastrada ainda. Cadastre um financiamento ou empréstimo e acompanhe o saldo devedor abater sozinho conforme você paga as parcelas."
      >
        <NewDebtForm />
      </PagePlaceholder>
    );
  }

  const active = debts.filter((d) => d.status === "active");
  const paidOff = debts.filter((d) => d.status === "paid_off");

  return (
    <div className="space-y-6">
      <h1 className="text-lg font-semibold">Dívidas</h1>

      {active.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-muted-foreground">Em aberto</h2>
          <ul className="space-y-2">
            {active.map((d) => (
              <DebtItem key={d.id} debt={d} />
            ))}
          </ul>
        </section>
      ) : null}

      {paidOff.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-muted-foreground">Quitadas</h2>
          <ul className="space-y-2">
            {paidOff.map((d) => (
              <DebtItem key={d.id} debt={d} />
            ))}
          </ul>
        </section>
      ) : null}

      <NewDebtForm />
    </div>
  );
}
