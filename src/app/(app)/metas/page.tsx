import { Target } from "lucide-react";
import type { Metadata } from "next";

import { GoalItem, NewGoalForm } from "@/components/forms/goal-forms";
import { PagePlaceholder } from "@/components/page-placeholder";
import { requireWalletContext } from "@/server/dal/context";
import { listGoals } from "@/server/dal/goals";

export const metadata: Metadata = { title: "Metas" };
export const instant = false;

export default async function MetasPage() {
  const ctx = await requireWalletContext();
  const goals = await listGoals(ctx);

  if (goals.length === 0) {
    return (
      <PagePlaceholder
        icon={Target}
        title="Metas"
        description="Nenhuma meta cadastrada ainda. Crie uma meta de viagem, poupança ou para quitar uma dívida. Os aportes são lançamentos normais na categoria dela, feitos em Lançamentos."
      >
        <NewGoalForm />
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
                monthlyAmountCents: g.monthlyAmountCents,
                categoryName: g.categoryName,
                currentAmountCents: g.currentAmountCents,
                progressPct: g.progressPct,
                monthlyContributionCents: g.monthlyContributionCents,
              }}
            />
          ))}
        </ul>
      </section>

      <NewGoalForm />
    </div>
  );
}
