CREATE TABLE "profile_photos" (
	"user_id" text PRIMARY KEY NOT NULL,
	"photo_id" text,
	"pathname" text,
	"uploads_window_started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"uploads_in_window" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_photos_photo_check" CHECK (("profile_photos"."photo_id" is null) = ("profile_photos"."pathname" is null)),
	CONSTRAINT "profile_photos_photo_id_check" CHECK ("profile_photos"."photo_id" is null or "profile_photos"."photo_id" ~ '^[0-9a-f]{32}$'),
	CONSTRAINT "profile_photos_uploads_check" CHECK ("profile_photos"."uploads_in_window" >= 0)
);
--> statement-breakpoint
ALTER TABLE "profile_photos" ADD CONSTRAINT "profile_photos_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "profile_photos_photo_id_idx" ON "profile_photos" USING btree ("photo_id");