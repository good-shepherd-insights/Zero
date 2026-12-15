CREATE TABLE "mail0_handover" (
	"connection_id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"removed_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mail0_handover" ADD CONSTRAINT "mail0_handover_connection_id_mail0_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mail0_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_handover" ADD CONSTRAINT "mail0_handover_organization_id_mail0_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."mail0_organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_handover" ADD CONSTRAINT "mail0_handover_removed_user_id_mail0_user_id_fk" FOREIGN KEY ("removed_user_id") REFERENCES "public"."mail0_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "handover_organization_id_idx" ON "mail0_handover" USING btree ("organization_id");