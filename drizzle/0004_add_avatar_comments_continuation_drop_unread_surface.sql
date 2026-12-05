ALTER TABLE saved_posts ADD COLUMN author_avatar_blob_key TEXT;
--> statement-breakpoint
ALTER TABLE saved_posts ADD COLUMN author_avatar_url TEXT;
--> statement-breakpoint
ALTER TABLE saved_posts ADD COLUMN continuation TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE saved_posts ADD COLUMN top_comments TEXT NOT NULL DEFAULT '[]';
