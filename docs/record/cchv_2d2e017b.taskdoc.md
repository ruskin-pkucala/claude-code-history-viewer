---
session: 2d2e017b-5944-4993-a6a4-cbf11af699c0
project: claude-code-history-viewer
generated: 2026-07-12
source: runtime-landing
messageCount: 60
generator: main
relatedSessions:
  - 5ed9044c-3908-4ff6-886e-41baf92d2a56
---

# Session 任务线

## Session 概述
- **整体目标**: 把 CCHV 任务看板从「session 绑定(读消息流 + 启发式 fallback)」重构为「项目绑定(读 taskdoc v4 文件)」,对标日报模块的左列表+右详情模式。核心定调:不怕冗余,怕丢失——尽可能还原每个阶段的思考、工具使用、harness 遵守和关键决策过程。schema 从 v2(每 task 五阶段)根本修正为 v4(理解/落盘 session 级单一 + task 内规划/执行/验证三阶段 + 过程还原字段)。
- **任务全景**:
  - Task 1: schema v4 设计 + 两轮 critic 审查(理解→规划)
  - Task 2: 生成层落地(模板 v4 + CLAUDE.md 落盘规则 + 3 份 v4 taskdoc 重生成)
  - Task 3: parseTaskdoc v4 分块解析升级
  - Task 4: TaskBoard 前端重构(两栏半 + v4 详情 + 跳转编排 + 废弃启发式)
  - Task 5: 验证 + i18n + reviewer 独立审查 + C1 回归测试
- **复述三要素**: 需求拆解:看板项目绑定重构 + schema 过程还原 | 理解:真目标是信息保真(不怕冗余怕丢失),不是简洁;关键约束是对标日报两栏半、复用 CCHV 项目扫描、落盘 Claude 手写生成;默认假设是分散存放+session UUID 桥接(后澄清为物理位置即归属) | 结论:分 10 批次落地,两轮 critic + reviewer 独立审查,直接执行
- **关键约束/假设**: 理解/落盘 session 级单一(用户定调"理论上理解是一个,落盘是一个");task=可交付单元(规划/执行/验证三阶段,可缺验证可迭代);回环两种都支持;全局 CLAUDE.md 改动影响所有项目(用户确认)

## 任务列表

### Task 1: schema v4 设计 + 两轮 critic 审查
- **边界**: session 全程前段(理解+规划)
- **摘要**: 从用户"schema 比这个丰富很多吧"的反馈出发,经多轮对话校准,定调"不怕冗余怕丢失 + 过程还原"。设计 schema v3(字段扩展)→ 用户指出"理解/落盘是 session 级单一"→ 根本修正为 v4(理解/落盘 session 级 + task 内三阶段)。两轮 critic 审查:一轮 RECONSIDER(2C+3M+2M 全采纳,核心 C1 跳转链路),二轮 RECONSIDER(2C+4M+4M,核心 M4 parseTaskdoc 分块解析升级)。
- **phases**:
  #### 阶段1: 规划
  - **区间**: session 前段
  - **工具调用**: Read×8(探日报/项目扫描/TaskBoard 依赖), Agent×6(3 explorer 并行 + 2 critic + reviewer), AskUserQuestion×8(关键决策对齐)
  - **thinking**: 用户反馈信息密度不够 → 第一性原理:看板该是"五阶段执行过程完整还原档案"而非"结果打卡"。用户"不怕冗余怕丢失"定调推翻了我之前砍冗余的倾向(YAGNI/砍 note/砍 skillUsed)。用户"理解/落盘是 session 级"点破 v2 结构根本错误(每 task 五阶段假设错)。
  - **harness价值**: 3 个 explorer 并行探明现状(日报模式/CCHV 项目扫描/TaskBoard 依赖),给方案提供事实基础。两轮 critic 抓到关键:C1 跳转链路(项目绑定后无 messages)、M4 parseTaskdoc 分块解析(写侧结构化但读侧没跟上会静默丢数据,违背"不怕丢")。AskUserQuestion×8 把所有不可逆决策(存放/匹配/布局/渲染/skillUsed/全局改/重新理解/元观察)交回用户拍板。
  - **关键决策**: 选 schema v4(理解/落盘 session 级 + task 三阶段)而非 v3(保留 task 内五阶段) | 备选 v3 | 理由 用户定调"理论上理解是一个,落盘是一个",v2/v3 的每 task 五阶段是结构错误
  - **关键决策**: parseTaskdoc 从逐行模式升级为分块解析 | 备选 保留逐行+容错默认值 | 理由 critic M4 指出多行结构化字段(compliance/verification)逐行解析会静默丢数据,违背"不怕丢"
  - **compliance**:
    - critic强制: 一轮 critic 抓 C1 跳转链路 + C2 迁移文件不存在,二轮抓 C1 Phase 类型矛盾 + C2 重新理解死口子 + M4 解析器不足 → 全采纳,据实修正
    - 范围扩大协议: 用户多次补充新需求(阶段差异化/首尾回扣/理解落盘 session 级),每次停下确认再动手,未自行收窄
  - **flags**:
    - inferred=F, hasCritic=T, hasReviewer=F, hasUserInterruption=T, hasCommit=F, hasPlanning=T, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=

