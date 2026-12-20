import 'server-only';
import type { NextAuthConfig } from 'next-auth';
import type { AdapterUser } from 'next-auth/adapters';
import type { EmailConfig } from 'next-auth/providers';
import Google, { type GoogleProfile } from 'next-auth/providers/google';
import { cookies } from 'next/headers';
import { getEnv } from '@/env';
import { createAuthAdapter } from '@/server/dal/authAdapter';
import type { WalletRole } from '@/server/dal/context';
import { acceptPendingInvitation, getSignInEligibility } from '@/server/dal/members';
import { logger } from '@/server/security/logger';
import { isSignInAllowed, normalizeEmail, tryNormalizeEmail } from './allowlist';
import { generateOtp, OTP_MAX_AGE_SECONDS, sendOtpEmail } from './otp-mailer';

/**
 * Configuração do Auth.js v5 (§4.1). Construída sob demanda (lazy, via
 * `NextAuth(() => buildAuthConfig())`) para que build/lint não exijam
 * variáveis de ambiente.
 */

declare module 'next-auth' {
  interface Session {
    user: {
      id: string;
      name?: string | null;
      walletId: string | null;
      role: WalletRole;
    };
  }
}

export const OTP_PROVIDER_ID = 'email-otp';
/** Cookie de estado entre /login e /login/verificar (e-mail NUNCA vai na URL dessas páginas). */
export const OTP_EMAIL_COOKIE = 'otp_email';

const THIRTY_DAYS = 30 * 24 * 60 * 60;
const ONE_DAY = 24 * 60 * 60;

/**
 * Provider OTP: provider `email` do Auth.js (mesmo mecanismo do provider
 * `Nodemailer`, que é só uma fábrica disto) com código de 6 dígitos em vez
 * de magic link. O SMTP fica em `otp-mailer.ts` — o provider não lê
 * variáveis SMTP na construção.
 */
function emailOtpProvider(): EmailConfig {
  return {
    id: OTP_PROVIDER_ID,
    type: 'email',
    name: 'Código por e-mail',
    maxAge: OTP_MAX_AGE_SECONDS,
    from: '',
    server: {},
    options: {},
    normalizeIdentifier: normalizeEmail,
    generateVerificationToken: generateOtp,
    sendVerificationRequest: ({ identifier, token }) => sendOtpEmail({ identifier, token }),
  } as EmailConfig;
}

async function isEmailAllowed(rawEmail: string | null | undefined): Promise<boolean> {
  const email = tryNormalizeEmail(rawEmail);
  if (!email) return false;
  const facts = await getSignInEligibility(email);
  return isSignInAllowed(email, facts, getEnv().BOOTSTRAP_OWNER_EMAIL);
}

type AppUser = AdapterUser & { walletId?: string | null; role?: WalletRole };

export function buildAuthConfig(): NextAuthConfig {
  return {
    adapter: createAuthAdapter(),
    session: { strategy: 'database', maxAge: THIRTY_DAYS, updateAge: ONE_DAY },
    trustHost: true,
    pages: { signIn: '/login', verifyRequest: '/login/verificar', error: '/login/erro' },
    providers: [
      Google({
        authorization: { params: { scope: 'openid email profile', prompt: 'select_account' } },
        // Permitido SOMENTE porque o login é fechado por allowlist e o
        // callback signIn exige `email_verified === true` (§4.1).
        allowDangerousEmailAccountLinking: true,
        profile(profile: GoogleProfile) {
          return {
            id: profile.sub,
            name: profile.name,
            email: normalizeEmail(profile.email),
            image: profile.picture,
          };
        },
      }),
      emailOtpProvider(),
    ],
    callbacks: {
      async signIn({ user, account, profile }) {
        try {
          if (account?.provider === 'google') {
            const googleProfile = profile as Partial<GoogleProfile> | undefined;
            if (googleProfile?.email_verified !== true) return false;
            return await isEmailAllowed(googleProfile.email ?? user.email);
          }
          if (account?.provider === OTP_PROVIDER_ID) {
            return await isEmailAllowed(user.email);
          }
          return false;
        } catch {
          logger.error({ event: 'auth_signin_check_failed' });
          return false;
        }
      },
      async session({ session, user }) {
        const u = user as AppUser;
        return {
          expires: session.expires,
          user: { id: u.id, name: u.name ?? null, walletId: u.walletId ?? null, role: u.role ?? 'member' },
        } as typeof session;
      },
    },
    events: {
      async signIn({ user }) {
        if (user.id) {
          try {
            if (await acceptPendingInvitation(user.id)) {
              logger.info({ event: 'invitation_accepted', userId: user.id });
            }
          } catch {
            logger.error({ event: 'invitation_accept_failed', userId: user.id });
          }
        }
        // Login concluído: o cookie de estado do OTP não é mais necessário.
        try {
          (await cookies()).delete({ name: OTP_EMAIL_COOKIE, path: '/login' });
        } catch {
          // Fora de um contexto que permita escrever cookies: expira sozinho (10 min).
        }
      },
      async signOut() {
        logger.info({ event: 'auth_signout' });
      },
    },
    // Logs do Auth.js passam pelo logger com allowlist: só o nome do erro,
    // nunca mensagens/URLs (que podem conter e-mail ou código).
    logger: {
      error(error) {
        logger.error({ event: 'authjs_error', status: error.name });
      },
      warn(code) {
        logger.warn({ event: 'authjs_warning', status: code });
      },
      debug() {},
    },
  };
}
