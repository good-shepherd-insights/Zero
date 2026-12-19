ALTER TABLE "mail0_invitation" ADD COLUMN "created_at" timestamp DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "mail0_jwks" ADD COLUMN "expires_at" timestamp;--> statement-breakpoint
ALTER TABLE "mail0_jwks" ADD COLUMN "alg" text;--> statement-breakpoint
ALTER TABLE "mail0_jwks" ADD COLUMN "crv" text;