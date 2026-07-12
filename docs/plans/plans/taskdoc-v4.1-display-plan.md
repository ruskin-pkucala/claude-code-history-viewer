# taskdoc v4.1 修改计划:展示层信息架构 + 交互优化

> 状态:规划(待执行)
> 创建:2026-07-12
> 关联:docs/reference/taskdoc-schema-v4.md / ./taskboard-project-bind-replan.md / .planning/critic-feedback.md
> 范围:展示层(本轮)+ 交互(本轮)+ 覆盖度 v5(下轮,本文档占位)

## 背景

v4 重构完成后用户反馈"效果非常好,出乎意料",但指出三个提升方向:
1. **覆盖度审计**:盘点 harness 配置/ session 信息类型,v4 模板覆盖度对比(下轮)
2. **功能/交互**:顶栏任务按钮常驻(本轮)
3. **展示层信息架构**:子任务树/统计摘出/commit 分组/验证需注意分组/加粗(本轮)

explorer 覆盖度审计结论(session 内过程信息覆盖好,harness 环境元数据/跨产物引用/session 统计结构化缺口大)见 `.planning/critic-feedback.md` 同目录,本文档不重复,下轮 v5 处理。

## 本轮范围(展示 + 交互)

> **critic 审查后核心翻转**(2026-07-12):三个原计划 LLM 手写结构化的字段(sessionStats/verificationResult/notes)翻转为**解析器侧聚合/自动归类**。数据单源、不依赖 LLM 生成质量、现有 taskdoc 不重生成、与 v5 零冲突。CommitGroup 是唯一保留的 schema 变更。

### 改动 1:左列表子任务树(展示)— 懒加载

**问题**:左列表显示 `cchv_5ed9044c`(文件名),信息量为零。一个 taskdoc 内含多个耦合子任务,无法扫一眼知道覆盖什么。

**方案**(critic M3 定案:懒加载,无后端改动):
- 父条目:文件名去后缀(`cchv_5ed9044c`)+ session 整体目标首句作副标题(灰色小字,从 overview.overallGoal 首句)
- 选中某 taskdoc 时:子任务列表即时展开(parseTaskdoc 已跑完,titles 在内存,无延迟)——每个 task title 一行,缩进(`pl-4`),带阶段色圆点(该 task 经历的阶段去重)
- 未选中时:只显示父条目(不预加载,文件多时无开销)
- 点击子任务:选中该 taskdoc + 滚动到详情对应 TaskBlock(详情面板加 ref 锚点)

**文件**:`src/components/TaskBoard/TaskBoard.tsx`(左列表)+ `TaskdocDetail.tsx`(TaskBlock ref/锚点)
**schema**:无变更(task title 已有)
**决策点 1 定案**:懒加载

---

### 改动 2:理解阶段统计摘出(展示)— 解析器聚合,无 schema 新增

**问题**:理解阶段(Session 概述)耦合两类信息:① 模型的真实理解思考 ② session 统计(如"跨越 15 小时,前 3 小时 X,后 5 小时 Y")。后者是统计摘要,混在整体目标文字里。

**方案**(critic C1 定案:解析器侧聚合,不新增 schema 块):
- **不要求 LLM 在模板里写 sessionStats 块**——sessionStats 的值全部从已有数据聚合
- 解析器从 tasks[].phases[] 的 flags/toolCalls 自动计算:
  - criticCount = phases 中 flags.hasCritic=true 的数量
  - agentsSpawned = 从 toolCalls 里 name=Agent/Task 的 count 聚合 {type:count}
  - askUserCount = toolCalls 里 name=AskUserQuestion 的 count
  - phaseDeclarationCount / inferredRatio / duration / taskCount 这些**无法从已有数据聚合的**(duration/timeSpan/phaseDeclarationCount 需 LLM 提供),留 v5 处理,本轮不做
- 渲染:OverviewSection 内独立 stat 卡片(数字大号 + label),放在 4 子项之前。只展示能聚合的(criticCount/agentsSpawned/askUserCount/taskCount/phases 总数)

