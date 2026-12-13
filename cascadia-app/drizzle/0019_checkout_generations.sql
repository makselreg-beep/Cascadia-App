CREATE SEQUENCE "public"."checkout_generation_sequence" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "checkout_release_receipts" (
	"generation" bigint PRIMARY KEY NOT NULL,
	"resource_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"operation" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "branch_items" ADD COLUMN "checkout_generation" bigint;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "lock_generation" bigint;--> statement-breakpoint
ALTER TABLE "vault_files" ADD COLUMN "checkout_generation" bigint;--> statement-breakpoint
ALTER TABLE "vault_files" ADD COLUMN "checkout_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cad_checkin_sessions" ADD COLUMN "root_checkout_generation" bigint;--> statement-breakpoint
ALTER TABLE "cad_checkin_sessions" ADD COLUMN "attempt_generation" bigint;--> statement-breakpoint
UPDATE "branch_items" SET "checkout_generation" = nextval('checkout_generation_sequence')
WHERE "checked_out_by" IS NOT NULL;--> statement-breakpoint
UPDATE "vault_files" SET "checkout_generation" = nextval('checkout_generation_sequence')
WHERE "is_checked_out" AND "checked_out_by" IS NOT NULL;--> statement-breakpoint
UPDATE "items" SET "lock_generation" = nextval('checkout_generation_sequence')
WHERE "locked_by" IS NOT NULL;
