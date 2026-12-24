import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPluggyClient, PluggyApiError, setPluggyClientFactoryForTests } from '@/server/pluggy/client';

/**
 * Cliente HTTP da Pluggy: resposta fora do formato esperado vira
 * `PluggyApiError('unavailable')` — nunca uma lista vazia/parcial em silêncio
 * (saldo e extrato dependem de TODAS as transações).
 */

type Handler = (url: URL) => unknown;

let handler: Handler;

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

beforeEach(() => {
  setPluggyClientFactoryForTests(null);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === '/auth') return json({ apiKey: 'api-key' });
      return json(handler(url));
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const client = () => createPluggyClient({ clientId: 'id', clientSecret: 'secret' });

function tx(id: string) {
  return { id, description: 'x', amount: 1, date: '2026-01-02T00:00:00.000Z', status: 'POSTED', type: 'DEBIT' };
}

async function expectUnavailable(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PluggyApiError);
  expect((error as PluggyApiError).kind).toBe('unavailable');
}

describe('listTransactions', () => {
  it('percorre as páginas seguindo o cursor `next`', async () => {
    handler = (url) =>
      url.searchParams.has('after')
        ? { results: [tx('t2')], next: null }
        : { results: [tx('t1')], next: '?accountId=acc&after=cursor1' };
    expect((await client().listTransactions('acc', '2026-01-01', '2026-01-31')).map((t) => t.id)).toEqual(['t1', 't2']);
  });

  it('`results` que não é array ⇒ unavailable', async () => {
    handler = () => ({ results: null, next: null });
    await expectUnavailable(client().listTransactions('acc', '2026-01-01', '2026-01-31'));
  });

  it('item de `results` sem id/data ⇒ unavailable (nunca pula em silêncio)', async () => {
    handler = () => ({ results: [tx('t1'), { id: 't2' }], next: null });
    await expectUnavailable(client().listTransactions('acc', '2026-01-01', '2026-01-31'));
  });

  it('`next` que não é string nem null/undefined ⇒ unavailable', async () => {
    handler = () => ({ results: [tx('t1')], next: 123 });
    await expectUnavailable(client().listTransactions('acc', '2026-01-01', '2026-01-31'));
  });

  it('mais páginas que o teto ⇒ unavailable (nunca importa extrato parcial)', async () => {
    handler = () => ({ results: [tx('t1')], next: '?accountId=acc&after=sempre-mais' });
    await expectUnavailable(client().listTransactions('acc', '2026-01-01', '2026-01-31'));
  });

  it('`next: null` ⇒ é a última página', async () => {
    handler = () => ({ results: [tx('t1')], next: null });
    expect(await client().listTransactions('acc', '2026-01-01', '2026-01-31')).toHaveLength(1);
  });
});

describe('listAccounts', () => {
  const account = { id: 'a1', type: 'BANK', subtype: 'CHECKING_ACCOUNT', name: 'Conta', number: '1', balance: 10, currencyCode: 'BRL' };

  it('lê as contas no formato esperado', async () => {
    handler = () => ({ results: [account] });
    expect(await client().listAccounts('item')).toEqual([{ ...account }]);
  });

  it('`results` que não é array ⇒ unavailable', async () => {
    handler = () => ({ total: 1 });
    await expectUnavailable(client().listAccounts('item'));
  });

  it('conta sem id ou item que não é objeto ⇒ unavailable', async () => {
    handler = () => ({ results: [account, { name: 'sem id' }] });
    await expectUnavailable(client().listAccounts('item'));
    handler = () => ({ results: [account, 'lixo'] });
    await expectUnavailable(client().listAccounts('item'));
  });
});
