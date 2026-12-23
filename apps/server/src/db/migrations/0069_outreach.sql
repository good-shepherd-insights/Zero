CREATE TABLE "mail0_outreach_opt_out" (
	"organization_id" text NOT NULL,
	"address" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp NOT NULL,
	CONSTRAINT "mail0_outreach_opt_out_organization_id_address_pk" PRIMARY KEY("organization_id","address")
);
--> statement-breakpoint
ALTER TABLE "mail0_connection" ADD COLUMN "mail_type" text;--> statement-breakpoint
ALTER TABLE "mail0_organization" ADD COLUMN "postal_address" text;--> statement-breakpoint
ALTER TABLE "mail0_outreach_opt_out" ADD CONSTRAINT "mail0_outreach_opt_out_organization_id_mail0_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."mail0_organization"("id") ON DELETE cascade ON UPDATE no action;