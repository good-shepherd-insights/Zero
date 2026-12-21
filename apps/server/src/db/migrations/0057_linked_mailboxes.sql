ALTER TABLE "mail0_hosted_mailbox" ADD COLUMN "payer_id" text;--> statement-breakpoint
ALTER TABLE "mail0_hosted_mailbox" ADD COLUMN "linked_id" text;--> statement-breakpoint
ALTER TABLE "mail0_hosted_mailbox" ADD COLUMN "linked_account" text;--> statement-breakpoint
ALTER TABLE "mail0_hosted_mailbox" ADD CONSTRAINT "mail0_hosted_mailbox_payer_id_mail0_organization_id_fk" FOREIGN KEY ("payer_id") REFERENCES "public"."mail0_organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_hosted_mailbox" ADD CONSTRAINT "mail0_hosted_mailbox_linked_id_unique" UNIQUE("linked_id");