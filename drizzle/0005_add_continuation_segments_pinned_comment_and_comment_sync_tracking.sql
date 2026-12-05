ALTER TABLE saved_posts ADD COLUMN continuation_segments TEXT NOT NULL DEFAULT '[]';
--> statement-breakpoint
ALTER TABLE saved_posts ADD COLUMN pinned_comment TEXT;
--> statement-breakpoint
ALTER TABLE saved_posts ADD COLUMN comments_fetched_at INTEGER;
