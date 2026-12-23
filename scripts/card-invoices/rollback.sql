-- Preparação para VOLTAR à versão anterior ao ciclo de fatura de cartão
-- (.omc/specs/spec-fatura-cartao.md, correção 11).
--
-- Rodar ANTES de reverter o deploy. Motivo: o código antigo não conhece
-- `bills.card_invoice_id` e pagaria uma conta de fatura pendente como
-- DESPESA — o gasto contaria 2x (as compras já são despesas).
--
-- O que faz:
--   1. Remove as contas a pagar de fatura PENDENTES (as pagas ficam: são
--      histórico de transferências já feitas).
--   2. Desliga o ciclo em todos os cartões (card_invoices_started_on = NULL):
--      se o código novo voltar a rodar antes do revert, nada fecha sozinho.
--   3. Marca as faturas fechadas sem bill (removidas no passo 1) de volta como
--      `open`, para um eventual retorno ao código novo não as considerar
--      fechadas sem conta a pagar.
--
-- O que NÃO desfaz (de propósito):
--   * o ajuste de saldo feito na ativação (initial_balance_cents) — o saldo
--     continua coerente: compras = despesas, pagamentos = transferências;
--   * as tabelas/colunas novas — o código antigo não as lê.
BEGIN;

DELETE FROM bills
 WHERE card_invoice_id IS NOT NULL
   AND status = 'pending';

UPDATE card_invoices ci
   SET status = 'open', closed_total_cents = NULL, closed_at = NULL, closed_by_user_id = NULL
 WHERE ci.status = 'closed'
   AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.card_invoice_id = ci.id);

UPDATE financial_accounts
   SET card_invoices_started_on = NULL
 WHERE card_invoices_started_on IS NOT NULL;

COMMIT;
