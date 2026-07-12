# 日报总览页(热力图+统计表)实现 taskdoc

> **元信息**
> - 项目: claude-code-history-viewer (CCHV)
> - 日期: 2026-07-13
> - 类型: 功能开发
> - session: 8a3f1c2d(占位,环境未暴露 session id)
> - 状态: 完成

## 目标回扣

用户要给日报面板加"总览页":左栏日期树顶部一个总览条目,点中后右栏展示 GitHub 风格贡献热力图(每日深浅=活跃度,hover 看当日 commit/session/token)+ 下方倒序每日统计表。约束:全局统计(不绑项目)、复用现有热力图、commit=真 git commit 数、数据"之后由 Hermes 同步"。

## 理解(落盘 session 级)

**复述三要素**:① 任务定性=前端功能开发(给 DailyReportViewer 加总览页)② 真正目标=全局每日工作强度一眼可见,hover 看细度,点格子跳当天 ③ 关键约束=复用现有 ActivityHeatmapComponent、commit 是 git 维度、Hermes 同步落盘。

**关键歧义点澄清(经 AskUserQuestion)**:
- "commit"=真 git commit(用户原话"我指的是git的"),非 message_count。CCHV 无 git commit 概念,最接近是 message_count,但用户明确要 git 维度。
- 热力图范围=全局所有有 AI 对话的日期;位置=左栏顶部条目。
- 用户选"端到端"(CCHV+Hermes),但 critic 审查后推翻,改解 A(CCHV 现算)。

**调研链路**(派 3 个 Explore agent + 2 次 Bash 核实):
1. DailyReportViewer 现状 + ActivityHeatmap 复用度 + Hermes 仓库结构
2. 关键发现:CCHV 已有 `get_global_stats_summary`(stats.rs:3541)算全局 daily_stats,前端 GlobalStatsView 已用它喂 ActivityHeatmapComponent——"全局每日聚合+热力图"链已存在跑着。
3. commit 采集可行性:gh CLI 可用(已登录)+ 本地 git 仓库 ~20 个,本地 `git log` 扫描覆盖最全(不依赖网络/不限于 GitHub)。

## 规划(task 级)

**critic 审查(verdict RECONSIDER)**:原端到端方案为补 1 个 git_commit 字段搭 4 移动部件(Rust export-daily 改造+bash 脚本+python 合并+cron),跨 4 语言 3 目录域,过度设计。critic 指出更简解:CCHV 现算(复用 get_global_stats_summary + 新增 scan_git_commits command),零 Hermes/零累积文件/零 cron。

**critic 挖出的"session_count 全 0 隐藏 bug"经核实不成立**——critic 及其 explorer 只看 stats.rs:3751-3763 聚合循环(那段确实没 += session_count),漏看了 :3123/:3176/:3189 的 session_count_by_date 单独累计链,且有测试 test_project_summary_daily_session_count_tracks_multiple_sessions_on_same_day 断言 session_count==2 证明非 0。教训:explorer 调研 ≠ 验证数据管道,critic 也会被局部视角带偏,关键 bug 声称必须亲自 grep 全量+看测试。

**修正后方案(解 A,3 批次)**:
1. Rust:`scan_git_commits(work_root, start_date, end_date)` command——walkdir 扫 work_root 下所有 .git(prune node_modules/target/dist/.planning),每仓库跑 `git log --pretty=format:%ad --date=local --date=format:%Y-%m-%d`,按日聚合返回 HashMap<String,i64>。时区与 export_daily 同源(chrono Local)。
2. 前端:DailyReportViewer 加总览分支(哨兵 `__overview__`)+ 新建 DailyStatsList 倒序统计表 + ActivityHeatmap 加 `onDateClick?`+`gitCommits?` 两个可选 props。
3. i18n:5 语言新 key(overview/overviewEmpty/overviewCommitsError/overviewTableTitle/tooltip.commits/tooltip.date)。

**关键决策**:
- work_root 从 dailyReportDir 推算祖父目录(默认布局 `.../<workspace>/<category>/每日日报`),lazy 标注;换电脑/异常路径有兜底。
- 数据源复用 store 的 globalSummary(经 loadGlobalStats),与 GlobalStatsView 行为一致(受 activeProviders/dateFilter 影响)。
- ActivityHeatmap 加可选 props 不影响现有两调用者(GlobalStatsView/ProjectStatsView 不传)。
- commit tooltip 行只在 gitCommits 传入时显示(hasGitCommits 守卫)。

## 执行

