CREATE TABLE `account_profile` (
	`id` integer PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`user_id` text,
	`avatar_blob_key` text,
	`avatar_url` text,
	`follower_count` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL
);
