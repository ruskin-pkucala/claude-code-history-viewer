# taskdoc schema v4:过程还原 + session/task 分层

> 状态:待 critic 二轮审
> 创建:2026-07-11
> 关联:docs/plans/plans/taskboard-project-bind-replan.md / ./taskdoc-schema-v3.md(v3 被 v4 取代)
> 取代:v2(每 task 五阶段)、v3(字段扩展但保留 task 内五阶段)

## 核心结构修正(v4 根本性变更)

**v2/v3 的错误假设**:每个 task 内部走完整五阶段(理解/规划/执行/验证/落盘)。

**v4 的正确结构**(用户定调:"理论上理解阶段应该是一个,落盘阶段是一个,规划/执行/验证是多个并行的任务流"):

```
Session(taskdoc)
├─ frontmatter
├─ 理解阶段(session 级,1个)  ← Session 概述 + 任务全景 + 整体目标 + 复述三要素
├─ 任务流(task[],每个是可交付单元)
│  └─ phases[] 记真实路径:规划/执行/验证(可缺可迭代,同名可重复)
└─ 落盘阶段(session 级,1个)  ← 落盘交付区 + 目标回扣
```

**关键变更**:
1. 理解/落盘提升到 **session 级单一**(不在 task 内)
2. task = 可交付单元,phases[] 只含规划/执行/验证,记真实路径(可缺验证、可迭代)
3. 回环两种都支持:task 内重新规划(常见,开新规划 phase)+ 跳回 session 级理解(罕见,开新理解 phase)
4. Session 概述 = session 级理解阶段的承载(多任务全景 + 整体目标)
5. 落盘交付区 = session 级落盘阶段的承载(成果 + 目标回扣)

## 设计哲学

"不怕冗余,怕丢失。尽可能还原每个阶段的思考、工具使用、harness 遵守和关键决策过程。不是布尔判断走没走,而是说清楚怎么走的。"

信息保真优先于简洁。阶段差异化固化:每阶段"看什么"明确。

## 阶段差异化(固化进模板)

| 阶段 | 层级 | 看什么 | 字段侧重 |
|---|---|---|---|
| 理解 | session 级 | 思考和复述 | thinking + 复述三要素 + 任务全景 + 整体目标 |
| 规划 | task 级 | 方案和审查 | keyDecisions + critic 强制 |
| 执行 | task 级 | 任务分解和规矩 | toolCalls(note) + 手术刀式/范围扩大/破损优先 |
| 验证 | task 级 | 测试手段和效果 | verification(method/result/coverage) |
| 落盘 | session 级 | 总结和成果 | 落盘交付区 + 目标回扣 |

## 字段定义

### frontmatter

| 字段 | 说明 |
|---|---|
| `session` | 主 session UUID |
| `project` | 项目名 |
| `generated` | YYYY-MM-DD |
| `source` | runtime-landing / offline-llm |
| `messageCount` | 消息数 |
| `generator` | main / agent-<type> |
| `relatedSessions` | 可选,跨项目报告关联的其他 session UUID |

### session 级理解阶段(## Session 概述)

承载多任务报告的整体理解:
- **整体目标**:这个 session 要做什么(2-3 句)
- **任务全景**:覆盖 N 个任务,每个一句话标题(构成全景)
- **复述三要素**:需求拆解 + 理解(真目标+约束+假设)+ 结论(怎么做+疑问)
- **关键约束/默认假设**:对理解阶段不可逆问题的确认

### task 级(### Task N)

```
### Task N: <一句话标题,动词开头>
- **边界**: msg <startIdx> - <endIdx> (<count> 条)
- **compact断点**: msg <行号>   # 无则省略
- **摘要**: <做什么+怎么做,1-2句>
- **phases**:
  #### 阶段1: 规划   # 或执行/验证,按真实顺序;同名可重复
  - **区间**: msg <s>-<e> (<n> 条)
  - **工具调用**: Bash×3(运行迁移脚本), Edit×5(改parseTaskdoc)
  - **thinking**: <为什么这么想,思路路径>
  - **harness价值**: <做了什么+价值,含规范遵守>
  - **关键问题**: <问题> | 影响: <影响> | 解决: <如何解决/未解决>
  - **关键决策**: 选 <A> | 备选 <B,C> | 理由 <为什么选A>
  - **compliance**:
    - <协议名>: <怎么走的> → <结果>
  - **verification**:   # 仅验证阶段
    - method: <测试手段>
    - result: <效果/输出>
    - coverage: <覆盖/未覆盖+为什么可不测>
  - **flags**: inferred=T/F, hasCritic=T/F, hasReviewer=T/F, hasUserInterruption=T/F, hasCommit=T/F, hasPlanning=T/F, hasAutomemory=T/F, hasBasicMemory=T/F, skillUsed=<逗号分隔>, leadUuid=<uuid>
```

