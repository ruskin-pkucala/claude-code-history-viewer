# 任务看板重构:session 绑定 → 项目绑定

> 状态:规划中(待 critic 审查)
> 创建:2026-07-11

## Context

用户反馈看板信息密度不够、和 session 强耦合。根本转变:**看板从「session 绑定(读消息流)」改为「项目绑定(读 taskdoc 文件)」**,对标日报模块的左列表+右详情模式。看板成为「项目级五阶段执行档案」,落盘时 Claude 按模板手写生成 taskdoc(规则驱动,非代码生成)。

三个 explorer 已探明现状(日报模式/CCHV 项目扫描/TaskBoard 依赖),见 `.planning/critic-feedback.md` 同目录。

## 已对齐决策(用户确认)

| 维度 | 决策 |
|---|---|
| 存放 | **分散**:`<actual_path>/docs/record/*.taskdoc.md`,物理位置即归属 |
| 项目匹配 | session UUID 作报告内「关联 session」引用字段(跳消息视图用),非归属判定 |
| 跨项目报告 | 放主项目(落盘时所在项目),frontmatter 声明关联的其他 session |
| 布局 | **两栏半**:顶部项目下拉 + 左记录列表 + 右详情 |
| 详情渲染 | **扩展 schema**:LLM 生成时结构化填 harness 字段,parseTaskdoc 只解析 |
| 现有 5 份 | 迁到各自项目 `docs/record/` |
| 启发式管道 | **废弃**(删 7 文件 + types 4 类型/常量) |
| 生成层 | Claude 落盘时按 CLAUDE.md 规则 + 全局模板手写生成,模板随 schema 更新 |

## 次级问题澄清

1. **分散存放与 session UUID 不矛盾**:分散存放 = 物理位置即归属(文件在哪个项目目录就属于哪个项目),看板按选中项目的 actual_path 派生路径读。session UUID 在报告内作「关联了哪些 session」的引用字段,点详情里的「跳转到消息」时用它定位 session,不参与归属判定。
2. **跨项目报告**:放主项目目录,frontmatter 新增 `relatedSessions: [uuid]` 字段声明关联的其他项目 session(可塑性预留,本轮可不填,但 schema 留口)。
3. **harness 结构化**:扩展 taskdoc schema,在 phase 的 flags 行或新增 harness 字段里结构化填 skillUsed/hasCommit/hasPlanning/hasAutomemory/hasBasicMemory。LLM 生成时填,parseTaskdoc 解析时读,不靠文本抽取。

## 数据流(重构后)

```
用户选项目(顶部下拉,复用 store.projects)
  → 派生 taskdoc 目录:<selectedProject.actual_path>/docs/record/
  → listTaskdocs(dir) 列出 *.taskdoc.md(后端已有命令,零改动)
  → 用户选记录(左列表)
  → readTaskdoc(fileName, dir) 读 markdown(后端已有)
  → parseTaskdoc(md) 解析为 Taskdoc(扩展 schema)
  → 右详情渲染:全字段铺开(phases/工具调用/harness/关键问题/关键决策/落盘交付)
  → 跳转:点 phase 的「跳到阶段起点」→ 用 leadUuid 定位 session → 切消息视图
```

## 实施步骤(分批,逐步验证)

### 批次 1:后端 + schema(生成层基础)

**1a. 扩展 taskdoc schema**
- 模板 `~/.claude/templates/landing-report.md` 更新:
  - frontmatter 加 `relatedSessions: [uuid]`(可选,跨项目报告用)
  - phase 的 flags 行扩展:`inferred=T/F, hasCritic=T/F, hasUserInterruption=T/F, hasCommit=T/F, hasPlanning=T/F, hasAutomemory=T/F, hasBasicMemory=T/F, skillUsed=<逗号分隔>, leadUuid=<uuid>`
  - 落盘路径说明改为「写到当前项目 `<actual_path>/docs/record/`」(非全局 taskdocs 目录)
- `~/.claude/CLAUDE.md` 落盘阶段规则同步:落盘报告写项目内 `docs/record/`,文件名 `<slug>_<session前8位>.taskdoc.md`

**1b. parseTaskdoc 扩展**
- 解析扩展后的 flags 行(hasCommit/hasPlanning/hasAutomemory/hasBasicMemory/skillUsed)
- 解析 frontmatter relatedSessions
- 更新 TaskdocPhase / TaskdocMeta 类型
- 更新 parseTaskdoc.test.ts(加新字段断言)

### 批次 2:迁移现有 5 份 + 后端读路径

