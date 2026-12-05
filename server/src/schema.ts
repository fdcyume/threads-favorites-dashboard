import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const savedPosts = sqliteTable("saved_posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  mediaId: text("media_id").notNull().unique(),
  caption: text("caption").notNull().default(""),
  authorUsername: text("author_username").notNull(),
  authorName: text("author_name").notNull().default(""),
  authorBio: text("author_bio"),
  authorAvatarBlobKey: text("author_avatar_blob_key"),
  authorAvatarUrl: text("author_avatar_url"),
  authorFollowerCount: integer("author_follower_count").notNull().default(0),
  mediaType: text("media_type").notNull().default("TEXT_ONLY"),
  likeCount: integer("like_count").notNull().default(0),
  postUrl: text("post_url").notNull(),
  postCreatedAt: integer("post_created_at", { mode: "timestamp_ms" }).notNull(),
  hashtags: text("hashtags").notNull().default("[]"),
  continuation: text("continuation").notNull().default(""),
  continuationSegments: text("continuation_segments").notNull().default("[]"),
  pinnedComment: text("pinned_comment"),
  topComments: text("top_comments").notNull().default("[]"),
  commentTotal: integer("comment_total"),
  commentsFetchedAt: integer("comments_fetched_at", { mode: "timestamp_ms" }),
  category: text("category").notNull().default("未分类"),
  tags: text("tags").notNull().default("[]"),
  note: text("note").notNull().default(""),
  isRead: integer("is_read").notNull().default(0),
  isStarred: integer("is_starred").notNull().default(0),
  isArchived: integer("is_archived").notNull().default(0),
  // 1 only when the user clicked 查看原帖, found the original could not
  // be opened, and confirmed marking it gone. Sync never sets this:
  // there is no background/batch gone detection any more.
  isGone: integer("is_gone").notNull().default(0),
  // 1 for posts that entered the archive from the 特别关注 feed via
  // 「收藏到工作台」: they exist ONLY in this local workspace — the user
  // never saved them in Threads. The card shows a 「只存在本地」 badge
  // and the 查看原帖 link doubles as the way to go save them in
  // Threads. Posts ingested from the Threads saved list always have 0.
  isLocalOnly: integer("is_local_only").notNull().default(0),
  archivedAt: integer("archived_at", { mode: "timestamp_ms" }),
  lastSeenInThreadsAt: integer("last_seen_in_threads_at", { mode: "timestamp_ms" }),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const categories = sqliteTable("categories", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// AI category suggestions are generated in the background (the page cannot
// wait on a ~20s inference call), so they persist here until the user
// accepts one (row deleted by applySuggestion) or the post leaves 未分类.
export const pendingSuggestions = sqliteTable("pending_suggestions", {
  postId: integer("post_id").primaryKey(),
  category: text("category").notNull(),
  tags: text("tags").notNull().default("[]"),
  // Legacy classification rationale. No longer written into the post's
  // note (user decision 2026-12-03): the note now carries `summary`, the
  // AI's one-line summary of the post itself. Kept on the row only so
  // older pending suggestions still load.
  reason: text("reason").notNull().default(""),
  // The AI's short summary of the post's content (what the post is
  // about). This — not the classification reason — is what gets filed
  // into the post's note when the suggestion is accepted.
  summary: text("summary").notNull().default(""),
  // Legacy: 1 marked a suggestion whose category was an AI-proposed
  // brand-new category name. That feature was removed (user decision
  // 2026-12-03 — new-category proposals duplicated what tags already
  // express); suggestions now only ever name existing categories and
  // this column is no longer written or read. Kept so rows stored by
  // the old flow still load.
  isNewCategory: integer("is_new_category").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const suggestionState = sqliteTable("suggestion_state", {
  id: integer("id").primaryKey(),
  status: text("status").notNull().default("idle"),
  message: text("message").notNull().default(""),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Authors the user manually put on the 特别关注 (special-follow) list.
// Membership is user-owned only: sync NEVER adds or removes authors —
// it only checks the authors already here for new original posts.
// userId / profile fields are resolved by the sync task through
// threads-cli (user-profile --username); resolveFailed is set when a
// sync could not resolve the username to a Threads account, and the
// page surfaces that on the author chip so a typo doesn't fail silently.
// lastSeenMediaId is the newest post media_id seen for this author: a
// check only ingests posts newer than it, and the first check after an
// author is added only records the baseline (no backlog is imported).
export const watchedAuthors = sqliteTable("watched_authors", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  name: text("name").notNull().default(""),
  userId: text("user_id"),
  avatarBlobKey: text("avatar_blob_key"),
  avatarUrl: text("avatar_url"),
  followerCount: integer("follower_count").notNull().default(0),
  lastSeenMediaId: text("last_seen_media_id"),
  lastCheckedAt: integer("last_checked_at", { mode: "timestamp_ms" }),
  resolveFailed: integer("resolve_failed").notNull().default(0),
  // Profile-change monitoring (user request 2026-12-05): every sync
  // check compares the author's freshly resolved profile against the
  // snapshot stored here, matching the person by the immutable numeric
  // userId above — never by username, which is itself one of the
  // fields being watched. avatarHash is the SHA-256 of the avatar
  // image BYTES (profile avatars for watched authors are stored under
  // content-hash keys, avatars/profile-<hash>.jpg, so a URL that
  // merely changed its signature does not count as a new avatar, and
  // an old avatar blob is never overwritten). profileBaselineAt marks
  // that a first snapshot has been recorded: the first check for an
  // author only establishes the baseline and never flags a change.
  avatarHash: text("avatar_hash"),
  profileBaselineAt: integer("profile_baseline_at", { mode: "timestamp_ms" }),
  // The most recent detected change, as old → new snapshots. On the
  // next detected change the record is overwritten: the previous "new"
  // values (by then the stored current profile) become the new "old".
  // hasUnseenChange drives the darkened author chip on the 特别关注
  // page until the user opens the change dialog and acknowledges it.
  hasUnseenChange: integer("has_unseen_change").notNull().default(0),
  changeOldUsername: text("change_old_username"),
  changeOldName: text("change_old_name"),
  changeOldAvatarBlobKey: text("change_old_avatar_blob_key"),
  changeNewUsername: text("change_new_username"),
  changeNewName: text("change_new_name"),
  changeNewAvatarBlobKey: text("change_new_avatar_blob_key"),
  profileChangedAt: integer("profile_changed_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// New original posts found by the 特别关注 check, awaiting the user's
// keep / discard decision. They live apart from saved_posts on purpose:
// an undecided post is NOT a saved post (it must not appear in the main
// list, categories, or AI suggestions). kept flips to 1 when the user
// files the post into the workspace (a row is then inserted into
// saved_posts with is_local_only = 1); the row stays as a dedupe marker
// so the same post is never offered twice. Discarding deletes the row
// outright — the post is gone from the workspace for good (the author's
// lastSeenMediaId has already moved past it, so it won't come back).
export const specialPosts = sqliteTable("special_posts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  mediaId: text("media_id").notNull().unique(),
  caption: text("caption").notNull().default(""),
  authorUsername: text("author_username").notNull(),
  authorName: text("author_name").notNull().default(""),
  authorBio: text("author_bio"),
  authorAvatarBlobKey: text("author_avatar_blob_key"),
  authorAvatarUrl: text("author_avatar_url"),
  authorFollowerCount: integer("author_follower_count").notNull().default(0),
  mediaType: text("media_type").notNull().default("TEXT_ONLY"),
  likeCount: integer("like_count").notNull().default(0),
  postUrl: text("post_url").notNull(),
  postCreatedAt: integer("post_created_at", { mode: "timestamp_ms" }).notNull(),
  hashtags: text("hashtags").notNull().default("[]"),
  continuation: text("continuation").notNull().default(""),
  continuationSegments: text("continuation_segments").notNull().default("[]"),
  pinnedComment: text("pinned_comment"),
  topComments: text("top_comments").notNull().default("[]"),
  commentTotal: integer("comment_total"),
  commentsFetchedAt: integer("comments_fetched_at", { mode: "timestamp_ms" }),
  kept: integer("kept").notNull().default(0),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// The workspace owner's own Threads profile, shown in the page footer
// as 「作者：(头像) @用户名」. It is keyed by the owner's immutable
// numeric Threads user id: every sync re-resolves the profile BY user
// id (user-profile --user-id) and saveAccountProfile / ingestSavedPosts
// roll this single row forward, so a rename or avatar change on
// Threads is reflected here instead of the footer being frozen text.
// The first resolution (refreshAccountProfile) finds the account via
// `threads-cli accounts` and stores its numeric id; after that the id
// — never the username — is the identity.
export const accountProfile = sqliteTable("account_profile", {
  id: integer("id").primaryKey(),
  username: text("username").notNull(),
  name: text("name").notNull().default(""),
  userId: text("user_id"),
  avatarBlobKey: text("avatar_blob_key"),
  avatarUrl: text("avatar_url"),
  followerCount: integer("follower_count").notNull().default(0),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const syncState = sqliteTable("sync_state", {
  id: integer("id").primaryKey(),
  lastSyncedAt: integer("last_synced_at", { mode: "timestamp_ms" }),
  lastCompleteSyncAt: integer("last_complete_sync_at", { mode: "timestamp_ms" }),
  // When the currently-running (or last attempted) sync was started.
  // refreshSavedPosts stamps it together with lastStatus = "syncing";
  // getDashboard treats a "syncing" state older than 10 minutes (or
  // with no start stamp — rows written before this column existed) as
  // failed, because it means the background task died or was never
  // actually started and nothing will ever report back.
  syncStartedAt: integer("sync_started_at", { mode: "timestamp_ms" }),
  lastStatus: text("last_status").notNull().default("never"),
  totalFromThreads: integer("total_from_threads").notNull().default(0),
  accountUsername: text("account_username"),
});