### phase 字段详解

| 字段 | 类型 | 说明 |
|---|---|---|
| `phase` | 规划/执行/验证(理解/落盘在 session 级) | task 内只有这三阶段 |
| `startIdx/endIdx` | number | JSONL 行号 |
| `messageCount` | number | |
| `toolCalls` | `[{name,count,note?}]` | 带 note(调用目的),v2 砍了 v4 加回 |
| `thinking` | string | 为什么这么想,区别于 harnessValue |
| `harnessValue` | string | 做了什么+价值,含规范遵守 |
| `keyIssues` | `[{issue,impact?,resolved?}][]` | 结构化,降级兼容纯字符串 |
| `keyDecisions` | `[{chosen,alternatives?,reason}][]` | 结构化,降级兼容纯字符串 |
| `compliance` | `[{protocol,how,outcome}][]` | 协议事件叙事(核心) |
| `verification` | `{method,result,coverage}?` | 仅验证阶段 |
| `flags` | 8布尔+skillUsed+leadUuid | 客观布尔 |

### compliance 协议枚举

复述三要素 / 范围扩大协议 / 三振规则 / 破损优先修复 / 手术刀式改动 / critic强制 / reviewer触发 / 决策阶梯 / 暂缓优于硬塞

每个:`{protocol, how(怎么走), outcome(结果:叫停/通过/退回重审/暂缓)}`

三振示例:
```
- protocol: 三振规则
- how: 第一次思路X失败(error A),第二次思路Y失败(error B),第三次停止打补丁退回重审
- outcome: 退回重审,改用思路Z通过
```

### session 级落盘阶段(## 落盘交付)

```
## 落盘交付
### 目标回扣
原计划目标: <Session概述阐明的目标>
实际交付: <交了什么>
偏差: <如有;无则"无偏差">

### 做了什么
### 改动文件
### 关键决策
### 验证结果
### 需注意
```

## 回环处理

- **task 内重新规划**(常见):phases[] 出现第二个"规划"phase,独立新项
- **跳回 session 级理解**(罕见):开第二个 session 级理解阶段(## Session 概述 之后允许 ## 重新理解 区块)。schema 留口子,模板标注"如执行中发现整体目标错了才用"

## 容错策略(parseTaskdoc)

- 每字段给默认值(空串/空数组/false),LLM 漏填不报错
- keyIssues/keyDecisions 兼容旧纯字符串格式(降级)
- toolCalls note 可选:`Bash×3` 和 `Bash×3(说明)` 都解析
- verification 仅验证阶段,其他阶段忽略
- compliance protocol 枚举固定,how/outcome 自由文本
- skillUsed 逗号分隔无空格,parseFlags 整行取值

## 看板详情面板渲染(v4)

右详情分区(全铺开,可折叠):
1. **报告头**:标题 + frontmatter(project/generated/session + relatedSessions 跳转)
2. **理解阶段(session 级)**:Session 概述 + 任务全景 + 复述三要素
3. **任务流列表**(每个 task 一块,可折叠):
   - 任务头:标题/边界/compact断点/摘要
   - phases 折叠容器(规划/执行/验证,按真实顺序):
     - 头:阶段标签 + flags badge + 工具调用 badge(note tooltip)
     - body:thinking / harnessValue / 关键问题(结构化) / 关键决策(结构化) / compliance 事件列表 / verification(验证阶段)
   - 跳转:leadUuid → 异步编排跳消息视图(C1 修复)
4. **落盘阶段(session 级)**:目标回扣 + 落盘交付区

## 模板更新清单

- `~/.claude/templates/landing-report.md`:改 v4 结构(理解/落盘 session 级 + task 内三阶段 + 全新字段)
- `~/.claude/CLAUDE.md`:落盘规则改"写项目内 docs/record/"(全局改,已确认)
- 现有 3 份 taskdoc(cchv/sitevision_6a6d/labpulse_50c1):按 v4 重生成(结构变了,不是补字段)
