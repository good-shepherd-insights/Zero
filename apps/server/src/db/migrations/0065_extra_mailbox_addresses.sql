CREATE TABLE "mail0_hosted_address" (
	"address" text PRIMARY KEY NOT NULL,
	"connection_id" text,
	"name" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp NOT NULL,
	"deleted_at" timestamp
);
--> statement-breakpoint
ALTER TABLE "mail0_hosted_address" ADD CONSTRAINT "mail0_hosted_address_connection_id_mail0_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mail0_connection"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hosted_address_connection_id_idx" ON "mail0_hosted_address" USING btree ("connection_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hosted_address_default_idx" ON "mail0_hosted_address" USING btree ("connection_id") WHERE "mail0_hosted_address"."is_default";