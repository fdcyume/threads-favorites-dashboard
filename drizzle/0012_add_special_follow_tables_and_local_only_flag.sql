ALTER TABLE `saved_posts` ADD COLUMN `is_local_only` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE TABLE `watched_authors` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `username` text NOT NULL,
  `name` text DEFAULT '' NOT NULL,
  `user_id` text,
  `avatar_blob_key` text,
  `avatar_url` text,
  `follower_count` integer DEFAULT 0 NOT NULL,
  `last_seen_media_id` text,
  `last_checked_at` integer,
  `resolve_failed` integer DEFAULT 0 NOT NULL,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `watched_authors_username_unique` ON `watched_authors` (`username`);
--> statement-breakpoint
CREATE TABLE `special_posts` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `media_id` text NOT NULL,
  `caption` text DEFAULT '' NOT NULL,
  `author_username` text NOT NULL,
  `author_name` text DEFAULT '' NOT NULL,
  `author_bio` text,
  `author_avatar_blob_key` text,
  `author_avatar_url` text,
  `author_follower_count` integer DEFAULT 0 NOT NULL,
  `media_type` text DEFAULT 'TEXT_ONLY' NOT NULL,
  `like_count` integer DEFAULT 0 NOT NULL,
  `post_url` text NOT NULL,
  `post_created_at` integer NOT NULL,
  `hashtags` text DEFAULT '[]' NOT NULL,
  `continuation` text DEFAULT '' NOT NULL,
  `continuation_segments` text DEFAULT '[]' NOT NULL,
  `pinned_comment` text,
  `top_comments` text DEFAULT '[]' NOT NULL,
  `comment_total` integer,
  `comments_fetched_at` integer,
  `kept` integer DEFAULT 0 NOT NULL,
  `fetched_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `special_posts_media_id_unique` ON `special_posts` (`media_id`);
