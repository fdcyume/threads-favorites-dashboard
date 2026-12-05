import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import { TEST_AVATAR_JPEG_BASE64 } from "./testAvatarImage";

function parseTags(raw: string): string[] {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}
function parseHashtags(raw: string): string[] {
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}

// Hashtags are the ORIGINAL post's Threads topics, not workspace tags.
// They used to be painted in the same row as the user's own tags, so a
// hashtag that happened to equal a tag showed up twice and every other
// hashtag looked like an extra "fake" tag the user never set (user
// report 2026-12-05, seen on demo post test-media-001: workspace tags
// 测试标签 / AI工具 plus original hashtags 测试 / AI工具 rendered as
// four #-items in one row). This is NOT demo-only: real ingested posts
// carry Threads hashtags through the exact same path, so the dedupe
// lives here, at read time — a hashtag matching one of the post's own
// tags (trimmed, case-insensitive) is dropped, and duplicates inside
// the hashtag list itself collapse. What remains is genuinely distinct
// original-post topics, which the card renders on their own labeled
// 原帖话题 line, never as tag chips. Read-time (not ingest-time) so a
// later tag edit re-dedupes against the stored hashtags automatically.
function dedupeHashtags(hashtags: string[], tags: string[]): string[] {
  const tagKeys = new Set(tags.map((t) => t.trim().toLowerCase()));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const h of hashtags) {
    const trimmed = h.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || tagKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

type TopComment = {
  authorUsername: string;
  authorName: string;
  text: string;
  likeCount: number;
  commentUrl: string;
};

function toComment(x: Record<string, unknown>): TopComment {
  return {
    authorUsername: typeof x.authorUsername === "string" ? x.authorUsername : "",
    authorName: typeof x.authorName === "string" ? x.authorName : "",
    text: typeof x.text === "string" ? x.text : "",
    likeCount: typeof x.likeCount === "number" ? x.likeCount : 0,
    commentUrl: typeof x.commentUrl === "string" ? x.commentUrl : "",
  };
}

// Comment inclusion rule (user, 2026-12-05, replacing the 2026-12-02
// 高赞评论 rule): simply the top 3 comments by like count — no like
// threshold and no separate high-like group. Applied on read as well as
// on ingest so rows stored under older rules and rows stored from a
// fuller fetch both render by the current rule.
function applyCommentRule(comments: TopComment[]): TopComment[] {
  return [...comments].sort((a, b) => b.likeCount - a.likeCount).slice(0, 3);
}

function parseTopComments(raw: string): TopComment[] {
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    const all = v
      .filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null)
      .map(toComment)
      .filter((c) => c.text.length > 0);
    return applyCommentRule(all);
  } catch { return []; }
}

function parsePinnedComment(raw: string | null): TopComment | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (typeof v !== "object" || v === null) return null;
    const c = toComment(v as Record<string, unknown>);
    return c.text.length > 0 ? c : null;
  } catch { return null; }
}

// The post author's self-reply chain, one segment per reply, in chain order.
// Older rows only have the joined `continuation` string; fall back to it as a
// single segment so they still render with the 追加 marker.
function parseContinuationSegments(row: { continuationSegments: string; continuation: string }): string[] {
  try {
    const v = JSON.parse(row.continuationSegments) as unknown;
    if (Array.isArray(v)) {
      const segs = v.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
      if (segs.length > 0) return segs;
    }
  } catch { /* fall through to the joined string */ }
  return row.continuation.trim().length > 0 ? [row.continuation] : [];
}

type PostRow = typeof schema.savedPosts.$inferSelect;

// A post counts as "gone from Threads" only when the user marked it so:
// they clicked 查看原帖, the original could not be opened (deleted /
// hidden / link dead), and they confirmed "标为已不可见" on the card.
// Sync NEVER marks posts gone any more — there is no batch detection
// (no complete-sync comparison against last_seen). Comment-level
// invisibility (a comment link that no longer opens) does not affect
// this flag: it is about the original post only.
function isGoneFromThreads(row: PostRow): boolean {
  return row.isGone === 1;
}

// Avatars render ONLY from locally stored blob copies. The remote
// Threads CDN URL kept on the row is a signed link that expires within
// days (and is origin-locked), so it is never handed to the client for
// rendering: a row whose avatar copy has not been downloaded yet — or
// whose copy cannot be read — renders the client's initial-letter
// fallback instead. The stored remote URL stays on the row purely as
// the download source for future ingest attempts.
async function ownedAvatarUrl(ctx: Ctx, blobKey: string | null): Promise<string | null> {
  if (!blobKey) return null;
  try {
    return await ctx.blobs.getUrl(blobKey);
  } catch {
    return null;
  }
}

async function toPost(ctx: Ctx, row: PostRow) {
  const avatarUrl = await ownedAvatarUrl(ctx, row.authorAvatarBlobKey);
  return {
    id: row.id,
    mediaId: row.mediaId,
    caption: row.caption,
    continuation: row.continuation,
    continuationSegments: parseContinuationSegments(row),
    pinnedComment: parsePinnedComment(row.pinnedComment),
    topComments: parseTopComments(row.topComments),
    commentTotal: row.commentTotal ?? null,
    authorUsername: row.authorUsername,
    authorName: row.authorName,
    authorBio: row.authorBio ?? null,
    authorAvatarUrl: avatarUrl,
    authorFollowerCount: row.authorFollowerCount,
    mediaType: row.mediaType,
    likeCount: row.likeCount,
    postUrl: row.postUrl,
    postCreatedAt: row.postCreatedAt.toISOString(),
    hashtags: dedupeHashtags(parseHashtags(row.hashtags), parseTags(row.tags)),
    category: row.category,
    tags: parseTags(row.tags),
    note: row.note,
    isStarred: row.isStarred === 1,
    isArchived: row.isArchived === 1,
    isGone: row.isGone === 1,
    isLocalOnly: row.isLocalOnly === 1,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    goneFromThreads: isGoneFromThreads(row),
    fetchedAt: row.fetchedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

type SpecialPostRow = typeof schema.specialPosts.$inferSelect;

// A pending 特别关注 post rendered with the exact same card shape as a
// saved post (the client reuses PostCard): organization fields are the
// empty defaults because the post only gains a category/tags/note when
// the user keeps it into the workspace.
async function toSpecialPost(ctx: Ctx, row: SpecialPostRow) {
  const avatarUrl = await ownedAvatarUrl(ctx, row.authorAvatarBlobKey);
  return {
    id: row.id,
    mediaId: row.mediaId,
    caption: row.caption,
    continuation: row.continuation,
    continuationSegments: parseContinuationSegments(row),
    pinnedComment: parsePinnedComment(row.pinnedComment),
    topComments: parseTopComments(row.topComments),
    commentTotal: row.commentTotal ?? null,
    authorUsername: row.authorUsername,
    authorName: row.authorName,
    authorBio: row.authorBio ?? null,
    authorAvatarUrl: avatarUrl,
    authorFollowerCount: row.authorFollowerCount,
    mediaType: row.mediaType,
    likeCount: row.likeCount,
    postUrl: row.postUrl,
    postCreatedAt: row.postCreatedAt.toISOString(),
    hashtags: dedupeHashtags(parseHashtags(row.hashtags), []),
    category: "未分类",
    tags: [] as string[],
    note: "",
    isStarred: false,
    isArchived: false,
    isGone: false,
    isLocalOnly: false,
    archivedAt: null as string | null,
    goneFromThreads: false,
    fetchedAt: row.fetchedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// Downloads author avatar bytes into local blobs, once per username.
// The Threads profile-pic CDN URL is signed and expires within days, so
// every ingest path (saved posts, 特别关注 posts, watched authors) keeps
// a local copy under avatars/<username>.jpg. Best-effort: any failure
// leaves the row without a local copy — rendering then shows the
// letter fallback (see ownedAvatarUrl); the remote URL stays stored
// only as the download source for a later attempt.
async function fetchAvatarBlobs(
  ctx: Ctx,
  jobs: Map<string, string>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [username, url] of jobs) {
    const key = `avatars/${username.replace(/[^a-zA-Z0-9_.-]/g, "_")}.jpg`;
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const contentType = res.headers.get("content-type") ?? "";
      if (!contentType.startsWith("image/")) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length === 0 || bytes.length > 2_000_000) continue;
      await ctx.blobs.put(key, bytes, { contentType });
      out.set(username, key);
    } catch { /* avatar is decorative; never fail an ingest over it */ }
  }
  return out;
}

// --- 特别关注 profile-change monitoring helpers -------------------------
// Watched authors' avatars are compared by image CONTENT, not by URL:
// Threads profile-pic URLs are signed and rotate even when the picture
// itself is unchanged, so a URL comparison would flag false changes.
// The bytes are hashed (SHA-256) and stored under a content-hash blob
// key (avatars/profile-<hash prefix>.jpg): identical pictures share a
// key, different pictures get different keys, and a key's bytes are
// never overwritten — so the OLD avatar referenced by a change record
// keeps showing the actual old picture.
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function downloadAvatarVersioned(
  ctx: Ctx,
  url: string,
): Promise<{ key: string; hash: string } | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.startsWith("image/")) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > 2_000_000) return null;
    const hash = await sha256Hex(bytes);
    const key = `avatars/profile-${hash.slice(0, 20)}.jpg`;
    await ctx.blobs.put(key, bytes, { contentType });
    return { key, hash };
  } catch { return null; }
}

// Hashes the bytes of an already-stored avatar blob, used to recover
// the stored avatar's content hash for authors whose avatar_hash
// column is still empty (authors seeded from a saved post, whose
// avatarBlobKey is the mutable avatars/<username>.jpg copy, never got
// a hash recorded). Without the recovery, an avatar-only change for
// such an author could never be detected — the current avatar rolled
// forward on the chip while no change record was written, so the
// profile dialog's lower （新） block kept showing the previous
// snapshot's avatar. Best-effort: any failure returns null and the
// caller falls back to recording the incoming hash for next time.
async function hashStoredAvatarBlob(ctx: Ctx, key: string): Promise<string | null> {
  try {
    const url = await ctx.blobs.getUrl(key);
    const res = await fetch(url);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > 2_000_000) return null;
    return await sha256Hex(bytes);
  } catch { return null; }
}

type WatchedRow = typeof schema.watchedAuthors.$inferSelect;

// Builds the watched_authors patch for one resolved profile report,
// applying the baseline + change-detection rules:
// - No baseline yet (author never profile-resolved and never checked):
//   the incoming profile BECOMES the baseline; nothing is flagged.
//   (Legacy rows checked before this feature existed — lastCheckedAt
//   set — already hold a real snapshot, so they compare normally; only
//   their avatar hash may still be missing, in which case the avatar
//   comparison is skipped once and the hash is recorded.)
// - Otherwise the incoming username / name / avatar-hash are compared
//   against the stored snapshot. Any difference records a change
//   (old = stored snapshot, new = incoming), sets hasUnseenChange, and
//   the stored profile rolls forward to the incoming values — so the
//   next change's "old" is this change's "new". When the stored
//   avatar hash is missing (legacy seeded avatars), the caller first
//   tries to recover it from the stored blob's bytes
//   (inc.storedAvatarHash) so an avatar-only change is still caught;
//   only when that recovery also fails is the avatar comparison
//   skipped for this one check. The change record's new avatar is
//   always the freshly downloaded incoming avatar key, never the
//   stored one — the incoming key is content-addressed, so it names
//   the new picture exactly when the picture changed and the same
//   picture when it did not.
// renamedFrom is the previous username when the username changed, so
// the caller can re-point the author's pending feed posts.
function buildWatchedProfilePatch(
  w: WatchedRow,
  inc: {
    username: string;
    name: string;
    userId: string | null;
    followerCount: number;
    avatarUrl: string | null;
    avatar: { key: string; hash: string } | null;
    // The stored avatar's content hash when it could be recovered
    // even though w.avatarHash is empty (see hashStoredAvatarBlob);
    // null when unrecoverable — the avatar comparison is then
    // skipped this once and the incoming hash is recorded instead.
    storedAvatarHash: string | null;
  },
  now: Date,
): { patch: Partial<typeof schema.watchedAuthors.$inferInsert>; renamedFrom: string | null } {
  const patch: Partial<typeof schema.watchedAuthors.$inferInsert> = {
    resolveFailed: 0,
    userId: inc.userId ?? w.userId,
    followerCount: inc.followerCount || w.followerCount,
  };
  const newUsername = inc.username || w.username;
  const newName = inc.name || w.name;
  if (inc.avatar) {
    patch.avatarBlobKey = inc.avatar.key;
    patch.avatarHash = inc.avatar.hash;
    patch.avatarUrl = inc.avatarUrl ?? w.avatarUrl;
  } else if (inc.avatarUrl && !w.avatarBlobKey) {
    patch.avatarUrl = inc.avatarUrl;
  }
  const baselineDone = w.profileBaselineAt != null || w.lastCheckedAt != null;
  if (!baselineDone) {
    patch.username = newUsername;
    patch.name = newName;
    patch.profileBaselineAt = now;
    return { patch, renamedFrom: null };
  }
  const usernameChanged = newUsername.toLowerCase() !== w.username.toLowerCase();
  const nameChanged = inc.name.length > 0 && w.name.length > 0 && newName !== w.name;
  // Compare against the recorded hash, or the recovered hash of the
  // stored blob when the column is still empty. A versioned stored
  // key (avatars/profile-<hash prefix>.jpg) also proves a change on
  // its own: the key is derived from the picture's bytes, so a
  // different incoming key means different picture bytes.
  const effectiveStoredHash = w.avatarHash ?? inc.storedAvatarHash;
  const avatarChanged = inc.avatar !== null && (
    (effectiveStoredHash !== null && inc.avatar.hash !== effectiveStoredHash)
    || (effectiveStoredHash === null
      && w.avatarBlobKey !== null
      && w.avatarBlobKey.startsWith("avatars/profile-")
      && inc.avatar.key !== w.avatarBlobKey)
  );
  if (usernameChanged || nameChanged || avatarChanged) {
    patch.changeOldUsername = w.username;
    patch.changeOldName = w.name;
    patch.changeOldAvatarBlobKey = w.avatarBlobKey;
    patch.changeNewUsername = newUsername;
    patch.changeNewName = newName;
    // The change record's "new avatar" is ALWAYS the avatar this
    // check just downloaded: downloadAvatarVersioned is
    // content-addressed, so when the picture did not change the
    // incoming key IS the old picture's key, and when it did change
    // (even if the hash comparison above could not run, e.g. the
    // stored hash was missing) the incoming key is the new picture.
    // Pinning it to w.avatarBlobKey whenever the avatarChanged flag
    // was false made the dialog's lower （新） block keep showing the
    // OLD avatar while the author chip — which renders the rolled-
    // forward avatarBlobKey — already showed the new one (user
    // report 2026-12-05).
    patch.changeNewAvatarBlobKey = inc.avatar ? inc.avatar.key : w.avatarBlobKey;
    patch.hasUnseenChange = 1;
    patch.profileChangedAt = now;
  }
  patch.username = newUsername;
  patch.name = newName;
  if (!w.profileBaselineAt) patch.profileBaselineAt = now;
  return { patch, renamedFrom: usernameChanged ? w.username : null };
}

// --- Account (page author) profile ------------------------------------
// The footer 「作者：(头像) @用户名」 is backed by the account_profile
// row, NOT by frozen text: the profile is resolved by the account's
// immutable numeric Threads user id and rolled forward on every sync
// (ingestSavedPosts carries it) and on demand (refreshAccountProfile →
// saveAccountProfile). The avatar is stored as a content-hash blob
// copy (downloadAvatarVersioned) because the CDN URL is signed and
// expires within days.
const accountProfileInputSchema = z.object({
  userId: z.string().max(40).nullable().default(null),
  username: z.string().min(1).max(100),
  name: z.string().max(200).default(""),
  avatarUrl: z.string().max(2000).nullable().default(null),
  followerCount: z.number().int().min(0).default(0),
});
type AccountProfileInput = z.infer<typeof accountProfileInputSchema>;

async function upsertAccountProfile(ctx: Ctx, inc: AccountProfileInput): Promise<void> {
  const db = ctx.db<typeof schema>();
  const avatar = inc.avatarUrl ? await downloadAvatarVersioned(ctx, inc.avatarUrl) : null;
  const rows = await db.select().from(schema.accountProfile).where(eq(schema.accountProfile.id, 1));
  const prev = rows[0];
  const values = {
    username: inc.username || prev?.username || "",
    name: inc.name || prev?.name || "",
    userId: inc.userId ?? prev?.userId ?? null,
    avatarUrl: inc.avatarUrl ?? prev?.avatarUrl ?? null,
    avatarBlobKey: avatar?.key ?? prev?.avatarBlobKey ?? null,
    followerCount: inc.followerCount || prev?.followerCount || 0,
    updatedAt: new Date(),
  };
  if (prev) {
    await db.update(schema.accountProfile).set(values).where(eq(schema.accountProfile.id, 1));
  } else {
    await db.insert(schema.accountProfile).values({ id: 1, ...values });
  }
}

const topCommentSchema = z.object({
  authorUsername: z.string(),
  authorName: z.string(),
  text: z.string(),
  likeCount: z.number(),
  commentUrl: z.string(),
});

const postSchema = z.object({
  id: z.number(),
  mediaId: z.string(),
  caption: z.string(),
  continuation: z.string(),
  continuationSegments: z.array(z.string()),
  pinnedComment: topCommentSchema.nullable(),
  topComments: z.array(topCommentSchema),
  commentTotal: z.number().nullable(),
  authorUsername: z.string(),
  authorName: z.string(),
  authorBio: z.string().nullable(),
  authorAvatarUrl: z.string().nullable(),
  authorFollowerCount: z.number(),
  mediaType: z.string(),
  likeCount: z.number(),
  postUrl: z.string(),
  postCreatedAt: z.string(),
  hashtags: z.array(z.string()),
  category: z.string(),
  tags: z.array(z.string()),
  note: z.string(),
  isStarred: z.boolean(),
  isArchived: z.boolean(),
  isGone: z.boolean(),
  isLocalOnly: z.boolean(),
  archivedAt: z.string().nullable(),
  goneFromThreads: z.boolean(),
  fetchedAt: z.string(),
  updatedAt: z.string(),
});

