-- Re-link idempotente de lançamentos de cartão às faturas abertas
-- (.omc/specs/spec-fatura-cartao.md, correções 1, 2 e 11).
--
-- Rodar DEPOIS do deploy do código da migração 0017 para pegar lançamentos
-- criados na janela entre a migração e o deploy. Pode rodar quantas vezes
-- quiser: só toca linhas com card_invoice_id IS NULL.
--
-- Mesmo SQL de `relinkCardInvoiceTransactions` em
-- src/server/dal/cardInvoiceCore.ts — manter os dois em sincronia.
--
-- Regras:
--   * só cartões com ciclo ATIVO (card_invoices_started_on preenchido);
--   * só expense/income (nunca pernas de transferência);
--   * nunca lançamento anterior ao corte card_invoices_started_on;
--   * só para fatura `open`, e só se period_start <= occurred_on < closing_date
--     (nada de "tudo cai na fatura aberta").
BEGIN;

UPDATE transactions t
   SET card_invoice_id = ci.id
  FROM card_invoices ci
  JOIN financial_accounts fa ON fa.id = ci.account_id AND fa.wallet_id = ci.wallet_id
 WHERE t.wallet_id = ci.wallet_id
   AND t.account_id = ci.account_id
   AND t.card_invoice_id IS NULL
   AND t.deleted_at IS NULL
   AND t.type IN ('expense', 'income')
   AND fa.type = 'credit_card'
   AND fa.card_invoices_started_on IS NOT NULL
   AND t.occurred_on >= fa.card_invoices_started_on
   AND ci.status = 'open'
   AND t.occurred_on >= ci.period_start
   AND t.occurred_on < ci.closing_date;

COMMIT;
