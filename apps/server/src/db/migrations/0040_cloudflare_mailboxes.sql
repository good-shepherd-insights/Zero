CREATE TABLE "mail0_cloudflare_mail_domain" (
	"domain" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"details" jsonb,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mail0_cloudflare_mailbox" (
	"address" text PRIMARY KEY NOT NULL,
	"connection_id" text NOT NULL,
	"domain" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"daily_send_limit" integer NOT NULL,
	"delivery_problems" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp NOT NULL,
	"updated_at" timestamp NOT NULL,
	CONSTRAINT "mail0_cloudflare_mailbox_connection_id_unique" UNIQUE("connection_id")
);
--> statement-breakpoint
ALTER TABLE "mail0_cloudflare_mail_domain" ADD CONSTRAINT "mail0_cloudflare_mail_domain_user_id_mail0_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."mail0_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_cloudflare_mailbox" ADD CONSTRAINT "mail0_cloudflare_mailbox_connection_id_mail0_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mail0_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cloudflare_mailbox_domain_idx" ON "mail0_cloudflare_mailbox" USING btree ("domain");