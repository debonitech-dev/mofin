-- 0017_card_invoices — ciclo de fatura de cartão (.omc/specs/spec-fatura-cartao.md)
--
-- Esta migração só cria o schema e concede os escopos novos. Ela NÃO ativa o
-- ciclo em nenhum cartão (opt-in por cartão: POST /api/v1/faturas/ativar,
-- que cria a primeira fatura, liga os lançamentos do ciclo corrente e
-- reconcilia o saldo legado). Ver scripts/card-invoices/README.md.
--
-- RUNBOOK DE DEPLOY
--   1. Aplicar esta migração e publicar o código no mesmo passo (sem janela).
--   2. Depois do deploy, rodar o re-link idempotente
--      (scripts/card-invoices/relink.sql — mesmo SQL de
--      `relinkCardInvoiceTransactions` em src/server/dal/cardInvoiceCore.ts)
--      para pegar lançamentos criados entre a migração e o deploy. Rodar de
--      novo é inofensivo.
--
-- RUNBOOK DE ROLLBACK (voltar para a branch antiga)
--   1. ANTES de reverter o código: rodar scripts/card-invoices/rollback.sql
--      (desliga o ciclo em todos os cartões e remove as contas a pagar de
--      fatura PENDENTES — o código antigo pagaria essa conta como despesa,
--      contando o gasto 2x).
--   2. Reverter o deploy. As colunas/tabela novas podem ficar: o código
--      antigo não as lê.
--
CREATE TYPE "public"."card_invoice_status" AS ENUM('open', 'closed', 'paid');--> statement-breakpoint
CREATE TABLE "card_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"reference_month" date NOT NULL,
	"period_start" date NOT NULL,
	"closing_date" date NOT NULL,
	"due_date" date NOT NULL,
	"status" "card_invoice_status" DEFAULT 'open' NOT NULL,
	"carried_balance_cents" bigint DEFAULT 0 NOT NULL,
	"closed_total_cents" bigint,
	"closed_at" timestamp with time zone,
	"closed_by_user_id" uuid,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_invoices_wallet_id_id_uq" UNIQUE("wallet_id","id"),
	CONSTRAINT "card_invoices_account_reference_month_uq" UNIQUE("account_id","reference_month"),
	CONSTRAINT "card_invoices_carried_balance_non_positive" CHECK ("card_invoices"."carried_balance_cents" <= 0),
	CONSTRAINT "card_invoices_period_valid" CHECK ("card_invoices"."period_start" < "card_invoices"."closing_date")
);
--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "card_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD COLUMN "card_invoices_started_on" date;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "card_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "card_invoices" ADD CONSTRAINT "card_invoices_wallet_id_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_invoices" ADD CONSTRAINT "card_invoices_closed_by_user_id_users_id_fk" FOREIGN KEY ("closed_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_invoices" ADD CONSTRAINT "card_invoices_account_fk" FOREIGN KEY ("wallet_id","account_id") REFERENCES "public"."financial_accounts"("wallet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "card_invoices_wallet_status_due_idx" ON "card_invoices" USING btree ("wallet_id","status","due_date");--> statement-breakpoint
CREATE INDEX "card_invoices_account_period_idx" ON "card_invoices" USING btree ("account_id","period_start");--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_card_invoice_fk" FOREIGN KEY ("wallet_id","card_invoice_id") REFERENCES "public"."card_invoices"("wallet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_card_invoice_fk" FOREIGN KEY ("wallet_id","card_invoice_id") REFERENCES "public"."card_invoices"("wallet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bills_card_invoice_uq" ON "bills" USING btree ("card_invoice_id") WHERE "bills"."card_invoice_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "transactions_card_invoice_idx" ON "transactions" USING btree ("card_invoice_id");--> statement-breakpoint
-- Chaves que já tinham bills:read/bills:write ganham invoices:read/invoices:write.
UPDATE "api_keys" SET "scopes" = array_append("scopes", 'invoices:read')
WHERE 'bills:read' = ANY("scopes") AND NOT ('invoices:read' = ANY("scopes"));--> statement-breakpoint
UPDATE "api_keys" SET "scopes" = array_append("scopes", 'invoices:write')
WHERE 'bills:write' = ANY("scopes") AND NOT ('invoices:write' = ANY("scopes"));
