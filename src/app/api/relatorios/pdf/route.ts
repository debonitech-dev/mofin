import '@/server/auth';
import { connection, type NextRequest } from 'next/server';
import { requireWalletContext } from '@/server/dal/context';
import { getPeriodReportData, ReportError } from '@/server/dal/periodReport';
import { renderPeriodReportStream } from '@/server/reports/pdf';
import { reportFileName, resolveReportPeriod } from '@/server/reports/request';
import { logger } from '@/server/security/logger';
import { createRateLimiter, type RateLimiter } from '@/server/security/ratelimit';

/**
 * GET /api/relatorios/pdf — relatório executivo em PDF da carteira ATIVA
 * (.omc/specs/spec-relatorio-pdf.md). A carteira vem só da sessão + cookie
 * `active_wallet_id` (`requireWalletContext`), nunca da query string.
 *
 * Query: `periodo` (ver `resolveReportPeriod`), `conta` e `categoria`
 * opcionais (ids da própria carteira). Resposta em stream (sem o teto de
 * corpo de uma função não-streamada), como anexo com nome
 * `relatorio-<carteira>-<período>.pdf`.
 */

export const maxDuration = 60;

// fail-closed: a geração é síncrona e pesada de CPU (PDFKit + ECharts/resvg), então uma queda do
// limiter não deve liberar rajadas sem teto — diferente dos fluxos centrais do app, que são fail-open.
let reportLimiter: RateLimiter | undefined;
let testLimiter: RateLimiter | null = null;

function getReportLimiter(): RateLimiter {
  if (testLimiter) return testLimiter;
  reportLimiter ??= createRateLimiter({ name: 'report-pdf', limit: 30, window: '1 h', mode: 'fail-closed' });
  return reportLimiter;
}

/** Somente testes: injeta um limiter em memória. `null` desfaz. */
export function setReportLimiterForTests(override: RateLimiter | null): void {
  testLimiter = override;
}

export async function GET(request: NextRequest): Promise<Response> {
  await connection();
  const ctx = await requireWalletContext();

  const limited = await getReportLimiter().limit(`user:${ctx.userId}`);
  if (!limited.success) {
    return new Response('Muitos relatórios gerados. Tente novamente mais tarde.', { status: 429 });
  }

  const params = request.nextUrl.searchParams;
  const { from, to } = resolveReportPeriod(params);
  const accountId = params.get('conta') || undefined;
  const categoryId = params.get('categoria') || undefined;

  let data;
  try {
    data = await getPeriodReportData(ctx, { from, to, accountId, categoryId });
  } catch (error) {
    if (error instanceof ReportError) return new Response(error.message, { status: 400 });
    throw error;
  }

  logger.info({ event: 'report_pdf_generated', walletId: ctx.walletId, rows: data.transactions.length });
  return new Response(renderPeriodReportStream(data), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${reportFileName(data.walletName, from, to)}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