### Task 2: 生成层落地(模板 v4 + CLAUDE.md + 3 份 taskdoc)
- **边界**: session 中段
- **摘要**: 重写 landing-report 模板为 v4 结构(理解/落盘 session 级 + task 三阶段 + 全字段 + 阶段差异化指引 + 字段边界消歧)。改全局 CLAUDE.md 落盘规则(项目内 docs/record/ + v4 文件名 + 不怕冗余怕丢失)。派 3 个 implementer 并行重生 cchv/sitevision/labpulse 的 v4 taskdoc,迁移 2 份 v2 到项目内,清理集中目录。
- **phases**:
  #### 阶段1: 执行
  - **区间**: session 中段
  - **工具调用**: Write×4(模板+CLAUDE.md+schema 文件), Agent×3(并行重生成 v4 taskdoc), Bash×6(迁移/清理/路径确认)
  - **thinking**: 生成层是看板数据来源,必须先于展示层。模板要随 schema 更新(用户"模板要随身调整")。3 份 taskdoc 并行重生成省时。
  - **harnessValue**: 3 个 implementer 并行(无文件冲突),各自读 v2 + v4 schema 生成。cchv agent 还从 jsonl 补了 leadUuid(sitevision/labpulse 离线数据 leadUuid 空,接受)。
  - **关键问题**: cchv agent 发现 v2 遗留 0001_*.md 与 v4 共存 | 影响 重复 | 解决 确认为旧格式落盘报告(看板不读),保留
  - **compliance**:
    - 手术刀式改动: 模板只改 v4 结构,不顺手改其他;CLAUDE.md 只改落盘报告一条规则 → 通过
    - 破损优先修复: 集中目录 5 份迁移后清理,不留破损中间态 → 通过
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=T, hasPlanning=T, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=
  #### 阶段2: 验证
  - **区间**: session 中段
  - **工具调用**: Bash×1(debug-parse-v4.mjs 跑真实 v4 taskdoc 过 parseTaskdoc)
  - **thinking**: 集成验证要测真实数据,不只合成测试。
  - **harness价值**: 用真实 v4 taskdoc 验证 parseTaskdoc,3 份都全字段解析(overview 对象/metaObservation/landing/thinking/compliance/verification/leadUuid)。
  - **verification**:
    - method: 集成验证(tsx 跑真实 v4 taskdoc 过解析器)
    - result: 3 份全字段解析成功(cchv 4task/20phase, sitevision 6task/17phase, labpulse 10task/30phase)
    - coverage: 3 份真实数据都覆盖;合成测试 38 条已覆盖字段级
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=F, hasPlanning=F, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=

