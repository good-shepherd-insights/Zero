CREATE TABLE "mail0_send_usage_sender" (
	"pool_id" text NOT NULL,
	"day" text NOT NULL,
	"mailbox_id" text NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "mail0_send_usage_sender_pool_id_day_mailbox_id_pk" PRIMARY KEY("pool_id","day","mailbox_id")
);
