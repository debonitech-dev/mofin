import { expect, test } from '@playwright/test';
import { loginViaTestMailbox } from './helpers';

/**
 * Tela de fatura de cartão em `/contas/[id]` (plano
 * `ralplan-telas-faturas-base-zero.md`, Passo 2): a seção renderiza e, num
 * cartão configurado sem ciclo ativo, o diálogo de ativação abre com a
 * PRÉVIA (sem confirmar — nada é gravado).
 *
 * Usa E2E_OWNER_EMAIL e E2E_CARD_ACCOUNT_ID (id de um cartão de crédito da
 * carteira desse dono — ver tests/e2e/README.md).
 */

const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL ?? '';
const CARD_ACCOUNT_ID = process.env.E2E_CARD_ACCOUNT_ID ?? '';

test.describe('Fatura de cartão — seção e prévia de ativação', () => {
  test.skip(
    !OWNER_EMAIL || !CARD_ACCOUNT_ID,
    'Defina E2E_OWNER_EMAIL e E2E_CARD_ACCOUNT_ID (cartão de crédito da carteira) para rodar este teste.',
  );

  test('seção de fatura aparece e a ativação mostra a prévia antes de confirmar', async ({ page }) => {
    await loginViaTestMailbox(page, OWNER_EMAIL);
    await page.goto(`/contas/${CARD_ACCOUNT_ID}`);
    await expect(page.getByRole('heading', { name: 'Fatura do cartão' })).toBeVisible();

    const activate = page.getByRole('button', { name: 'Ativar ciclo de fatura' });
    if (await activate.isVisible().catch(() => false)) {
      await activate.click();
      const dialog = page.getByRole('dialog', { name: 'Ativar ciclo de fatura' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(/O saldo do cartão vai de|já está ativo/)).toBeVisible({
        timeout: 15_000,
      });
      await expect(dialog.getByRole('button', { name: 'Confirmar ativação' })).toBeVisible();
    } else {
      // Ciclo já ativo (ou dias não configurados): a fatura atual ou o CTA de configuração aparecem.
      await expect(
        page.getByText(/Total parcial|Nenhuma fatura aberta|configure o dia de fechamento/i).first(),
      ).toBeVisible();
    }
  });
});
