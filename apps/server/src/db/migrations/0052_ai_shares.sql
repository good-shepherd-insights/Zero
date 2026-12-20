CREATE TABLE "mail0_mailbox_grant" (
	"connection_id" text NOT NULL,
	"reads_connection_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "mail0_mailbox_grant_connection_id_reads_connection_id_pk" PRIMARY KEY("connection_id","reads_connection_id")
);
--> statement-breakpoint
CREATE TABLE "mail0_org_share" (
	"organization_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"kind" text NOT NULL,
	"ref" text NOT NULL,
	"shared_by" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "mail0_org_share_connection_id_kind_ref_pk" PRIMARY KEY("connection_id","kind","ref")
);
--> statement-breakpoint
ALTER TABLE "mail0_mailbox_grant" ADD CONSTRAINT "mail0_mailbox_grant_connection_id_mail0_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mail0_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_mailbox_grant" ADD CONSTRAINT "mail0_mailbox_grant_reads_connection_id_mail0_connection_id_fk" FOREIGN KEY ("reads_connection_id") REFERENCES "public"."mail0_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_org_share" ADD CONSTRAINT "mail0_org_share_organization_id_mail0_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."mail0_organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_org_share" ADD CONSTRAINT "mail0_org_share_connection_id_mail0_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mail0_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_org_share" ADD CONSTRAINT "mail0_org_share_shared_by_mail0_user_id_fk" FOREIGN KEY ("shared_by") REFERENCES "public"."mail0_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "org_share_organization_id_idx" ON "mail0_org_share" USING btree ("organization_id");