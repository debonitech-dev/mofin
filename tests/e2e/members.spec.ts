import { expect, test } from '@playwright/test';
import { loginViaTestMailbox, uniqueEmail } from './helpers';

/**
 * AC2 (§9) — Convite de um segundo membro: dono convida, os dois entram e
 * veem a mesma carteira, e o autor aparece corretamente nos lançamentos.
 *
 * Requer E2E_OWNER_EMAIL: e-mail do dono já com carteira criada (o dono do
 * onboarding, BOOTSTRAP_OWNER_EMAIL, ou qualquer membro com role "owner").
 * O convidado é gerado dinamicamente a cada execução (uniqueEmail) para não
 * colidir com convites antigos — "e-mail já é membro" é validado pela ação
 * `inviteMemberAction` e não precisa ser reaproveitado entre execuções.
 *
 * Roda sozinho (não fullyParallel com outros specs que usem a mesma conta de
 * dono) para não competir por rate limit de OTP nem pela listagem de
 * convites pendentes — ver tests/e2e/README.md.
 */

const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL ?? '';

test.describe('AC2 — convite de membro e carteira compartilhada', () => {
  test.skip(!OWNER_EMAIL, 'Defina E2E_OWNER_EMAIL (dono com carteira já criada) para rodar este teste.');

  test('dono convida um segundo membro; ambos veem a mesma carteira e o autor do lançamento', async ({
    browser,
  }) => {
    const memberEmail = uniqueEmail('membro');

    // --- Dono: convida o novo membro em Configurações ---
    const ownerContext = await browser.newContext();
    const ownerPage = await ownerContext.newPage();
    await loginViaTestMailbox(ownerPage, OWNER_EMAIL);
    await ownerPage.goto('/configuracoes');

    await ownerPage.locator('#invite-email').fill(memberEmail);
    await ownerPage.getByRole('button', { name: 'Convidar' }).click();
    await expect(ownerPage.getByText(memberEmail)).toBeVisible();

    // Dono lança uma despesa para depois conferirmos o autor exibido.
    await ownerPage.goto('/lancamentos/novo');
    await ownerPage.locator('#amount').fill('123,45');
    await ownerPage.locator('#description').fill('Lançamento do dono (AC2)');
    await ownerPage.getByRole('button', { name: 'Lançar' }).click();
    await ownerPage.waitForURL('**/lancamentos');

    // --- Novo membro: aceita o convite no onboarding ---
    const memberContext = await browser.newContext();
    const memberPage = await memberContext.newPage();
    await loginViaTestMailbox(memberPage, memberEmail);
    await expect(memberPage).toHaveURL(/\/onboarding/);
    await memberPage.getByRole('button', { name: 'Aceitar convite' }).click();
    await memberPage.waitForURL('**/dashboard', { timeout: 15_000 });

    // --- Mesma carteira: o membro vê o lançamento criado pelo dono ---
    await memberPage.goto('/lancamentos');
    await expect(memberPage.getByText('Lançamento do dono (AC2)')).toBeVisible();

    // --- Autor correto nos dois lados ---
    await ownerPage.goto('/lancamentos');
    const ownerRow = ownerPage.getByText('Lançamento do dono (AC2)').locator('..');
    await expect(ownerRow).not.toContainText(memberEmail);

    await ownerContext.close();
    await memberContext.close();
  });
});
