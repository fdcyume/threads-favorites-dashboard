import { Fragment, useEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import { convertTree, restoreTree, type Script } from "./i18n";

// The two system category names are interface vocabulary, not user
// data: they convert with the rest of the system text. Any other
// category name is the user's own stored data and renders verbatim
// (wrapped in a data-orig span the script converter skips).
const SYSTEM_CATEGORIES = new Set(["未分类", "已不可见"]);
function CatText({ name }: { name: string }) {
  return SYSTEM_CATEGORIES.has(name) ? <>{name}</> : <span data-orig="">{name}</span>;
}

const FIELDS = actionFields<typeof Actions>();
type Post = ApiResponse<typeof api, "listSavedPosts">["posts"][number];
type Dashboard = ApiResponse<typeof api, "getDashboard">;
type Suggestion = ApiResponse<typeof api, "getPendingSuggestions">["suggestions"][number];
type StatusFilter = "all" | "uncategorized" | "starred" | "archived" | "gone" | "special";
type SortKey = "newest" | "oldest" | "most_liked" | "author";

// 图片 and 图集 are one type in the UI: Threads stores carousel posts as
// CAROUSEL, but the user treats single images and carousels alike, so both
// render as 图片 and the 图片 filter matches both (see listSavedPosts).
const MEDIA_LABEL: Record<string, string> = {
  TEXT_ONLY: "纯文字",
  IMAGE: "图片",
  CAROUSEL: "图片",
  VIDEO: "视频",
};

const SORT_LABEL: Record<SortKey, string> = {
  newest: "最新原帖",
  oldest: "最早原帖",
  most_liked: "点赞最高",
  author: "作者 A–Z",
};

const AVATAR_BG = ["#292524", "#44403c", "#57534e", "#78350f", "#3f3f46", "#1c1917", "#713f12", "#27272a"];

function avatarBg(username: string): string {
  let h = 0;
  for (let i = 0; i < username.length; i++) h = (h * 31 + username.charCodeAt(i)) >>> 0;
  return AVATAR_BG[h % AVATAR_BG.length] ?? "#292524";
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
  }).format(d);
}
function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}
function fmtLikes(n: number): string {
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, "")}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(n);
}

type WatchedAuthor = ApiResponse<typeof api, "listWatchedAuthors">["authors"][number];

function fmtExportStamp(d: Date): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}
function fileStamp(d: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}${get("month")}${get("day")}-${get("hour")}${get("minute")}`;
}
function sanitizeFilePart(s: string): string {
  return s.replace(/[\\/:*?"<>|#\s]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30);
}
function downloadMarkdown(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildPostsMarkdown(
  postsToExport: Post[],
  opts: { filterDesc: string; sortLabel: string; total: number },
): string {
  const now = new Date();
  const lines: string[] = [];
  lines.push("# Threads 收藏导出");
  lines.push("");
  lines.push(`- 导出时间：${fmtExportStamp(now)}`);
  lines.push(`- 当前筛选：${opts.filterDesc}`);
  lines.push(`- 排序：${opts.sortLabel}`);
  lines.push(`- 导出条数：${postsToExport.length} 条${opts.total > postsToExport.length ? `（共 ${opts.total} 条符合筛选，当前展示前 ${postsToExport.length} 条）` : ""}`);
  lines.push("");
  lines.push("---");
  lines.push("");
  if (postsToExport.length === 0) {
    lines.push("（当前筛选下没有帖子）");
    lines.push("");
    return lines.join("\n");
  }
  postsToExport.forEach((p, idx) => {
    const titleName = p.authorName ? `${p.authorName} (@${p.authorUsername})` : `@${p.authorUsername}`;
    lines.push(`## ${idx + 1}. ${titleName}`);
    lines.push("");
    lines.push(`- 作者：@${p.authorUsername}${p.authorName ? `（${p.authorName}）` : ""}`);
    lines.push(`- 发布时间：${fmtDateTime(p.postCreatedAt)}`);
    lines.push(`- 分类：${p.category}`);
    if (p.tags.length > 0) lines.push(`- 标签：${p.tags.map((t) => `#${t}`).join(" ")}`);
    if (p.hashtags.length > 0) lines.push(`- 话题：${p.hashtags.map((t) => `#${t}`).join(" ")}`);
    lines.push(`- 类型：${MEDIA_LABEL[p.mediaType] ?? p.mediaType}`);
    lines.push(`- 点赞：${p.likeCount}`);
    if (typeof p.commentTotal === "number") lines.push(`- 评论总数：${p.commentTotal}`);
    if (p.isStarred) lines.push(`- 星标：是`);
    if (p.goneFromThreads) lines.push(`- 状态：原帖已不可见`);
    if (p.isLocalOnly) lines.push(`- 来源：只存在本地（来自特别关注，尚未在 Threads 收藏）`);
    lines.push(`- 原帖：[${p.postUrl}](${p.postUrl})`);
    lines.push("");
    lines.push("### 正文");
    lines.push("");
    lines.push(p.caption.trim() ? p.caption : "（无文字内容）");
    lines.push("");
    p.continuationSegments.forEach((seg, i) => {
      lines.push(`### 贴主追加${p.continuationSegments.length > 1 ? ` · ${i + 1}` : ""}`);
      lines.push("");
      lines.push(seg);
      lines.push("");
    });
    if (p.pinnedComment) {
      lines.push("### 贴主置顶评论");
      lines.push("");
      lines.push(`> @${p.pinnedComment.authorUsername} · ♥ ${p.pinnedComment.likeCount}`);
      lines.push(">");
      for (const line of p.pinnedComment.text.split("\n")) lines.push(`> ${line}`);
      if (p.pinnedComment.commentUrl) {
        lines.push(">");
        lines.push(`> [原评论 ↗](${p.pinnedComment.commentUrl})`);
      }
      lines.push("");
    }
    if (p.note.trim()) {
      lines.push("### 备注");
      lines.push("");
      lines.push(p.note);
      lines.push("");
    }
    if (p.topComments.length > 0) {
      lines.push(`### 评论（已收录 ${p.topComments.length} 条${typeof p.commentTotal === "number" ? `，原帖共 ${p.commentTotal} 条` : ""}）`);
      lines.push("");
      for (const c of p.topComments) {
        const firstLine = `- **@${c.authorUsername}** · ♥ ${c.likeCount}${c.commentUrl ? ` · [原评论 ↗](${c.commentUrl})` : ""}`;
        lines.push(firstLine);
        lines.push("");
        lines.push(`  ${c.text.replace(/\n/g, "\n  ")}`);
        lines.push("");
      }
    }
    lines.push("---");
    lines.push("");
  });
  return lines.join("\n");
}

function buildAuthorsMarkdown(authors: WatchedAuthor[]): string {
  const now = new Date();
  const lines: string[] = [];
  lines.push("# 特别关注作者列表");
  lines.push("");
  lines.push(`- 导出时间：${fmtExportStamp(now)}`);
  lines.push(`- 作者数量：${authors.length} 位`);
  lines.push("");
  lines.push("## 作者列表");
  lines.push("");
  if (authors.length === 0) {
    lines.push("（还没有特别关注的作者）");
    lines.push("");
    return lines.join("\n");
  }
  authors.forEach((a, i) => {
    const namePart = a.name ? ` — ${a.name}` : "";
    const followerPart = a.followerCount > 0 ? ` · 粉丝 ${fmtLikes(a.followerCount)}` : "";
    const failPart = a.resolveFailed ? ` · 未找到该账号` : "";
    lines.push(`${i + 1}. @${a.username}${namePart}${followerPart}${failPart}`);
  });
  lines.push("");
  lines.push("## 纯用户名列表（方便复制）");
  lines.push("");
  lines.push("```text");
  for (const a of authors) lines.push(`@${a.username}`);
  lines.push("```");
  lines.push("");
  return lines.join("\n");
}

