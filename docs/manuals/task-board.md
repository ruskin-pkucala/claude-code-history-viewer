# 任务看板使用手册

> 创建:2026-07-12
> 关联:[覆盖度审计](../reference/coverage-audit.md) / [v4.1 修改计划](./plans/taskdoc-v4.1-display-plan.md)

## 设计思路

任务看板是**项目级的五阶段执行档案**,不是 session 浏览器。它回答的问题不是"这个 session 说了什么",而是"这个项目里做过哪些任务,每个任务的思考/工具使用/harness 遵守/关键决策过程是怎样的"。

### 核心转变

从「session 绑定(读消息流)」到「项目绑定(读 taskdoc 文件)」:

- **不再依附 session**:看板读的是 taskdoc 文件(LLM 落盘时按模板手写的 session 执行报告),不是实时消息流。一个 taskdoc 可能对应 1 个或多个 session(跨 session 追踪)。
- **过程还原,非结果打卡**:核心定调是"不怕冗余,怕丢失"——尽可能还原每个阶段的思考、工具使用、harness 遵守和关键决策**过程**,不是布尔判断"走了没走"。
- **session/task 分层**:理解/落盘是 **session 级单一**(每份报告各 1 个),task 是可交付单元,phases 只含规划/执行/验证三阶段(可缺验证、可迭代、同名可重复)。

### 数据源

