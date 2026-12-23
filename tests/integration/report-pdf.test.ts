import { inflateSync } from 'node:zlib';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { transactions, users, walletMembers, wallets } from '@/server/db/schema';
import { createMigratedTestDb, type TestDb } from '../helpers/pglite-db';
import { setReportLimiterForTests } from '@/app/api/relatorios/pdf/route';
import { InMemoryRateLimiter } from '@/server/security/ratelimit';

/**
 * Relatório executivo em PDF (.omc/specs/spec-relatorio-pdf.md) — critérios
 * de aceite de teste de integração: saldo inicial/final, isolamento entre
 * carteiras (casa × condomínio do mesmo usuário), período customizado
 * cruzando meses, carteira sem lançamentos e período de 12 meses.
 */

let db: TestDb;
const jar = new Map<string, string>();

vi.mock('@/server/db/client', () => ({ getDb: () => db }));
vi.mock('@/server/auth', () => ({ auth: vi.fn() }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
  }),
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  connection: async () => {},
}));

const {
  ACTIVE_WALLET_COOKIE,
  createTestWalletContext,
  loadWalletContextForUser,
  registerActiveWalletResolver,
  registerSessionUserResolver,
} = await import('@/server/dal/context');
const { createAccount } = await import('@/server/dal/accounts');
const { createCategory } = await import('@/server/dal/categories');
const { createTransaction, createTransfer } = await import('@/server/dal/transactions');
const { getCategoryBreakdown, getMonthlyIncomeExpense, getWalletBalanceSummary } = await import('@/server/dal/reports');
const { getPeriodReportData, ReportError } = await import('@/server/dal/periodReport');
const { renderPeriodReportStream } = await import('@/server/reports/pdf');
const route = await import('@/app/api/relatorios/pdf/route');

type Ctx = ReturnType<typeof createTestWalletContext>;

let diegoId = '';
let homeCtx: Ctx;
let condoCtx: Ctx;
let emptyCtx: Ctx;
const home = { checking: '', savings: '', voucher: '', market: '', salary: '' };
const condo = { account: '', category: '' };

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/**
 * Texto visível do PDF: descomprime os content streams (FlateDecode) e junta,
 * por operador TJ/Tj, os trechos hex (PDFKit quebra o texto em pedaços por
 * causa do kerning). Fontes padrão ⇒ 1 byte WinAnsi por caractere.
 */
function pdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const out: string[] = [];
  for (const match of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let content: string;
    try {
      content = inflateSync(Buffer.from(match[1]!, 'latin1')).toString('latin1');
    } catch {
      continue;
    }
    for (const op of content.matchAll(/\[(.*?)\]\s*TJ|<([0-9a-fA-F]*)>\s*Tj/g)) {
      const hexes = op[1] !== undefined ? [...op[1].matchAll(/<([0-9a-fA-F]*)>/g)].map((m) => m[1]!) : [op[2]!];
      out.push(hexes.map((h) => Buffer.from(h, 'hex').toString('latin1')).join(''));
    }
  }
  return out.join('\n');
}

function pageCount(pdf: Buffer): number {
  return [...pdf.toString('latin1').matchAll(/\/Type \/Page\b(?!s)/g)].length;
}