function ProgressRing({ pct }: { pct: number }) {
  const r = 34;
  const c = 2 * Math.PI * r;
  const off = c - (pct / 100) * c;
  return (
    <div className="relative h-[84px] w-[84px] shrink-0" role="img" aria-label={`已整理 ${pct}%`}>
      <svg viewBox="0 0 84 84" className="h-full w-full -rotate-90">
        <circle cx="42" cy="42" r={r} fill="none" stroke="var(--border)" strokeWidth="7" />
        <circle
          cx="42" cy="42" r={r} fill="none"
          stroke="var(--gold)" strokeWidth="7" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={off}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-display text-xl font-bold leading-none text-[var(--text)]">{pct}%</span>
        <span className="mt-1 text-[10px] text-[var(--dim)]">已整理</span>
      </div>
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  // 只看 TA 的帖子： set from the author dialog's filter button. Holds
  // one author's @username; the list then shows only that author's
  // saved posts (combined with the other filters). "" = no author
  // filter. The active filter is shown as a removable chip above the
  // list so it never silently hides posts.
  const [authorFilter, setAuthorFilter] = useState("");
  const [mediaType, setMediaType] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [sort, setSort] = useState<SortKey>("newest");
  const [editing, setEditing] = useState<Post | null>(null);
  // The post awaiting delete confirmation (已归档 view only): non-null
  // while the centered confirm dialog is open.
  const [deletingPost, setDeletingPost] = useState<Post | null>(null);
  const [deleteErr, setDeleteErr] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  // Multi-select 清空 / 归档 both go through a confirmation dialog first
  // (they rewrite or hide many posts at once): non-null while the dialog
  // is open, naming which bulk action is awaiting confirmation.
  const [bulkConfirm, setBulkConfirm] = useState<"clear" | "archive" | null>(null);
  const [bulkErr, setBulkErr] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [openPanel, setOpenPanel] = useState<"category" | "media" | "sort" | null>(null);
  // Bumped every time the search box gains focus: TopTags watches it and
  // folds its expanded "全部标签" list back to two rows, so tapping into
  // a text box auto-collapses whatever was expanded (the 全部分类 panel
  // is closed directly via setOpenPanel(null) in the same handler).
  const [tagsCollapseTick, setTagsCollapseTick] = useState(0);
  const [syncMsg, setSyncMsg] = useState("");
  // Set synchronously in the 同步收藏 click handler, BEFORE the start
  // request goes out: the button must flip to its greyed 「正在同步」
  // state on the tap itself. (Relying on the dashboard query alone
  // meant the flip only appeared after a manual page refresh: nothing
  // refetched the dashboard when the start request returned, so the
  // cached lastStatus stayed "ok" and the 4s polling — which only runs
  // while the cached status is already "syncing" — never kicked in.)
  // Cleared once the dashboard reports the background sync is running
  // (the server state takes over from there), on start failure, or by
  // the safety timeout in the effect below.
  const [syncStarting, setSyncStarting] = useState(false);
  const [exportMsg, setExportMsg] = useState("");
  const [suggestMsg, setSuggestMsg] = useState("");
  // 特别关注 author dialog: opened by tapping a post's avatar or
  // @username (in the saved list and in the 特别关注 feed alike) and
  // by tapping an author chip on the 特别关注 page. Holds the tapped
  // author; whether they are already watched is derived from the
  // watched query below.
  const [authorTarget, setAuthorTarget] = useState<{ username: string; name: string; avatarUrl: string | null } | null>(null);
  const [watchErr, setWatchErr] = useState("");
  // Floating action ball: always resident in the bottom-right corner.
  // Tapping it expands two actions above it （导出 .md / 回到顶部） and
  // the ball itself turns into a ✕ close affordance.
  const [fabOpen, setFabOpen] = useState(false);
  const [showTop, setShowTop] = useState(false);
  // 搜索 in the fixed top filter bar: collapsed to a button by
  // default; tapping it expands the search input under the bar. The
  // input shares the `search` state with the always-visible search
  // box at the top of the filter section, so both stay in sync.
  const [searchOpen, setSearchOpen] = useState(false);
  // 简 / 繁 script toggle: converts ONLY the page's system text (see
  // i18n.ts convertTree; stored post data is marked data-orig and
  // skipped). The choice persists in localStorage so a refresh keeps
  // the last-selected script.
  const [script, setScript] = useState<Script>(() => {
    try {
      return window.localStorage.getItem("threads-favorites-script") === "trad" ? "trad" : "simp";
    } catch {
      return "simp";
    }
  });
  const rootRef = useRef<HTMLDivElement>(null);
  // The expanded filter panel's own scroll container in the fixed top
  // bar; the pull-to-refresh guard below reads its scrollTop to tell a
  // panel scroll apart from a page-level pull.
  const panelScrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    try {
      window.localStorage.setItem("threads-favorites-script", script);
    } catch {
      // storage unavailable (private mode etc.) — the toggle still
      // works for this session, it just won't persist.
    }
  }, [script]);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    if (script === "simp") {
      // convertTree mutated the DOM text in place and React will not
      // re-render text it thinks is unchanged, so switching back must
      // actively write the remembered Simplified originals back —
      // otherwise the Traditional text would stay until a refresh.
      restoreTree(root);
      return;
    }
    let busy = false;
    const run = () => {
      if (busy) return;
      busy = true;
      convertTree(root);
      busy = false;
    };
    run();
    // Re-convert after every DOM change (list loads, dialogs open,
    // cards expand): freshly rendered nodes arrive in Simplified and
    // are converted in place. convertTree is idempotent and only
    // assigns changed values, so the observer settles immediately.
    const obs = new MutationObserver(run);
    obs.observe(root, { childList: true, subtree: true, characterData: true });
    return () => obs.disconnect();
  }, [script]);
  useEffect(() => {
    // The page may scroll inside an inner container rather than the
    // window (the shell wraps the artifact), so listen in the capture
    // phase on the document and read whichever element actually scrolled.
    const onScroll = (e: Event) => {
      const t = e.target;
      const y = t instanceof HTMLElement ? Math.max(t.scrollTop, window.scrollY) : window.scrollY;
      setShowTop(y > 600);
    };
    document.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => document.removeEventListener("scroll", onScroll, { capture: true });
  }, []);
  // Back-to-top: window.scrollTo alone did nothing when the artifact's
  // real scroll container is an ancestor element (the FAB lives inside
  // it), which is why the ↑ button appeared broken. Scroll the window
  // AND every scrollable ancestor of the tapped button, plus the space
  // root's ancestors, so the actual container is covered either way.
  const scrollToTop = (fromEl: HTMLElement | null) => {
    const behavior: ScrollBehavior = "smooth";
    window.scrollTo({ top: 0, behavior });
    document.documentElement.scrollTo({ top: 0, behavior });
    document.body?.scrollTo({ top: 0, behavior });
    let el: HTMLElement | null = fromEl;
    while (el) {
      if (el.scrollHeight > el.clientHeight) el.scrollTo({ top: 0, behavior });
      el = el.parentElement;
    }
    document.querySelectorAll<HTMLElement>(".hatch-space-root, [data-hatch-space-root]").forEach((root) => {
      let p: HTMLElement | null = root;
      while (p) {
        if (p.scrollHeight > p.clientHeight) p.scrollTo({ top: 0, behavior });
        p = p.parentElement;
      }
    });
  };
  useEffect(() => {
    if (!fabOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFabOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fabOpen]);
  // While a filter panel (分类 / 类型 / 排序) or the search box is
  // expanded in the fixed top bar, the page's pull-to-refresh is
  // suspended (user request: the earlier overscroll-contain fix only
  // covers drags that stay inside the panel's own scroll area — with
  // the panel open at the top of the page, a downward pull that starts
  // on the panel's non-scrolling parts, or on the page behind the bar,
  // still chained out and refreshed the page). Two layers, both fully
  // restored when the panel closes:
  //  1. overscroll-behavior-y: none on html / body / the app root,
  //     which switches off the browser's pull-to-refresh for the
  //     page's own scrollers.
  //  2. A touch guard that swallows a downward drag ONLY in the exact
  //     situation that would become pull-to-refresh: the drag is
  //     mostly vertical, every page scroller is already at its top,
  //     and the panel's own list can no longer scroll up (or the drag
  //     never started in it). Drags the panel can still consume, and
  //     drags on a page that is not at the top, pass through untouched.
  const topBarExpanded = openPanel !== null || searchOpen;
  useEffect(() => {
    if (!topBarExpanded) return;
    // Pull-to-refresh is a touch gesture: this guard exists only for
    // phones / tablets. On a desktop (fine pointer, mouse wheel)
    // there is no pull-to-refresh to suspend, and installing
    // document-level touch listeners plus overscroll overrides there
    // is exactly the kind of scroll interference the desktop
    // scroll-to-bottom report pointed at — so the whole effect is a
    // no-op unless the primary pointer is coarse.
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    const html = document.documentElement;
    const body = document.body;
    const root = rootRef.current;
    const prevHtml = html.style.overscrollBehaviorY;
    const prevBody = body?.style.overscrollBehaviorY ?? "";
    const prevRoot = root?.style.overscrollBehaviorY ?? "";
    html.style.overscrollBehaviorY = "none";
    if (body) body.style.overscrollBehaviorY = "none";
    if (root) root.style.overscrollBehaviorY = "none";
    let startX = 0;
    let startY = 0;
    let startInPanelList = false;
    let panelListAtTop = true;
    const onTouchStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      startX = t.clientX;
      startY = t.clientY;
      const list = panelScrollRef.current;
      startInPanelList = !!list && e.target instanceof Node && list.contains(e.target);
      panelListAtTop = !list || list.scrollTop <= 0;
    };
    const pageAtTop = () => {
      if (window.scrollY > 0 || html.scrollTop > 0 || (body && body.scrollTop > 0)) return false;
      let el: HTMLElement | null = root;
      while (el) {
        if (el.scrollTop > 0) return false;
        el = el.parentElement;
      }
      return true;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      if (!t) return;
      const dy = t.clientY - startY;
      const dx = t.clientX - startX;
      // Only mostly-vertical downward pulls can become pull-to-refresh;
      // horizontal swipes (the filter row scrolls sideways) pass through.
      if (dy < 8 || dy < Math.abs(dx)) return;
      if (!pageAtTop()) return;
      // The panel list can still scroll back up: let it have the drag.
      if (startInPanelList && !panelListAtTop) return;
      if (e.cancelable) e.preventDefault();
    };
    document.addEventListener("touchstart", onTouchStart, { passive: true });
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      html.style.overscrollBehaviorY = prevHtml;
      if (body) body.style.overscrollBehaviorY = prevBody;
      if (root) root.style.overscrollBehaviorY = prevRoot;
      document.removeEventListener("touchstart", onTouchStart);
      document.removeEventListener("touchmove", onTouchMove);
    };
  }, [topBarExpanded]);
  // Pending AI suggestions live on the server now: generation happens in
  // a background task (an inference call takes ~20s, longer than the
  // page's ~10s action confirmation window, which is why the old
  // synchronous flow kept failing with "could not confirm the result").
  // This query is the single source of truth; while a run is in flight
  // it polls every 4s, mirroring the sync banner pattern below.
  const pendingSug = useQuery({
    queryKey: ["suggestions"],
    queryFn: () => api.getPendingSuggestions({}),
    refetchInterval: (q) => (q.state.data?.status === "running" ? 4000 : false),
  });
  const suggestions: Suggestion[] = pendingSug.data?.suggestions ?? [];
  const suggestRunning = pendingSug.data?.status === "running";
  const suggestError = suggestMsg || (pendingSug.data?.status === "error" ? pendingSug.data.message : "");

  const dash = useQuery({
    queryKey: ["dashboard", category],
    queryFn: () => api.getDashboard({ category }),
    // Switching category re-keys this query; keep the previous
    // dashboard on screen until the new one lands. Without this the
    // header / facet sections unmount for the duration of the fetch,
    // the page height collapses, and the scroll container clamps the
    // scroll position — on desktop the view teleported (in the shell
    // it landed at the very bottom and kept snapping back there).
    placeholderData: keepPreviousData,
    // While a sync is running in the background, poll so the top banner
    // and the list update on their own when it finishes.
    refetchInterval: (q) => (q.state.data?.lastStatus === "syncing" ? 4000 : false),
  });
  const syncing = dash.data?.lastStatus === "syncing";
  const listArgs = useMemo(
    () => ({
      search,
      category,
      mediaType,
      author: authorFilter,
      // The 特别关注 view has its own feed query; the saved-posts list
      // just falls back to "all" while that tab is active (and is
      // disabled below so it doesn't even fire).
      status: (status === "special" ? "all" : status) as "all" | "starred" | "archived" | "uncategorized" | "gone",
      sort,
      limit: 100,
    }),
    [search, category, mediaType, authorFilter, status, sort],
  );
  const list = useQuery({
    queryKey: ["posts", listArgs],
    queryFn: () => api.listSavedPosts(listArgs),
    enabled: status !== "special",
    // Every filter change (category / author / sort / search /
    // status) re-keys this query. Keep the previous list rendered
    // until the filtered one arrives: rendering an empty list for the
    // duration of the fetch collapses the page height, the scroll
    // container clamps the scroll position, and on desktop the view
    // ended up slammed to the bottom of the page (and re-slammed on
    // every scroll-up while the shell re-settled). With the previous
    // data held, the swap happens in one step at the final height.
    placeholderData: keepPreviousData,
    refetchInterval: syncing ? 4000 : false,
  });
  // The 特别关注 list (authors) drives the author dialog's watched state
  // everywhere; the feed itself is queried by the SpecialFeed section.
  const watched = useQuery({
    queryKey: ["watched"],
    queryFn: () => api.listWatchedAuthors({}),
  });
  const watchedSet = useMemo(
    () => new Set((watched.data?.authors ?? []).map((a) => a.username.toLowerCase())),
    [watched.data],
  );
  // The full watched-author record for whoever the author dialog is
  // open on (null when the dialog is closed or the author is not on
  // the 特别关注 list). The dialog merges the profile-change card
  // into itself when this record carries a detected change; for
  // non-watched authors and watched authors with no change, nothing
  // extra is shown.
  const authorWatched: WatchedAuthor | null = authorTarget
    ? (watched.data?.authors ?? []).find(
        (a) => a.username.toLowerCase() === authorTarget.username.toLowerCase(),
      ) ?? null
    : null;

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    void queryClient.invalidateQueries({ queryKey: ["posts"] });
    void queryClient.invalidateQueries({ queryKey: ["allTags"] });
  };

  const updatePost = useMutation({
    mutationFn: async (args: Parameters<typeof api.updatePost>[0]) => await api.updatePost(args),
    onSuccess: invalidate,
    onError: (e) => setSyncMsg(e instanceof Error ? e.message : "保存失败，请重试"),
  });
  const delPost = useMutation({
    mutationFn: async (args: Parameters<typeof api.deletePost>[0]) => await api.deletePost(args),
    onSuccess: () => { setDeletingPost(null); setDeleteErr(""); invalidate(); },
    onError: (e) => setDeleteErr(e instanceof Error ? e.message : "删除失败，请重试"),
  });
  const bulk = useMutation({
    mutationFn: async (args: Parameters<typeof api.bulkUpdate>[0]) => await api.bulkUpdate(args),
    onSuccess: () => { setSelected(new Set()); setSelectMode(false); setBulkConfirm(null); setBulkErr(""); invalidate(); },
    onError: (e) => {
      const msg = e instanceof Error ? e.message : "批量操作失败，请重试";
      setSyncMsg(msg);
      setBulkErr(msg);
    },
  });
  const refresh = useMutation({
    mutationFn: async (forceCommentRefresh: boolean) => await api.refreshSavedPosts({ forceCommentRefresh }),
    onSuccess: (r) => {
      setSyncMsg(r.message);
      // The start action has stamped lastStatus "syncing" server-side;
      // refetch the dashboard NOW so the button's syncing state and the
      // 4s polling pick it up without waiting for a page refresh.
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (e) => {
      setSyncStarting(false);
      setSyncMsg(e instanceof Error ? e.message : "同步启动失败，请重试");
    },
  });
  // Footer author profile resolution: a background task resolves the
  // account owner's own Threads profile BY numeric user id and stores
  // it via saveAccountProfile. Best-effort and silent — the footer
  // falls back to the synced account username until it lands, and
  // every sync keeps the profile current afterwards.
  const refreshProfile = useMutation({
    mutationFn: async () => await api.refreshAccountProfile({}),
    onError: () => { /* best-effort background kick; the footer fallback covers failures */ },
  });
  // When a background sync finishes, pull the final data once more so the
  // banner disappearing and the fresh list land together.
  const wasSyncing = useRef(false);
  useEffect(() => {
    if (wasSyncing.current && !syncing) invalidate();
    wasSyncing.current = syncing;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncing]);
  // Once the dashboard confirms the background sync is running, the
  // server-reported state drives the button and the optimistic local
  // flag can stand down.
  useEffect(() => {
    if (syncing) setSyncStarting(false);
  }, [syncing]);
  // Safety net for the optimistic flag: if the server state never
  // flips to "syncing" (start request lost, task died before its first
  // ingest), don't leave the button greyed forever — clear the flag
  // and refetch once so the real status (failed / ok) surfaces.
  useEffect(() => {
    if (!syncStarting) return;
    const t = window.setTimeout(() => {
      setSyncStarting(false);
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    }, 20000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncStarting]);
  const suggest = useMutation({
    // Only starts the background generation and returns immediately;
    // the suggestions themselves arrive through the pendingSug query.
    mutationFn: async () => await api.requestSuggestions({}),
    onSuccess: (r) => {
      if (!r.started && r.status === "error") setSuggestMsg(r.message);
      void queryClient.invalidateQueries({ queryKey: ["suggestions"] });
    },
    onError: (e) => setSuggestMsg(e instanceof Error ? e.message : "AI 建议启动失败，请重试"),
  });
  const applySug = useMutation({
    mutationFn: async (args: Parameters<typeof api.applySuggestion>[0]) => await api.applySuggestion(args),
    onSuccess: () => {
      // The accepted suggestion's pending row is deleted server-side;
      // refetch so the card falls back to normal styling.
      void queryClient.invalidateQueries({ queryKey: ["suggestions"] });
      invalidate();
    },
    // Accept buttons also render outside the 未分类 view (suggestions stay
    // pinned to their cards), where the AI card's message line isn't
    // visible — surface failures in the sync row as well.
    onError: (e) => {
      const msg = e instanceof Error ? e.message : "应用建议失败，请重试";
      setSuggestMsg(msg);
      setSyncMsg(msg);
    },
  });

  const addWatch = useMutation({
    mutationFn: async (username: string) => await api.addWatchedAuthor({ username }),
    onSuccess: () => {
      setWatchErr("");
      void queryClient.invalidateQueries({ queryKey: ["watched"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (e) => setWatchErr(e instanceof Error ? e.message : "加入特别关注失败，请重试"),
  });
  const removeWatch = useMutation({
    mutationFn: async (username: string) => await api.removeWatchedAuthor({ username }),
    onSuccess: () => {
      setWatchErr("");
      void queryClient.invalidateQueries({ queryKey: ["watched"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
      void queryClient.invalidateQueries({ queryKey: ["specialPosts"] });
    },
    onError: (e) => setWatchErr(e instanceof Error ? e.message : "取消特别关注失败，请重试"),
  });
  // Closing the author dialog after it showed a profile-change card
  // acknowledges the change: the author's chip on the 特别关注 page
  // loses its darkened highlight, while the change record itself
  // stays viewable.
  const markAuthorChangeSeen = useMutation({
    mutationFn: async (username: string) => await api.markWatchedAuthorChangeSeen({ username }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["watched"] }),
    onError: () => { /* best-effort: the chip highlight just stays on */ },
  });
  const closeAuthorDialog = () => {
    if (authorWatched?.hasUnseenChange) markAuthorChangeSeen.mutate(authorWatched.username);
    setAuthorTarget(null);
  };
  // 只看 TA 的帖子： filter the saved list to this author, leave the
  // 特别关注 view if the tap came from its feed (the saved list is
  // what gets filtered), close the dialog, and jump back to the top
  // where the filtered list and its removable chip are.
  const filterToAuthor = (username: string) => {
    setAuthorFilter(username);
    if (status === "special") setStatus("all");
    closeAuthorDialog();
    scrollToTop(null);
  };

  const d: Dashboard | undefined = dash.data;
  // Kick off the first by-ID author-profile resolution when none is
  // stored yet (once per page load; the ref keeps re-renders from
  // spawning duplicate tasks). Once a profile exists this never fires
  // again — syncs keep it current.
  const profileKickRef = useRef(false);
  useEffect(() => {
    if (d && !d.accountProfile && !profileKickRef.current) {
      profileKickRef.current = true;
      refreshProfile.mutate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d]);
  // Sync state is shown on the 同步收藏 button itself (line spinner +
  // 「正在同步」 + disabled), not in a sticky banner: active from the
  // moment of the tap (syncStarting), while the start request is in
  // flight, and for as long as the background sync still reports
  // lastStatus "syncing".
  const syncActive = syncing || refresh.isPending || syncStarting;
  const posts: Post[] = list.data?.posts ?? [];
  const activeTotal = d ? d.total - d.archived : 0;
  const organized = d ? activeTotal - d.uncategorized : 0;
  const pct = activeTotal > 0 ? Math.round((organized / activeTotal) * 100) : 0;
  const suggestionById = useMemo(() => new Map(suggestions.map((s) => [s.id, s])), [suggestions]);

  // Switching category re-scopes the 常用标签 / 收藏最多的作者 facets to the
  // new category (via the dashboard query above).
  const selectCategory = (next: string) => {
    setCategory(next);
  };

  // Clicking a tag (a post card's # chip or a 常用标签 chip) fills the
  // tag straight into the search box instead of applying a separate
  // tag filter (user request 2026-12-05). Search already matches tags
  // and splits on spaces into AND terms, so the tag simply becomes
  // one more search term: appended after any terms already typed,
  // and a no-op when the tag is already among them.
  const fillSearchWithTag = (t: string) => {
    setSearch((prev) => {
      const terms = prev.split(/\s+/).filter(Boolean);
      if (terms.includes(t)) return prev;
      return terms.length ? `${prev.trim()} ${t}` : t;
    });
  };

  const toggleSelect = (id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const statusLabelForExport = status === "all" ? "全部" : status === "starred" ? "星标" : status === "archived" ? "已归档" : status === "gone" ? "已不可见" : status === "uncategorized" ? "未分类" : "全部";
  const filterDescForExport = useMemo(() => {
    const parts: string[] = [];
    parts.push(`状态「${statusLabelForExport}」`);
    if (category) parts.push(`分类「${category}」`);
    if (mediaType) parts.push(`类型「${MEDIA_LABEL[mediaType] ?? mediaType}」`);
    if (authorFilter) parts.push(`作者「@${authorFilter}」`);
    if (search.trim()) parts.push(`搜索「${search.trim()}」`);
    if (parts.length === 1 && status === "all" && !category) return "全部收藏（未加筛选）";
    return parts.join(" · ");
  }, [statusLabelForExport, category, mediaType, authorFilter, search, status]);

  const handleExportPosts = (onlySelected = false) => {
    const source = onlySelected ? posts.filter((p) => selected.has(p.id)) : posts;
    if (source.length === 0) {
      setExportMsg(onlySelected ? "先勾选要导出的帖子" : "当前展示里没有帖子可导出");
      return;
    }
    const md = buildPostsMarkdown(source, {
      filterDesc: onlySelected ? `${filterDescForExport} · 仅导出已选 ${source.length} 条` : filterDescForExport,
      sortLabel: SORT_LABEL[sort],
      total: onlySelected ? source.length : (list.data?.total ?? source.length),
    });
    const suffix = category ? sanitizeFilePart(category) : status !== "all" ? sanitizeFilePart(statusLabelForExport) : "全部";
    downloadMarkdown(`threads-收藏导出-${suffix}-${fileStamp(new Date())}.md`, md);
    setExportMsg(`已导出 ${source.length} 条帖子为 .md 文件${onlySelected ? "（所选帖子）" : "（当前展示的帖子）"}`);
  };

  const handleExportAuthors = () => {
    const authors = watched.data?.authors ?? [];
    if (authors.length === 0) {
      setExportMsg("还没有特别关注的作者可导出");
      return;
    }
    const md = buildAuthorsMarkdown(authors);
    downloadMarkdown(`threads-特别关注作者列表-${fileStamp(new Date())}.md`, md);
    setExportMsg(`已导出 ${authors.length} 位特别关注作者为 .md 文件`);
  };

  // Tab order (user requests): 已归档 sits after 已不可见, and 特别关注
  // is the LAST tab in the row. The 已不可见 tab
  // is ALWAYS shown, even when its count is 0: hiding it whenever no post
  // currently qualifies (the count depends on the last complete sync's
  // marker, so it can drop to 0 after a sync-state change) made the
  // button vanish and the user reported it as hidden.
  const statusTabs: { key: StatusFilter; label: string; count?: number }[] = [
    { key: "all", label: "全部", count: d ? activeTotal : undefined },
    { key: "starred", label: "星标", count: d?.starred },
    { key: "gone", label: "已不可见", count: d?.archiveOnly },
    { key: "archived", label: "已归档", count: d?.archived },
    { key: "special", label: "特别关注", count: d?.specialPending },
  ];

  // Footer author credit: the profile resolved BY the account owner's
  // numeric Threads user id (kept current by every sync). Until the
  // first resolution lands, the synced account username stands in with
  // a letter avatar; the final fallback is the owner's handle itself.
  const footerAuthor = {
    username: d?.accountProfile?.username ?? d?.accountUsername ?? "fdcyume",
    avatarUrl: d?.accountProfile?.avatarUrl ?? null,
  };

  return (
    <div ref={rootRef} className="min-h-screen w-full max-w-full overflow-x-clip bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full min-w-0 max-w-3xl overflow-x-clip px-4 pb-28">
        {/* 同步状态不再用置顶横幅：进行中状态直接显示在下面的
            「同步收藏」按钮上（线条转圈 + 文字变「正在同步」+ 置灰禁用）。 */}
        {/* ===== 整理进度 ===== */}
        {/* 顶部常驻筛选栏是 position:fixed 浮在视口顶部的，会盖住页面
            最上方的内容，所以这里的上边距要留出筛选栏的高度（约
            2.75rem 的栏身 + 顶部安全区）再加一点呼吸间距，让
            「收藏整理台」标题和进度环完整露在筛选栏下方。 */}
        <section
          aria-label="整理进度"
          style={{ paddingTop: "calc(3.75rem + env(safe-area-inset-top, 0px))" }}
        >
          <div className="flex items-start gap-4">
            <ProgressRing pct={d ? pct : 0} />
            <div className="min-w-0 flex-1">
              {/* Title row: 「收藏整理台」 with the 简 / 繁 toggle
                  pushed to the far right of THIS row only (user
                  request 2026-12-05). The toggle used to sit beside
                  the whole title + description block, so on phones
                  it took a column of width away from the description
                  text below; keeping it inside the title row lets the
                  description use the full column width. (The old
                  "by @fdcyume" byline beside the title was removed at
                  the user's request — the author credit now lives in
                  the page footer, backed by the by-ID profile.) */}
              <div className="flex items-center gap-2">
                <h1 className="shrink-0 whitespace-nowrap font-display text-[22px] font-black leading-tight">收藏整理台</h1>
                {/* 简 / 繁 one-tap toggle at the far right of the
                    「收藏整理台」title row: a split black/white pill
                    — the white half marks the active script （简
                    when white is on the left, 繁 when it flips to
                    the right; colors swapped at the user's request
                    2026-12-05 — previously the black half was the
                    active one). The halves stay literal black/white
                    in both color schemes, ringed with the theme
                    text color so the pill reads on any background. */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={script === "trad"}
                  aria-label="切换简体或繁体"
                  onClick={() => setScript((s) => (s === "trad" ? "simp" : "trad"))}
                  className="ml-auto flex min-h-0 shrink-0 items-stretch overflow-hidden rounded-full text-sm font-black"
                  style={{ border: "1.5px solid var(--text)" }}
                >
                  <span
                    aria-hidden
                    className="px-2.5 py-1"
                    style={script === "simp" ? { background: "#ffffff", color: "#111111" } : { background: "#111111", color: "#ffffff" }}
                  >
                    简
                  </span>
                  <span
                    aria-hidden
                    className="px-2.5 py-1"
                    style={script === "trad" ? { background: "#ffffff", color: "#111111" } : { background: "#111111", color: "#ffffff" }}
                  >
                    繁
                  </span>
                </button>
              </div>
              {d ? (
                <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
                  已同步 <b className="text-[var(--text)]">{d.total}</b> 条收藏
                  {d.uncategorized > 0 && (
                    <>，还有 <b style={{ color: "var(--gold)" }}>{d.uncategorized} 条待整理</b></>
                  )}
                  {d.uncategorized === 0 && d.total > 0 && <>，全部整理完了 🎉</>}
                  <br />
                  来自 {d.authorCount} 位作者 · 本周原帖 {d.recentWeek} 条
                  {d.archiveOnly > 0 && (
                    <>
                      <br />
                      其中 <b style={{ color: "var(--danger)" }}>{d.archiveOnly} 条</b>在Threads中「已不可见」
                    </>
                  )}
                </p>
              ) : (
                <p className="mt-1 text-sm text-[var(--dim)]">{dash.isPending ? "正在加载…" : "暂时读不到数据"}</p>
              )}
            </div>
          </div>

          {/* 分类分布条 */}
          {d && d.byCategory.length > 0 && (
            <div className="mt-4">
              <div className="flex h-2.5 w-full overflow-hidden rounded-full" role="img" aria-label="分类分布">
                {d.byCategory.map((c, i) => (
                  <div
                    key={c.name}
                    style={{
                      width: `${activeTotal > 0 ? (c.count / activeTotal) * 100 : 0}%`,
                      background: c.name === "未分类" ? "var(--gold)" : `hsl(30 8% ${18 + i * 11}%)`,
                    }}
                  />
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
                {d.byCategory.map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    aria-label={`只看分类 ${c.name}`}
                    onClick={() => { selectCategory(category === c.name ? "" : c.name); setStatus("all"); }}
                    className="py-1 text-xs text-[var(--dim)] underline-offset-2 hover:underline"
                    style={category === c.name ? { color: "var(--text)", fontWeight: 700 } : undefined}
                  >
                    <CatText name={c.name} /> · {c.count}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* 同步行：按钮和账号 / 上次同步文字固定在同一行（用户要求
              2026-12-05，原来的 Threads 计数已删除）；失败和同步消息
              是整行消息，排在这行下面。 */}
          <div className="mt-3 border-y border-[var(--border)] py-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="同步 Threads 收藏"
                aria-busy={syncActive}
                disabled={syncActive}
                onClick={() => { setSyncMsg(""); setSyncStarting(true); refresh.mutate(false); }}
                className="flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--text)] px-4 text-sm font-bold text-[var(--bg)] disabled:opacity-50"
              >
                {syncActive ? (
                  <>
                    {/* Line spinner: an SVG ring + arc rotating around
                        its own center. (The old ↻ text glyph spun
                        off-center — the character's visual weight isn't
                        centered in its line box, so the rotation
                        wobbled.) */}
                    <svg
                      aria-hidden
                      className="h-4 w-4 shrink-0 animate-spin motion-reduce:animate-none"
                      viewBox="0 0 24 24"
                      fill="none"
                    >
                      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
                      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
                    </svg>
                    正在同步
                  </>
                ) : (
                  "↻ 同步收藏"
                )}
              </button>
              <span className="min-w-0 truncate text-xs text-[var(--dim)]">
                {d?.accountUsername ? `@${d.accountUsername} · ` : ""}
                {d?.lastSyncedAt ? `上次同步 ${fmtDateTime(d.lastSyncedAt)}` : "还没同步过"}
              </span>
            </div>
            {d?.lastStatus === "failed" && (
              <p className="mt-2 text-xs" role="status" style={{ color: "var(--danger)" }}>
                上次同步中断了（后台任务没有完成），点「同步收藏」重新同步
              </p>
            )}
            {syncMsg && <p className="mt-2 text-xs" role="status">{syncMsg}</p>}
          </div>
        </section>

        {/* ===== 未分类提示（原 AI 建议卡片的位置）=====
            The AI suggestion card itself moved into the 未分类 category
            view (rendered at the top of the post list below). Where it
            used to sit, this hint remains whenever uncategorized posts
            exist, with a button that filters straight to 未分类. */}
        {d && d.uncategorized > 0 && category !== "未分类" && status !== "uncategorized" && status !== "special" && (
          <section
            aria-label="未分类提示"
            className="mt-4 flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-dashed px-4 py-2"
            style={{ borderColor: "var(--gold)", background: "var(--bg)" }}
          >
            <p className="min-w-0 flex-1 text-sm leading-tight">
              有 <b>{d.uncategorized} 条</b>帖子未分类
            </p>
            <button
              type="button"
              aria-label="去分类未分类帖子"
              onClick={() => { selectCategory("未分类"); setStatus("all"); }}
              className="shrink-0 rounded-full px-4 text-sm font-bold text-white"
              style={{ background: "var(--gold)" }}
            >
              去分类
            </button>
          </section>
        )}

        {/* ===== 特别关注更新提示 =====
            Shown whenever watched authors have something new waiting in
            the 特别关注 view (pending posts counted by specialPending)
            and the user isn't already looking at that view. */}
        {d && d.specialPending > 0 && status !== "special" && (
          <section
            aria-label="特别关注更新提示"
            className="mt-4 flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-dashed px-4 py-2"
            style={{ borderColor: "var(--gold)", background: "var(--bg)" }}
          >
            <p className="min-w-0 flex-1 text-sm leading-tight">
              特别关注中有更新
            </p>
            <button
              type="button"
              aria-label="去查看特别关注更新"
              onClick={() => setStatus("special")}
              className="shrink-0 rounded-full px-4 text-sm font-bold text-white"
              style={{ background: "var(--gold)" }}
            >
              去查看
            </button>
          </section>
        )}

        {/* ===== 搜索与筛选 ===== */}
        <section aria-label="搜索与筛选" className="mt-5">
          {/* 这一行原来放导出说明和导出按钮：导出已收进右下角悬浮球
              （页面上唯一的导出入口），这里改成常驻搜索框。吸顶栏里的
              「搜索」按钮保留，点开展开的是同一份搜索，两处共用 search
              状态，输入互相同步。 */}
          <div className="flex items-center gap-2">
            <input
              {...FIELDS.listSavedPosts.search}
              type="search"
              aria-label="搜索收藏"
              placeholder="搜正文  标签  作者  备注…支持空格分割"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onFocus={() => { setOpenPanel(null); setTagsCollapseTick((t) => t + 1); }}
              className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-sm outline-none focus:border-[var(--text)]"
            />
            {search && (
              <button
                type="button"
                aria-label="清除搜索内容"
                onClick={() => setSearch("")}
                className="min-h-0 shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs"
              >
                清除
              </button>
            )}
          </div>
          <div className="mt-4 flex flex-wrap gap-2.5 pb-1" role="tablist" aria-label="状态筛选">
            {statusTabs.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={status === t.key}
                aria-label={`${t.label}${t.count !== undefined ? ` ${t.count} 条` : ""}`}
                onClick={() => setStatus(t.key)}
                className="shrink-0 rounded-full px-3 py-1 text-xs"
                style={
                  status === t.key
                    ? { background: "var(--text)", color: "var(--bg)", fontWeight: 700 }
                    : { background: "var(--surface)", border: "1px solid var(--border)" }
                }
              >
                {t.label}{t.count !== undefined ? ` ${t.count}` : ""}
              </button>
            ))}
          </div>
          {/* Divider between the status tabs （全部/星标…) and the filter
              controls row （全部分类/全部类型…): full-width rule, the same
              length as the dividers in the comment sections. */}
          <div aria-hidden className="my-3 h-px w-full bg-[var(--border)]" />
          {exportMsg && (
            <p className="mb-3 text-xs" role="status">{exportMsg}</p>
          )}
          {status !== "special" && (
          <>
          {/* ===== 顶部常驻筛选栏 =====
              分类 / 类型 / 排序 / 多选 / 搜索 in one fixed,
              horizontally scrollable row with small type: most browsing
              starts from 全部 and hops between categories and types, so
              these are the controls that stay on screen while scrolling
              the list. It used to be position:sticky in flow, but the
              overflow-x-clip ancestors made it scroll away with the
              page, so it is now position:fixed pinned to the viewport
              top and no longer occupies its old spot.
              The expanded panels and the search input render INSIDE
              the fixed box, so they appear right under the bar wherever
              the user is. 导出 is NOT here any more: the bottom-right
              floating ball is the only export entry point. */}
          <div className="fixed inset-x-0 top-0 z-30 border-b border-[var(--border)] bg-[var(--bg)] pt-safe">
          <div className="mx-auto w-full max-w-3xl px-4 py-2">
          <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto [&::-webkit-scrollbar]:hidden" style={{ scrollbarWidth: "none" }} role="group" aria-label="筛选栏">
            <button
              type="button"
              aria-label="按分类筛选"
              aria-expanded={openPanel === "category"}
              onClick={() => setOpenPanel(openPanel === "category" ? null : "category")}
              className="min-h-0 shrink-0 whitespace-nowrap rounded-full border bg-[var(--surface)] px-2.5 py-1 text-xs"
              style={openPanel === "category" || category ? { borderColor: "var(--text)", fontWeight: 700 } : { borderColor: "var(--border)" }}
            >
              {category ? <CatText name={category} /> : "全部分类"} {openPanel === "category" ? "▴" : "▾"}
            </button>
            <button
              type="button"
              aria-label="按类型筛选"
              aria-expanded={openPanel === "media"}
              onClick={() => setOpenPanel(openPanel === "media" ? null : "media")}
              className="min-h-0 shrink-0 whitespace-nowrap rounded-full border bg-[var(--surface)] px-2.5 py-1 text-xs"
              style={openPanel === "media" || mediaType ? { borderColor: "var(--text)", fontWeight: 700 } : { borderColor: "var(--border)" }}
            >
              {mediaType ? (MEDIA_LABEL[mediaType] ?? mediaType) : "全部类型"} {openPanel === "media" ? "▴" : "▾"}
            </button>
            <button
              type="button"
              aria-label="排序方式"
              aria-expanded={openPanel === "sort"}
              onClick={() => setOpenPanel(openPanel === "sort" ? null : "sort")}
              className="min-h-0 shrink-0 whitespace-nowrap rounded-full border bg-[var(--surface)] px-2.5 py-1 text-xs"
              style={openPanel === "sort" ? { borderColor: "var(--text)", fontWeight: 700 } : { borderColor: "var(--border)" }}
            >
              {SORT_LABEL[sort]} {openPanel === "sort" ? "▴" : "▾"}
            </button>
            <button
              type="button"
              aria-label="多选模式"
              aria-pressed={selectMode}
              onClick={() => { setSelectMode((v) => !v); setSelected(new Set()); }}
              className="min-h-0 shrink-0 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs"
              style={selectMode ? { borderColor: "var(--text)", fontWeight: 700 } : undefined}
            >
              {selectMode ? "退出多选" : "多选"}
            </button>
            <button
              type="button"
              aria-label="搜索收藏"
              aria-expanded={searchOpen}
              onClick={() => { setSearchOpen((v) => !v); setOpenPanel(null); }}
              className="min-h-0 shrink-0 whitespace-nowrap rounded-full border bg-[var(--surface)] px-2.5 py-1 text-xs"
              style={searchOpen || search ? { borderColor: "var(--text)", fontWeight: 700 } : { borderColor: "var(--border)" }}
            >
              {search.trim() ? <>搜索：<span data-orig="">{search.trim().length > 10 ? `${search.trim().slice(0, 10)}…` : search.trim()}</span></> : "搜索"} {searchOpen ? "▴" : "▾"}
            </button>
          </div>
          {searchOpen && (
            <div className="mt-2 flex items-center gap-2">
              <input
                {...FIELDS.listSavedPosts.search}
                type="search"
                autoFocus
                aria-label="搜索收藏"
                placeholder="搜正文  标签  作者  备注…支持空格分割"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onFocus={() => { setOpenPanel(null); setTagsCollapseTick((t) => t + 1); }}
                className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-sm outline-none focus:border-[var(--text)]"
              />
              {search && (
                <button
                  type="button"
                  aria-label="清除搜索内容"
                  onClick={() => setSearch("")}
                  className="min-h-0 shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs"
                >
                  清除
                </button>
              )}
              <button
                type="button"
                aria-label="收起搜索框"
                onClick={() => setSearchOpen(false)}
                className="min-h-0 shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs"
              >
                收起
              </button>
            </div>
          )}
          {/* The panel scrolls internally under its own max height;
              overscroll-contain keeps scroll chaining inside it, so
              pulling past the top/bottom of a long category list never
              reaches the page and cannot trigger pull-to-refresh. On
              top of that, while any panel here is open the page's
              pull-to-refresh is suspended entirely (see the
              topBarExpanded effect above), covering pulls that start
              outside this scroll area. */}
          {(openPanel === "category" || openPanel === "media" || openPanel === "sort") && (
            <div ref={panelScrollRef} className="max-h-[70dvh] overflow-y-auto overscroll-contain pb-1">
              {openPanel === "category" && d && (
                <CategoryPanel
                  categories={d.categories}
                  byCategory={d.byCategory}
                  goneCount={d.archiveOnly}
                  total={d.total}
                  selected={category}
                  onPick={(c) => { selectCategory(c); setOpenPanel(null); scrollToTop(null); }}
                  onClearSelection={() => selectCategory("")}
                  onDone={invalidate}
                />
              )}
              {openPanel === "media" && (
                <OptionPanel
                  title="按类型筛选"
                  options={[
                    { value: "", label: "全部类型" },
                    { value: "TEXT_ONLY", label: "纯文字" },
                    { value: "IMAGE", label: "图片" },
                    { value: "VIDEO", label: "视频" },
                  ]}
                  selected={mediaType}
                  onSelect={(v) => { setMediaType(v); setOpenPanel(null); scrollToTop(null); }}
                />
              )}
              {openPanel === "sort" && (
                <OptionPanel
                  title="排序方式"
                  options={[
                    { value: "newest", label: "最新原帖" },
                    { value: "oldest", label: "最早原帖" },
                    { value: "most_liked", label: "点赞最高" },
                    { value: "author", label: "作者 A–Z" },
                  ]}
                  selected={sort}
                  onSelect={(v) => { setSort(v as SortKey); setOpenPanel(null); scrollToTop(null); }}
                />
              )}
            </div>
          )}
          </div>
          </div>
          </>
          )}

          {/* 常用标签 + 高产作者：选了分类时只显示该分类内的标签和作者 */}
          {d && status !== "archived" && status !== "special" && (d.topTags.length > 0 || d.topAuthors.length > 0 || category) && (
            <div className="mt-4 space-y-3 text-xs text-[var(--dim)]">
              {d.topTags.length > 0 && (
                <TopTags
                  key={category}
                  label={category ? <>「<CatText name={category} />」的常用标签：</> : "常用标签："}
                  tags={d.topTags}
                  onPick={(t) => fillSearchWithTag(t)}
                  collapseTick={tagsCollapseTick}
                />
              )}
              {d.topAuthors.length > 0 && (
                <p className="flex flex-wrap items-center gap-x-1 gap-y-1">
                  <span>{category ? <>「<CatText name={category} />」收藏最多的作者：</> : "收藏最多的作者："}</span>
                  {d.topAuthors.slice(0, 5).map((a) => (
                    <button key={a.username} type="button" aria-label={`查看作者 @${a.username}`} onClick={() => { setWatchErr(""); setAuthorTarget({ username: a.username, name: a.name, avatarUrl: a.avatarUrl }); }} className="mx-0.5 inline-flex items-center gap-1.5 rounded-full bg-[var(--surface2)] px-2.5 py-1 text-[var(--text)]">
                      <AuthorAvatar username={a.username} avatarUrl={a.avatarUrl} />
                      @{a.username}（{a.count}）
                    </button>
                  ))}
                </p>
              )}
              {category && d.topTags.length === 0 && d.topAuthors.length === 0 && (
                <p>「<CatText name={category} />」分类下暂无标签和作者。</p>
              )}
            </div>
          )}
        </section>

        {/* ===== 列表 ===== */}
        {status === "special" ? (
          <SpecialFeed
            categories={d?.categories ?? ["未分类"]}
            syncing={syncing}
            onAuthorClick={(p) => { setWatchErr(""); setAuthorTarget({ username: p.authorUsername, name: p.authorName, avatarUrl: p.authorAvatarUrl }); }}
            onAuthorChipClick={(a) => { setWatchErr(""); setAuthorTarget({ username: a.username, name: a.name, avatarUrl: a.avatarUrl }); }}
          />
        ) : (
        <section aria-label="收藏列表" className="mt-4 w-full min-w-0 max-w-full overflow-x-clip">
          {/* ===== 作者筛选提示条 =====
              Shown while 只看 TA 的帖子 is active so the narrowed
              list is never a silent surprise; ✕ clears the author
              filter and restores the full list. */}
          {authorFilter && (
            <div className="mb-4 flex items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2">
              <p className="min-w-0 flex-1 truncate text-sm">
                只看 <span data-orig="" className="font-bold">@{authorFilter}</span> 的帖子
              </p>
              <button
                type="button"
                aria-label={`清除作者筛选，显示全部帖子`}
                onClick={() => setAuthorFilter("")}
                className="shrink-0 rounded-full bg-[var(--surface2)] px-3 text-sm font-bold"
              >
                ✕ 清除
              </button>
            </div>
          )}
          {/* ===== AI 建议（已移到未分类栏目里）=====
              The card only appears while browsing 未分类 (by category or
              by the 待整理 status tab). Suggestions no longer render as a
              separate list here: they are painted onto the post cards
              themselves (suggested category / tags shown in place, the
              AI's one-line summary of the post appended to the note) and
              each card carries its own
              接受建议 button. Still one batch of 10 per click. */}
          {(category === "未分类" || status === "uncategorized") && d && d.uncategorized > 0 && (
            <section aria-label="AI 分类建议" className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm font-bold">AI 帮你分一分</p>
                <button
                  type="button"
                  aria-label="生成 AI 分类建议"
                  disabled={suggest.isPending || suggestRunning}
                  onClick={() => { setSuggestMsg(""); suggest.mutate(); }}
                  className="rounded-full border border-[var(--text)] px-3 text-sm font-medium disabled:opacity-50"
                >
                  {suggestRunning ? "生成中…" : suggestions.length > 0 ? "再建议 10 条" : "生成建议"}
                </button>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                给未分类的帖子建议分类和标签，一次处理 10 条。建议在后台生成，好了会自动标在下面的帖子上。可以手动编辑修改保存，也可直接接受建议。分类只会从已有分类里选，套不进任何已有分类的帖子会先留在未分类；打标签时会优先用你已经用过的标签。
              </p>
              {suggestRunning && <p className="mt-2 text-xs text-[var(--dim)]" role="status">正在后台分析这 10 条帖子，大约半分钟，生成好会自动标在帖子上，可以离开应用…</p>}
              {suggestError && <p className="mt-2 text-xs text-[var(--danger)]" role="alert">{suggestError}</p>}
              {suggestions.length > 0 && !suggestRunning && (
                <p className="mt-2 text-xs" role="status">已给 {suggestions.length} 条帖子标上建议，往下在帖子上点「接受建议」逐条应用。</p>
              )}
              {suggestions.length === 0 && !suggestRunning && pendingSug.data?.status === "done" && pendingSug.data.message && (
                <p className="mt-2 text-xs" role="status">{pendingSug.data.message}</p>
              )}
            </section>
          )}
          {list.isPending && <p className="py-10 text-center text-sm text-[var(--dim)]">正在加载收藏…</p>}
          {list.isError && (
            <div className="py-10 text-center">
              <p className="text-sm text-[var(--dim)]">列表加载失败</p>
              <button type="button" aria-label="重试加载列表" onClick={() => void list.refetch()} className="mt-2 rounded-full border border-[var(--text)] px-4 text-sm">重试</button>
            </div>
          )}
          {list.data && posts.length === 0 && (
            <div className="rounded-[var(--radius)] border border-dashed border-[var(--border)] px-4 py-12 text-center">
              {d && d.total === 0 ? (
                <>
                  <p className="font-display text-lg font-bold">收藏夹还是空的</p>
                  <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
                    点上面的「同步收藏」，把你在 Threads 里点过收藏的帖子拉进来，就能在这里分类、打标签、写备注了。
                  </p>
                </>
              ) : (
                <>
                  <p className="font-display text-lg font-bold">这个筛选下没有帖子</p>
                  <p className="mt-2 text-sm text-[var(--dim)]">换个分类、状态或清空搜索试试。</p>
                  <button
                    type="button"
                    aria-label="清除全部筛选"
                    onClick={() => { setSearch(""); setCategory(""); setMediaType(""); setAuthorFilter(""); setStatus("all"); }}
                    className="mt-3 rounded-full border border-[var(--text)] px-4 text-sm"
                  >
                    清除筛选
                  </button>
                </>
              )}
            </div>
          )}
          <ul className="w-full min-w-0 max-w-full">
            {posts.map((p, i) => (
              <Fragment key={p.id}>
                {i > 0 && (
                  <li aria-hidden="true" className="list-none">
                    <div className="border-t-4 border-double" style={{ borderColor: "var(--dim)", opacity: 0.6 }} />
                  </li>
                )}
                <PostCard
                  post={p}
                  selectMode={selectMode}
                  checked={selected.has(p.id)}
                  onToggleSelect={() => toggleSelect(p.id)}
                  onEdit={() => setEditing(p)}
                  showDelete={status === "archived"}
                  onDelete={() => { setDeleteErr(""); setDeletingPost(p); }}
                  onAuthorClick={() => { setWatchErr(""); setAuthorTarget({ username: p.authorUsername, name: p.authorName, avatarUrl: p.authorAvatarUrl }); }}
                  onUpdate={(patch) => updatePost.mutate({ id: p.id, ...patch })}
                  onTagClick={(t) => { fillSearchWithTag(t); scrollToTop(null); }}
                  suggestion={suggestionById.get(p.id) ?? null}
                  acceptingSuggestion={applySug.isPending}
                  onAcceptSuggestion={() => {
                    const s = suggestionById.get(p.id);
                    if (!s) return;
                    applySug.mutate({
                      id: p.id,
                      category: s.category,
                      tags: s.tags,
                      // The AI's summary of the post is filed into the
                      // note, appended after whatever note already exists —
                      // exactly how the pending suggestion was displayed.
                      // The classification reason never goes into the note.
                      ...(s.summary ? { note: p.note ? `${p.note}\n${s.summary}` : s.summary } : {}),
                    });
                  }}
                />
              </Fragment>
            ))}
          </ul>
          {list.data && list.data.total > posts.length && (
            <p className="mt-4 text-center text-xs text-[var(--dim)]">共 {list.data.total} 条，当前显示前 {posts.length} 条 — 用搜索或筛选缩小范围</p>
          )}
        </section>
        )}

        {/* ===== 页脚作者行 =====
            Every view renders inside this <main>, so this footer sits
            at the very bottom of all of them: centered small text
            「Made by (头像) @fdcyume」 — the avatar was restored at
            the user's request (2026-12-05) after the Made by wording
            change had dropped it. The handle AND the avatar both come
            from the by-user-ID account profile (see footerAuthor
            above), not from frozen text: AuthorAvatar renders the
            stored avatar copy and falls back to the initial-letter
            avatar until the first profile resolution lands. The
            whole line is a link to the author's Threads profile
            (threads.com/@<username>, the same origin and handle form
            as the stored post URLs). */}
        <footer className="mt-12 text-center text-xs text-[var(--dim)]">
          <a
            href={`https://www.threads.com/@${footerAuthor.username}`}
            target="_blank"
            rel="noreferrer"
            aria-label={`在 Threads 打开作者 @${footerAuthor.username} 的主页`}
            className="inline-flex items-center justify-center gap-1.5 transition-opacity hover:opacity-75"
          >
            <span>Made by</span>
            <AuthorAvatar username={footerAuthor.username} avatarUrl={footerAuthor.avatarUrl} />
            <span data-orig>@{footerAuthor.username}</span>
          </a>
        </footer>

      </main>

      {/* ===== 批量操作条 ===== */}
      {selectMode && selected.size > 0 && d && (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border)] bg-[var(--surface)] px-4 py-3 pb-safe">
          <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2">
            <span className="text-sm font-bold">已选 {selected.size} 条</span>
            <select
              aria-label="批量设置分类"
              defaultValue=""
              onChange={(e) => { if (e.target.value) bulk.mutate({ ids: [...selected], category: e.target.value }); }}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-sm"
            >
              <option value="">设为分类…</option>
              {d.categories.map((c) => <option key={c} value={c} data-orig={SYSTEM_CATEGORIES.has(c) ? undefined : ""}>{c}</option>)}
            </select>
            <button type="button" aria-label="批量加星标" onClick={() => bulk.mutate({ ids: [...selected], isStarred: true })} className="rounded-full border border-[var(--border)] px-3 text-sm">加星标</button>
            <button type="button" aria-label="导出所选帖子为 Markdown 文件" onClick={() => handleExportPosts(true)} className="rounded-full bg-[var(--text)] px-3 text-sm font-bold text-[var(--bg)]">导出所选 .md</button>
            <button type="button" aria-label="批量归档" onClick={() => { setBulkErr(""); setBulkConfirm("archive"); }} className="rounded-full border border-[var(--border)] px-3 text-sm">归档</button>
            <button
              type="button"
              aria-label="批量清空所选帖子的分类、标签和备注"
              onClick={() => { setBulkErr(""); setBulkConfirm("clear"); }}
              className="rounded-full border px-3 text-sm font-medium"
              style={{ borderColor: "var(--danger)", color: "var(--danger)" }}
            >
              清空
            </button>
          </div>
        </div>
      )}

      {/* ===== 批量清空 / 归档确认 =====
          Centered rounded dialog, same shell as the delete confirmations.
          Both bulk actions are destructive enough to confirm first: 清空
          rewrites the selected posts' category/tags/note in one go, and
          归档 hides them from the main list. The mutation only runs from
          the confirm button; 取消 just closes the dialog and the
          selection stays as it was. */}
      {bulkConfirm && selected.size > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-x-clip bg-black/50 px-4" role="alertdialog" aria-modal="true" aria-label={bulkConfirm === "clear" ? "确认批量清空" : "确认批量归档"}>
          <div className="w-full min-w-0 max-w-sm overflow-x-clip rounded-3xl bg-[var(--surface)] p-5 shadow-xl">
            <h2 className="font-display text-lg font-bold">
              {bulkConfirm === "clear" ? `清空所选 ${selected.size} 条收藏？` : `归档所选 ${selected.size} 条收藏？`}
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              {bulkConfirm === "clear"
                ? "会把这些帖子的分类改回「未分类」，并清空它们的标签和备注。帖子本身不会被删除；之后在「未分类」里点「生成建议」，AI 会重新给它们生成建议。确定要清空吗？"
                : "会把这些帖子移入「已归档」，主列表里不再显示，在「已归档」里能看到、也能随时取消归档。确定要归档吗？"}
            </p>
            {bulkErr && <p className="mt-2 text-xs text-[var(--danger)]" role="alert">{bulkErr}</p>}
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                aria-label={bulkConfirm === "clear" ? "确认批量清空" : "确认批量归档"}
                disabled={bulk.isPending}
                onClick={() => {
                  if (bulkConfirm === "clear") {
                    bulk.mutate({ ids: [...selected], category: "未分类", tags: [], note: "" });
                  } else {
                    bulk.mutate({ ids: [...selected], isArchived: true });
                  }
                }}
                className="flex-1 rounded-full py-2.5 font-bold text-white disabled:opacity-50"
                style={{ background: bulkConfirm === "clear" ? "var(--danger)" : "var(--text)", color: bulkConfirm === "clear" ? "#fff" : "var(--bg)" }}
              >
                {bulk.isPending ? "处理中…" : bulkConfirm === "clear" ? "确认清空" : "确认归档"}
              </button>
              <button
                type="button"
                aria-label={bulkConfirm === "clear" ? "取消批量清空" : "取消批量归档"}
                disabled={bulk.isPending}
                onClick={() => setBulkConfirm(null)}
                className="rounded-full border border-[var(--border)] px-5 disabled:opacity-50"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== 编辑面板 ===== */}
      {editing && (
        <EditSheet
          post={editing}
          suggestion={suggestionById.get(editing.id) ?? null}
          categories={d?.categories ?? ["未分类"]}
          onClose={() => setEditing(null)}
          onSave={(patch) => {
            // When the sheet was opened from a post carrying a pending AI
            // suggestion (the fields were prefilled from it), saving goes
            // through applySuggestion so the pending row is cleared along
            // with the save — the user reviewed/adjusted the suggestion
            // and confirmed it. Plain edits keep the updatePost path.
            if (suggestionById.has(editing.id)) {
              applySug.mutate({ id: editing.id, category: patch.category, tags: patch.tags, note: patch.note });
            } else {
              updatePost.mutate({ id: editing.id, ...patch });
            }
            setEditing(null);
          }}
        />
      )}

      {/* ===== 删除确认（已归档页）=====
          Centered rounded dialog, same shell as the category-delete
          confirmation. Deleting removes only the local copy: the text
          warns that the post comes back on the next sync unless it is
          unsaved in Threads or the original is already invisible. */}
      {deletingPost && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-x-clip bg-black/50 px-4" role="alertdialog" aria-modal="true" aria-label="确认删除帖子">
          <div className="w-full min-w-0 max-w-sm overflow-x-clip rounded-3xl bg-[var(--surface)] p-5 shadow-xl">
            <h2 className="font-display text-lg font-bold">删除这条收藏？</h2>
            <p className="long-text mt-2 line-clamp-2 text-sm text-[var(--dim)]">
              @{deletingPost.authorUsername} · {deletingPost.caption ? <span data-orig="">{deletingPost.caption.slice(0, 80)}</span> : "（无文字内容）"}
            </p>
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              这会删掉本地存的这一份。要想彻底删除、不再被同步回来，需要先在 Threads 里取消收藏这条帖子，或者等原帖被删除/隐藏（已不可见）后再删；否则下一次同步时它还会重新出现。确定要删除吗？
            </p>
            {deleteErr && <p className="mt-2 text-xs text-[var(--danger)]" role="alert">{deleteErr}</p>}
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                aria-label="确认删除这条收藏"
                disabled={delPost.isPending}
                onClick={() => delPost.mutate({ id: deletingPost.id })}
                className="flex-1 rounded-full py-2.5 font-bold text-white disabled:opacity-50"
                style={{ background: "var(--danger)" }}
              >
                {delPost.isPending ? "删除中…" : "确认删除"}
              </button>
              <button
                type="button"
                aria-label="取消删除帖子"
                disabled={delPost.isPending}
                onClick={() => setDeletingPost(null)}
                className="rounded-full border border-[var(--border)] px-5 disabled:opacity-50"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== 作者弹窗 =====
          THE shared author dialog: opened by tapping a post's avatar
          or @username anywhere, by tapping an author chip on the
          特别关注 page (via onAuthorChipClick), AND by tapping an
          author in the 收藏最多的作者 row — every entry point shows
          this one card (user requests 2026-12-05: chips share the
          new profile card; the 特别关注 page's old standalone
          profile dialog was removed; the top-authors row no longer
          jumps into search but opens this card too).
          Contents, top to bottom:
          - the author header and the 特别关注 toggle: 加入特别关注
            when they're not on the list yet, 已在特别关注中 +
            取消特别关注 when they are. The dialog stays open after
            toggling so the state change is visible.
          - a 只看 TA 的帖子 button that filters the saved list to
            this author (and closes the dialog).
          - ONLY when the author is on the 特别关注 list AND a
            profile change was detected for them: the merged
            old → new profile card (two stacked blocks, one avatar
            each spanning the @username + nickname lines, a divider
            between them, 旧 / 新 labels at the right ends).
            Non-watched authors and watched authors with no recorded
            change never see that card.
          Closing (✕ or the filter button) acknowledges a shown
          change, clearing the author's darkened chip highlight on
          the 特别关注 page; the record itself stays. */}
      {authorTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-x-clip bg-black/50 px-4" role="dialog" aria-modal="true" aria-label="作者">
          <div className="max-h-[85dvh] w-full min-w-0 max-w-sm overflow-y-auto overflow-x-clip rounded-3xl bg-[var(--surface)] p-5 shadow-xl">
            <div className="flex items-center gap-3">
              <DialogAvatar username={authorTarget.username} avatarUrl={authorTarget.avatarUrl} />
              <div className="min-w-0 flex-1">
                <p className="long-text truncate text-base font-bold">@{authorTarget.username}</p>
                {authorTarget.name && <p data-orig="" className="truncate text-sm text-[var(--dim)]">{authorTarget.name}</p>}
              </div>
              <button type="button" aria-label="关闭作者弹窗" onClick={closeAuthorDialog} className="shrink-0 rounded-full bg-[var(--surface2)] px-3 text-sm">✕</button>
            </div>
            {watchedSet.has(authorTarget.username.toLowerCase()) ? (
              <>
                <p className="mt-4 text-sm font-bold" style={{ color: "var(--gold)" }}>已在特别关注中</p>
                <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">每次同步收藏时，会顺便检查这位作者有没有发新原帖，新帖会出现在「特别关注」页里。</p>
                <button
                  type="button"
                  aria-label={`取消特别关注 @${authorTarget.username}`}
                  disabled={removeWatch.isPending}
                  onClick={() => removeWatch.mutate(authorTarget.username)}
                  className="mt-4 w-full rounded-full border py-2.5 font-bold disabled:opacity-50"
                  style={{ borderColor: "var(--danger)", color: "var(--danger)" }}
                >
                  {removeWatch.isPending ? "处理中…" : "取消特别关注"}
                </button>
              </>
            ) : (
              <>
                <p className="mt-4 text-sm leading-relaxed text-[var(--dim)]">把这位作者加入特别关注后，每次同步收藏时会顺便检查他有没有发新原帖，新帖会出现在「特别关注」页里，由你决定收不收进工作台。只检查你加入的作者，不看你的全部关注。</p>
                <button
                  type="button"
                  aria-label={`把 @${authorTarget.username} 加入特别关注`}
                  disabled={addWatch.isPending}
                  onClick={() => addWatch.mutate(authorTarget.username)}
                  className="mt-4 w-full rounded-full bg-[var(--text)] py-2.5 font-bold text-[var(--bg)] disabled:opacity-50"
                >
                  {addWatch.isPending ? "处理中…" : "加入特别关注"}
                </button>
              </>
            )}
            {watchErr && <p className="mt-2 text-xs text-[var(--danger)]" role="alert">{watchErr}</p>}
            <button
              type="button"
              aria-label={`只看 @${authorTarget.username} 的帖子`}
              onClick={() => filterToAuthor(authorTarget.username)}
              className="mt-3 w-full rounded-full border border-[var(--text)] py-2.5 font-bold"
            >
              只看 TA 的帖子
            </button>
            {authorWatched?.change && (
              <div className="mt-5 border-t border-[var(--border)] pt-4">
                <p className="text-sm font-bold">资料更新</p>
                {authorWatched.profileChangedAt && (
                  <p className="mt-1 text-xs text-[var(--dim)]">
                    {`发现于 ${fmtDateTime(authorWatched.profileChangedAt)}`}
                  </p>
                )}
                <div className="mt-3 flex min-w-0 items-center gap-3">
                  <DialogAvatar username={authorWatched.change.oldUsername} avatarUrl={authorWatched.change.oldAvatarUrl} />
                  <div className="flex min-w-0 flex-col justify-center">
                    <span className="long-text text-base font-bold leading-6">@{authorWatched.change.oldUsername}</span>
                    <span data-orig="" className="long-text text-base font-bold leading-6">{authorWatched.change.oldName || "（无昵称）"}</span>
                  </div>
                  <span aria-label="旧资料" className="ml-auto shrink-0 rounded-full bg-[var(--surface2)] px-2.5 py-1 text-sm font-bold text-[var(--dim)]">旧</span>
                </div>
                <div aria-hidden className="my-4 h-px w-full bg-[var(--border)]" />
                <div className="flex min-w-0 items-center gap-3">
                  <DialogAvatar username={authorWatched.change.newUsername} avatarUrl={authorWatched.change.newAvatarUrl} />
                  <div className="flex min-w-0 flex-col justify-center">
                    <span className="long-text text-base font-bold leading-6">@{authorWatched.change.newUsername}</span>
                    <span data-orig="" className="long-text text-base font-bold leading-6">{authorWatched.change.newName || "（无昵称）"}</span>
                  </div>
                  <span aria-label="新资料" className="ml-auto shrink-0 rounded-full bg-[var(--surface2)] px-2.5 py-1 text-sm font-bold text-[var(--dim)]">新</span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===== 右下角常驻悬浮球（展开式） =====
          Always visible. Collapsed it shows ☰; tapped, it becomes ✕
          and two icon buttons fan out above it: 导出 .md (📄) and
          回到顶部 (↑). Export follows the current view — in 特别关注
          it exports the author list, everywhere else it exports the
          currently displayed posts. This is the ONLY export entry
          point on the page (the inline export buttons and the export
          explainer text were removed by user request); the one
          exception is 导出所选 in the multi-select bar, which only
          exists while a selection is active. */}
      <div
        className="fixed right-4 z-40 flex flex-col items-end gap-3"
        style={{ bottom: selectMode && selected.size > 0 ? "5.5rem" : "1.5rem" }}
      >
        {fabOpen && (
          <>
            <button
              type="button"
              aria-label={status === "special" ? "导出特别关注作者列表为 Markdown 文件" : "导出当前展示的帖子为 Markdown 文件"}
              onClick={() => {
                setFabOpen(false);
                if (status === "special") handleExportAuthors();
                else handleExportPosts(false);
              }}
              className="flex items-center gap-2.5"
            >
              <span className="rounded-full bg-[var(--text)] px-3 py-1.5 text-sm font-medium text-[var(--bg)] shadow-md">
                {status === "special"
                  ? `导出作者 .md${(watched.data?.authors ?? []).length > 0 ? `（${(watched.data?.authors ?? []).length} 位）` : ""}`
                  : `导出 .md${posts.length > 0 ? `（${posts.length}）` : ""}`}
              </span>
              <span
                aria-hidden
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--text)] text-lg text-[var(--bg)] shadow-lg"
              >
                📄
              </span>
            </button>
            <button
              type="button"
              aria-label="回到顶部"
              onClick={(e) => {
                setFabOpen(false);
                scrollToTop(e.currentTarget);
              }}
              className="flex items-center gap-2.5"
            >
              <span className="rounded-full bg-[var(--text)] px-3 py-1.5 text-sm font-medium text-[var(--bg)] shadow-md">
                回到顶部
              </span>
              <span
                aria-hidden
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--text)] text-lg font-bold text-[var(--bg)] shadow-lg"
                style={{ opacity: showTop ? 1 : 0.55 }}
              >
                ↑
              </span>
            </button>
          </>
        )}
        <button
          type="button"
          aria-label={fabOpen ? "收起快捷操作" : "展开快捷操作（导出与回到顶部）"}
          aria-expanded={fabOpen}
          onClick={() => setFabOpen((v) => !v)}
          className="flex h-12 w-12 items-center justify-center rounded-full text-xl font-bold shadow-lg"
          style={{ background: "var(--text)", color: "var(--bg)" }}
        >
          <span aria-hidden>{fabOpen ? "✕" : "☰"}</span>
        </button>
      </div>
    </div>
  );
}

// 常用标签 facet: only the first two rows of chips are shown; the rest
// folds away behind an expand toggle so a growing tag list can't push
// the post list far down the page. Folded chips are NOT rendered at all
// (not just clipped), so no off-screen button stays focusable. How many
// chips fit in two rows depends on the viewport width and each tag's
// length, so it is measured once on mount: all chips render inside a
// container clipped to two rows (30px chips + 12px row gap = 72px), the
// first chip that lands on a third row becomes the cutoff, and from then
// on the collapsed view renders only the chips before it. The component
// remounts per category (key), which re-runs the measurement.
function TopTags({
  label, tags, onPick, collapseTick,
}: {
  label: ReactNode;
  tags: { tag: string; count: number }[];
  onPick: (t: string) => void;
  collapseTick?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  // Focusing a text box (the search box) bumps collapseTick: fold the
  // expanded list away so typing starts from the compact layout.
  useEffect(() => {
    if (collapseTick) setExpanded(false);
  }, [collapseTick]);
  const [cutoff, setCutoff] = useState<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const chips = Array.from(el.querySelectorAll<HTMLElement>("[data-chip]"));
    const first = chips[0];
    if (!first) { setCutoff(tags.length); return; }
    const firstTop = first.offsetTop;
    let rows = 1;
    let cut = tags.length;
    for (let i = 1; i < chips.length; i++) {
      const chip = chips[i];
      if (chip && chip.offsetTop > firstTop + 2) {
        rows += 1;
        if (rows === 3) { cut = i; break; }
      }
    }
    setCutoff(cut);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const measured = cutoff !== null;
  const visible = expanded || !measured ? tags : tags.slice(0, cutoff);
  const hasMore = measured && cutoff < tags.length;
  return (
    <div>
      <div
        ref={boxRef}
        className="flex flex-wrap items-center gap-x-1.5 gap-y-3"
        style={expanded ? undefined : { maxHeight: "4.5rem", overflow: "hidden" }}
      >
        <span>{label}</span>
        {visible.map((t) => (
          <button key={t.tag} data-chip type="button" aria-label={`把标签 ${t.tag} 填入搜索框`} onClick={() => onPick(t.tag)} className="inline-flex min-h-[1.875rem] items-center rounded-full bg-[var(--surface2)] px-3 py-1.5 text-xs leading-normal text-[var(--text)]">
            <span data-orig="">{t.tag}</span> · {t.count}
          </button>
        ))}
      </div>
      {hasMore && (
        <button
          type="button"
          aria-label={expanded ? "收起常用标签" : "展开全部常用标签"}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="mt-2 py-1 text-xs font-medium underline underline-offset-2"
        >
          {expanded ? "收起" : `展开全部 ${tags.length} 个标签`}
        </button>
      )}
    </div>
  );
}

function Avatar({ post }: { post: Post }) {
  const [imgOk, setImgOk] = useState(true);
  if (post.authorAvatarUrl && imgOk) {
    return (
      <img
        src={post.authorAvatarUrl}
        alt={`@${post.authorUsername} 的头像`}
        width={40}
        height={40}
        loading="lazy"
        onError={() => setImgOk(false)}
        className="h-10 w-10 shrink-0 rounded-full object-cover"
      />
    );
  }
  return (
    <div
      aria-hidden
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base font-bold text-white"
      style={{ background: avatarBg(post.authorUsername) }}
    >
      {post.authorUsername.slice(0, 1).toUpperCase()}
    </div>
  );
}

// Small avatar for a 收藏最多的作者 entry: the author's stored avatar copy
// when one exists (same source as the post-card Avatar), otherwise the
// same initial-letter fallback (letter taken from the account ID).
function AuthorAvatar({ username, avatarUrl }: { username: string; name?: string; avatarUrl: string | null }) {
  const [imgOk, setImgOk] = useState(true);
  if (avatarUrl && imgOk) {
    return (
      <img
        src={avatarUrl}
        alt=""
        width={20}
        height={20}
        loading="lazy"
        onError={() => setImgOk(false)}
        className="h-5 w-5 shrink-0 rounded-full object-cover"
      />
    );
  }
  return (
    <span
      aria-hidden
      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white"
      style={{ background: avatarBg(username) }}
    >
      {username.slice(0, 1).toUpperCase()}
    </span>
  );
}

// Avatar for the 特别关注 author dialog: the author's stored avatar
// copy when one exists, otherwise the initial-letter fallback. Sized
// h-12 (48px) on purpose: in the profile dialog it sits beside TWO
// lines of text-base / leading-6 text (24px each), so one avatar
// spans exactly the height of both lines — it is not repeated per
// line (user clarification 2026-12-05).
function DialogAvatar({ username, avatarUrl }: { username: string; avatarUrl: string | null }) {
  const [imgOk, setImgOk] = useState(true);
  // A reused DialogAvatar instance (e.g. the profile dialog's lower
  // block) must retry the image when the avatar URL changes to a new
  // picture — a latched imgOk=false from the previous URL would keep
  // showing the letter fallback for the new avatar.
  useEffect(() => { setImgOk(true); }, [avatarUrl]);
  if (avatarUrl && imgOk) {
    return (
      <img
        src={avatarUrl}
        alt={`@${username} 的头像`}
        width={48}
        height={48}
        loading="lazy"
        onError={() => setImgOk(false)}
        className="h-12 w-12 shrink-0 rounded-full object-cover"
      />
    );
  }
  return (
    <div
      aria-hidden
      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-lg font-bold text-white"
      style={{ background: avatarBg(username) }}
    >
      {username.slice(0, 1).toUpperCase()}
    </div>
  );
}

// Small initial-letter avatar for a commenter. The Threads comments API
// returns no profile-pic URL for commenters (verified against the CLI), so
// commenters get the same letter avatar post authors fall back to.
// The letter is taken from the account ID (username), matching the
// ID-based display used everywhere else on the card.
function CommentAvatar({ username }: { username: string; name?: string }) {
  return (
    <div
      aria-hidden
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-white"
      style={{ background: avatarBg(username) }}
    >
      {username.slice(0, 1).toUpperCase()}
    </div>
  );
}

// One comment's text with the same fold/expand treatment as the post
// body: text longer than 5 rendered lines is clamped to 5 lines behind an
// 展开 toggle. Whether the text actually overflows 5 lines depends on the
// viewport width, so it is measured after render (render clamped, compare
// scrollHeight against clientHeight) and the toggle only appears when it
// does. `forceExpanded` ties the comment to the post body's own expanded
// state: expanding the post expands its comments along with it, and the
// per-comment toggle steps aside while the post is expanded.
function CommentText({ text, forceExpanded = false }: { text: string; forceExpanded?: boolean }) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const shown = forceExpanded || localExpanded;
  useEffect(() => {
    const el = ref.current;
    if (!el || shown) return;
    setOverflows(el.scrollHeight > el.clientHeight + 1);
  }, [text, shown]);
  return (
    <>
      <span ref={ref} data-orig="" className={`long-text mt-1 block whitespace-pre-wrap ${shown ? "" : "line-clamp-5"}`}>{text}</span>
      {overflows && !forceExpanded && (
        <button
          type="button"
          aria-label={localExpanded ? "收起这条评论" : "展开这条评论"}
          aria-expanded={localExpanded}
          onClick={() => setLocalExpanded((v) => !v)}
          className="py-0.5 text-xs font-medium underline underline-offset-2"
        >
          {localExpanded ? "收起" : "展开"}
        </button>
      )}
    </>
  );
}

// The comment group on a post card: simply the top 3 comments by like
// count (no separate 高赞评论 group any more — user decision
// 2026-12-05). The group sits on a tinted background (--surface2,
// #F3F1EC) so the comment area reads as distinct from the post body
// above it. Comments sit nearly flush with the post text (minimal side
// padding) and are separated from each other by a light dashed divider
// instead of individual boxes. `countLabel` overrides the header count:
// the group shows the post's actual total comment count from Threads,
// not how many are stored here. `forceExpanded` is the post body's
// expanded state, forwarded to every comment so they unfold together
// with it.
function CommentGroup({
  title, comments, countLabel, forceExpanded = false,
}: {
  title: string;
  comments: Post["topComments"];
  countLabel?: number;
  forceExpanded?: boolean;
}) {
  if (comments.length === 0) return null;
  return (
    <div
      className="mt-3 w-full min-w-0 max-w-full overflow-x-clip rounded-md px-2 py-2"
      style={{ background: "var(--surface2)" }}
    >
      <p className="text-xs font-bold text-[var(--dim)]">{title} · {countLabel ?? comments.length} 条</p>
      <ul className="mt-1">
        {comments.map((c, i) => (
          <li
            key={c.commentUrl || `${c.authorUsername}-${c.likeCount}`}
            className={`py-2 text-sm leading-relaxed ${i > 0 ? "border-t border-dashed border-[var(--border)]" : ""}`}
          >
            <div className="flex items-center gap-2">
              <CommentAvatar username={c.authorUsername} />
              <span className="min-w-0 truncate font-bold">@{c.authorUsername}</span>
              <span className="shrink-0 text-xs text-[var(--dim)]">♥ {fmtLikes(c.likeCount)}</span>
              {c.commentUrl && (
                <a
                  href={c.commentUrl}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`在 Threads 打开 @${c.authorUsername} 的这条评论`}
                  className="ml-auto shrink-0 text-xs underline underline-offset-2"
                >
                  原评论 ↗
                </a>
              )}
            </div>
            <CommentText text={c.text} forceExpanded={forceExpanded} />
          </li>
        ))}
      </ul>
    </div>
  );
}

// The 特别关注 tab: at the top, a manual add-by-@username form and the
// watched-author chips (avatar + @ID, ✕ un-watches and drops that
// author's undecided posts) — the chips fold to two rows with an
// expand toggle once the list outgrows that, so a long watch list
// doesn't push the feed off-screen; below, the feed of new original posts those
// authors published since the last check, each awaiting an on-the-spot
// keep / discard decision. Keeping opens the shared organizer sheet as
// the 分类卡片 (pick a category now, or save into 未分类 and let AI
// suggestions handle it later); a kept post lands in the saved archive
// flagged 只存在本地， and a top-pinned banner （本地收藏成功 + a
// 「去原帖收藏」 jump to the original post) confirms the keep.
function SpecialFeed({
  categories, syncing, onAuthorClick, onAuthorChipClick,
}: {
  categories: string[];
  syncing: boolean;
  onAuthorClick: (p: Post) => void;
  // Tapping an author chip opens the SAME author dialog the post
  // cards use (App-level authorTarget): header, 特别关注 toggle,
  // 只看 TA 的帖子， and — when this author has a recorded profile
  // change — the merged old → new profile card inside it. There is
  // no separate profile dialog on this page any more.
  onAuthorChipClick: (a: WatchedAuthor) => void;
}) {
  const queryClient = useQueryClient();
  const [input, setInput] = useState("");
  const [formErr, setFormErr] = useState("");
  const [keepTarget, setKeepTarget] = useState<Post | null>(null);
  const [keepErr, setKeepErr] = useState("");
  const [keptNotice, setKeptNotice] = useState<{ username: string; postUrl: string } | null>(null);
  const [feedErr, setFeedErr] = useState("");
  // After adding an author whose profile (avatar) is being resolved in
  // the background, poll the author list briefly so the chip's avatar
  // appears on its own when the resolution lands; the window is bounded
  // so a profile that never resolves doesn't poll forever.
  const [avatarWaitUntil, setAvatarWaitUntil] = useState(0);

  const watched = useQuery({
    queryKey: ["watched"],
    queryFn: () => api.listWatchedAuthors({}),
    // Poll while a sync runs (a profile change lands with the sync) and
    // briefly after adding an author whose avatar is being resolved.
    refetchInterval: () => (syncing || Date.now() < avatarWaitUntil ? 4000 : false),
  });
  const feed = useQuery({
    queryKey: ["specialPosts"],
    queryFn: () => api.listSpecialPosts({}),
    refetchInterval: syncing ? 4000 : false,
  });
  const authors = watched.data?.authors ?? [];
  const posts: Post[] = feed.data?.posts ?? [];
  const lastChecked = authors
    .map((a) => a.lastCheckedAt)
    .filter((x): x is string => x !== null)
    .sort()
    .at(-1);
  // Author chips fold to two rows (same measurement approach as
  // TopTags): when the list grows, showing every chip at once pushes
  // the feed far down the page, so the collapsed view renders only
  // the chips that fit in two rows and the rest sit behind an
  // expand toggle. Adding / removing an author resets the fold so it
  // re-measures against the new list.
  const [authorsExpanded, setAuthorsExpanded] = useState(false);
  const [authorCutoff, setAuthorCutoff] = useState<number | null>(null);
  const authorBoxRef = useRef<HTMLUListElement>(null);
  const authorsKey = authors.map((a) => a.username).join(",");
  useEffect(() => {
    setAuthorCutoff(null);
    setAuthorsExpanded(false);
  }, [authorsKey]);
  useEffect(() => {
    if (authorCutoff !== null) return;
    const el = authorBoxRef.current;
    if (!el) return;
    const chips = Array.from(el.querySelectorAll<HTMLElement>("[data-chip]"));
    const first = chips[0];
    if (!first) { setAuthorCutoff(authors.length); return; }
    const firstTop = first.offsetTop;
    let rows = 1;
    let cut = authors.length;
    for (let i = 1; i < chips.length; i++) {
      const chip = chips[i];
      if (chip && chip.offsetTop > firstTop + 2) {
        rows += 1;
        if (rows === 3) { cut = i; break; }
      }
    }
    setAuthorCutoff(cut);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authorCutoff, authorsKey]);
  const authorMeasured = authorCutoff !== null;
  const visibleAuthors = authorsExpanded || !authorMeasured ? authors : authors.slice(0, authorCutoff ?? authors.length);
  const authorHasMore = authorMeasured && (authorCutoff ?? authors.length) < authors.length;

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ["watched"] });
    void queryClient.invalidateQueries({ queryKey: ["specialPosts"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    void queryClient.invalidateQueries({ queryKey: ["posts"] });
    void queryClient.invalidateQueries({ queryKey: ["allTags"] });
  };
  const addWatch = useMutation({
    mutationFn: async (username: string) => await api.addWatchedAuthor({ username }),
    onSuccess: (r) => {
      if (r.alreadyWatched) { setFormErr("这位作者已经在特别关注里了"); return; }
      setInput("");
      setFormErr("");
      // The server started a background profile resolution for this
      // author: poll the list for a bit so their avatar lands on the
      // chip without a manual refresh.
      if (r.profileSyncStarted) setAvatarWaitUntil(Date.now() + 90_000);
      void queryClient.invalidateQueries({ queryKey: ["watched"] });
      void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (e) => setFormErr(e instanceof Error ? e.message : "添加失败，请重试"),
  });
  const removeWatch = useMutation({
    mutationFn: async (username: string) => await api.removeWatchedAuthor({ username }),
    onSuccess: invalidateAll,
    onError: (e) => setFeedErr(e instanceof Error ? e.message : "取消特别关注失败，请重试"),
  });
  const keep = useMutation({
    mutationFn: async (args: Parameters<typeof api.keepSpecialPost>[0]) => await api.keepSpecialPost(args),
    onSuccess: (_r, args) => {
      const p = posts.find((x) => x.id === args.id);
      setKeepTarget(null);
      setKeepErr("");
      if (p) setKeptNotice({ username: p.authorUsername, postUrl: p.postUrl });
      invalidateAll();
    },
    onError: (e) => setKeepErr(e instanceof Error ? e.message : "收藏到工作台失败，请重试"),
  });
  const discard = useMutation({
    mutationFn: async (id: number) => await api.discardSpecialPost({ id }),
    onSuccess: invalidateAll,
    onError: (e) => setFeedErr(e instanceof Error ? e.message : "删除失败，请重试"),
  });

  return (
    <section aria-label="特别关注" className="mt-4 w-full min-w-0 max-w-full overflow-x-clip">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const v = input.trim();
          if (!v) { setFormErr("先输入要特别关注的 @用户名"); return; }
          setFormErr("");
          addWatch.mutate(v);
        }}
      >
        <label htmlFor="watch-input" className="text-sm font-bold">添加特别关注</label>
        <div className="mt-2 flex gap-2">
          <input
            id="watch-input"
            {...FIELDS.addWatchedAuthor.username}
            aria-label="输入要特别关注的作者用户名"
            placeholder="输入用户名，如@fdcyume"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-base outline-none focus:border-[var(--text)]"
          />
          <button
            type="submit"
            aria-label="添加特别关注作者"
            disabled={addWatch.isPending}
            className="shrink-0 rounded-full bg-[var(--text)] px-4 text-sm font-bold text-[var(--bg)] disabled:opacity-50"
          >
            {addWatch.isPending ? "添加中…" : "添加"}
          </button>
        </div>
        {formErr && <p className="mt-1.5 text-xs text-[var(--danger)]" role="alert">{formErr}</p>}
        <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
          同步收藏时只检查这几位作者有没有发新帖，不看你Threads的全部关注。
          <br />
          同步时也会顺便看他们有没有改用户名、昵称或头像：在此页点作者气泡能查看资料；
          <br />
          资料变更的作者按钮会变深，点开能看到旧资料和新资料对比。
        </p>
      </form>

      {watched.isPending && <p className="mt-3 text-sm text-[var(--dim)]">正在加载特别关注名单…</p>}
      {authors.length > 0 ? (
        <>
          <ul
            ref={authorBoxRef}
            className="mt-3 flex flex-wrap gap-2"
            aria-label="特别关注的作者"
            style={authorsExpanded ? undefined : { maxHeight: "6.25rem", overflow: "hidden" }}
          >
            {visibleAuthors.map((a) => (
              <li
                key={a.username}
                data-chip
                className="flex items-center gap-2 rounded-full py-1 pl-1.5 pr-2"
                style={a.hasUnseenChange
                  ? { background: "var(--text)", color: "var(--bg)", border: "1px solid var(--text)" }
                  : { background: "var(--surface)", border: "1px solid var(--border)" }}
              >
                <button
                  type="button"
                  aria-label={a.hasUnseenChange
                    ? `查看 @${a.username} 的资料更新（用户名、昵称或头像有变化）`
                    : a.change
                      ? `查看 @${a.username} 的资料（含上次更新的旧 → 新对比）`
                      : `查看 @${a.username} 的资料`}
                  onClick={() => onAuthorChipClick(a)}
                  className="flex min-w-0 items-center gap-2 rounded-full text-left"
                >
                  <AuthorAvatar username={a.username} avatarUrl={a.avatarUrl} />
                  <span className="text-sm font-bold">@{a.username}</span>
                </button>
                {a.resolveFailed && (
                  <span className="text-[11px] font-bold" style={{ color: "var(--danger)" }}>未找到该账号</span>
                )}
                <button
                  type="button"
                  aria-label={`取消特别关注 @${a.username}`}
                  disabled={removeWatch.isPending}
                  onClick={() => removeWatch.mutate(a.username)}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface2)] text-xs disabled:opacity-50"
                  style={{ color: "var(--text)" }}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
          {authorHasMore && (
            <button
              type="button"
              aria-label={authorsExpanded ? "收起特别关注作者" : "展开全部特别关注作者"}
              aria-expanded={authorsExpanded}
              onClick={() => setAuthorsExpanded((v) => !v)}
              className="mt-2 py-1 text-xs font-medium underline underline-offset-2"
            >
              {authorsExpanded ? "收起" : `展开全部 ${authors.length} 位作者`}
            </button>
          )}
          <p className="mt-2 text-xs text-[var(--dim)]">
            {lastChecked
              ? `上次检查 ${fmtDateTime(lastChecked)}，点「同步收藏」会再检查一次`
              : "还没检查过，点上面的「同步收藏」就会顺便检查"}
          </p>
        </>
      ) : (
        !watched.isPending && (
          <p className="mt-3 text-sm text-[var(--dim)]">
            还没有特别关注的作者。在上面输入 @用户名添加，或在任意帖子里点作者头像 / @用户名加入。
          </p>
        )
      )}

      {keptNotice && (
        // 置顶横幅 (user request 2026-12-05): replaces the old inline
        // gold notice card. Fixed to the viewport top so it stays
        // visible wherever the feed is scrolled; one short line, a
        // button that jumps to the original post so the user can also
        // save it in Threads, and an ✕ to dismiss.
        <div
          className="fixed inset-x-0 top-0 z-40 border-b px-4 pb-2.5 pt-safe"
          style={{ borderColor: "var(--gold)", background: "var(--gold-bg)" }}
          role="status"
        >
          <div className="mx-auto flex w-full max-w-3xl items-center gap-2 pt-2.5">
            <p className="min-w-0 flex-1 text-sm font-bold">本地收藏成功</p>
            <a
              href={keptNotice.postUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={`去原帖收藏 @${keptNotice.username} 的这条帖子`}
              className="shrink-0 rounded-full px-4 py-1.5 text-sm font-bold text-white"
              style={{ background: "var(--gold)" }}
            >
              去原帖收藏
            </a>
            <button
              type="button"
              aria-label="关闭本地收藏成功提示"
              onClick={() => setKeptNotice(null)}
              className="shrink-0 rounded-full bg-[var(--surface)] px-2.5 text-sm"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      <div aria-hidden className="my-4 h-px w-full bg-[var(--border)]" />
      {feedErr && <p className="mb-2 text-xs text-[var(--danger)]" role="alert">{feedErr}</p>}
      {feed.isPending && <p className="py-10 text-center text-sm text-[var(--dim)]">正在加载特别关注的新帖…</p>}
      {feed.isError && (
        <div className="py-10 text-center">
          <p className="text-sm text-[var(--dim)]">特别关注加载失败</p>
          <button type="button" aria-label="重试加载特别关注" onClick={() => void feed.refetch()} className="mt-2 rounded-full border border-[var(--text)] px-4 text-sm">重试</button>
        </div>
      )}
      {feed.data && posts.length === 0 && (
        <div className="rounded-[var(--radius)] border border-dashed border-[var(--border)] px-4 py-12 text-center">
          <p className="font-display text-lg font-bold">暂时没有待处理的新帖</p>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
            同步时如果特别关注的作者发了新原帖，会出现在这里，由你当场决定收不收进工作台；不收的会立刻删掉。
          </p>
        </div>
      )}
      <ul className="w-full min-w-0 max-w-full">
        {posts.map((p, i) => (
          <Fragment key={p.id}>
            {i > 0 && (
              <li aria-hidden="true" className="list-none">
                <div className="border-t-4 border-double" style={{ borderColor: "var(--dim)", opacity: 0.6 }} />
              </li>
            )}
            <PostCard
              post={p}
              special
              selectMode={false}
              checked={false}
              onToggleSelect={() => {}}
              onEdit={() => {}}
              onUpdate={() => {}}
              onTagClick={() => {}}
              suggestion={null}
              onAcceptSuggestion={() => {}}
              acceptingSuggestion={false}
              showDelete={false}
              onDelete={() => {}}
              onAuthorClick={() => onAuthorClick(p)}
              onKeep={() => { setKeepErr(""); setKeepTarget(p); }}
              onDiscard={() => discard.mutate(p.id)}
            />
          </Fragment>
        ))}
      </ul>

      {keepTarget && (
        <EditSheet
          post={keepTarget}
          suggestion={null}
          categories={categories}
          intro={"现在就可以进行分类；\n也可以直接保存到「未分类」等 AI 建议。\n保存后这条帖子只存在本地，可以查看原帖去Threads中收藏"}
          saveError={keepErr}
          onClose={() => setKeepTarget(null)}
          onSave={(patch) => keep.mutate({ id: keepTarget.id, category: patch.category, tags: patch.tags, note: patch.note })}
        />
      )}

    </section>
  );
}

function PostCard({
  post, selectMode, checked, onToggleSelect, onEdit, onUpdate, onTagClick, suggestion, onAcceptSuggestion, acceptingSuggestion, showDelete, onDelete, onAuthorClick, special = false, onKeep, onDiscard,
}: {
  post: Post;
  selectMode: boolean;
  checked: boolean;
  onToggleSelect: () => void;
  onEdit: () => void;
  onUpdate: (patch: { isStarred?: boolean; isArchived?: boolean; isGone?: boolean }) => void;
  onTagClick: (t: string) => void;
  suggestion: Suggestion | null;
  onAcceptSuggestion: () => void;
  acceptingSuggestion: boolean;
  // Only true in the 已归档 view: renders the 删除 button at the right
  // end of the type-tag row (kept away from the 查看原帖 link so the two
  // can't be mis-tapped); the actual deletion goes through the
  // page-level confirm dialog.
  showDelete: boolean;
  onDelete: () => void;
  // Tapping the author's avatar or @username opens the 特别关注 dialog
  // (add / remove this author). Present in both the saved list and the
  // 特别关注 feed.
  onAuthorClick?: () => void;
  // True in the 特别关注 feed: the card gets a 收藏到工作台 / 不收藏
  // decision row instead of the category pill and the 星标/归档 row —
  // the post is not a saved post yet. (The gold 特别关注更新 badge that
  // used to sit in the tag row was removed at the user's request,
  // 2026-12-05.)
  special?: boolean;
  onKeep?: () => void;
  onDiscard?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  // After the user taps 查看原帖, the 打不开，标为已不可见 button
  // appears to the right of 归档 in the bottom action row (no extra
  // explanatory box): a post only enters 已不可见 when the user comes
  // back and confirms there that the original could not be opened.
  // Nothing is marked automatically, and a comment link failing to
  // open never triggers this — it is only about the original post link.
  const [showGoneCheck, setShowGoneCheck] = useState(false);
  // Long Threads posts are chained: the rest of the text lives in the
  // author's own replies, stored as continuation segments. They are merged
  // into the post body but each segment is marked as a 贴主追加 block behind
  // a divider, so it never reads as part of the original caption.
  const segments = post.continuationSegments;
  const totalLen = post.caption.length + segments.reduce((n, s) => n + s.length, 0);
  const long = totalLen > 220;
  // Posts are no longer boxed cards: no side margins or frame — consecutive
  // posts are separated by the heavy double divider in the list. Only a post
  // selected in multi-select mode keeps a visible frame, drawn as an inset
  // shadow so the flat layout doesn't shift. Gone posts get no frame (user
  // decision 2026-12-05 — the red outline was removed).
  const framed = checked;
  // The post's own workspace tags (or the pending suggestion's tags)
  // are the only # chips in the tag row. The original post's Threads
  // hashtags are NOT workspace tags: the server already drops any
  // hashtag that duplicates a stored tag, and here they are filtered
  // once more against the DISPLAYED tags (a pending suggestion's tags
  // differ from the stored ones) and rendered on their own labeled
  // 原帖话题 line below the tag row — never as chips in the row — so
  // they can no longer read as duplicate "fake" tags (user report
  // 2026-12-05: tags 测试标签/AI工具 plus hashtags 测试/AI工具 painted
  // as four tag-like items). Real synced posts take the same path;
  // this was never a demo-only artifact.
  const displayedTags = suggestion ? suggestion.tags : post.tags;
  const displayedTagKeys = new Set(displayedTags.map((t) => t.trim().toLowerCase()));
  const visibleHashtags: string[] = [];
  for (const h of post.hashtags) {
    const trimmed = h.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || displayedTagKeys.has(key)) continue;
    if (visibleHashtags.some((v) => v.toLowerCase() === key)) continue;
    visibleHashtags.push(trimmed);
  }
  return (
    <li
      className={framed ? "w-full min-w-0 max-w-full px-3 py-5" : "w-full min-w-0 max-w-full py-5"}
      style={{
        boxShadow: checked ? "inset 0 0 0 2px var(--text)" : undefined,
        borderRadius: framed ? "var(--radius)" : undefined,
      }}
    >
      <div className="flex w-full min-w-0 items-start gap-3">
        {selectMode && (
          <input
            type="checkbox"
            aria-label={`选择 @${post.authorUsername} 的帖子`}
            checked={checked}
            onChange={onToggleSelect}
            className="mt-1.5 h-5 w-5 shrink-0 accent-black"
          />
        )}
        {onAuthorClick ? (
          <button
            type="button"
            aria-label={`查看 @${post.authorUsername} 的特别关注状态`}
            onClick={onAuthorClick}
            className="shrink-0 rounded-full"
          >
            <Avatar post={post} />
          </button>
        ) : (
          <Avatar post={post} />
        )}
        <div className="min-w-0 flex-1">
          {/* Header line in the user-requested format: 作者名 日期 ♥ 点赞数
              all on one line, with 查看原帖 ↗ keeping its place at the
              right end of that same line; the media-type tag row （纯文字
              etc.) sits on its own line below. The name truncates first
              (min-w-0 + truncate) so the date, likes and link never get
              pushed off the row on a narrow screen. */}
          <div className="flex items-center gap-x-2">
            {onAuthorClick ? (
              <button
                type="button"
                aria-label={`查看 @${post.authorUsername} 的特别关注状态`}
                onClick={onAuthorClick}
                className="min-w-0 truncate text-left text-[15px] font-bold"
              >
                @{post.authorUsername}
              </button>
            ) : (
              <span className="min-w-0 truncate text-[15px] font-bold">@{post.authorUsername}</span>
            )}
            <span className="shrink-0 text-xs text-[var(--dim)]">{fmtDate(post.postCreatedAt)}</span>
            <span className="shrink-0 text-xs text-[var(--dim)]">♥ {fmtLikes(post.likeCount)}</span>
            {post.isStarred && <span className="shrink-0" aria-label="已星标" style={{ color: "var(--gold)" }}>★</span>}
            <div className="ml-auto shrink-0">
              <a
                href={post.postUrl}
                target="_blank"
                rel="noreferrer"
                aria-label={`在 Threads 打开 @${post.authorUsername} 的原帖`}
                onClick={() => { if (!post.goneFromThreads && !special) setShowGoneCheck(true); }}
                className="rounded-full bg-[var(--text)] px-3 py-1 text-xs font-bold text-[var(--bg)] shadow-sm transition-opacity hover:opacity-85"
              >
                查看原帖 ↗
              </a>
            </div>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-[var(--surface2)] px-1.5 py-0.5 text-[10px] text-[var(--dim)]">{MEDIA_LABEL[post.mediaType] ?? post.mediaType}</span>
            {post.isLocalOnly && <span className="rounded-full px-2 py-0.5 text-[10px] font-bold" style={{ background: "var(--gold-bg)", color: "var(--gold)" }}>只存在本地</span>}
            {segments.length > 0 && <span className="rounded bg-[var(--surface2)] px-1.5 py-0.5 text-[10px] text-[var(--dim)]">含贴主追加 {segments.length} 段</span>}
            {post.pinnedComment && <span className="rounded px-1.5 py-0.5 text-[10px] font-bold" style={{ background: "var(--gold-bg)", color: "var(--gold)" }}>有置顶评论</span>}
            {post.goneFromThreads && <span className="rounded-full px-2 py-0.5 text-[10px] font-bold text-white" style={{ background: "var(--danger)" }}>原帖已不可见</span>}
            {suggestion && <span className="rounded-full px-2 py-0.5 text-[10px] font-bold" style={{ background: "var(--gold-bg)", color: "var(--gold)" }}>AI 已建议分类</span>}
            {showDelete && (
              <button
                type="button"
                aria-label="删除这条已归档收藏"
                onClick={onDelete}
                // Sits at the right end of this type-tag row, well away
                // from the 查看原帖 link in the header row above, so the
                // two can't be mis-tapped. Same pill geometry as 查看原帖
                // (rounded-full, px-3 py-1, text-xs, shadow-sm); min-h-0
                // overrides theme.css's 2.25rem button min-height, which
                // would otherwise make it a taller, less round pill.
                className="ml-auto min-h-0 shrink-0 rounded-full border px-3 py-1 text-xs font-bold shadow-sm"
                style={{ borderColor: "var(--danger)", color: "var(--danger)" }}
              >
                删除
              </button>
            )}
          </div>
          {/* The 打不开，标为已不可见 button no longer lives in a
              separate explanatory box here: after 查看原帖 is tapped it
              appears inline in the bottom action row, directly to the
              right of 归档 (see below). */}
          {post.caption ? (
            <p data-orig="" className={`long-text mt-1.5 whitespace-pre-wrap text-[15px] leading-relaxed ${expanded || !long ? "" : "line-clamp-4"}`}>
              {post.caption}
            </p>
          ) : (
            <p className={`long-text mt-1.5 whitespace-pre-wrap text-[15px] leading-relaxed ${expanded || !long ? "" : "line-clamp-4"}`}>
              （无文字内容）
            </p>
          )}
          {(!long || expanded) && segments.map((seg, i) => (
            <div key={i} className="mt-2.5">
              <div className="flex items-center gap-2" role="separator" aria-label={`贴主追加第 ${i + 1} 段`}>
                <span className="h-px flex-1 bg-[var(--border)]" aria-hidden />
                <span className="text-[11px] font-bold text-[var(--dim)]">贴主追加{segments.length > 1 ? ` · ${i + 1}` : ""}</span>
                <span className="h-px flex-1 bg-[var(--border)]" aria-hidden />
              </div>
              <p data-orig="" className="long-text mt-1.5 whitespace-pre-wrap text-[15px] leading-relaxed">{seg}</p>
            </div>
          ))}
          {long && (
            <button type="button" aria-label={expanded ? "收起正文" : "展开全文"} onClick={() => setExpanded((v) => !v)} className="mt-0.5 py-1 text-xs font-medium underline underline-offset-2">
              {expanded ? "收起" : "展开全文"}
            </button>
          )}
          {post.pinnedComment && (
            <div className="mt-2 rounded-lg border px-2 py-2.5" style={{ borderColor: "var(--gold)", background: "var(--gold-bg)" }}>
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <span className="rounded-full px-2 py-0.5 text-[10px] font-bold text-white" style={{ background: "var(--gold)" }}>贴主置顶评论</span>
                <CommentAvatar username={post.pinnedComment.authorUsername} />
                <span className="text-sm font-bold">@{post.pinnedComment.authorUsername}</span>
                <span className="text-xs text-[var(--dim)]">♥ {fmtLikes(post.pinnedComment.likeCount)}</span>
                {post.pinnedComment.commentUrl && (
                  <a
                    href={post.pinnedComment.commentUrl}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`在 Threads 打开 @${post.pinnedComment.authorUsername} 的置顶评论`}
                    className="ml-auto shrink-0 text-xs underline underline-offset-2"
                  >
                    原评论 ↗
                  </a>
                )}
              </div>
              <div className="text-sm leading-relaxed">
                <CommentText text={post.pinnedComment.text} forceExpanded={expanded} />
              </div>
            </div>
          )}
          {/* The note block also carries a pending AI suggestion's
              summary of the post, appended after the stored note —
              accepting the suggestion saves exactly this combined text
              as the note. The classification reason is never shown or
              saved here. */}
          {(post.note || suggestion?.summary) && (
            <p className="long-text mt-2 whitespace-pre-wrap rounded-lg bg-[var(--surface2)] px-3 py-2 text-sm">
              <span className="mr-1 text-xs font-bold text-[var(--dim)]">备注</span>
              <span data-orig="">{post.note}{post.note && suggestion?.summary ? "\n" : ""}{suggestion?.summary ?? ""}</span>
            </p>
          )}
          <CommentGroup
            title="评论"
            comments={post.topComments}
            countLabel={post.commentTotal ?? undefined}
            forceExpanded={expanded}
          />
          {post.archivedAt && (
            <p className="mt-1.5 text-[11px] text-[var(--dim)]">
              本地存档于 {fmtDate(post.archivedAt)}
            </p>
          )}
          {special ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-2.5">
              <button
                type="button"
                aria-label="把这条帖子收藏到工作台"
                onClick={onKeep}
                className="rounded-full bg-[var(--text)] px-4 py-1.5 text-xs font-bold text-[var(--bg)]"
              >
                收藏到工作台
              </button>
              <button
                type="button"
                aria-label="不收藏这条帖子，立刻删除"
                onClick={onDiscard}
                className="rounded-full border px-4 py-1.5 text-xs font-medium"
                style={{ borderColor: "var(--danger)", color: "var(--danger)" }}
              >
                不收藏
              </button>
            </div>
          ) : (
          <>
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {/* The category pill is now the entry point to the whole
                organizer sheet (分类 / 标签 / 备注）: the old standalone
                「标签 / 备注」 button below the post is gone, and tapping
                the category opens the sheet that edits all three. While an
                AI suggestion is pending, the pill and the tag chips show
                the SUGGESTED category and tags (gold dashed styling)
                instead of the stored ones, the sheet opens prefilled with
                the suggested values, and an 接受建议 button anchors the
                right end of this row (just above the 星标 divider row).
                Suggestions only ever name existing categories — the AI
                no longer proposes new ones. */}
            <button
              type="button"
              aria-label="打开整理面板"
              onClick={onEdit}
              className="rounded-full px-2.5 py-1 text-xs font-bold"
              style={suggestion
                ? { background: "var(--gold-bg)", color: "var(--gold)", border: "1.5px dashed var(--gold)" }
                : post.category === "未分类"
                  ? { background: "var(--gold-bg)", color: "var(--gold)", border: "1px dashed var(--gold)" }
                  : { background: "var(--text)", color: "var(--bg)" }}
            >
              {suggestion ? <>AI 建议 · <CatText name={suggestion.category} /></> : <CatText name={post.category} />} ✎
            </button>
            {displayedTags.map((t) => (
              <button
                key={t}
                type="button"
                aria-label={`把标签 ${t} 填入搜索框`}
                onClick={() => onTagClick(t)}
                className="rounded-full bg-[var(--surface2)] px-2.5 py-1.5 text-xs"
                style={suggestion ? { background: "var(--gold-bg)", color: "var(--gold)" } : undefined}
              >
                <span data-orig="">#{t}</span>
              </button>
            ))}
            {/* The accept button anchors the far right of this row — the
                row directly above the divider over the 星标/归档 row —
                so it reads as the post's bottom-right action. */}
            {suggestion && (
              <button
                type="button"
                aria-label="接受 AI 分类建议"
                disabled={acceptingSuggestion}
                onClick={onAcceptSuggestion}
                className="ml-auto shrink-0 rounded-full px-3 py-1 text-xs font-bold text-white disabled:opacity-50"
                style={{ background: "var(--gold)" }}
              >
                ✓ 接受建议
              </button>
            )}
          </div>
          {visibleHashtags.length > 0 && (
            <p className="long-text mt-1.5 text-xs text-[var(--dim)]">
              原帖话题：
              {visibleHashtags.slice(0, 3).map((h) => (
                <span key={h} data-orig=""> #{h}</span>
              ))}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-[var(--border)] pt-2">
            <button type="button" aria-label={post.isStarred ? "取消星标" : "加星标"} onClick={() => onUpdate({ isStarred: !post.isStarred })} className="px-2 py-1.5 text-xs" style={post.isStarred ? { color: "var(--gold)", fontWeight: 700 } : undefined}>
              {post.isStarred ? "★ 已星标" : "☆ 星标"}
            </button>
            {post.isArchived ? (
              <button type="button" aria-label="取消归档" onClick={() => onUpdate({ isArchived: false })} className="px-2 py-1.5 text-xs">取消归档</button>
            ) : (
              <button type="button" aria-label="归档这条收藏" onClick={() => onUpdate({ isArchived: true })} className="px-2 py-1.5 text-xs text-[var(--dim)]">归档</button>
            )}
            {showGoneCheck && !post.goneFromThreads && (
              <button type="button" aria-label="原帖打不开，标为已不可见" onClick={() => { onUpdate({ isGone: true }); setShowGoneCheck(false); }} className="px-2 py-1.5 text-xs" style={{ color: "var(--danger)" }}>打不开，标为已不可见</button>
            )}
            {post.goneFromThreads && (
              <button type="button" aria-label="取消已不可见标记" onClick={() => onUpdate({ isGone: false })} className="px-2 py-1.5 text-xs" style={{ color: "var(--danger)" }}>取消已不可见</button>
            )}
          </div>
          </>
          )}
        </div>
      </div>
    </li>
  );
}

function EditSheet({
  post, suggestion, categories, onClose, onSave, intro, saveError,
}: {
  post: Post;
  suggestion: Suggestion | null;
  categories: string[];
  onClose: () => void;
  onSave: (patch: { category: string; tags: string[]; note: string }) => void;
  // Optional explanatory line under the header — the 特别关注 keep flow
  // reuses this sheet as its 分类卡片 and explains the choice there.
  intro?: string;
  // Optional save failure shown above the buttons (the keep flow's
  // mutation reports through the parent, which keeps the sheet open).
  saveError?: string;
}) {
  // When the post carries a pending AI suggestion, the sheet opens
  // prefilled with the SUGGESTED values — category, tags, and the note
  // composed exactly as the card displays it (stored note + the AI's
  // summary of the post appended) — so the user adjusts the AI's
  // proposal instead of starting from a blank/stale form. Saving
  // applies whatever is in the fields, same as a normal edit.
  const [cat, setCat] = useState(suggestion?.category ?? post.category);
  // The category picker is a dropdown, not an always-open list: collapsed
  // it shows only the current category; tapping it expands every option,
  // and picking one collapses it again.
  const [catOpen, setCatOpen] = useState(false);
  const [tagsText, setTagsText] = useState((suggestion?.tags ?? post.tags).join("，"));
  const [note, setNote] = useState(
    suggestion?.summary
      ? post.note
        ? `${post.note}\n${suggestion.summary}`
        : suggestion.summary
      : post.note,
  );
  // Keyboard avoidance (the option the user picked: auto-scroll above
  // the keyboard). The sheet is bottom-anchored, so the on-screen
  // keyboard would cover its lower fields — the note box especially.
  // Track the keyboard height through visualViewport (layout viewport
  // height minus the still-visible viewport) and pad the overlay by
  // that amount so the whole sheet lifts above the keyboard; when a
  // field gains focus, scroll the sheet so the field sits in the
  // upper-middle of the visible area. Small insets (browser chrome
  // showing/hiding while scrolling) stay under the 80px threshold and
  // are ignored.
  const sheetRef = useRef<HTMLDivElement>(null);
  const [kbInset, setKbInset] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const occluded = window.innerHeight - vv.height - vv.offsetTop;
      setKbInset(occluded > 80 ? Math.round(occluded) : 0);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  const scrollFieldAboveKeyboard = (e: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    // The keyboard needs ~300ms to finish opening (and the overlay
    // padding to apply), so scroll after it settles, then once more a
    // little later in case the first pass raced the animation.
    for (const delay of [350, 700]) {
      window.setTimeout(() => {
        const sheet = sheetRef.current;
        if (!sheet || document.activeElement !== el) return;
        const elRect = el.getBoundingClientRect();
        const sheetRect = sheet.getBoundingClientRect();
        const target =
          sheet.scrollTop + (elRect.top - sheetRect.top) - sheet.clientHeight * 0.35;
        sheet.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
      }, delay);
    }
  };
  // Suggestions only ever name existing categories (AI no longer
  // proposes new ones, and the server only surfaces suggestions whose
  // category still exists), so the dropdown is exactly the category
  // list — a suggested name is never injected into it.
  const catOptions = categories;
  // The removable tag chips must follow the current input text, not the
  // post's stored tags: deriving them from post.tags left the chip on
  // screen after it was deleted from the text.
  const currentTags = [...new Set(tagsText.split(/[，,]/).map((x) => x.trim()).filter(Boolean))];
  // Expandable tag set: the full tag vocabulary across all saved posts
  // (getDashboard's topTags is capped at 12, so this has its own query).
  // Tags already selected for this post are hidden from the set — they
  // already show as removable chips in the "#标签" row above, so listing
  // them again would be a duplicate. Tapping a tag in the set adds it
  // to the text box (and it then disappears from the set); removing a
  // chip above makes the tag reappear here.
  const [tagsOpen, setTagsOpen] = useState(false);
  const allTags = useQuery({ queryKey: ["allTags"], queryFn: () => api.listAllTags({}) });
  const poolTags = allTags.data?.tags ?? [];
  const poolCounts = useMemo(() => new Map(poolTags.map((t) => [t.tag, t.count])), [poolTags]);
  const orderedPool = useMemo(
    () => poolTags.map((t) => t.tag).filter((t) => !currentTags.includes(t)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [poolTags, tagsText],
  );
  const togglePoolTag = (t: string) => {
    if (currentTags.includes(t)) {
      setTagsText(currentTags.filter((x) => x !== t).join("，"));
    } else {
      setTagsText([...currentTags, t].join("，"));
    }
  };
  // Tapping into a text box (the tags input or the note textarea) folds
  // away whatever is expanded in this sheet — the category dropdown
  // (全部分类列表) and the 全部标签 set — so the field and the keyboard
  // get the room; the usual scroll-above-keyboard behaviour still runs.
  const handleTextFocus = (e: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setCatOpen(false);
    setTagsOpen(false);
    scrollFieldAboveKeyboard(e);
  };
  // 清空 only resets the sheet's local editing state: category back to
  // 未分类, tags and note emptied. Nothing is written until 保存 is
  // tapped — 取消 (or the ✕) discards the cleared state entirely, same
  // as any other unsaved edit in this sheet. When the cleared state IS
  // saved, the save paths in App (updatePost / applySuggestion) both
  // file the post under 未分类 and drop any pending AI suggestion for
  // it, so the post returns to the uncategorized pool and the next
  // 生成建议 run will pick it up and suggest for it again.
  //
  // Misclick recovery: the first 清空 tap snapshots the values it is
  // about to wipe. While the sheet still sits in that just-cleared
  // state, a red hint appears to the right of the button ("点错了？
  // 再按一次恢复") and tapping 清空 again restores the snapshot
  // instead of clearing again. If the user edits anything after
  // clearing, the hint disappears and the next tap is a fresh clear
  // with a fresh snapshot.
  const [undoSnapshot, setUndoSnapshot] = useState<{
    cat: string;
    tagsText: string;
    note: string;
  } | null>(null);
  const isCleared = cat === "未分类" && currentTags.length === 0 && note === "";
  const canRestore = undoSnapshot !== null && isCleared;
  const handleClear = () => {
    if (canRestore && undoSnapshot) {
      setCat(undoSnapshot.cat);
      setTagsText(undoSnapshot.tagsText);
      setNote(undoSnapshot.note);
      setUndoSnapshot(null);
      setCatOpen(false);
      setTagsOpen(false);
      return;
    }
    if (isCleared) return;
    setUndoSnapshot({ cat, tagsText, note });
    setCat("未分类");
    setTagsText("");
    setNote("");
    setCatOpen(false);
    setTagsOpen(false);
  };
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center overflow-x-clip bg-black/50 sm:items-center"
      role="dialog"
      aria-label="编辑收藏"
      style={{ paddingBottom: kbInset, transition: "padding-bottom 0.25s ease" }}
    >
      <div
        ref={sheetRef}
        className="max-h-[88vh] w-full min-w-0 max-w-lg overflow-x-clip overflow-y-auto rounded-t-2xl bg-[var(--surface)] p-5 pb-safe sm:rounded-2xl"
        style={kbInset ? { maxHeight: `calc(100dvh - ${kbInset}px)` } : undefined}
      >
        <div className="flex items-center justify-between gap-2">
          {/* 清空 sits on the LEFT, right after the title — deliberately
              far from the ✕ close button on the right, so a tap aimed
              at closing the sheet can never land on 清空 by mistake. */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <h2 className="font-display shrink-0 text-lg font-bold">整理这条收藏</h2>
            <button
              type="button"
              aria-label={canRestore ? "恢复清空前的内容" : "清空分类、标签和备注"}
              disabled={isCleared && !canRestore}
              onClick={handleClear}
              className="shrink-0 rounded-full border px-3 text-sm font-medium disabled:opacity-40"
              style={{ borderColor: "var(--danger)", color: "var(--danger)" }}
            >
              清空
            </button>
            {canRestore && (
              <span className="text-xs font-medium" style={{ color: "var(--danger)" }} role="status">
                点错了？再按一次恢复
              </span>
            )}
          </div>
          <button type="button" aria-label="关闭编辑" onClick={onClose} className="shrink-0 rounded-full bg-[var(--surface2)] px-3 text-sm">✕</button>
        </div>
        <p className="long-text mt-2 line-clamp-2 text-sm text-[var(--dim)]">@{post.authorUsername} · <span data-orig="">{post.caption.slice(0, 80)}</span></p>
        {intro && (
          <p className="mt-2 whitespace-pre-line rounded-lg px-3 py-2 text-xs leading-relaxed" style={{ background: "var(--gold-bg)", color: "var(--gold)" }}>
            {intro}
          </p>
        )}
        {suggestion && (
          <p className="mt-2 rounded-lg px-3 py-2 text-xs leading-relaxed" style={{ background: "var(--gold-bg)", color: "var(--gold)" }}>
            下面已预填 AI 建议的分类、标签，备注里是 AI 对这条帖子的一句总结，可以直接改，点「保存」就会按现在的内容存下来。
          </p>
        )}
        <p id="edit-cat-label" className="mt-4 text-sm font-bold">分类</p>
        {/* Single-select dropdown in the same visual language as the
            filter panels: collapsed it is one row showing the current
            category (bold, inset ring, chevron); tapping it expands the
            option list (surface2 rows, selected = bold + ring + ✓);
            picking an option sets it and collapses the list again. The
            expanded list shows only 4 rows at a time (9.75rem = 4 rows
            of 36px + 3 gaps) and scrolls internally, so the sheet card
            itself never grows tall enough to need sliding. */}
        <button
          type="button"
          aria-label={`选择分类，当前：${cat}`}
          aria-expanded={catOpen}
          aria-haspopup="listbox"
          onClick={() => setCatOpen((v) => !v)}
          className="mt-2 flex w-full items-center justify-between rounded-lg bg-[var(--surface2)] px-3 py-2 text-left text-sm font-bold"
          style={{ boxShadow: "inset 0 0 0 1.5px var(--text)" }}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="long-text"><CatText name={cat} /></span>
          </span>
          <span aria-hidden className="shrink-0 pl-2">{catOpen ? "▴" : "▾"}</span>
        </button>
        {catOpen && (
          <ul
            role="listbox"
            aria-labelledby="edit-cat-label"
            className="mt-1.5 space-y-1 overflow-y-auto"
            style={{ maxHeight: "9.75rem" }}
          >
            {catOptions.map((c) => {
              const isSel = cat === c;
              return (
                <li key={c}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSel}
                    aria-label={`分类：${c}`}
                    onClick={() => { setCat(c); setCatOpen(false); }}
                    className="flex w-full items-center justify-between rounded-lg bg-[var(--surface2)] px-3 py-2 text-left text-sm"
                    style={isSel ? { fontWeight: 700, boxShadow: "inset 0 0 0 1.5px var(--text)" } : undefined}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="long-text"><CatText name={c} /></span>
                    </span>
                    {isSel && <span aria-hidden>✓</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <label htmlFor="edit-tags" className="mt-4 block text-sm font-bold">标签</label>
        <input
          id="edit-tags"
          aria-label="编辑标签，用逗号分隔"
          placeholder="如：简历，面试，工具（用逗号分隔，最多 12 个）"
          value={tagsText}
          onChange={(e) => setTagsText(e.target.value)}
          onFocus={handleTextFocus}
          className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
        />
        {/* The "#标签" row: the selected tags as removable chips, with
            the tag-set expand button anchored at the row's right end. */}
        <div className="mt-2 flex items-start gap-1.5">
          <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
            {currentTags.map((t) => (
              <button
                key={t}
                type="button"
                aria-label={`删除标签 ${t}`}
                onClick={() => setTagsText(currentTags.filter((x) => x !== t).join("，"))}
                className="rounded-full bg-[var(--surface2)] px-2.5 py-1.5 text-xs"
              >
                <span data-orig="">#{t}</span> ✕
              </button>
            ))}
            {currentTags.length === 0 && <span className="py-1.5 text-xs text-[var(--dim)]">还没有选标签</span>}
          </div>
          <button
            type="button"
            aria-label={tagsOpen ? "收起标签集" : "展开标签集"}
            aria-expanded={tagsOpen}
            onClick={() => setTagsOpen((v) => !v)}
            className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium"
          >
            全部标签 {tagsOpen ? "▴" : "▾"}
          </button>
        </div>
        {/* Expanded tag set: a three-row window the unselected part of
            the vocabulary scrolls through. Already-selected tags are
            hidden here (they live in the chip row above); tapping a
            tag adds it to the text box and it leaves this set. */}
        {tagsOpen && (
          <div
            className="mt-2 flex flex-wrap content-start gap-1.5 overflow-y-auto rounded-lg border border-[var(--border)] p-2"
            style={{ maxHeight: "8.5rem" }}
            role="group"
            aria-label="全部标签集，点标签可加入输入框"
          >
            {orderedPool.length === 0 && (
              <p className="px-1 py-1 text-xs text-[var(--dim)]">没有更多可选的标签了，在上面的输入框里按逗号分隔输入新标签，就会收进标签集。</p>
            )}
            {orderedPool.map((t) => {
              const count = poolCounts.get(t);
              return (
                <button
                  key={t}
                  type="button"
                  aria-label={`选择标签 ${t}`}
                  onClick={() => togglePoolTag(t)}
                  className="rounded-full px-2.5 py-1.5 text-xs"
                  style={{ background: "var(--surface2)" }}
                >
                  <span data-orig="">#{t}</span>{count ? ` · ${count}` : ""}
                </button>
              );
            })}
          </div>
        )}
        <label htmlFor="edit-note" className="mt-4 block text-sm font-bold">备注<span className="ml-2 text-xs font-normal text-[var(--dim)]">按住文本框右下角可以往下拉长</span></label>
        <textarea
          id="edit-note"
          {...FIELDS.updatePost.note}
          aria-label="编辑备注"
          placeholder="为什么存这条？打算怎么用？"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onFocus={handleTextFocus}
          rows={3}
          className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
        />
        {saveError && <p className="mt-3 text-xs text-[var(--danger)]" role="alert">{saveError}</p>}
        <div className="mt-5 flex gap-2">
          <button
            type="button"
            aria-label="保存整理结果"
            onClick={() => {
              onSave({
                category: cat,
                tags: tagsText.split(/[，,]/).map((x) => x.trim()).filter(Boolean).slice(0, 12),
                note,
              });
            }}
            className="flex-1 rounded-full bg-[var(--text)] py-2.5 font-bold text-[var(--bg)]"
          >
            保存
          </button>
          <button type="button" aria-label="取消编辑" onClick={onClose} className="rounded-full border border-[var(--border)] px-5">取消</button>
        </div>
      </div>
    </div>
  );
}


// Generic collapsible option card used by the 类型 and 排序 filter panels:
// the same framed card shell as the 分类 panel, one tappable row per
// option, the current choice bolded with an inset ring and a ✓.
function OptionPanel({
  title, options, selected, onSelect,
}: {
  title: string;
  options: { value: string; label: string }[];
  selected: string;
  onSelect: (v: string) => void;
}) {
  return (
    <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <p className="text-sm font-bold">{title}</p>
      <ul className="mt-2 space-y-1">
        {options.map((o) => (
          <li key={o.value}>
            <button
              type="button"
              aria-label={`${title}：${o.label}`}
              aria-pressed={selected === o.value}
              onClick={() => onSelect(o.value)}
              className="flex w-full items-center justify-between rounded-lg bg-[var(--surface2)] px-3 py-2 text-left text-sm"
              style={selected === o.value ? { fontWeight: 700, boxShadow: "inset 0 0 0 1.5px var(--text)" } : undefined}
            >
              <span>{o.label}</span>
              {selected === o.value && <span aria-hidden>✓</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// The 分类 filter as a collapsible card: category management is integrated
// here instead of living behind a separate 分类管理 button. The rows pick
// the active category filter (全部分类 included), each row shows its post
// count, deletable categories carry their own delete button, and the form
// at the bottom adds a new category. 「未分类」 and the system category
// 「已不可见」 can never be deleted. The list window shows 6 rows at a
// time and scrolls internally beyond that, so the 新建分类 form stays
// reachable without sliding the whole page.
function CategoryPanel({
  categories, byCategory, goneCount, total, selected, onPick, onClearSelection, onDone,
}: {
  categories: string[];
  byCategory: { name: string; count: number }[];
  goneCount: number;
  total: number;
  selected: string;
  onPick: (c: string) => void;
  onClearSelection: () => void;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  // Deleting a category is destructive enough to confirm first: the button
  // only says 删除， and this state holds the category awaiting confirmation.
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: async (n: string) => await api.addCategory({ name: n }),
    onSuccess: () => { setName(""); setErr(""); onDone(); void queryClient.invalidateQueries({ queryKey: ["dashboard"] }); },
    onError: (e) => setErr(e instanceof Error ? e.message : "添加失败"),
  });
  const del = useMutation({
    mutationFn: async (n: string) => await api.deleteCategory({ name: n }),
    onSuccess: (_r, n) => { setConfirmDelete(null); if (n === selected) onClearSelection(); onDone(); void queryClient.invalidateQueries({ queryKey: ["dashboard"] }); },
    onError: (e) => setErr(e instanceof Error ? e.message : "删除失败"),
  });
  const countOf = (n: string) => (n === "已不可见" ? goneCount : byCategory.find((c) => c.name === n)?.count ?? 0);
  const ring = (active: boolean) => (active ? { boxShadow: "inset 0 0 0 1.5px var(--text)" } : undefined);
  return (
    <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <p className="text-sm font-bold">分类</p>
      <ul className="mt-2 space-y-1 overflow-y-auto overscroll-contain" style={{ maxHeight: "14.75rem" }}>
        <li>
          <button
            type="button"
            aria-label="筛选全部分类"
            aria-pressed={selected === ""}
            onClick={() => onPick("")}
            className="flex w-full items-center justify-between rounded-lg bg-[var(--surface2)] px-3 py-2 text-left text-sm"
            style={selected === "" ? { fontWeight: 700, ...ring(true) } : undefined}
          >
            <span>全部分类 <span className="text-xs font-normal text-[var(--dim)]">· {total} 条</span></span>
            {selected === "" && <span aria-hidden>✓</span>}
          </button>
        </li>
        {categories.map((c) => (
          <li key={c} className="flex items-center gap-1 rounded-lg bg-[var(--surface2)] px-3 py-1" style={ring(selected === c)}>
            <button
              type="button"
              aria-label={`筛选分类 ${c}`}
              aria-pressed={selected === c}
              onClick={() => onPick(c)}
              className="min-w-0 flex-1 py-1 text-left text-sm"
              style={selected === c ? { fontWeight: 700 } : undefined}
            >
              <CatText name={c} /> <span className="text-xs font-normal text-[var(--dim)]">· {countOf(c)} 条</span>
            </button>
            {selected === c && <span aria-hidden className="shrink-0 text-sm">✓</span>}
            {c !== "未分类" && c !== "已不可见" && (
              <button
                type="button"
                aria-label={`删除分类 ${c}`}
                disabled={del.isPending}
                onClick={() => { setErr(""); setConfirmDelete(c); }}
                className="shrink-0 px-2 py-1 text-xs font-medium text-[var(--danger)]"
              >
                删除
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-3 border-t border-[var(--border)] pt-3">
        <p className="text-sm font-bold">新建分类</p>
        <div className="mt-2 flex gap-2">
          <input
            {...FIELDS.addCategory.name}
            aria-label="新分类名称"
            placeholder="新分类名，如：面试准备"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="min-w-0 flex-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5"
          />
          <button
            type="button"
            aria-label="添加分类"
            disabled={add.isPending}
            onClick={() => {
              if (!name.trim()) { setErr("先输入分类名"); return; }
              add.mutate(name.trim());
            }}
            className="shrink-0 rounded-full bg-[var(--text)] px-4 text-sm font-bold text-[var(--bg)] disabled:opacity-50"
          >
            添加
          </button>
        </div>
        {err && <p className="mt-1.5 text-xs text-[var(--danger)]" role="alert">{err}</p>}
      </div>

      {/* Delete confirmation: only shown after the 删除 button is tapped.
          The dialog states the consequence (posts fall back to 未分类，
          nothing is deleted) and requires an explicit 确认删除. */}
      {confirmDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-x-clip bg-black/50 px-4" role="alertdialog" aria-modal="true" aria-label="确认删除分类">
          <div className="w-full min-w-0 max-w-sm overflow-x-clip rounded-3xl bg-[var(--surface)] p-5 shadow-xl">
            <h2 className="font-display text-lg font-bold">删除分类「<CatText name={confirmDelete} />」？</h2>
            <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
              删除这个分类后，里面 {countOf(confirmDelete)} 条帖子会回到「未分类」，帖子本身不会被删除，标签和备注也都保留。确定要删除吗？
            </p>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                aria-label={`确认删除分类 ${confirmDelete}`}
                disabled={del.isPending}
                onClick={() => del.mutate(confirmDelete)}
                className="flex-1 rounded-full py-2.5 font-bold text-white disabled:opacity-50"
                style={{ background: "var(--danger)" }}
              >
                {del.isPending ? "删除中…" : "确认删除"}
              </button>
              <button
                type="button"
                aria-label="取消删除分类"
                disabled={del.isPending}
                onClick={() => setConfirmDelete(null)}
                className="rounded-full border border-[var(--border)] px-5 disabled:opacity-50"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