**2a. 迁移 5 份 taskdoc**
- `cchv_5ed9044c` → `<cchv actual_path>/docs/record/`
- `sitevision_6a6d001a` / `sitevision_c58429ac` → `<sitevision actual_path>/docs/record/`
- `labpulse_50c1fcb1` / `labpulse_239b4bc7` → `<labpulse actual_path>/docs/record/`
- actual_path 从 CCHV store.projects 取(或手动确认路径)
- 迁移后按新 schema 补全 flags 字段(手动或重生成)

**2b. 后端验证**
- list_taskdocs / read_taskdoc 命令零改动(已支持任意 dir)
- 验证:对每个项目 actual_path/docs/record/ 调 list_taskdocs 能返回正确列表

### 批次 3:前端重构(展示层)

**3a. 废弃启发式管道**
- 删:`extractTaskLabels.ts`、`extractTasks.ts`、`extractPhaseSegments.ts` + 3 个 test
- 删 types.ts 里:`MessageTag`、`extractPhase`、`PHASE_DECLARATION_REGEX`、`LOW_CONFIDENCE_MSG_THRESHOLD`
- Phase 类型统一到 parseTaskdoc.ts(删 types.ts 的重复定义)

**3b. TaskBoard 重写为两栏半**
- 顶部:项目下拉(从 store.projects 取,选中态 selectedProject)
- 左:记录列表(调 listTaskdocs(selectedProject.actual_path + '/docs/record/'),选中态 selectedFileName,默认选第一条)
- 右:详情面板(调 readTaskdoc + parseTaskdoc,渲染全字段)
- 状态自管(对齐日报模式:reports/selectedFileName/listState/content/contentState)
- 删:session 匹配逻辑(list.find session===sid)、messages 依赖、heuristicTasks、sessionHarness 聚合

**3c. 详情面板全字段渲染**
- Task 级:标题/边界/compact断点/摘要
- Phase 折叠容器:阶段标签/flags/工具调用 badge/harnessValue/关键问题/关键决策(已有 PhaseStream 骨架,补全 harness badge 渲染扩展字段)
- 落盘交付区:做了什么/改动文件/关键决策/验证结果/需注意
- 跳转:phase 的「跳到阶段起点」用 leadUuid + 关联 session(从 frontmatter session/relatedSessions)定位 → 切消息视图
- 报告级 session 跳转:详情顶部列关联 session,点切消息视图

**3d. 导航/挂载调整**
- Header NavButton:`disabled={!selectedProject}` 保留(项目绑定)
- switchToTasks:删 messages 预加载 guard(session 遗留)
- AppLayout 挂载点不变

### 批次 4:CLAUDE.md + 模板 + 验证

**4a. CLAUDE.md 落盘规则更新**
- 落盘报告写项目内 `docs/record/`
- 文件名格式:`<slug>_<session前8位>.taskdoc.md`
- 触发:完整任务落盘时(小改/被中断跳过)

**4b. 验证**
- parseTaskdoc 单测(扩展字段)
- tsc + lint + vitest
- 集成:打开 CCHV/SiteVision/LabPulse 项目,看板列出各自 taskdoc,详情全字段渲染,跳转可用
- 对比:旧(session 绑定)vs 新(项目绑定)信息密度

## 删除清单

- `src/components/TaskBoard/helpers/extractTaskLabels.ts` + `.test.ts`
- `src/components/TaskBoard/helpers/extractTasks.ts` + `.test.ts`
- `src/components/TaskBoard/helpers/extractPhaseSegments.ts` + `.test.ts`
- `src/components/TaskBoard/types.ts` 里 MessageTag/extractPhase/PHASE_DECLARATION_REGEX/LOW_CONFIDENCE_MSG_THRESHOLD
- TaskBoard.tsx 里:session 匹配、heuristicTasks、sessionHarness 聚合、messages 依赖、process.env 硬编码路径

## 保留复用

- `parseTaskdoc.ts`(扩展)+ test
- `TaskCard.tsx` / `PhaseStream.tsx` / `HarnessBadges.tsx`(PhaseStream 简化为只走 taskdoc 路径,删 fromPhaseSegment)
- `taskdocApi.ts` / `taskdoc.rs`(零改动)
- `navigateToMessage` 跳转机制
- AppLayout 挂载点

## 不做(YAGNI)

- 跨窗口 plan 合并的自动逻辑(schema 留 relatedSessions 口子,合并逻辑本轮不实现)
- 项目书 task 统计入口(后置)
- 真三栏布局(选了两栏半)
- 解析时从文本抽 harness(改 schema 生成时填)