**改动文件**(全 CCHV 仓库,入库):
- `src-tauri/src/commands/stats.rs` — 新增 scan_git_commits(3924-3995 行)+ 2 处 doc backtick
- `src-tauri/src/lib.rs` — import + invoke_handler 注册 scan_git_commits
- `src-tauri/src/commands/taskdoc.rs` — 1 处 doc backtick(clippy 牵连,会话前 modified 文件)
- `src/components/DailyReportViewer.tsx` — 总览页分支(哨兵+默认选中+useEffect 守卫+新拉数据+OverviewPage 内联)
- `src/components/AnalyticsDashboard/components/ActivityHeatmap.tsx` — 加 onDateClick?/gitCommits? props,CalendarDay 加 commitCount,tooltip 加 commits 行,button 加 onClick
- `src/components/AnalyticsDashboard/components/DailyStatsList.tsx` — 新建,倒序每日统计表
- `src/components/AnalyticsDashboard/components/index.ts` — barrel export DailyStatsList
- `src/services/analyticsApi.ts` — 加 fetchGitCommits wrapper
- `src/i18n/locales/{en,ko,ja,zh-CN,zh-TW}/{session,analytics}.json` — 6 key × 5 语言
- `src/i18n/types.generated.ts` — 生成

**复用现有能力**(不重写):get_global_stats_summary、ActivityHeatmapComponent、DailyStats 类型、formatNumber/getHeatColor、strip_windows_prefix 模式(参考)、store 的 loadGlobalStats。

**手术刀原则**:scan_git_commits 纯新增,不动 stats.rs 既有逻辑;ActivityHeatmap 加可选 props 不改现有调用语义;DailyReportViewer 只加分支不改既有日报加载流程。

## 验证

- ✅ tsc:通过(修了 1 个 cell.date null 类型错误,加 `!` 非空断言——early return 已保证非 null)
- ✅ lint:通过
- ✅ i18n:validate:5 语言 1913 key 同步、无重复(既有 36 个 provider 名未翻译警告与本次无关)
- ✅ generate:i18n-types:类型已生成
- ✅ cargo clippy `-D warnings`:通过(修了 2 处 doc_markdown + 1 处 taskdoc 牵连)
- ✅ scan_git_commits 逻辑端到端验证:模拟扫 `E:/SynologyDrive/26年工作` 下 .git + git log 聚合,2026-07-12 共 30 commits(CCHV 24+LabPulse 3+SiteVision 3),数据真实
- ⚠️ cargo test --lib:813 passed / 35 failed。**stash 对比确证 35 个失败是既有环境脆弱性**(archive/claude_settings/session/project 等依赖 HOME/fixture + serial_test 竞态),与本次改动无关——stash 掉改动后失败数完全一致(813/35)。release-gate-runner 既定:cargo 本机资源紧张时跳过,Rust 测试留 CI 验证。
- ⏭️ 手动 dev 验证(`just dev`):未完成。用户跑 `just dev` 碰到 `localhost 拒绝连接`,诊断为机器内存紧张导致 `tauri dev` 编译 Rust debug 时 OOM 崩(同 cargo test OOM 原因)。Vite 单独能起(5173),debug 二进制已构建含 scan_git_commits。建议:分两步跑(终端1 `pnpm dev` 保 Vite 活,终端2 `tauri dev`),或释放内存后重试 `just dev`。

**没测的 + 理由**:
- scan_git_commits 未写单元测试:核心是调外部 git CLI,单测要 fixture git 仓库(成本高、价值低),端到端已用 bash 模拟验证 git 逻辑产出正确数据。Rust command 本身的编译正确性由 cargo check/clippy 保证。
- 手动 dev 点交互:CLI 环境无法点 GUI,留给用户跑 dev 后确认热力图渲染/hover tooltip/点格子跳转。

## 落盘交付

**做了什么**:给日报面板加全局总览页(GitHub 风格热力图 + 倒序每日统计表),复用现有 ActivityHeatmapComponent + get_global_stats_summary,新增 scan_git_commits Rust command 补 git commit 维度。经 critic 审查从端到端 Hermes 方案简化为 CCHV 现算(解 A),砍 ~60% 改动。

**改动文件**:见执行段(11 个文件,9 改 1 新建 + 1 生成)。

**关键决策**:
1. 解 A 现算 vs 端到端 Hermes——critic 推翻过度设计,用户确认改解 A。
2. session_count bug 不成立——核实否决 critic 的 bug 声称(有测试证明非 0)。
3. work_root 从 dailyReportDir 推算祖父目录(lazy 标注,非硬编码绝对路径)。
4. scan_git_commits 用 `--date=local` 与 export_daily 同源时区。

**需注意**:
- `just dev` 本机可能 OOM(内存紧张),建议分两步跑或留 CI。
- scan_git_commits 的 work_root 默认推祖父目录,若日报目录不在标准布局下会扫不到 .git(返回空,不崩,但 commits 列显示 0)——lazy 标注了升级触发条件(加 gitScanRoot 配置项)。
- cargo test 35 个既有环境失败未修(非本次范围,与改动无关)。
- taskdoc.rs 的 backtick 修复是会话前 modified 文件的牵连修复(clippy 抓出),非本次逻辑改动。
- 待办:7/12 日报补写(用户之前要的,今天 7/13 数据完整了,可与本功能分开做)。
