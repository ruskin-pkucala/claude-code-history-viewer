# taskdoc 覆盖度审计

> 创建:2026-07-12
> 来源:explorer 穷举式盘点(全局 ~/.claude + 项目级 .claude + 真实 taskdoc)
> 用途:README/使用手册引用,标识 v4/v4.1 覆盖度 + v5 计划

## 审计方法

穷举三大类信息源,逐项对照 v4/v4.1 模板字段,标注覆盖程度:
- **A 类**:全局 harness 配置(`~/.claude/` 的 plugin/hook/skill/command/agent/setting/rule/template)
- **B 类**:项目级 harness 配置(各项目 `.claude/`)
- **C 类**:真实 session 对话中的间接输出和结论(taskdoc 实际出现的信息类型)

覆盖程度:✅ 覆盖 / 🟡 部分覆盖(散在自由文本) / ❌ 未覆盖

## C 类:session 内过程信息(v4 覆盖好)

| 信息类型 | v4 字段 | 覆盖 |
|---|---|---|
| session UUID/项目/日期/来源/消息数 | frontmatter | ✅ |
| 跨 session 关联 | relatedSessions | ✅ |
| 整体目标/任务全景/复述三要素/关键约束 | Session 概述 4 子项 | ✅ |
| task 边界/compact 断点/摘要 | Task 级 | ✅ |
| 工具调用(带 note) | Phase.toolCalls | ✅ |
| thinking(决策前心智路径) | Phase.thinking | ✅ |
| harness 价值(做了什么+价值) | Phase.harnessValue | ✅ |
| 关键问题(issue/影响/解决) | Phase.keyIssues 结构化 | ✅ |
| 关键决策(选A/备选/理由) | Phase.keyDecisions 结构化 | ✅ |
| compliance(协议触发过程) | Phase.compliance | ✅ |
| verification(method/result/coverage) | Phase.verification | ✅ |
| flags(8布尔+skillUsed+leadUuid) | Phase.flags | ✅ |
| 元观察 | Session 元观察 | ✅ |
| 目标回扣/做了什么/改动文件/关键决策/验证结果/需注意 | 落盘交付 | ✅ |
| **session 统计(critic/agent/askUser 次数)** | **v4.1 解析器聚合** | ✅(v4.1 新增) |
| **改动文件按 commit 分组** | **v4.1 CommitGroup** | ✅(v4.1 新增) |
| **验证结果按类型分组** | **v4.1 verificationItems 归类** | ✅(v4.1 新增) |
| **需注意按类型分组** | **v4.1 noteItems 归类** | ✅(v4.1 新增) |

**C 类覆盖度**:v4 已覆盖 20 项,v4.1 新增 4 项(聚合/归类),部分覆盖 12 项(散在自由文本的统计数字,部分被 v4.1 sessionStats 摘出),未覆盖 3 项(时间跨度 duration/阶段声明次数 phaseDeclarationCount/隔夜恢复 sessionResumed——需 LLM 提供,留 v5)。

## A 类:全局 harness 环境元数据(v4 未覆盖,下轮 v5)

| 信息类型 | 来源 | v4 覆盖 | v5 计划 |
|---|---|---|---|
| 已装插件清单(11个) | plugins/installed_plugins.json | ❌ | 不记清单,记"本 session 触发的" |
| skill 使用(名字+次数) | flags.skillUsed | 🟡(只记名不记次数) | v5 扩展次数 |
| command 调用(/handoff 等) | 对话中 | ❌ | v5 加 commandCalls |
| agent spawn 统计 | harnessValue 散落 | 🟡 | **v4.1 sessionStats 已聚合**(agentsSpawned) |
| hooks 触发记录 | 运行时无持久化 | ❌ | v5 加 hookTriggers |
| settings 配置 | settings.json | ❌ | 不进 taskdoc(非 session 级) |
| rules 触发 | compliance 部分覆盖 | 🟡 | v5 不扩展(rules 自动注入) |
| 模板版本 | templates/ | ❌ | v5 加 templateVersion |

**A 类覆盖度**:v4 覆盖 0,部分 3,v4.1 新增 agent spawn 聚合,未覆盖 22。v5 计划:只记"本 session 实际触发的"(commandCalls/hookTriggers/skill 次数),不记"环境有什么"。

## B 类:项目级配置 + 跨持久化产物(v4 未覆盖,下轮 v5)

