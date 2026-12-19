ALTER TABLE "mail0_cloudflare_mailbox" RENAME TO "mail0_hosted_mailbox";--> statement-breakpoint
ALTER TABLE "mail0_hosted_mailbox" RENAME CONSTRAINT "mail0_cloudflare_mailbox_connection_id_unique" TO "mail0_hosted_mailbox_connection_id_unique";--> statement-breakpoint
ALTER TABLE "mail0_hosted_mailbox" RENAME CONSTRAINT "mail0_cloudflare_mailbox_connection_id_mail0_connection_id_fk" TO "mail0_hosted_mailbox_connection_id_mail0_connection_id_fk";--> statement-breakpoint
ALTER INDEX "cloudflare_mailbox_domain_idx" RENAME TO "hosted_mailbox_domain_idx";--> statement-breakpoint
ALTER TABLE "mail0_cloudflare_delivery_event" RENAME TO "mail0_hosted_delivery_event";
--> statement-breakpoint
ALTER TABLE "mail0_hosted_mailbox" RENAME CONSTRAINT "mail0_cloudflare_mailbox_pkey" TO "mail0_hosted_mailbox_pkey";--> statement-breakpoint
ALTER TABLE "mail0_hosted_delivery_event" RENAME CONSTRAINT "mail0_cloudflare_delivery_event_pkey" TO "mail0_hosted_delivery_event_pkey";
