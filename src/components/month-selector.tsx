import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';

/**
 * Navegação de mês (dashboard, contas a pagar): setas em ícone em vez de
 * texto "← Mês anterior" / "Próximo mês →", que quebrava/espremia em
 * telas estreitas.
 */
export function MonthSelector({
  month,
  label,
  basePath,
  testId,
  buildHref,
}: {
  month: string;
  label: string;
  basePath: string;
  testId?: string;
  /** Para páginas com outros filtros na URL (ex. /lancamentos): monta o href preservando-os. */
  buildHref?: (month: string) => string;
}) {
  const hrefFor = (delta: number) => {
    const target = shiftMonth(month, delta);
    return buildHref ? buildHref(target) : `${basePath}?mes=${target}`;
  };

  return (
    <div
      data-testid={testId}
      className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-2 py-1.5"
    >
      <Link
        href={hrefFor(-1)}
        aria-label="Mês anterior"
        className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <ChevronLeft className="size-4.5" aria-hidden="true" />
      </Link>
      <span className="text-sm font-medium capitalize">{label}</span>
      <Link
        href={hrefFor(1)}
        aria-label="Próximo mês"
        className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <ChevronRight className="size-4.5" aria-hidden="true" />
      </Link>
    </div>
  );
}

export function shiftMonth(month: string, delta: number): string {
  const [year, mm] = month.split('-').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, mm - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthLabel(month: string): string {
  const [year, mm] = month.split('-').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, mm - 1, 1));
  return new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    date,
  );
}
