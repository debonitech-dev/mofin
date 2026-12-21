import { Repeat } from "lucide-react";

import { EditRecurringRuleDialog } from "@/components/forms/edit-recurring-rule-dialog";
import { NewRecurringRuleDialog } from "@/components/forms/new-recurring-rule-dialog";
import { ToggleRecurringRuleButton } from "@/components/forms/toggle-recurring-rule-button";
import { PagePlaceholder } from "@/components/page-placeholder";
import { Badge } from "@/components/ui/badge";
import { formatBRL } from "@/lib/money";
import { listAccounts } from "@/server/dal/accounts";
import { listCategoriesFlat } from "@/server/dal/categories";
import { requireWalletContext } from "@/server/dal/context";
import { listRecurringRules, type RecurringRuleView } from "@/server/dal/recurring";

const FREQUENCY_LABELS: Record<RecurringRuleView["frequency"], string> = {
  weekly: "Semanal",
  monthly: "Mensal",
  yearly: "Anual",
};

export const instant = false;

export default async function RecorrentesPage() {
  const ctx = await requireWalletContext();
  const [rules, accounts, expenseCategories, incomeCategories] = await Promise.all([
    listRecurringRules(ctx, { includeInactive: true }),
    listAccounts(ctx),
    listCategoriesFlat(ctx, { kind: "expense" }),
    listCategoriesFlat(ctx, { kind: "income" }),
  ]);

  const accountOptions = accounts.map((a) => ({ id: a.id, name: a.name }));
  const categoryOptions = [
    ...expenseCategories.map((c) => ({ id: c.id, name: c.name, kind: "expense" as const })),
    ...incomeCategories.map((c) => ({ id: c.id, name: c.name, kind: "income" as const })),
  ];

  if (rules.length === 0) {
    return (
      <PagePlaceholder
        icon={Repeat}
        title="Recorrentes"
        description="Nenhuma regra recorrente cadastrada ainda. Assinaturas, salário e outras contas que se repetem podem ser lançadas automaticamente."
      >
        <NewRecurringRuleDialog accounts={accountOptions} categories={categoryOptions} />
      </PagePlaceholder>
    );
  }

  const activeRules = rules.filter((r) => r.active);
  const inactiveRules = rules.filter((r) => !r.active);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Recorrentes</h1>
        <NewRecurringRuleDialog accounts={accountOptions} categories={categoryOptions} />
      </div>

      <div className="space-y-2">
        <h2 className="text-sm font-medium text-muted-foreground">Ativas</h2>
        {activeRules.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhuma regra ativa.</p>
        ) : (
          <ul className="space-y-2">
            {activeRules.map((rule) => (
              <RecurringRuleRow
                key={rule.id}
                rule={rule}
                accounts={accountOptions}
                categories={categoryOptions}
              />
            ))}
          </ul>
        )}
      </div>

      {inactiveRules.length > 0 ? (
        <div className="space-y-2">
          <h2 className="text-sm font-medium text-muted-foreground">Inativas</h2>
          <ul className="space-y-2">
            {inactiveRules.map((rule) => (
              <RecurringRuleRow
                key={rule.id}
                rule={rule}
                accounts={accountOptions}
                categories={categoryOptions}
              />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function RecurringRuleRow({
  rule,
  accounts,
  categories,
}: {
  rule: RecurringRuleView;
  accounts: { id: string; name: string }[];
  categories: { id: string; name: string; kind: "expense" | "income" }[];
}) {
  const signClass = rule.type === "expense" ? "text-destructive" : "text-primary";
  return (
    <li className="space-y-2 rounded-xl border border-border bg-card p-3 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium">{rule.description}</p>
          <p className="text-xs text-muted-foreground">
            {rule.accountName}
            {rule.categoryName ? ` · ${rule.categoryName}` : ""} ·{" "}
            {FREQUENCY_LABELS[rule.frequency]}
            {rule.interval > 1 ? ` (a cada ${rule.interval})` : ""}
          </p>
          <p className="text-xs text-muted-foreground">
            Próxima: {formatIsoDate(rule.nextOccurrence)}
            {rule.endDate ? ` · até ${formatIsoDate(rule.endDate)}` : ""}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className={`font-semibold ${signClass}`}>{formatBRL(rule.amountCents)}</p>
          {!rule.active ? <Badge variant="outline">Inativa</Badge> : null}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <EditRecurringRuleDialog
          rule={{
            id: rule.id,
            accountId: rule.accountId,
            categoryId: rule.categoryId,
            type: rule.type,
            amount: String(rule.amountCents / 100),
            description: rule.description,
            frequency: rule.frequency,
            interval: rule.interval,
            dayOfMonth: rule.dayOfMonth,
            endDate: rule.endDate,
          }}
          accounts={accounts}
          categories={categories}
        />
        <ToggleRecurringRuleButton id={rule.id} active={rule.active} />
      </div>
    </li>
  );
}

/** `YYYY-MM-DD` → `DD/MM/YYYY` (sem passar por `Date`, evita deslocamento de fuso). */
function formatIsoDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}
