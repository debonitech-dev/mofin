import type { Page } from '@playwright/test';

/**
 * Helpers compartilhados pelos specs E2E (Playwright).
 *
 * Login real (login fechado por OTP, §4) usando a mailbox de teste em
 * memória (`AUTH_TEST_MAILBOX=1`, rota `/api/test-mailbox`, implementada em
 * T2.1): preenche o e-mail em `/login`, busca o código de 6 dígitos na
 * mailbox e termina a verificação navegando de verdade até o callback do
 * Auth.js (como o próprio app faz via `window.location.assign`).
 *
 * Pré-requisito do ambiente (ver tests/e2e/README.md): `AUTH_TEST_MAILBOX=1`
 * no servidor que o Playwright sobe, e o e-mail usado precisa estar
 * autorizado a entrar (já ser membro de uma carteira, ou ser o
 * `BOOTSTRAP_OWNER_EMAIL`/ter convite pendente para passar pelo onboarding).
 */

const OTP_CODE_INPUT = '[data-testid="otp-code-input"]';

/** Lê o código OTP mais recente da mailbox de teste para `email`, com retry curto. */
export async function readOtpCode(page: Page, email: string): Promise<string> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const response = await page.request.get(`/api/test-mailbox?email=${encodeURIComponent(email)}`);
    if (response.ok()) {
      const body = (await response.json()) as { code: string };
      return body.code;
    }
    await page.waitForTimeout(250);
  }
  throw new Error(
    `Código OTP não encontrado na mailbox de teste para "${email}" após 5s. ` +
      'Confirme que o servidor subiu com AUTH_TEST_MAILBOX=1 e que o e-mail está autorizado a entrar.',
  );
}

/** Preenche /login com `email` e aguarda a navegação para /login/verificar. */
export async function requestOtpCode(page: Page, email: string): Promise<void> {
  await page.goto('/login');
  await page.locator('#email').fill(email);
  await page.getByRole('button', { name: 'Receber código por e-mail' }).click();
  await page.waitForURL('**/login/verificar');
}

/**
 * Fluxo completo de login (AC1): /login → código da mailbox de teste →
 * /login/verificar → navegação real até o dashboard (ou onboarding, se o
 * e-mail ainda não tiver carteira).
 */
export async function loginViaTestMailbox(page: Page, email: string): Promise<void> {
  await requestOtpCode(page, email);
  const code = await readOtpCode(page, email);

  await page.locator(OTP_CODE_INPUT).fill(code);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL(/\/(dashboard|onboarding)/, { timeout: 15_000 });
}

/** E-mail único por execução de teste, para não colidir entre specs/retries. */
export function uniqueEmail(prefix: string): string {
  return `${prefix}+${Date.now()}-${Math.random().toString(36).slice(2, 8)}@e2e.app-finance.test`;
}
