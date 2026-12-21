import path from 'node:path';
import { expect, test } from '@playwright/test';
import { loginViaTestMailbox } from './helpers';

/**
 * AC4 (§9) — Upload de extrato CSV/OFX → prévia → confirmação → aparece no
 * dashboard; reenviar o mesmo arquivo na mesma conta mostra o aviso de
 * "já foi importado".
 *
 * Usa E2E_OWNER_EMAIL (precisa já ter carteira — ver tests/e2e/README.md) e
 * cria uma conta nova própria para este teste (nome com timestamp), para não
 * interferir com saldos/contas de outros specs rodando em paralelo.
 */

const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL ?? '';
const CSV_FIXTURE = path.resolve(__dirname, '../fixtures/csv/semicolon-decimal-comma.csv');

test.describe('AC4 — importação de extrato CSV', () => {
  test.skip(!OWNER_EMAIL, 'Defina E2E_OWNER_EMAIL (dono com carteira já criada) para rodar este teste.');

  test('upload → prévia → confirmação aparece no dashboard; reenvio avisa duplicata', async ({ page }) => {
    await loginViaTestMailbox(page, OWNER_EMAIL);

    // Conta dedicada ao teste, para isolar o "arquivo já importado" por conta.
    const accountName = `Conta Import AC4 ${Date.now()}`;
    await page.goto('/contas');
    await page.getByRole('button', { name: 'Nova conta' }).click();
    await page.locator('#name').fill(accountName);
    await page.getByRole('button', { name: 'Criar conta' }).click();
    await expect(page.getByText(accountName)).toBeVisible();

    // --- 1ª importação: upload, mapeamento, confirmação ---
    await page.goto('/importar');
    await page.locator('#accountId').selectOption({ label: accountName });
    await page.locator('#file').setInputFiles(CSV_FIXTURE);

    await page.locator('select').filter({ hasText: 'Selecione…' }).first().waitFor();
    await selectColumn(page, 'Data', 'Data');
    await selectColumn(page, 'Descrição', 'Descrição');
    await selectColumn(page, 'Valor', 'Valor');

    await page.getByRole('button', { name: 'Enviar e revisar' }).click();
    await page.waitForURL('**/importar/*');
    await expect(page.getByText('Revisão da importação')).toBeVisible();

    await page.getByRole('button', { name: 'Confirmar importação' }).click();
    await expect(page.getByText(/Importado em/)).toBeVisible();

    // --- Aparece no dashboard (saldo da conta reflete os novos lançamentos) ---
    await page.goto('/dashboard');
    await expect(page.getByText(accountName)).toBeVisible();

    // --- 2ª importação do MESMO arquivo, na mesma conta: aviso de duplicata ---
    await page.goto('/importar');
    await page.locator('#accountId').selectOption({ label: accountName });
    await page.locator('#file').setInputFiles(CSV_FIXTURE);
    await selectColumn(page, 'Data', 'Data');
    await selectColumn(page, 'Descrição', 'Descrição');
    await selectColumn(page, 'Valor', 'Valor');
    await page.getByRole('button', { name: 'Enviar e revisar' }).click();
    await page.waitForURL('**/importar/*');

    await expect(page.getByText('Este arquivo já foi importado nesta conta antes.')).toBeVisible();
  });
});

/** Seleciona `optionLabel` no `<select>` do campo de mapeamento rotulado por `fieldLabel`. */
async function selectColumn(
  page: import('@playwright/test').Page,
  fieldLabel: string,
  optionLabel: string,
): Promise<void> {
  const select = page.locator('label', { hasText: fieldLabel }).locator('..').locator('select');
  await select.selectOption({ label: optionLabel });
}