beforeAll(async () => {
  process.env.API_KEY_PEPPER = 'test-pepper-not-a-real-secret';
  db = await createMigratedTestDb();

  const [homeWallet] = await db.insert(wallets).values({ name: 'Casa' }).returning();
  const [condoWallet] = await db.insert(wallets).values({ name: 'Condomínio Solar' }).returning();
  const [emptyWallet] = await db.insert(wallets).values({ name: 'Vazia' }).returning();
  const [diego] = await db
    .insert(users)
    .values({ email: 'diego@relatorio.test', name: 'Diego', walletId: homeWallet!.id, role: 'owner' })
    .returning();
  diegoId = diego!.id;
  // Mesmo usuário com vínculo extra no condomínio (e numa carteira vazia).
  await db.insert(walletMembers).values([
    { userId: diegoId, walletId: condoWallet!.id, role: 'owner' },
    { userId: diegoId, walletId: emptyWallet!.id, role: 'owner' },
  ]);
  homeCtx = createTestWalletContext({ db, walletId: homeWallet!.id, userId: diegoId });
  condoCtx = createTestWalletContext({ db, walletId: condoWallet!.id, userId: diegoId });
  emptyCtx = createTestWalletContext({ db, walletId: emptyWallet!.id, userId: diegoId });

  // ---- Casa ----
  home.checking = (await createAccount(homeCtx, { name: 'Conta corrente', type: 'checking', currency: 'BRL', initialBalanceCents: 100_000 })).id;
  home.savings = (await createAccount(homeCtx, { name: 'Poupança', type: 'savings', currency: 'BRL', initialBalanceCents: 50_000 })).id;
  home.voucher = (await createAccount(homeCtx, { name: 'Vale refeição', type: 'voucher', currency: 'BRL' })).id;
  home.market = (await createCategory(homeCtx, { name: 'Mercado', kind: 'expense' })).id;
  home.salary = (await createCategory(homeCtx, { name: 'Salário', kind: 'income' })).id;

  const tx = (
    ctx: Ctx,
    accountId: string,
    categoryId: string,
    type: 'income' | 'expense',
    amountCents: number,
    occurredOn: string,
    description: string,
  ) => createTransaction(ctx, { accountId, categoryId, type, amountCents, occurredOn, description, source: 'manual' });

  // Outubro/2030
  await tx(homeCtx, home.checking, home.salary, 'income', 300_000, '2030-10-05', 'Salario outubro');
  await tx(homeCtx, home.checking, home.market, 'expense', 40_000, '2030-10-25', 'Mercado fim de outubro');
  // Novembro/2030
  await tx(homeCtx, home.checking, home.salary, 'income', 500_000, '2030-11-05', 'Salario novembro');
  await tx(homeCtx, home.checking, home.market, 'expense', 120_000, '2030-11-08', 'Mercado novembro');
  await tx(homeCtx, home.savings, home.market, 'expense', 10_000, '2030-11-20', 'Feira poupanca');
  // Gasto no vale: entra em despesa/categoria, mas não no saldo (vale fica fora do saldo total).
  await tx(homeCtx, home.voucher, home.market, 'expense', 7_000, '2030-11-12', 'Almoco no vale');
  // Transferências: corrente → poupança (se anula no saldo) e corrente → vale (sai do saldo).
  await createTransfer(homeCtx, { fromAccountId: home.checking, toAccountId: home.savings, amountCents: 30_000, occurredOn: '2030-11-15', description: 'Guardar' });
  await createTransfer(homeCtx, { fromAccountId: home.checking, toAccountId: home.voucher, amountCents: 20_000, occurredOn: '2030-11-16', description: 'Recarga vale' });
  // Dezembro/2030 (depois do período de novembro)
  await tx(homeCtx, home.checking, home.market, 'expense', 15_000, '2030-12-03', 'Mercado dezembro');

  // ---- Condomínio (mesmo usuário, mesmas datas, valores que não podem vazar) ----
  condo.account = (await createAccount(condoCtx, { name: 'Conta do condominio', type: 'checking', currency: 'BRL', initialBalanceCents: 9_000_000 })).id;
  condo.category = (await createCategory(condoCtx, { name: 'Manutencao predial', kind: 'expense' })).id;
  await tx(condoCtx, condo.account, condo.category, 'expense', 777_700, '2030-11-10', 'XQZK CONDO ELEVADOR');
  await tx(condoCtx, condo.account, condo.category, 'expense', 111_100, '2030-11-25', 'XQZK CONDO PORTARIA');

  registerActiveWalletResolver(async () => jar.get(ACTIVE_WALLET_COOKIE) ?? null);
  registerSessionUserResolver(async () => diegoId);
  // Sem Redis no teste: injeta um limiter em memória em vez de depender do
  // fallback fail-closed de "sem Redis configurado" (que bloquearia tudo).
  setReportLimiterForTests(new InMemoryRateLimiter({ limit: 30, window: '1 h' }));
}, 60_000);

afterAll(() => {
  setReportLimiterForTests(null);
  registerActiveWalletResolver(undefined);
});

