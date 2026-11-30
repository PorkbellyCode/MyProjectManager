CREATE TABLE "project_ai_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"key_enc" text NOT NULL,
	"key_last4" text NOT NULL,
	"verified_at" timestamp NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "project_ai_keys_project_provider_unique" UNIQUE("project_id","provider")
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "repo_visibility" text DEFAULT 'public' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_ai_keys" ADD CONSTRAINT "project_ai_keys_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_ai_keys" ADD CONSTRAINT "project_ai_keys_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
UPDATE "projects" SET "repo_visibility" = 'private' WHERE "github_token_enc" IS NOT NULL;
