# taskdoc schema v3:过程还原(信息保真优先)

> 状态:草拟(待 critic 二轮审)
> 创建:2026-07-11
> 关联:`docs/plans/plans/taskboard-project-bind-replan.md`

## 设计哲学转变

用户定调:"不怕冗余,怕丢失。尽可能还原每个阶段的思考、工具使用、harness 遵守和关键决策过程。不是布尔判断走没走,而是说清楚怎么走的。"

v2 的设计哲学是"砍冗余"(砍 outcome / 砍 toolCalls.note / 砍 durationMin)。v3 反转:**信息保真优先于简洁**。能结构化记录"过程"的字段都加,宁可冗余不可丢失。

## v3 字段设计(相对 v2 的增量)

### Phase 级字段

| 字段 | v2 | v3 | 说明 |
|---|---|---|---|
| `phase` | ✓ | ✓ | 理解/规划/执行/验证/落盘 |
| `startIdx/endIdx` | ✓ | ✓ | JSONL 行号 |
| `messageCount` | ✓ | ✓ | 消息数 |
| `toolCalls` | `[{name,count}]` | `[{name,count,note?}]` | **加 note**:每个工具调用的目的(如"Read×6(对比两边差异)")。v2 砍了 note,用户要还原 |
| `harnessValue` | string | string | 保留叙事(做了什么+价值) |
| `thinking` | 无 | string | **新增**:讲"为什么这么想",区别于 harnessValue 讲"做了什么"。还原思路路径 |
| `keyIssues` | `string[]` | `{issue, impact?, resolved?}[]` | **结构化**:问题+影响+是否解决。还原问题演进 |
| `keyDecisions` | `string[]` | `{chosen, alternatives?, reason}[]` | **结构化**:选/备选/理由。还原决策过程 |
| `compliance` | 无 | `[{protocol, how, outcome}][]` | **新增核心**:协议事件叙事(见下) |
| `flags` | 4 布尔 | 8 布尔 + skillUsed | 扩展客观布尔(下详) |

### compliance 字段(过程还原的核心)

不是布尔打卡,是结构化协议事件。每个触发点记录:

```
- **compliance**:
  - protocol: 复述三要素 / 范围扩大协议 / 三振规则 / 破损优先修复 / 手术刀式改动 / critic 强制 / reviewer 触发 / 决策阶梯 / 暂缓优于硬塞
  - how: 怎么走的(具体过程)
  - outcome: 结果(叫停/通过/退回重审/暂缓记录)
```

举例(三振):
```
- protocol: 三振规则
- how: 第一次思路 X 失败(error A),第二次思路 Y 失败(error B),第三次停止打补丁退回重审
- outcome: 退回重审,改用思路 Z 通过
```

举例(范围扩大协议):
```
- protocol: 范围扩大协议
- how: 动手中发现需改 parseTaskdoc(计划外),主窗口停下输出"我发现 X,需额外改 Y"
- outcome: 等用户确认后继续
```

举例(复述三要素):
```
- protocol: 复述三要素
- how: 动手前复述①需求拆解②理解(真目标+约束+假设)③结论(怎么做+疑问),三段都做了
- outcome: 通过,无疑问直接执行
```

### flags 扩展(客观布尔)

| 字段 | 类型 | 说明 |
|---|---|---|
| `inferred` | bool | T=工具密度推断阶段,F=有声明 |
| `hasCritic` | bool | 跑了 critic |
| `hasReviewer` | bool | 跑了 reviewer(新增) |
| `hasUserInterruption` | bool | 被用户插话 |
| `hasCommit` | bool | 有 commit |
| `hasPlanning` | bool | 写了 .planning 文件 |
| `hasAutomemory` | bool | 写了 automemory |
| `hasBasicMemory` | bool | 写了 Basic Memory |
| `skillUsed` | string[] | 用了哪些 skill(逗号分隔→数组) |
| `leadUuid` | string | 段首消息 uuid |

### Task 级字段

| 字段 | v2 | v3 | 说明 |
|---|---|---|---|
| `title` | ✓ | ✓ | |
| `startIdx/endIdx` | ✓ | ✓ | |
| `messageCount` | ✓ | ✓ | |
| `compactBreaks` | `number[]` | `number[]` | 保留 |
| `summary` | ✓ | ✓ | |
| `phases` | `TaskdocPhase[]` | `TaskdocPhase[]`(v3) | |
| `relatedSessions` | 无 | `string[]?` | **新增可选**:跨项目报告关联的其他 session UUID |

### frontmatter

| 字段 | 说明 |
|---|---|
| `session` | 主 session UUID |
| `project` | 项目名 |
| `generated` | YYYY-MM-DD |
| `source` | runtime-landing / offline-llm |
| `messageCount` | 消息数 |
| `generator` | main / agent-<type> |
| `relatedSessions` | 可选,跨项目报告的其他关联 session |

## 模板正文(v3 草案)

