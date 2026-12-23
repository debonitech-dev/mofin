CREATE TYPE "public"."budget_allocation_kind" AS ENUM('assign', 'move', 'auto_fill', 'reversal');--> statement-breakpoint
CREATE TYPE "public"."budget_mode" AS ENUM('classic', 'zero_based');--> statement-breakpoint
CREATE TABLE "budget_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet_id" uuid NOT NULL,
	"month" date NOT NULL,
	"category_id" uuid NOT NULL,
	"amount_cents" bigint NOT NULL,
	"kind" "budget_allocation_kind" NOT NULL,
	"group_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"api_key_id" uuid,
	"external_id" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_allocations_amount_nonzero" CHECK ("budget_allocations"."amount_cents" <> 0),
	CONSTRAINT "budget_allocations_month_first_day" CHECK (extract(day from "budget_allocations"."month") = 1)
);
--> statement-breakpoint
ALTER TABLE "wallets" ADD COLUMN "budget_mode" "budget_mode" DEFAULT 'classic' NOT NULL;--> statement-breakpoint
ALTER TABLE "wallets" ADD COLUMN "zbb_start_month" date;--> statement-breakpoint
ALTER TABLE "budget_allocations" ADD CONSTRAINT "budget_allocations_wallet_id_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_allocations" ADD CONSTRAINT "budget_allocations_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_allocations" ADD CONSTRAINT "budget_allocations_category_fk" FOREIGN KEY ("wallet_id","category_id") REFERENCES "public"."categories"("wallet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_allocations" ADD CONSTRAINT "budget_allocations_api_key_fk" FOREIGN KEY ("wallet_id","api_key_id") REFERENCES "public"."api_keys"("wallet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "budget_allocations_wallet_external_id_uq" ON "budget_allocations" USING btree ("wallet_id","external_id") WHERE "budget_allocations"."external_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "budget_allocations_wallet_month_idx" ON "budget_allocations" USING btree ("wallet_id","month");--> statement-breakpoint
CREATE INDEX "budget_allocations_wallet_group_idx" ON "budget_allocations" USING btree ("wallet_id","group_id");--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_zbb_start_month_first_day" CHECK ("wallets"."zbb_start_month" IS NULL OR extract(day from "wallets"."zbb_start_month") = 1);--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_zbb_start_month_required" CHECK ("wallets"."budget_mode" <> 'zero_based' OR "wallets"."zbb_start_month" IS NOT NULL);