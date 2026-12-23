ALTER TABLE "mail0_invitation" DROP CONSTRAINT "mail0_invitation_inviter_id_mail0_user_id_fk";
--> statement-breakpoint
ALTER TABLE "mail0_invitation" ALTER COLUMN "inviter_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mail0_invitation" ADD CONSTRAINT "mail0_invitation_inviter_id_mail0_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."mail0_user"("id") ON DELETE set null ON UPDATE no action;