describe('saldo inicial → movimentação → saldo final', () => {
  it('ancora no saldo atual e desconta o que veio depois do período (vale e transferências internas)', async () => {
    const nov = await getPeriodReportData(homeCtx, { from: '2030-11-01', to: '2030-11-30' });

    // Antes de novembro (contas que contam no saldo: corrente + poupança):
    // 100.000 + 50.000 + 300.000 − 40.000 = 410.000
    expect(nov.balance.openingCents).toBe(410_000);
    // Entradas: salário 500.000 + perna de entrada na poupança 30.000.
    expect(nov.balance.inflowCents).toBe(530_000);
    // Saídas: 120.000 + 10.000 + 30.000 (perna de saída) + 20.000 (para o vale). Gasto no vale não conta.
    expect(nov.balance.outflowCents).toBe(180_000);
    expect(nov.balance.closingCents).toBe(760_000);

    // Saldo atual do dashboard = fim de novembro − despesa de dezembro.
    const summary = await getWalletBalanceSummary(homeCtx);
    expect(summary.totalCents).toBe(760_000 - 15_000);

    // Encadeamento: o saldo final de novembro é o inicial de dezembro.
    const dec = await getPeriodReportData(homeCtx, { from: '2030-12-01', to: '2030-12-31' });
    expect(dec.balance.openingCents).toBe(nov.balance.closingCents);
    expect(dec.balance.closingCents).toBe(summary.totalCents);
  });

  it('resumo bate com a tabela e com os agregadores do dashboard (mês cheio, sem filtro)', async () => {
    const nov = await getPeriodReportData(homeCtx, { from: '2030-11-01', to: '2030-11-30' });
    expect(nov.summary).toMatchObject({ incomeCents: 500_000, expenseCents: 137_000, netCents: 363_000 });
    expect(nov.summary.savingsRate).toBeCloseTo(363_000 / 500_000);
    // Transferências não entram na tabela de receitas/despesas.
    expect(nov.transactions.map((t) => t.description)).toEqual([
      'Salario novembro',
      'Mercado novembro',
      'Almoco no vale',
      'Feira poupanca',
    ]);

    const [monthly] = await getMonthlyIncomeExpense(homeCtx, { reference: '2030-11', monthsBack: 1 });
    expect(monthly).toMatchObject({ incomeCents: nov.summary.incomeCents, expenseCents: nov.summary.expenseCents });
    const breakdown = (await getCategoryBreakdown(homeCtx, '2030-11')).filter((s) => s.amountCents > 0);
    expect(nov.categories.map((c) => [c.categoryId, c.amountCents])).toEqual(
      breakdown.map((s) => [s.categoryId, s.amountCents]),
    );
    expect(nov.categories[0]!.pct).toBe(1);

    // Comparação: outubro teve saldo líquido 260.000.
    expect(nov.previous).toMatchObject({ from: '2030-10-01', to: '2030-10-31', netCents: 260_000 });
    expect(nov.previous.changePct).toBeCloseTo((363_000 - 260_000) / 260_000);
  });

  it('filtro por conta usa o saldo da própria conta', async () => {
    const nov = await getPeriodReportData(homeCtx, { from: '2030-11-01', to: '2030-11-30', accountId: home.savings });
    expect(nov.accountName).toBe('Poupança');
    expect(nov.transactions.map((t) => t.description)).toEqual(['Feira poupanca']);
    expect(nov.balance).toEqual({ openingCents: 50_000, inflowCents: 30_000, outflowCents: 10_000, closingCents: 70_000 });
  });
});

