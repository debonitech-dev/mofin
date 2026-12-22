ALTER TABLE "import_batches" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "import_rows" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "import_batches" CASCADE;--> statement-breakpoint
DROP TABLE "import_rows" CASCADE;--> statement-breakpoint
DROP INDEX "transactions_account_fitid_uq";--> statement-breakpoint
DROP INDEX "transactions_account_fingerprint_uq";--> statement-breakpoint
ALTER TABLE "financial_accounts" DROP COLUMN "csv_import_presets";--> statement-breakpoint
ALTER TABLE "transactions" DROP COLUMN "fitid";--> statement-breakpoint
ALTER TABLE "transactions" DROP COLUMN "import_fingerprint";--> statement-breakpoint
ALTER TABLE "transactions" DROP COLUMN "import_batch_id";--> statement-breakpoint
ALTER TABLE "transactions" DROP COLUMN "reconciled_at";--> statement-breakpoint
DROP TYPE "public"."import_decision";--> statement-breakpoint
DROP TYPE "public"."import_format";--> statement-breakpoint
DROP TYPE "public"."import_status";