const dashboardResponse = z.object({
  total: z.number(),
  uncategorized: z.number(),
  starred: z.number(),
  archived: z.number(),
  authorCount: z.number(),
  byCategory: z.array(z.object({ name: z.string(), count: z.number() })),
  byMediaType: z.array(z.object({ name: z.string(), count: z.number() })),
  topAuthors: z.array(z.object({ username: z.string(), name: z.string(), count: z.number(), totalLikes: z.number(), avatarUrl: z.string().nullable() })),
  topTags: z.array(z.object({ tag: z.string(), count: z.number() })),
  recentWeek: z.number(),
  archiveOnly: z.number(),
  lastSyncedAt: z.string().nullable(),
  lastStatus: z.string(),
  totalFromThreads: z.number(),
  accountUsername: z.string().nullable(),
  // The page author's own Threads profile for the footer credit line,
  // resolved by numeric user id and kept current by every sync; null
  // until the first resolution lands (the client then shows the synced
  // account username with a letter avatar and kicks off a resolution).
  accountProfile: z.object({
    username: z.string(),
    name: z.string(),
    avatarUrl: z.string().nullable(),
  }).nullable(),
  categories: z.array(z.string()),
  watchedCount: z.number(),
  specialPending: z.number(),
});

async function loadCategories(ctx: Ctx): Promise<string[]> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.categories).orderBy(asc(schema.categories.id));
  const names = rows.map((r) => r.name);
  // System categories first: 未分类, then 已不可见 (the system category for
  // posts whose original Threads post was deleted or hidden — membership is
  // driven by the gone-from-Threads detection, not only the stored field).
  const sorted = ["未分类", "已不可见", ...names.filter((n) => n !== "未分类" && n !== "已不可见")];
  return sorted;
}

// AI suggestions are generated by a background task, not inside a page
// request: a single inference call takes ~20s, while the page's action
// confirmation window is only ~10s (the user reported the generic
// "could not confirm the result" error appearing after about ten
// seconds). So requestSuggestions only flips this state row and spawns
// the task; completeSuggestions (called by the task) does the inference
// and stores results in pending_suggestions; the page polls
// getPendingSuggestions. A "running" state older than 10 minutes means
// the task died without reporting back — surface it as an error instead
// of spinning forever.
const SUGGEST_STALE_MS = 10 * 60 * 1000;

async function loadSuggestionState(ctx: Ctx): Promise<{ status: string; message: string; updatedAt: Date }> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.suggestionState).where(eq(schema.suggestionState.id, 1));
  const row = rows[0];
  if (!row) return { status: "idle", message: "", updatedAt: new Date(0) };
  if (row.status === "running" && Date.now() - row.updatedAt.getTime() > SUGGEST_STALE_MS) {
    return { status: "error", message: "上次生成中断了（后台任务没有回报），请再点一次「生成建议」重试", updatedAt: row.updatedAt };
  }
  return { status: row.status, message: row.message, updatedAt: row.updatedAt };
}

// A sync runs in a background task (spawnTask → the task calls
// ingestSavedPosts, which flips lastStatus to "ok"). If the task never
// runs — e.g. its spawn was folded into an earlier, already-finished
// task by a reused dedupeKey, the exact failure that once stuck the AI
// suggestion flow — or dies without calling ingest, lastStatus would
// stay "syncing" forever and the page would show the syncing banner
// indefinitely (user report 2026-12-03: banner up for 10 minutes, no
// posts). So a "syncing" state whose start stamp is missing or older
// than 10 minutes is surfaced as "failed": the banner clears and the
// user can start a fresh sync. A real sync of even a large archive
// finishes well inside 10 minutes.
const SYNC_STALE_MS = 10 * 60 * 1000;

type SyncStateRow = typeof schema.syncState.$inferSelect;

function effectiveSyncStatus(sync: SyncStateRow | undefined): string {
  if (!sync) return "never";
  if (sync.lastStatus !== "syncing") return sync.lastStatus;
  const startedAt = sync.syncStartedAt?.getTime() ?? 0;
  return Date.now() - startedAt > SYNC_STALE_MS ? "failed" : "syncing";
}

async function setSuggestionState(ctx: Ctx, status: string, message: string): Promise<void> {
  const db = ctx.db<typeof schema>();
  const existing = await db.select().from(schema.suggestionState).where(eq(schema.suggestionState.id, 1));
  if (existing.length === 0) {
    await db.insert(schema.suggestionState).values({ id: 1, status, message, updatedAt: new Date() });
  } else {
    await db.update(schema.suggestionState).set({ status, message, updatedAt: new Date() }).where(eq(schema.suggestionState.id, 1));
  }
}

// One fetched post as reported by a sync task — shared by
// ingestSavedPosts (Threads saved list) and ingestSpecialPosts
// （特别关注 profile-threads), which carry identical fields.
const ingestPostItemSchema = z.object({
  mediaId: z.string().min(1).max(100),
  caption: z.string().max(10000).default(""),
  authorUsername: z.string().min(1).max(100),
  authorName: z.string().max(200).default(""),
  authorBio: z.string().max(1000).nullable().default(null),
  authorAvatarUrl: z.string().max(2000).nullable().default(null),
  authorFollowerCount: z.number().int().min(0).default(0),
  mediaType: z.string().max(30).default("TEXT_ONLY"),
  likeCount: z.number().int().min(0).default(0),
  postUrl: z.string().max(500),
  postCreatedAt: z.string().max(40),
  hashtags: z.array(z.string().max(100)).max(30).default([]),
  continuation: z.string().max(10000).default(""),
  continuationSegments: z.array(z.string().max(10000)).max(50).default([]),
  pinnedComment: z.object({
    authorUsername: z.string().max(100).default(""),
    authorName: z.string().max(200).default(""),
    text: z.string().max(4000),
    likeCount: z.number().int().min(0).default(0),
    commentUrl: z.string().max(500).default(""),
  }).nullable().default(null),
  commentsFetched: z.boolean().default(false),
  // 特别关注 only: the sync task flags entries that turned out to be
  // REPLIES, not original posts (profile-threads mixes an author's
  // self-reply chain segments into the profile feed as standalone
  // entries — verified 2026-12-05: a direct self-reply's comment_id
  // shows up in profile-threads as its own "post"). ingestSpecialPosts
  // never files a flagged post; it deletes a still-pending feed row
  // with the same media_id instead (cleanup for rows ingested before
  // the flag existed). ingestSavedPosts ignores the flag — the saved
  // list contains originals only.
  isReply: z.boolean().default(false),
  commentTotal: z.number().int().min(0).nullable().default(null),
  topComments: z.array(z.object({
    authorUsername: z.string().max(100).default(""),
    authorName: z.string().max(200).default(""),
    text: z.string().max(4000),
    likeCount: z.number().int().min(0).default(0),
    commentUrl: z.string().max(500).default(""),
  })).max(50).default([]),
});
type IngestPostItem = z.infer<typeof ingestPostItemSchema>;

// Builds the stored content fields for one ingested post: parses the
// Threads wall-clock creation time (Asia/Shanghai), joins the author's
// continuation segments, and applies the comment inclusion rule — the
// exact same derivation ingestSavedPosts has always used, shared so a
// 特别关注 post is stored identically to a saved post.
function buildIngestFields(p: IngestPostItem, now: Date) {
  // Threads post_creation_time is "YYYY-MM-DD HH:MM:SS" in Asia/Shanghai; parse as +08:00
  const isoLike = p.postCreatedAt.replace(" ", "T");
  const parsed = new Date(isoLike.includes("+") || isoLike.endsWith("Z") ? isoLike : `${isoLike}+08:00`);
  const createdAt = Number.isNaN(parsed.getTime()) ? now : parsed;
  const segments = p.continuationSegments.filter((s) => s.trim().length > 0);
  const joinedContinuation = segments.length > 0 ? segments.join("\n\n") : p.continuation;
  const segmentList = segments.length > 0 ? segments : (p.continuation.trim().length > 0 ? [p.continuation] : []);
  return {
    createdAt,
    continuation: joinedContinuation,
    continuationSegments: JSON.stringify(segmentList),
    pinnedComment: p.pinnedComment && p.pinnedComment.text.length > 0 ? JSON.stringify(p.pinnedComment) : null,
    topComments: JSON.stringify(applyCommentRule(p.topComments)),
    commentTotal: p.commentsFetched ? p.commentTotal : null,
    commentsFetchedAt: p.commentsFetched ? now : null,
  };
}

// --- Test-data avatar ---------------------------------------------------
// Every test author's avatar is the single user-supplied photo (a
// McFlurry cup with a red X drawn on it; the user asked on 2026-12-05
// that ALL test avatars become this picture). The JPEG bytes are
// embedded in ./testAvatarImage and stored as one shared owned blob —
// every test author row (saved posts, 特别关注 feed posts, watched
// authors incl. the profile-change record's old/new snapshots, and the
// footer owner profile) points at this one key.
const TEST_AVATAR_BLOB_KEY = "avatars/test-mcflurry.jpg";

async function storeTestAvatar(ctx: Ctx): Promise<string> {
  const binary = atob(TEST_AVATAR_JPEG_BASE64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  await ctx.blobs.put(TEST_AVATAR_BLOB_KEY, bytes, { contentType: "image/jpeg" });
  return TEST_AVATAR_BLOB_KEY;
}

// --- Demo mode ------------------------------------------------------------
// seedTestData fills the workspace with demo rows (authors @fdcyume and
// @fdcyume_test1…@fdcyume_test7) so a first deployment shows every
// module populated — this demo mode is what ships to GitHub as the
// project's initial state. Demo rows are recognised by their media_id
// prefix: seedTestData writes test-media-* / test-special-*, while real
// Threads media ids are numeric and never look like that.
//
// The footer author is NOT demo data. It is pinned to the workspace
// owner, anchored to their immutable numeric Threads user id below
// (@fdcyume — the user stated explicitly on 2026-12-05 that this is
// their public identity, not private, and must stay fixed). The demo
// seed writes the account_profile row with this id, and clearing the
// demo data preserves / restores that exact row instead of deleting
// it, so the footer never disappears and never falls back to a test
// account; the first real sync then refreshes the same row BY user id
// with the owner's current real profile.
const OWNER_USERNAME = "fdcyume";
const OWNER_USER_ID = "17841478291624655";
const DEMO_MEDIA_PREFIX = "test-";

// Wipes every demo row when (and only when) the workspace is still in
// demo mode, and returns whether it did. Called at the top of
// refreshSavedPosts: the user's first click on 同步收藏 (or the daily
// auto sync, which runs the same action) ends demo mode — all demo
// posts, 特别关注 authors / feed posts and pending suggestions are
// deleted, demo avatar blobs are removed, the AI suggestion state goes
// back to idle — and the sync then fills the emptied workspace with
// the connected account's real saved posts. Categories are left alone
// (the demo seed writes exactly the 5 defaults, and anything the user
// added while browsing the demo is theirs to keep). The pinned footer
// author row is restored to OWNER_USERNAME / OWNER_USER_ID and keeps
// the shared demo avatar blob until the sync stores the real one.
async function clearDemoDataIfPresent(ctx: Ctx): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const saved = await db.select({ mediaId: schema.savedPosts.mediaId }).from(schema.savedPosts);
  const special = await db.select({ mediaId: schema.specialPosts.mediaId }).from(schema.specialPosts);
  const isDemo = saved.some((r) => r.mediaId.startsWith(DEMO_MEDIA_PREFIX))
    || special.some((r) => r.mediaId.startsWith(DEMO_MEDIA_PREFIX));
  if (!isDemo) return false;

  const blobKeys = new Set<string>();
  try {
    const listed = await ctx.blobs.list("avatars/");
    for (const m of listed) if (m.key !== TEST_AVATAR_BLOB_KEY) blobKeys.add(m.key);
  } catch { /* listing is best-effort; the demo avatar blob is kept either way */ }

  await db.delete(schema.pendingSuggestions);
  await db.delete(schema.savedPosts);
  await db.delete(schema.specialPosts);
  await db.delete(schema.watchedAuthors);
  const sugRows = await db.select().from(schema.suggestionState).where(eq(schema.suggestionState.id, 1));
  if (sugRows.length > 0) {
    await db.update(schema.suggestionState)
      .set({ status: "idle", message: "", updatedAt: new Date() })
      .where(eq(schema.suggestionState.id, 1));
  }

  // Pin the footer author: same row, owner identity anchored by the
  // numeric user id — never wiped with the demo data.
  const avatarKey = await storeTestAvatar(ctx);
  const profiles = await db.select().from(schema.accountProfile).where(eq(schema.accountProfile.id, 1));
  const current = profiles[0];
  const pinned = {
    username: OWNER_USERNAME,
    name: current && current.username === OWNER_USERNAME && current.name ? current.name : OWNER_USERNAME,
    userId: OWNER_USER_ID,
    avatarBlobKey: avatarKey,
    avatarUrl: null,
    followerCount: current && current.username === OWNER_USERNAME ? current.followerCount : 0,
    updatedAt: new Date(),
  };
  if (current) {
    await db.update(schema.accountProfile).set(pinned).where(eq(schema.accountProfile.id, 1));
  } else {
    await db.insert(schema.accountProfile).values({ id: 1, ...pinned });
  }

  for (const key of blobKeys) {
    try { await ctx.blobs.delete(key); } catch { /* best-effort */ }
  }
  return true;
}

