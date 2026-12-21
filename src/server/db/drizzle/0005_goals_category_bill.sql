-- Redesenho de metas: progresso deixa de seguir o saldo de uma conta e passa a
-- somar os lançamentos de uma categoria dedicada; metas com prazo ganham uma
-- conta a pagar mensal (bill_recurrences). Metas criadas sob o modelo antigo
-- não têm como ser migradas automaticamente (não existia categoria nem
-- conta a pagar associada), por isso são removidas antes do ALTER.
TRUNCATE TABLE "goals";--> statement-breakpoint
ALTER TABLE "goals" DROP CONSTRAINT "goals_account_id_financial_accounts_id_fk";--> statement-breakpoint
ALTER TABLE "goals" DROP COLUMN "account_id";--> statement-breakpoint
ALTER TABLE "goals" ADD COLUMN "category_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "goals" ADD COLUMN "bill_recurrence_id" uuid;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_wallet_id_id_uq" UNIQUE("wallet_id","id");--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_category_fk" FOREIGN KEY ("wallet_id","category_id") REFERENCES "public"."categories"("wallet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_bill_recurrence_fk" FOREIGN KEY ("wallet_id","bill_recurrence_id") REFERENCES "public"."bill_recurrences"("wallet_id","id") ON DELETE no action ON UPDATE no action;
