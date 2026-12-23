import 'server-only';
import crypto from 'node:crypto';
import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { apiKeys, users, walletMembers, wallets } from '@/server/db/schema';
import { logger } from '@/server/security/logger';
import type { Database, WalletContext, WalletRole } from './context';
import { isMemberOfWalletCondition } from './walletMembership';

/**
 * Chaves de API do assistente de WhatsApp (.omc/plans/autopilot-impl.md §7.4).
 *
 * Modelo: 1 chave (ou mais) POR PESSOA — `user_id` é sempre quem a gerou e
 * vira o autor padrão dos lançamentos. Qualquer membro gera/revoga as
 * próprias chaves; o owner também vê e revoga as dos outros membros.
 *
 * A chave em claro existe só no retorno de `createApiKey` (exibida uma única
 * vez na UI). No banco fica apenas `HMAC-SHA256(API_KEY_PEPPER, chave)` +
 * um prefixo exibível. Nada aqui loga a chave, o hash ou o pepper.
 */

export const API_SCOPES = [
  'transactions:write',
  'transactions:read',
  'reports:read',
  'bills:read',
  'bills:write',
  'invoices:read',
  'invoices:write',
  'accounts:read',
  'accounts:write',
  'categories:read',
  'categories:write',
  'budgets:read',
  'budgets:write',
  'recurring:read',
  'recurring:write',
  'goals:read',
  'goals:write',
  'debts:read',
  'debts:write',
  'contacts:read',
  'contacts:write',
  'notifications:write',
  'sync:write',
] as const;

export type ApiScope = (typeof API_SCOPES)[number];

export function isApiScope(value: string): value is ApiScope {
  return (API_SCOPES as readonly string[]).includes(value);
}

const KEY_PREFIX = 'fin_live_';
/** 32 bytes em base64url = 43 caracteres. */
const KEY_PATTERN = /^fin_live_[A-Za-z0-9_-]{43}$/;
/** Parte exibível: "fin_live_" + 4 caracteres (cabe em varchar(16)). */
const DISPLAY_PREFIX_LENGTH = KEY_PREFIX.length + 4;
/** `last_used_at` é atualizado no máximo 1x por minuto (§7.4). */
const LAST_USED_THROTTLE_MS = 60_000;

/** Banco padrão da API v1 (o cliente só pode ser importado dentro do DAL). */
export function getApiDatabase(): Database {
  return getDb();
}

function getPepper(): string {
  const pepper = process.env.API_KEY_PEPPER;
  if (!pepper) {
    throw new Error('Variável de ambiente ausente: API_KEY_PEPPER (necessária para chaves de API).');
  }
  return pepper;
}

/** HMAC-SHA256(API_KEY_PEPPER, chave) em hex. */
export function hashApiKey(rawKey: string): string {
  return crypto.createHmac('sha256', getPepper()).update(rawKey).digest('hex');
}

/** Formato sintático válido? (rejeita lixo antes de calcular HMAC/consultar o banco). */
export function isWellFormedApiKey(rawKey: string): boolean {
  return KEY_PATTERN.test(rawKey);
}

/** Gera uma chave nova. Uso interno + testes; nunca logar o retorno. */
export function generateApiKey(): { plaintext: string; prefix: string; keyHash: string } {
  const plaintext = KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
  return {
    plaintext,
    prefix: plaintext.slice(0, DISPLAY_PREFIX_LENGTH),
    keyHash: hashApiKey(plaintext),
  };
}

/** Visão segura de uma chave (sem hash) para listagem. */
export interface ApiKeySummary {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiScope[];
  userId: string;
  userName: string | null;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  /** A chave pertence a quem está consultando. */
  isOwn: boolean;
}

function toScopes(raw: string[]): ApiScope[] {
  return raw.filter(isApiScope);
}

export interface CreateApiKeyInput {
  name: string;
  scopes: ApiScope[];
  expiresAt?: Date | null;
}

/**
 * Cria uma chave para o PRÓPRIO usuário do contexto (nunca para outro
 * membro). Retorna a chave em claro uma única vez.
 */
