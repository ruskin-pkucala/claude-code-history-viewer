# B2: CCHV 每日日报展示页 — 方案

## 目标
CCHV 加一个"每日日报"视图:扫描用户配置的日报目录,列出所有 `YYYY-MM-DD.md` 日报文件(按日期倒序),点开用 markdown 渲染器显示内容(含 Hermes 生成的 LLM 综述)。

## 已定决策
- **数据源**:读 Hermes 产物文件(方案 Y),不实时生成。某天无文件 → 显示"该日期无日报(尚未生成)"。
- **目录**:`E:\SynologyDrive\26年工作\记录类\每日日报\`(默认,可配)。
- **文件名契约**:`YYYY-MM-DD.md`,从文件名解析日期。

## 实现路径(勘察确认的最小侵入,8 处改动)

### 后端(2 处)

#### 1. `src-tauri/src/commands/daily_report.rs`(新文件,~60 行)
两个 Tauri 命令:

```rust
#[derive(Serialize)]
pub struct DailyReportMeta {
    pub date: String,        // "YYYY-MM-DD"(从文件名解析)
    pub file_name: String,
    pub size_bytes: u64,
}

/// 列出日报目录下所有 YYYY-MM-DD.md(忽略 .tmp/、README 等)
#[tauri::command]
pub async fn list_daily_reports(dir: String) -> Result<Vec<DailyReportMeta>, String>

