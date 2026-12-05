DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE saved_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_id TEXT NOT NULL UNIQUE,
  caption TEXT NOT NULL DEFAULT '',
  author_username TEXT NOT NULL,
  author_name TEXT NOT NULL DEFAULT '',
  author_bio TEXT,
  author_follower_count INTEGER NOT NULL DEFAULT 0,
  media_type TEXT NOT NULL DEFAULT 'TEXT_ONLY',
  like_count INTEGER NOT NULL DEFAULT 0,
  post_url TEXT NOT NULL,
  post_created_at INTEGER NOT NULL,
  hashtags TEXT NOT NULL DEFAULT '[]',
  category TEXT NOT NULL DEFAULT '未分类',
  tags TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0,
  is_starred INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  fetched_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE sync_state (
  id INTEGER PRIMARY KEY,
  last_synced_at INTEGER,
  last_status TEXT NOT NULL DEFAULT 'never',
  total_from_threads INTEGER NOT NULL DEFAULT 0,
  account_username TEXT
);
--> statement-breakpoint
INSERT INTO sync_state (id, last_status, total_from_threads) VALUES (1, 'never', 0);
--> statement-breakpoint
INSERT INTO categories (name, created_at) VALUES ('未分类', 1735689600000);
--> statement-breakpoint
INSERT INTO categories (name, created_at) VALUES ('AI工具', 1735689600000);
--> statement-breakpoint
INSERT INTO categories (name, created_at) VALUES ('职场求职', 1735689600000);
--> statement-breakpoint
INSERT INTO categories (name, created_at) VALUES ('自媒体运营', 1735689600000);
--> statement-breakpoint
INSERT INTO categories (name, created_at) VALUES ('学习干货', 1735689600000);
--> statement-breakpoint
INSERT INTO categories (name, created_at) VALUES ('灵感收藏', 1735689600000);
