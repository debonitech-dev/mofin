import 'server-only';
import PDFDocument from 'pdfkit';
import { formatBRL } from '@/lib/money';
import { APP_TIME_ZONE } from '@/lib/dates';
import { monthEndIso, monthStartIso } from '@/server/api/schemas';
import type { PeriodReportData } from '@/server/dal/periodReport';
import { getIconPng, getLogoPng, renderCategoryPiePng } from './chart';
import { getReportPalette, type ReportPalette } from './palette';

/**
 * Monta o relatório executivo em PDF (PDFKit) e devolve um stream web.
 *
 * Identidade visual (spec §Identidade visual): capa navy com a logo; faixas
 * navy só nos blocos de destaque (cabeçalhos de seção, cards do resumo,
 * cabeçalho das tabelas) e corpo branco; cores de `globals.css` via
 * `getReportPalette()`. Fonte: Helvetica (padrão do PDF, sem arquivo de
 * fonte) — sans-serif com o mesmo peso visual (negrito nos totais).
 *
 * Streaming de verdade: sem `bufferPages`, o PDFKit emite cada página quando
 * a seguinte é aberta; o rodapé (com o número da página) é desenhado na
 * abertura de cada página, então não é preciso reter o documento inteiro.
 */

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const M = 40;
const CONTENT_W = PAGE_W - 2 * M;
/** Limite inferior do conteúdo (acima do rodapé). */
const BOTTOM = PAGE_H - M - 24;

const FONT = 'Helvetica';
const FONT_BOLD = 'Helvetica-Bold';

/** Caracteres extras do WinAnsi (fontes padrão do PDF) fora do Latin-1. */
const WIN_ANSI_EXTRAS = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');

/** Remove o que a fonte padrão não sabe desenhar (ex.: emoji em nomes). */
export function toPdfText(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WIN_ANSI_EXTRAS.has(ch)) out += ch;
  }
  return out.replace(/\s+/g, ' ').trim();
}

const MONTHS = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

function fmtDate(iso: string): string {
  return iso.split('-').reverse().join('/');
}

