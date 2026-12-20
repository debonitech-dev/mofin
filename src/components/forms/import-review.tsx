'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatBRL } from '@/lib/money';
import {
  commitImportBatchAction,
  discardImportBatchAction,
  setImportRowDecisionAction,
  undoImportBatchAction,
} from '@/server/actions/imports';
import type { ImportPreview, ImportPreviewRow, ImportRowDecision } from '@/server/dal/imports';

export type ImportCategoryOption = { id: string; name: string; kind: 'expense' | 'income' };

/** Mantido em sincronia com `UNDO_WINDOW_DAYS` em `server/dal/imports.ts` (§5.3.4)
 * — não importado diretamente para não puxar esse módulo "server-only" para
 * o bundle do cliente. */
const UNDO_WINDOW_DAYS = 7;

const DECISION_LABELS: Record<ImportRowDecision, string> = {
  new: 'Novo',
  duplicate: 'Já existe',
  match: 'Casado',
  possible_match: 'Possível duplicata',
  skip: 'Ignorado',
};

const FORMAT_LABELS: Record<string, string> = { csv: 'CSV', ofx: 'OFX' };
const STATUS_LABELS: Record<string, string> = {
  preview: 'em revisão',
  committed: 'confirmada',
  discarded: 'descartada',
  undone: 'desfeita',
};

const selectClass =
  'h-7 w-full rounded-lg border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

type RowPatch = { decision: 'new' | 'match' | 'skip'; matchedTransactionId?: string; categoryId?: string | null };

/** Revisão de duplicatas, confirmação e desfazer de uma importação (T3.1, §5.3). */
export function ImportReview({
  preview,
  categories,
}: {
  preview: ImportPreview;
  categories: ImportCategoryOption[];
}) {
  const router = useRouter();
  const [rowPending, startRowTransition] = useTransition();
  const [committing, startCommit] = useTransition();
  const [needsReviewIds, setNeedsReviewIds] = useState<string[]>([]);

  const { batch, rows, counts, alreadyImported } = preview;

  function updateRow(row: ImportPreviewRow, patch: RowPatch) {
    startRowTransition(async () => {
      const result = await setImportRowDecisionAction({ batchId: batch.id, rowId: row.id, ...patch });
      if (!result.ok) toast.error(result.message ?? 'Não foi possível atualizar a linha.');
      else router.refresh();
    });
  }

  function commit() {
    startCommit(async () => {
      const result = await commitImportBatchAction(batch.id);
      if (result.status === 'committed') {
        toast.success(
          `Importação confirmada: ${result.inserted} novos, ${result.matched} casados, ${result.duplicates} ignorados.`,
        );
        setNeedsReviewIds([]);
        router.refresh();
      } else if (result.status === 'needs_review') {
        setNeedsReviewIds(result.rowIds);
        toast.error('Algumas linhas mudaram desde a prévia. Revise as marcadas abaixo.');
        router.refresh();
      } else {
        toast.error(result.message);
      }
    });
  }

  function discard() {
    startRowTransition(async () => {
      const result = await discardImportBatchAction(batch.id);
      if (result.ok) {
        toast.success('Importação descartada.');
        router.push('/importar');
      } else {
        toast.error(result.message ?? 'Não foi possível descartar a importação.');
      }
    });
  }

  function undo() {
    startCommit(async () => {
      const result = await undoImportBatchAction(batch.id);
      if (result.ok) {
        toast.success('Importação desfeita.');
        router.refresh();
      } else {
        toast.error(result.message ?? 'Não foi possível desfazer a importação.');
      }
    });
  }

  // O prazo de UNDO_WINDOW_DAYS é sempre reconferido no servidor
  // (`undoImportBatch` rejeita com `undo_expired` passado o prazo) — o botão
  // fica disponível aqui e o erro, se houver, chega pelo toast.
  const pendingReview = rows.filter((r) => r.decision === 'possible_match').length;

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-lg font-semibold">Revisão da importação</h1>
        <p className="text-sm text-muted-foreground">
          {FORMAT_LABELS[batch.format] ?? batch.format} · {batch.rowsTotal} linhas · importação{' '}
          {STATUS_LABELS[batch.status] ?? batch.status}
        </p>
      </div>

      {alreadyImported ? (
        <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          Este arquivo já foi importado nesta conta antes.
        </p>
      ) : null}

      <div className="grid grid-cols-5 gap-1 text-center text-xs">
        <Count label="Novos" value={counts.new} />
        <Count label="Já existem" value={counts.duplicate} />
        <Count label="Casados" value={counts.match} />
        <Count label="Possíveis" value={counts.possible_match} />
        <Count label="Ignorados" value={counts.skip} />
      </div>

      {batch.status === 'preview' ? (
        <>
          <ul className="space-y-2">
            {rows.map((row) => (
              <RowCard
                key={row.id}
                row={row}
                categories={categories}
                highlighted={needsReviewIds.includes(row.id)}
                disabled={rowPending || committing}
                onDecide={(patch) => updateRow(row, patch)}
              />
            ))}
          </ul>

          {pendingReview > 0 ? (
            <p className="text-sm text-muted-foreground">
              {pendingReview} linha(s) com possível duplicata precisam de revisão antes de confirmar.
            </p>
          ) : null}

          <div className="flex gap-2">
            <Button variant="outline" className="flex-1" onClick={discard} disabled={rowPending || committing}>
              Descartar
            </Button>
            <Button className="flex-1" onClick={commit} disabled={rowPending || committing}>
              {committing ? 'Confirmando…' : 'Confirmar importação'}
            </Button>
          </div>
        </>
      ) : null}

      {batch.status === 'committed' ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            Importado em {formatDateTime(batch.committedAt)}: {batch.rowsNew} novos, {batch.rowsMatched} casados,{' '}
            {batch.rowsDuplicate} ignorados.
          </p>
          <Button variant="outline" className="w-full" onClick={undo} disabled={committing}>
            {committing ? 'Desfazendo…' : 'Desfazer importação'}
          </Button>
          <p className="text-xs text-muted-foreground">
            Disponível até {UNDO_WINDOW_DAYS} dias após a confirmação.
          </p>
        </div>
      ) : null}

      {batch.status === 'discarded' ? (
        <p className="text-sm text-muted-foreground">Esta importação foi descartada.</p>
      ) : null}
      {batch.status === 'undone' ? (
        <p className="text-sm text-muted-foreground">Esta importação foi desfeita.</p>
      ) : null}
    </div>
  );
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-border p-1.5">
      <p className="font-semibold">{value}</p>
      <p className="text-muted-foreground">{label}</p>
    </div>
  );
}

