import { addToIsoDate, monthEndIso, monthStartIso, todayIso } from '@/server/api/schemas';

/**
 * Período do relatório a partir da query string de `/api/relatorios/pdf`:
 * `periodo` = `mes-atual` (padrão) | `mes-anterior` | `personalizado` (com
 * `de`/`ate` em YYYY-MM-DD — validados depois por `validateReportPeriod`).
 */
export function resolveReportPeriod(params: URLSearchParams, today = todayIso()): { from: string; to: string } {
  const periodo = params.get('periodo') ?? 'mes-atual';
  if (periodo === 'personalizado') {
    return { from: params.get('de') ?? '', to: params.get('ate') ?? '' };
  }
  const reference = periodo === 'mes-anterior' ? addToIsoDate(monthStartIso(today), { months: -1 }) : today;
  return { from: monthStartIso(reference), to: monthEndIso(reference) };
}

function slugify(value: string): string {
  const slug = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'carteira';
}

/** `relatorio-casa-2026-12.pdf`, `relatorio-casa-2026-01_2026-12.pdf` ou `..._2026-01-15_2026-02-10.pdf`. */
export function reportFileName(walletName: string, from: string, to: string): string {
  const wholeMonths = from === monthStartIso(from) && to === monthEndIso(to);
  const period = wholeMonths
    ? from.slice(0, 7) === to.slice(0, 7)
      ? from.slice(0, 7)
      : `${from.slice(0, 7)}_${to.slice(0, 7)}`
    : `${from}_${to}`;
  return `relatorio-${slugify(walletName)}-${period}.pdf`;
}
