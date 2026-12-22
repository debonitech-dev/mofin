import 'server-only';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { users, walletPhoneContacts, wallets } from '@/server/db/schema';
import { logger } from '@/server/security/logger';
import { isUniqueViolation } from './apiV1';
import type { WalletContext } from './context';

/**
 * Telefones de WhatsApp → membro da carteira (`wallet_phone_contacts`).
 *
 * O assistente (integração "Muse") consulta o telefone de quem mandou a
 * mensagem e, se houver mapeamento, envia `author_user_id` no lançamento —
 * sem isso o autor cai sempre no dono da chave de API.
 *
 * Gestão (criar/editar/remover) é só do owner: da própria carteira
 * (`ctx.role === 'owner'`) ou de uma carteira vinculada que ele criou
 * (§4.4.5, mesmo critério das chaves gerenciadas). `walletId` nunca vem do
 * corpo/form: é `ctx.walletId` ou uma carteira vinculada validada aqui.
 */

const E164 = /^\+[1-9]\d{7,14}$/;

/**
 * Normaliza para E.164. Aceita "+55 (11) 99999-8888", "5511999998888" e o
 * JID do WhatsApp ("5511999998888@s.whatsapp.net"); sem "+", assume que o
 * número já vem com código do país. Retorna `null` se inválido.
 */
export function normalizePhoneNumber(raw: string): string | null {
  const withoutJid = raw.trim().split('@')[0] ?? '';
  const digits = withoutJid.replace(/\D/g, '');
  if (digits.length === 0) return null;
  const e164 = `+${digits}`;
  return E164.test(e164) ? e164 : null;
}

/**
 * Celulares brasileiros às vezes chegam do WhatsApp sem o 9º dígito
 * (+55 DD 8765-4321). Retorna a forma alternativa (com/sem o 9) para a
 * busca — nunca usada para gravar.
 */
function brazilianMobileVariant(e164: string): string | null {
  const m = /^\+55(\d{2})(\d+)$/.exec(e164);
  const ddd = m?.[1];
  const local = m?.[2];
  if (!ddd || !local) return null;
  if (local.length === 9 && local.startsWith('9')) return `+55${ddd}${local.slice(1)}`;
  if (local.length === 8 && /^[6-9]/.test(local)) return `+55${ddd}9${local}`;
  return null;
}

export interface PhoneContactView {
  id: string;
  walletId: string;
  phoneNumber: string;
  userId: string;
  userName: string | null;
  createdAt: Date;
}

export type PhoneContactError = 'forbidden' | 'invalid_phone' | 'user_not_member' | 'duplicate' | 'not_found';
export type PhoneContactResult = { ok: true; contact: PhoneContactView } | { ok: false; error: PhoneContactError };

const viewColumns = {
  id: walletPhoneContacts.id,
  walletId: walletPhoneContacts.walletId,
  phoneNumber: walletPhoneContacts.phoneNumber,
  userId: walletPhoneContacts.userId,
  userName: users.name,
  createdAt: walletPhoneContacts.createdAt,
};

/** Pode gerenciar os contatos de `walletId`? Owner da própria carteira ou criador da vinculada. */
export async function canManagePhoneContacts(ctx: WalletContext, walletId: string): Promise<boolean> {
  if (ctx.role !== 'owner') return false;
  if (walletId === ctx.walletId) return true;
  const [wallet] = await ctx.db
    .select({ id: wallets.id })
    .from(wallets)
    .where(and(eq(wallets.id, walletId), eq(wallets.createdByUserId, ctx.userId)))
    .limit(1);
  return Boolean(wallet);
}

async function isMemberOf(ctx: WalletContext, walletId: string, userId: string): Promise<boolean> {
  const [row] = await ctx.db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.walletId, walletId)))
    .limit(1);
  return Boolean(row);
}

async function getById(ctx: WalletContext, walletId: string, id: string): Promise<PhoneContactView | null> {
  const [row] = await ctx.db
    .select(viewColumns)
    .from(walletPhoneContacts)
    .innerJoin(users, eq(users.id, walletPhoneContacts.userId))
    .where(and(eq(walletPhoneContacts.id, id), eq(walletPhoneContacts.walletId, walletId)))
    .limit(1);
  return row ?? null;
}

/**
 * Lista os contatos da carteira. Na carteira do contexto, qualquer membro
 * lista (a UI restringe ao owner); em carteira vinculada exige gestão.
 */
export async function listPhoneContacts(ctx: WalletContext, walletId: string = ctx.walletId): Promise<PhoneContactView[]> {
  if (walletId !== ctx.walletId && !(await canManagePhoneContacts(ctx, walletId))) return [];
  return ctx.db
    .select(viewColumns)
    .from(walletPhoneContacts)
    .innerJoin(users, eq(users.id, walletPhoneContacts.userId))
    .where(eq(walletPhoneContacts.walletId, walletId))
    .orderBy(asc(walletPhoneContacts.createdAt));
}

