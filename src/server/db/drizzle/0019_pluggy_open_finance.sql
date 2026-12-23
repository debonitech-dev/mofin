CREATE TYPE "public"."account_provider" AS ENUM('manual', 'pluggy');--> statement-breakpoint
CREATE TYPE "public"."account_sync_status" AS ENUM('ok', 'error', 'login_required');--> statement-breakpoint
CREATE TYPE "public"."pluggy_connection_status" AS ENUM('active', 'login_required', 'error', 'disconnected');--> statement-breakpoint
ALTER TYPE "public"."transaction_source" ADD VALUE 'pluggy';--> statement-breakpoint
CREATE TABLE "pluggy_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"item_id" text NOT NULL,
	"institution_name" text,
	"status" "pluggy_connection_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pluggy_connections_wallet_id_id_uq" UNIQUE("wallet_id","id"),
	CONSTRAINT "pluggy_connections_wallet_item_uq" UNIQUE("wallet_id","item_id")
);
--> statement-breakpoint
CREATE TABLE "pluggy_credentials" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"client_id_enc" text NOT NULL,
	"client_secret_enc" text NOT NULL,
	"key_version" smallint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD COLUMN "provider" "account_provider" DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD COLUMN "pluggy_item_id" text;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD COLUMN "pluggy_account_id" text;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD COLUMN "pluggy_sync_started_on" date;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD COLUMN "bank_balance_cents" bigint;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD COLUMN "bank_balance_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD COLUMN "last_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD COLUMN "sync_claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD COLUMN "sync_status" "account_sync_status";--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD COLUMN "sync_error" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "possible_duplicate_of_id" uuid;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "transfer_pair_candidate_id" uuid;--> statement-breakpoint
ALTER TABLE "pluggy_connections" ADD CONSTRAINT "pluggy_connections_wallet_id_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pluggy_connections" ADD CONSTRAINT "pluggy_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pluggy_credentials" ADD CONSTRAINT "pluggy_credentials_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pluggy_connections_user_status_idx" ON "pluggy_connections" USING btree ("user_id","status");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_possible_duplicate_fk" FOREIGN KEY ("wallet_id","possible_duplicate_of_id") REFERENCES "public"."transactions"("wallet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_transfer_pair_candidate_fk" FOREIGN KEY ("wallet_id","transfer_pair_candidate_id") REFERENCES "public"."transactions"("wallet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "financial_accounts_wallet_pluggy_account_uq" ON "financial_accounts" USING btree ("wallet_id","pluggy_account_id") WHERE "financial_accounts"."pluggy_account_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "financial_accounts_wallet_pluggy_item_idx" ON "financial_accounts" USING btree ("wallet_id","pluggy_item_id") WHERE "financial_accounts"."pluggy_item_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "financial_accounts" ADD CONSTRAINT "financial_accounts_pluggy_not_default" CHECK ("financial_accounts"."provider" <> 'pluggy' OR "financial_accounts"."is_default" = false);