/// 读指定日报文件全文(返回 markdown 字符串)
#[tauri::command]
pub async fn read_daily_report(file_path: String) -> Result<String, String>
```

安全(守 CLAUDE.md 红线):
- `file_path` 必须在 `dir` 的 canonicalize 范围内(`starts_with` 校验),拒绝 `..` 越界。
- 文件名必须匹配 `^\d{4}-\d{2}-\d{2}\.md$`。
- 读文件用 `fs::read_to_string`,失败返 Err。

#### 2. `src-tauri/src/lib.rs`(2 行)
- use 区加 `daily_report::{list_daily_reports, read_daily_report}`
- `invoke_handler` 宏加这两个命令

### 前端(6 处)

#### 3. `src/types/analytics.ts:19`
`AnalyticsView` 联合加 `'dailyReports'`。

#### 4. `src/hooks/analytics/useAnalyticsNavigation.ts`
仿 `switchToArchive`(:47)加 `switchToDailyReports`。

#### 5. `src/hooks/analytics/useAnalyticsComputed.ts:10-16`
加 `isDailyReportsView: currentView === "dailyReports"`。

#### 6. `src/services/dailyReportApi.ts`(新文件,~30 行)
仿 `analyticsApi.ts:51` 的 `fetchSessionTokenStats`:
- `listDailyReports(dir): Promise<DailyReportMeta[]>`
- `readDailyReport(path): Promise<string>`

#### 7. `src/components/DailyReportViewer.tsx`(新组件,~120 行)
布局:左侧日期列表(倒序)+ 右侧 markdown 渲染。外壳照 `RecentEditsViewer` 的 `OverlayScrollbarsComponent`。
- 进入时 `listDailyReports(dir)` 加载列表,默认选最新一条。
- 选中日期 → `readDailyReport(path)` → 用 `<Markdown>{content}</Markdown>`(`src/components/common/Markdown.tsx:26`)渲染。
- 空目录 → 提示"尚未生成日报,等待 Hermes 定时任务"。
- 目录从 `userSettings.dailyReportDir` 取(默认值见下)。

#### 8. 接入点(3 处小改)
- `src/layouts/AppLayout.tsx:476`:三元链加 `computed.isDailyReportsView` → `<DailyReportViewer />`。
- `src/layouts/AppLayout.tsx:360`:Content Header 加图标分支。
- `src/layouts/Header/Header.tsx:177`:加"日报"NavButton。**关键**:放在 `selectedProject &&` 条件**外**(日报是全局视图,不依赖项目选中)。

### 配置(可选,首版用默认值)
`UserSettings` 加 `dailyReportDir?: string`,默认 `E:\SynologyDrive\26年工作\记录类\每日日报`。首版可硬编码默认值 + 读 `userSettings.dailyReportDir` 覆盖;设置 UI 仿 `CustomDirectoriesSection` 加路径输入框(可缓做)。

## 不做(边界)
- 不实时生成日报(方案 X 被否)。
- 不做日报编辑(只读展示)。
- 不做虚拟列表(日报条目少)。
- 不内嵌 LLM(CCHV 保持只读)。
- 设置 UI(路径配置)首版可用默认值,UI 缓做。

## 验证标准
1. 后端:`cargo test`(新命令若有纯逻辑可测则测,否则手动)+ `cargo clippy --all-targets -D warnings`。
2. 前端:`pnpm tsc --build` + `pnpm lint` + `pnpm vitest run`。
3. 手动:在 `每日日报/` 放一个假的 `2026-07-10.md` → 启动 app → 点"日报" → 列表出现 → 点开渲染 markdown。
4. 安全:构造 `../../etc/passwd` 的 file_path → 被拒。

## i18n
新增的用户可见字符串("每日日报"、空状态提示等)走 `t()` 包裹,5 个 locale 同步加键(守 CLAUDE.md i18n 红线)。namespace: `session` 或新 namespace,看现有结构。

## 派工
派 implementer 实现(后端新文件 + 前端组件 + 接入),tester 补安全测试,主窗口验收。

---

## 总览页(2026-07-13 增补)

### 目标
左栏日期树顶部加"总览"条目,右栏渲染 GitHub 风格贡献热力图(每日深浅=活跃度,hover 看当日 commit/session/token)+ 倒序每日统计表。

### 关键约束(用户确认)
1. 全局统计,不绑特定项目。
2. 复用现有 `ActivityHeatmapComponent`(不新写热力图)。
3. commit = 真实 git commit 数(非 message_count)。本机 `gh` 可用 + 本地 ~20 个 git 仓库,本地 `git log` 扫描覆盖最全。
4. 热力图范围 = 全局所有有 AI 对话的日期;位置 = 左栏顶部条目。

### 架构决策:解 A(CCHV 现算)经 critic 审查(verdict RECONSIDER)

原方案"端到端 Hermes 同步 overview.json"(CCHV 吐单天 JSON → bash 脚本扫 git+合并写累积 overview.json → cron 调度 → CCHV 只读)被 critic 指出过度设计:为补 1 个 git_commit 字段搭 4 移动部件(Rust export-daily 改造+bash+python 合并+cron),跨 4 语言 3 目录域。

critic 挖出 CCHV 已有 `get_global_stats_summary`(stats.rs:3541)算全局 daily_stats,前端 GlobalStatsView 已用它喂 ActivityHeatmapComponent——"全局每日聚合+热力图"链已存在跑着。

**解 A**:CCHV 现算——调 `get_global_stats_summary`(现有)+ 新增 `scan_git_commits` Rust command,前端合并喂热力图+统计表。零 bash/零累积文件/零 cron/零 Hermes。改动从 5 批降到 3 批(Rust command+前端+i18n),砍 ~60%。

### 实现

**新增 `scan_git_commits(work_root, start_date, end_date)` Tauri command**(stats.rs):
- `walkdir` 扫 work_root 下所有 `.git` 目录,prune node_modules/target/dist/.planning/.git。
- 每仓库跑 `git log --pretty=format:%ad --date=local --date=format:%Y-%m-%d`(+可选 --since/--until),按本地日聚合。
- 返回 `HashMap<String, i64>`(date → commit count)。
- 时区与 `--export-daily` 同源(chrono Local),保证"AI 活跃那天"与"commit 那天"对齐。
- work_root 从 dailyReportDir 推算祖父目录(lazy 标注,非标准布局兜底)。

**前端**:
- `DailyReportViewer` 加哨兵 `__overview__`:左栏顶部"总览"条目(默认选中)+ 右栏总览分支。
- 总览数据:store 的 `globalSummary`(经 `loadGlobalStats`,与 GlobalStatsView 同源)+ `fetchGitCommits` 合并。
- 复用 `ActivityHeatmapComponent`,加两个可选 props:`onDateClick?`(点格子跳当天日报)+ `gitCommits?`(tooltip 加 commits 行)。现有 GlobalStatsView/ProjectStatsView 调用者不传,零影响。
- 新建 `DailyStatsList`:倒序每日统计表(日期/session/message/token/commit)。

**i18n**:5 语言新 key(overview/overviewEmpty/overviewCommitsError/overviewTableTitle/tooltip.commits/tooltip.date)。

### critic 审查关键问题处置(全记录见 `.planning/critic-feedback.md`)

- C1(架构过度设计)→ 采纳,改解 A。
- M1-M4(render 复用/TOCTOU/maxdepth 漏仓库/契约缺字段)→ 解 A 全消解。
- **critic 挖的"session_count 全 0 隐藏 bug"**:主窗口核实时误判为"不成立"(把 project 级 `extract_session_token_stats_sync` 的累计链+测试当 global 证据,没追到函数边界)。**实际运行(DailyStatsList 显式列 session 列)证明 critic 是对的**——`get_global_stats_summary` 三个数据填充点(Claude 路径/非 Claude 路径/Antigravity 分支)+ global 聚合循环都漏了 session_count。已单独修复(commit 737127f):每路径加 seen_dates(per-session-per-day 计数)+ 聚合补 +=。教训重申:explorer 调研 ≠ 验证数据管道,关键 bug 声称必须亲自追到函数边界+实跑验证。

### 验证
- tsc/lint/i18n:validate/cargo clippy 全过。
- scan_git_commits 逻辑 bash 模拟验证:2026-07-12 扫 `E:/SynologyDrive/26年工作` 下 .git 仓库,聚合 30 commits(CCHV 24+LabPulse 3+SiteVision 3),数据真实。
- 手动 dev:热力图渲染/hover tooltip/统计表/点格子跳转用户确认 OK;session_count 修复后非 0。
