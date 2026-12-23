import { describe, expect, it } from 'vitest';
import { invoiceCycleFor } from '@/lib/dates';
import { nextInvoiceCycle } from '@/server/dal/cardInvoiceCore';

describe('invoiceCycleFor', () => {
  it('fechamento dia 5 / vencimento 12: compra 04/01 vence 12/01, compra 05/01 vence 12/02 (AC1)', () => {
    expect(invoiceCycleFor(5, 12, '2031-01-04')).toEqual({
      periodStart: '2030-12-05',
      closingDate: '2031-01-05',
      dueDate: '2031-01-12',
      referenceMonth: '2031-01-01',
    });
    expect(invoiceCycleFor(5, 12, '2031-01-05')).toEqual({
      periodStart: '2031-01-05',
      closingDate: '2031-02-05',
      dueDate: '2031-02-12',
      referenceMonth: '2031-02-01',
    });
  });

  it('dia 31 em fevereiro não bissexto fecha em 28/02; bissexto em 29/02', () => {
    const feb = invoiceCycleFor(31, 10, '2031-02-10');
    expect(feb.closingDate).toBe('2031-02-28');
    expect(feb.periodStart).toBe('2031-01-31');
    expect(feb.dueDate).toBe('2031-03-10');
    expect(invoiceCycleFor(31, 10, '2032-02-10').closingDate).toBe('2032-02-29');
    // Compra no dia 28/02 (fechamento) já cai no ciclo seguinte, contíguo.
    const mar = invoiceCycleFor(31, 10, '2031-02-28');
    expect(mar.periodStart).toBe('2031-02-28');
    expect(mar.closingDate).toBe('2031-03-31');
  });

  it('vencimento antes do dia de fechamento vai para o mês seguinte', () => {
    const cycle = invoiceCycleFor(25, 5, '2031-01-10');
    expect(cycle.closingDate).toBe('2031-01-25');
    expect(cycle.dueDate).toBe('2031-02-05');
    expect(cycle.referenceMonth).toBe('2031-02-01');
  });

  it('virada de ano', () => {
    const cycle = invoiceCycleFor(20, 28, '2031-12-25');
    expect(cycle).toEqual({
      periodStart: '2031-12-20',
      closingDate: '2032-01-20',
      dueDate: '2032-01-28',
      referenceMonth: '2032-01-01',
    });
  });
});

describe('nextInvoiceCycle', () => {
  it('começa no fechamento da anterior mesmo depois de mudar o dia de fechamento', () => {
    // Antes: fecha 05 / vence 12 (fatura de fev fecha 05/02). Depois: fecha 25 / vence 05.
    expect(
      nextInvoiceCycle(25, 5, { closingDate: '2031-02-05', referenceMonth: '2031-02-01' }),
    ).toEqual({
      periodStart: '2031-02-05',
      closingDate: '2031-02-25',
      dueDate: '2031-03-05',
      referenceMonth: '2031-03-01',
    });
    // Depois: fecha 10 / vence 17 ⇒ [05/02, 10/02) venceria em fev (mesmo mês da
    // anterior) ⇒ estende até o fechamento seguinte.
    expect(
      nextInvoiceCycle(10, 17, { closingDate: '2031-02-05', referenceMonth: '2031-02-01' }),
    ).toEqual({
      periodStart: '2031-02-05',
      closingDate: '2031-03-10',
      dueDate: '2031-03-17',
      referenceMonth: '2031-03-01',
    });
  });

  it('estende o ciclo quando o mês de referência colidiria com o da fatura anterior', () => {
    // Antes: fecha 01, vence 28 (ref. jan). Depois: fecha 02, vence 03 ⇒ o
    // ciclo [01/01, 02/01) venceria 03/01 (ref. jan, colisão) ⇒ estende.
    const next = nextInvoiceCycle(2, 3, {
      closingDate: '2031-01-01',
      referenceMonth: '2031-01-01',
    });
    expect(next.periodStart).toBe('2031-01-01');
    expect(next.referenceMonth > '2031-01-01').toBe(true);
    expect(next.closingDate).toBe('2031-02-02');
    expect(next.dueDate).toBe('2031-02-03');
  });
});
