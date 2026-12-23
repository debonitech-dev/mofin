import 'server-only';
import { and, asc, eq, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { users, walletMembers, wallets } from '@/server/db/schema';
import type { Database, WalletRole } from './context';

/**
 * Fonte ÚNICA de "o usuário é membro desta carteira?" (Opção C do plano
 * `ralplan-carteira-condominio`): membro = carteira home (`users.wallet_id`)
 * OU vínculo extra em `wallet_members`. Todo ponto de membership usa este
 * módulo — nunca `eq(users.walletId, ...)` solto, que ignora os vínculos
 * extras (e quebraria API, push, fatura automática e WhatsApp da carteira
 * extra).
 */

/**
 * Condição SQL de membership para consultas que já têm `users` no FROM/JOIN
 * (sem alias). `walletId` pode ser um valor ou uma coluna (ex.:
 * `apiKeys.walletId`, correlacionada).
 */
export function isMemberOfWalletCondition(walletId: string | AnyColumn): SQL {
  return or(
    eq(users.walletId, walletId),
    sql`exists (select 1 from ${walletMembers} where ${walletMembers.userId} = ${users.id} and ${walletMembers.walletId} = ${walletId})`,
  )!;
}

export async function isMemberOfWallet(db: Database, userId: string, walletId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), isMemberOfWalletCondition(walletId)))
    .limit(1);
  return Boolean(row);
}

/**
 * Papel efetivo de `users` na carteira `walletId` para consultas que fazem
 * `leftJoin(walletMembers, walletMemberJoin(walletId))`: home ⇒ `users.role`,
 * extra ⇒ `wallet_members.role`.
 */
function effectiveRole(walletId: string): SQL<WalletRole> {
  return sql<WalletRole>`case when ${users.walletId} = ${walletId} then ${users.role} else ${walletMembers.role} end`;
}

function walletMemberJoin(walletId: string): SQL {
  return and(eq(walletMembers.userId, users.id), eq(walletMembers.walletId, walletId))!;
}

/** Papel do usuário em `walletId`, ou `null` se não for membro. */
export async function getWalletRoleForUser(db: Database, userId: string, walletId: string): Promise<WalletRole | null> {
  const [row] = await db
    .select({ role: effectiveRole(walletId) })
    .from(users)
    .leftJoin(walletMembers, walletMemberJoin(walletId))
    .where(and(eq(users.id, userId), isMemberOfWalletCondition(walletId)))
    .limit(1);
  return row?.role ?? null;
}

export interface WalletMemberUser {
  id: string;
  name: string | null;
  email: string;
  role: WalletRole;
}

/** Membros (home + extras) de `walletId`, com o papel efetivo, em ordem de cadastro. */
export async function listWalletMemberUsers(db: Database, walletId: string): Promise<WalletMemberUser[]> {
  return db
    .select({ id: users.id, name: users.name, email: users.email, role: effectiveRole(walletId) })
    .from(users)
    .leftJoin(walletMembers, walletMemberJoin(walletId))
    .where(isMemberOfWalletCondition(walletId))
    .orderBy(asc(users.createdAt));
}

export interface UserWallet {
  id: string;
  name: string;
  role: WalletRole;
  isHome: boolean;
}

/** Carteiras acessíveis pelo usuário (seletor do menu): a home primeiro, depois os vínculos extras. */
export async function listUserWallets(db: Database, userId: string): Promise<UserWallet[]> {
  const [home, extras] = await Promise.all([
    db
      .select({ id: wallets.id, name: wallets.name, role: users.role })
      .from(users)
      .innerJoin(wallets, eq(wallets.id, users.walletId))
      .where(eq(users.id, userId))
      .limit(1),
    db
      .select({ id: wallets.id, name: wallets.name, role: walletMembers.role })
      .from(walletMembers)
      .innerJoin(wallets, eq(wallets.id, walletMembers.walletId))
      .where(eq(walletMembers.userId, userId))
      .orderBy(asc(walletMembers.createdAt)),
  ]);
  const homeId = home[0]?.id;
  return [
    ...home.map((w) => ({ ...w, isHome: true })),
    ...extras.filter((w) => w.id !== homeId).map((w) => ({ ...w, isHome: false })),
  ];
}
