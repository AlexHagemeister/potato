CREATE TABLE "friend_profiles" (
	"user_id" text PRIMARY KEY NOT NULL,
	"display_name" text,
	"findable_by_name" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "friend_profiles_display_name_check" CHECK ("friend_profiles"."display_name" is null or (char_length("friend_profiles"."display_name") between 1 and 40 and "friend_profiles"."display_name" = btrim("friend_profiles"."display_name")))
);
--> statement-breakpoint
CREATE TABLE "friendships" (
	"user_low" text NOT NULL,
	"user_high" text NOT NULL,
	"requested_by" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "friendships_pkey" PRIMARY KEY("user_low","user_high"),
	CONSTRAINT "friendships_order_check" CHECK ("friendships"."user_low" collate "C" < "friendships"."user_high" collate "C"),
	CONSTRAINT "friendships_requested_by_check" CHECK ("friendships"."requested_by" in ("friendships"."user_low", "friendships"."user_high")),
	CONSTRAINT "friendships_status_check" CHECK ("friendships"."status" in ('pending', 'declined', 'friends'))
);
--> statement-breakpoint
ALTER TABLE "friend_profiles" ADD CONSTRAINT "friend_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_user_low_users_id_fk" FOREIGN KEY ("user_low") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_user_high_users_id_fk" FOREIGN KEY ("user_high") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "friendships_user_high_idx" ON "friendships" USING btree ("user_high");