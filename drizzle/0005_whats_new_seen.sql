CREATE TABLE "whats_new_seen" (
	"user_id" text NOT NULL,
	"note_id" text NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whats_new_seen_pkey" PRIMARY KEY("user_id","note_id")
);
--> statement-breakpoint
ALTER TABLE "whats_new_seen" ADD CONSTRAINT "whats_new_seen_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;