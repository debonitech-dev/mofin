import { describe, expect, it } from 'vitest';
import { normalizeDescription, similarity } from '@/lib/text';

describe('normalizeDescription', () => {
  it.each([
    ['COMPRA CARTAO 1234 18/12', 'compra cartao'],
    ['Mercado São João', 'mercado sao joao'],
    ['PÃO DE AÇÚCAR', 'pao de acucar'],
    ['ação ÇÃO é Ôk', 'acao cao e ok'],
    ['  Uber   *Trip  ', 'uber trip'],
    ['PAG*IFOOD', 'pag ifood'],
    ['PAG*IFOOD AUT 123456', 'pag ifood'],
    ['NSU: 000123 UBER BV 15/03/2026', 'uber bv'],
    ['Pix enviado 20/12/2026 aut. 99887', 'pix enviado'],
    ['Compra 12-05-2026 Loja', 'compra loja'],
    ['Compra 18/12/26 Loja Doc:4455', 'compra loja'],
    ['Netflix 2026', 'netflix'],
    ['Posto 7-11', 'posto'],
    ['123456', ''],
    ['', ''],
    ['   ', ''],
    ['!!! ---', ''],
    ['Supermercado\tPão\nde Queijo', 'supermercado pao de queijo'],
  ])('normalizeDescription(%j) === %j', (input, expected) => {
    expect(normalizeDescription(input)).toBe(expected);
  });

  it('é idempotente', () => {
    const inputs = [
      'COMPRA CARTAO 1234 18/12',
      'NSU: 000123 UBER BV 15/03/2026',
      'PÃO DE AÇÚCAR',
      'PAG*IFOOD AUT 123456',
    ];
    for (const input of inputs) {
      const once = normalizeDescription(input);
      expect(normalizeDescription(once)).toBe(once);
    }
  });

  it('não remove palavras com dígitos misturados, só tokens puramente numéricos', () => {
    expect(normalizeDescription('Loja 24h')).toBe('loja 24h');
  });

  it('nunca retorna espaços no início, fim ou duplicados', () => {
    const out = normalizeDescription('   A    B   ');
    expect(out).toBe('a b');
    expect(out).not.toMatch(/^\s|\s$|\s{2,}/);
  });
});

describe('similarity (trigramas)', () => {
  it.each([
    ['abc', 'abc', 1],
    ['Mercado', 'MERCADO', 1],
    ['São', 'sao', 1],
    ['Ação', 'acao', 1],
    ['abc', 'xyz', 0],
    ['', 'abc', 0],
    ['abc', '', 0],
    ['', '', 0],
    ['!!!', 'abc', 0],
  ])('similarity(%j, %j) === %d', (a, b, expected) => {
    expect(similarity(a, b)).toBe(expected);
  });

  it('calcula Jaccard de trigramas com padding (night/nacht = 2/10)', () => {
    // "  night " -> 6 trigramas, "  nacht " -> 6, interseção {"  n", "ht "} = 2, união = 10
    expect(similarity('night', 'nacht')).toBeCloseTo(0.2, 10);
  });

  it('é simétrica', () => {
    const pairs: [string, string][] = [
      ['ifood restaurante', 'ifood rest'],
      ['uber trip', 'uber bv'],
      ['mercado sao joao', 'supermercado sao joao'],
    ];
    for (const [a, b] of pairs) {
      expect(similarity(a, b)).toBe(similarity(b, a));
    }
  });

  it('mantém o resultado sempre em [0, 1]', () => {
    const samples = ['a', 'ab', 'compra cartao', 'uber', 'x y z', 'pag ifood 2026'];
    for (const a of samples) {
      for (const b of samples) {
        const s = similarity(a, b);
        expect(s).toBeGreaterThanOrEqual(0);
        expect(s).toBeLessThanOrEqual(1);
      }
    }
  });

  it('descrições parecidas pontuam mais que descrições diferentes', () => {
    const close = similarity('ifood restaurante', 'ifood rest');
    const far = similarity('ifood restaurante', 'posto shell');
    expect(close).toBeGreaterThan(far);
    expect(close).toBeGreaterThan(0.4);
    expect(far).toBeLessThan(0.1);
  });
});
