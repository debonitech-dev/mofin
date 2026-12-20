import { normalizeDescription } from '@/lib/text';
import { normalizeCategoryName } from '@/server/db/seed/categories';

/**
 * Categoria sugerida na importação (§5.3.2), gulosa e sem I/O:
 * 1. última categoria usada na carteira para a mesma descrição normalizada
 *    (e mesmo tipo);
 * 2. senão, palavras-chave → categoria padrão pelo `name_normalized`;
 * 3. senão, `null` (= "A revisar").
 *
 * Os dados (categorias ativas + histórico) são carregados pelo DAL
 * (`dal/imports.ts`), que é quem pode acessar o banco.
 */

export interface CategoryOption {
  id: string;
  kind: 'expense' | 'income';
  nameNormalized: string;
}

export interface CategorizedEntry {
  type: 'expense' | 'income' | 'transfer';
  description: string;
  categoryId: string | null;
}

export interface CategorizationData {
  categories: readonly CategoryOption[];
  /** chave `${type}|${descrição normalizada}` → categoryId. */
  history: ReadonlyMap<string, string>;
}

function historyKey(type: string, description: string): string {
  return `${type}|${normalizeDescription(description)}`;
}

/** Monta o mapa de histórico a partir de lançamentos ordenados do mais recente para o mais antigo. */
export function buildCategoryHistory(entriesNewestFirst: readonly CategorizedEntry[]): Map<string, string> {
  const history = new Map<string, string>();
  for (const entry of entriesNewestFirst) {
    if (!entry.categoryId || entry.type === 'transfer') continue;
    const key = historyKey(entry.type, entry.description);
    if (key.endsWith('|')) continue; // descrição vazia após normalizar
    if (!history.has(key)) history.set(key, entry.categoryId);
  }
  return history;
}

/** Palavras-chave (já normalizadas) → categoria padrão (seed). O padrão mais longo que casar vence. */
const KEYWORD_RULES: ReadonlyArray<{ kind: 'expense' | 'income'; category: string; patterns: readonly string[] }> = [
  {
    kind: 'expense',
    category: 'Mercado',
    patterns: ['mercado', 'supermercado', 'supermercados', 'atacadao', 'assai', 'carrefour', 'pao de acucar', 'hortifruti', 'sacolao', 'padaria'],
  },
  {
    kind: 'expense',
    category: 'Restaurantes',
    patterns: ['ifood', 'restaurante', 'lanchonete', 'pizzaria', 'burger', 'mcdonalds', 'churrascaria', 'cafeteria'],
  },
  {
    kind: 'expense',
    category: 'Transporte',
    patterns: ['uber', 'posto', 'combustivel', 'ipiranga', 'estacionamento', 'pedagio', 'sem parar', 'metro', 'cabify'],
  },
  { kind: 'expense', category: 'Moradia', patterns: ['aluguel', 'condominio', 'iptu'] },
  {
    kind: 'expense',
    category: 'Contas da casa',
    patterns: ['energia', 'enel', 'cemig', 'copel', 'sabesp', 'agua', 'gas', 'internet', 'vivo', 'claro', 'tim'],
  },
  {
    kind: 'expense',
    category: 'Saúde',
    patterns: ['farmacia', 'drogaria', 'drogasil', 'droga raia', 'hospital', 'clinica', 'laboratorio', 'unimed', 'dentista'],
  },
  { kind: 'expense', category: 'Educação', patterns: ['escola', 'faculdade', 'colegio', 'curso', 'udemy', 'alura', 'livraria'] },
  { kind: 'expense', category: 'Lazer', patterns: ['cinema', 'ingresso', 'ingressos', 'teatro', 'steam', 'show'] },
  {
    kind: 'expense',
    category: 'Assinaturas',
    patterns: ['netflix', 'spotify', 'amazon prime', 'prime video', 'disney', 'hbo', 'youtube premium', 'icloud', 'google one'],
  },
  {
    kind: 'expense',
    category: 'Compras',
    patterns: ['amazon', 'mercado livre', 'mercadolivre', 'shopee', 'magalu', 'americanas', 'aliexpress', 'shein'],
  },
  { kind: 'income', category: 'Salário', patterns: ['salario', 'folha de pagamento', 'pagamento salario'] },
  { kind: 'income', category: 'Rendimentos', patterns: ['rendimento', 'rendimentos', 'juros', 'dividendo', 'dividendos'] },
];

function keywordCategory(type: 'expense' | 'income', normalized: string): string | null {
  const haystack = ` ${normalized} `;
  let best: { category: string; length: number } | null = null;
  for (const rule of KEYWORD_RULES) {
    if (rule.kind !== type) continue;
    for (const pattern of rule.patterns) {
      if (haystack.includes(` ${pattern} `) && (!best || pattern.length > best.length)) {
        best = { category: normalizeCategoryName(rule.category), length: pattern.length };
      }
    }
  }
  return best?.category ?? null;
}

export function suggestCategory(
  entry: { type: 'expense' | 'income'; description: string },
  data: CategorizationData,
): string | null {
  const activeIds = new Set(data.categories.filter((c) => c.kind === entry.type).map((c) => c.id));

  const fromHistory = data.history.get(historyKey(entry.type, entry.description));
  if (fromHistory && activeIds.has(fromHistory)) return fromHistory;

  const keyword = keywordCategory(entry.type, normalizeDescription(entry.description));
  if (!keyword) return null;
  return data.categories.find((c) => c.kind === entry.type && c.nameNormalized === keyword)?.id ?? null;
}