describe('isolamento entre carteiras do mesmo usuário', () => {
  it('relatório da casa nunca inclui lançamentos, contas ou valores do condomínio', async () => {
    const report = await getPeriodReportData(homeCtx, { from: '2030-01-01', to: '2030-12-31' });
    expect(report.walletName).toBe('Casa');
    expect(report.transactions.some((t) => t.description.includes('CONDO'))).toBe(false);
    expect(report.transactions.every((t) => t.account.id !== condo.account)).toBe(true);
    expect(report.categories.some((c) => c.categoryId === condo.category)).toBe(false);
    expect(report.summary.expenseCents).toBe(40_000 + 137_000 + 15_000);
    expect(report.balance.closingCents).toBe(745_000);

    const pdf = pdfText(await readAll(renderPeriodReportStream(report)));
    expect(pdf).toContain('Salario novembro');
    expect(pdf).not.toContain('XQZK');
    expect(pdf).not.toContain('Condom');
  });

  it('relatório do condomínio só tem os dados do condomínio', async () => {
    const report = await getPeriodReportData(condoCtx, { from: '2030-11-01', to: '2030-11-30' });
    expect(report.walletName).toBe('Condomínio Solar');
    expect(report.transactions.map((t) => t.description)).toEqual(['XQZK CONDO ELEVADOR', 'XQZK CONDO PORTARIA']);
    expect(report.summary).toMatchObject({ incomeCents: 0, expenseCents: 888_800 });
    expect(report.balance).toEqual({
      openingCents: 9_000_000,
      inflowCents: 0,
      outflowCents: 888_800,
      closingCents: 9_000_000 - 888_800,
    });
    const pdf = pdfText(await readAll(renderPeriodReportStream(report)));
    expect(pdf).toContain('XQZK CONDO ELEVADOR');
    expect(pdf).not.toContain('Salario');
    expect(pdf).not.toContain('Mercado');
  });

  it('id de conta/categoria de outra carteira na query é recusado, não vaza', async () => {
    await expect(
      getPeriodReportData(homeCtx, { from: '2030-11-01', to: '2030-11-30', accountId: condo.account }),
    ).rejects.toBeInstanceOf(ReportError);
    await expect(
      getPeriodReportData(homeCtx, { from: '2030-11-01', to: '2030-11-30', categoryId: condo.category }),
    ).rejects.toBeInstanceOf(ReportError);
  });

  it('conta/categoria que não é UUID é recusada com ReportError, não 500', async () => {
    await expect(
      getPeriodReportData(homeCtx, { from: '2030-11-01', to: '2030-11-30', accountId: 'abc' }),
    ).rejects.toBeInstanceOf(ReportError);
    await expect(
      getPeriodReportData(homeCtx, { from: '2030-11-01', to: '2030-11-30', categoryId: 'não-é-uuid' }),
    ).rejects.toBeInstanceOf(ReportError);
  });

  it('a carteira vem do cookie de carteira ativa (com vínculo), como no resto do app', async () => {
    const viaCookie = await loadWalletContextForUser(db, diegoId, condoCtx.walletId);
    expect(viaCookie?.walletId).toBe(condoCtx.walletId);
    const forged = await loadWalletContextForUser(db, diegoId, '00000000-0000-4000-8000-000000000000');
    expect(forged?.walletId).toBe(homeCtx.walletId);
  });
});

