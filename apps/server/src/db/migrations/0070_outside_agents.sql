CREATE TABLE "mail0_agent_call" (
	"id" text PRIMARY KEY NOT NULL,
	"grant_id" text NOT NULL,
	"action" text NOT NULL,
	"outcome" text NOT NULL,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mail0_agent_grant" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"publisher" text,
	"permissions" jsonb NOT NULL,
	"created_at" timestamp NOT NULL,
	"expires_at" timestamp NOT NULL,
	"ended_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "mail0_agent_grant_mailbox" (
	"grant_id" text NOT NULL,
	"connection_id" text NOT NULL,
	CONSTRAINT "mail0_agent_grant_mailbox_grant_id_connection_id_pk" PRIMARY KEY("grant_id","connection_id")
);
--> statement-breakpoint
ALTER TABLE "mail0_agent_call" ADD CONSTRAINT "mail0_agent_call_grant_id_mail0_agent_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."mail0_agent_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_agent_grant" ADD CONSTRAINT "mail0_agent_grant_user_id_mail0_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."mail0_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_agent_grant_mailbox" ADD CONSTRAINT "mail0_agent_grant_mailbox_grant_id_mail0_agent_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."mail0_agent_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mail0_agent_grant_mailbox" ADD CONSTRAINT "mail0_agent_grant_mailbox_connection_id_mail0_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."mail0_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_call_grant_id_created_at_idx" ON "mail0_agent_call" USING btree ("grant_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_call_created_at_idx" ON "mail0_agent_call" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "agent_grant_user_id_idx" ON "mail0_agent_grant" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "agent_grant_mailbox_connection_id_idx" ON "mail0_agent_grant_mailbox" USING btree ("connection_id");