| 信息类型 | 来源 | v4 覆盖 | v5 计划 |
|---|---|---|---|
| 项目级 agent/command/hook | 各项目 .claude/ | ❌ | 不记清单,记触发 |
| automemory 写入 | flags.hasAutomemory 布尔 | 🟡(只布尔不记内容) | v5 加 automemoryEntries(文件名) |
| Basic Memory 写入 | flags.hasBasicMemory 布尔 | 🟡 | v5 加 basicMemoryNotes |
| critic-feedback 归档 | .planning/critic-feedback.md | ❌ | v5 加 criticFeedbackArchive 引用 |
| HANDOFF 文件 | HANDOFF-*.md | ❌ | v5 加 handoffFiles 引用 |
| planning-with-files 产物 | .planning/ | 🟡(skillUsed 提及) | v5 加 planningFiles 引用 |
| 已知断裂/待修复 | harness-design.md | ❌ | v5 需注意加 knownBreakage 类 |
| 项目 CLAUDE.md 覆盖 | 项目根 CLAUDE.md | ❌ | 不进 taskdoc |

**B 类覆盖度**:v4 覆盖 0,部分 5,未覆盖 25。v5 计划:跨持久化产物引用(落盘交付加 crossRefs:handoffFiles/automemoryEntries/basicMemoryNotes/criticFeedbackArchive/planningFiles),让 taskdoc 成为 session 的"索引中心"而非孤立文件。

## v4.1 新增覆盖

- **sessionStats**(解析器聚合):criticCount/reviewerCount/agentsSpawned/askUserCount/taskCount/phaseCount/toolCallTotal——从已有 flags/toolCalls 计算,数据单源
- **CommitGroup**(schema 变更):改动文件按 commit 分组
- **verificationItems**(解析器归类):验证结果按类型(tsc/lint/cargo/test/i18n/git commits/integration)分组
- **noteItems**(解析器归类):需注意按类型(assumption/tech-debt/handoff/version-control/automemory/known-breakage)分组

## v4.2 新增覆盖(展示层修复 + 交互)

- **相对时间排序**:后端 TaskdocMeta 加 generatedAt(解析 frontmatter `generated` 字段),前端左列表按生成时间倒序 + 显示相对时间(formatRelative,Intl.RelativeTimeFormat)。空值降级 fileName 兜底。
- **CommitGroup 未分组修复**(解析器):parseChangedFilesSection 遇非 commit 非文件列表行(如"未分组"标题)清空 currentGroup,未 commit 文件不再错误归到最后一个 commit,进独立未分组 group。
- **验证折叠状态标签**:VerificationItemsDisplay 折叠框标题带状态文字标签(all passed / has errors / info),全绿默认折叠可跳过,有错误默认展开红字提醒。状态从关键词判定(不做精确数字提取)。
- **0 值不显示**:phase 的 messageCount=0 或区间 0-0 时不显示(runtime-landing 区间写自然语言时解析为 0,诚实不误导而非显示"0 msgs")。
- **模板强制提醒**:区间字段必须 `msg X-Y (N 条)` 格式(不可写 `session 前段`);未 commit 文件必须放独立未分组区(不与 commit 行混)。

**v4.2 后覆盖度**:C 类展示层信息架构完善(相对时间导航 + 折叠状态标签降低扫读成本),CommitGroup 归类准确(未 commit 文件不再错归)。覆盖度数据本身无新增(仍 v4/v4.1 的字段),v4.2 是展示层 + 解析器 bug 修复。

## v5 计划(下轮,只记触发的)

**原则**:只记"本 session 实际触发的"harness 信号,不记"环境里有什么"(避免 taskdoc 膨胀)。

- flags 扩展:agentsSpawned(已 v4.1 聚合)/ askUserCount(已 v4.1)/ commandCalls `string[]` / hookTriggers `{hook, outcome}[]`
- 跨产物引用:落盘交付加 crossRefs(handoffFiles/automemoryEntries/basicMemoryNotes/criticFeedbackArchive/planningFiles)
- session 统计补全:duration/timeSpan/phaseDeclarationCount/inferredRatio(需 LLM 提供,v4.1 无法聚合)
- 环境断裂:需注意加 knownBreakage 类(v4.1 noteItems 已预留关键词)
- 模板版本:frontmatter 加 templateVersion

## 总结

| 类别 | v4 覆盖 | v4.1 新增 | v4.2 新增 | v5 计划 |
|---|---|---|---|---|
| C session 过程 | 20 ✅ + 12 🟡 | +4(聚合/归类) | +展示层(相对时间/折叠状态标签/0值不显示) | +3(需 LLM 提供的统计) |
| A harness 环境 | 0 ✅ + 3 🟡 | +1(agent 聚合) | — | +4(commandCalls/hookTriggers/skill次数/templateVersion) |
| B 跨产物引用 | 0 ✅ + 5 🟡 | 0 | — | +5(crossRefs 各类) |

**v4.2 后覆盖度**:C 类 session 过程信息展示层完善(相对时间导航 + 折叠状态标签降低扫读成本 + CommitGroup 归类准确),A/B 类仍有缺口留 v5。设计哲学"不怕冗余怕丢失"在 session 内过程信息上已实现,harness 环境元数据和跨产物引用是 v5 方向。
