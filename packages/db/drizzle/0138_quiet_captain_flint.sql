ALTER TABLE "custom_automations" ADD COLUMN "webhook_correlation_key" text;--> statement-breakpoint
ALTER TABLE "fast_agent_conversations" ADD COLUMN "webhook_stopped_at" timestamp;--> statement-breakpoint
ALTER TABLE "fast_agent_conversations" ADD COLUMN "logical_identity" text;--> statement-breakpoint
CREATE UNIQUE INDEX "fast_agent_conversations_logical_identity_unique" ON "fast_agent_conversations" USING btree ("logical_identity");