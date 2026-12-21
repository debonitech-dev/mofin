import { expect, test } from '@playwright/test';
import { loginViaTestMailbox } from './helpers';

/**
 * AC7 (§9) — Dashboard renderiza o donut de categorias e as barras de
 * receita/despesa (`data-testid`s dedicados), e não tem overflow horizontal
 * em viewport de celular (375px).
 *
 * Usa E2E_OWNER_EMAIL (precisa já ter carteira — ver tests/e2e/README.md).
 * Os testids são estáveis mesmo sem nenhum lançamento no mês: os componentes
 * de gráfico têm estado vazio com o mesmo `data-testid` (ver
 * src/components/dashboard/category-donut-chart.tsx e
 * income-expense-bar-chart.tsx).
 */

const OWNER_EMAIL = process.env.E2E_OWNER_EMAIL ?? '';

test.describe('AC7 — dashboard com gráficos e responsividade mobile', () => {
  test.skip(!OWNER_EMAIL, 'Defina E2E_OWNER_EMAIL (dono com carteira já criada) para rodar este teste.');

  test('donut de categorias, barras de receita/despesa e seletor de mês aparecem', async ({ page }) => {
    await loginViaTestMailbox(page, OWNER_EMAIL);
    await page.goto('/dashboard');

    await expect(page.getByTestId('dashboard-category-donut')).toBeVisible();
    await expect(page.getByTestId('dashboard-income-expense-bars')).toBeVisible();
    await expect(page.getByTestId('dashboard-month-selector')).toBeVisible();
  });

  test('em viewport de 375px não há overflow horizontal', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await loginViaTestMailbox(page, OWNER_EMAIL);
    await page.goto('/dashboard');

    await expect(page.getByTestId('dashboard-category-donut')).toBeVisible();
    await expect(page.getByTestId('dashboard-income-expense-bars')).toBeVisible();

    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(scrollWidth, 'document.documentElement.scrollWidth não deve exceder a largura do viewport (375px)').toBeLessThanOrEqual(
      clientWidth,
    );
  });
});
