CREATE TABLE "title_writes" (
	"user_id" text NOT NULL,
	"write_id" text NOT NULL,
	"media_type" text NOT NULL,
	"tmdb_id" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"sort_at" timestamp with time zone,
	"undone_at" timestamp with time zone,
	"restored_at" timestamp with time zone,
	CONSTRAINT "title_writes_pkey" PRIMARY KEY("user_id","write_id"),
	CONSTRAINT "title_writes_media_type_check" CHECK ("title_writes"."media_type" in ('movie', 'tv')),
	CONSTRAINT "title_writes_tmdb_id_check" CHECK ("title_writes"."tmdb_id" > 0),
	CONSTRAINT "title_writes_write_id_check" CHECK ("title_writes"."write_id" ~ '^[A-Za-z0-9_-]{1,64}$'),
	CONSTRAINT "title_writes_restored_after_undone_check" CHECK ("title_writes"."restored_at" is null or "title_writes"."undone_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "deck_sort_events" ADD COLUMN "write_id" text;--> statement-breakpoint
ALTER TABLE "title_status" ADD COLUMN "write_id" text;--> statement-breakpoint
ALTER TABLE "title_status" ADD COLUMN "write_previous" jsonb;--> statement-breakpoint
ALTER TABLE "title_writes" ADD CONSTRAINT "title_writes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;