import { readFileSync } from 'node:fs';
import { clampChroma, converter, formatHex, parse } from 'culori';
import { describe, expect, it } from 'vitest';
import { previousPeriod } from '@/server/dal/periodReport';
import { buildReportPalette, GLOBALS_CSS_PATH, getReportPalette, parseRootTokens } from '@/server/reports/palette';
import { formatPeriodLabel, toPdfText } from '@/server/reports/pdf';
import { reportFileName, resolveReportPeriod } from '@/server/reports/request';

const css = readFileSync(GLOBALS_CSS_PATH, 'utf8');
const HEX = /^#[0-9a-f]{6}$/;

describe('paleta do relatório (tokens OKLCH de globals.css)', () => {
  it('converte cada token do :root para o hex sRGB correspondente', () => {
    const tokens = parseRootTokens(css);
    const expected = (name: string) => formatHex(clampChroma(parse(tokens.get(name)!)!, 'oklch'));
    const palette = getReportPalette();

    expect(palette.navy).toBe(expected('background'));
    expect(palette.silver).toBe(expected('foreground'));
    expect(palette.primary).toBe(expected('primary'));
    expect(palette.income).toBe(expected('income'));
    expect(palette.expense).toBe(expected('destructive'));
    expect(palette.chart).toEqual(['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'].map(expected));
    for (const value of Object.values(palette).flat()) expect(value).toMatch(HEX);
  });

  it('usa o bloco :root (não o .dark) e acompanha mudanças nos tokens', () => {
    expect(parseRootTokens(css).get('background')).toBe('oklch(0.24 0.045 262)');
    const tweaked = css.replace('--primary: oklch(0.62 0.19 303);', '--primary: oklch(0.62 0.19 140);');
    expect(tweaked).not.toBe(css);
    expect(buildReportPalette(tweaked).primary).not.toBe(getReportPalette().primary);
  });

  it('variantes para papel branco são mais escuras que os tokens de receita/despesa', () => {
    const p = getReportPalette();
    const toOklch = converter('oklch');
    const lightness = (hex: string) => toOklch(hex)!.l;
    const hue = (hex: string) => toOklch(hex)!.h!;
    expect(lightness(p.incomeOnLight)).toBeLessThan(lightness(p.income));
    expect(lightness(p.expenseOnLight)).toBeLessThan(lightness(p.expense));
    // Mesmo matiz do token (tolerância de arredondamento do hex).
    expect(Math.abs(hue(p.incomeOnLight) - hue(p.income))).toBeLessThan(6);
    expect(Math.abs(hue(p.expenseOnLight) - hue(p.expense))).toBeLessThan(6);
  });

  it('falha alto se um token sumir', () => {
    expect(() => buildReportPalette(css.replace(/--income:[^;]+;/, ''))).toThrow('--income');
  });
});

describe('parâmetros e nome do arquivo', () => {
  it('resolve mês atual, mês anterior e intervalo personalizado', () => {
    const today = '2026-12-23';
    expect(resolveReportPeriod(new URLSearchParams(), today)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(resolveReportPeriod(new URLSearchParams('periodo=mes-anterior'), today)).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(resolveReportPeriod(new URLSearchParams('periodo=mes-anterior'), '2026-01-31')).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
    expect(
      resolveReportPeriod(new URLSearchParams('periodo=personalizado&de=2026-01-15&ate=2026-02-10'), today),
    ).toEqual({ from: '2026-01-15', to: '2026-02-10' });
  });

  it('nome inclui carteira (sem acento) e período', () => {
    expect(reportFileName('Casa', '2026-12-01', '2026-12-31')).toBe('relatorio-casa-2026-12.pdf');
    expect(reportFileName('Condomínio Solar', '2026-01-01', '2026-12-31')).toBe(
      'relatorio-condominio-solar-2026-01_2026-12.pdf',
    );
    expect(reportFileName('Casa', '2026-01-15', '2026-02-10')).toBe('relatorio-casa-2026-01-15_2026-02-10.pdf');
    expect(reportFileName('🏠', '2026-12-01', '2026-12-31')).toBe('relatorio-carteira-2026-12.pdf');
  });

  it('período anterior: mesmos meses cheios ou mesma quantidade de dias', () => {
    expect(previousPeriod('2026-03-01', '2026-03-31')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(previousPeriod('2026-01-01', '2026-12-31')).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    expect(previousPeriod('2026-01-15', '2026-02-10')).toEqual({ from: '2025-12-19', to: '2026-01-14' });
  });
});

describe('texto do PDF', () => {
  it('rótulo do período', () => {
    expect(formatPeriodLabel('2026-12-01', '2026-12-31')).toBe('Dezembro de 2026');
    expect(formatPeriodLabel('2026-01-01', '2026-03-31')).toBe('Janeiro de 2026 a Março de 2026');
    expect(formatPeriodLabel('2026-01-15', '2026-02-10')).toBe('15/01/2026 a 10/02/2026');
  });

  it('remove o que a fonte padrão não desenha e mantém acentos', () => {
    expect(toPdfText('Pão de açúcar 🍞 — “ok”')).toBe('Pão de açúcar — “ok”');
  });
});
