import { describe, expect, it } from 'vitest';
import { buildCategoryHistory, suggestCategory, type CategoryOption } from '@/server/import/categorize';

const categories: CategoryOption[] = [
  { id: 'mercado', kind: 'expense', nameNormalized: 'mercado' },
  { id: 'compras', kind: 'expense', nameNormalized: 'compras' },
  { id: 'assinaturas', kind: 'expense', nameNormalized: 'assinaturas' },
  { id: 'transporte', kind: 'expense', nameNormalized: 'transporte' },
  { id: 'lazer', kind: 'expense', nameNormalized: 'lazer' },
  { id: 'salario', kind: 'income', nameNormalized: 'salario' },
];

describe('categorize', () => {
  it('histórico (mesma descrição normalizada e tipo, mais recente) tem prioridade', () => {
    const history = buildCategoryHistory([
      { type: 'expense', description: 'UBER *TRIP 1234', categoryId: 'lazer' },
      { type: 'expense', description: 'uber trip 9999', categoryId: 'transporte' },
      { type: 'transfer', description: 'uber trip', categoryId: 'compras' },
    ]);
    expect(suggestCategory({ type: 'expense', description: 'UBER TRIP 18/12' }, { categories, history })).toBe('lazer');
  });

  it('histórico apontando para categoria arquivada/inexistente cai para palavras-chave', () => {
    const history = new Map([['expense|uber trip', 'arquivada']]);
    expect(suggestCategory({ type: 'expense', description: 'UBER TRIP' }, { categories, history })).toBe('transporte');
  });

  it('palavra-chave mais longa vence (mercado livre ⇒ Compras; amazon prime ⇒ Assinaturas)', () => {
    const data = { categories, history: new Map<string, string>() };
    expect(suggestCategory({ type: 'expense', description: 'MERCADO LIVRE *LOJA' }, data)).toBe('compras');
    expect(suggestCategory({ type: 'expense', description: 'SUPERMERCADO BOM PRECO' }, data)).toBe('mercado');
    expect(suggestCategory({ type: 'expense', description: 'AMAZON PRIME BR' }, data)).toBe('assinaturas');
    expect(suggestCategory({ type: 'expense', description: 'AMAZON MARKETPLACE' }, data)).toBe('compras');
    expect(suggestCategory({ type: 'income', description: 'SALARIO DEZEMBRO' }, data)).toBe('salario');
  });

  it('sem histórico nem palavra-chave (ou tipo incompatível) ⇒ null ("A revisar")', () => {
    const data = { categories, history: new Map<string, string>() };
    expect(suggestCategory({ type: 'expense', description: 'PIX FULANO' }, data)).toBeNull();
    expect(suggestCategory({ type: 'income', description: 'SUPERMERCADO' }, data)).toBeNull();
  });
});