export async function createApiKey(
  ctx: WalletContext,
  input: CreateApiKeyInput,
): Promise<{ apiKey: ApiKeySummary; plaintext: string }> {
  const scopes = Array.from(new Set(input.scopes.filter(isApiScope)));
  if (scopes.length === 0) throw new Error('Selecione ao menos um escopo.');
  const name = input.name.trim();
  if (name.length === 0 || name.length > 60) throw new Error('Nome inválido.');

  const generated = generateApiKey();
  const [row] = await ctx.db
    .insert(apiKeys)
    .values({
      walletId: ctx.walletId,
      userId: ctx.userId,
      name,
      prefix: generated.prefix,
      keyHash: generated.keyHash,
      scopes,
      expiresAt: input.expiresAt ?? null,
    })
    .returning();
  if (!row) throw new Error('Falha ao criar a chave.');

  logger.info({ event: 'api_key_created', walletId: ctx.walletId, userId: ctx.userId, apiKeyId: row.id });

  return {
    plaintext: generated.plaintext,
    apiKey: {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      scopes: toScopes(row.scopes),
      userId: row.userId,
      userName: null,
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      createdAt: row.createdAt,
      isOwn: true,
    },
  };
}

/**
 * Lista chaves da carteira: membro vê só as próprias; owner vê as de todos
 * os membros. Nunca retorna `key_hash`.
 */
export async function listApiKeys(ctx: WalletContext): Promise<ApiKeySummary[]> {
  const scope =
    ctx.role === 'owner'
      ? eq(apiKeys.walletId, ctx.walletId)
      : and(eq(apiKeys.walletId, ctx.walletId), eq(apiKeys.userId, ctx.userId));

  const rows = await ctx.db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      prefix: apiKeys.prefix,
      scopes: apiKeys.scopes,
      userId: apiKeys.userId,
      userName: users.name,
      lastUsedAt: apiKeys.lastUsedAt,
      expiresAt: apiKeys.expiresAt,
      revokedAt: apiKeys.revokedAt,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys)
    .innerJoin(users, eq(users.id, apiKeys.userId))
    .where(scope)
    .orderBy(desc(apiKeys.createdAt));

  return rows.map((r) => ({ ...r, scopes: toScopes(r.scopes), isOwn: r.userId === ctx.userId }));
}

/**
 * Revoga uma chave. Membro: só as próprias. Owner: qualquer chave da
 * carteira (ação administrativa, registrada no log). Retorna `false` se a
 * chave não existe/não é visível/já está revogada (o chamador responde 404).
 */
export async function revokeApiKey(ctx: WalletContext, apiKeyId: string): Promise<boolean> {
  const ownership = ctx.role === 'owner' ? undefined : eq(apiKeys.userId, ctx.userId);
  const [row] = await ctx.db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, apiKeyId), eq(apiKeys.walletId, ctx.walletId), isNull(apiKeys.revokedAt), ownership))
    .returning({ id: apiKeys.id, userId: apiKeys.userId });
  if (!row) return false;

  logger.info({
    event: row.userId === ctx.userId ? 'api_key_revoked' : 'api_key_revoked_admin',
    walletId: ctx.walletId,
    userId: ctx.userId,
    apiKeyId: row.id,
  });
  return true;
}

/**
 * Troca os escopos de uma chave existente (sem revogar/recriar). Membro: só
 * as próprias. Owner: qualquer chave da carteira. Retorna `false` se a chave
 * não existe/não é visível/já está revogada (o chamador responde 404).
 */
export async function updateApiKeyScopes(ctx: WalletContext, apiKeyId: string, scopes: ApiScope[]): Promise<boolean> {
  const unique = Array.from(new Set(scopes.filter(isApiScope)));
  if (unique.length === 0) throw new Error('Selecione ao menos um escopo.');

  const ownership = ctx.role === 'owner' ? undefined : eq(apiKeys.userId, ctx.userId);
  const [row] = await ctx.db
    .update(apiKeys)
    .set({ scopes: unique })
    .where(and(eq(apiKeys.id, apiKeyId), eq(apiKeys.walletId, ctx.walletId), isNull(apiKeys.revokedAt), ownership))
    .returning({ id: apiKeys.id, userId: apiKeys.userId });
  if (!row) return false;

  logger.info({
    event: row.userId === ctx.userId ? 'api_key_scopes_updated' : 'api_key_scopes_updated_admin',
    walletId: ctx.walletId,
    userId: ctx.userId,
    apiKeyId: row.id,
  });
  return true;
}