**schema 变更**:**无**(解析器计算,不新增字段)。Taskdoc 接口加 `sessionStats: SessionStats`(计算属性,非解析自 markdown)
**与 v5 边界**:v5 扩展 flags 时 sessionStats 自动跟着变(从新 flags 聚合),零迁移成本
**决策点 2 定案**:放 Session 概述内,但改为聚合(非 LLM 手写)
**文件**:`parseTaskdoc.ts`(聚合函数)+ `TaskdocDetail.tsx`(stat 卡片渲染)

---

### 改动 3:模型重要思考加粗(展示)— 不依赖加粗,靠分隔线

**问题**:thinking/harnessValue/restatement 耦合了 LLM 再分析和当初理解,重点没突出。

**方案**(critic M2 定案:不依赖加粗,"当初 vs 再分析"砍掉):
- thinking/harnessValue/restatement 改用 `<Markdown>` 组件渲染(支持 `**加粗**`,日报已用),但**不依赖加粗提升效果**——LLM 不加粗时 Markdown 渲染纯文本=纯文本,无负效果
- 视觉层次靠**改动 8 字段间分隔线**解决(不依赖 LLM 生成质量)
- **砍掉"当初 vs 再分析"区分**(YAGNI,restatement 是生成时回溯非原话,区分要加新字段不值得)
- 模板可保留"关键结论可加粗"的建议(非强制)

**schema**:无变更
**文件**:`PhaseStream.tsx` + `TaskdocDetail.tsx`(Markdown 渲染)+ 模板(非强制加粗建议)

---

### 改动 4:落盘改动文件按 commit 分组(展示 + schema)— 唯一 schema 变更

**问题**:改动文件平铺罗列,乱。按 commit 组织更清晰,每个 commit 可折叠。

**方案**(critic C2 定案:明确生成时机 + 降级):
- schema:changedFiles 从 `ChangedFile[]` 改为 `CommitGroup[]`:
  ```
  interface CommitGroup { commit: string; message: string; files: ChangedFile[] }
  ```
- 模板:落盘交付的改动文件区改为按 commit 分组:
  ```
  ### 改动文件
  - commit 63832d3: parseTaskdoc v4 分块解析
    - `src/components/TaskBoard/helpers/parseTaskdoc.ts` — v4 分块解析
    - `src/components/TaskBoard/helpers/parseTaskdoc.test.ts` — 38 测试
  - commit ec8ae33: cchv v4 taskdoc 重生成
    - `docs/record/cchv_5ed9044c.taskdoc.md` — v4 重生成
  ```
- **生成时机**:
  - runtime-landing:主窗口手写(知道自己刚 commit 什么)
  - offline-llm:LLM 从 Bash 工具调用提取 commit hash(模板标注"可能不准")
- **降级**:无 commit 信息时按目录分组(非"无分组"空壳);旧平铺 changedFiles 检测首行非 `commit` 开头 → 降级为单 CommitGroup
- 渲染:每个 commit 一个可折叠条目,默认折叠,点开看文件列表

**schema 变更**:LandingDelivery.changedFiles 类型改 `CommitGroup[]`(本轮唯一 schema 变更)
**决策点 3 定案**:runtime 手写 + offline 提取
**文件**:`parseTaskdoc.ts`(类型+解析+降级)+ `TaskdocDetail.tsx`(CommitGroup 折叠)+ 模板 + test

---

### 改动 5:验证结果分组(展示)— 解析器自动归类,无 schema 语义变更

**问题**:验证结果现在是单个 string,信息耦合(tsc/lint/cargo/集成/前端全量/git commits 混一起)。

**方案**(critic M1 定案:解析器侧自动归类,LLM 仍写自由文本):
- schema:verificationResult **保持 string**(LLM 写自由文本,模板格式不变),但 parseTaskdoc 解析后**自动归类**为 `VerificationItem[]`(计算属性):
  ```
  interface VerificationItem { category: string; items: string[] }
  ```
