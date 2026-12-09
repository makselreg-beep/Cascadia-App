CREATE TABLE "cad_checkin_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "checkout_id" uuid NOT NULL,
  "branch_id" uuid NOT NULL,
  "root_item_id" uuid NOT NULL,
  "root_item_master_id" uuid NOT NULL,
  "base_commit_id" uuid,
  "created_by" uuid NOT NULL,
  "status" varchar(20) DEFAULT 'prepared' NOT NULL,
  "manifest" jsonb NOT NULL,
  "file_plan" jsonb NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "finalized_at" timestamp with time zone,
  "final_commit_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cad_checkin_sessions" ADD CONSTRAINT "cad_checkin_sessions_checkout_id_branch_items_id_fk" FOREIGN KEY ("checkout_id") REFERENCES "public"."branch_items"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cad_checkin_sessions" ADD CONSTRAINT "cad_checkin_sessions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cad_checkin_sessions" ADD CONSTRAINT "cad_checkin_sessions_root_item_id_items_id_fk" FOREIGN KEY ("root_item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "cad_checkin_sessions" ADD CONSTRAINT "cad_checkin_sessions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "idx_cad_checkin_sessions_checkout" ON "cad_checkin_sessions" USING btree ("checkout_id");
--> statement-breakpoint
CREATE INDEX "idx_cad_checkin_sessions_branch" ON "cad_checkin_sessions" USING btree ("branch_id");
--> statement-breakpoint
CREATE INDEX "idx_cad_checkin_sessions_creator" ON "cad_checkin_sessions" USING btree ("created_by");
--> statement-breakpoint
CREATE INDEX "idx_cad_checkin_sessions_expiry" ON "cad_checkin_sessions" USING btree ("expires_at");
--> statement-breakpoint
CREATE TABLE "cad_checkin_uploads" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "session_id" uuid NOT NULL,
  "client_file_id" varchar(160) NOT NULL,
  "storage_path" text NOT NULL,
  "file_size" bigint NOT NULL,
  "file_hash" varchar(64) NOT NULL,
  "applied_file_id" uuid,
  "applied_at" timestamp with time zone,
  "uploaded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cad_checkin_uploads" ADD CONSTRAINT "cad_checkin_uploads_session_id_cad_checkin_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."cad_checkin_sessions"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cad_checkin_upload_session_file" ON "cad_checkin_uploads" USING btree ("session_id","client_file_id");
--> statement-breakpoint
CREATE INDEX "idx_cad_checkin_uploads_session" ON "cad_checkin_uploads" USING btree ("session_id");
