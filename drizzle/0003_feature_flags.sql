CREATE TABLE "feature_flag_grants" (
	"flag" text NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feature_flag_grants_pkey" PRIMARY KEY("flag","user_id")
);
--> statement-breakpoint
CREATE TABLE "feature_flag_releases" (
	"flag" text PRIMARY KEY NOT NULL,
	"released_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "feature_flag_grants" ADD CONSTRAINT "feature_flag_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feature_flag_grants_user_id_idx" ON "feature_flag_grants" USING btree ("user_id");