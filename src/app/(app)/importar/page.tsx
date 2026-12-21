import Link from 'next/link';
import { Upload } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { ImportUploadForm } from '@/components/forms/import-upload-form';
import { PagePlaceholder } from '@/components/page-placeholder';
import { listAccounts } from '@/server/dal/accounts';
import { requireWalletContext } from '@/server/dal/context';
import { listImportBatches } from '@/server/dal/imports';

const STATUS_LABELS: Record<string, string> = {
  preview: 'Em revisão',
  committed: 'Confirmada',
  discarded: 'Descartada',
  undone: 'Desfeita',
};

export const instant = false;

export default async function ImportarPage() {
  const ctx = await requireWalletContext();
  const [accounts, batches] = await Promise.all([listAccounts(ctx), listImportBatches(ctx, { limit: 10 })]);

  if (accounts.length === 0) {
    return (
      <PagePlaceholder
        icon={Upload}
        title="Importar extrato"
        description="Crie uma conta antes de importar um extrato CSV ou OFX."
      />
    );
  }

  return (
    <div className="mx-auto max-w-md space-y-6">
      <div className="space-y-1">
        <h1 className="text-lg font-semibold">Importar extrato</h1>
        <p className="text-sm text-muted-foreground">
          Envie um arquivo CSV ou OFX (até 2 MB) para revisar e confirmar os lançamentos.
        </p>
      </div>

      <ImportUploadForm
        accounts={accounts.map((a) => ({ id: a.id, name: a.name, presets: a.csvImportPresets }))}
      />

      {batches.length > 0 ? (
        <div className="space-y-2">
          <h2 className="text-sm font-medium text-muted-foreground">Importações recentes</h2>
          <ul className="space-y-2">
            {batches.map((b) => (
              <li key={b.id}>
                <Link
                  href={`/importar/${b.id}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 text-sm shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md hover:ring-1 hover:ring-foreground/20"
                >
                  <span>
                    {formatDateTime(b.createdAt)} · {b.format.toUpperCase()} · {b.rowsTotal} linhas
                  </span>
                  <Badge variant={b.status === 'committed' ? 'default' : 'outline'}>
                    {STATUS_LABELS[b.status] ?? b.status}
                  </Badge>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function formatDateTime(value: Date): string {
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Sao_Paulo',
  }).format(value);
}
