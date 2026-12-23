import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * AC6 (estático): o módulo de orçamento não envia alerta para fora do app —
 * nada de WhatsApp/e-mail/HTTP de terceiros. Varre o texto-fonte dos
 * arquivos de orçamento (T3.3) atrás de qualquer sinal de envio externo.
 */

const BUDGET_FILES = [
  '../../src/server/dal/budgets.ts',
  '../../src/server/actions/budgets.ts',
  '../../src/components/budget-alert-banner.tsx',
  '../../src/components/budget-nav-badge.tsx',
  '../../src/components/forms/budget-form.tsx',
  '../../src/components/forms/new-budget-dialog.tsx',
  '../../src/components/forms/edit-budget-dialog.tsx',
  '../../src/components/forms/delete-budget-button.tsx',
  '../../src/app/(app)/orcamentos/page.tsx',
  '../../src/server/actions/zeroBased.ts',
  '../../src/components/budgets/zero-based-tab.tsx',
  '../../src/components/budgets/zero-based-actions.tsx',
  '../../src/components/budgets/zero-based-activate-dialog.tsx',
];

const FORBIDDEN_PATTERNS = [
  /whatsapp/i,
  /nodemailer/i,
  /sendmail/i,
  /smtp/i,
  /twilio/i,
  /\bfetch\(/,
  /\baxios\b/i,
  /otp-mailer/i,
];

describe('módulo de orçamento — sem envio externo (AC6)', () => {
  for (const relativePath of BUDGET_FILES) {
    it(`${relativePath} não importa/chama nada de envio externo`, () => {
      const absolute = path.resolve(__dirname, relativePath);
      const source = readFileSync(absolute, 'utf8');
      for (const pattern of FORBIDDEN_PATTERNS) {
        expect(source).not.toMatch(pattern);
      }
    });
  }
});
