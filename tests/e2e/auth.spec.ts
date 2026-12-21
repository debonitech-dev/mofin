import { expect, test } from '@playwright/test';
import { readOtpCode, requestOtpCode } from './helpers';

/**
 * AC1 (§9) — Login por código OTP de 6 dígitos.
 *
 * Requer dois e-mails já autorizados a entrar (owner, ou membro com convite
 * aceito — ver tests/e2e/README.md):
 *   - E2E_AUTHORIZED_EMAIL: usado no teste de login feliz.
 *   - E2E_RATE_LIMIT_EMAIL: usado isoladamente no teste de 429, para não
 *     compartilhar o contador de rate limit (5 tentativas/15min por e-mail)
 *     com o teste de login feliz rodando em paralelo.
 */

const AUTHORIZED_EMAIL = process.env.E2E_AUTHORIZED_EMAIL ?? '';
const RATE_LIMIT_EMAIL = process.env.E2E_RATE_LIMIT_EMAIL ?? '';

test.describe('AC1 — login com código por e-mail', () => {
  test.skip(!AUTHORIZED_EMAIL, 'Defina E2E_AUTHORIZED_EMAIL (e-mail já autorizado) para rodar este teste.');

  test('e-mail autorizado recebe o código na mailbox e entra no dashboard', async ({ page }) => {
    await requestOtpCode(page, AUTHORIZED_EMAIL);
    const code = await readOtpCode(page, AUTHORIZED_EMAIL);
    expect(code).toMatch(/^\d{6}$/);

    await page.locator('[data-testid="otp-code-input"]').fill(code);
    await page.getByRole('button', { name: 'Entrar' }).click();

    // Navegação real (window.location.assign) até o callback do Auth.js,
    // que grava a sessão e redireciona para /dashboard.
    await page.waitForURL('**/dashboard', { timeout: 15_000 });
    await expect(page).toHaveURL(/\/dashboard/);
  });
});

test.describe('AC1 — bloqueio após 5 tentativas erradas', () => {
  test.skip(!RATE_LIMIT_EMAIL, 'Defina E2E_RATE_LIMIT_EMAIL (e-mail já autorizado, dedicado a este teste) para rodar.');

  test('5 códigos errados seguidos passam; o 6º recebe 429', async ({ page }) => {
    await requestOtpCode(page, RATE_LIMIT_EMAIL);
    // Garante que existe um código válido na mailbox (não usamos o valor,
    // só confirmamos que o envio funcionou) antes de tentar códigos errados.
    await readOtpCode(page, RATE_LIMIT_EMAIL);

    const wrongCode = '000000';
    const callbackUrlPattern = /\/api\/auth\/callback\/email-otp/;

    for (let attempt = 1; attempt <= 5; attempt++) {
      await page.locator('[data-testid="otp-code-input"]').fill(wrongCode);
      const [response] = await Promise.all([
        page.waitForResponse((r) => callbackUrlPattern.test(r.url())),
        page.getByRole('button', { name: 'Entrar' }).click(),
      ]);
      expect(response.status(), `tentativa ${attempt} não deveria ser bloqueada por rate limit`).not.toBe(429);
      // Código errado volta para /login/erro; a verificação ainda está
      // dentro da janela de 10min do cookie otp_email, então repetimos.
      await page.goto('/login/verificar');
    }

    await page.locator('[data-testid="otp-code-input"]').fill(wrongCode);
    const [sixthResponse] = await Promise.all([
      page.waitForResponse((r) => callbackUrlPattern.test(r.url())),
      page.getByRole('button', { name: 'Entrar' }).click(),
    ]);
    expect(sixthResponse.status()).toBe(429);
    await expect(page.locator('body')).toContainText('Muitas tentativas');
  });
});
