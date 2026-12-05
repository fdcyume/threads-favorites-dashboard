ALTER TABLE `watched_authors` ADD COLUMN `avatar_hash` text;
--> statement-breakpoint
ALTER TABLE `watched_authors` ADD COLUMN `profile_baseline_at` integer;
--> statement-breakpoint
ALTER TABLE `watched_authors` ADD COLUMN `has_unseen_change` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `watched_authors` ADD COLUMN `change_old_username` text;
--> statement-breakpoint
ALTER TABLE `watched_authors` ADD COLUMN `change_old_name` text;
--> statement-breakpoint
ALTER TABLE `watched_authors` ADD COLUMN `change_old_avatar_blob_key` text;
--> statement-breakpoint
ALTER TABLE `watched_authors` ADD COLUMN `change_new_username` text;
--> statement-breakpoint
ALTER TABLE `watched_authors` ADD COLUMN `change_new_name` text;
--> statement-breakpoint
ALTER TABLE `watched_authors` ADD COLUMN `change_new_avatar_blob_key` text;
--> statement-breakpoint
ALTER TABLE `watched_authors` ADD COLUMN `profile_changed_at` integer;
