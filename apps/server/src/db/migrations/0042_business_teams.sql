CREATE TABLE "mail0_invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"status" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"inviter_id" text NOT NULL,
	"send_to" text,
	"name" text
);
--> statement-breakpoint
CREATE TABLE "mail0_member" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "mail0_member_organization_id_user_id_unique" UNIQUE("organization_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "mail0_organization" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"metadata" text,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "mail0_organization_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "mail0_session" ADD COLUMN "active_organization_id" text;--> statement-breakpoint
ALTER TABLE "mail0_invitation" ADD CONSTRAINT "mail0_invitation_organization_id_mail0_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."mail0_organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_invitation" ADD CONSTRAINT "mail0_invitation_inviter_id_mail0_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."mail0_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_member" ADD CONSTRAINT "mail0_member_organization_id_mail0_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."mail0_organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_member" ADD CONSTRAINT "mail0_member_user_id_mail0_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."mail0_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invitation_organization_id_idx" ON "mail0_invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "member_user_id_idx" ON "mail0_member" USING btree ("user_id");--> statement-breakpoint
-- One-off backfill: every domain already live becomes its business's organization, with its owner
-- as owner. New domains get theirs from the provider that hosts them (createBusiness), not from here.
INSERT INTO "mail0_organization" ("id", "name", "slug", "metadata", "created_at")
SELECT gen_random_uuid()::text, d."domain", d."domain",
  json_build_object('mailProvider', coalesce((
    SELECT c."provider_id" FROM "mail0_cloudflare_mailbox" b
    JOIN "mail0_connection" c ON c."id" = b."connection_id"
    WHERE b."domain" = d."domain" LIMIT 1), 'cloudflare'))::text,
  now()
FROM "mail0_cloudflare_mail_domain" d WHERE d."state" = 'live'
ON CONFLICT ("slug") DO NOTHING;--> statement-breakpoint
INSERT INTO "mail0_member" ("id", "organization_id", "user_id", "role", "created_at")
SELECT gen_random_uuid()::text, o."id", d."user_id", 'owner', now()
FROM "mail0_cloudflare_mail_domain" d JOIN "mail0_organization" o ON o."slug" = d."domain"
WHERE d."state" = 'live'
ON CONFLICT DO NOTHING;
