ALTER TABLE "title_status" ALTER COLUMN "review_visibility" SET DEFAULT 'friends';--> statement-breakpoint
-- Friends see every review, old and new (Alex, 2026-12-02, issue 229). Only the label changes: no review text,
-- rating, or updated_at is touched, so the Recent order of every list stays as it is.
UPDATE "title_status" SET "review_visibility" = 'friends' WHERE "review_visibility" = 'private';