export const Actions = {
  getDashboard: defineAction({
    description: "Returns dashboard stats for the Threads saved-posts organizer: totals, category/media breakdowns, top authors (each with their avatar URL — the locally stored blob copy only, never the expiring remote CDN URL; null when no copy exists) and tags, and sync state. When a category is passed, topAuthors and topTags are scoped to posts in that category only (totals and breakdowns stay global); the 已不可见 system category scopes by the user-confirmed gone flag (set only when the user clicked 查看原帖, could not open it, and marked the post), matching listSavedPosts.",
    request: z.object({ category: z.string().max(60).default("") }),
    response: dashboardResponse,
    async handler(ctx, args): Promise<z.infer<typeof dashboardResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.savedPosts);
      const syncRows = await db.select().from(schema.syncState).where(eq(schema.syncState.id, 1));
      const sync = syncRows[0];
      const active = rows.filter((r) => r.isArchived === 0);
      const total = rows.length;
      const uncategorized = active.filter((r) => r.category === "未分类").length;
      const starred = rows.filter((r) => r.isStarred === 1 && r.isArchived === 0).length;
      const archived = rows.filter((r) => r.isArchived === 1).length;

      const catMap = new Map<string, number>();
      for (const r of active) catMap.set(r.category, (catMap.get(r.category) ?? 0) + 1);
      const byCategory = [...catMap.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);

      // Carousel posts count as 图片， matching the merged type in the UI.
      const mediaMap = new Map<string, number>();
      for (const r of rows) {
        const key = r.mediaType === "CAROUSEL" ? "IMAGE" : r.mediaType;
        mediaMap.set(key, (mediaMap.get(key) ?? 0) + 1);
      }
      const byMediaType = [...mediaMap.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);

      // Facet scope: with no category selected, tags/authors cover the whole
      // archive as before. With a category selected, only posts filed under
      // that category contribute — so the 常用标签 / 收藏最多的作者 rows
      // never show tags or authors that don't exist in the chosen category.
      // 已不可见 follows the same membership rule as listSavedPosts.
      const facetCategory = args.category.trim();
      const facetRows = facetCategory === ""
        ? rows
        : facetCategory === "已不可见"
          ? rows.filter((r) => isGoneFromThreads(r) || r.category === "已不可见")
          : rows.filter((r) => r.category === facetCategory);

      const authorMap = new Map<string, { username: string; name: string; count: number; totalLikes: number }>();
      for (const r of facetRows) {
        const cur = authorMap.get(r.authorUsername) ?? { username: r.authorUsername, name: r.authorName, count: 0, totalLikes: 0 };
        cur.count += 1; cur.totalLikes += r.likeCount;
        authorMap.set(r.authorUsername, cur);
      }
      // Each top author also carries their avatar so the 收藏最多的作者 row
      // can show a face, not just a name. Only the locally stored blob
      // copy is ever returned (see ownedAvatarUrl); an author without a
      // copy renders the initial-letter fallback. Look the author up
      // across ALL rows, not just the facet rows: an author whose posts
      // in this category lack an avatar copy may still have one on
      // another post.
      const avatarRowByAuthor = new Map<string, PostRow>();
      for (const r of rows) {
        const prev = avatarRowByAuthor.get(r.authorUsername);
        if (!prev || (!prev.authorAvatarBlobKey && r.authorAvatarBlobKey)) avatarRowByAuthor.set(r.authorUsername, r);
      }
      const topAuthors = await Promise.all(
        [...authorMap.values()].sort((a, b) => b.count - a.count).slice(0, 8).map(async (a) => {
          const avatarRow = avatarRowByAuthor.get(a.username);
          const avatarUrl = await ownedAvatarUrl(ctx, avatarRow?.authorAvatarBlobKey ?? null);
          return { ...a, avatarUrl };
        }),
      );
      // Header author total stays global even when facets are scoped.
      const allAuthors = new Set(rows.map((r) => r.authorUsername));
      const authorCount = allAuthors.size;

      const tagMap = new Map<string, number>();
      for (const r of facetRows) for (const t of parseTags(r.tags)) tagMap.set(t, (tagMap.get(t) ?? 0) + 1);
      const topTags = [...tagMap.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count).slice(0, 12);

      const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
      const recentWeek = rows.filter((r) => r.postCreatedAt.getTime() >= weekAgo).length;

      const archiveOnly = rows.filter((r) => isGoneFromThreads(r)).length;
      const categories = await loadCategories(ctx);

      // 特别关注： the tab badge shows how many watched authors there are
      // and how many of their new posts are still awaiting a keep /
      // discard decision (kept rows and posts already in the saved
      // archive don't count).
      const watchedRows = await db.select().from(schema.watchedAuthors);
      const specialRows = await db.select().from(schema.specialPosts);
      const savedMediaIds = new Set(rows.map((r) => r.mediaId));
      const specialPending = specialRows.filter((r) => r.kept === 0 && !savedMediaIds.has(r.mediaId)).length;

      // Footer author profile: only the locally stored avatar blob copy
      // is ever returned (see ownedAvatarUrl); the stored remote CDN URL
      // expires and is never rendered directly.
      const profileRows = await db.select().from(schema.accountProfile).where(eq(schema.accountProfile.id, 1));
      const profileRow = profileRows[0];
      let accountProfile: { username: string; name: string; avatarUrl: string | null } | null = null;
      if (profileRow) {
        const avatarUrl = await ownedAvatarUrl(ctx, profileRow.avatarBlobKey);
        accountProfile = { username: profileRow.username, name: profileRow.name, avatarUrl };
      }

      return {
        total, uncategorized, starred, archived,
        authorCount, byCategory, byMediaType, topAuthors, topTags, recentWeek, archiveOnly,
        lastSyncedAt: sync?.lastSyncedAt ? sync.lastSyncedAt.toISOString() : null,
        // Effective status: a "syncing" left behind by a background task
        // that never reported back is reported as "failed" once it is
        // older than SYNC_STALE_MS, so the page stops spinning forever.
        lastStatus: effectiveSyncStatus(sync),
        totalFromThreads: sync?.totalFromThreads ?? 0,
        accountUsername: sync?.accountUsername ?? null,
        accountProfile,
        categories,
        watchedCount: watchedRows.length,
        specialPending,
      };
    },
  }),

  listAllTags: defineAction({
    description: "Returns every distinct tag used on any saved post with its post count, most-used first. The organizer sheet's expandable tag set needs the full tag vocabulary (getDashboard's topTags is capped at 12).",
    request: z.object({}),
    response: z.object({ tags: z.array(z.object({ tag: z.string(), count: z.number() })) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.savedPosts);
      const tagMap = new Map<string, number>();
      for (const r of rows) for (const t of parseTags(r.tags)) tagMap.set(t, (tagMap.get(t) ?? 0) + 1);
      const tags = [...tagMap.entries()]
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
      return { tags };
    },
  }),

  listSavedPosts: defineAction({
    description: "Lists saved Threads posts with search, category, tag, media-type, author and status filters and sorting. Search is split on spaces into multiple keywords: every keyword must match (AND), and a keyword matches when it appears in any of the post's caption/continuation, pinned or top comments, tags, author @username or display name, category, or note. The author filter (set by the 「只看 TA 的帖子」 button in the author dialog) matches one author's @username exactly, case-insensitively, and combines with the other filters.",
    request: z.object({
      search: z.string().max(200).default(""),
      category: z.string().max(60).default(""),
      tag: z.string().max(60).default(""),
      mediaType: z.string().max(30).default(""),
      author: z.string().max(60).default(""),
      status: z.enum(["all", "starred", "archived", "uncategorized", "gone"]).default("all"),
      sort: z.enum(["newest", "oldest", "most_liked", "author"]).default("newest"),
      limit: z.number().int().min(1).max(100).default(100),
    }),
    response: z.object({ posts: z.array(postSchema), total: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let rows = await db.select().from(schema.savedPosts);
      // Space-separated multi-keyword search (user decision 2026-12-05):
      // the input is split on whitespace into keywords and EVERY keyword
      // must match (AND). A keyword matches when it appears in ANY of the
      // post's fields — caption, continuation, pinned/top comments, tags,
      // author @username, author display name, category, or note — so
      // tags and authors are searchable without dedicated filter buttons.
      const keywords = args.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
      if (keywords.length > 0) {
        rows = rows.filter((r) => {
          const fields = [
            r.caption,
            r.continuation,
            parsePinnedComment(r.pinnedComment)?.text ?? "",
            ...parseTopComments(r.topComments).map((c) => c.text),
            ...parseTags(r.tags),
            r.authorUsername,
            r.authorName,
            r.category,
            r.note,
          ].map((f) => f.toLowerCase());
          return keywords.every((k) => fields.some((f) => f.includes(k)));
        });
      }
      if (args.category === "已不可见") {
        // The 已不可见 category collects every post the user confirmed
        // gone (clicked 查看原帖, could not open it, marked it), whatever
        // category the user filed it under, plus any post the user
        // manually filed there. Sync never adds posts here on its own.
        rows = rows.filter((r) => isGoneFromThreads(r) || r.category === "已不可见");
      } else if (args.category) rows = rows.filter((r) => r.category === args.category);
      if (args.tag) rows = rows.filter((r) => parseTags(r.tags).includes(args.tag));
      if (args.author) {
        const wanted = args.author.trim().toLowerCase();
        rows = rows.filter((r) => r.authorUsername.toLowerCase() === wanted);
      }
      // 图片 and 图集 are merged into one type in the UI: the 图片 filter
      // matches both single-image (IMAGE) and carousel (CAROUSEL) posts.
      if (args.mediaType === "IMAGE") rows = rows.filter((r) => r.mediaType === "IMAGE" || r.mediaType === "CAROUSEL");
      else if (args.mediaType) rows = rows.filter((r) => r.mediaType === args.mediaType);
      if (args.status === "starred") rows = rows.filter((r) => r.isStarred === 1 && r.isArchived === 0);
      else if (args.status === "archived") rows = rows.filter((r) => r.isArchived === 1);
      else if (args.status === "uncategorized") rows = rows.filter((r) => r.category === "未分类" && r.isArchived === 0);
      else if (args.status === "gone") rows = rows.filter((r) => isGoneFromThreads(r));
      else rows = rows.filter((r) => r.isArchived === 0 || args.status === "all" ? (args.status === "all" ? r.isArchived === 0 : true) : true);
      // For "all" we show non-archived only (archived has its own tab)
      if (args.status === "all") rows = rows.filter((r) => r.isArchived === 0);

      if (args.sort === "newest") rows.sort((a, b) => b.postCreatedAt.getTime() - a.postCreatedAt.getTime());
      else if (args.sort === "oldest") rows.sort((a, b) => a.postCreatedAt.getTime() - b.postCreatedAt.getTime());
      else if (args.sort === "most_liked") rows.sort((a, b) => b.likeCount - a.likeCount);
      else if (args.sort === "author") rows.sort((a, b) => a.authorUsername.localeCompare(b.authorUsername));

      const total = rows.length;
      const sliced = rows.slice(0, args.limit);
      const posts = await Promise.all(sliced.map((r) => toPost(ctx, r)));
      return { posts, total };
    },
  }),

  updatePost: defineAction({
    description: "Updates one saved post's organization fields: category, tags, note, starred and archived flags, plus the gone flag. isGone is the ONLY way a post enters 已不可见 via detection: the client sets it when the user clicked 查看原帖, the original could not be opened, and the user confirmed marking it; clearing it restores the post. Sync never touches this flag, and comment invisibility never sets it.",
    request: z.object({
      id: z.number().int().positive(),
      category: z.string().trim().min(1).max(60).optional(),
      tags: z.array(z.string().trim().min(1).max(30)).max(12).optional(),
      note: z.string().max(2000).optional(),
      isStarred: z.boolean().optional(),
      isArchived: z.boolean().optional(),
      isGone: z.boolean().optional(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const patch: Partial<typeof schema.savedPosts.$inferInsert> = { updatedAt: new Date() };
      if (args.category !== undefined) patch.category = args.category;
      if (args.tags !== undefined) patch.tags = JSON.stringify([...new Set(args.tags)]);
      if (args.note !== undefined) patch.note = args.note;
      if (args.isStarred !== undefined) patch.isStarred = args.isStarred ? 1 : 0;
      if (args.isArchived !== undefined) patch.isArchived = args.isArchived ? 1 : 0;
      if (args.isGone !== undefined) patch.isGone = args.isGone ? 1 : 0;
      await db.update(schema.savedPosts).set(patch).where(eq(schema.savedPosts.id, args.id));
      // Ensure category exists in categories table
      if (args.category) {
        await db.insert(schema.categories).values({ name: args.category }).onConflictDoNothing();
        // A manual category choice supersedes any pending AI suggestion
        // for this post: the suggestion is dropped. (Star/archive-only
        // updates don't pass a category and leave suggestions alone.)
        await db.delete(schema.pendingSuggestions).where(eq(schema.pendingSuggestions.postId, args.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  bulkUpdate: defineAction({
    description: "Applies category / tags / note / star / archive changes to multiple saved posts at once. The multi-select 清空 flow passes category 未分类 together with empty tags and an empty note, which resets those posts' organization in one call (and, because a category is passed, also drops their pending AI suggestions, so 生成建议 will pick them up again).",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(100),
      category: z.string().trim().min(1).max(60).optional(),
      tags: z.array(z.string().trim().min(1).max(30)).max(12).optional(),
      note: z.string().max(2000).optional(),
      isArchived: z.boolean().optional(),
      isStarred: z.boolean().optional(),
    }),
    response: z.object({ ok: z.literal(true), updated: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; updated: number }> {
      const db = ctx.db<typeof schema>();
      const patch: Partial<typeof schema.savedPosts.$inferInsert> = { updatedAt: new Date() };
      if (args.category !== undefined) patch.category = args.category;
      if (args.tags !== undefined) patch.tags = JSON.stringify([...new Set(args.tags)]);
      if (args.note !== undefined) patch.note = args.note;
      if (args.isArchived !== undefined) patch.isArchived = args.isArchived ? 1 : 0;
      if (args.isStarred !== undefined) patch.isStarred = args.isStarred ? 1 : 0;
      const stmts: BatchItem<"sqlite">[] = args.ids.map((id) =>
        db.update(schema.savedPosts).set(patch).where(eq(schema.savedPosts.id, id)),
      );
      if (args.category) {
        stmts.push(db.insert(schema.categories).values({ name: args.category }).onConflictDoNothing());
        // Manually filing posts under a category supersedes their
        // pending AI suggestions (see updatePost).
        for (const id of args.ids) {
          stmts.push(db.delete(schema.pendingSuggestions).where(eq(schema.pendingSuggestions.postId, id)));
        }
      }
      const [first, ...rest] = stmts;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true, updated: args.ids.length };
    },
  }),

  deletePost: defineAction({
    description: "Permanently deletes one saved post from the local archive (used from the 已归档 view's per-post 删除 button). Local-only: if the post is still saved in Threads and still visible there, the next sync re-ingests it — the confirm dialog tells the user they must unsave it in Threads, or wait until the original is deleted/hidden, for the deletion to stick. Also drops any pending AI suggestion for the post.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.savedPosts).where(eq(schema.savedPosts.id, args.id));
      await db.delete(schema.pendingSuggestions).where(eq(schema.pendingSuggestions.postId, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  addCategory: defineAction({
    description: "Adds a new organization category for saved posts.",
    request: z.object({ name: z.string().trim().min(1).max(30) }),
    response: z.object({ ok: z.literal(true), categories: z.array(z.string()) }),
    async handler(ctx, args): Promise<{ ok: true; categories: string[] }> {
      const db = ctx.db<typeof schema>();
      await db.insert(schema.categories).values({ name: args.name }).onConflictDoNothing();
      ctx.invalidateQueries();
      return { ok: true, categories: await loadCategories(ctx) };
    },
  }),

  deleteCategory: defineAction({
    description: "Deletes a category and moves its posts back to 未分类. 未分类 itself cannot be deleted.",
    request: z.object({ name: z.string().trim().min(1).max(60) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      if (args.name === "未分类") throw new Error("「未分类」是默认分类，不能删除");
      if (args.name === "已不可见") throw new Error("「已不可见」是系统分类（点查看原帖确认打不开后收入的帖子），不能删除");
      const db = ctx.db<typeof schema>();
      await db.update(schema.savedPosts).set({ category: "未分类", updatedAt: new Date() }).where(eq(schema.savedPosts.category, args.name));
      await db.delete(schema.categories).where(eq(schema.categories.name, args.name));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getPendingSuggestions: defineAction({
    description: "Returns the AI suggestion generation state (idle / running / done / error, with a user-facing message) plus all pending suggestions stored by the background generator. The page polls this while status is running; suggestions whose post has since been categorized or archived are filtered out so stale suggestions never paint onto a card. Suggestions only ever surface when they name a category that exists today (the new-category proposal feature was removed 2026-12-03): rows stored by the old proposal flow, which name never-created categories, are filtered out here and never display.",
    request: z.object({}),
    response: z.object({
      status: z.string(),
      message: z.string(),
      suggestions: z.array(z.object({ id: z.number(), category: z.string(), tags: z.array(z.string()), summary: z.string() })),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const state = await loadSuggestionState(ctx);
      const rows = await db.select().from(schema.pendingSuggestions);
      const posts = await db.select().from(schema.savedPosts);
      const postById = new Map(posts.map((p) => [p.id, p]));
      const existingNames = new Set(await loadCategories(ctx));
      const suggestions = rows
        .filter((r) => {
          const p = postById.get(r.postId);
          if (p === undefined || p.category !== "未分类" || p.isArchived !== 0) return false;
          // Only suggestions naming a category that EXISTS today ever
          // surface. Legacy rows from the removed new-category proposal
          // flow name categories that were never created （出海工具 /
          // 时代记忆 / 职业发展 …), and older rows could even carry
          // 未分类 as their suggested category (the old no-fit
          // fallback). Painting those as ordinary suggestions would
          // resurrect the proposal feature through the back door —
          // accepting one would file the post under a name the user
          // never created. They simply never display; the row itself
          // is dropped when the user files the post by hand (via
          // updatePost), and new generation never stores such rows.
          return existingNames.has(r.category) && r.category !== "未分类" && r.category !== "已不可见";
        })
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((r) => ({
          id: r.postId,
          category: r.category,
          // A suggestion never shows more than 4 tags (the generation
          // cap, enforced again here so no stored row can exceed it).
          tags: parseTags(r.tags).slice(0, 4),
          // The note-bound text is the AI's summary of the post, never
          // the classification reason (user decision 2026-12-03).
          // Suggestions stored before summaries existed have an empty
          // summary and simply add nothing to the note.
          summary: r.summary,
        }));
      return { status: state.status, message: state.message, suggestions };
    },
  }),

  requestSuggestions: defineAction({
    description: "Starts background AI suggestion generation for uncategorized saved posts and returns immediately. This replaces the old synchronous suggestCategories action: a single inference call takes ~20s but the page's action confirmation window is only ~10s, so the page always reported 'could not confirm the result' even when the server succeeded. The spawned task calls completeSuggestions, which does the inference and stores the batch (10 posts) in pending_suggestions; the page polls getPendingSuggestions and paints them onto the cards when they land.",
    request: z.object({}),
    response: z.object({ started: z.boolean(), status: z.string(), message: z.string() }),
    async handler(ctx) {
      const state = await loadSuggestionState(ctx);
      if (state.status === "running") {
        return { started: false, status: "running", message: "正在生成中，好了会自动标在帖子上" };
      }
      await setSuggestionState(ctx, "running", "");
      const task = [
        "任务：为「Threads 收藏夹」这个 web artifact 生成一批 AI 分类建议。",
        "",
        "步骤：",
        "1. 调用本 artifact 的 completeSuggestions 动作一次，参数为空对象 {}。它会自己读取未分类帖子、调用 AI 生成建议并存好，你不需要读取任何帖子，也不需要做任何分类判断。",
        "2. 等它返回后，简短汇报它返回的 generated 条数即可，不要把建议原文复制到汇报里。如果动作报错，只简短汇报失败，不要重试、不要调用其他动作。",
      ].join("\n");
      const result = await ctx.agent.spawnTask(task, {
        expectsAction: "completeSuggestions",
        // Unique per click on purpose: the running-state guard above
        // already prevents concurrent runs, and a fixed dedupe key
        // risks the second click being folded into the first, already
        // finished task — in sandbox testing exactly that left the
        // state stuck on "running" for minutes with no task behind it.
        dedupeKey: `threads-suggest-categories-${Date.now()}`,
      });
      if (!result.ok) {
        await setSuggestionState(ctx, "error", "后台任务启动失败，请稍后再点一次「生成建议」重试");
        return { started: false, status: "error", message: "后台任务启动失败，请稍后再点一次「生成建议」重试" };
      }
      ctx.invalidateQueries();
      return { started: true, status: "running", message: "已开始生成，稍后建议会自动标在帖子上" };
    },
  }),

  completeSuggestions: defineAction({
    description: "Does the actual AI suggestion generation; called only by the background task started from requestSuggestions, never by the page (an inference call takes ~20s, far beyond the page's ~10s confirmation window). Picks up to 10 uncategorized, non-archived posts that do not already have a pending suggestion, runs one inference batch (a retry is safe here — no client is waiting), stores the results in pending_suggestions, and updates the suggestion state to done / error with a user-facing message. The model may ONLY pick from the existing categories — it never proposes new category names (user decision 2026-12-03: new-category proposals duplicated what tags already express). A post that fits no existing category gets no stored suggestion and simply stays 未分类. For tags, the prompt carries the existing tag vocabulary and tells the model to reuse existing tags first; the server additionally canonicalizes any suggested tag that matches an existing tag (trimmed / case-insensitive) to the existing tag's exact spelling, so near-duplicates don't fork the vocabulary. Each post gets at most 4 suggested tags per generation (user request 2026-12-05): the prompt asks for 1–4 and the server trims anything beyond 4 after parsing. The daily sync never calls this — only the manual 生成建议 flow does.",
    request: z.object({}),
    response: z.object({ generated: z.number(), message: z.string() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const pendingRows = await db.select().from(schema.pendingSuggestions);
      const pendingIds = new Set(pendingRows.map((r) => r.postId));
      const rows = await db.select().from(schema.savedPosts)
        .where(eq(schema.savedPosts.category, "未分类"))
        .orderBy(desc(schema.savedPosts.postCreatedAt));
      const targets = rows.filter((r) => r.isArchived === 0 && !pendingIds.has(r.id));
      if (targets.length === 0) {
        await setSuggestionState(ctx, "done", "未分类帖子都已经有建议了，先逐条接受或处理完，再来生成下一批");
        return { generated: 0, message: "没有更多待生成建议的未分类帖子" };
      }
      const cats = await loadCategories(ctx);
      const usable = cats.filter((c) => c !== "未分类" && c !== "已不可见");
      const valid = new Set(cats);
      // Existing tag vocabulary across every saved post, most-used
      // first. The model is told to pick from these first (see the
      // prompt), and after parsing, any suggested tag that matches one
      // of them (trimmed, case-insensitive) is rewritten to the
      // existing tag's exact spelling — so "AI工具" never forks into a
      // near-duplicate just because the model rephrased it.
      const allRows = await db.select().from(schema.savedPosts);
      const tagCounts = new Map<string, number>();
      for (const r of allRows) for (const t of parseTags(r.tags)) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
      const existingTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
      const canonicalTag = new Map(existingTags.map((t) => [t.trim().toLowerCase(), t]));
      // Lenient inference schema on purpose: the model occasionally returns
      // 4-5 tags or omits the summary, and a strict schema (tags max 3,
      // summary required) made the whole call fail validation — the user
      // only saw the generic "could not confirm the result" notice and got
      // no suggestions at all. Over-long output is trimmed after parsing
      // instead of being rejected.
      const batchSchema = z.object({
        suggestions: z.array(z.object({
          id: z.number(),
          category: z.string(),
          tags: z.array(z.string()).max(6),
          // A one-line summary of the post itself (what it is about) —
          // this is what lands in the post's note on acceptance, NOT a
          // justification for the chosen category.
          summary: z.string().optional(),
        })),
      });
      type BatchResult = z.infer<typeof batchSchema>;
      // One batch of 10 per run (user request 2026-12-05, was 5). This
      // action runs inside a background task (see
      // requestSuggestions), so duration is no longer bounded by the
      // page's confirmation window and a retry is safe: up to 2
      // attempts at 90s each. The prompt stays lean (220 chars per
      // post) because inference latency scales with input size.
      const BATCH_SIZE = 10;
      const batch = targets.slice(0, BATCH_SIZE);
      const collected: { id: number; category: string; tags: string[]; summary: string }[] = [];
      const seen = new Set<number>();
      const listText = batch.map((r, i) => `${i + 1}. [id=${r.id}] 作者 @${r.authorUsername}：${`${r.caption} ${r.continuation}`.slice(0, 220).replace(/\n/g, " ")}`).join("\n");
      const tagVocab = existingTags.slice(0, 40).join("、");
      const prompt = `你是一个收藏整理助手。下面是用户在 Threads 收藏但还没分类的帖子。请为每条帖子从已有分类中选一个最合适的分类，并给出 1-4 个简短中文标签（每个标签 2-6 个字，一条帖子最多 4 个标签，不要多给），再给出一句对这条帖子本身的简单总结放在 summary 里（一句话概括帖子讲了什么，不超过 40 个字；只总结帖子内容，不要写为什么选这个分类、不要提分类名）。已有分类：${usable.join("、")}。只能从已有分类里选，不要提议或使用任何新分类名；如果所有已有分类都不合适，category 就填「未分类」，这条帖子会先留在未分类里。打标签时优先匹配已有标签：已有标签有${tagVocab ? `：${tagVocab}` : "（暂无）"}。能用已有标签表达的就直接用已有标签的原文，不要换一种说法另造一个意思相近的新标签；只有已有标签确实都不贴切时，才可以造一个新标签。\n\n帖子列表：\n${listText}`;
      let result: BatchResult | null = null;
      for (let attempt = 0; attempt < 2 && result === null; attempt++) {
        try {
          result = await ctx.inference.complete(prompt, { schema: batchSchema, timeout_secs: 90 });
        } catch {
          result = null;
        }
      }
      let skippedNoFit = 0;
      if (result !== null) {
        for (const s of result.suggestions) {
          if (seen.has(s.id)) continue;
          if (!batch.some((t) => t.id === s.id)) continue;
          seen.add(s.id);
          const name = s.category.trim();
          // Existing categories only (user decision 2026-12-03: the
          // new-category proposal feature is removed — it duplicated
          // what tags already express). A name that is not an existing
          // category — the model signalling "no fit" with 未分类， or
          // hallucinating a fresh name anyway — means this post gets
          // NO stored suggestion: it stays 未分类 untouched, and a
          // later batch can pick it up again if the category list has
          // changed by then. Nothing is ever created here.
          if (!valid.has(name) || name === "未分类" || name === "已不可见") {
            skippedNoFit += 1;
            continue;
          }
          collected.push({
            id: s.id,
            category: name,
            // Sanitize tags so a suggestion can never fail later at
            // applySuggestion time (tags there are capped at 30 chars),
            // and canonicalize against the existing vocabulary: a
            // suggested tag that matches an existing tag (trimmed,
            // case-insensitive) is stored in the existing tag's exact
            // spelling, so the vocabulary doesn't fork into
            // near-duplicates.
            // At most 4 tags per post per generation (user request
            // 2026-12-05, raised from the previous cap of 3): the
            // lenient schema above still accepts up to 6 so an
            // over-eager model response never fails validation —
            // the excess is trimmed here instead.
            tags: [...new Set(s.tags.map((t) => {
              const trimmed = t.trim().slice(0, 12);
              return canonicalTag.get(trimmed.toLowerCase()) ?? trimmed;
            }).filter((t) => t.length > 0))].slice(0, 4),
            // Cap the summary so the note it lands in stays a one-liner.
            summary: (s.summary ?? "").trim().slice(0, 60),
          });
        }
      }
      if (collected.length === 0) {
        if (result !== null && skippedNoFit > 0) {
          // Inference worked fine — these posts simply fit none of the
          // existing categories, and AI no longer invents new ones.
          // That's a done state with an explanation, not an error.
          await setSuggestionState(ctx, "done", "这批帖子都套不进现有分类，先留在未分类里；想收它们的话，可以先手动新建一个分类，或者给它们打标签整理");
          return { generated: 0, message: "这批帖子没有合适的已有分类，未生成建议" };
        }
        // Record the failure in the suggestion state: the page polls it
        // and shows this message in the AI box, so the user gets an
        // actionable Chinese explanation instead of a generic notice.
        await setSuggestionState(ctx, "error", "AI 建议这次没生成成功，可能是网络或 AI 服务繁忙，请稍后再点一次「生成建议」重试");
        return { generated: 0, message: "生成失败，已记录错误状态" };
      }
      // Keep the newest-first target order, then persist the batch: the
      // page polls getPendingSuggestions and paints these onto the post
      // cards; each row lives until the suggestion is accepted.
      const order = new Map(batch.map((t, i) => [t.id, i]));
      collected.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
      const now = new Date();
      const stmts: BatchItem<"sqlite">[] = collected.map((s) =>
        db.insert(schema.pendingSuggestions)
          .values({ postId: s.id, category: s.category, tags: JSON.stringify(s.tags), summary: s.summary, createdAt: now })
          .onConflictDoNothing(),
      );
      const [firstStmt, ...restStmts] = stmts;
      if (firstStmt) await db.batch([firstStmt, ...restStmts]);
      await setSuggestionState(ctx, "done", `已生成 ${collected.length} 条建议`);
      ctx.invalidateQueries();
      return { generated: collected.length, message: `已生成 ${collected.length} 条建议` };
    },
  }),

  applySuggestion: defineAction({
    description: "Applies one AI category/tag suggestion to a saved post and deletes its pending_suggestions row. Suggestions only ever name existing categories (AI new-category proposals were removed 2026-12-03), and this action never creates a category: if the passed category does not exist (a stale suggestion whose category was deleted, or a leftover row from the old proposal flow), it rejects with a Chinese error telling the user to pick a category by hand instead. When note is passed it replaces the post's note: the client passes the existing note with the AI's one-line summary of the post appended (never the classification reason — user decision 2026-12-03), matching how the pending suggestion was displayed on the card.",
    request: z.object({
      id: z.number().int().positive(),
      category: z.string().trim().min(1).max(60),
      tags: z.array(z.string().trim().min(1).max(30)).max(12),
      note: z.string().max(2000).optional(),
    }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      // Never create a category from a suggestion: applying one may
      // only file the post under a category that already exists. A name
      // that isn't in the categories table means the suggestion is
      // stale (its category was deleted after generation) or a leftover
      // from the removed new-category proposal flow — reject it with an
      // actionable message instead of silently creating the category.
      const catRows = await db.select().from(schema.categories);
      const isSystem = args.category === "未分类" || args.category === "已不可见";
      if (!isSystem && !catRows.some((c) => c.name === args.category)) {
        throw new Error(`建议的分类「${args.category}」已经不存在了，请打开整理面板手动选一个分类，或重新生成建议`);
      }
      const patch: Partial<typeof schema.savedPosts.$inferInsert> = {
        category: args.category,
        tags: JSON.stringify([...new Set(args.tags)]),
        updatedAt: new Date(),
      };
      if (args.note !== undefined) patch.note = args.note;
      await db.update(schema.savedPosts)
        .set(patch)
        .where(eq(schema.savedPosts.id, args.id));
      // The suggestion is now saved on the post itself; drop its pending
      // row so the card falls back to normal styling.
      await db.delete(schema.pendingSuggestions).where(eq(schema.pendingSuggestions.postId, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listWatchedAuthors: defineAction({
    description: "Lists the authors on the user's 特别关注 (special-follow) list: @username, display name, avatar (local blob copy only — the expiring remote CDN URL is never returned for rendering; no copy means a null avatar and the client shows an initial-letter fallback), follower count, the immutable numeric user id once resolved, whether the last sync could not resolve the author to a Threads account, when the author was last checked, and the latest detected profile change (username / nickname / avatar, old → new, with both avatar images) plus whether that change is still unseen — the page darkens the author's chip while hasUnseenChange is true and shows the old → new comparison in a dialog. The list is user-owned: authors are only ever added/removed by the user, never by sync.",
    request: z.object({}),
    response: z.object({
      authors: z.array(z.object({
        username: z.string(),
        name: z.string(),
        avatarUrl: z.string().nullable(),
        followerCount: z.number(),
        userId: z.string().nullable(),
        resolveFailed: z.boolean(),
        lastCheckedAt: z.string().nullable(),
        hasUnseenChange: z.boolean(),
        profileChangedAt: z.string().nullable(),
        change: z.object({
          oldUsername: z.string(),
          oldName: z.string(),
          oldAvatarUrl: z.string().nullable(),
          newUsername: z.string(),
          newName: z.string(),
          newAvatarUrl: z.string().nullable(),
        }).nullable(),
      })),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.watchedAuthors).orderBy(desc(schema.watchedAuthors.createdAt));
      // Only locally stored blob copies are ever returned for rendering
      // (see ownedAvatarUrl): the stored remote CDN URL expires and is
      // never rendered directly; a missing copy renders the client's
      // initial-letter fallback.
      const blobUrl = async (key: string | null): Promise<string | null> => ownedAvatarUrl(ctx, key);
      const authors = await Promise.all(rows.map(async (r) => {
        const avatarUrl = await blobUrl(r.avatarBlobKey);
        // The change record survives acknowledgement (the dialog stays
        // viewable); only the darkened highlight clears. Old avatar has
        // no remote fallback — its content-hash blob copy is the record.
        // Display guard for change records written before the
        // new-avatar fix: if the record's "new avatar" key no longer
        // matches the author's current avatar key, a later avatar
        // update rolled the current avatar forward without updating
        // the record (the missed-detection bug), so the record's new
        // avatar is stale — show the current avatar in the lower
        // （新） block instead. The stored record itself is not
        // rewritten here; the next detected change rolls it forward.
        const changeNewAvatarUrl = r.changeNewAvatarBlobKey !== null
          && r.avatarBlobKey !== null
          && r.changeNewAvatarBlobKey !== r.avatarBlobKey
          ? avatarUrl
          : (await blobUrl(r.changeNewAvatarBlobKey)) ?? avatarUrl;
        const change = r.profileChangedAt != null && r.changeNewUsername != null
          ? {
              oldUsername: r.changeOldUsername ?? "",
              oldName: r.changeOldName ?? "",
              oldAvatarUrl: await blobUrl(r.changeOldAvatarBlobKey),
              newUsername: r.changeNewUsername,
              newName: r.changeNewName ?? "",
              newAvatarUrl: changeNewAvatarUrl,
            }
          : null;
        return {
          username: r.username,
          name: r.name,
          avatarUrl,
          followerCount: r.followerCount,
          userId: r.userId ?? null,
          resolveFailed: r.resolveFailed === 1,
          lastCheckedAt: r.lastCheckedAt ? r.lastCheckedAt.toISOString() : null,
          hasUnseenChange: r.hasUnseenChange === 1,
          profileChangedAt: r.profileChangedAt ? r.profileChangedAt.toISOString() : null,
          change,
        };
      }));
      return { authors };
    },
  }),

  markWatchedAuthorChangeSeen: defineAction({
    description: "Marks one watched author's latest profile change as seen: clears the hasUnseenChange flag that darkens the author's chip on the 特别关注 page. The change record itself (old → new) is kept, so the dialog can still be opened afterwards; only the highlight clears. The author is identified by their current @username.",
    request: z.object({ username: z.string().trim().min(1).max(100) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.watchedAuthors);
      const target = rows.find((r) => r.username.toLowerCase() === args.username.toLowerCase());
      if (target && target.hasUnseenChange === 1) {
        await db.update(schema.watchedAuthors)
          .set({ hasUnseenChange: 0 })
          .where(eq(schema.watchedAuthors.id, target.id));
        ctx.invalidateQueries();
      }
      return { ok: true };
    },
  }),

  addWatchedAuthor: defineAction({
    description: "Adds one author to the 特别关注 list by @username (a leading @ is stripped; matching is case-insensitive). When the author also appears on a saved post, the stored name and avatar are copied over so the chip renders immediately. When no local avatar copy is on file (the usual case for an author typed into the 特别关注 page who has no saved post here), a background task is started right away to resolve just this author's profile (avatar, name, follower count, user id) via threads-cli and store it through resolveWatchedAuthorProfile, so the chip gets its avatar within about a minute instead of waiting for the next sync; profileSyncStarted reports whether that task was started (a failed start is not an error — the next sync still resolves the profile). The profile task never pulls posts and never touches the author's baseline, so the first sync check afterwards still only records the baseline. An unresolvable username is flagged on the chip, never silently dropped. Adding an author who is already on the list is a no-op that reports alreadyWatched.",
    request: z.object({ username: z.string().trim().min(1).max(40) }),
    response: z.object({ ok: z.literal(true), alreadyWatched: z.boolean(), profileSyncStarted: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; alreadyWatched: boolean; profileSyncStarted: boolean }> {
      const db = ctx.db<typeof schema>();
      const clean = args.username.replace(/^@+/, "").trim().toLowerCase();
      if (!/^[a-z0-9._]{1,30}$/.test(clean)) {
        throw new Error("用户名格式不对：只填 Threads 的 @用户名（字母、数字、点和下划线），不要填链接");
      }
      const existing = await db.select().from(schema.watchedAuthors);
      if (existing.some((r) => r.username.toLowerCase() === clean)) {
        return { ok: true, alreadyWatched: true, profileSyncStarted: false };
      }
      // Seed the chip from a saved post by this author when there is one,
      // so the list shows a face and name before the next sync resolves
      // the profile.
      const posts = await db.select().from(schema.savedPosts);
      const seed = posts.find((p) => p.authorUsername.toLowerCase() === clean);
      const storedUsername = seed?.authorUsername ?? clean;
      await db.insert(schema.watchedAuthors).values({
        username: storedUsername,
        name: seed?.authorName ?? "",
        avatarBlobKey: seed?.authorAvatarBlobKey ?? null,
        avatarUrl: seed?.authorAvatarUrl ?? null,
        followerCount: seed?.authorFollowerCount ?? 0,
        createdAt: new Date(),
      }).onConflictDoNothing();
      // No local avatar copy on file: resolve the profile NOW in the
      // background instead of leaving a letter-avatar chip until the
      // next full sync. The task only reads this one author's public
      // profile (user-profile) — no posts, no baseline changes — and
      // reports back through resolveWatchedAuthorProfile.
      let profileSyncStarted = false;
      if (!seed?.authorAvatarBlobKey) {
        const task = [
          `任务：用户刚把 @${storedUsername} 加入「Threads 收藏夹」这个 web artifact 的特别关注名单，但本地还没有这位作者的头像和资料。请只解析这一位作者的公开资料（头像、昵称、粉丝数、数字 user_id），不要拉他的帖子，不要做任何其他事。`,
          "",
          "步骤：",
          "1. 运行 `/opt/hatch/bin/threads-cli accounts` 拿到已连接账号的 id（只有一个账号时直接用它；如果没有账号，停止并说明未连接）。",
          `2. 运行 \`/opt/hatch/bin/threads-cli user-profile --account-id <id> --username ${storedUsername}\`，从返回的 profiles 里找 username 与 ${storedUsername} 一致（不分大小写）的那位。`,
          `3. 调用本 artifact 的 resolveWatchedAuthorProfile 动作保存结果，username 填 ${storedUsername}：找到就填 resolved=true、userId、name、avatarUrl=profile_pic_url、followerCount；找不到这位作者（账号不存在）就填 resolved=false，其余字段留空值。`,
          "4. 保存成功后简短汇报即可，不要把资料原文复制到汇报里。",
        ].join("\n");
        const result = await ctx.agent.spawnTask(task, {
          expectsAction: "resolveWatchedAuthorProfile",
          // Unique per add: a fixed key could fold this resolution into
          // an earlier, long-finished task and silently never run (the
          // same failure that once stuck the sync banner on "syncing").
          dedupeKey: `threads-watch-profile-${clean}-${Date.now()}`,
        });
        profileSyncStarted = result.ok;
      }
      ctx.invalidateQueries();
      return { ok: true, alreadyWatched: false, profileSyncStarted };
    },
  }),

  resolveWatchedAuthorProfile: defineAction({
    description: "Stores one watched author's resolved public profile, reported by the background task that addWatchedAuthor starts when an author is added without a local avatar on file. Updates ONLY the profile fields (name, user id, avatar — downloaded to a content-hash blob copy so later avatar changes can be compared by image content — and follower count), records the avatar hash, stamps the profile baseline (this resolution IS the author's first profile snapshot, so the first real sync check afterwards compares against it instead of re-baselining), and clears or sets the resolveFailed flag. It deliberately does NOT stamp lastCheckedAt and does NOT touch lastSeenMediaId: resolving a profile is not a post check, and the author's first real sync check must still record the post baseline only. It never flags a profile change — change detection lives in the sync check (ingestSpecialPosts), which can identify the author by numeric user id. An author who was removed from the list since the task started is ignored — this action never adds authors.",
    request: z.object({
      username: z.string().min(1).max(100),
      resolved: z.boolean().default(true),
      userId: z.string().max(40).nullable().default(null),
      name: z.string().max(200).default(""),
      avatarUrl: z.string().max(2000).nullable().default(null),
      followerCount: z.number().int().min(0).default(0),
    }),
    response: z.object({ ok: z.literal(true), updated: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; updated: boolean }> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.watchedAuthors);
      const target = rows.find((r) => r.username.toLowerCase() === args.username.toLowerCase());
      if (!target) return { ok: true, updated: false };
      if (!args.resolved) {
        await db.update(schema.watchedAuthors)
          .set({ resolveFailed: 1 })
          .where(eq(schema.watchedAuthors.id, target.id));
        ctx.invalidateQueries();
        return { ok: true, updated: true };
      }
      const avatar = args.avatarUrl ? await downloadAvatarVersioned(ctx, args.avatarUrl) : null;
      await db.update(schema.watchedAuthors)
        .set({
          name: args.name || target.name,
          userId: args.userId ?? target.userId,
          avatarUrl: args.avatarUrl ?? target.avatarUrl,
          avatarBlobKey: avatar?.key ?? target.avatarBlobKey,
          avatarHash: avatar?.hash ?? target.avatarHash,
          followerCount: args.followerCount || target.followerCount,
          resolveFailed: 0,
          // This resolution is the author's first profile snapshot:
          // stamp the baseline so the first sync check compares
          // against these values (and flags a change only if the
          // profile moved between now and then).
          profileBaselineAt: target.profileBaselineAt ?? new Date(),
        })
        .where(eq(schema.watchedAuthors.id, target.id));
      ctx.invalidateQueries();
      return { ok: true, updated: true };
    },
  }),

  removeWatchedAuthor: defineAction({
    description: "Removes one author from the 特别关注 list and deletes that author's still-undecided 特别关注 posts with them. Posts the user already kept into the workspace are untouched (they are ordinary saved posts by then).",
    request: z.object({ username: z.string().trim().min(1).max(40) }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const clean = args.username.replace(/^@+/, "").trim().toLowerCase();
      const rows = await db.select().from(schema.watchedAuthors);
      const target = rows.find((r) => r.username.toLowerCase() === clean);
      if (target) {
        await db.delete(schema.watchedAuthors).where(eq(schema.watchedAuthors.id, target.id));
        const pending = await db.select().from(schema.specialPosts);
        const stmts: BatchItem<"sqlite">[] = pending
          .filter((p) => p.kept === 0 && p.authorUsername.toLowerCase() === clean)
          .map((p) => db.delete(schema.specialPosts).where(eq(schema.specialPosts.id, p.id)));
        const [first, ...rest] = stmts;
        if (first) await db.batch([first, ...rest]);
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listSpecialPosts: defineAction({
    description: "Lists the 特别关注 feed: new original posts by watched authors that are still awaiting the user's keep / discard decision, newest first, in the same card shape as listSavedPosts. Posts already in the saved archive are excluded (dedupe: a post the user saved in Threads never shows up here as well), and kept posts are excluded (they live in the main list now).",
    request: z.object({}),
    response: z.object({ posts: z.array(postSchema) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.specialPosts);
      const saved = await db.select().from(schema.savedPosts);
      const savedMediaIds = new Set(saved.map((r) => r.mediaId));
      const pending = rows
        .filter((r) => r.kept === 0 && !savedMediaIds.has(r.mediaId))
        .sort((a, b) => b.postCreatedAt.getTime() - a.postCreatedAt.getTime());
      const posts = await Promise.all(pending.map((r) => toSpecialPost(ctx, r)));
      return { posts };
    },
  }),

  keepSpecialPost: defineAction({
    description: "Files one pending 特别关注 post into the workspace as a saved post with is_local_only = 1 (it exists only locally — the user never saved it in Threads — so its card carries a 只存在本地 badge and the 查看原帖 link is the way to go save it in Threads too). The category/tags/note come from the 分类卡片 the user filled in (or 未分类 with no tags when they chose to leave it for AI suggestions); a named category must already exist. The special_posts row is marked kept so the post is never offered again; if the post is already in the saved archive, no duplicate is inserted.",
    request: z.object({
      id: z.number().int().positive(),
      category: z.string().trim().min(1).max(60).default("未分类"),
      tags: z.array(z.string().trim().min(1).max(30)).max(12).default([]),
      note: z.string().max(2000).default(""),
    }),
    response: z.object({ ok: z.literal(true), savedId: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; savedId: number }> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.specialPosts).where(eq(schema.specialPosts.id, args.id));
      const row = rows[0];
      if (!row) throw new Error("这条帖子已经不在特别关注里了（可能已经被处理过），刷新一下看看");
      const catRows = await db.select().from(schema.categories);
      const isSystem = args.category === "未分类" || args.category === "已不可见";
      if (!isSystem && !catRows.some((c) => c.name === args.category)) {
        throw new Error(`分类「${args.category}」已经不存在了，请重新选一个分类`);
      }
      const saved = await db.select().from(schema.savedPosts);
      const dup = saved.find((r) => r.mediaId === row.mediaId);
      const now = new Date();
      let savedId: number;
      if (dup) {
        savedId = dup.id;
      } else {
        const inserted = await db.insert(schema.savedPosts).values({
          mediaId: row.mediaId,
          caption: row.caption,
          authorUsername: row.authorUsername,
          authorName: row.authorName,
          authorBio: row.authorBio,
          authorAvatarUrl: row.authorAvatarUrl,
          authorAvatarBlobKey: row.authorAvatarBlobKey,
          authorFollowerCount: row.authorFollowerCount,
          mediaType: row.mediaType,
          likeCount: row.likeCount,
          postUrl: row.postUrl,
          postCreatedAt: row.postCreatedAt,
          hashtags: row.hashtags,
          continuation: row.continuation,
          continuationSegments: row.continuationSegments,
          pinnedComment: row.pinnedComment,
          topComments: row.topComments,
          commentTotal: row.commentTotal,
          commentsFetchedAt: row.commentsFetchedAt,
          category: args.category,
          tags: JSON.stringify([...new Set(args.tags)]),
          note: args.note,
          isRead: 0,
          isStarred: 0,
          isArchived: 0,
          isGone: 0,
          isLocalOnly: 1,
          archivedAt: now,
          lastSeenInThreadsAt: now,
          fetchedAt: now,
          updatedAt: now,
        }).returning({ id: schema.savedPosts.id });
        savedId = inserted[0]?.id ?? 0;
      }
      await db.update(schema.specialPosts).set({ kept: 1, updatedAt: now }).where(eq(schema.specialPosts.id, row.id));
      ctx.invalidateQueries();
      return { ok: true, savedId };
    },
  }),

  discardSpecialPost: defineAction({
    description: "Discards one pending 特别关注 post: the row is deleted immediately and the post never comes back (the author's lastSeenMediaId has already moved past it). Used by the 不收藏 button — the user decided on the spot not to keep this post in the workspace.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.specialPosts).where(eq(schema.specialPosts.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  ingestSpecialPosts: defineAction({
    description: "Ingests the 特别关注 check results reported by the sync task. Per author it stores the resolved profile (user id, name, avatar — downloaded to a content-hash blob copy — and follower count), stamps the check time, advances lastSeenMediaId to the newest post the task saw, or flags resolveFailed when the author could not be resolved to a Threads account. Authors are matched by their immutable numeric userId FIRST (the task reports watchedUsername — the username the author was listed under when the check started — plus the CURRENT username from the profile resolved by user id), so an author who renamed is still recognized as the same person; the stored username then rolls forward to the new one and their pending feed posts are re-pointed. Each check also runs profile-change detection against the stored snapshot: username, nickname, and avatar (compared by image-content hash, never by URL) — a difference records an old → new change and flags it unseen for the 特别关注 page, except the very first check for an author, which only records the baseline. New posts (original posts only, with the same comment enrichment as saved posts) are inserted as pending special_posts, skipping anything already in the saved archive (dedupe) or already known to the feed. Posts the task flags isReply (profile-threads mixes the author's self-reply chain segments in as standalone entries) are never inserted, and a flagged media_id deletes its still-pending feed row — cleanup for replies ingested before the flag existed. Reported permalinks (postUrl containing /post/) also repair the stored 查看原帖 URL of an already-known post (pending feed row or kept saved row) whose stored link is the non-resolving threads.net/t/<media_id> form — only the URL is rewritten, never content or user fields. Authors not on the watched list are ignored — sync never adds authors.",
    request: z.object({
      authors: z.array(z.object({
        // The username this author was listed under when the check
        // started (identity fallback when no userId is known yet).
        watchedUsername: z.string().max(100).default(""),
        // The author's CURRENT username from the resolved profile —
        // differs from watchedUsername exactly when they renamed.
        username: z.string().min(1).max(100),
        resolved: z.boolean().default(true),
        userId: z.string().max(40).nullable().default(null),
        name: z.string().max(200).default(""),
        avatarUrl: z.string().max(2000).nullable().default(null),
        followerCount: z.number().int().min(0).default(0),
        lastSeenMediaId: z.string().max(100).nullable().default(null),
      })).max(50).default([]),
      posts: z.array(ingestPostItemSchema).max(100).default([]),
    }),
    response: z.object({ ok: z.literal(true), inserted: z.number(), authorsUpdated: z.number(), removedReplies: z.number(), urlsFixed: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; inserted: number; authorsUpdated: number; removedReplies: number; urlsFixed: number }> {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const watched = await db.select().from(schema.watchedAuthors);
      const watchedByLower = new Map(watched.map((w) => [w.username.toLowerCase(), w]));
      const watchedByUserId = new Map(
        watched.filter((w) => w.userId).map((w) => [w.userId as string, w]),
      );

      // Avatar copies for the new posts' authors (same
      // avatars/<username>.jpg keys as everywhere). Watched authors'
      // own profile avatars are downloaded separately below, under
      // content-hash keys, so change detection can compare image
      // content and old avatars survive.
      const avatarJobs = new Map<string, string>();
      for (const p of args.posts) if (p.authorAvatarUrl) avatarJobs.set(p.authorUsername, p.authorAvatarUrl);
      const avatarBlobKeyByUsername = await fetchAvatarBlobs(ctx, avatarJobs);

      let authorsUpdated = 0;
      const renames: { from: string; to: string; name: string }[] = [];
      const stmts: BatchItem<"sqlite">[] = [];
      for (const a of args.authors) {
        // Identity: numeric user id first (rename-proof), then the
        // username the author was listed under, then the reported
        // current username.
        const w = (a.userId ? watchedByUserId.get(a.userId) : undefined)
          ?? (a.watchedUsername ? watchedByLower.get(a.watchedUsername.toLowerCase()) : undefined)
          ?? watchedByLower.get(a.username.toLowerCase());
        if (!w) continue; // not on the list (removed since the sync started) — never add from sync
        authorsUpdated += 1;
        if (!a.resolved) {
          stmts.push(
            db.update(schema.watchedAuthors)
              .set({ resolveFailed: 1, lastCheckedAt: now })
              .where(eq(schema.watchedAuthors.id, w.id)),
          );
          continue;
        }
        const avatar = a.avatarUrl ? await downloadAvatarVersioned(ctx, a.avatarUrl) : null;
        // Authors whose stored avatar predates hash recording (seeded
        // mutable avatars/<username>.jpg copy, avatar_hash empty):
        // recover the stored picture's hash from its blob bytes so an
        // avatar-only change is still detected this check instead of
        // silently rolling the chip's avatar forward with no change
        // record (which left the dialog's new-avatar block stale).
        const storedAvatarHash = avatar && w.avatarHash === null && w.avatarBlobKey
          ? await hashStoredAvatarBlob(ctx, w.avatarBlobKey)
          : null;
        const { patch, renamedFrom } = buildWatchedProfilePatch(w, {
          username: a.username,
          name: a.name,
          userId: a.userId,
          followerCount: a.followerCount,
          avatarUrl: a.avatarUrl,
          avatar,
          storedAvatarHash,
        }, now);
        if (renamedFrom) renames.push({ from: renamedFrom, to: a.username, name: a.name || w.name });
        stmts.push(
          db.update(schema.watchedAuthors)
            .set({ ...patch, lastSeenMediaId: a.lastSeenMediaId ?? w.lastSeenMediaId, lastCheckedAt: now })
            .where(eq(schema.watchedAuthors.id, w.id)),
        );
      }

      const saved = await db.select().from(schema.savedPosts);
      const savedMediaIds = new Set(saved.map((r) => r.mediaId));
      const existingSpecial = await db.select().from(schema.specialPosts);
      const knownSpecial = new Set(existingSpecial.map((r) => r.mediaId));
      // A renamed author's still-pending feed posts carry the old
      // @username: re-point them at the new one so the feed, the
      // author dialog, and a later 取消特别关注 all keep matching the
      // same person. (Saved posts are historical snapshots and keep
      // the username they were saved under.)
      for (const rn of renames) {
        for (const p of existingSpecial) {
          if (p.kept === 0 && p.authorUsername.toLowerCase() === rn.from.toLowerCase()) {
            stmts.push(
              db.update(schema.specialPosts)
                .set({ authorUsername: rn.to, authorName: rn.name, updatedAt: now })
                .where(eq(schema.specialPosts.id, p.id)),
            );
          }
        }
      }
      // Permalink repair + reply cleanup for rows stored by earlier
      // syncs. Two stored-data defects are corrected here, driven by
      // what the task reports in this batch (user reports 2026-12-05):
      // (1) 特别关注 posts ingested before today carry the
      // profile-threads `url` field — https://www.threads.net/t/<numeric
      // media_id> — which resolves to a generic Threads shell page,
      // NOT the post, so 查看原帖 never landed on the right post. The
      // canonical link is media_permalink (…/@user/post/<code>). When a
      // reported post's permalink differs from the stored URL of the
      // same media_id (pending feed row or an already-kept saved row),
      // ONLY the URL is rewritten — content and user fields are never
      // touched by a repair.
      // (2) Replies the old task prompt let through (it wrongly claimed
      // profile-threads returns originals only) may still sit in the
      // pending feed; a post the task now flags isReply deletes its
      // still-pending row instead of being filed.
      const specialByMediaId = new Map(existingSpecial.map((r) => [r.mediaId, r]));
      const savedByMediaId = new Map(saved.map((r) => [r.mediaId, r]));
      let removedReplies = 0;
      let urlsFixed = 0;
      for (const p of args.posts) {
        if (p.postUrl.includes("/post/")) {
          const sp = specialByMediaId.get(p.mediaId);
          if (sp && sp.postUrl !== p.postUrl) {
            stmts.push(
              db.update(schema.specialPosts)
                .set({ postUrl: p.postUrl, updatedAt: now })
                .where(eq(schema.specialPosts.id, sp.id)),
            );
            urlsFixed += 1;
          }
          const sv = savedByMediaId.get(p.mediaId);
          if (sv && sv.postUrl !== p.postUrl) {
            stmts.push(
              db.update(schema.savedPosts)
                .set({ postUrl: p.postUrl, updatedAt: now })
                .where(eq(schema.savedPosts.id, sv.id)),
            );
            urlsFixed += 1;
          }
        }
        if (!p.isReply) continue;
        const sp = specialByMediaId.get(p.mediaId);
        if (sp && sp.kept === 0) {
          stmts.push(db.delete(schema.specialPosts).where(eq(schema.specialPosts.id, sp.id)));
          knownSpecial.delete(p.mediaId);
          removedReplies += 1;
        }
      }
      let inserted = 0;
      for (const p of args.posts) {
        // Replies are never filed as new feed posts: the feed carries
        // the author's original posts only (a self-reply already lives
        // on its parent post as a 贴主追加 segment).
        if (p.isReply) continue;
        // Dedupe: already saved in the workspace (the user saved it in
        // Threads) or already known to the feed — never offer twice.
        if (savedMediaIds.has(p.mediaId) || knownSpecial.has(p.mediaId)) continue;
        const f = buildIngestFields(p, now);
        stmts.push(
          db.insert(schema.specialPosts).values({
            mediaId: p.mediaId,
            caption: p.caption,
            authorUsername: p.authorUsername,
            authorName: p.authorName,
            authorBio: p.authorBio,
            authorAvatarUrl: p.authorAvatarUrl,
            authorAvatarBlobKey: avatarBlobKeyByUsername.get(p.authorUsername) ?? null,
            authorFollowerCount: p.authorFollowerCount,
            mediaType: p.mediaType,
            likeCount: p.likeCount,
            postUrl: p.postUrl,
            postCreatedAt: f.createdAt,
            hashtags: JSON.stringify(p.hashtags),
            continuation: f.continuation,
            continuationSegments: f.continuationSegments,
            pinnedComment: f.pinnedComment,
            topComments: f.topComments,
            commentTotal: f.commentTotal,
            commentsFetchedAt: f.commentsFetchedAt,
            kept: 0,
            fetchedAt: now,
            updatedAt: now,
          }).onConflictDoNothing(),
        );
        inserted += 1;
      }
      const [first, ...rest] = stmts;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { ok: true, inserted, authorsUpdated, removedReplies, urlsFixed };
    },
  }),

  ingestSavedPosts: defineAction({
    description: "Ingests Threads saved posts fetched by the refresh task into the local archive. NEW posts are inserted with everything the sync fetched for them — caption, like count, actual comment total, top comments under the inclusion rule (simply the top 3 by like count), the author's self-reply continuation segments (any standalone direct reply by the post author counts as a 贴主追加 segment; the author's replies to other people's comments do not), the pinned comment, and a local blob copy of the author's avatar. EXISTING (historical) posts are left untouched: sync no longer refreshes their like counts, comment totals or comments in the background, because those numbers were already fetched when the post was first synced — the refresh task only sends new posts, and any already-known media_id in a batch is counted as skipped without overwriting stored stats or enrichment. User organization fields and the isGone flag are never touched by ingest; a post enters 已不可见 only when the user marks it after a failed 查看原帖 click. The legacy syncComplete field is accepted for compatibility and ignored. When the batch carries accountProfile (the sync account's own profile, resolved by its numeric user id), it is upserted into account_profile — the footer author credit — with a local blob copy of the avatar.",
    request: z.object({
      accountUsername: z.string().max(100).default(""),
      totalFromThreads: z.number().int().min(0).default(0),
      syncComplete: z.boolean().default(false),
      // The sync account's OWN current profile, resolved by its numeric
      // user id during step 1 of the sync — stored into account_profile
      // so the footer author credit follows renames / avatar changes.
      // Null when the task could not resolve it (the stored profile is
      // then left untouched).
      accountProfile: accountProfileInputSchema.nullable().default(null),
      posts: z.array(ingestPostItemSchema).max(100),
    }),
    response: z.object({ ok: z.literal(true), inserted: z.number(), updated: z.number(), total: z.number(), goneFromThreads: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; inserted: number; updated: number; total: number; goneFromThreads: number }> {
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.savedPosts);
      const existingByMediaId = new Map(existing.map((r) => [r.mediaId, r]));
      let inserted = 0;
      let updated = 0;
      const now = new Date();

      // Avatar copies: the Threads profile-pic CDN URL is signed and expires
      // within days, so download the bytes once per author per sync and keep
      // them as a local blob. Best-effort: any failure leaves the row
      // without a local copy and its avatar renders as the letter
      // fallback — the remote URL is never rendered (see ownedAvatarUrl).
      const avatarJobs = new Map<string, string>();
      for (const p of args.posts) {
        if (p.authorAvatarUrl) avatarJobs.set(p.authorUsername, p.authorAvatarUrl);
      }
      const avatarBlobKeyByUsername = await fetchAvatarBlobs(ctx, avatarJobs);

      const stmts: BatchItem<"sqlite">[] = [];
      for (const p of args.posts) {
        const f = buildIngestFields(p, now);
        const avatarBlobKey = avatarBlobKeyByUsername.get(p.authorUsername) ?? null;
        const prev = existingByMediaId.get(p.mediaId);
        if (prev) {
          // Historical posts are frozen at their first-sync values: no
          // background refresh of like counts, follower counts, comment
          // totals or comments (user decision 2026-12-03 — those numbers
          // were already pulled when the post was first synced). The
          // refresh task only sends new posts, so a known media_id here
          // is just overlap from paging; count it as seen, change nothing.
          updated += 1;
        } else {
          stmts.push(
            db.insert(schema.savedPosts).values({
              mediaId: p.mediaId,
              caption: p.caption,
              authorUsername: p.authorUsername,
              authorName: p.authorName,
              authorBio: p.authorBio,
              authorAvatarUrl: p.authorAvatarUrl,
              authorAvatarBlobKey: avatarBlobKey,
              authorFollowerCount: p.authorFollowerCount,
              mediaType: p.mediaType,
              likeCount: p.likeCount,
              postUrl: p.postUrl,
              postCreatedAt: f.createdAt,
              hashtags: JSON.stringify(p.hashtags),
              continuation: f.continuation,
              continuationSegments: f.continuationSegments,
              pinnedComment: f.pinnedComment,
              topComments: f.topComments,
              commentTotal: f.commentTotal,
              commentsFetchedAt: f.commentsFetchedAt,
              category: "未分类",
              tags: "[]",
              note: "",
              isRead: 0,
              isStarred: 0,
              isArchived: 0,
              isGone: 0,
              isLocalOnly: 0,
              archivedAt: now,
              lastSeenInThreadsAt: now,
              fetchedAt: now,
              updatedAt: now,
            }),
          );
          inserted += 1;
        }
      }
      const syncPatch: Partial<typeof schema.syncState.$inferInsert> = {
        lastSyncedAt: now,
        lastStatus: "ok",
        syncStartedAt: null,
        totalFromThreads: args.totalFromThreads,
        accountUsername: args.accountUsername || null,
      };
      // No completeness marker any more: sync never infers that a post
      // is gone, so lastCompleteSyncAt is never advanced (the column
      // stays for legacy rows only). 已不可见 membership comes solely
      // from the user-confirmed isGone flag.
      stmts.push(
        db.update(schema.syncState).set(syncPatch).where(eq(schema.syncState.id, 1)),
      );
      const [first, ...rest] = stmts;
      if (first) await db.batch([first, ...rest]);
      // Every sync also rolls the account's own profile forward (the
      // footer author credit is keyed by the numeric user id, so this
      // is what keeps it current after a rename or avatar change).
      if (args.accountProfile) {
        await upsertAccountProfile(ctx, args.accountProfile);
      }
      const allRows = await db.select().from(schema.savedPosts);
      const goneFromThreads = allRows.filter((r) => isGoneFromThreads(r)).length;
      ctx.invalidateQueries();
      return { ok: true, inserted, updated, total: allRows.length, goneFromThreads };
    },
  }),

  seedTestData: defineAction({
    description: "Seeds the workspace's DEMO MODE — the populated state a first deployment ships with (and what is published to GitHub as the project's initial demo). Wipes ALL local workspace data (saved posts, pending AI suggestions, 特别关注 authors and feed posts, categories, account/footer profile, sync state, and every stored avatar blob — same sweep as resetToInitialState) and then fills every module with clearly-marked demo data at the user's explicit request: authors @fdcyume_test1–@fdcyume_test7 whose avatars are all the one user-supplied photo (a McFlurry cup with a red X, stored as the shared blob avatars/test-mcflurry.jpg), follower counts and bios; 10 saved posts spread over the 5 default categories plus 未分类， with varied media types, like counts, hashtags, tags, notes, starred / archived / user-confirmed-gone / local-only flags, 贴主追加 segments, pinned comments, and top-3-by-likes comments with realistic comment totals; 2 pending AI suggestions on uncategorized posts; 4 watched （特别关注） authors — one with an unseen profile change (old → new nickname + avatar) for the change dialog, one that could not be resolved; 3 pending 特别关注 feed posts plus one kept marker; and a healthy sync state. The footer account profile is NOT a test account: it is pinned to the workspace owner @fdcyume, anchored to their real numeric Threads user id 17841478291624655 (the user's own public identity, fixed at their explicit request), so the footer shows the owner and links to their real Threads homepage even in demo mode. Demo rows carry test-* media ids; the first refreshSavedPosts sync wipes them all and replaces them with the connected account's real saved posts (the pinned footer row survives). It never touches any Threads account and never starts a sync itself.",
    request: z.object({}),
    response: z.object({ ok: z.literal(true), savedPosts: z.number(), specialPosts: z.number(), watchedAuthors: z.number() }),
    async handler(ctx): Promise<{ ok: true; savedPosts: number; specialPosts: number; watchedAuthors: number }> {
      const db = ctx.db<typeof schema>();
      const now = new Date();

      // 1. Wipe everything, including every stored avatar blob, so no
      // real post, account name, or profile picture survives.
      const oldRows = await db.select().from(schema.savedPosts);
      const blobKeys = new Set<string>();
      for (const r of oldRows) if (r.authorAvatarBlobKey) blobKeys.add(r.authorAvatarBlobKey);
      try {
        const listed = await ctx.blobs.list("avatars/");
        for (const m of listed) blobKeys.add(m.key);
      } catch { /* listing is best-effort; row keys above are the main set */ }
      await db.delete(schema.pendingSuggestions);
      await db.delete(schema.savedPosts);
      await db.delete(schema.specialPosts);
      await db.delete(schema.watchedAuthors);
      await db.delete(schema.accountProfile);
      await db.delete(schema.categories);
      for (const key of blobKeys) {
        try { await ctx.blobs.delete(key); } catch { /* best-effort */ }
      }

      // 2. Categories: exactly the 5 defaults, like a first run.
      for (const name of ["AI工具", "学习干货", "职场成长", "生活灵感", "兴趣爱好"]) {
        await db.insert(schema.categories).values({ name, createdAt: now });
      }

      // 3. Test authors. Every test avatar is the one user-supplied
      // photo (see storeTestAvatar): all authors, fdcyume_test1's "old" avatar
      // in the profile-change record, and the footer owner share the
      // same blob key, per the user's 2026-12-05 request.
      type TestAuthor = { username: string; name: string; bio: string; followers: number; avatarKey: string };
      const authorSpecs: { username: string; name: string; bio: string; followers: number }[] = [
        { username: "fdcyume_test1", name: "fdcyume_test1", bio: "测试账号 1 号，专门发测试帖子。", followers: 1234 },
        { username: "fdcyume_test2", name: "fdcyume_test2", bio: "测试账号 2 号，分享学习类测试内容。", followers: 567 },
        { username: "fdcyume_test3", name: "fdcyume_test3", bio: "测试账号 3 号。", followers: 89 },
        { username: "fdcyume_test4", name: "fdcyume_test4", bio: "测试账号 4 号，长帖测试专用。", followers: 2026 },
        { username: "fdcyume_test5", name: "fdcyume_test5", bio: "测试账号 5 号。", followers: 42 },
        { username: "fdcyume_test6", name: "fdcyume_test6", bio: "测试账号 6 号，只在特别关注里出现。", followers: 321 },
        { username: "fdcyume_test7", name: "fdcyume_test7", bio: "", followers: 0 },
      ];
      const testAvatarKey = await storeTestAvatar(ctx);
      const authors = new Map<string, TestAuthor>();
      for (const spec of authorSpecs) {
        authors.set(spec.username, { username: spec.username, name: spec.name, bio: spec.bio, followers: spec.followers, avatarKey: testAvatarKey });
      }
      const test1OldAvatarKey = testAvatarKey;
      const ownerAvatarKey = testAvatarKey;

      const A = (username: string): TestAuthor => authors.get(username) as TestAuthor;
      const comment = (author: string, text: string, likeCount: number, postUrl: string) => ({
        authorUsername: author,
        authorName: A(author).name,
        text,
        likeCount,
        commentUrl: postUrl,
      });

      // 4. Saved posts: 2 per author fdcyume_test1–fdcyume_test5, covering categories,
      // media types, and every card state (starred / archived / gone /
      // local-only / uncategorized / with & without comments).
      type TestPost = {
        mediaId: string; author: string; caption: string; mediaType: string;
        likeCount: number; createdAt: string; hashtags: string[];
        segments: string[]; pinned: { author: string; text: string; likes: number } | null;
        comments: { author: string; text: string; likes: number }[]; commentTotal: number | null;
        category: string; tags: string[]; note: string;
        starred?: boolean; archived?: boolean; gone?: boolean; localOnly?: boolean;
      };
      const postSpecs: TestPost[] = [
        {
          mediaId: "test-media-001", author: "fdcyume_test1", mediaType: "TEXT_ONLY", likeCount: 128,
          caption: "【测试帖子】这是一个测试用的 AI 小工具介绍：把收藏的帖子自动分类、打标签。这条帖子带贴主追加、置顶评论和三条评论，用来测试卡片的完整展示。",
          createdAt: "2026-12-05T10:30:00+08:00", hashtags: ["测试", "AI工具"],
          segments: [
            "【贴主追加测试 1】补充说明：这个工具是测试数据里虚构的，不对应任何真实产品。",
            "【贴主追加测试 2】再补充一段：追加可以有多段，每段独立成段展示。",
          ],
          pinned: { author: "fdcyume_test1", text: "【置顶评论测试】这条是贴主置顶评论，单独用金色框展示。", likes: 66 },
          comments: [
            { author: "fdcyume_test2", text: "【评论测试】这条评论点赞最高，排在评论区第一条。", likes: 45 },
            { author: "fdcyume_test3", text: "【评论测试】第二条评论，点赞数居中。", likes: 30 },
            { author: "fdcyume_test4", text: "【评论测试】第三条评论，点赞最少但仍在前三条里。", likes: 12 },
          ],
          commentTotal: 15, category: "AI工具", tags: ["测试标签", "AI工具"], note: "这是一条测试备注。", starred: true,
        },
        {
          mediaId: "test-media-002", author: "fdcyume_test2", mediaType: "IMAGE", likeCount: 256,
          caption: "【测试帖子】分享一个测试用的学习方法：把要背的内容拆成小卡片，每天复习三轮。这是一条图片类型的测试帖子。",
          createdAt: "2026-12-04T21:15:00+08:00", hashtags: ["学习方法"],
          segments: [], pinned: null,
          comments: [
            { author: "fdcyume_test1", text: "【评论测试】这个方法我也在用，测试评论一条。", likes: 21 },
            { author: "fdcyume_test5", text: "【评论测试】图片帖子的评论测试。", likes: 9 },
            { author: "fdcyume_test3", text: "【评论测试】第三条，点赞个位数。", likes: 3 },
          ],
          commentTotal: 8, category: "学习干货", tags: ["学习方法"], note: "",
        },
        {
          mediaId: "test-media-003", author: "fdcyume_test3", mediaType: "TEXT_ONLY", likeCount: 37,
          caption: "【测试帖子】最近在测试怎么安排每天的学习计划：早上背单词，下午做题，晚上复盘。这条帖子故意留在未分类，上面挂着一条 AI 建议，用来测试建议的展示和接受。",
          createdAt: "2026-12-04T09:05:00+08:00", hashtags: [],
          segments: [], pinned: null,
          comments: [
            { author: "fdcyume_test4", text: "【评论测试】计划表测试评论。", likes: 6 },
            { author: "fdcyume_test2", text: "【评论测试】复盘很重要，测试评论第二条。", likes: 2 },
          ],
          commentTotal: 5, category: "未分类", tags: [], note: "",
        },
        {
          mediaId: "test-media-004", author: "fdcyume_test1", mediaType: "CAROUSEL", likeCount: 512,
          caption: "【测试帖子】图集类型测试：面试准备清单一共五张图，分别是简历、项目介绍、常见问题、模拟面试和复盘。这条用来测试图集类型标签。",
          createdAt: "2026-12-03T18:40:00+08:00", hashtags: ["面试", "职场"],
          segments: ["【贴主追加测试】图集的原图说明在第二张图后面，测试追加一段。"],
          pinned: null,
          comments: [
            { author: "fdcyume_test5", text: "【评论测试】清单很全，测试评论。", likes: 58 },
            { author: "fdcyume_test2", text: "【评论测试】模拟面试那张最有用。", likes: 34 },
            { author: "fdcyume_test3", text: "【评论测试】图集评论第三条。", likes: 17 },
          ],
          commentTotal: 20, category: "职场成长", tags: ["职场", "测试标签"], note: "",
        },
        {
          mediaId: "test-media-005", author: "fdcyume_test4", mediaType: "TEXT_ONLY", likeCount: 88,
          caption: "【测试帖子】周末去测试一个新展览，顺手记了几条生活灵感。这条帖子被标成了「原帖已不可见」，用来测试已不可见的角标和分类。",
          createdAt: "2026-12-02T14:20:00+08:00", hashtags: ["生活"],
          segments: [], pinned: null,
          comments: [
            { author: "fdcyume_test1", text: "【评论测试】展览评论测试。", likes: 11 },
            { author: "fdcyume_test2", text: "【评论测试】第二条。", likes: 5 },
            { author: "fdcyume_test5", text: "【评论测试】第三条。", likes: 1 },
          ],
          commentTotal: 3, category: "生活灵感", tags: ["灵感"], note: "", gone: true,
        },
        {
          mediaId: "test-media-006", author: "fdcyume_test5", mediaType: "TEXT_ONLY", likeCount: 64,
          caption: "【测试帖子】这条测试帖子被归档了，只在「已归档」里能看到，用来测试归档列表和归档页的删除按钮。",
          createdAt: "2026-12-01T20:00:00+08:00", hashtags: [],
          segments: [], pinned: null,
          comments: [
            { author: "fdcyume_test3", text: "【评论测试】归档帖子的评论。", likes: 4 },
          ],
          commentTotal: 1, category: "兴趣爱好", tags: ["归档测试"], note: "", archived: true,
        },
        {
          mediaId: "test-media-007", author: "fdcyume_test2", mediaType: "TEXT_ONLY", likeCount: 19,
          caption: "【测试帖子】试了一个测试用的 AI 写作小工具，能把长文缩成短摘要。这条也留在未分类，挂着另一条 AI 建议。",
          createdAt: "2026-11-30T11:11:00+08:00", hashtags: ["AI"],
          segments: [], pinned: null, comments: [], commentTotal: 0,
          category: "未分类", tags: [], note: "",
        },
        {
          mediaId: "test-media-008", author: "fdcyume_test3", mediaType: "IMAGE", likeCount: 999,
          caption: "【测试帖子】这条是从特别关注里收藏到工作台的测试帖子，只存在本地，卡片上会带「只存在本地」标记；同时它也是星标帖子，点赞数是测试数据里最高的。",
          createdAt: "2026-11-29T16:45:00+08:00", hashtags: ["效率"],
          segments: [], pinned: null,
          comments: [
            { author: "fdcyume_test1", text: "【评论测试】本地收藏帖子的评论，点赞最高。", likes: 120 },
            { author: "fdcyume_test4", text: "【评论测试】第二条评论。", likes: 77 },
            { author: "fdcyume_test2", text: "【评论测试】第三条评论。", likes: 40 },
          ],
          commentTotal: 30, category: "AI工具", tags: ["AI工具", "效率"], note: "", starred: true, localOnly: true,
        },
        {
          mediaId: "test-media-009", author: "fdcyume_test4", mediaType: "VIDEO", likeCount: 45,
          caption: "【测试帖子】这是一个长帖测试：正文第一段在这里，后面还有三段贴主追加，用来测试长帖的追加分段展示。",
          createdAt: "2026-11-28T08:30:00+08:00", hashtags: ["长帖测试"],
          segments: [
            "【贴主追加测试 1/3】长帖第二段，讲测试数据的组织方式。",
            "【贴主追加测试 2/3】长帖第三段，讲评论和点赞数的测试值。",
            "【贴主追加测试 3/3】长帖最后一段，测试到此结束。",
          ],
          pinned: { author: "fdcyume_test4", text: "【置顶评论测试】长帖的置顶评论，测试置顶和追加同时出现时的展示。", likes: 25 },
          comments: [
            { author: "fdcyume_test5", text: "【评论测试】长帖评论第一条。", likes: 15 },
            { author: "fdcyume_test1", text: "【评论测试】长帖评论第二条。", likes: 8 },
          ],
          commentTotal: 9, category: "学习干货", tags: ["长帖"], note: "长帖测试备注。",
        },
        {
          mediaId: "test-media-010", author: "fdcyume_test5", mediaType: "TEXT_ONLY", likeCount: 7,
          caption: "【测试帖子】一条最简单的未分类测试帖子：没有评论、没有标签、没有备注，用来测试空状态的展示。",
          createdAt: "2026-11-27T19:19:00+08:00", hashtags: [],
          segments: [], pinned: null, comments: [], commentTotal: 0,
          category: "未分类", tags: [], note: "",
        },
      ];

      const savedIdByMediaId = new Map<string, number>();
      for (const spec of postSpecs) {
        const author = A(spec.author);
        const postUrl = `https://www.threads.com/@${spec.author}/post/${spec.mediaId.toUpperCase()}`;
        const inserted = await db.insert(schema.savedPosts).values({
          mediaId: spec.mediaId,
          caption: spec.caption,
          authorUsername: author.username,
          authorName: author.name,
          authorBio: author.bio,
          authorAvatarUrl: null,
          authorAvatarBlobKey: author.avatarKey,
          authorFollowerCount: author.followers,
          mediaType: spec.mediaType,
          likeCount: spec.likeCount,
          postUrl,
          postCreatedAt: new Date(spec.createdAt),
          hashtags: JSON.stringify(spec.hashtags),
          continuation: spec.segments.join("\n\n"),
          continuationSegments: JSON.stringify(spec.segments),
          pinnedComment: spec.pinned ? JSON.stringify(comment(spec.pinned.author, spec.pinned.text, spec.pinned.likes, postUrl)) : null,
          topComments: JSON.stringify(spec.comments.map((c) => comment(c.author, c.text, c.likes, postUrl))),
          commentTotal: spec.commentTotal,
          commentsFetchedAt: now,
          category: spec.category,
          tags: JSON.stringify(spec.tags),
          note: spec.note,
          isRead: 0,
          isStarred: spec.starred ? 1 : 0,
          isArchived: spec.archived ? 1 : 0,
          isGone: spec.gone ? 1 : 0,
          isLocalOnly: spec.localOnly ? 1 : 0,
          archivedAt: now,
          lastSeenInThreadsAt: now,
          fetchedAt: now,
          updatedAt: now,
        }).returning({ id: schema.savedPosts.id });
        const newId = inserted[0]?.id;
        if (newId !== undefined) savedIdByMediaId.set(spec.mediaId, newId);
      }

      // 5. Pending AI suggestions on the two uncategorized posts that
      // were written to carry them, so the suggestion styling, the
      // summary-in-note flow, and 接受建议 all have something to show.
      const suggestionSpecs: { mediaId: string; category: string; tags: string[]; summary: string }[] = [
        { mediaId: "test-media-003", category: "学习干货", tags: ["测试建议", "学习方法"], summary: "这条测试帖子讲的是如何安排每天的学习计划。" },
        { mediaId: "test-media-007", category: "AI工具", tags: ["AI工具"], summary: "这条测试帖子介绍了一个测试用的 AI 写作小工具。" },
      ];
      for (const s of suggestionSpecs) {
        const postId = savedIdByMediaId.get(s.mediaId);
        if (postId === undefined) continue;
        await db.insert(schema.pendingSuggestions).values({
          postId, category: s.category, tags: JSON.stringify(s.tags), summary: s.summary, createdAt: now,
        }).onConflictDoNothing();
      }
      const sugRows = await db.select().from(schema.suggestionState).where(eq(schema.suggestionState.id, 1));
      if (sugRows.length === 0) {
        await db.insert(schema.suggestionState).values({ id: 1, status: "done", message: "已生成 2 条建议", updatedAt: now });
      } else {
        await db.update(schema.suggestionState).set({ status: "done", message: "已生成 2 条建议", updatedAt: now }).where(eq(schema.suggestionState.id, 1));
      }

      // 6. 特别关注 authors: fdcyume_test1 carries an unseen profile
      // change (nickname + avatar) so the darkened chip and the
      // old → new dialog have data; fdcyume_test7 could not be resolved.
      const test1 = A("fdcyume_test1");
      await db.insert(schema.watchedAuthors).values({
        username: "fdcyume_test1", name: "fdcyume_test1", userId: "900001",
        avatarBlobKey: test1.avatarKey, avatarUrl: null, followerCount: test1.followers,
        lastSeenMediaId: "test-special-001", lastCheckedAt: now, resolveFailed: 0,
        avatarHash: null, profileBaselineAt: now,
        hasUnseenChange: 1,
        changeOldUsername: "fdcyume_test1", changeOldName: "fdcyume_test1（旧昵称）", changeOldAvatarBlobKey: test1OldAvatarKey,
        changeNewUsername: "fdcyume_test1", changeNewName: "fdcyume_test1", changeNewAvatarBlobKey: test1.avatarKey,
        profileChangedAt: new Date("2026-12-05T09:00:00+08:00"),
        createdAt: new Date("2026-12-01T10:00:00+08:00"),
      });
      await db.insert(schema.watchedAuthors).values({
        username: "fdcyume_test2", name: "fdcyume_test2", userId: "900002",
        avatarBlobKey: A("fdcyume_test2").avatarKey, avatarUrl: null, followerCount: A("fdcyume_test2").followers,
        lastSeenMediaId: "test-special-002", lastCheckedAt: now, resolveFailed: 0,
        avatarHash: null, profileBaselineAt: now, hasUnseenChange: 0,
        createdAt: new Date("2026-12-02T10:00:00+08:00"),
      });
      await db.insert(schema.watchedAuthors).values({
        username: "fdcyume_test6", name: "fdcyume_test6", userId: "900006",
        avatarBlobKey: A("fdcyume_test6").avatarKey, avatarUrl: null, followerCount: A("fdcyume_test6").followers,
        lastSeenMediaId: "test-special-003", lastCheckedAt: now, resolveFailed: 0,
        avatarHash: null, profileBaselineAt: now, hasUnseenChange: 0,
        createdAt: new Date("2026-12-03T10:00:00+08:00"),
      });
      await db.insert(schema.watchedAuthors).values({
        username: "fdcyume_test7", name: "", userId: null,
        avatarBlobKey: A("fdcyume_test7").avatarKey, avatarUrl: null, followerCount: 0,
        lastSeenMediaId: null, lastCheckedAt: now, resolveFailed: 1,
        avatarHash: null, profileBaselineAt: null, hasUnseenChange: 0,
        createdAt: new Date("2026-12-04T10:00:00+08:00"),
      });

      // 7. 特别关注 feed: three pending posts awaiting a keep/discard
      // decision, plus the kept marker for the saved local-only post.
      type TestSpecial = {
        mediaId: string; author: string; caption: string; mediaType: string;
        likeCount: number; createdAt: string; segments: string[];
        pinned: { author: string; text: string; likes: number } | null;
        comments: { author: string; text: string; likes: number }[]; commentTotal: number | null;
        kept: boolean;
      };
      const specialSpecs: TestSpecial[] = [
        {
          mediaId: "test-special-001", author: "fdcyume_test1", mediaType: "TEXT_ONLY", likeCount: 77,
          caption: "【特别关注测试帖】fdcyume_test1 的一条新帖，还在特别关注里等你决定收藏还是不收藏，带评论和贴主追加。",
          createdAt: "2026-12-05T08:12:00+08:00",
          segments: ["【贴主追加测试】特别关注新帖的追加段。"],
          pinned: null,
          comments: [
            { author: "fdcyume_test3", text: "【评论测试】特别关注新帖的评论第一条。", likes: 18 },
            { author: "fdcyume_test2", text: "【评论测试】特别关注新帖的评论第二条。", likes: 7 },
          ],
          commentTotal: 6, kept: false,
        },
        {
          mediaId: "test-special-002", author: "fdcyume_test2", mediaType: "IMAGE", likeCount: 33,
          caption: "【特别关注测试帖】fdcyume_test2 的新帖测试，图片类型，等你决定要不要收藏到工作台。",
          createdAt: "2026-12-04T22:03:00+08:00",
          segments: [], pinned: null,
          comments: [
            { author: "fdcyume_test1", text: "【评论测试】这条新帖的唯一评论。", likes: 5 },
          ],
          commentTotal: 2, kept: false,
        },
        {
          mediaId: "test-special-003", author: "fdcyume_test6", mediaType: "TEXT_ONLY", likeCount: 12,
          caption: "【特别关注测试帖】fdcyume_test6 的第一条帖子，带一条置顶评论，用来测试特别关注卡片的置顶展示。",
          createdAt: "2026-12-03T12:30:00+08:00",
          segments: [],
          pinned: { author: "fdcyume_test6", text: "【置顶评论测试】特别关注帖子的置顶评论。", likes: 9 },
          comments: [
            { author: "fdcyume_test4", text: "【评论测试】fdcyume_test6 帖子的评论。", likes: 3 },
          ],
          commentTotal: 4, kept: false,
        },
        {
          mediaId: "test-media-008", author: "fdcyume_test3", mediaType: "IMAGE", likeCount: 999,
          caption: "【测试帖子】这条是从特别关注里收藏到工作台的测试帖子，只存在本地，卡片上会带「只存在本地」标记；同时它也是星标帖子，点赞数是测试数据里最高的。",
          createdAt: "2026-11-29T16:45:00+08:00",
          segments: [], pinned: null, comments: [], commentTotal: 30, kept: true,
        },
      ];
      for (const spec of specialSpecs) {
        const author = A(spec.author);
        const postUrl = `https://www.threads.com/@${spec.author}/post/${spec.mediaId.toUpperCase()}`;
        await db.insert(schema.specialPosts).values({
          mediaId: spec.mediaId,
          caption: spec.caption,
          authorUsername: author.username,
          authorName: author.name,
          authorBio: author.bio,
          authorAvatarUrl: null,
          authorAvatarBlobKey: author.avatarKey,
          authorFollowerCount: author.followers,
          mediaType: spec.mediaType,
          likeCount: spec.likeCount,
          postUrl,
          postCreatedAt: new Date(spec.createdAt),
          hashtags: "[]",
          continuation: spec.segments.join("\n\n"),
          continuationSegments: JSON.stringify(spec.segments),
          pinnedComment: spec.pinned ? JSON.stringify(comment(spec.pinned.author, spec.pinned.text, spec.pinned.likes, postUrl)) : null,
          topComments: JSON.stringify(spec.comments.map((c) => comment(c.author, c.text, c.likes, postUrl))),
          commentTotal: spec.commentTotal,
          commentsFetchedAt: now,
          kept: spec.kept ? 1 : 0,
          fetchedAt: now,
          updatedAt: now,
        }).onConflictDoNothing();
      }

      // 8. Footer account profile + sync state, so the page reads as a
      // healthy, just-synced demo workspace. The footer profile is the
      // workspace OWNER pinned by their real numeric user id (@fdcyume,
      // 17841478291624655) — not a test account — so the footer credit
      // and its link to the owner's real Threads homepage stay fixed
      // in demo mode and across the demo wipe on first sync.
      await db.insert(schema.accountProfile).values({
        id: 1, username: "fdcyume", name: "fdcyume", userId: "17841478291624655",
        avatarBlobKey: ownerAvatarKey, avatarUrl: null, followerCount: 100, updatedAt: now,
      });
      const syncRows = await db.select().from(schema.syncState).where(eq(schema.syncState.id, 1));
      const syncValues = {
        lastSyncedAt: now, lastCompleteSyncAt: null, syncStartedAt: null,
        lastStatus: "ok", totalFromThreads: postSpecs.length, accountUsername: "fdcyume",
      };
      if (syncRows.length === 0) {
        await db.insert(schema.syncState).values({ id: 1, ...syncValues });
      } else {
        await db.update(schema.syncState).set(syncValues).where(eq(schema.syncState.id, 1));
      }

      ctx.invalidateQueries();
      return { ok: true, savedPosts: postSpecs.length, specialPosts: specialSpecs.filter((s) => !s.kept).length, watchedAuthors: 4 };
    },
  }),

  replaceTestAvatars: defineAction({
    description: "Points every test author's avatar at the one user-supplied photo (a McFlurry cup with a red X drawn on it, provided by the user on 2026-12-05): stores the embedded JPEG as the shared blob avatars/test-mcflurry.jpg and re-points the avatar blob key of every saved post, every 特别关注 feed post, every watched author (including the profile-change record's old and new avatar snapshots), and the footer account profile. Only rows whose current avatar key is one of the generated test SVG avatars (avatars/test-*.svg) or that shared key are touched — real synced avatars are never overwritten. Nothing else about the rows changes.",
    request: z.object({}),
    response: z.object({ ok: z.literal(true), updated: z.number() }),
    async handler(ctx): Promise<{ ok: true; updated: number }> {
      const db = ctx.db<typeof schema>();
      const key = await storeTestAvatar(ctx);
      const isTestAvatarKey = (k: string | null): boolean =>
        k !== null && (k === TEST_AVATAR_BLOB_KEY || (k.startsWith("avatars/test-") && k.endsWith(".svg")));
      let updated = 0;

      const saved = await db.select().from(schema.savedPosts);
      for (const r of saved) {
        if (isTestAvatarKey(r.authorAvatarBlobKey) && r.authorAvatarBlobKey !== key) {
          await db.update(schema.savedPosts).set({ authorAvatarBlobKey: key }).where(eq(schema.savedPosts.id, r.id));
          updated++;
        }
      }
      const special = await db.select().from(schema.specialPosts);
      for (const r of special) {
        if (isTestAvatarKey(r.authorAvatarBlobKey) && r.authorAvatarBlobKey !== key) {
          await db.update(schema.specialPosts).set({ authorAvatarBlobKey: key }).where(eq(schema.specialPosts.id, r.id));
          updated++;
        }
      }
      const watched = await db.select().from(schema.watchedAuthors);
      for (const r of watched) {
        const patch: { avatarBlobKey?: string; changeOldAvatarBlobKey?: string; changeNewAvatarBlobKey?: string } = {};
        if (isTestAvatarKey(r.avatarBlobKey) && r.avatarBlobKey !== key) patch.avatarBlobKey = key;
        if (isTestAvatarKey(r.changeOldAvatarBlobKey) && r.changeOldAvatarBlobKey !== key) patch.changeOldAvatarBlobKey = key;
        if (isTestAvatarKey(r.changeNewAvatarBlobKey) && r.changeNewAvatarBlobKey !== key) patch.changeNewAvatarBlobKey = key;
        if (Object.keys(patch).length > 0) {
          await db.update(schema.watchedAuthors).set(patch).where(eq(schema.watchedAuthors.id, r.id));
          updated++;
        }
      }
      const profiles = await db.select().from(schema.accountProfile);
      for (const r of profiles) {
        if (isTestAvatarKey(r.avatarBlobKey) && r.avatarBlobKey !== key) {
          await db.update(schema.accountProfile).set({ avatarBlobKey: key }).where(eq(schema.accountProfile.id, r.id));
          updated++;
        }
      }

      ctx.invalidateQueries();
      return { ok: true, updated };
    },
  }),

  resetToInitialState: defineAction({
    description: "Wipes ALL local data and returns the workspace to its first-run state: deletes every saved post, pending AI suggestion, 特别关注 author and pending 特别关注 post, deletes all stored author-avatar blobs, resets categories to exactly the 5 defaults (AI工具 / 学习干货 / 职场成长 / 生活灵感 / 兴趣爱好), resets the sync state to never-synced with no account username stored, deletes the stored account (footer author) profile, and resets the AI suggestion state to idle. It never starts a sync and never touches any Threads account — after a reset the workspace stays empty until the user manually syncs with their own connected Threads account. Used before publishing/sharing the project so no saved posts, account name, or other personal data remain.",
    request: z.object({}),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      // Collect avatar blob keys before the rows go, and also sweep any
      // avatar blobs no longer referenced (orphans from posts deleted
      // earlier) so no personal images survive the reset.
      const rows = await db.select().from(schema.savedPosts);
      const blobKeys = new Set<string>();
      for (const r of rows) if (r.authorAvatarBlobKey) blobKeys.add(r.authorAvatarBlobKey);
      try {
        const listed = await ctx.blobs.list("avatars/");
        for (const m of listed) blobKeys.add(m.key);
      } catch { /* listing is best-effort; row keys above are the main set */ }

      await db.delete(schema.pendingSuggestions);
      await db.delete(schema.savedPosts);
      await db.delete(schema.specialPosts);
      await db.delete(schema.watchedAuthors);
      await db.delete(schema.accountProfile);
      await db.delete(schema.categories);
      const now = new Date();
      for (const name of ["AI工具", "学习干货", "职场成长", "生活灵感", "兴趣爱好"]) {
        await db.insert(schema.categories).values({ name, createdAt: now });
      }
      const syncRows = await db.select().from(schema.syncState).where(eq(schema.syncState.id, 1));
      if (syncRows.length === 0) {
        await db.insert(schema.syncState).values({
          id: 1, lastSyncedAt: null, lastCompleteSyncAt: null, syncStartedAt: null,
          lastStatus: "never", totalFromThreads: 0, accountUsername: null,
        });
      } else {
        await db.update(schema.syncState)
          .set({ lastSyncedAt: null, lastCompleteSyncAt: null, syncStartedAt: null, lastStatus: "never", totalFromThreads: 0, accountUsername: null })
          .where(eq(schema.syncState.id, 1));
      }
      const sugRows = await db.select().from(schema.suggestionState).where(eq(schema.suggestionState.id, 1));
      if (sugRows.length > 0) {
        await db.update(schema.suggestionState)
          .set({ status: "idle", message: "", updatedAt: now })
          .where(eq(schema.suggestionState.id, 1));
      }
      for (const key of blobKeys) {
        try { await ctx.blobs.delete(key); } catch { /* best-effort */ }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveAccountProfile: defineAction({
    description: "Stores the workspace owner's own Threads profile, reported by the background task that refreshAccountProfile starts (the regular sync stores the same profile through ingestSavedPosts' accountProfile field). The profile is the one resolved BY the account's immutable numeric user id, so the stored username / nickname / avatar always describe the same person even after a rename; the avatar is downloaded to a content-hash blob copy because the CDN URL expires. Upserts the single account_profile row that backs the footer 「作者：(头像) @用户名」 credit. A report with resolved=false stores nothing.",
    request: z.object({
      resolved: z.boolean().default(true),
      profile: accountProfileInputSchema.nullable().default(null),
    }),
    response: z.object({ ok: z.literal(true), updated: z.boolean() }),
    async handler(ctx, args): Promise<{ ok: true; updated: boolean }> {
      if (!args.resolved || !args.profile) return { ok: true, updated: false };
      await upsertAccountProfile(ctx, args.profile);
      ctx.invalidateQueries();
      return { ok: true, updated: true };
    },
  }),

  refreshAccountProfile: defineAction({
    description: "Starts a small background task that refreshes the workspace owner's own Threads profile (the footer author credit) BY numeric user id: it lists the connected account, resolves the account's current profile with user-profile --user-id <stored user id> (falling back to the id from the accounts list on first resolution, which IS the account's user id), and stores the result through saveAccountProfile — username, nickname, follower count, and a local blob copy of the avatar. The page calls this once when no profile is stored yet; afterwards every regular sync keeps the profile current through ingestSavedPosts. Returns immediately; the footer updates when the task reports back.",
    request: z.object({}),
    response: z.object({ started: z.boolean(), message: z.string() }),
    async handler(ctx): Promise<{ started: boolean; message: string }> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.accountProfile).where(eq(schema.accountProfile.id, 1));
      const stored = rows[0];
      const task = [
        "任务：更新「Threads 收藏夹」页脚展示的作者资料（账号本人资料）。只做这一件事，不要拉收藏、不要拉帖子。",
        "",
        stored?.userId
          ? `账号本人的数字 user_id（已存）：${stored.userId}。认人只认这个 ID，不要按用户名认人——用户名可能已经改了。`
          : "账号本人的数字 user_id 还没存过：用第 1 步 accounts 返回的 id 作为 user_id（那就是账号本人的数字用户 ID）。",
        "",
        "步骤：",
        "1. 运行 `/opt/hatch/bin/threads-cli accounts` 拿到已连接账号的 id（只有一个账号时直接用它；没有账号就停止并说明未连接）。",
        "2. 运行 `/opt/hatch/bin/threads-cli user-profile --account-id <id> --user-id <user_id>` 按数字 ID 解析账号本人当前资料，从返回的 profiles 里取 user_id 一致的那位，拿到他现在的 username、name、profile_pic_url、follower_count。返回里没有 profiles 时，改用 accounts 给的 username 运行 `user-profile --account-id <id> --username <username>` 兜底一次。",
        "3. 调用本 artifact 的 saveAccountProfile 动作保存：resolved=true，profile 填 {userId: 第 2 步取到的 user_id（字符串）, username: 当前 username, name, avatarUrl: profile_pic_url（没有则 null）, followerCount}。两种方式都解析不到时，调用 saveAccountProfile 时 resolved 填 false、profile 填 null。",
        "4. 保存成功后简短汇报更新到的 @username 即可。",
      ].join("\n");
      const result = await ctx.agent.spawnTask(task, {
        expectsAction: "saveAccountProfile",
        dedupeKey: `threads-account-profile-${Date.now()}`,
      });
      if (!result.ok) {
        return { started: false, message: "作者资料更新任务启动失败，请稍后再试" };
      }
      return { started: true, message: "正在后台按你的用户 ID 更新作者资料，约 1 分钟后刷新页面查看" };
    },
  }),

  refreshSavedPosts: defineAction({
    description: "Starts a background sync via threads-cli with two parts. (1) Threads saved posts: only NEW saved posts are pulled — it pages the saved list (newest first) until a whole page is already archived, fetches each new post's like count and comments at that first sync (the numbers are stored then and never refreshed in the background afterwards), and ingests only the new posts. Historical posts' like counts and comment counts are NOT re-fetched or updated, and there is no batch detection of posts that disappeared from Threads: a post enters 已不可见 only when the user clicks 查看原帖, finds it cannot be opened, and confirms marking it. (2) 特别关注 check: for each author on the user's special-follow list (and ONLY those authors — never the whole Threads following list), the task resolves the author's CURRENT profile by their immutable numeric user id whenever one is stored (user-profile --user-id, so a renamed author is still found; --username is only the fallback / first-resolution path), pulls the author's latest posts via profile-threads — which in reality mixes in the author's replies and self-reply chain segments as standalone entries, so the task cross-checks profile-replies plus the comment ids of the fetched page to flag replies (isReply) and only original posts are ingested as new feed posts (flagged replies instead clean up any still-pending reply row an older sync let through) — and ingests only the originals newer than the author's stored baseline into the pending 特别关注 feed via ingestSpecialPosts; the first check for a newly added author only records the baseline and imports nothing. Post links are stored from media_permalink (the canonical …/@user/post/<code> URL): the profile-threads `url` field is a threads.net/t/<numeric media_id> link that opens only a generic Threads shell page, which is why 查看原帖 used to land nowhere — ingestSpecialPosts also rewrites the stored URL of already-known posts when a batch reports their permalink. The same ingest compares the fresh profile against the stored snapshot and records username / nickname / avatar changes (avatar compared by image content) for the 特别关注 page's change notification. (3) Account profile: the task also resolves the sync account's OWN current profile by its numeric user id (user-profile --user-id with the accounts id) and passes it as ingestSavedPosts' accountProfile, keeping the footer author credit current by user id. Comment-level invisibility does not affect a post's gone state. Returns immediately; data appears after the task calls the ingest actions. Each start stamps syncStartedAt and spawns the task under a unique per-click dedupeKey (a fixed key once folded later syncs into the first, long-finished task, leaving the status stuck on syncing forever); a still-fresh in-progress sync is not duplicated, while a syncing state older than 10 minutes is treated as a dead leftover and replaced. DEMO MODE EXIT: if the workspace still holds demo rows (seedTestData's demo mode, recognised by test-* media ids), they are all wiped before the task is spawned — demo posts, 特别关注 authors and feed posts, pending suggestions, demo avatar blobs — so the sync fills an emptied workspace with the connected account's real saved posts; the footer author profile is pinned to the owner (@fdcyume, numeric user id 17841478291624655) and is preserved/restored by clearDemoDataIfPresent rather than wiped, then refreshed by that same user id during the sync.",
    request: z.object({ forceCommentRefresh: z.boolean().default(false) }),
    response: z.object({ started: z.boolean(), message: z.string() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      // Concurrency guard + stuck-state recovery: a sync that is
      // genuinely still running (started within SYNC_STALE_MS) is not
      // duplicated; a "syncing" state older than that is a leftover
      // from a background task that never reported back (see
      // effectiveSyncStatus) and must not block a fresh sync — the
      // user once sat in front of a forever-spinning banner because of
      // exactly this.
      const syncRows = await db.select().from(schema.syncState).where(eq(schema.syncState.id, 1));
      const syncRow = syncRows[0];
      if (syncRow && effectiveSyncStatus(syncRow) === "syncing") {
        return { started: false, message: "正在同步中，完成后这里会自动更新" };
      }
      const startedAt = new Date();
      if (syncRow) {
        await db.update(schema.syncState).set({ lastStatus: "syncing", syncStartedAt: startedAt }).where(eq(schema.syncState.id, 1));
      } else {
        await db.insert(schema.syncState).values({ id: 1, lastStatus: "syncing", syncStartedAt: startedAt, totalFromThreads: 0 });
      }

      // Demo mode exit: while the workspace still holds demo rows
      // (seedTestData's fdcyume_test* data, recognised by test-*
      // media ids), the first sync wipes them all first, so this sync
      // fills an emptied workspace with the connected account's real
      // saved posts. The pinned footer author row (@fdcyume, anchored
      // to numeric user id 17841478291624655) survives the wipe and is
      // refreshed by that same user id during the sync below.
      const clearedDemo = await clearDemoDataIfPresent(ctx);

      const existing = await db.select().from(schema.savedPosts);
      const knownIds = existing.map((r) => r.mediaId);

      // 特别关注 check rides along with every sync — the manual button
      // and the daily 09:00 auto sync (managedCronJobs in space.json,
      // re-enabled 2026-12-05 at the user's request; documented in the
      // README only, not in the workspace UI) both call this same
      // action. ONLY the authors on the user's own list are checked,
      // never the account's whole Threads following list.
      const watched = await db.select().from(schema.watchedAuthors);
      const specialSteps: string[] = watched.length === 0 ? [] : [
        "",
        `第二部分：特别关注检查。用户手动维护的特别关注作者共 ${watched.length} 位，只检查这几位，不要碰用户的全部关注列表：`,
        ...watched.map((w) => `- @${w.username}（数字 user_id：${w.userId ?? "未解析"}；上次已见到的最新帖 media_id：${w.lastSeenMediaId ?? "无（这次是第一次检查）"}）`),
        "7. 逐位作者处理（这一步同时给服务端提供检测作者改用户名 / 改昵称 / 换头像的当前资料：服务端按数字 user_id 认人并与上次快照比对，你只需如实上报这次解析到的当前资料，不要自己判断有没有变）：",
        "   (a) 解析作者当前资料。有数字 user_id 的作者，一律先运行 `/opt/hatch/bin/threads-cli user-profile --account-id <id> --user-id <user_id>` 按 ID 解析——这样即使作者改了用户名，也能查到本人，并从返回的 profiles 里拿到他现在的 username、name、profile_pic_url、follower_count。按 ID 查不到（返回里没有 profiles）时，再用名单上的旧用户名运行 `/opt/hatch/bin/threads-cli user-profile --account-id <id> --username <名单上的用户名>` 兜底。还没有数字 user_id 的作者，直接用 --username 解析并取回 user_id。如果两种方式都解析不到这个账号，把这位作者记为 resolved=false，不要因为一位作者失败就停下其他作者。",
        "   (b) 运行 `/opt/hatch/bin/threads-cli profile-threads --account-id <id> --user-id <user_id> --first 10` 拉这位作者最新的帖子。返回的 posts 按时间从新到旧排列，字段与收藏列表相同（media_id、post_caption_text、author_info、media_type、like_count、post_creation_time、url / media_permalink、hashtags）。注意：这个列表并不只含原帖——作者回复别人帖子的回复、还有作者给自己帖子的续写回复（自回复链的每一段），都会作为独立条目混在里面，光看返回字段区分不出来（它们的 post_type 也是 post、没有回复标记），必须按 (c) 的办法甄别，只把原帖收进特别关注。",
        "   (c) 甄别原帖与回复（这一步决定哪些条目算「新帖」）：先再运行 `/opt/hatch/bin/threads-cli profile-replies --account-id <id> --user-id <user_id> --first 20` 拉这位作者的回复列表，里面出现的 media_id 都是回复。然后把 (b) 返回的全部帖子（最多 10 条）的 media_id 每 10 个一组，运行一次 `/opt/hatch/bin/threads-cli fetch-post-comments --account-id <id> --post-ids <id1,id2,...> --limit 50`（和 (e) 给新帖抓评论是同一批数据，不要重复运行）：把每个 post_group 返回的全部 comment_id 收成一个集合——某条 (b) 条目的 media_id 若出现在任何一个 post_group 的评论里，它就是那条帖子下面的一条回复（贴主自回复链的一段），不是原帖。(b) 的条目命中下面任意一条就是回复：① media_id 在 profile-replies 列表里；② media_id 出现在本页任一帖子的评论集合里。回复条目不要收进新帖，但要按第 8 步的要求随 posts 数组一起上报并标 isReply=true——服务端靠它清掉旧流程误收进待处理列表的回复、并顺带修正这些帖子的原帖链接。基线 lastSeenMediaId 仍然永远填 (b) 返回里最新一条帖子的 media_id（列表第一条，哪怕它是一条回复——它和比它旧的条目本轮都已经甄别过了；这次一条都没返回时填 null、保持原基线）。",
        "   (d) 只取新原帖：如果作者已有「上次已见到的最新帖 media_id」，从 (b) 列表最新一条往旧收集，遇到那条 media_id 就停（它和比它旧的都不要），收集到的里面再剔掉 (c) 判定的回复，剩下的才是新原帖。如果作者还没有基线（第一次检查），这次不要收集任何帖子，只按 (c) 的规则记下新的基线——避免把作者的历史旧帖当成新帖刷进来。注意：(c) 命中的回复条目只要比基线新、或正躺在待处理列表里（你无法预知哪些在列表里，就把本页命中的回复都报上去），都要进第 8 步的 posts 数组并标 isReply=true，服务端会自己判断要不要清。",
        "   (e) 只给收集到的新原帖抓评论：和第一部分第 4 步完全相同的规则（贴主追加分段、置顶评论、评论单纯按点赞从高到低取前 3 条、commentTotal 取 total_count）——数据就用 (c) 已经抓到的那批 fetch-post-comments 结果（只覆盖本页 10 条以内的帖子；新原帖若不在那批结果里，再单独补跑一次同一条命令）。遇到 429 就停止抓评论，还没抓到的新原帖按 commentsFetched=false 保存，继续第 8 步。",
        "8. 调用本 artifact 的 ingestSpecialPosts 动作保存特别关注结果：authors 数组每位作者一条——watchedUsername 填名单上的用户名（上面列表里给的那个）、username 填这次解析到的当前用户名（作者改名了就与 watchedUsername 不同，如实填，不要改回旧名）、resolved（解析成功 true / 失败 false）、userId、name、avatarUrl=profile_pic_url、followerCount、lastSeenMediaId（按 7(c) 的规则）；posts 数组填三组条目（一次最多 100 条）：① 收集到的新原帖——字段与 ingestSavedPosts 的 posts 完全相同，postUrl 同样用 media_permalink、不要用 url 的 /t/<数字> 形式，isReply 填 false，评论按 (e) 的结果填；② (c)/(d) 命中的回复条目——字段填法相同、isReply 填 true、commentsFetched 填 false、continuation / continuationSegments / pinnedComment / topComments 填空值、commentTotal 填 null；③ 本页其余原帖条目（比基线旧的、以前已经同步过的）——也要报上来，isReply 填 false、commentsFetched 填 false、评论相关字段填空值：它们的内容服务端早已存好、会自动跳过不会覆盖，报上来只是为了让服务端把这些帖子已存的「查看原帖」链接从旧的 /t/<数字> 形式修正成 media_permalink（旧链接打开是空白页、跳不到帖子）。就算这次没有新帖，也要调用一次 ingestSpecialPosts（posts 填空数组），好让作者资料、基线和检查时间更新。已经在收藏列表里的帖子服务端会自动去重跳过，你不用管。",
        "9. 全部保存成功后简短汇报：新增收藏几条、特别关注新增几条即可，不要把帖子原文复制到汇报里。",
      ];

      const steps = [
        "任务：同步用户的 Threads 收藏夹（saved posts）到「Threads 收藏夹」这个 web artifact。只拉新收藏：新帖子在第一次同步时就带上它的点赞数和评论数据一起存下来；已存档的老帖子不要再抓、不要再更新它们的点赞数和评论数，也不要检测哪些老帖子已经在 Threads 上看不见了——原帖是否已不可见由用户自己点「查看原帖」确认，同步永远不要判定或标记任何帖子已不可见。",
        "",
        `本地已存档 ${knownIds.length} 条帖子。已知 media_id 列表（逗号分隔）：${knownIds.join(",") || "（无）"}`,
        "",
        "步骤：",
        "1. 运行 `/opt/hatch/bin/threads-cli accounts` 拿到已连接账号的 id 和 username（只有一个账号时直接用它；如果没有账号，停止并说明未连接）。accounts 返回的 id 就是账号本人的数字 user_id：再运行 `/opt/hatch/bin/threads-cli user-profile --account-id <id> --user-id <id>` 按 ID 解析账号本人当前资料（username、name、profile_pic_url、follower_count），留到第 5 步随 ingestSavedPosts 一起保存（页脚作者资料按这个 ID 更新）；解析不到就跳过，不要因为这一步失败停下后面的同步。",
        "2. 用该 account id 运行 `/opt/hatch/bin/threads-cli saved-posts --account-id <id> --first 20` 拉取收藏（收藏列表按收藏时间从新到旧返回）。翻页规则：每拉完一页，检查这一页的帖子是否全部都在上面的已知 media_id 列表里——如果整页都是已知帖子，说明已经翻到上次同步过的位置，立即停止翻页；否则只要 has_next_page=true 且有 end_cursor 就继续用 `--after <end_cursor>` 拉下一页。最多翻 10 页封顶。遇到 429 立即停止，用已拉到的数据继续后面的步骤。这次真正要保存的只有不在已知列表里的新帖子；已知帖子只是翻页时路过，不要把它们放进保存数组，也不要为它们抓评论。",
        "3. 把每条新帖子整理成字段：mediaId=media_id，caption=post_caption_text（原文，不要改写、不要截断到少于原文；超长时保留前 10000 字），authorUsername=author_info.username，authorName=author_info.name，authorBio=author_info.bio（没有则 null），authorAvatarUrl=author_info.profile_pic_url（没有则 null），authorFollowerCount=author_info.follower_count（没有则 0），mediaType=media_type，likeCount=like_count（没有则 0），postUrl=media_permalink（形如 https://www.threads.com/@用户名/post/短码，这是能真正打开原帖的永久链接；media_permalink 缺失时才用 url——注意 profile-threads 的 url 字段是 https://www.threads.net/t/<数字 media_id> 形式，打开只是一个空白的 Threads 外壳页、跳不到帖子本身，千万不要优先用它），postCreatedAt=post_creation_time（原样字符串，如 2026-11-29 08:17:41），hashtags=hashtags 数组。按 mediaId 去重。",
        "4. 只给新帖子抓评论：把新帖子的 media_id 每 10 个一组，运行 `/opt/hatch/bin/threads-cli fetch-post-comments --account-id <id> --post-ids <id1,id2,...> --limit 50`。背景：Threads 长帖是作者在评论区用自回复一条条续写的，收藏列表只给第一段，正文的其余部分在作者自己的回复里。对每条实际抓到评论的新帖子，整理出五个字段并把 commentsFetched 填 true；新帖子没抓到评论的 commentsFetched 填 false、continuation / continuationSegments / pinnedComment / topComments 填空值、commentTotal 填 null 即可：",
        "   (a) continuationSegments + continuation（贴主续写）：判定规则——作者本人（author_username 与帖子作者相同）发的评论，只要是直接回复原帖的（is_direct_reply 为 true，或 parent_id 等于原帖的 media_id），就算贴主追加，哪怕只有单独一条、后面没有续链，也单独成段；从这类评论出发、沿 parent_id 往下追到的作者本人回复（续写链）同样算追加。但作者本人回复别人评论的评论（parent_id 指向另一位用户的评论）不算追加，那是和读者的互动，按普通评论走 (c) 的收录规则。贴主追加可能不止一段：贴主可能多次追加自己的评论，每一条符合上面条件的作者评论都独立成段，有几条收几条，不要只取第一条，也不要把多条合并成一段。命中的评论按 created_at_ts 从早到晚排序：continuationSegments 是每条的 comment_text 原文组成的数组（一段一条，不要合并）；continuation 是同一批原文用两个换行拼成的字符串。没有作者追加则 segments 填空数组、continuation 填空字符串。",
        "   (b) pinnedComment（贴主置顶评论）：看评论数据里表示置顶的字段（如 is_pinned、pinned、is_pinned_comment 等为 true 的那条，通常是作者本人的评论）。有就整理成 {authorUsername: author_username，authorName: author_name，text: comment_text 原文，likeCount: like_count，commentUrl: comment_url}；如果这条置顶评论同时也是 (a) 续写链的一段，把它从续写里拿掉、只放 pinnedComment，避免重复展示。评论数据里没有任何置顶标记时 pinnedComment 填 null，不要猜。",
        "   (c) topComments（评论收录）：先排除已经算进 (a) 续写的作者自回复和 (b) 的置顶评论，再看剩下的评论：单纯按点赞数从高到低排序，取前 3 条（不足 3 条有几条收几条，一条评论都没有则空数组），不再区分高赞评论。每条整理成 {authorUsername: author_username，authorName: author_name，text: comment_text 原文，likeCount: like_count，commentUrl: comment_url}。",
        "   (d) commentTotal（实际评论数）：填该帖 post_group 返回的 total_count，就是这条帖子在 Threads 上的评论总数（评论框标题要显示这个实际数字，不是收录进来的条数）；接口没给 total_count 时，用这次实际返回的评论条数代替；两个都没有则填 null。",
        "   遇到 429 就停止抓评论，还没抓到的新帖子按 commentsFetched=false 保存，继续第 5 步。",
        "5. 调用本 artifact 的 ingestSavedPosts 动作保存：accountUsername 填第 1 步的 username，totalFromThreads 填接口返回的 total_count（没有则填 0），accountProfile 填第 1 步按数字 user_id 解析到的账号本人资料 {userId: 账号 id（字符串）, username: 当前 username, name, avatarUrl: profile_pic_url（没有则 null）, followerCount}（第 1 步没解析到就填 null），posts 只填新帖子数组（一次最多 100 条，每条带上第 4 步的字段），syncComplete 填 false（这个字段已停用，同步不再据此判定任何帖子已不可见）。如果这次没有新帖子，也要调用一次 ingestSavedPosts、posts 填空数组，好让同步状态正常结束、账号资料照常更新。",
        "6. 保存成功后简短汇报新增条数即可，不要把帖子原文复制到汇报里。",
        ...specialSteps,
      ];

      const result = await ctx.agent.spawnTask(steps.join("\n"), {
        expectsAction: "ingestSavedPosts",
        // Unique per click on purpose — this is THE fix for the
        // forever-syncing banner. A fixed dedupe key ("threads-saved-
        // sync") folds a later spawn into the first, long-finished
        // task with the same key: spawnTask reports ok, but no new task
        // ever runs, ingestSavedPosts is never called, and lastStatus
        // stays "syncing" forever (the same failure the suggestion flow
        // hit before it got unique keys). The "already syncing" guard
        // above is what prevents concurrent runs now.
        dedupeKey: `threads-saved-sync-${Date.now()}`,
      });
      if (!result.ok) {
        await db.update(schema.syncState).set({ lastStatus: "failed", syncStartedAt: null }).where(eq(schema.syncState.id, 1));
        return { started: false, message: "同步任务启动失败，请稍后再试" };
      }
      ctx.invalidateQueries();
      return {
        started: true,
        message: clearedDemo
          ? "演示数据已清除，正在后台同步你的 Threads 收藏（只拉新帖子），约 1 分钟后刷新页面查看"
          : watched.length > 0
            ? `正在后台同步 Threads 收藏（只拉新帖子），并顺便检查 ${watched.length} 位特别关注作者有没有发新帖，约 1 分钟后刷新页面查看`
            : "正在后台同步 Threads 收藏（只拉新帖子，新帖的点赞和评论会在这次同步里一起拉下来），约 1 分钟后刷新页面查看",
      };
    },
  }),
} satisfies ActionsModule;
