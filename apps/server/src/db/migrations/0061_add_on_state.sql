CREATE TABLE "mail0_add_on_state" (
	"organization_id" text NOT NULL,
	"plan_id" text NOT NULL,
	"unused_at" timestamp,
	"linking_until" timestamp,
	"notified_at" timestamp,
	CONSTRAINT "mail0_add_on_state_organization_id_plan_id_pk" PRIMARY KEY("organization_id","plan_id")
);
--> statement-breakpoint
ALTER TABLE "mail0_add_on_state" ADD CONSTRAINT "mail0_add_on_state_organization_id_mail0_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."mail0_organization"("id") ON DELETE cascade ON UPDATE no action;