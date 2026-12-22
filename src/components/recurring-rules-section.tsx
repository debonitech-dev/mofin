import { EditRecurringRuleDialog } from "@/components/forms/edit-recurring-rule-dialog";
import { NewRecurringRuleDialog } from "@/components/forms/new-recurring-rule-dialog";
import { ToggleRecurringRuleButton } from "@/components/forms/toggle-recurring-rule-button";
import { Badge } from "@/components/ui/badge";
import { MoneyValue } from "@/components/money-value";
import { formatBRL } from "@/lib/money";
import { requireWalletContext } from "@/server/dal/context";
import { listAccounts } from "@/server/dal/accounts";
import { listCategoriesFlat } from "@/server/dal/categories";
import { listRecurringRules, occurrenceInMonth, type RecurringRuleView } from "@/server/dal/recurring";

const FREQUENCY_LABELS: Record<RecurringRuleView["frequency"], string> = {
  weekly: "Semanal",
  monthly: "Mensal",
  yearly: "Anual",
};

/**
 * Seção "Recorrentes" embutida em /lancamentos (não precisa de tela própria —
 * criar já é feito direto no formulário de lançamento com o toggle "Repetir";
 * esta seção é só para ver/editar/pausar o que já existe).
 */
export async function RecurringRulesSection({ month }: { month: string }) {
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

  const activeRules = rules.filter((r) => r.active);
  const inactiveRules = rules.filter((r) => !r.active);

  return (
    <section className="space-y-3 border-t border-border pt-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Recorrentes</h2>
        <NewRecurringRuleDialog accounts={accountOptions} categories={categoryOptions} />
      </div>

      {rules.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nenhuma regra recorrente ainda. Crie uma aqui ou marque “Repetir” ao lançar uma despesa/receita.
        </p>
      ) : (
        <>
          <ul className="space-y-2">
            {activeRules.map((rule) => (
              <RecurringRuleRow
                key={rule.id}
                rule={rule}
                accounts={accountOptions}
                categories={categoryOptions}
                occurrenceDate={occurrenceInMonth(rule, month)}
              />
            ))}
          </ul>
          {inactiveRules.length > 0 ? (
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground">
                Inativas ({inactiveRules.length})
              </summary>
              <ul className="mt-2 space-y-2">
                {inactiveRules.map((rule) => (
                  <RecurringRuleRow
                    key={rule.id}
                    rule={rule}
                    accounts={accountOptions}
                    categories={categoryOptions}
                    occurrenceDate={occurrenceInMonth(rule, month)}
                  />
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}
    </section>
  );
}

function RecurringRuleRow({
  rule,
  accounts,
  categories,
  occurrenceDate,
}: {
  rule: RecurringRuleView;
  accounts: { id: string; name: string }[];
  categories: { id: string; name: string; kind: "expense" | "income" }[];
  occurrenceDate: string | null;
}) {
  const signClass = rule.type === "expense" ? "text-destructive" : "text-income";
  return (
    <li className="space-y-2 rounded-xl border border-border bg-card p-3 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium">{rule.description}</p>
          <p className="text-xs text-muted-foreground">
            {rule.accountName}
            {rule.categoryName ? ` · ${rule.categoryName}` : ""} · {FREQUENCY_LABELS[rule.frequency]}
            {rule.interval > 1 ? ` (a cada ${rule.interval})` : ""}
          </p>
          <p className="text-xs text-muted-foreground">
            {occurrenceDate ? `Neste mês: ${formatIsoDate(occurrenceDate)}` : "Sem ocorrência neste mês"}
            {rule.endDate ? ` · até ${formatIsoDate(rule.endDate)}` : ""}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <MoneyValue className={`font-semibold ${signClass}`}>{formatBRL(rule.amountCents)}</MoneyValue>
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
