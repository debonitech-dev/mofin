import { Target } from "lucide-react";
import type { Metadata } from "next";

import { GoalItem, NewGoalForm } from "@/components/forms/goal-forms";
import { PagePlaceholder } from "@/components/page-placeholder";
import { listAccounts } from "@/server/dal/accounts";
import { requireWalletContext } from "@/server/dal/context";
import { listGoals } from "@/server/dal/goals";

export const metadata: Metadata = { title: "Metas" };
export const instant = false;

export default async function MetasPage() {
  const ctx = await requireWalletContext();
  const [goals, accounts] = await Promise.all([listGoals(ctx), listAccounts(ctx)]);
  const accountOptions = accounts.map((a) => ({ id: a.id, name: a.name }));

  if (goals.length === 0) {
    return (
      <PagePlaceholder
        icon={Target}
        title="Metas"
        description="Nenhuma meta cadastrada ainda. Crie uma meta de viagem, poupança ou para quitar uma dívida e acompanhe o progresso pela conta vinculada."
      >
        <NewGoalForm accountOptions={accountOptions} />
      </PagePlaceholder>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-lg font-semibold">Metas</h1>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-muted-foreground">Suas metas</h2>
        <ul className="space-y-2">
          {goals.map((g) => (
            <GoalItem
              key={g.id}
              goal={{
                id: g.id,
                name: g.name,
                kind: g.kind,
                targetAmountCents: g.targetAmountCents,
                targetDate: g.targetDate,
                accountName: g.accountName,
                currentAmountCents: g.currentAmountCents,
                progressPct: g.progressPct,
              }}
            />
          ))}
        </ul>
      </section>

      <NewGoalForm accountOptions={accountOptions} />
    </div>
  );
}
