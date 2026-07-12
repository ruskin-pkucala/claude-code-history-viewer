# 日报面板使用手册

> 创建:2026-07-12

## 设计思路

日报面板是**全局的只读 markdown 浏览器**,用于浏览外部调度任务(如 Hermes)生成的每日工作日报。

### 核心特征

- **全局单目录**:日报不按项目分组,整个配置目录就是一个扁平的日期列表(如 `每日日报/YYYY-MM-DD.md`)
- **只读**:面板只读取 markdown 文件,从不写入/编辑/生成内容。日报由外部调度任务生成
- **左列表 + 右详情**:对标任务看板的两栏模式,但日报无项目维度,直接全量展示

## 核心做法

### 数据流

```
配置目录(userSettings.dailyReportDir,默认 ~/每日日报)
  → listDailyReports(dir) 列出 YYYY-MM-DD.md 文件(按日期降序)
  → 左列表渲染
  → 选中某日 → readDailyReport(filePath, dir) 读 markdown
  → 右详情用 Markdown 组件渲染
```

### 状态自管

面板状态完全自管(`useState` + 两个 `useEffect`),不依赖 store:
- `reports[]` / `selectedDate` / `listState/listError`
- `content` / `contentState/contentError`
- 选中态驱动一切:点列表只 `setSelectedDate(date)`,useEffect 自动加载内容

### 安全

- 后端 `read_daily_report` 双重防护:文件名正则(`^\d{4}-\d{2}-\d{2}\.md$`)+ canonicalize + starts_with 目录限制
- 目录不存在/未配置 → 空状态(非错误)

## 总览页

左栏日期列表顶部固定一个"总览"条目(默认选中),右栏渲染全局活动总览 = GitHub 风格贡献热力图 + 倒序每日统计表。

### 数据来源(现算,非 Hermes)

与日报正文(由 Hermes 落盘 md)不同,总览页数据由 CCHV 现场计算:
- **AI 活动维度**(session 数 / message 数 / token 数):复用 `get_global_stats_summary` Tauri command——与 AnalyticsDashboard 全局视图同源,跨所有 provider、受 `activeProviders`/日期过滤影响(与全局分析口径一致)。
- **git commit 维度**:新增 `scan_git_commits` Rust command,walkdir 扫 `workRoot` 下所有 `.git` 仓库(prune node_modules/target/dist/.planning),对每仓库跑 `git log --date=local --date=format:%Y-%m-%d`,按本地日聚合每日 commit 数。时区与 `--export-daily` 同源(chrono Local)。
- **workRoot**:从 `dailyReportDir` 推算祖父目录(默认布局 `.../<workspace>/<category>/每日日报` → workspace 根)。lazy:非标准布局会扫不到 .git 返回空(不崩),未来加 `gitScanRoot` 配置项升级。

### 热力图

- 复用 `ActivityHeatmapComponent`(AnalyticsDashboard 同款纯展示组件)。
- 每格深浅 = 当日 `message_count / maxActivity`(消息数决定颜色梯度)。
- hover 显示当日:messages / sessions / tokens / commits 四行(commits 行仅在 git 数据可用时显示)。
- 点格子 → 跳该日日报(若该日有 md 文件);无日报则无动作。

### 统计表

`DailyStatsList`:按日期倒序,每行 日期 · session 数 · message 数 · token 数 · git commit 数。复用 `formatNumber` 格式化 token。

### 设计决策

经 critic 审查从"端到端 Hermes 同步 overview.json"简化为"CCHV 现算"(解 A)——CCHV 已有全局 daily_stats 聚合链(`get_global_stats_summary`),为补一个 git_commit 字段搭 Hermes bash+cron+累积文件是过度设计。Hermes 仅负责日报 md 生成,总览数据 CCHV 自给。详见 `docs/plans/plans/daily-report-viewer.md` 总览页一节。

## 使用指导

### 1. 配置目录

- 在设置里配置 `dailyReportDir`(日报目录的绝对路径)
- 默认值(Windows 维护者布局):`E:\SynologyDrive\26年工作\记录类\每日日报`
- 非 Windows 用户需在设置里配置一次

### 2. 切换日报

- 顶栏点日报按钮(全局,不依赖项目选择)
- 左列表显示所有日报(最新在最上)
- 点某日 → 右详情加载该日 markdown

### 3. 浏览

- 右详情用 Markdown 组件渲染(支持标题/列表/加粗/代码块等)
- 滚动浏览

## 空状态

- 目录不存在/未配置/无日报文件 → 显示"暂无日报"空状态 + 当前配置目录路径
- 目录读取失败 → 显示错误信息

## 与任务看板的对比

| 维度 | 日报面板 | 任务看板 |
|---|---|---|
| 数据源 | 全局单目录(YYYY-MM-DD.md) | 项目内 docs/record/(*.taskdoc.md) |
| 维度 | 全局扁平 | 按项目 |
| 内容 | 自由 markdown + 顶部总览页(热力图+统计表,CCHV 现算) | v4 结构化 taskdoc(过程还原) |
| 生成 | 日报正文:Hermes 调度;总览页:CCHV 现算 | Claude 落盘时手写 |
| 状态 | 自管 | 自管 |
| 布局 | 左列表+右详情(两栏) | 项目下拉+左列表+右详情(两栏半) |

## 已知限制

- 日报格式需符合 `YYYY-MM-DD.md` 命名,否则不被后端识别
- 目录路径需绝对路径,相对路径不识别
- 只读,不能在面板内编辑日报(设计如此——生成由外部调度负责)
