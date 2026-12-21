CREATE TABLE "bill_recurrences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet_id" uuid NOT NULL,
	"frequency" "recurring_frequency" NOT NULL,
	"occurrences" smallint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_recurrences_wallet_id_id_uq" UNIQUE("wallet_id","id"),
	CONSTRAINT "bill_recurrences_occurrences_positive" CHECK ("bill_recurrences"."occurrences" is null or "bill_recurrences"."occurrences" > 0)
);
--> statement-breakpoint
ALTER TABLE "bills" ADD COLUMN "recurrence_id" uuid;--> statement-breakpoint
ALTER TABLE "bill_recurrences" ADD CONSTRAINT "bill_recurrences_wallet_id_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bills" ADD CONSTRAINT "bills_recurrence_fk" FOREIGN KEY ("wallet_id","recurrence_id") REFERENCES "public"."bill_recurrences"("wallet_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bills_recurrence_due_idx" ON "bills" USING btree ("recurrence_id","due_date");