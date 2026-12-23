import { PiggyBank } from 'lucide-react';

import {
  ZeroBasedAssignField,
  ZeroBasedAutoFillButton,
  ZeroBasedDeactivateDialog,
  ZeroBasedMoveDialog,
} from '@/components/budgets/zero-based-actions';
import { ZeroBasedActivateDialog } from '@/components/budgets/zero-based-activate-dialog';
import { MoneyValue } from '@/components/money-value';
import { Badge } from '@/components/ui/badge';
import { formatBRL } from '@/lib/money';
import type { EnvelopeStatus, EnvelopeView, ZeroBasedState } from '@/server/dal/zeroBased';

const monthFormatter = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function formatMonth(isoMonth: string): string {
  return monthFormatter.format(new Date(`${isoMonth}T00:00:00Z`));
}

const STATUS_LABEL: Record<EnvelopeStatus, string> = {
  overspent: 'Estourado',
  funded: 'Meta atingida',
  underfunded: 'Abaixo da meta',
  ok: 'Ok',
};

const STATUS_VARIANT: Record<EnvelopeStatus, 'outline' | 'secondary' | 'destructive'> = {
  overspent: 'destructive',
  funded: 'outline',
  underfunded: 'secondary',
  ok: 'outline',
};

/**
 * Aba "Base zero" de `/orcamentos` (Server Component; dados já carregados
 * pela página). Modo clássico ⇒ CTA de ativação com prévia. Modo base zero ⇒
 * "Pronto para atribuir" em destaque, categorias com atribuído/gasto/
 * disponível e as ações (atribuir, mover saldo, distribuir pelas metas,
 * desativar). Ativar/desativar só para owner.
 */
export function ZeroBasedTab({
  state,
  isOwner,
  currentMonth,
}: {
  /** `null` ⇒ carteira em modo clássico. */
  state: ZeroBasedState | null;
  isOwner: boolean;
  /** Mês corrente `YYYY-MM`. */
  currentMonth: string;
}) {
  if (!state) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-border px-6 py-12 text-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-accent text-accent-foreground">
          <PiggyBank className="size-5" aria-hidden="true" />
        </span>
        <div className="space-y-1">
          <h2 className="text-base font-semibold">Orçamento base zero</h2>
          <p className="mx-auto max-w-sm text-sm text-muted-foreground">
            Dê uma função a cada real: distribua o dinheiro que você tem entre as categorias e acompanhe quanto ainda
            está disponível em cada uma.
          </p>
        </div>
        <ZeroBasedActivateDialog isOwner={isOwner} currentMonth={currentMonth} />
      </div>
    );
  }

  const active = state.envelopes.filter((e) => !e.archived);
  const moveOptions = active.map((e) => ({ id: e.categoryId, name: e.categoryName, availableCents: e.availableCents }));

  return (
    <div className="space-y-6">
      <section
        aria-label="Pronto para atribuir"
        className={`space-y-1 rounded-2xl border p-4 ${
          state.overAssigned ? 'border-destructive/40 bg-destructive/5' : 'border-border bg-card'
        }`}
      >
        <p className="text-xs font-medium text-muted-foreground">
          Pronto para atribuir · {formatMonth(state.month)}
        </p>
        <p
          className={`font-mono text-2xl font-semibold ${state.overAssigned ? 'text-destructive' : ''}`}
          data-testid="zbb-ready-to-assign"
        >
          <MoneyValue>{formatBRL(state.readyToAssignCents)}</MoneyValue>
        </p>
        {state.overAssigned ? (
          <p className="text-xs text-destructive">
            Você atribuiu mais do que tem. Retire valores de alguma categoria.
          </p>
        ) : null}
      </section>

      <div className="flex flex-wrap items-start gap-2">
        <ZeroBasedMoveDialog categories={moveOptions} />
        <ZeroBasedAutoFillButton readyToAssignCents={state.readyToAssignCents} />
        <div className="ml-auto">
          <ZeroBasedDeactivateDialog isOwner={isOwner} />
        </div>
      </div>

      <section className="space-y-3">
        <h2 className="text-sm font-medium text-muted-foreground">Categorias</h2>
        {state.envelopes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nenhuma categoria de despesa cadastrada. Crie categorias para começar a atribuir.
          </p>
        ) : (
          <ul className="space-y-2">
            {state.envelopes.map((envelope) => (
              <EnvelopeCard key={envelope.categoryId} envelope={envelope} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function EnvelopeCard({ envelope }: { envelope: EnvelopeView }) {
  return (
    <li className="space-y-3 rounded-xl border border-border bg-card p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-medium">
          {envelope.categoryName}
          {envelope.archived ? <span className="ml-1 text-xs text-muted-foreground">(arquivada)</span> : null}
        </span>
        <Badge variant={STATUS_VARIANT[envelope.status]}>{STATUS_LABEL[envelope.status]}</Badge>
      </div>
      <dl className="grid grid-cols-3 gap-2 text-xs">
        <div>
          <dt className="text-muted-foreground">Meta</dt>
          <dd className="font-mono">
            {envelope.targetCents !== null ? <MoneyValue>{formatBRL(envelope.targetCents)}</MoneyValue> : '—'}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Gasto</dt>
          <dd className="font-mono">
            <MoneyValue>{formatBRL(envelope.spentCents)}</MoneyValue>
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Disponível</dt>
          <dd className={`font-mono font-semibold ${envelope.availableCents < 0 ? 'text-destructive' : ''}`}>
            <MoneyValue>{formatBRL(envelope.availableCents)}</MoneyValue>
          </dd>
        </div>
      </dl>
      {envelope.archived ? null : (
        <ZeroBasedAssignField
          key={envelope.assignedCents}
          categoryId={envelope.categoryId}
          categoryName={envelope.categoryName}
          assignedCents={envelope.assignedCents}
        />
      )}
    </li>
  );
}