// ---------------------------------------------------------------------------
// Chaves de carteiras vinculadas (§4.4.5): o owner que CRIOU uma carteira
// vinculada (`wallets.created_by_user_id`) pode gerenciar as chaves de API
// dela sem ser membro — os convidados raramente sabem gerar chaves sozinhos.
// A chave fica com `user_id` do próprio gerenciador; `verifyApiKey` aceita
// esse caso mesmo sem ele ser membro daquela carteira (ver abaixo).
// ---------------------------------------------------------------------------

/** Garante que `ctx.userId` é quem criou `walletId` (e não é a própria carteira dele). */
async function requireManagedWallet(ctx: WalletContext, walletId: string): Promise<void> {
  const [wallet] = await ctx.db
    .select({ id: wallets.id })
    .from(wallets)
    .where(and(eq(wallets.id, walletId), eq(wallets.createdByUserId, ctx.userId)))
    .limit(1);
  if (!wallet) throw new Error('Carteira não encontrada ou você não tem permissão sobre ela.');
}

export async function listManagedApiKeys(ctx: WalletContext, walletId: string): Promise<ApiKeySummary[]> {
  await requireManagedWallet(ctx, walletId);
  const rows = await ctx.db
    .select({
      id: apiKeys.id,
      name: apiKeys.name,
      prefix: apiKeys.prefix,
      scopes: apiKeys.scopes,
      userId: apiKeys.userId,
      userName: users.name,
      lastUsedAt: apiKeys.lastUsedAt,
      expiresAt: apiKeys.expiresAt,
      revokedAt: apiKeys.revokedAt,
      createdAt: apiKeys.createdAt,
    })
    .from(apiKeys)
    .innerJoin(users, eq(users.id, apiKeys.userId))
    .where(eq(apiKeys.walletId, walletId))
    .orderBy(desc(apiKeys.createdAt));
  return rows.map((r) => ({ ...r, scopes: toScopes(r.scopes), isOwn: r.userId === ctx.userId }));
}

export async function createManagedApiKey(
  ctx: WalletContext,
  walletId: string,
  input: CreateApiKeyInput,
): Promise<{ apiKey: ApiKeySummary; plaintext: string }> {
  await requireManagedWallet(ctx, walletId);
  const scopes = Array.from(new Set(input.scopes.filter(isApiScope)));
  if (scopes.length === 0) throw new Error('Selecione ao menos um escopo.');
  const name = input.name.trim();
  if (name.length === 0 || name.length > 60) throw new Error('Nome inválido.');

  const generated = generateApiKey();
  const [row] = await ctx.db
    .insert(apiKeys)
    .values({
      walletId,
      userId: ctx.userId,
      name,
      prefix: generated.prefix,
      keyHash: generated.keyHash,
      scopes,
      expiresAt: input.expiresAt ?? null,
    })
    .returning();
  if (!row) throw new Error('Falha ao criar a chave.');

  logger.info({ event: 'api_key_created_managed', walletId, userId: ctx.userId, apiKeyId: row.id });

  return {
    plaintext: generated.plaintext,
    apiKey: {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      scopes: toScopes(row.scopes),
      userId: row.userId,
      userName: null,
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      createdAt: row.createdAt,
      isOwn: true,
    },
  };
}

export async function updateManagedApiKeyScopes(
  ctx: WalletContext,
  walletId: string,
  apiKeyId: string,
  scopes: ApiScope[],
): Promise<boolean> {
  await requireManagedWallet(ctx, walletId);
  const unique = Array.from(new Set(scopes.filter(isApiScope)));
  if (unique.length === 0) throw new Error('Selecione ao menos um escopo.');

  const [row] = await ctx.db
    .update(apiKeys)
    .set({ scopes: unique })
    .where(and(eq(apiKeys.id, apiKeyId), eq(apiKeys.walletId, walletId), isNull(apiKeys.revokedAt)))
    .returning({ id: apiKeys.id });
  if (!row) return false;

  logger.info({ event: 'api_key_scopes_updated_managed', walletId, userId: ctx.userId, apiKeyId: row.id });
  return true;
}

