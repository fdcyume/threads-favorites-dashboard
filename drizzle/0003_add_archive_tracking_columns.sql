ALTER TABLE saved_posts ADD COLUMN archived_at INTEGER;
--> statement-breakpoint
ALTER TABLE saved_posts ADD COLUMN last_seen_in_threads_at INTEGER;
--> statement-breakpoint
ALTER TABLE sync_state ADD COLUMN last_complete_sync_at INTEGER;