- taskdoc 文件分散存放在各项目 `<actual_path>/docs/record/*.taskdoc.md`
- 物理位置即归属:文件在哪个项目目录下就属于哪个项目
- 看板顶部下拉选项目 → 读该项目 `docs/record/` 下的 taskdoc 列表
- 落盘时由 Claude 按 [`~/.claude/templates/landing-report.md`](https://link-to-template) 模板手写生成(规则驱动,非代码生成)

## 核心做法

### 两栏半布局

```
┌────────────────────────────────────────────────┐
│ 项目: [selectedProject ▾]   (顶部下拉条)        │
├───────────────┬────────────────────────────────┤
│ 记录列表(w-64)│ 详情( flex-1)                  │
│ cchv_5ed9044c │ 报告头 / Session 概述 / 任务流  │
│   ├ 子任务1   │ / 元观察 / 落盘交付              │
│   ├ 子任务2   │                                 │
│ sitevision_...│                                 │
└───────────────┴────────────────────────────────┘
```

- 顶部下拉:从 CCHV 扫描的项目列表选项目
- 左列表:该项目的 taskdoc 记录,选中项展开子任务树
- 右详情:解析后的 taskdoc 全字段渲染

### taskdoc 驱动(无启发式 fallback)

看板**纯 taskdoc 驱动**,无 taskdoc 时显示空状态(不 fallback 从消息流抽阶段)。这保证信息质量——taskdoc 是 LLM 结构化生成的,启发式抽取质量断层会误导。

### 解析器侧聚合/归类(v4.1)

看板展示的统计/分组**不依赖 LLM 手写结构化数据**,而是 parseTaskdoc 从已有字段自动计算:
- **sessionStats**:从 phases 的 flags/toolCalls 聚合(criticCount/agentsSpawned/askUserCount 等)
- **verificationItems**:验证结果按关键词自动归类(tsc/lint/cargo/test/i18n/git commits/integration)
- **noteItems**:需注意按关键词自动归类(assumption/tech-debt/handoff/version-control/automemory/breakage)
- **CommitGroup**:改动文件按 commit 分组(唯一需 LLM 提供的——commit 信息无法从已有数据聚合)

数据单源、不依赖 LLM 生成质量、现有 taskdoc 不重生成也能分组。

### 跳转编排

phase 的「跳转到阶段起点」用异步编排(C1 修复):找到 session 所属项目 → selectProject → selectSession(加载 messages)→ navigateToMessage(定位 leadUuid)→ 切消息视图。leadUuid 空(离线数据)时按钮禁用+提示。

## 功能匹配表(覆盖度)

详见 [覆盖度审计](../reference/coverage-audit.md)。摘要:

| 类别 | 覆盖 | 说明 |
|---|---|---|
| C. session 过程 | ✅ 全 | thinking/工具/compliance/verification/keyIssues/keyDecisions/flags 全结构化 + v4.1 聚合归类 |
| A. harness 环境 | 🟡 部分 | agent spawn 统计已聚合;commandCalls/hookTriggers 留 v5 |
| B. 跨产物引用 | ❌ 待 v5 | automemory/HANDOFF/critic-feedback 引用留 v5 |

## 使用指导

### 1. 选项目

- 顶部下拉选项目(或顶栏任务按钮常驻,无项目时点击进入看板再选)
- 看板读该项目 `docs/record/` 下的 taskdoc

### 2. 选记录

- 左列表显示所有 taskdoc(**按生成时间倒序,最新在上**;v4.2)
- 每条任务 id 右侧显示相对时间(如"3 天前"),来自 frontmatter `generated` 字段(v4.2)
- 选中后展开子任务树(每个 task title 一行,带阶段色圆点)
- 父条目副标题显示 session 整体目标首句

### 3. 子任务跳转

- 点左列表子任务 → 滚动到详情对应 TaskBlock
- 点详情里 phase 的「跳转到阶段起点」→ 切到消息视图定位该 phase 段首消息(leadUuid 非空时)

### 4. 详情各区

- **报告头**:project/generated/session(UUID 可点击跳转)/messageCount/source 标签
- **Session 概述**(理解阶段):sessionStats 卡片(聚合统计)+ 4 子项(整体目标/任务全景/复述三要素/关键约束)
- **任务流**:每个 task 一块,含 phases 折叠容器
  - 每个 phase:阶段标签 + flags badge + 工具调用 badge(带 note)+ thinking/harnessValue(Markdown 渲染)+ 关键问题/关键决策(结构化)+ compliance 事件(outcome 语义色)+ verification(验证阶段)
  - **messageCount=0 时不显示消息数**(v4.2):runtime-landing 区间写自然语言时解析为 0,诚实不误导而非显示"0 msgs"
- **Session 元观察**:跨 session 元层面观察
- **落盘交付**(落盘阶段):目标回扣 + 做了什么 + 改动文件(CommitGroup 折叠,未 commit 文件独立未分组区)+ 关键决策 + 验证结果(折叠+状态标签)+ 需注意(折叠)
  - **验证/需注意折叠框**(v4.2):每个 category 一个折叠框,标题带状态文字标签(all passed 绿/has errors 红/info 灰)+ 条数。全绿默认折叠可跳过,有错误默认展开红字提醒。
  - **CommitGroup 未分组**(v4.2):未 commit 文件(如 .planning/ 计划文档、模板)独立成"未分组"区,不错误归到最后一个 commit。

### 5. 生成新 taskdoc

- 完整任务落盘时,Claude 按 `~/.claude/CLAUDE.md` 落盘规则 + 模板生成
- 文件名:`<slug>_<session前8位>.taskdoc.md`
- 路径:当前项目 `docs/record/`
- 小改/被中断的任务跳过(不生成完整报告)
- **区间字段必须 `msg X-Y (N 条)` 格式**(v4.2 模板强制):不可写 `session 前段` 等自然语言(解析为 0 显示空)

## 已知限制

- **离线 taskdoc leadUuid 空**:从 JSONL 回溯生成的 taskdoc 可能 leadUuid 空(无法从离线数据补全),跳转按钮禁用。runtime-landing 生成的有 leadUuid。
- **noteItems 关键词归类天花板**:需注意项不含预设关键词时全归 "other"。模板已指引用前缀词(假设:/技术债:)提高命中率。
- **验证状态标签关键词判定**(v4.2):all passed / has errors 从关键词扫描(有 fail/error→红,有 0 error/passed/通过→绿),不做精确数字提取。天花板是覆盖常见测试词,归类不准时扩关键词表。
- **CommitGroup 离线提取可能不准**:offline-llm 从 Bash 工具调用提取 commit hash 可能不准。runtime-landing 主窗口手写最准。
- **历史 session 补生成**:LabPulse/SiteVision 各补生近 30 份(offline-llm),其余历史 session 看板显示空状态(符合设计)。
