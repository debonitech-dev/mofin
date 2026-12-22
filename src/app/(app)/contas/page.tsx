import { Landmark } from 'lucide-react';
import Link from 'next/link';

import { NewAccountDialog } from '@/components/forms/new-account-dialog';
import { PagePlaceholder } from '@/components/page-placeholder';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { MoneyValue } from '@/components/money-value';
import { formatBRL } from '@/lib/money';
import { listAccounts } from '@/server/dal/accounts';
import { requireWalletContext } from '@/server/dal/context';

const ACCOUNT_TYPE_LABELS: Record<string, string> = {
  checking: 'Conta corrente',
  savings: 'Poupança',
  cash: 'Dinheiro',
  credit_card: 'Cartão de crédito',
  investment: 'Investimento',
  voucher: 'Vale-alimentação/refeição',
  voucher_fuel: 'Vale-combustível',
  other: 'Outra',
};

export const instant = false;

export default async function ContasPage() {
  const ctx = await requireWalletContext();
  const accounts = await listAccounts(ctx);

  if (accounts.length === 0) {
    return (
      <PagePlaceholder
        icon={Landmark}
        title="Contas e cartões"
        description="Você ainda não tem nenhuma conta cadastrada."
      >
        <NewAccountDialog />
      </PagePlaceholder>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">Contas e cartões</h1>
        <NewAccountDialog />
      </div>

      <ul className="grid gap-3 sm:grid-cols-2">
        {accounts.map((account) => (
          <li key={account.id}>
            <Link href={`/contas/${account.id}`} className="block">
              <Card className="transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md hover:ring-foreground/20">
                <CardContent className="flex items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate font-medium">{account.name}</p>
                      {account.isDefault ? (
                        <Badge variant="secondary" className="shrink-0">
                          Padrão
                        </Badge>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {ACCOUNT_TYPE_LABELS[account.type] ?? account.type}
                      {account.type === 'credit_card' && account.dueDay
                        ? ` · vence dia ${account.dueDay}`
                        : null}
                    </p>
                  </div>
                  <MoneyValue
                    className={`shrink-0 font-mono text-sm font-semibold ${
                      account.balanceCents < 0 ? 'text-destructive' : 'text-foreground'
                    }`}
                  >
                    {formatBRL(account.balanceCents)}
                  </MoneyValue>
                </CardContent>
              </Card>
            </Link>
          </li>
        ))}
      </ul>

      <ArchivedAccountsSection />
    </div>
  );
}

async function ArchivedAccountsSection() {
  const ctx = await requireWalletContext();
  const all = await listAccounts(ctx, { includeArchived: true });
  const archived = all.filter((a) => a.archivedAt);
  if (archived.length === 0) return null;

  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-muted-foreground">
        Arquivadas ({archived.length})
      </summary>
      <ul className="mt-2 space-y-2">
        {archived.map((account) => (
          <li
            key={account.id}
            className="flex items-center justify-between gap-2 rounded-xl border border-dashed border-border p-3"
          >
            <span className="text-muted-foreground">{account.name}</span>
            <Link href={`/contas/${account.id}`} className="text-xs underline underline-offset-2">
              Ver extrato
            </Link>
          </li>
        ))}
      </ul>
    </details>
  );
}
