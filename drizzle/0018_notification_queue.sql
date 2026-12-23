CREATE TABLE "notification_queue" (
	"user_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"event" text NOT NULL,
	"media_type" text NOT NULL,
	"tmdb_id" integer NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "notification_queue_pkey" PRIMARY KEY("user_id","actor_id","event","media_type","tmdb_id"),
	CONSTRAINT "notification_queue_event_check" CHECK ("notification_queue"."event" in ('added', 'rated')),
	CONSTRAINT "notification_queue_media_type_check" CHECK ("notification_queue"."media_type" in ('movie', 'tv')),
	CONSTRAINT "notification_queue_tmdb_id_check" CHECK ("notification_queue"."tmdb_id" > 0)
);
--> statement-breakpoint
ALTER TABLE "notification_queue" ADD CONSTRAINT "notification_queue_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_queue" ADD CONSTRAINT "notification_queue_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_queue_actor_waiting_idx" ON "notification_queue" USING btree ("actor_id") WHERE "notification_queue"."sent_at" is null;