### Task 3: parseTaskdoc v4 分块解析升级
- **边界**: session 中段(派 implementer)
- **摘要**: 派 implementer 把 parseTaskdoc 从 v2 逐行 fieldValue 升级为 v4 分块解析。11 项结构化字段全实现(overview 对象/toolCalls note/keyIssues 结构化/keyDecisions 结构化/compliance 块/verification 块/flags 10 字段/thinking/metaObservation/relatedSessions/LandingDelivery)。牵连适配 PhaseStream/TaskBoard 类型变更。
- **phases**:
  #### 阶段1: 执行
  - **区间**: session 中段
  - **工具调用**: Agent×1(implementer 重构 parseTaskdoc + test)
  - **thinking**: 分块解析是"读侧跟上写侧"的关键(critic M4)。compliance/verification 多行块需专用解析器(找标记行→收集缩进行→遇下一字段结束),不能逐行。
  - **harnessValue**: implementer 在后台跑,主窗口并行推进不冲突批次(模板/CLAUDE.md)。flags 正则的坑(贪婪匹配吃 leadUuid)用零宽非贪婪+lookahead 解决。
  - **关键决策**: flags 两行格式用块扫描 | 备选 单行 | 理由 两行(布尔一行+skillUsed+leadUuid 一行)只有块扫描能处理
  - **compliance**:
    - 范围扩大协议: implementer 牵连改了 PhaseStream/TaskBoard(类型变更必然),声明了最小适配非功能扩展 → 通过
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=T, hasPlanning=T, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=
  #### 阶段2: 验证
  - **区间**: session 中段
  - **verification**:
    - method: tsc + vitest + eslint
    - result: tsc 0 errors, vitest 38/38 passed, eslint 0 errors, 全量回归 954/954
    - coverage: parseTaskdoc 字段级 + v2 兼容降级 + 容错 + 回环
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=F, hasPlanning=F, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=

### Task 4: TaskBoard 前端重构
- **边界**: session 中后段(派 implementer)
- **摘要**: 派 implementer 重构 TaskBoard:删启发式管道(7 文件+types 4 类型+HarnessBadges+TaskCard),TaskBoard 重写为两栏半(顶部项目下拉+左记录列表+右详情),TaskdocDetail 新建渲染 v4 全字段,PhaseStream 简化只走 taskdoc,跳转编排 C1(异步 session 选中→messages 加载→navigateToMessage)。
- **phases**:
  #### 阶段1: 执行
  - **区间**: session 中后段
  - **工具调用**: Agent×1(implementer 重构 TaskBoard 群), Read×5(对标日报/GlobalSearch/当前组件)
  - **thinking**: 批次 5-8 强依赖(删文件致 TaskBoard 编译失败,必须同步重写),一个 agent 串行做最协调。跳转编排参考 GlobalSearchModal:201-204。
  - **harnessValue**: implementer 删启发式干净(grep 零引用),两栏半对标 DailyReportViewer 状态自管。跳转编排 C1 实现(异步编排)。
  - **compliance**:
    - 手术刀式改动: 只改 TaskBoard 目录 + useAnalyticsNavigation,不顺手改其他 → 通过
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=T, hasPlanning=T, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=
  #### 阶段2: 验证
  - **区间**: session 中后段
  - **verification**:
    - method: tsc + vitest + lint + 集成验证(模拟渲染数据)
    - result: tsc 0, vitest 910/910, lint 0, cchv v4 taskdoc 全字段会渲染
    - coverage: 编译+单测+集成;但未走真实 Tauri 链路(盲区,reviewer 抓到 C1)
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=F, hasPlanning=F, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=

