CREATE TABLE "cad_part_embodiments" (
	"version_id" uuid NOT NULL,
	"part_id" uuid NOT NULL,
	"embodiment_index" integer NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cad_part_embodiments_version_id_part_id_pk" PRIMARY KEY("version_id","part_id")
);
--> statement-breakpoint
ALTER TABLE "vault_files" ADD COLUMN "document_root_id" uuid;--> statement-breakpoint
ALTER TABLE "cad_part_embodiments" ADD CONSTRAINT "cad_part_embodiments_version_id_vault_files_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."vault_files"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cad_part_embodiments" ADD CONSTRAINT "cad_part_embodiments_part_id_items_id_fk" FOREIGN KEY ("part_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cad_part_embodiments" ADD CONSTRAINT "cad_part_embodiments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_cad_embodiment_part" ON "cad_part_embodiments" USING btree ("part_id");--> statement-breakpoint
CREATE INDEX "idx_vault_document_root" ON "vault_files" USING btree ("document_root_id");
--> statement-breakpoint
-- Only an explicit successor event proves that legacy Vault rows belong together.
WITH RECURSIVE edges AS (
  SELECT DISTINCT prev.id AS parent, next.id AS child
  FROM domain_events e
  JOIN vault_files prev ON prev.id::text = e.payload->>'previousFileId'
  JOIN vault_files next ON next.id::text = e.payload->>'fileId'
  WHERE e.type = 'file.checked_in' AND prev.item_id = next.item_id
    AND next.file_version = prev.file_version + 1
), proven AS (
  SELECT min(parent::text)::uuid AS parent, child FROM edges GROUP BY child HAVING count(*) = 1
), lineage AS (
  SELECT parent AS root, child FROM proven p
  WHERE NOT EXISTS (SELECT 1 FROM proven ancestor WHERE ancestor.child = p.parent)
  UNION ALL
  SELECT l.root, p.child FROM lineage l JOIN proven p ON p.parent = l.child
)
UPDATE vault_files v SET document_root_id = l.root FROM lineage l WHERE v.id = l.child;