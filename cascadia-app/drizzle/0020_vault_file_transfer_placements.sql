CREATE TABLE "vault_file_transfer_placements" (
	"file_id" uuid NOT NULL,
	"source_exit_commit_id" uuid NOT NULL,
	"source_branch_id" uuid,
	CONSTRAINT "vault_file_transfer_placements_file_id_source_exit_commit_id_pk" PRIMARY KEY("file_id","source_exit_commit_id")
);
--> statement-breakpoint
ALTER TABLE "vault_file_transfer_placements" ADD CONSTRAINT "vault_file_transfer_placements_file_id_vault_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."vault_files"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_file_transfer_placements" ADD CONSTRAINT "vault_file_transfer_placements_source_exit_commit_id_commits_id_fk" FOREIGN KEY ("source_exit_commit_id") REFERENCES "public"."commits"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_file_transfer_placements" ADD CONSTRAINT "vault_file_transfer_placements_source_branch_id_branches_id_fk" FOREIGN KEY ("source_branch_id") REFERENCES "public"."branches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_vault_transfer_exit_commit" ON "vault_file_transfer_placements" USING btree ("source_exit_commit_id");--> statement-breakpoint
CREATE INDEX "idx_vault_transfer_source_branch" ON "vault_file_transfer_placements" USING btree ("source_branch_id");