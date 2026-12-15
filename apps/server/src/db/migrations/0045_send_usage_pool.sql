CREATE TABLE "mail0_send_usage" (
	"pool_id" text NOT NULL,
	"day" text NOT NULL,
	"sent" integer NOT NULL,
	CONSTRAINT "mail0_send_usage_pool_id_day_pk" PRIMARY KEY("pool_id","day")
);
--> statement-breakpoint
ALTER TABLE "mail0_cloudflare_mailbox" DROP COLUMN "daily_send_limit";--> statement-breakpoint
ALTER TABLE "mail0_cloudflare_mailbox" DROP COLUMN "monthly_send_limit";