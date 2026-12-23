'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { parseBRL } from '@/lib/money';
import { createBill, editBillAmount, markBillStatus } from '@/server/dal/bills';
import { requireWalletContext } from '@/server/dal/context';
import { createRateLimiter } from '@/server/security/ratelimit';

/**
 * Server Actions de `/contas-a-pagar` (§3.2): `requireWalletContext()` → zod
 * → DAL (`dal/bills.ts`). Nenhuma action aceita `walletId` do cliente.
 */

const writeLimiter = createRateLimiter({
  name: 'action-bills',
  limit: 60,
  window: '1 h',
  mode: 'fail-open',
});

function todayIsoSaoPaulo(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

const createSchema = z.object({
  description: z.string().trim().min(1, 'Descreva a conta.').max(200, 'Descrição muito longa.'),
  amount: z.string().trim().min(1, 'Informe o valor.'),
  dueDate: z.string().trim().min(1, 'Informe o vencimento.'),
  categoryId: z.string().trim().optional(),
  accountId: z.string().trim().optional(),
  autoPay: z.boolean().optional(),
});

export type BillFormState = { status: 'idle' } | { status: 'error'; message: string } | { status: 'ok' };

export async function createBillAction(_prev: BillFormState, formData: FormData): Promise<BillFormState> {
  const ctx = await requireWalletContext();
  const parsed = createSchema.safeParse({
    description: formData.get('description'),
    amount: formData.get('amount'),
    dueDate: formData.get('dueDate'),
    categoryId: formData.get('categoryId') || undefined,
    accountId: formData.get('accountId') || undefined,
    autoPay: formData.get('autoPay') === 'on',
  });
  if (!parsed.success) return { status: 'error', message: parsed.error.issues[0]?.message ?? 'Dados inválidos.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { status: 'error', message: 'Muitas tentativas. Tente novamente mais tarde.' };

  try {
    const amountCents = parseBRL(parsed.data.amount);
    await createBill(ctx, {
      description: parsed.data.description,
      amountCents,
      dueDate: parsed.data.dueDate,
      categoryId: parsed.data.categoryId ?? null,
      accountId: parsed.data.accountId ?? null,
      autoPay: parsed.data.autoPay ?? false,
    });
  } catch (error) {
    return { status: 'error', message: error instanceof Error ? error.message : 'Não foi possível criar a conta.' };
  }

  revalidatePath('/contas-a-pagar');
  return { status: 'ok' };
}

export async function markBillPaidAction(
  billId: string,
  accountId?: string,
): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(billId);
  if (!id.success) return { ok: false, message: 'Conta não encontrada.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  // Conta de fatura de cartão: sem conta de origem válida, `markBillStatus`
  // lança `CardInvoiceError` (422 invalid_source_account) com mensagem pronta.
  let result: Awaited<ReturnType<typeof markBillStatus>>;
  try {
    result = await markBillStatus(
      ctx,
      id.data,
      { status: 'paid', paidDate: todayIsoSaoPaulo(), ...(accountId ? { accountId } : {}) },
      todayIsoSaoPaulo(),
    );
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Não foi possível pagar a conta.' };
  }
  switch (result.outcome) {
    case 'not_found':
      return { ok: false, message: 'Conta não encontrada.' };
    case 'account_not_found':
      return { ok: false, message: 'Conta bancária não encontrada.' };
    case 'conflict':
      return { ok: false, message: `Conta está com status "${result.currentStatus}".` };
    default:
      revalidatePath('/contas-a-pagar');
      return { ok: true };
  }
}

/**
 * Edita o valor de uma conta pendente. Se for parcela de dívida (`debtId`),
 * edita a política mensal da dívida (`updateDebt` com `monthlyAmountCents`)
 * em vez da bill diretamente — isso já recalcula o prazo/plano a partir do
 * saldo devedor atual e ajusta esta parcela pendente com o valor novo, no
 * mesmo caminho usado pela tela de Dívidas. Para uma conta avulsa (sem
 * dívida), edita só o valor da própria conta.
 */
export async function editBillAction(billId: string, amount: string): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(billId);
  if (!id.success) return { ok: false, message: 'Conta não encontrada.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  let amountCents: number;
  try {
    amountCents = parseBRL(amount);
  } catch {
    return { ok: false, message: 'Valor inválido.' };
  }
  if (amountCents <= 0) return { ok: false, message: 'O valor precisa ser maior que zero.' };

  try {
    const result = await editBillAmount(ctx, id.data, amountCents);
    if (result.outcome === 'not_found') return { ok: false, message: 'Conta não encontrada.' };
    if (result.outcome === 'conflict') return { ok: false, message: 'Só é possível editar uma conta pendente.' };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Não foi possível editar a conta.' };
  }

  revalidatePath('/contas-a-pagar');
  revalidatePath('/dividas');
  return { ok: true };
}

export async function cancelBillAction(billId: string): Promise<{ ok: boolean; message?: string }> {
  const ctx = await requireWalletContext();
  const id = z.uuid().safeParse(billId);
  if (!id.success) return { ok: false, message: 'Conta não encontrada.' };

  const limited = await writeLimiter.limit(`user:${ctx.userId}`);
  if (!limited.success) return { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' };

  let result: Awaited<ReturnType<typeof markBillStatus>>;
  try {
    result = await markBillStatus(ctx, id.data, { status: 'canceled' }, todayIsoSaoPaulo());
  } catch (error) {
    // Ex.: conta de fatura de cartão (409 managed_by_invoice — reabra a fatura).
    return { ok: false, message: error instanceof Error ? error.message : 'Não foi possível cancelar a conta.' };
  }
  switch (result.outcome) {
    case 'not_found':
      return { ok: false, message: 'Conta não encontrada.' };
    case 'conflict':
      return { ok: false, message: `Conta está com status "${result.currentStatus}".` };
    default:
      revalidatePath('/contas-a-pagar');
      return { ok: true };
  }
}
