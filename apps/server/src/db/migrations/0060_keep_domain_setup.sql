ALTER TABLE "mail0_cloudflare_mail_domain" DROP CONSTRAINT "mail0_cloudflare_mail_domain_user_id_mail0_user_id_fk";
--> statement-breakpoint
ALTER TABLE "mail0_cloudflare_mail_domain" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mail0_cloudflare_mail_domain" ADD CONSTRAINT "mail0_cloudflare_mail_domain_user_id_mail0_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."mail0_user"("id") ON DELETE set null ON UPDATE no action;