### Task 5: 验证 + i18n + reviewer 独立审查 + C1 回归测试
- **边界**: session 后段
- **摘要**: 补 i18n 42 key × 5 语言。派 reviewer 独立审查(回归面大触发),抓到 1C+2M+6m。C1 是阻断 bug(readTaskdoc 传文件名不传完整路径,Rust canonicalize 失败)——我的集成验证有盲区(只测纯函数没走 Tauri 链路)。派 implementer 修完 9 问题。补 C1 Rust 回归测试(走真实 canonicalize 链路)。启动 dev 模式确认应用正常运行。
- **phases**:
  #### 阶段1: 执行
  - **区间**: session 后段
  - **工具调用**: Agent×2(i18n implementer + reviewer), Edit×2(C1 回归测试), Bash×8(验证)
  - **thinking**: reviewer 的 C1 暴露纯函数验证盲区——这是 CLAUDE.md"主窗口自审系统性放过自己刚写代码"的实证,独立审查的价值。C1 必须用 Rust 集成测试锁定(bug-first)。
  - **harnessValue**: reviewer 独立审查抓到 C1(阻断)+ M1(闭包过期)+ M2(compliance→截断)+ 6 minor,全采纳。C1 回归测试走真实 Rust canonicalize 链路验证通过,锁定修复。
  - **关键问题**: C1 readTaskdoc 传纯文件名致 Rust canonicalize 失败,详情面板永远加载不出 | 影响 阻断 | 解决 拼完整路径(参照 DailyReportViewer)+ Rust 回归测试锁定
  - **关键问题**: 集成验证盲区——只测 parseTaskdoc 纯函数没走 Tauri 链路 | 影响 C1 漏网 | 解决 补 Rust 集成测试 + 启动 dev 实测
  - **关键决策**: C1 用 Rust 回归测试锁定而非只改代码 | 备选 只改代码不写测试 | 理由 bug-first,测试能在回归时(改回传纯文件名)失败
  - **compliance**:
    - reviewer触发: 回归面大的增量触发独立审查,抓到 C1 阻断 bug → 通过(reviewer verdict REQUEST CHANGES,9 问题全修)
    - 破损优先修复: reviewer 9 问题一次性修完,不留破损中间态 → 通过
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=T, hasUserInterruption=F, hasCommit=T, hasPlanning=T, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=
  #### 阶段2: 验证
  - **区间**: session 后段
  - **verification**:
    - method: tsc + vitest + lint + i18n:validate + Rust 集成测试 + dev 模式实测
    - result: tsc 0, vitest 910/910, lint 0, i18n 通过(1896 key 5 语言同步), C1 Rust 测试 ok, dev 应用正常启动 scan_projects 19 个项目
    - coverage: 全量 + Rust 链路 + 真实 GUI 启动;未做 GUI 点击实测(留用户手动)
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=T, hasUserInterruption=F, hasCommit=T, hasPlanning=F, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=

## Session 元观察

这个 session 是 schema 设计 + 全栈重构的典型样本。harness 使用密度:Agent×13(3 explorer + 2 critic + 1 reviewer + 7 implementer,全部具名 spawn 无 general-purpose 退化)、AskUserQuestion×8(所有不可逆决策交回用户)、两轮 critic + 一轮 reviewer(三层独立审查)。session 最大的教训是**验证盲区**:我的集成验证只测 parseTaskdoc 纯函数,没走真实 Tauri→Rust 链路,导致 C1 阻断 bug 漏网——是 reviewer 独立审查抓到的。这印证了 CLAUDE.md"主窗口自审在正确性维度不可靠,独立审查才有意义"。修复后补了 Rust 集成测试锁定 C1(bug-first),并在 dev 模式启动确认应用正常。schema v4 的"过程还原"设计(thinking/compliance/verification/结构化 keyIssues/keyDecisions)信息密度远超 v2,但代价是 parseTaskdoc 从逐行升级为分块解析(写侧结构化必须读侧跟上,否则静默丢数据违背"不怕丢")。

## 落盘交付

### 目标回扣
原计划目标: 把任务看板从 session 绑定重构为项目绑定,对标日报两栏半,schema 过程还原
实际交付: taskdoc v4 schema(理解/落盘 session 级 + task 三阶段 + 全字段过程还原)+ parseTaskdoc v4 分块解析 + TaskBoard 两栏半 + 3 份 v4 taskdoc + 全局 CLAUDE.md/模板 v4 + 两轮 critic + reviewer 审查 + C1 Rust 回归测试
偏差: 无偏差。额外补了 C1 Rust 回归测试(bug-first,原计划没列但 reviewer 触发后必要)

