CREATE TABLE pending_suggestions (
  post_id INTEGER PRIMARY KEY,
  category TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE suggestion_state (
  id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'idle',
  message TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO suggestion_state (id, status, message, updated_at) VALUES (1, 'idle', '', 0);
