import { expect, test } from '@playwright/test';
import { loginViaTestMailbox } from './helpers';

/**
 * AC6 (§9) — Criar um orçamento para uma categoria e lançar um valor acima
 * do limite: o banner de orçamento estourado aparece no dashboard.
 *
 * Usa E2E_OWNER_EMAIL (precisa já ter carteira — ver tests/e2e/README.md).
 * A categoria "Mercado" é uma das categorias padrão criadas no onboarding
 * (ver src/server/db/seed/categories.ts), então não precisa ser criada aqui.
 */

const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL ?? '';
const CATEGORY_NAME = 'Mercado';
const BUDGET_LIMIT = '50,00';
const OVERSPEND_AMOUNT = '75,00';

test.describe('AC6 — orçamento estourado exibe banner no dashboard', () => {
  test.skip(!OWNER_EMAIL, 'Defina E2E_OWNER_EMAIL (dono com carteira já criada) para rodar este teste.');

  test('cria orçamento de R$ 50 em Mercado, lança R$ 75 e o banner de estouro aparece', async ({ page }) => {
    await loginViaTestMailbox(page, OWNER_EMAIL);

    // --- Cria (ou atualiza, se o teste já rodou antes neste ambiente) o orçamento ---
    await page.goto('/orcamentos');
    const existingRow = page.getByText(CATEGORY_NAME).first();
    if (await existingRow.isVisible().catch(() => false)) {
      // Orçamento de "Mercado" já existe (reexecução do teste): edita o limite.
      await page
        .locator('li', { has: page.getByText(CATEGORY_NAME) })
        .getByRole('button', { name: 'Editar orçamento' })
        .click();
    } else {
      await page.getByRole('button', { name: 'Novo orçamento' }).click();
      await page.locator('#categoryId').selectOption({ label: CATEGORY_NAME });
    }
    await page.locator('#limit').fill(BUDGET_LIMIT);
    await page.getByRole('button', { name: /Criar orçamento|Salvar alterações/ }).click();
    await expect(page.getByText(CATEGORY_NAME)).toBeVisible();

    // --- Lança uma despesa em "Mercado" acima do limite do mês ---
    await page.goto('/lancamentos/novo');
    await page.locator('#amount').fill(OVERSPEND_AMOUNT);
    await page.locator('#description').fill('Compra que estoura o orçamento (AC6)');
    await page.locator('#categoryId').selectOption({ label: CATEGORY_NAME });
    await page.getByRole('button', { name: 'Lançar' }).click();
    await page.waitForURL('**/lancamentos');

    // --- Banner de orçamento estourado no dashboard ---
    await page.goto('/dashboard');
    await expect(page.getByText(`Orçamento de ${CATEGORY_NAME} estourado`)).toBeVisible();
  });
});

/**
 * Aba "Base zero" em `/orcamentos` (plano `ralplan-telas-faturas-base-zero.md`,
 * Passo 4): as abas renderizam mesmo sem orçamento clássico e, no modo
 * clássico, o diálogo de ativação abre com a PRÉVIA (sem confirmar — nada é
 * gravado). No modo base zero, o "Pronto para atribuir" aparece em destaque.
 */
test.describe('Orçamento base zero — abas e prévia de ativação', () => {
  test.skip(!OWNER_EMAIL, 'Defina E2E_OWNER_EMAIL (dono com carteira já criada) para rodar este teste.');

  test('abas Clássico/Base zero e prévia antes de confirmar', async ({ page }) => {
    await loginViaTestMailbox(page, OWNER_EMAIL);
    await page.goto('/orcamentos');
    await expect(page.getByRole('tab', { name: 'Clássico' })).toBeVisible();
    await page.getByRole('tab', { name: 'Base zero' }).click();

    const activate = page.getByRole('button', { name: 'Ativar orçamento base zero' });
    if (await activate.isVisible().catch(() => false)) {
      await activate.click();
      const dialog = page.getByRole('dialog', { name: 'Ativar orçamento base zero' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(/pronto para atribuir|já está ativo|ciclo de fatura destes cartões/)).toBeVisible({
        timeout: 15_000,
      });
    } else {
      await expect(page.getByTestId('zbb-ready-to-assign')).toBeVisible();
    }
  });
});