- 解析器关键词匹配自动归类(按行/段):
  - 含"tsc"/"typescript"→tsc 类
  - 含"lint"/"eslint"→lint 类
  - 含"cargo"/"clippy"/"fmt"→cargo 类
  - 含"vitest"/"test"/"前端全量"→测试类
  - 含"i18n"→i18n 类
  - 含"commit"/hash→git commits 类
  - 含"集成"/"真实数据"→集成测试类
  - 无匹配→其他类
- 渲染:每个 category 一组(label + items 列表),git commits 部分可链接到改动文件区(改动 4)
- **现有 taskdoc 不重生成也能自动分组**(关键词匹配对旧自由文本同样有效)

**schema 变更**:verificationResult 类型保持 string,但 Taskdoc 接口加 `verificationItems: VerificationItem[]`(解析器计算属性)
**文件**:`parseTaskdoc.ts`(归类函数)+ `TaskdocDetail.tsx`(分组渲染)

---

### 改动 6:需注意分组(展示)— 解析器自动归类,无 schema 语义变更

**问题**:需注意现在单个 string,类型混杂(假设声明/技术债/交接指针/版本控制/automemory)。

**方案**(critic M1 定案:解析器侧自动归类,同改动 5):
- schema:notes **保持 string**(LLM 写自由文本),parseTaskdoc 解析后自动归类为 `NoteItem[]`(计算属性):
  ```
  interface NoteItem { category: string; items: string[] }
  ```
- 解析器关键词匹配:
  - 含"假设"/"未要求"/"显式声明"→假设声明类
  - 含"技术债"/"硬编码"/"既有"→技术债类
  - 含"交接"/"HANDOFF"/"下一个"/"方案在"→交接指针类
  - 含"gitignore"/"版本控制"/"不进"→版本控制类
  - 含"automemory"/"记入"→automemory提示类
  - 含"断裂"/"未配线"→已知断裂类(v5 用,本轮预留)
  - 无匹配→其他类
- 渲染:每个 category 一组
- 现有 taskdoc 不重生成也能自动分组

**schema 变更**:notes 类型保持 string,Taskdoc 接口加 `noteItems: NoteItem[]`(解析器计算属性)
**文件**:`parseTaskdoc.ts`(归类函数)+ `TaskdocDetail.tsx`(分组渲染)

---

### 改动 7:顶栏任务按钮常驻(交互)

**问题**:顶栏任务按钮 `disabled={!selectedProject}`,必须先在项目树选项目才能点。但看板内部已支持下拉选项目,按钮该常驻。

**方案**:
- Header NavButton 去掉 `disabled={!selectedProject}`
- 无默认项目时点击 → 直接切到任务看板视图(`setAnalyticsCurrentView('tasks')`)
- 看板内部已有 noProject 空状态(顶部下拉 + 提示选项目),无需额外处理
- switchToTasks 已删 messages guard(上轮做过),项目为空时不报错

**文件**:`src/layouts/Header/Header.tsx`(NavButton disabled 去掉,onClick 简化)

**schema**:无变更

---

### 改动 8:色彩/加粗/重点审查(展示)

**问题**:用户说"目前看着还行",让我判断。

**判断**:基础结构清晰(语义色/折叠/分区),但:
- 大量文字密集区(thinking/harnessValue)缺视觉层次 → 改动 3(Markdown 加粗)解决
- phase body 内各字段(label + content)的 label 用 `text-2xs font-semibold text-muted-foreground`,content 用 `text-xs text-foreground`,对比够,但**字段间无分隔线**——密集时难区分。加 `divide-y` 或字段间 `border-t`
- compliance 事件列表每条用 `🛡 protocol→how→outcome`,outcome 可用语义色(通过=绿/叫停=红/退回=橙)

**方案**:
- phase body 字段间加细分隔线
- compliance outcome 语义色
- verification result 通过=绿/失败=红
- 不大改,微调

**文件**:`PhaseStream.tsx`(微调样式)

---

## 文档体系(本轮末尾)

### 文档 A0:覆盖度审计落盘(critic M5 要求)

- `docs/reference/coverage-audit.md`:把 explorer 审计结论落盘(三类:A 全局配置/B 项目配置/C session 信息,每类的覆盖/部分/未覆盖清单 + 数字)
- README 和使用手册引用此文件,不引用对话里的数字(对话会丢)

