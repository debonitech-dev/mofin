CREATE TYPE "public"."debt_amortization_mode" AS ENUM('reduce_term', 'reduce_installment');--> statement-breakpoint
CREATE TYPE "public"."debt_status" AS ENUM('active', 'paid_off');--> statement-breakpoint
CREATE TABLE "debts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet_id" uuid NOT NULL,
	"name" text NOT NULL,
	"total_amount_cents" integer NOT NULL,
	"monthly_amount_cents" integer NOT NULL,
	"boost_months" integer[],
	"boost_amount_cents" integer,
	"due_day" integer NOT NULL,
	"amortization_mode" "debt_amortization_mode" DEFAULT 'reduce_term' NOT NULL,
	"status" "debt_status" DEFAULT 'active' NOT NULL,
	"category_id" uuid NOT NULL,
	"account_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "debts_wallet_id_id_uq" UNIQUE("wallet_id","id"),
	CONSTRAINT "debts_total_amount_positive" CHECK ("debts"."total_amount_cents" > 0),
	CONSTRAINT "debts_monthly_amount_positive" CHECK ("debts"."monthly_amount_cents" > 0),
	CONSTRAINT "debts_due_day_range" CHECK ("debts"."due_day" between 1 and 31),
	CONSTRAINT "debts_boost_amount_required" CHECK ("debts"."boost_months" is null or cardinality("debts"."boost_months") = 0 or "debts"."boost_amount_cents" > 0)
);
--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "debt_id" uuid;--> statement-breakpoint
ALTER TABLE "debts" ADD CONSTRAINT "debts_wallet_id_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debts" ADD CONSTRAINT "debts_category_fk" FOREIGN KEY ("wallet_id","category_id") REFERENCES "public"."categories"("wallet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debts" ADD CONSTRAINT "debts_account_fk" FOREIGN KEY ("wallet_id","account_id") REFERENCES "public"."financial_accounts"("wallet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_debt_fk" FOREIGN KEY ("wallet_id","debt_id") REFERENCES "public"."debts"("wallet_id","id") ON DELETE no action ON UPDATE no action;