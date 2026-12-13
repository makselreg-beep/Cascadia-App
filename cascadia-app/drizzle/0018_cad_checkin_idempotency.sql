ALTER TABLE "cad_checkin_sessions" ADD COLUMN "final_commit_id" uuid;
--> statement-breakpoint
ALTER TABLE "cad_checkin_uploads" ADD COLUMN "applied_file_id" uuid;
--> statement-breakpoint
ALTER TABLE "cad_checkin_uploads" ADD COLUMN "applied_at" timestamp with time zone;
