CREATE TABLE "mail0_zitadel_organization" (
	"zitadel_org_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	CONSTRAINT "mail0_zitadel_organization_organization_id_unique" UNIQUE("organization_id")
);
--> statement-breakpoint
ALTER TABLE "mail0_zitadel_organization" ADD CONSTRAINT "mail0_zitadel_organization_organization_id_mail0_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."mail0_organization"("id") ON DELETE cascade ON UPDATE no action;