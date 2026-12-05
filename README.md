# Threads 收藏夹工作台

把你在 Threads 里收藏的帖子同步到本地，分类、打标签、写备注慢慢整理的工作台。帖子正文、贴主在评论区的续写、高赞评论都存在本地一份，原帖被删或隐藏后本地内容仍然可读。

这是一个 [Muse](https://muse.ai) 的 TypeScript Space（全栈 web artifact）：React 前端 + 类型化 server actions + SQLite（Drizzle）。本仓库是**干净的复现包**：只含源码和数据库迁移，不含任何人的收藏数据、账号信息、头像文件或数据库文件。

## 功能

- **同步收藏**：点「同步收藏」从你自己连接的 Threads 账号拉取新收藏；新帖第一次同步时连同点赞数、评论总数、高赞评论、贴主续写（贴主追加）和置顶评论一起存好。之后只拉新帖，老帖的点赞/评论数不再后台刷新。
- **分类整理**：默认 5 个分类（AI工具、学习干货、职场成长、生活灵感、兴趣爱好），可自由增删改；另有系统分类「未分类」和「已不可见」。
- **AI 分类建议**：对未分类帖子，后台 AI 一次建议 5 条（分类 + 标签 + 一句帖子总结），标在帖子卡片上，逐条点「接受建议」才真正保存；AI 只能从已有分类里选，不会自建分类，打标签优先复用已有标签。
- **标签与备注**：每条帖子可打多个标签、写备注；支持多选批量改分类、加星标、归档、清空（分类回未分类并清标签备注）。
- **搜索与筛选**：按正文/续写/评论/作者/标签/备注搜索，按分类、媒体类型（图片含图集）、状态（全部/星标/已不可见/已归档）筛选，多种排序。
- **已不可见**：只有当你点「查看原帖」打不开、回卡片确认标为已不可见后，帖子才收入「已不可见」（红框显示）。同步永远不会自动判定帖子消失。
- **评论收录规则**：点赞 >30 的评论全部收录为「高赞评论」，再补点赞 ≤30 的最高 2 条为普通评论；评论区显示帖子在 Threads 上的实际评论总数。
- **恢复初始状态**：设置区可一键清空全部数据（帖子、分类、AI 建议、同步状态、头像副本），回到首次打开的样子。

## 在 Muse 里运行

1. 把本仓库放进一个 Muse TypeScript Space（目录结构保持不变）。
2. 在 Space 里连接你自己的 Threads 账号（同步走 `threads-cli`，账号从连接里自动发现，不写死在代码里）。
3. 构建 Space：数据库迁移（`drizzle/`）会自动建表并写入默认分类；页面点「同步收藏」即可拉取你自己的收藏。

可选：想每天自动同步，在 `space.json` 里加回定时任务：

```json
"managedCronJobs": [
  { "id": "threads-saved-daily-sync", "action": "refreshSavedPosts", "schedule": "daily@09:04", "timezone": "@user.current" }
]
```

发布包默认不带这条：清空数据后不会被自动同步填回来。

## 本地开发

```bash
bun install
bun run typecheck   # 前后端类型检查
bun run build       # 构建 server actions 与 client
```

## 目录

- `client/src/App.tsx` — 工作台全部 UI
- `client/src/GithubExport.tsx` — 「GitHub 发布包」下载区 + 「恢复初始状态」区
- `client/src/packageFiles.ts` — 发布包文件清单（由脚本生成，见下）
- `client/src/theme.css` — 设计令牌（亮/暗双色）
- `server/src/actions.ts` — 全部 server actions（同步、整理、AI 建议、重置）
- `server/src/schema.ts` — 数据库表结构
- `drizzle/` — SQL 迁移（建表 + 默认分类）
- `docs/ARCHITECTURE.md` — 数据流、同步与评论规则说明
- `scripts/generate-package-files.mjs` — 重新生成发布包文件清单

## GitHub 发布包是怎么生成的

页面底部的「下载 GitHub 发布包 (.zip)」把 `packageFiles.ts` 里登记的源码文件在浏览器里打包成 zip。它不读取数据库，所以打出的包永远不含收藏数据。修改源码后，运行一次：

```bash
bun scripts/generate-package-files.mjs
```

即可刷新清单。`packageFiles.ts` 本身不自带内容（避免自引用），zip 里放的是一个说明存根，克隆仓库后运行上面的脚本即可生成完整版本。

## 隐私

- 收藏数据只存在 Space 自己的数据库（`app.db`）和头像 blob 里，这两样都被 `.gitignore` 排除，**不要**把它们提交进 git。
- 本仓库不含任何账号名、账号 ID、帖子内容或评论内容。
