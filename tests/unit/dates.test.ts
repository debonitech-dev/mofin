import { TZDate } from '@date-fns/tz';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { monthStart, todayInTz } from '@/lib/dates';

describe('todayInTz (America/Sao_Paulo)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function setNow(iso: string) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(iso));
  }

  it.each([
    // 02:30Z do dia 20 = 23:30 do dia 19 em SP -> "hoje" é 19
    ['2026-12-20T02:30:00Z', '2026-12-19T03:00:00Z'],
    // 15:00Z = 12:00 em SP no dia 20
    ['2026-12-20T15:00:00Z', '2026-12-20T03:00:00Z'],
    // 02:59:59Z do dia 1 de janeiro = 23:59:59 do dia 31 de dezembro em SP
    ['2027-01-01T02:59:59Z', '2026-12-31T03:00:00Z'],
    // 03:00Z do dia 1 de janeiro = 00:00 do dia 1 em SP (virada de ano)
    ['2027-01-01T03:00:00Z', '2027-01-01T03:00:00Z'],
    // 02:59:59Z do dia 1 de março = 23:59:59 do dia 28 de fevereiro (ano não bissexto)
    ['2027-03-01T02:59:59Z', '2027-02-28T03:00:00Z'],
    // 02:59:59Z do dia 1 de março de 2028 = 23:59:59 do dia 29 de fevereiro (bissexto)
    ['2028-03-01T02:59:59Z', '2028-02-29T03:00:00Z'],
  ])('com agora=%s retorna início do dia %s em SP', (now, expected) => {
    setNow(now);
    expect(todayInTz().getTime()).toBe(new Date(expected).getTime());
  });

  it('retorna um Date com fuso de São Paulo (meia-noite local)', () => {
    setNow('2026-12-20T15:00:00Z');
    const today = todayInTz();
    expect(today).toBeInstanceOf(Date);
    expect(today).toBeInstanceOf(TZDate);
    expect((today as TZDate).timeZone).toBe('America/Sao_Paulo');
    expect(today.getHours()).toBe(0);
    expect(today.getMinutes()).toBe(0);
    expect(today.getDate()).toBe(20);
  });

  it('cruza a virada de dia em SP: 23:59 SP do dia 20 ainda é dia 20', () => {
    // 2026-12-21T02:59:00Z = 2026-12-20 23:59 em SP
    setNow('2026-12-21T02:59:00Z');
    expect((todayInTz() as TZDate).getDate()).toBe(20);
  });
});

describe('monthStart', () => {
  it.each([
    [new Date(2026, 11, 20, 14, 35), new Date(2026, 11, 1)],
    [new Date(2026, 11, 1, 0, 0, 0), new Date(2026, 11, 1)],
    [new Date(2026, 11, 31, 23, 59, 59, 999), new Date(2026, 11, 1)],
    [new Date(2027, 0, 1, 0, 0, 0), new Date(2027, 0, 1)],
    [new Date(2026, 0, 31, 12), new Date(2026, 0, 1)],
    [new Date(2028, 1, 29, 12), new Date(2028, 1, 1)],
    [new Date(2027, 1, 28, 23, 59), new Date(2027, 1, 1)],
  ])('monthStart(%s) === %s', (input, expected) => {
    expect(monthStart(input).getTime()).toBe(expected.getTime());
  });

  it('não altera a data de entrada', () => {
    const input = new Date(2026, 11, 20, 14, 35);
    const before = input.getTime();
    monthStart(input);
    expect(input.getTime()).toBe(before);
  });

  it('respeita o fuso de um TZDate de São Paulo na virada de mês', () => {
    // 2026-12-01T02:30Z = 2026-11-30 23:30 em SP -> início do mês é 2026-11-01 00:00 SP
    const input = new TZDate(Date.parse('2026-12-01T02:30:00Z'), 'America/Sao_Paulo');
    const result = monthStart(input) as TZDate;
    expect(result.getTime()).toBe(Date.parse('2026-11-01T03:00:00Z'));
    expect(result.getDate()).toBe(1);
    expect(result.getMonth()).toBe(10);
  });
});
