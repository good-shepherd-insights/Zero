CREATE TABLE "mail0_mailbox_memory" (
	"connection_id" text NOT NULL,
	"key" text NOT NULL,
	"fact" text NOT NULL,
	"source" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "mail0_mailbox_memory_connection_id_key_pk" PRIMARY KEY("connection_id","key")
);
--> statement-breakpoint
CREATE TABLE "mail0_org_context" (
	"organization_id" text NOT NULL,
	"kind" text NOT NULL,
	"body" text NOT NULL,
	"updated_by" text,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "mail0_org_context_organization_id_kind_pk" PRIMARY KEY("organization_id","kind")
);
--> statement-breakpoint
ALTER TABLE "mail0_mailbox_memory" ADD CONSTRAINT "mail0_mailbox_memory_connection_id_mail0_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mail0_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_org_context" ADD CONSTRAINT "mail0_org_context_organization_id_mail0_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."mail0_organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_org_context" ADD CONSTRAINT "mail0_org_context_updated_by_mail0_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."mail0_user"("id") ON DELETE set null ON UPDATE no action;