export function formatPeriodLabel(from: string, to: string): string {
  const monthLabel = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} de ${iso.slice(0, 4)}`;
  if (from === monthStartIso(from) && to === monthEndIso(to)) {
    return from.slice(0, 7) === to.slice(0, 7) ? monthLabel(from) : `${monthLabel(from)} a ${monthLabel(to)}`;
  }
  return `${fmtDate(from)} a ${fmtDate(to)}`;
}

function fmtPct(fraction: number): string {
  return `${(fraction * 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

function fmtSigned(cents: number): string {
  if (cents === 0) return formatBRL(0);
  return `${cents < 0 ? '-' : '+'} ${formatBRL(Math.abs(cents))}`;
}

function fmtGeneratedAt(date: Date): string {
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: APP_TIME_ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')} às ${get('hour')}:${get('minute')}`;
}

type Doc = PDFKit.PDFDocument;

class ReportWriter {
  private pageNo = 0;
  private readonly generatedLabel: string;
  /**
   * Ícone do rodapé aberto UMA vez: o PDFKit só reaproveita imagem passada por
   * caminho; com Buffer, embutiria o PNG de novo em cada página. O objeto de
   * `openImage` (não tipado em @types/pdfkit) é aceito por `doc.image`.
   */
  private footerIcon?: Buffer;

  constructor(
    private readonly doc: Doc,
    private readonly p: ReportPalette,
    generatedAt: Date,
  ) {
    this.generatedLabel = fmtGeneratedAt(generatedAt);
  }

  // ---- primitivas ---------------------------------------------------------

  private fit(text: string, width: number, font: string, size: number): string {
    const clean = toPdfText(text);
    this.doc.font(font).fontSize(size);
    if (this.doc.widthOfString(clean) <= width) return clean;
    let cut = clean;
    while (cut.length > 0 && this.doc.widthOfString(`${cut}…`) > width) cut = cut.slice(0, -1);
    return `${cut.trimEnd()}…`;
  }

  /** Texto numa linha (sem quebra), alinhado à esquerda ou à direita dentro de `width`. */
  private cell(
    text: string,
    x: number,
    y: number,
    width: number,
    opts: { font?: string; size?: number; color: string; align?: 'left' | 'right' | 'center' },
  ): void {
    const font = opts.font ?? FONT;
    const size = opts.size ?? 9;
    const value = this.fit(text, width, font, size);
    const w = this.doc.widthOfString(value);
    const dx = opts.align === 'right' ? width - w : opts.align === 'center' ? (width - w) / 2 : 0;
    this.doc.fillColor(opts.color).text(value, x + dx, y, { lineBreak: false });
  }

  private newPage(cover = false): void {
    this.doc.addPage({ size: 'A4', margin: M });
    this.pageNo += 1;
    if (cover) this.doc.rect(0, 0, PAGE_W, PAGE_H).fill(this.p.navy);
    this.drawFooter(cover);
    this.doc.x = M;
    this.doc.y = M;
  }

  private drawFooter(onNavy: boolean): void {
    const doc = this.doc;
    const y = PAGE_H - M + 6;
    const color = onNavy ? this.p.silverMuted : this.p.inkMuted;
    if (!onNavy) doc.moveTo(M, y - 8).lineTo(PAGE_W - M, y - 8).lineWidth(0.5).strokeColor(this.p.rule).stroke();
    this.footerIcon ??= (doc as unknown as { openImage(src: Buffer): Buffer }).openImage(getIconPng());
    doc.image(this.footerIcon, M, y - 3, { width: 14, height: 14 });
    this.cell(`Gerado por Mofin · ${this.generatedLabel}`, M + 20, y, 300, { size: 8, color });
    this.cell(`Página ${this.pageNo}`, PAGE_W - M - 100, y, 100, { size: 8, color, align: 'right' });
  }

  private ensureSpace(height: number): boolean {
    if (this.doc.y + height <= BOTTOM) return false;
    this.newPage();
    return true;
  }

  /** Faixa navy com o título; `minSpace` = altura mínima livre (título + início do conteúdo). */
  private sectionHeader(title: string, minSpace = 80): void {
    this.ensureSpace(minSpace);
    const doc = this.doc;
    const y = doc.y;
    doc.roundedRect(M, y, CONTENT_W, 26, 6).fill(this.p.navy);
    doc.rect(M, y, 4, 26).fill(this.p.primary);
    this.cell(title, M + 14, y + 8, CONTENT_W - 28, { font: FONT_BOLD, size: 11, color: this.p.silver });
    doc.y = y + 38;
  }

  private note(text: string): void {
    this.doc
      .font(FONT)
      .fontSize(8)
      .fillColor(this.p.inkMuted)
      .text(toPdfText(text), M, this.doc.y, { width: CONTENT_W });
    this.doc.y += 6;
  }

  // ---- seções ---------------------------------------------------------------

  cover(data: PeriodReportData): void {
    this.newPage(true);
    const doc = this.doc;
    const p = this.p;

    // Detalhe gráfico: anéis translúcidos no tom de ênfase (como o brilho da logo).
    doc.save();
    doc.circle(PAGE_W + 40, PAGE_H - 60, 260).lineWidth(48).strokeOpacity(0.18).strokeColor(p.primary).stroke();
    doc.circle(-60, 40, 160).lineWidth(28).strokeOpacity(0.12).strokeColor(p.accent).stroke();
    doc.restore();

    const logoSize = 170;
    doc.image(getLogoPng(), (PAGE_W - logoSize) / 2, 150, { width: logoSize, height: logoSize });

    let y = 360;
    this.cell('RELATÓRIO FINANCEIRO', M, y, CONTENT_W, { font: FONT_BOLD, size: 11, color: p.silverMuted, align: 'center' });
    y += 26;
    this.cell(data.walletName, M, y, CONTENT_W, { font: FONT_BOLD, size: 30, color: p.primary, align: 'center' });
    y += 46;
    this.cell(formatPeriodLabel(data.from, data.to), M, y, CONTENT_W, { size: 16, color: p.silver, align: 'center' });
    y += 28;
    doc.roundedRect((PAGE_W - 60) / 2, y, 60, 3, 1.5).fill(p.primary);
    y += 18;

    const filters = [
      data.accountName ? `Conta: ${data.accountName}` : null,
      data.categoryName ? `Categoria: ${data.categoryName}` : null,
    ].filter(Boolean);
    this.cell(filters.length > 0 ? filters.join(' · ') : 'Todas as contas e categorias', M, y, CONTENT_W, {
      size: 10,
      color: p.silverMuted,
      align: 'center',
    });
    this.cell(`${fmtDate(data.from)} a ${fmtDate(data.to)}`, M, y + 16, CONTENT_W, {
      size: 10,
      color: p.silverMuted,
      align: 'center',
    });
  }

  executiveSummary(data: PeriodReportData): void {
    this.newPage();
    this.sectionHeader('Resumo executivo');
    const doc = this.doc;
    const p = this.p;
    const { incomeCents, expenseCents, netCents, savingsRate } = data.summary;

    const bandY = doc.y;
    const bandH = 78;
    doc.roundedRect(M, bandY, CONTENT_W, bandH, 8).fill(p.navy);
    const gap = 8;
    const cardW = (CONTENT_W - 16 - gap * 3) / 4;
    const cards: Array<{ label: string; value: string; color: string }> = [
      { label: 'RECEITAS', value: formatBRL(incomeCents), color: p.income },
      { label: 'DESPESAS', value: expenseCents > 0 ? `- ${formatBRL(expenseCents)}` : formatBRL(0), color: p.expense },
      { label: 'SALDO LÍQUIDO', value: fmtSigned(netCents), color: netCents < 0 ? p.expense : p.income },
      { label: 'TAXA DE POUPANÇA', value: savingsRate === null ? '—' : fmtPct(savingsRate), color: p.silver },
    ];
    cards.forEach((card, i) => {
      const x = M + 8 + i * (cardW + gap);
      doc.roundedRect(x, bandY + 8, cardW, bandH - 16, 6).fill(p.navyCard);
      this.cell(card.label, x + 10, bandY + 20, cardW - 20, { font: FONT_BOLD, size: 7, color: p.silverMuted });
      this.cell(card.value, x + 10, bandY + 38, cardW - 20, { font: FONT_BOLD, size: 13, color: card.color });
    });
    doc.y = bandY + bandH + 10;
    if (data.categoryName) this.note('Valores filtrados pela categoria selecionada.');
    doc.y += 8;
  }

  balance(data: PeriodReportData): void {
    this.sectionHeader('Saldo no período');
    const p = this.p;
    const doc = this.doc;
    const { openingCents, inflowCents, outflowCents, closingCents } = data.balance;
    const rows: Array<{ label: string; value: string; color: string; bold?: boolean }> = [
      { label: `Saldo inicial (${fmtDate(data.from)})`, value: formatBRL(openingCents), color: p.ink },
      { label: 'Entradas', value: fmtSigned(inflowCents), color: p.incomeOnLight },
      { label: 'Saídas', value: fmtSigned(-outflowCents), color: p.expenseOnLight },
      { label: `Saldo final (${fmtDate(data.to)})`, value: formatBRL(closingCents), color: p.ink, bold: true },
    ];
    for (const [i, row] of rows.entries()) {
      const y = doc.y;
      if (row.bold) doc.moveTo(M, y - 2).lineTo(PAGE_W - M, y - 2).lineWidth(0.8).strokeColor(p.ink).stroke();
      else if (i % 2 === 0) doc.rect(M, y - 2, CONTENT_W, 18).fill(p.surface);
      const font = row.bold ? FONT_BOLD : FONT;
      this.cell(row.label, M + 8, y + 3, 300, { font, size: 10, color: p.ink });
      this.cell(row.value, PAGE_W - M - 208, y + 3, 200, { font: row.bold ? FONT_BOLD : FONT, size: 10, color: row.color, align: 'right' });
      doc.y = y + 18;
    }
    doc.y += 4;
    this.note(
      data.accountName
        ? `Saldo da conta ${data.accountName}, incluindo transferências.`
        : 'Saldo das contas ativas da carteira, como no dashboard (vale-alimentação/combustível e contas arquivadas ficam de fora). Transferências entre essas contas se anulam.',
    );
    doc.y += 8;
  }

  categories(data: PeriodReportData): void {
    this.sectionHeader('Despesas por categoria', 230);
    const p = this.p;
    const doc = this.doc;
    if (data.categories.length === 0) {
      this.note('Nenhuma despesa no período.');
      doc.y += 8;
      return;
    }

    // Até 5 fatias com as cores --chart-1..5; acima disso, top 4 + "Outras".
    const grouped = data.categories.length > 5;
    const colorAt = (i: number) => p.chart[grouped ? Math.min(i, 4) : i]!;
    const pieSlices = grouped
      ? [
          ...data.categories.slice(0, 4).map((c, i) => ({ value: c.amountCents, color: p.chart[i]! })),
          { value: data.categories.slice(4).reduce((s, c) => s + c.amountCents, 0), color: p.chart[4] },
        ]
      : data.categories.map((c, i) => ({ value: c.amountCents, color: p.chart[i]! }));

    const pieSize = 170;
    this.ensureSpace(pieSize + 10);
    const pieY = doc.y;
    doc.image(renderCategoryPiePng(pieSlices, pieSize, '#ffffff'), M, pieY, { width: pieSize, height: pieSize });

    const tableX = M + pieSize + 20;
    const tableW = PAGE_W - M - tableX;
    let y = pieY;
    const headerRow = (yy: number) => {
      this.cell('Categoria', tableX + 16, yy, tableW - 150, { font: FONT_BOLD, size: 8, color: p.inkMuted });
      this.cell('Valor', tableX + tableW - 140, yy, 90, { font: FONT_BOLD, size: 8, color: p.inkMuted, align: 'right' });
      this.cell('%', tableX + tableW - 45, yy, 45, { font: FONT_BOLD, size: 8, color: p.inkMuted, align: 'right' });
    };
    headerRow(y);
    y += 14;
    for (const [i, c] of data.categories.entries()) {
      if (y + 16 > BOTTOM) {
        this.newPage();
        y = doc.y;
        headerRow(y);
        y += 14;
      }
      if (grouped && i === 4) {
        this.cell('Outras (demais categorias):', tableX + 16, y + 2, tableW - 16, { size: 7, color: p.inkMuted });
        y += 12;
      }
      doc.roundedRect(tableX, y + 1, 9, 9, 2).fill(colorAt(i));
      this.cell(c.name, tableX + 16, y + 2, tableW - 160, { size: 9, color: p.ink });
      this.cell(formatBRL(c.amountCents), tableX + tableW - 140, y + 2, 90, { size: 9, color: p.expenseOnLight, align: 'right' });
      this.cell(fmtPct(c.pct), tableX + tableW - 45, y + 2, 45, { size: 9, color: p.ink, align: 'right' });
      y += 16;
    }
    y += 2;
    doc.moveTo(tableX, y).lineTo(PAGE_W - M, y).lineWidth(0.5).strokeColor(p.rule).stroke();
    this.cell('Total', tableX + 16, y + 5, tableW - 160, { font: FONT_BOLD, size: 9, color: p.ink });
    this.cell(formatBRL(data.summary.expenseCents), tableX + tableW - 140, y + 5, 90, {
      font: FONT_BOLD,
      size: 9,
      color: p.expenseOnLight,
      align: 'right',
    });
    y += 22;
    doc.y = Math.max(y, pieY + pieSize + 10);
    doc.y += 8;
  }

  comparison(data: PeriodReportData): void {
    this.sectionHeader('Comparação com o período anterior');
    const p = this.p;
    const doc = this.doc;
    const prev = data.previous;
    const prevLabel = formatPeriodLabel(prev.from, prev.to);
    let sentence: string;
    if (prev.changePct === null) {
      sentence = `Saldo líquido de ${fmtSigned(data.summary.netCents)} no período, contra ${formatBRL(0)} em ${prevLabel} — sem base para variação percentual.`;
    } else {
      const direction = prev.changePct > 0 ? 'melhora' : prev.changePct < 0 ? 'piora' : 'estabilidade';
      const signedPct = `${prev.changePct > 0 ? '+' : ''}${fmtPct(prev.changePct)}`;
      sentence = `Saldo líquido de ${fmtSigned(data.summary.netCents)} no período, contra ${fmtSigned(prev.netCents)} em ${prevLabel}: variação de ${signedPct} (${direction}).`;
    }
    doc.font(FONT).fontSize(10).fillColor(p.ink).text(toPdfText(sentence), M, doc.y, { width: CONTENT_W });
    doc.y += 10;

    const colW = 130;
    const xCur = PAGE_W - M - colW * 2;
    const xPrev = PAGE_W - M - colW;
    let y = doc.y;
    this.cell('Período atual', xCur, y, colW - 8, { font: FONT_BOLD, size: 8, color: p.inkMuted, align: 'right' });
    this.cell('Período anterior', xPrev, y, colW - 8, { font: FONT_BOLD, size: 8, color: p.inkMuted, align: 'right' });
    y += 14;
    const rows: Array<[string, number, number, 'income' | 'expense' | 'net']> = [
      ['Receitas', data.summary.incomeCents, prev.incomeCents, 'income'],
      ['Despesas', data.summary.expenseCents, prev.expenseCents, 'expense'],
      ['Saldo líquido', data.summary.netCents, prev.netCents, 'net'],
    ];
    for (const [i, [label, cur, before, kind]] of rows.entries()) {
      if (i % 2 === 0) doc.rect(M, y - 3, CONTENT_W, 18).fill(p.surface);
      const bold = kind === 'net';
      const fmt = (v: number) => (kind === 'expense' ? (v > 0 ? `- ${formatBRL(v)}` : formatBRL(0)) : kind === 'net' ? fmtSigned(v) : formatBRL(v));
      const color = (v: number) =>
        kind === 'income' ? p.incomeOnLight : kind === 'expense' ? p.expenseOnLight : v < 0 ? p.expenseOnLight : p.incomeOnLight;
      this.cell(label, M + 8, y + 1, 200, { font: bold ? FONT_BOLD : FONT, size: 10, color: p.ink });
      this.cell(fmt(cur), xCur, y + 1, colW - 8, { font: bold ? FONT_BOLD : FONT, size: 10, color: color(cur), align: 'right' });
      this.cell(fmt(before), xPrev, y + 1, colW - 8, { font: bold ? FONT_BOLD : FONT, size: 10, color: color(before), align: 'right' });
      y += 18;
    }
    doc.y = y + 4;
    this.note(`Período anterior: ${fmtDate(prev.from)} a ${fmtDate(prev.to)} (mesma duração).`);
    doc.y += 8;
  }

  budget(data: PeriodReportData): void {
    if (data.budget.length === 0) return;
    this.sectionHeader('Orçamento do mês');
    const p = this.p;
    const doc = this.doc;
    const cols = { cat: M + 8, limit: M + 250, spent: M + 345, pct: M + 440 };
    let y = doc.y;
    this.cell('Categoria', cols.cat, y, 230, { font: FONT_BOLD, size: 8, color: p.inkMuted });
    this.cell('Limite', cols.limit, y, 85, { font: FONT_BOLD, size: 8, color: p.inkMuted, align: 'right' });
    this.cell('Gasto', cols.spent, y, 85, { font: FONT_BOLD, size: 8, color: p.inkMuted, align: 'right' });
    this.cell('Uso', cols.pct, y, 67, { font: FONT_BOLD, size: 8, color: p.inkMuted, align: 'right' });
    y += 14;
    for (const [i, b] of data.budget.entries()) {
      if (y + 18 > BOTTOM) {
        this.newPage();
        y = doc.y;
      }
      if (i % 2 === 0) doc.rect(M, y - 3, CONTENT_W, 17).fill(p.surface);
      const color = b.status === 'exceeded' ? p.expenseOnLight : p.ink;
      this.cell(b.categoryName, cols.cat, y + 1, 230, { size: 9, color: p.ink });
      this.cell(formatBRL(b.limitCents), cols.limit, y + 1, 85, { size: 9, color: p.ink, align: 'right' });
      this.cell(formatBRL(b.spentCents), cols.spent, y + 1, 85, { size: 9, color, align: 'right' });
      this.cell(fmtPct(b.pct), cols.pct, y + 1, 67, { font: b.status === 'ok' ? FONT : FONT_BOLD, size: 9, color, align: 'right' });
      y += 17;
    }
    doc.y = y + 12;
  }

  transactions(data: PeriodReportData): void {
    this.sectionHeader('Lançamentos do período');
    const p = this.p;
    const doc = this.doc;
    if (data.transactions.length === 0) {
      this.note('Nenhum lançamento no período.');
      return;
    }
    const cols = [
      { key: 'date', label: 'Data', x: M + 6, w: 52, align: 'left' as const },
      { key: 'desc', label: 'Descrição', x: M + 62, w: 178, align: 'left' as const },
      { key: 'cat', label: 'Categoria', x: M + 246, w: 100, align: 'left' as const },
      { key: 'acc', label: 'Conta', x: M + 352, w: 80, align: 'left' as const },
      { key: 'val', label: 'Valor', x: M + 436, w: CONTENT_W - 442, align: 'right' as const },
    ];
    const ROW_H = 16;
    const header = () => {
      const y = doc.y;
      doc.roundedRect(M, y, CONTENT_W, 18, 4).fill(p.navy);
      for (const c of cols) this.cell(c.label, c.x, y + 5, c.w, { font: FONT_BOLD, size: 8, color: p.silver, align: c.align });
      doc.y = y + 20;
    };
    header();
    for (const [i, t] of data.transactions.entries()) {
      if (doc.y + ROW_H > BOTTOM) {
        this.newPage();
        header();
      }
      const y = doc.y;
      if (i % 2 === 1) doc.rect(M, y, CONTENT_W, ROW_H).fill(p.surface);
      const isIncome = t.type === 'income';
      const values: Record<string, string> = {
        date: fmtDate(t.occurredOn),
        desc: t.description,
        cat: t.category?.name ?? 'Sem categoria',
        acc: t.account.name,
        val: `${isIncome ? '+' : '-'} ${formatBRL(t.amountCents)}`,
      };
      for (const c of cols) {
        const isValue = c.key === 'val';
        this.cell(values[c.key]!, c.x, y + 4.5, c.w, {
          font: isValue ? FONT_BOLD : FONT,
          size: 8,
          color: isValue ? (isIncome ? p.incomeOnLight : p.expenseOnLight) : c.key === 'desc' ? p.ink : p.inkMuted,
          align: c.align,
        });
      }
      doc.y = y + ROW_H;
    }
    if (doc.y + 22 > BOTTOM) this.newPage();
    const y = doc.y + 2;
    doc.moveTo(M, y).lineTo(PAGE_W - M, y).lineWidth(0.8).strokeColor(p.ink).stroke();
    this.cell(`${data.transactions.length} lançamento(s) · Saldo líquido do período`, M + 6, y + 6, 360, {
      font: FONT_BOLD,
      size: 9,
      color: p.ink,
    });
    const net = data.summary.netCents;
    this.cell(fmtSigned(net), cols[4]!.x, y + 6, cols[4]!.w, {
      font: FONT_BOLD,
      size: 9,
      color: net < 0 ? p.expenseOnLight : p.incomeOnLight,
      align: 'right',
    });
    doc.y = y + 22;
  }
}

/** Escreve o relatório inteiro em `doc` (sem chamar `end`). */
export function writePeriodReport(doc: Doc, data: PeriodReportData, generatedAt: Date): void {
  const writer = new ReportWriter(doc, getReportPalette(), generatedAt);
  writer.cover(data);
  writer.executiveSummary(data);
  writer.balance(data);
  writer.categories(data);
  writer.comparison(data);
  writer.budget(data);
  writer.transactions(data);
}

/**
 * Stream web do PDF, pronto para `new Response(stream)`. Os listeners são
 * ligados antes de escrever, então os bytes saem à medida que o PDFKit fecha
 * cada página. Um erro de montagem lança aqui (antes do 200), não no meio do stream.
 */
export function renderPeriodReportStream(data: PeriodReportData, generatedAt = new Date()): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const doc = new PDFDocument({
        size: 'A4',
        margin: M,
        autoFirstPage: false,
        info: {
          Title: toPdfText(`Relatório ${data.walletName} - ${formatPeriodLabel(data.from, data.to)}`),
          Author: 'Mofin',
          Creator: 'Mofin',
        },
      });
      doc.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
      doc.on('end', () => controller.close());
      doc.on('error', (error: Error) => controller.error(error));
      writePeriodReport(doc, data, generatedAt);
      doc.end();
    },
  });
}
