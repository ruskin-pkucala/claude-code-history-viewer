# Task Board 设计文档

## 概述

任务看板是 Claude Code History Viewer 的分析视图，将长对话 session 拆分为可理解的任务卡片，每个卡片展示任务摘要、阶段流和 harness 使用情况。

## 核心设计思路

### 两条骨架

看板采用两层结构：

| 层 | 名称 | 职责 | 信号来源 |
|---|---|---|---|
| 骨架 B | 任务分割 | 切出 SessionTask[] | 用户消息(主) + 阶段声明(辅) |
| 骨架 A | 阶段折叠 | 切出 PhaseSegment[] | 阶段声明(主) + 工具密度推断(兜底) |

### 数据流

```
messages → extractTaskLabels → MessageTag[]
                                    ↓
                              extractTasks → SessionTask[]
                                    ↓
                         extractPhaseSegments → PhaseSegment[]
                                    ↓
                              TaskBoard UI 渲染
```

## 任务分割逻辑（骨架 B）

### 核心原则

**用户消息 = 需求入口**。每条真实用户输入代表一个意图，是任务边界的最可靠信号。

### 用户消息过滤

不是所有 user 类型消息都是"真实用户输入"。需要过滤：

| 消息类型 | 示例 | 处理 |
|---------|------|------|
| 纯文本输入 | "帮我修复这个 bug" | ✅ 保留为边界 |
| tool_result 回复 | (自动注入) | ❌ 过滤 |
| `<ide_opened_file>` | IDE 事件 | ❌ 过滤 text block |
| `<task-notification>` | 子代理完成通知 | ❌ 过滤 |
| `<command-name>` | /command 消息 | ❌ 过滤 |
| `<local-command-*>` | compact/continue 注入 | ❌ 过滤 |

**特殊处理**：`<ide_opened_file>` 消息是 array content，第一个 text block 是 IDE 事件，第二个可能是真实用户输入。只过滤 IDE 事件 block，保留真实输入。

### 边界信号分级

对每条 `isRealUserTurn` 消息，判断其信号强度：

| 信号 | 条件 | 处理 |
|------|------|------|
| **强(strong)** | 前一阶段是落盘/验证 → 前任务已结束 | 一定切新任务 |
| **强(strong)** | 时间间隔 >10min → 大概率新任务 | 一定切新任务 |
| **弱(weak)** | 短短语延续（"继续"/"ok"/"好" 等 ≤4 字） | 不切，归入当前任务 |
| **弱(weak)** | 前阶段是执行/规划，且 AI 下条回复仍是同阶段 | 补充，不切 |
| **中(medium)** | 默认 | 切新任务 |

### 合并规则

两条候选边界间隔 <2 条消息 → 合并（同一轮对话的连续输入）。

### Summary 提取

优先级：
1. 首条 `isRealUserTurn` 的 `userText`（已过滤 IDE 事件），截断 80 字
2. 首条 assistant 消息的文本
3. 兜底："(无用户输入)"

### 首任务 startIdx

首个任务从第一条 `isRealUserTurn` 消息位置开始（跳过 session 开头的 system 消息等）。

## 阶段折叠逻辑（骨架 A）

### 阶段声明规则

用户的 CLAUDE.md 规定五阶段方法论：`[理解]` → `[规划]` → `[执行]` → `[验证]` → `[落盘]`。

**关键**：阶段声明是稀疏锚点，只在阶段变化时声明。两次声明之间的所有消息都属于前一个阶段。这不是"覆盖率低"——是设计如此。

### 区间逻辑

```
[理解] msg1 msg2 [执行] msg3 msg4 msg5 [落盘] msg6
  ↳ 理解段: msg1-msg2
  ↳ 执行段: msg3-msg5
  ↳ 落盘段: msg6
```

- 连续相同 phase → 合并为同一段
- 无 phase 声明的消息 → 归入前一段的延续
- 首个消息无 phase → 前向查找第一个 phase

### 工具密度推断（兜底）

当任务区间无任何阶段声明时，用工具密度启发式推断伪阶段：

| 消息特征 | 推断阶段 |
|---------|---------|
| assistant 无 tool_use | 理解 |
| assistant 有 Bash/Read/Write/Edit | 执行 |
| 有 commit 信号 | 落盘 |

推断阶段标记 `inferred: true`，UI 用虚线圆点 + 斜体标签区分。

## Harness 信号

每个任务和阶段都聚合 harness 使用情况：

| 信号 | 提取方式 | 可靠度 |
|------|---------|--------|
| agent 调度 | Agent/Task tool_use 的 subagent_type | 强 |
| skill 调用 | Skill tool_use 的 input.skill | 强 |
| planning 文件 | Write/Edit 的 file_path 含 .planning/ | 强 |
| automemory 写入 | Write/Edit 的 file_path 含 /memory/ | 强 |
| Basic Memory | mcp__basic-memory 前缀的 tool_use | 强 |
| slash 命令 | user 文本 `<command-name>/xxx` | 中 |
| 决策点 | AskUserQuestion tool_use | 强 |
| commit | getCardSemantics 的 isCommit | 强 |

## 文件结构

```
src/components/TaskBoard/
├── types.ts                    # 数据模型 + 阶段提取正则
├── helpers/
│   ├── extractTaskLabels.ts    # Step1: 消息标签预处理
│   ├── extractTasks.ts         # Step2: 任务边界提取(骨架B)
│   ├── extractPhaseSegments.ts # Step3: 阶段流提取(骨架A)
│   └── *.test.ts               # 单元测试
├── TaskBoard.tsx               # 主组件
├── TaskCard.tsx                # 任务卡
├── PhaseStream.tsx             # 阶段流时间线
└── HarnessBadges.tsx           # harness 徽标
```

## 置信度

| 级别 | 条件 | UI 指示 |
|------|------|---------|
| high | 强信号边界（落盘/验证后新 user、>10min 间隔） | 无标记 |
| medium | 中信号边界（默认） | 琥珀色徽标 |
| low | 无边界信号（整个 session 只有一个任务） | 红色徽标 + 大消息数警告 |
