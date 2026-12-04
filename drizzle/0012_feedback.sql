CREATE TABLE "feedback" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"user_id" text NOT NULL,
	"text" text NOT NULL,
	"screen" text,
	"version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_text_check" CHECK (char_length("feedback"."text") between 1 and 2000),
	CONSTRAINT "feedback_screen_check" CHECK ("feedback"."screen" is null or (char_length("feedback"."screen") <= 200 and left("feedback"."screen", 1) = '/')),
	CONSTRAINT "feedback_version_check" CHECK ("feedback"."version" is null or char_length("feedback"."version") <= 64)
);
--> statement-breakpoint
CREATE TABLE "feedback_quota" (
	"user_id" text PRIMARY KEY NOT NULL,
	"window_started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_in_window" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "feedback_quota_sent_check" CHECK ("feedback_quota"."sent_in_window" >= 0)
);
--> statement-breakpoint
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_quota" ADD CONSTRAINT "feedback_quota_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feedback_created_at_idx" ON "feedback" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "feedback_user_id_idx" ON "feedback" USING btree ("user_id");