### 做了什么
任务看板从 session 绑定重构为项目绑定,taskdoc schema 从 v2 升级到 v4(过程还原 + session/task 分层),parseTaskdoc 分块解析,废弃启发式管道,落盘规则全局改 v4。

### 改动文件
- `~/.claude/templates/landing-report.md` — 重写为 v4 模板
- `~/.claude/CLAUDE.md` — 落盘规则改 v4(项目内 docs/record/ + v4 文件名 + 不怕冗余怕丢失)
- `src/components/TaskBoard/helpers/parseTaskdoc.ts` — v4 分块解析 + 11 项结构化字段
- `src/components/TaskBoard/helpers/parseTaskdoc.test.ts` — 38 测试(v4 全字段 + v2 兼容)
- `src/components/TaskBoard/TaskBoard.tsx` — 重写为两栏半 + 跳转编排 C1 + 路径规范化
- `src/components/TaskBoard/TaskdocDetail.tsx` — 新建,右详情 v4 全字段渲染
- `src/components/TaskBoard/PhaseStream.tsx` — 简化只走 taskdoc + 补全 v4 字段渲染 + flags i18n
- `src/components/TaskBoard/types.ts` — 删启发式类型,只 re-export Phase
- `src/hooks/analytics/useAnalyticsNavigation.ts` — switchToTasks 删 messages guard
- `src-tauri/src/commands/taskdoc.rs` — C1 回归测试
- `src/i18n/locales/{en,ko,ja,zh-CN,zh-TW}/session.json` — 42 key × 5 语言 + 删 14 stale
- `src/i18n/types.generated.ts` — 自动重生成
- `src-tauri/tauri.conf.json` — beforeDevCommand + devCsp(白屏修复)
- 删除:`extractTaskLabels.ts`/`extractTasks.ts`/`extractPhaseSegments.ts` + 3 test + `HarnessBadges.tsx` + `TaskCard.tsx`
- 3 份 v4 taskdoc:`cchv_5ed9044c` / `sitevision_6a6d001a` / `labpulse_50c1fcb1`(各项目 docs/record/)

### 关键决策
1. schema v4 理解/落盘 session 级单一(task 内只三阶段)——用户定调"理论上理解是一个,落盘是一个",v2 的每 task 五阶段是结构错误
2. parseTaskdoc 分块解析而非逐行——critic M4 指出多行结构化字段逐行解析会静默丢数据,违背"不怕冗余怕丢失"
3. C1 用 Rust 回归测试锁定——bug-first,纯函数验证有盲区,必须走真实 Tauri→Rust 链路

### 验证结果
- tsc:0 errors
- vitest:910/910 passed
- eslint:0 errors
- i18n:validate:通过(5 语言 1896 key 同步)
- parseTaskdoc:38/38 + 真实 v4 taskdoc 集成验证全字段
- C1 Rust 回归测试:ok(走真实 canonicalize 链路)
- dev 模式:应用正常启动,scan_projects 19 个项目,无运行时错误
- reviewer 独立审查:9 问题全修(C1 阻断 + M1/M2 + 6 minor)

### 需注意
- **GUI 点击实测未做**:agent 跑不了 GUI 操作,dev 模式启动确认应用正常,但"选项目→点记录→看详情"的完整点击流程留用户手动验证。C1 的 Rust 侧已用回归测试验证。
- **离线 taskdoc leadUuid 空**:sitevision/labpulse 的 v2→v4 重生成时 leadUuid 空(离线 jsonl 补不全),跳转按钮会禁用+提示。runtime-landing 模式生成的会有 leadUuid。
- **剩余历史 session 批量补生成**:每个项目有 90+/120+ session,只重生了 3 份。其余 session 无 taskdoc,看板显示空状态(符合设计)。
- **全局 CLAUDE.md 改动影响所有项目**:SiteVision/LabPulse 等所有项目落盘时都会在项目内 docs/record/ 生成 v4 taskdoc(用户已确认)。
- **overview.taskLandscape 部分 taskdoc 为空**:cchv/labpulse 的 agent 生成时任务全景字段格式漂移,解析器降级兜住不报错,但该子项数据缺。后续落盘生成时注意格式。
