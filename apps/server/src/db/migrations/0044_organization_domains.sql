CREATE TABLE "mail0_organization_domain" (
	"domain" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"mail_provider" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mail0_organization_domain" ADD CONSTRAINT "mail0_organization_domain_organization_id_mail0_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."mail0_organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "organization_domain_organization_id_idx" ON "mail0_organization_domain" USING btree ("organization_id");--> statement-breakpoint
-- One-off backfill: each business so far was keyed by its one domain (its slug), with its provider in metadata.
INSERT INTO "mail0_organization_domain" ("domain", "organization_id", "mail_provider")
-- A pattern, not a JSON cast, so a hand-edited metadata value can't stop the migration.
SELECT lower(o."slug"), o."id", coalesce(substring(o."metadata" from '"mailProvider"\s*:\s*"([^"]+)"'), 'cloudflare')
FROM "mail0_organization" o
ON CONFLICT DO NOTHING;