function RowCard({
  row,
  categories,
  highlighted,
  disabled,
  onDecide,
}: {
  row: ImportPreviewRow;
  categories: ImportCategoryOption[];
  highlighted: boolean;
  disabled: boolean;
  onDecide: (patch: RowPatch) => void;
}) {
  const [selectedCandidate, setSelectedCandidate] = useState<string | undefined>(
    row.matchedTransactionId ?? row.candidates[0]?.transactionId,
  );
  const visibleCategories = categories.filter((c) => c.kind === (row.type === 'income' ? 'income' : 'expense'));
  const canReview = row.decision === 'match' || row.decision === 'possible_match';
  const canEditCategory = row.decision === 'new';
  const canSkip = row.decision !== 'skip';

  return (
    <li className={`space-y-2 rounded-xl border p-3 text-sm ${highlighted ? 'border-destructive' : 'border-border'} bg-card`}>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <p className="truncate font-medium">{row.description}</p>
          <p className="text-xs text-muted-foreground">{formatIsoDate(row.occurredOn)}</p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <span className={`font-mono font-semibold ${row.type === 'expense' ? 'text-destructive' : 'text-primary'}`}>
            {row.type === 'expense' ? '-' : '+'} {formatBRL(row.amountCents)}
          </span>
          <Badge variant={row.decision === 'skip' ? 'secondary' : 'outline'}>{DECISION_LABELS[row.decision]}</Badge>
        </div>
      </div>

      {canReview && row.candidates.length > 0 ? (
        <div className="space-y-1 rounded-lg bg-muted/50 p-2">
          <p className="text-xs text-muted-foreground">Lançamento parecido já existente:</p>
          <ul className="space-y-1">
            {row.candidates.map((c) => (
              <li key={c.transactionId} className="flex items-center gap-2 text-xs">
                <input
                  type="radio"
                  name={`candidate-${row.id}`}
                  checked={selectedCandidate === c.transactionId}
                  onChange={() => setSelectedCandidate(c.transactionId)}
                  disabled={disabled}
                />
                <span>
                  {formatIsoDate(c.occurredOn)} · {formatBRL(c.amountCents)} · {c.source}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              disabled={disabled || !selectedCandidate}
              onClick={() => selectedCandidate && onDecide({ decision: 'match', matchedTransactionId: selectedCandidate })}
            >
              É o mesmo
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onDecide({ decision: 'new' })}>
              É outro
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        {canEditCategory ? (
          <select
            value={row.suggestedCategoryId ?? ''}
            disabled={disabled}
            onChange={(e) => onDecide({ decision: 'new', categoryId: e.target.value || null })}
            className={selectClass}
          >
            <option value="">A revisar</option>
            {visibleCategories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-xs text-muted-foreground">
            {row.decision === 'duplicate' ? 'Já existe nesta conta' : 'Categoria mantida do lançamento existente'}
          </span>
        )}

        {canSkip ? (
          <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => onDecide({ decision: 'skip' })}>
            Ignorar
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function formatIsoDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function formatDateTime(value: Date | null): string {
  if (!value) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Sao_Paulo',
  }).format(value);
}
