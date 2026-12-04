CREATE TABLE "title_facts" (
	"media_type" text NOT NULL,
	"tmdb_id" integer NOT NULL,
	"genres" integer[] NOT NULL,
	"directors" integer[] NOT NULL,
	"cast_ids" integer[] NOT NULL,
	"writers" integer[] NOT NULL,
	"keywords" integer[] NOT NULL,
	"language" text,
	"countries" text[] NOT NULL,
	"networks" integer[] NOT NULL,
	"companies" integer[] NOT NULL,
	"collection_id" integer,
	"imdb_id" text,
	"fetched_at" timestamp with time zone NOT NULL,
	CONSTRAINT "title_facts_pkey" PRIMARY KEY("media_type","tmdb_id"),
	CONSTRAINT "title_facts_media_type_check" CHECK ("title_facts"."media_type" in ('movie', 'tv')),
	CONSTRAINT "title_facts_tmdb_id_check" CHECK ("title_facts"."tmdb_id" > 0)
);
--> statement-breakpoint
CREATE INDEX "title_facts_fetched_at_idx" ON "title_facts" USING btree ("fetched_at");