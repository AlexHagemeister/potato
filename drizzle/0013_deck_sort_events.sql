CREATE TABLE "deck_sort_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "deck_sort_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" text NOT NULL,
	"media_type" text NOT NULL,
	"tmdb_id" integer NOT NULL,
	"mode" text NOT NULL,
	"source" text NOT NULL,
	"status" text NOT NULL,
	"rating" numeric(3, 1),
	"sorted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "deck_sort_events_media_type_check" CHECK ("deck_sort_events"."media_type" in ('movie', 'tv')),
	CONSTRAINT "deck_sort_events_tmdb_id_check" CHECK ("deck_sort_events"."tmdb_id" > 0),
	CONSTRAINT "deck_sort_events_mode_check" CHECK ("deck_sort_events"."mode" in ('blend', 'popular', 'deep_cuts', 'top_rated', 'for_you')),
	CONSTRAINT "deck_sort_events_source_check" CHECK ("deck_sort_events"."source" in ('popular', 'deep_cuts', 'top_rated', 'for_you')),
	CONSTRAINT "deck_sort_events_source_of_mode_check" CHECK ("deck_sort_events"."mode" = 'blend' or "deck_sort_events"."source" = "deck_sort_events"."mode"),
	CONSTRAINT "deck_sort_events_status_check" CHECK ("deck_sort_events"."status" in ('watchlist', 'passed', 'seen', 'skipped')),
	CONSTRAINT "deck_sort_events_rating_iff_seen_check" CHECK (("deck_sort_events"."status" = 'seen') = ("deck_sort_events"."rating" is not null))
);
--> statement-breakpoint
ALTER TABLE "deck_sort_events" ADD CONSTRAINT "deck_sort_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deck_sort_events_user_title_idx" ON "deck_sort_events" USING btree ("user_id","media_type","tmdb_id","sorted_at");