export async function revokeManagedApiKey(ctx: WalletContext, walletId: string, apiKeyId: string): Promise<boolean> {
  await requireManagedWallet(ctx, walletId);
  const [row] = await ctx.db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, apiKeyId), eq(apiKeys.walletId, walletId), isNull(apiKeys.revokedAt)))
    .returning({ id: apiKeys.id });
  if (!row) return false;

  logger.info({ event: 'api_key_revoked_managed', walletId, userId: ctx.userId, apiKeyId: row.id });
  return true;
}

/** Revoga todas as chaves ativas de um usuário (remoção de membro — §4.4). */
export async function revokeAllApiKeysForUser(db: Database, walletId: string, userId: string): Promise<number> {
  const rows = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.walletId, walletId), eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)))
    .returning({ id: apiKeys.id });
  if (rows.length > 0) logger.info({ event: 'api_keys_revoked_for_user', walletId, userId, count: rows.length });
  return rows.length;
}

export interface VerifiedApiKey {
  id: string;
  walletId: string;
  userId: string;
  role: WalletRole;
  scopes: ApiScope[];
  lastUsedAt: Date | null;
}

/**
 * Verifica uma chave apresentada no header Bearer: HMAC → busca pelo índice
 * único de `key_hash` → exige não revogada, não expirada e autor ainda
 * membro da MESMA carteira. Nunca compara a chave em texto plano.
 * Retorna `null` em qualquer falha (o chamador responde 401 genérico).
 */
export async function verifyApiKey(db: Database, rawKey: string, now = new Date()): Promise<VerifiedApiKey | null> {
  if (!isWellFormedApiKey(rawKey)) return null;
  const keyHash = hashApiKey(rawKey);

  const [row] = await db
    .select({
      id: apiKeys.id,
      walletId: apiKeys.walletId,
      userId: apiKeys.userId,
      scopes: apiKeys.scopes,
      lastUsedAt: apiKeys.lastUsedAt,
      keyHash: apiKeys.keyHash,
      homeWalletId: users.walletId,
      homeRole: users.role,
      extraRole: walletMembers.role,
    })
    .from(apiKeys)
    .innerJoin(users, eq(users.id, apiKeys.userId))
    .innerJoin(wallets, eq(wallets.id, apiKeys.walletId))
    .leftJoin(walletMembers, and(eq(walletMembers.userId, apiKeys.userId), eq(walletMembers.walletId, apiKeys.walletId)))
    .where(
      and(
        eq(apiKeys.keyHash, keyHash),
        isNull(apiKeys.revokedAt),
        or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, now)),
        // Autor ainda membro da MESMA carteira (home `users.wallet_id` OU
        // vínculo extra em `wallet_members`), OU a chave é de uma carteira
        // vinculada que o autor criou (gerenciada sem ser membro — §4.4.5).
        // A carteira bootstrap tem `created_by_user_id` NULL: a chave dela
        // depende só do 1º ramo — independe da carteira ativa da UI (cookie).
        or(isMemberOfWalletCondition(apiKeys.walletId), eq(wallets.createdByUserId, apiKeys.userId)),
      ),
    )
    .limit(1);
  if (!row) return null;
  // Papel da fonte correspondente: home ⇒ users.role; vínculo extra ⇒
  // wallet_members.role; vinculada gerenciada (sem vínculo) ⇒ users.role, como antes.
  const role = row.homeWalletId === row.walletId ? row.homeRole : (row.extraRole ?? row.homeRole);

  // Defesa em profundidade: comparação em tempo constante dos hashes.
  const a = Buffer.from(row.keyHash, 'hex');
  const b = Buffer.from(keyHash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  return {
    id: row.id,
    walletId: row.walletId,
    userId: row.userId,
    role,
    scopes: toScopes(row.scopes),
    lastUsedAt: row.lastUsedAt,
  };
}

/** Atualiza `last_used_at` no máximo 1x/min por chave. */
export async function touchApiKeyLastUsed(db: Database, key: VerifiedApiKey, now = new Date()): Promise<void> {
  if (key.lastUsedAt && now.getTime() - key.lastUsedAt.getTime() < LAST_USED_THROTTLE_MS) return;
  await db.update(apiKeys).set({ lastUsedAt: now }).where(eq(apiKeys.id, key.id));
}