/**
 * Resolve o telefone do remetente na carteira do contexto. Só devolve
 * contatos cujo usuário ainda é membro da carteira (membro removido ⇒
 * `null`, e o assistente volta ao fallback do dono da chave).
 */
export async function findPhoneContact(ctx: WalletContext, rawPhone: string): Promise<PhoneContactView | null> {
  const phone = normalizePhoneNumber(rawPhone);
  if (!phone) return null;
  const variant = brazilianMobileVariant(phone);
  const candidates = variant ? [phone, variant] : [phone];

  const rows = await ctx.db
    .select(viewColumns)
    .from(walletPhoneContacts)
    .innerJoin(users, and(eq(users.id, walletPhoneContacts.userId), eq(users.walletId, walletPhoneContacts.walletId)))
    .where(and(eq(walletPhoneContacts.walletId, ctx.walletId), inArray(walletPhoneContacts.phoneNumber, candidates)));

  // Correspondência exata tem prioridade sobre a variante do 9º dígito.
  return rows.find((r) => r.phoneNumber === phone) ?? rows[0] ?? null;
}

export async function createPhoneContact(
  ctx: WalletContext,
  input: { phoneNumber: string; userId: string },
  walletId: string = ctx.walletId,
): Promise<PhoneContactResult> {
  if (!(await canManagePhoneContacts(ctx, walletId))) return { ok: false, error: 'forbidden' };
  const phoneNumber = normalizePhoneNumber(input.phoneNumber);
  if (!phoneNumber) return { ok: false, error: 'invalid_phone' };
  if (!(await isMemberOf(ctx, walletId, input.userId))) return { ok: false, error: 'user_not_member' };

  let id: string;
  try {
    const [row] = await ctx.db
      .insert(walletPhoneContacts)
      .values({ walletId, userId: input.userId, phoneNumber })
      .returning({ id: walletPhoneContacts.id });
    if (!row) throw new Error('Falha ao cadastrar o telefone.');
    id = row.id;
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: 'duplicate' };
    throw error;
  }

  logger.info({ event: 'phone_contact_created', walletId, userId: ctx.userId });
  const contact = await getById(ctx, walletId, id);
  if (!contact) throw new Error('Falha ao cadastrar o telefone.');
  return { ok: true, contact };
}

export async function updatePhoneContact(
  ctx: WalletContext,
  id: string,
  input: { phoneNumber?: string; userId?: string },
  walletId: string = ctx.walletId,
): Promise<PhoneContactResult> {
  if (!(await canManagePhoneContacts(ctx, walletId))) return { ok: false, error: 'forbidden' };

  const patch: { phoneNumber?: string; userId?: string } = {};
  if (input.phoneNumber !== undefined) {
    const phoneNumber = normalizePhoneNumber(input.phoneNumber);
    if (!phoneNumber) return { ok: false, error: 'invalid_phone' };
    patch.phoneNumber = phoneNumber;
  }
  if (input.userId !== undefined) {
    if (!(await isMemberOf(ctx, walletId, input.userId))) return { ok: false, error: 'user_not_member' };
    patch.userId = input.userId;
  }

  if (Object.keys(patch).length > 0) {
    try {
      const [row] = await ctx.db
        .update(walletPhoneContacts)
        .set(patch)
        .where(and(eq(walletPhoneContacts.id, id), eq(walletPhoneContacts.walletId, walletId)))
        .returning({ id: walletPhoneContacts.id });
      if (!row) return { ok: false, error: 'not_found' };
    } catch (error) {
      if (isUniqueViolation(error)) return { ok: false, error: 'duplicate' };
      throw error;
    }
    logger.info({ event: 'phone_contact_updated', walletId, userId: ctx.userId });
  }

  const contact = await getById(ctx, walletId, id);
  return contact ? { ok: true, contact } : { ok: false, error: 'not_found' };
}

export async function deletePhoneContact(
  ctx: WalletContext,
  id: string,
  walletId: string = ctx.walletId,
): Promise<'deleted' | 'forbidden' | 'not_found'> {
  if (!(await canManagePhoneContacts(ctx, walletId))) return 'forbidden';
  const [row] = await ctx.db
    .delete(walletPhoneContacts)
    .where(and(eq(walletPhoneContacts.id, id), eq(walletPhoneContacts.walletId, walletId)))
    .returning({ id: walletPhoneContacts.id });
  if (!row) return 'not_found';
  logger.info({ event: 'phone_contact_deleted', walletId, userId: ctx.userId });
  return 'deleted';
}

/** Membros de `walletId` (para o seletor da UI). Exige permissão de gestão. */
export async function listMembersForPhoneContacts(
  ctx: WalletContext,
  walletId: string,
): Promise<{ id: string; name: string | null; email: string }[]> {
  if (!(await canManagePhoneContacts(ctx, walletId))) return [];
  return ctx.db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(eq(users.walletId, walletId))
    .orderBy(asc(users.createdAt));
}