### 文档 A:README 覆盖度说明(critic M5:分三层)

- README.md 加"任务看板"节,**分三层写覆盖度**:
  - C 类(session 内过程信息):覆盖度(20 覆盖/12 部分/3 未覆盖)+ 本轮 v4.1 新增(聚合/归类)
  - A 类(harness 环境元数据):未覆盖,下轮 v5 计划(只记触发的)
  - B 类(跨产物引用):未覆盖,下轮 v5 计划
- 每类标"已覆盖/部分/未覆盖/下轮计划",让用户一眼知全覆盖度全貌
- 引用 `docs/reference/coverage-audit.md`

### 文档 B:日报面板使用手册

- `docs/manuals/daily-report.md`
- 设计思路(全局单目录/左列表+右详情/只读)
- 核心做法(list/read 两命令/状态自管/Markdown 渲染)
- 使用指导(目录配置/切换/浏览)

### 文档 C:任务看板面板使用手册

- `docs/manuals/task-board.md`
- 设计思路(项目绑定/taskdoc v4/过程还原/不怕冗余怕丢失/session-task 分层)
- 核心做法(两栏半/taskdoc 驱动/分块解析/跳转编排/解析器侧聚合归类)
- 功能匹配表(引用 coverage-audit.md,精简版三层覆盖度)
- 使用指导(选项目/选记录/子任务树/跳转/详情各区)

---

## 决策点(critic 已定案)

1. **子任务树加载**:✅ 懒加载(critic M3)。未选中只显示父条目,选中后子树即时展开(parseTaskdoc 已跑完,titles 在内存)。无后端改动,文件多时无开销。
2. **sessionStats 位置**:✅ Session 概述内独立 stat 卡片,但改为解析器聚合(critic C1)。不新增 schema 块,从 flags/toolCalls 计算,与 v5 零冲突。
3. **commit 分组来源**:✅ runtime-landing 主窗口手写 + offline-llm 从 Bash 提取(critic C2)。看板只解析渲染,不调 git log。

## 实施顺序(本轮)

1. **CommitGroup schema + 解析降级**(parseTaskdoc:类型改 CommitGroup[]+检测首行 commit 降级)+ test
2. **解析器侧聚合/归类**(parseTaskdoc:sessionStats 聚合函数 + verificationItems/noteItems 关键词归类)+ test
3. **渲染**:
   - TaskdocDetail(子任务树锚点 + sessionStats stat 卡片 + CommitGroup 折叠 + 验证/需注意分组)
   - PhaseStream(Markdown 渲染 thinking/harnessValue + 字段分隔线 + compliance outcome 语义色)
4. **左列表子任务树**(TaskBoard.tsx 懒加载)
5. **顶栏常驻**(Header.tsx,先核实 handleLoadTasks 无项目不报错)
6. **模板更新**(landing-report.md:commit 分组格式 + 非强制加粗建议)
7. **文档**:coverage-audit.md(审计落盘)+ README(三层覆盖度)+ 两个使用手册
8. **验证**:tsc/vitest/lint/i18n + 集成(真实 taskdoc 走聚合/归类)

## 下轮(v5 覆盖度扩展,占位)

只记"本 session 实际触发的"harness 信号(不记环境清单):
- flags 扩展:agentsSpawned `{type:count}` / askUserCount / commandCalls `string[]` / hookTriggers `{hook:outcome}`
- 跨产物引用:落盘交付加 crossRefs(handoffFiles/automemoryEntries/basicMemoryNotes/criticFeedbackArchive/planningFiles)
- session 统计结构化:phaseDeclarationCount/inferredRatio/criticCount/duration(部分本轮 sessionStats 已含)
- 环境断裂:需注意加 knownBreakage 类别

详细 v5 schema 待下轮设计 + critic 审。

## 不做(YAGNI)

- 环境快照(plugins/agents/skills/hooks 清单)——不记"环境有什么",只记"本 session 触发了什么"
- 插件版本号——过细
- settings.json 配置项——非 session 级
- 跨 session 内容级引用(relatedSessions 扩展 relation)——后置
