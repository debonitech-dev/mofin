/**
 * Allowlist de login (§4.1 / §7.1): login fechado, sem cadastro público.
 *
 * Um e-mail pode entrar se:
 *   (a) já existe um `users` com esse e-mail e `wallet_id` não nulo; ou
 *   (b) há um convite pendente e válido (`wallet_invitations`) para ele; ou
 *   (c) é o `BOOTSTRAP_OWNER_EMAIL` **e** nenhuma carteira existe ainda.
 *
 * Este módulo só contém a decisão (pura, testável). Os fatos vêm do DAL
 * (`getSignInEligibility` em `server/dal/members.ts`).
 */

/**
 * Normaliza um e-mail exatamente como o Auth.js (`defaultNormalizer`):
 * NFKC → lowercase → trim, rejeita aspas e exige um único `@`. Usado como
 * `normalizeIdentifier` do provider OTP, na allowlist e nas chaves de rate
 * limit — assim maiúsculas/espaços nunca geram identidades ou contadores
 * distintos para o mesmo endereço.
 *
 * Lança `Error` se o formato for inválido.
 */
export function normalizeEmail(raw: string): string {
  const email = raw.normalize('NFKC').toLowerCase().trim();
  if (email.includes('"')) throw new Error('Invalid email address format.');

  const parts = email.split('@');
  if (parts.length !== 2) throw new Error('Invalid email address format.');
  const local = parts[0];
  const domain = parts[1]?.split(',')[0];
  if (!local || !domain) throw new Error('Invalid email address format.');
  // Domínio com ao menos um ponto e sem espaços (validação mínima).
  if (!/^[^\s@]+\.[^\s@]+$/.test(domain) || /\s/.test(local)) {
    throw new Error('Invalid email address format.');
  }
  return `${local}@${domain}`;
}

/** Como `normalizeEmail`, mas retorna `null` em vez de lançar. */
export function tryNormalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 254) return null;
  try {
    return normalizeEmail(raw);
  } catch {
    return null;
  }
}

/** Fatos do banco necessários para decidir o login de um e-mail. */
export interface SignInEligibility {
  /** Existe `users` com este e-mail e `wallet_id` não nulo. */
  memberOfWallet: boolean;
  /** Existe convite pendente (não aceito, não revogado, não expirado). */
  hasPendingInvitation: boolean;
  /** Existe ao menos uma carteira no sistema. */
  anyWalletExists: boolean;
}

/**
 * Decide se `email` (já normalizado) pode entrar. `bootstrapOwnerEmail` vem
 * de `BOOTSTRAP_OWNER_EMAIL` e é normalizado aqui.
 */
export function isSignInAllowed(
  email: string,
  facts: SignInEligibility,
  bootstrapOwnerEmail: string | undefined,
): boolean {
  if (facts.memberOfWallet) return true;
  if (facts.hasPendingInvitation) return true;

  return isBootstrapOwnerEmail(email, bootstrapOwnerEmail) && !facts.anyWalletExists;
}

/**
 * `email` normaliza para o mesmo endereço que `bootstrapOwnerEmail`
 * (`BOOTSTRAP_OWNER_EMAIL`). Único critério de "owner principal" (§ criação
 * de carteiras vinculadas) — não depende de qual carteira a pessoa já
 * administra, só da identidade fixada no deploy.
 */
export function isBootstrapOwnerEmail(email: string | null | undefined, bootstrapOwnerEmail: string | undefined): boolean {
  const bootstrap = bootstrapOwnerEmail ? tryNormalizeEmail(bootstrapOwnerEmail) : null;
  if (bootstrap === null) return false;
  const normalized = tryNormalizeEmail(email ?? '');
  return normalized !== null && normalized === bootstrap;
}
