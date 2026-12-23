import 'server-only';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { clampChroma, formatHex, parse, type Oklch } from 'culori';

/**
 * Paleta do relatório PDF, derivada dos tokens OKLCH de `src/app/globals.css`
 * (bloco `:root`) — nunca hardcoded: se alguém ajustar um token, o PDF segue
 * junto. PDFKit/resvg só entendem sRGB, por isso a conversão para hex (com
 * `clampChroma` para trazer cores fora do gamut sRGB para dentro dele).
 *
 * O arquivo é lido em runtime (cwd do projeto); na Vercel ele entra no bundle
 * da função via `outputFileTracingIncludes` em `next.config.ts`.
 */

type TokenName =
  | 'background'
  | 'foreground'
  | 'card'
  | 'primary'
  | 'primary-foreground'
  | 'muted-foreground'
  | 'accent'
  | 'destructive'
  | 'income'
  | 'income-foreground'
  | 'chart-1'
  | 'chart-2'
  | 'chart-3'
  | 'chart-4'
  | 'chart-5';

export interface ReportPalette {
  /** Navy das faixas de destaque (capa, cabeçalhos de seção, cards de resumo). */
  navy: string;
  /** Navy um pouco mais claro (`--card`), para cards sobre a faixa navy. */
  navyCard: string;
  /** Prata/cinza-claro (`--foreground`), texto sobre o navy. */
  silver: string;
  /** Texto secundário sobre o navy (`--muted-foreground`). */
  silverMuted: string;
  /** Roxo/violeta de ênfase (`--primary`). */
  primary: string;
  primaryForeground: string;
  accent: string;
  /** `--income`: receita (sobre fundo navy/escuro, e em barras/marcadores). */
  income: string;
  incomeForeground: string;
  /** `--destructive`: despesa (sobre fundo navy/escuro, e em barras/marcadores). */
  expense: string;
  /**
   * Mesma cor (matiz/croma) de `--income`/`--destructive` com luminosidade
   * reduzida para texto sobre o corpo branco — os tokens foram desenhados
   * para fundo escuro e ficam com contraste baixo em papel branco.
   */
  incomeOnLight: string;
  expenseOnLight: string;
  /** `--chart-1..5`, na ordem — as mesmas cores dos gráficos do dashboard. */
  chart: [string, string, string, string, string];
  /**
   * Tons do corpo claro (texto, texto secundário, linhas, zebra das tabelas),
   * derivados do matiz do navy (`--background`) para o corpo branco não
   * destoar da identidade — o app não tem tokens de tema claro.
   */
  ink: string;
  inkMuted: string;
  rule: string;
  surface: string;
}

/** Extrai as declarações `--nome: valor;` do primeiro bloco `:root { ... }`. */
export function parseRootTokens(css: string): Map<string, string> {
  const block = /:root\s*\{([^}]*)\}/.exec(css);
  if (!block) throw new Error('Bloco :root não encontrado em globals.css');
  const tokens = new Map<string, string>();
  for (const match of block[1]!.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
    tokens.set(match[1]!, match[2]!.trim());
  }
  return tokens;
}

function toOklch(value: string, name: string): Oklch {
  const parsed = parse(value);
  if (!parsed || parsed.mode !== 'oklch') {
    throw new Error(`Token --${name} não é uma cor OKLCH válida: ${value}`);
  }
  return parsed;
}

/** OKLCH → hex sRGB (croma reduzido até caber no gamut, preservando L e H). */
export function oklchToHex(color: Oklch): string {
  return formatHex(clampChroma(color, 'oklch'));
}

/** Luminosidade máxima das variantes "sobre fundo claro" (texto em papel branco). */
const ON_LIGHT_MAX_L = 0.5;

export function buildReportPalette(css: string): ReportPalette {
  const tokens = parseRootTokens(css);
  const color = (name: TokenName): Oklch => {
    const value = tokens.get(name);
    if (!value) throw new Error(`Token --${name} ausente em globals.css`);
    return toOklch(value, name);
  };
  const hex = (name: TokenName) => oklchToHex(color(name));
  const onLight = (name: TokenName) => {
    const c = color(name);
    return oklchToHex({ ...c, l: Math.min(c.l, ON_LIGHT_MAX_L) });
  };
  const navy = color('background');

  return {
    navy: hex('background'),
    navyCard: hex('card'),
    silver: hex('foreground'),
    silverMuted: hex('muted-foreground'),
    primary: hex('primary'),
    primaryForeground: hex('primary-foreground'),
    accent: hex('accent'),
    income: hex('income'),
    incomeForeground: hex('income-foreground'),
    expense: hex('destructive'),
    incomeOnLight: onLight('income'),
    expenseOnLight: onLight('destructive'),
    chart: [hex('chart-1'), hex('chart-2'), hex('chart-3'), hex('chart-4'), hex('chart-5')],
    ink: hex('background'),
    inkMuted: oklchToHex({ ...navy, l: 0.5, c: 0.03 }),
    rule: oklchToHex({ ...navy, l: 0.9, c: 0.012 }),
    surface: oklchToHex({ ...navy, l: 0.975, c: 0.006 }),
  };
}

export const GLOBALS_CSS_PATH = path.join(process.cwd(), 'src', 'app', 'globals.css');

let cached: ReportPalette | undefined;

/** Paleta do relatório (lida e convertida uma vez por instância). */
export function getReportPalette(): ReportPalette {
  cached ??= buildReportPalette(readFileSync(GLOBALS_CSS_PATH, 'utf8'));
  return cached;
}
