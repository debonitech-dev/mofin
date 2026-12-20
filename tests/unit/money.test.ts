import { describe, expect, it } from 'vitest';
import { formatBRL, parseBRL } from '@/lib/money';

describe('parseBRL — valores válidos', () => {
  it.each([
    ['1.234,56', 123456],
    ['1.234.567,89', 123456789],
    ['12.345.678,90', 1234567890],
    ['1234,56', 123456],
    ['1234.56', 123456],
    ['45', 4500],
    ['45,5', 4550],
    ['45,50', 4550],
    ['45.5', 4550],
    ['0,5', 50],
    ['0,01', 1],
    ['1.5', 150],
    ['1.234', 123400],
    ['0', 0],
    ['0,00', 0],
    ['R$ 45,00', 4500],
    ['R$45,00', 4500],
    ['r$ 10', 1000],
    ['  R$  1.234,56  ', 123456],
    ['R$\u00a01.234,56', 123456],
    ['-10,00', -1000],
    ['R$ -10,00', -1000],
    ['-R$ 10,00', -1000],
    ['-R$ 1.234,56', -123456],
    ['-0,00', 0],
  ])('parseBRL(%j) === %d', (input, expected) => {
    expect(parseBRL(input)).toBe(expected);
  });

  it('nunca retorna -0 para zero negativo', () => {
    expect(Object.is(parseBRL('-0,00'), 0)).toBe(true);
  });

  it('retorna sempre inteiro (centavos)', () => {
    expect(Number.isInteger(parseBRL('1.234,56'))).toBe(true);
    expect(Number.isInteger(parseBRL('0,1'))).toBe(true);
  });
});

describe('parseBRL — valores inválidos lançam erro', () => {
  it.each([
    '',
    '   ',
    'R$',
    'R$ ',
    '-',
    'abc',
    'NaN',
    'Infinity',
    '10 reais',
    'R$ 10 reais',
    '1e3',
    '1 234,56',
    '1,234',
    '1,2,3',
    '1.23,45',
    '12.34,5',
    '1..2',
    '1.2.3',
    '10,',
    ',50',
    '.50',
    '--10',
    '+10',
    '-R$ -10,00',
    '10,123',
    '1,234.567',
  ])('parseBRL(%j) lança erro', (input) => {
    expect(() => parseBRL(input)).toThrow(/Valor monetário inválido/);
  });

  it('lança erro para valor fora do limite seguro de inteiro', () => {
    expect(() => parseBRL('99999999999999999999999,00')).toThrow();
  });

  it('lança erro para entrada que não é string', () => {
    expect(() => parseBRL(123 as unknown as string)).toThrow();
    expect(() => parseBRL(null as unknown as string)).toThrow();
  });
});

describe('formatBRL', () => {
  it.each([
    [0, 'R$ 0,00'],
    [5, 'R$ 0,05'],
    [9, 'R$ 0,09'],
    [999, 'R$ 9,99'],
    [4500, 'R$ 45,00'],
    [100000, 'R$ 1.000,00'],
    [123456, 'R$ 1.234,56'],
    [123456789, 'R$ 1.234.567,89'],
    [100000000, 'R$ 1.000.000,00'],
    [-1050, '-R$ 10,50'],
    [-123456, '-R$ 1.234,56'],
    [-1, '-R$ 0,01'],
  ])('formatBRL(%d) === %j', (cents, expected) => {
    expect(formatBRL(cents)).toBe(expected);
  });

  it.each([NaN, Infinity, -Infinity, 1.5, 0.1])('lança erro para %s', (cents) => {
    expect(() => formatBRL(cents)).toThrow(/Centavos inválidos/);
  });

  it.each([0, 1, 99, 100, 4500, 123456, 123456789, -1, -123456])(
    'parseBRL(formatBRL(%d)) é idempotente (round-trip)',
    (cents) => {
      expect(parseBRL(formatBRL(cents))).toBe(cents);
    },
  );
});