```markdown
---
session: <uuid>
project: <项目名>
generated: <YYYY-MM-DD>
source: runtime-landing
messageCount: <user+assistant 消息数>
generator: main
relatedSessions: [<uuid>, ...]   # 可选,跨项目报告;单 session 省略
---

# Session 任务线

## Session 概述
<2-3 句:整体在做什么,最终交付什么。>

## 任务列表

### Task N: <一句话标题,动词开头>
- **边界**: msg <startIdx> - <endIdx> (<count> 条)
- **compact断点**: msg <行号>   # 无则省略
- **摘要**: <做什么+怎么做,1-2句>
- **phases**:

  #### 阶段1: 理解
  - **区间**: msg <s>-<e> (<n> 条)
  - **工具调用**: Bash×3(运行迁移脚本), Edit×5(改 parseTaskdoc), Read×8(对比两边差异)
  - **thinking**: <为什么这么想,思路路径。区别于 harness 价值讲"做了什么",这里讲"为什么这么决定">
  - **harness价值**: <critic/agent/skill/协议做了什么+价值。含规范遵守情况。无则"无显著">
  - **关键问题**: <bug/偏差/阻塞/漏spawn> | 影响: <影响范围> | 解决: <如何解决/未解决>
  - **关键决策**: 选 <A> | 备选 <B,C> | 理由 <为什么选A不选B>
  - **compliance**:
    - 复述三要素: <怎么走的> → <结果:通过/叫停/退回>
    - 范围扩大协议: <触发了什么判断/叫停了还是没叫停> → <结果>
    - 三振规则: <前两次怎么失败/第三次怎么退回> → <结果>   # 如触发;未触发省略
  - **flags**: inferred=T/F, hasCritic=T/F, hasReviewer=T/F, hasUserInterruption=T/F, hasCommit=T/F, hasPlanning=T/F, hasAutomemory=T/F, hasBasicMemory=T/F, skillUsed=<逗号分隔无空格>, leadUuid=<uuid>

## 落盘交付
### 做了什么
### 改动文件
### 关键决策
### 验证结果
### 需注意
```

## 容错策略(parseTaskdoc)

- 每个新字段给默认值(空字符串/空数组/false),LLM 漏填不报错
- compliance 的 protocol 枚举固定,但 `how`/`outcome` 是自由文本(叙事无法结构化枚举)
- keyIssues/keyDecisions 兼容旧格式:如果解析到纯字符串(无 `|` 分隔),降级为 `{issue: str}` / `{chosen: str}`
- toolCalls note 可选:`Bash×3` 和 `Bash×3(说明)` 都能解析
- skillUsed 逗号分隔无空格,parseFlags 用整行取值

## 看板详情面板渲染(v3)

右详情面板分区(信息全铺开,可折叠):
1. **报告头**:标题 + frontmatter(project/generated/session + relatedSessions 跳转链接)
2. **Session 概述**:overview 文本
3. **任务卡片**(每个 task 一块,可折叠):
   - 任务头:标题/边界/compact断点/摘要
   - phases 折叠容器列表(每个 phase):
     - 头:阶段标签 + flags 布尔 badge + 工具调用 badge(带 note tooltip)
     - body:thinking / harnessValue / 关键问题(结构化) / 关键决策(结构化) / compliance 事件列表
   - 跳转:phase 的 leadUuid → 异步编排跳消息视图
4. **落盘交付**:做了什么/改动文件/关键决策/验证结果/需注意

## 阶段差异化固化(v3.1 增量)

每个阶段"看什么"固化进 schema,模板给阶段专属指引,LLM 按阶段侧重填:

| 阶段 | 看什么 | 字段侧重(该阶段必填/重点) |
|---|---|---|
| 理解 | 思考和复述 | `thinking`(为什么这么想)+ `compliance.复述三要素` |
| 规划 | 方案和审查 | `keyDecisions`(方案选择)+ `compliance.critic强制` |
| 执行 | 任务分解和规矩 | `toolCalls`(带 note 的分解)+ `compliance.手术刀式/范围扩大/破损优先` |
| 验证 | 测试手段和效果 | `verification`(method/result/coverage,验证阶段专属) |
| 落盘 | 总结和成果 | `harnessValue` 记本 task 落盘事件(commit 等);session 级落盘交付区汇总成果 |

### verification 字段(验证阶段专属,新增)

验证阶段 phase 加结构化字段:
```
- **verification**:
  - method: <测试手段:单元/集成/E2E/手动验证/静态检查/贴命令输出>
  - result: <效果:通过/失败/贴断言值,报错如实>
  - coverage: <覆盖了什么/没测什么+为什么可不测>
```

### 落盘交付粒度(确认)

- session 级汇总(一份报告一个落盘交付区,在所有 task 之后),现状保留
- 每个 task 的落盘阶段 phase 不单独总结,用 harnessValue 记本 task 落盘事件(commit/落盘文件)

## 待确认

- compliance 的 protocol 枚举是否齐全?(9 个:复述三要素/范围扩大协议/三振规则/破损优先修复/手术刀式改动/critic强制/reviewer触发/决策阶梯/暂缓优于硬塞)
- thinking 和 harnessValue 的边界:thinking 讲"为什么这么想",harnessValue 讲"做了什么+价值"——LLM 会不会混?
- verification 是验证阶段专属,其他阶段不填(模板标注"仅验证阶段")
