ALTER TABLE "mail0_assistant_action" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mail0_assistant_conversation" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mail0_assistant_identity" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mail0_assistant_link" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "mail0_assistant_action" CASCADE;--> statement-breakpoint
DROP TABLE "mail0_assistant_conversation" CASCADE;--> statement-breakpoint
DROP TABLE "mail0_assistant_identity" CASCADE;--> statement-breakpoint
DROP TABLE "mail0_assistant_link" CASCADE;--> statement-breakpoint
ALTER TABLE "mail0_summary" DROP CONSTRAINT "mail0_summary_pkey";--> statement-breakpoint
ALTER TABLE "mail0_summary" ADD CONSTRAINT "mail0_summary_connection_id_message_id_pk" PRIMARY KEY("connection_id","message_id");