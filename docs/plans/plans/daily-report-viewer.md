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