describe('períodos', () => {
  it('intervalo customizado cruzando dois meses pega só os dias do intervalo', async () => {
    const report = await getPeriodReportData(homeCtx, { from: '2030-10-20', to: '2030-11-10' });
    expect(report.transactions.map((t) => t.description)).toEqual([
      'Mercado fim de outubro',
      'Salario novembro',
      'Mercado novembro',
    ]);
    expect(report.summary).toMatchObject({ incomeCents: 500_000, expenseCents: 160_000 });
    // Saldo em 19/10: 100.000 + 50.000 + 300.000 = 450.000; no período: +500.000 −160.000.
    expect(report.balance).toEqual({
      openingCents: 450_000,
      inflowCents: 500_000,
      outflowCents: 160_000,
      closingCents: 790_000,
    });
    // Período anterior de mesma duração (22 dias): 28/09 a 19/10 — só o salário de outubro.
    expect(report.previous).toMatchObject({ from: '2030-09-28', to: '2030-10-19', incomeCents: 300_000, expenseCents: 0 });
  });

  it('carteira sem lançamentos gera relatório vazio porém válido', async () => {
    const report = await getPeriodReportData(emptyCtx, { from: '2030-11-01', to: '2030-11-30' });
    expect(report.transactions).toEqual([]);
    expect(report.categories).toEqual([]);
    expect(report.summary).toEqual({ incomeCents: 0, expenseCents: 0, netCents: 0, savingsRate: null });
    expect(report.balance).toEqual({ openingCents: 0, inflowCents: 0, outflowCents: 0, closingCents: 0 });
    expect(report.previous.changePct).toBeNull();

    const pdf = await readAll(renderPeriodReportStream(report));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.toString('latin1').trimEnd().endsWith('%%EOF')).toBe(true);
    expect(pageCount(pdf)).toBe(2); // capa + resumo
    const text = pdfText(pdf);
    expect(text).toContain('Nenhum lançamento no período.');
    expect(text).toContain('Vazia');
  });

  it('recusa período invertido ou acima de 12 meses', async () => {
    await expect(getPeriodReportData(homeCtx, { from: '2030-11-30', to: '2030-11-01' })).rejects.toBeInstanceOf(ReportError);
    await expect(getPeriodReportData(homeCtx, { from: '2030-01-01', to: '2031-01-01' })).rejects.toBeInstanceOf(ReportError);
    await expect(getPeriodReportData(homeCtx, { from: '2030-02-30', to: '2030-03-01' })).rejects.toBeInstanceOf(ReportError);
  });

  it('12 meses com milhares de lançamentos: gera tudo, sem cortar linhas', async () => {
    const big = createTestWalletContext({
      db,
      walletId: (await db.insert(wallets).values({ name: 'Ano cheio' }).returning())[0]!.id,
      userId: diegoId,
    });
    const account = await createAccount(big, { name: 'Conta', type: 'checking', currency: 'BRL' });
    const rows = Array.from({ length: 2_400 }, (_, i) => ({
      walletId: big.walletId,
      accountId: account.id,
      createdByUserId: diegoId,
      type: (i % 4 === 0 ? 'income' : 'expense') as 'income' | 'expense',
      amountCents: 1_000 + i,
      occurredOn: `2029-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
      description: `Lancamento ${i}`,
      source: 'manual' as const,
    }));
    for (let i = 0; i < rows.length; i += 500) await db.insert(transactions).values(rows.slice(i, i + 500));

    const started = Date.now();
    const report = await getPeriodReportData(big, { from: '2029-01-01', to: '2029-12-31' });
    const pdf = await readAll(renderPeriodReportStream(report));
    const elapsedMs = Date.now() - started;

    expect(report.transactions).toHaveLength(2_400);
    const text = pdfText(pdf);
    expect(text).toContain('Lancamento 0');
    expect(text).toContain('Lancamento 2399');
    expect(text).toContain('2400 lançamento(s)');
    expect(pageCount(pdf)).toBeGreaterThan(50);
    // Folga grande para CI/PGlite; na Vercel o limite é maxDuration = 60 s.
    expect(elapsedMs).toBeLessThan(30_000);
  });
});

describe('GET /api/relatorios/pdf', () => {
  const get = (query: string) => route.GET(new NextRequest(`http://localhost/api/relatorios/pdf?${query}`));

  it('usa a carteira ativa do cookie e devolve anexo com carteira e período no nome', async () => {
    jar.set(ACTIVE_WALLET_COOKIE, condoCtx.walletId);
    const res = await get('periodo=personalizado&de=2030-11-01&ate=2030-11-30');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="relatorio-condominio-solar-2030-11.pdf"');
    const text = pdfText(Buffer.from(await res.arrayBuffer()));
    expect(text).toContain('XQZK CONDO ELEVADOR');
    expect(text).not.toContain('Salario');
  });

  it('sem cookie cai na carteira home; intervalo customizado no nome do arquivo', async () => {
    jar.clear();
    const res = await get('periodo=personalizado&de=2030-10-20&ate=2030-11-10');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="relatorio-casa-2030-10-20_2030-11-10.pdf"');
    const text = pdfText(Buffer.from(await res.arrayBuffer()));
    expect(text).toContain('Salario novembro');
    expect(text).not.toContain('XQZK');
  });

  it('conta de outra carteira na query ⇒ 400', async () => {
    jar.clear();
    const res = await get(`periodo=mes-atual&conta=${condo.account}`);
    expect(res.status).toBe(400);
  });

  it('sem sessão ⇒ redirect para /login', async () => {
    registerSessionUserResolver(async () => null);
    try {
      await expect(get('periodo=mes-atual')).rejects.toThrow('NEXT_REDIRECT:/login');
    } finally {
      registerSessionUserResolver(async () => diegoId);
    }
  });
});
