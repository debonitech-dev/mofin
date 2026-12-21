ALTER TABLE "wallets" ADD COLUMN "created_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "wallet_invitations" ADD COLUMN "role" "user_role" DEFAULT 'member' NOT NULL;