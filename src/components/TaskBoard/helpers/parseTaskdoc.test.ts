/**
 * parseTaskdoc v4 单元测试
 *
 * 测试策略:
 * 1. v4 完整样本(含全字段:overview 结构化 / toolCalls note / keyIssues+keyDecisions 结构化 / compliance / verification / flags 10 字段 / metaObservation / relatedSessions / 落盘交付)
 * 2. v2 兼容测试(旧格式降级:flat overview / 纯字符串 keyIssues+keyDecisions / 无 compliance / 无 verification / 无落盘区)
 * 3. 容错测试(空输入 / 缺字段 / 格式漂移)
 * 4. 回环范式(同名阶段重复)
 */

import { describe, it, expect } from 'vitest';
import { parseTaskdoc } from './parseTaskdoc';
import type { Taskdoc } from './parseTaskdoc';

// v4 完整样本:含所有字段
const SAMPLE_V4 = `---
session: 5ed9044c-3908-4ff6-886e-41baf92d2a56
project: claude-code-history-viewer
generated: 2026-07-12
source: offline-llm
messageCount: 524
generator: main
relatedSessions: [abc123, def456]
---

# Session 任务线

## Session 概述
- **整体目标**: 重构 parseTaskdoc 从 v2 升级到 v4,支持分块解析和结构化字段。
- **任务全景**: 覆盖 2 个 task:解析器重构 + 测试覆盖,含 compliance/verification/落盘交付全字段验证。
- **复述三要素**: 需求拆解:v2→v4 升级 | 理解:信息保真优先,容错降级 | 结论:分块解析模式,保留 v2 兼容
- **关键约束/假设**: 不动其他文件,沿用现有风格,不引入新依赖

## 任务列表

### Task 1: 实现 v4 解析器
- **边界**: msg 6 - 1095 (1090 条)
- **compact断点**: msg 262, msg 264
- **摘要**: 从逐行 fieldValue 升级为分块解析,加 compliance/verification/结构化字段。
- **phases**:

  #### 阶段1: 规划
  - **区间**: msg 6-136 (131 条)
  - **工具调用**: Bash×3(运行迁移脚本), Edit×5(改parseTaskdoc), Read×8(对比两边差异)
  - **thinking**: 分块解析比逐行更可靠,多行块(compliance/verification)不会被静默丢数据。
  - **harness价值**: critic 审查 REVISE,指出逐行模式对多行结构化字段不足。采纳分块解析。
  - **关键问题**: 逐行模式对 compliance 多行块会静默丢数据 | 影响: 违背"不怕丢"原则 | 解决: 改用分块解析
  - **关键决策**: 选 分块解析 | 备选 逐行+正则,保留v2 | 理由 分块更可靠,多行块不丢数据
  - **compliance**:
    - 复述三要素: msg 15 动手前复述确认三件事 → 通过
    - critic强制: critic 指出逐行模式不足 → 采纳改分块
    - 手术刀式改动: 只改 parseTaskdoc.ts + test → 通过
  - **flags**:
    - inferred=F, hasCritic=T, hasReviewer=F, hasUserInterruption=F, hasCommit=T, hasPlanning=T, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=skill-creator,adversarial-reflection, leadUuid=769490f3-f033-4c58-93ea-8a8080b4209f

  #### 阶段2: 执行
  - **区间**: msg 137-228 (92 条)
  - **工具调用**: Edit×10(写解析器), Bash×2(跑tsc+vitest)
  - **thinking**: 按字段类型分流:单行用 fieldValue,多行块用块解析器,| 分隔用 split。
  - **harness价值**: 实现 overview 结构化 / toolCalls note / keyIssues+keyDecisions 结构化 / compliance 块 / verification 块 / flags 10字段 / landing 区。
  - **关键问题**: flags 两行格式需多行扫描 | 影响: 单行取值会漏 skillUsed | 解决: 对整个 phaseBody 多行扫描
  - **关键决策**: 选 多行扫描flags | 备选 正则全局匹配 | 理由 更直观,降级兼容
  - **compliance**:
    - 范围扩大协议: 只改 parseTaskdoc.ts+test,未碰其他文件 → 通过
    - 破损优先修复: 发现 v2 测试需同步改,先改再继续 → 通过
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=T, hasPlanning=F, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=a1d5ca58-47a4-4f7d-a03d-a2052ee7e2aa

  #### 阶段3: 验证
  - **区间**: msg 229-261 (33 条)
  - **工具调用**: Bash×2(tsc+vitest)
  - **harness价值**: tsc 无类型错误,vitest 全绿,lint 无错误。
  - **verification**:
    - method: tsc --build + vitest run + lint
    - result: 全绿,0 errors,0 warnings
    - coverage: 覆盖 v4 全字段 + v2 兼容降级 + 容错
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=F, hasPlanning=F, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=0c6ec424-e811-48ac-ae62-44b31e0f2d35

### Task 2: 补测试覆盖
- **边界**: msg 1096 - 1240 (145 条)
- **摘要**: v4 全字段断言 + v2 兼容降级测试。
- **phases**:

  #### 阶段1: 规划
  - **区间**: msg 1096-1118 (23 条)
  - **工具调用**: Read×2(读模板和样本)
  - **thinking**: 测试要同时覆盖 v4 全字段和 v2 降级,确保兼容不断。
  - **harness价值**: 规划测试样本:v4 完整 + v2 简化 + 容错边界。
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=F, hasPlanning=T, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=9e5f4aaf-4ddc-42ae-865e-2d0dcbe75550

## Session 元观察
这个 session 是 parseTaskdoc 从 v2 到 v4 的核心升级。分块解析模式解决了逐行模式对多行结构化字段会静默丢数据的问题。flags 两行格式需要多行扫描处理。

## 落盘交付

### 目标回扣
原计划目标: 重构 parseTaskdoc 从 v2 升级到 v4
实际交付: 分块解析 + 结构化字段 + v2 兼容降级
偏差: 无偏差

### 做了什么
重构 parseTaskdoc.ts 为分块解析模式,加 compliance/verification/landing/metaObservation/relatedSessions/flags 10字段,测试同步更新。

### 改动文件
- \`src/components/TaskBoard/helpers/parseTaskdoc.ts\` — 重构为 v4 分块解析
- \`src/components/TaskBoard/helpers/parseTaskdoc.test.ts\` — v4 全字段 + v2 兼容测试

### 关键决策
1. 选分块解析而非逐行——多行块不丢数据
2. flags 多行扫描——支持两行格式
3. 保留五值 Phase——兼容 v2 历史

### 验证结果
- tsc --build: 0 errors
- vitest run: 全绿
- lint: 0 errors

### 需注意
- v2 历史 taskdoc 的 overview 降级为 flat 文本(overallGoal=整段)
- compliance/verification 块缺失时为空数组/undefined,不报错
`;

// v2 兼容样本:旧格式(flat overview / 纯字符串 keyIssues+keyDecisions / 无 compliance / 无 verification / 无落盘区)
const SAMPLE_V2 = `---
session: 6a6d001a-686d-478e-a6a2-ea22225e16d2
project: SiteVision
generated: 2026-07-11
source: offline-llm
messageCount: 2248
generator: main
---

# Session 任务线

## Session 概述
这是 SiteVision 项目 harness 工作流规范的一次深度迭代 session,核心议题是设计并校准对抗式审查机制。

## 任务列表

### Task 1: 设计 critic agent
- **边界**: msg 7 - 287 (281 条)
- **摘要**: 创建 critic agent,补强 reviewer,在 CLAUDE.md 新增自我证伪轴。
- **phases**:

  #### 阶段1: 理解
  - **区间**: msg 7-56 (50 条)
  - **工具调用**: Read×6, Agent×2, AskUserQuestion×3
  - **harness价值**: researcher agent 注册失败,正确退化到 general-purpose。
  - **关键决策**: 用户拍板用独立 provider 而非转换脚本。
  - **flags**: inferred=T, hasCritic=F, hasUserInterruption=F, leadUuid=a1b2c3d4

  #### 阶段2: 规划
  - **区间**: msg 57-112 (56 条)
  - **工具调用**: Agent×1, Bash×4
  - **harness价值**: critic 审查 REVISE。
  - **关键问题**: critic 抓到 uuid 成对共享会丢消息。
  - **关键决策**: scan 时拆 90 个小文件。
  - **flags**: inferred=T, hasCritic=T, hasUserInterruption=F, leadUuid=e5f6g7h8
`;

describe('parseTaskdoc v4', () => {
  // --- 空输入 ---

  it('空输入返回 null', () => {
    expect(parseTaskdoc('')).toBeNull();
    expect(parseTaskdoc('   ')).toBeNull();
  });

  // --- frontmatter ---

  it('解析 frontmatter 全字段', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    expect(r.meta.session).toBe('5ed9044c-3908-4ff6-886e-41baf92d2a56');
    expect(r.meta.project).toBe('claude-code-history-viewer');
    expect(r.meta.generated).toBe('2026-07-12');
    expect(r.meta.source).toBe('offline-llm');
    expect(r.meta.messageCount).toBe(524);
    expect(r.meta.generator).toBe('main');
  });

  it('解析 relatedSessions 数组', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    expect(r.meta.relatedSessions).toEqual(['abc123', 'def456']);
  });

  it('无 relatedSessions 时为 undefined', () => {
    const r = parseTaskdoc(SAMPLE_V2)!;
    expect(r.meta.relatedSessions).toBeUndefined();
  });

  // --- overview 结构化 ---

  it('解析 overview 为结构化对象(4 字段)', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    expect(r.overview.overallGoal).toContain('重构 parseTaskdoc');
    expect(r.overview.taskLandscape).toContain('2 个 task');
    expect(r.overview.restatement).toContain('需求拆解');
    expect(r.overview.constraints).toContain('不引入新依赖');
  });

  it('v2 兼容:flat overview 降级', () => {
    const r = parseTaskdoc(SAMPLE_V2)!;
    // 旧格式无 **整体目标** 等子项 → 降级为 overallGoal=整段文本
    expect(r.overview.overallGoal).toContain('SiteVision 项目');
    expect(r.overview.taskLandscape).toBe('');
    expect(r.overview.restatement).toBe('');
    expect(r.overview.constraints).toBe('');
  });

  // --- task 切分 ---

  it('切出正确数量的 task', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    expect(r.tasks).toHaveLength(2);
    expect(r.tasks[0].title).toBe('实现 v4 解析器');
    expect(r.tasks[1].title).toBe('补测试覆盖');
  });

  it('解析 task 级边界', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    expect(r.tasks[0].startIdx).toBe(6);
    expect(r.tasks[0].endIdx).toBe(1095);
    expect(r.tasks[0].messageCount).toBe(1090);
  });

  it('解析 compact 断点', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    expect(r.tasks[0].compactBreaks).toEqual([262, 264]);
    // 无 compact 断点的 task
    expect(r.tasks[1].compactBreaks).toEqual([]);
  });

  it('解析 task 摘要', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    expect(r.tasks[0].summary).toContain('分块解析');
  });

  // --- phase ---

  it('解析 phase 数量', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    expect(r.tasks[0].phases).toHaveLength(3);
    expect(r.tasks[0].phases[0].phase).toBe('规划');
    expect(r.tasks[0].phases[1].phase).toBe('执行');
    expect(r.tasks[0].phases[2].phase).toBe('验证');
  });

  it('解析 phase 区间', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    const p0 = r.tasks[0].phases[0]!;
    expect(p0.startIdx).toBe(6);
    expect(p0.endIdx).toBe(136);
    expect(p0.messageCount).toBe(131);
  });

  // --- toolCalls 带 note ---

  it('解析 toolCalls 带 note', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    const p0 = r.tasks[0].phases[0]!;
    const bash = p0.toolCalls.find((t) => t.name === 'Bash')!;
    expect(bash.count).toBe(3);
    expect(bash.note).toBe('运行迁移脚本');
    const edit = p0.toolCalls.find((t) => t.name === 'Edit')!;
    expect(edit.note).toBe('改parseTaskdoc');
  });

  it('toolCalls 无 note 时 note 为 undefined', () => {
    const r = parseTaskdoc(SAMPLE_V2)!;
    const p0 = r.tasks[0].phases[0]!;
    const read = p0.toolCalls.find((t) => t.name === 'Read')!;
    expect(read.count).toBe(6);
    expect(read.note).toBeUndefined();
  });

  it('toolCalls 嵌套 × 不递归(整串作 note)', () => {
    const md = `---
session: abc
project: test
generated: 2026-07-12
source: offline-llm
messageCount: 10
generator: main
---

# Session 任务线

## Session 概述
测试。

## 任务列表

### Task 1: 嵌套测试
- **边界**: msg 0 - 10 (11 条)
- **摘要**: 测试。
- **phases**:

  #### 阶段1: 执行
  - **区间**: msg 0-10 (11 条)
  - **工具调用**: Agent×2(researcher→general-purpose×1)
  - **harness价值**: 无。
  - **flags**: inferred=F, hasCritic=F, hasUserInterruption=F, leadUuid=
`;
    const r = parseTaskdoc(md)!;
    const p = r.tasks[0].phases[0]!;
    const agent = p.toolCalls.find((t) => t.name === 'Agent')!;
    expect(agent.count).toBe(2);
    // note 含嵌套 × 但不递归解析
    expect(agent.note).toBe('researcher→general-purpose×1');
  });

  // --- thinking 字段 ---

  it('解析 thinking 字段', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    const p0 = r.tasks[0].phases[0]!;
    expect(p0.thinking).toContain('分块解析比逐行更可靠');
  });

  // --- harness 价值 ---

  it('解析 harness 价值', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    const p0 = r.tasks[0].phases[0]!;
    expect(p0.harnessValue).toContain('critic');
    expect(p0.harnessValue).toContain('REVISE');
  });

  // --- keyIssues 结构化 ---

  it('解析 keyIssues 结构化(issue/impact/resolved)', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    const p0 = r.tasks[0].phases[0]!;
    expect(p0.keyIssues).toHaveLength(1);
    const ki = p0.keyIssues[0]!;
    expect(ki.issue).toContain('逐行模式对 compliance 多行块会静默丢数据');
    expect(ki.impact).toBe('违背"不怕丢"原则');
    expect(ki.resolved).toBe('改用分块解析');
  });

  it('v2 兼容:纯字符串 keyIssues 降级', () => {
    const r = parseTaskdoc(SAMPLE_V2)!;
    const p1 = r.tasks[0].phases[1]!;
    expect(p1.keyIssues).toHaveLength(1);
    expect(p1.keyIssues[0]!.issue).toContain('uuid 成对共享会丢消息');
    expect(p1.keyIssues[0]!.impact).toBeUndefined();
    expect(p1.keyIssues[0]!.resolved).toBeUndefined();
  });

  // --- keyDecisions 结构化 ---

  it('解析 keyDecisions 结构化(chosen/alternatives/reason)', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    const p0 = r.tasks[0].phases[0]!;
    expect(p0.keyDecisions).toHaveLength(1);
    const kd = p0.keyDecisions[0]!;
    expect(kd.chosen).toBe('分块解析');
    expect(kd.alternatives).toBe('逐行+正则,保留v2');
    expect(kd.reason).toBe('分块更可靠,多行块不丢数据');
  });

  it('v2 兼容:纯字符串 keyDecisions 降级', () => {
    const r = parseTaskdoc(SAMPLE_V2)!;
    const p0 = r.tasks[0].phases[0]!;
    expect(p0.keyDecisions).toHaveLength(1);
    expect(p0.keyDecisions[0]!.chosen).toContain('独立 provider');
    expect(p0.keyDecisions[0]!.alternatives).toBeUndefined();
    expect(p0.keyDecisions[0]!.reason).toBeUndefined();
  });

  // --- compliance 多行块 ---

  it('解析 compliance 多行块(protocol/how/outcome)', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    const p0 = r.tasks[0].phases[0]!;
    expect(p0.compliance).toHaveLength(3);
    const c0 = p0.compliance[0]!;
    expect(c0.protocol).toBe('复述三要素');
    expect(c0.how).toContain('msg 15 动手前复述');
    expect(c0.outcome).toBe('通过');
    const c1 = p0.compliance[1]!;
    expect(c1.protocol).toBe('critic强制');
    expect(c1.outcome).toBe('采纳改分块');
  });

  it('无 compliance 时为空数组', () => {
    const r = parseTaskdoc(SAMPLE_V2)!;
    const p0 = r.tasks[0].phases[0]!;
    expect(p0.compliance).toEqual([]);
  });

  // --- verification 多行块 ---

  it('解析 verification 多行块(method/result/coverage)', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    const p2 = r.tasks[0].phases[2]!; // 验证阶段
    expect(p2.verification).toBeDefined();
    expect(p2.verification!.method).toBe('tsc --build + vitest run + lint');
    expect(p2.verification!.result).toBe('全绿,0 errors,0 warnings');
    expect(p2.verification!.coverage).toContain('v4 全字段');
  });

  it('非验证阶段无 verification', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    const p0 = r.tasks[0].phases[0]!; // 规划阶段
    expect(p0.verification).toBeUndefined();
  });

  // --- flags 10 字段 ---

  it('解析 flags 全 10 字段(含 skillUsed 数组)', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    const p0 = r.tasks[0].phases[0]!;
    expect(p0.flags.inferred).toBe(false);
    expect(p0.flags.hasCritic).toBe(true);
    expect(p0.flags.hasReviewer).toBe(false);
    expect(p0.flags.hasUserInterruption).toBe(false);
    expect(p0.flags.hasCommit).toBe(true);
    expect(p0.flags.hasPlanning).toBe(true);
    expect(p0.flags.hasAutomemory).toBe(false);
    expect(p0.flags.hasBasicMemory).toBe(false);
    expect(p0.flags.skillUsed).toEqual(['skill-creator', 'adversarial-reflection']);
    expect(p0.flags.leadUuid).toBe('769490f3-f033-4c58-93ea-8a8080b4209f');
  });

  it('flags 两行格式正确解析', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    const p0 = r.tasks[0].phases[0]!;
    // skillUsed 在第二行,leadUuid 也在第二行
    expect(p0.flags.skillUsed).toHaveLength(2);
    expect(p0.flags.leadUuid).not.toBe('');
  });

  it('flags 单行格式兼容(v2)', () => {
    const r = parseTaskdoc(SAMPLE_V2)!;
    const p0 = r.tasks[0].phases[0]!;
    expect(p0.flags.inferred).toBe(true);
    expect(p0.flags.hasCritic).toBe(false);
    expect(p0.flags.hasUserInterruption).toBe(false);
    expect(p0.flags.leadUuid).toBe('a1b2c3d4');
    // v2 单行格式无 skillUsed → 空数组
    expect(p0.flags.skillUsed).toEqual([]);
    // v2 无 hasReviewer/hasCommit 等 → 默认 false
    expect(p0.flags.hasReviewer).toBe(false);
    expect(p0.flags.hasCommit).toBe(false);
  });

  it('flags 空 skillUsed 解析为空数组', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    const p1 = r.tasks[0].phases[1]!; // 执行阶段,skillUsed 为空
    expect(p1.flags.skillUsed).toEqual([]);
  });

  // --- metaObservation ---

  it('解析 metaObservation', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    expect(r.metaObservation).toBeDefined();
    expect(r.metaObservation!).toContain('分块解析模式');
    expect(r.metaObservation!).toContain('flags 两行格式');
  });

  it('无 metaObservation 时为 undefined', () => {
    const r = parseTaskdoc(SAMPLE_V2)!;
    expect(r.metaObservation).toBeUndefined();
  });

  // --- 落盘交付区 ---

  it('解析落盘交付区全字段', () => {
    const r = parseTaskdoc(SAMPLE_V4)!;
    expect(r.landing).toBeDefined();
    const l = r.landing!;
    // 目标回扣
    expect(l.goalRecap.planned).toBe('重构 parseTaskdoc 从 v2 升级到 v4');
    expect(l.goalRecap.actual).toContain('分块解析');
    expect(l.goalRecap.deviation).toBe('无偏差');
    // 做了什么
    expect(l.doneWhat).toContain('重构 parseTaskdoc.ts');
    // 改动文件(v4.1: CommitGroup[],平铺格式降级为单 group)
    expect(l.changedFiles).toHaveLength(1);
    expect(l.changedFiles[0]!.commit).toBe('');  // 降级:无 commit 行
    expect(l.changedFiles[0]!.files).toHaveLength(2);
    expect(l.changedFiles[0]!.files[0]!.path).toBe('src/components/TaskBoard/helpers/parseTaskdoc.ts');
    expect(l.changedFiles[0]!.files[0]!.note).toContain('重构为 v4 分块解析');
    expect(l.changedFiles[0]!.files[1]!.path).toContain('parseTaskdoc.test.ts');
    // 关键决策
    expect(l.keyDecisions.length).toBeGreaterThanOrEqual(3);
    expect(l.keyDecisions[0]).toContain('分块解析');
    // 验证结果
    expect(l.verificationResult).toContain('tsc --build: 0 errors');
    expect(l.verificationResult).toContain('vitest run: 全绿');
    // 需注意
    expect(l.notes).toContain('v2 历史 taskdoc');

    // --- v4.1 计算属性 ---
    // sessionStats 聚合(从 flags/toolCalls)
    expect(r.sessionStats).toBeDefined();
    expect(r.sessionStats.taskCount).toBe(r.tasks.length);
    expect(r.sessionStats.phaseCount).toBe(r.tasks.reduce((s, t) => s + t.phases.length, 0));
    expect(r.sessionStats.criticCount).toBeGreaterThanOrEqual(0);
    // verificationItems 关键词归类(tsc/vitest/lint 三行 → tsc/test/lint 三类)
    expect(r.verificationItems).toBeDefined();
    const vCats = r.verificationItems!.map((v) => v.category);
    expect(vCats).toContain('tsc');
    expect(vCats).toContain('lint');
    expect(vCats).toContain('test');  // vitest 含 "test"
    const tscItem = r.verificationItems!.find((v) => v.category === 'tsc');
    expect(tscItem!.items.some((it) => it.includes('tsc --build'))).toBe(true);
    // noteItems 关键词归类(无匹配关键词 → other)
    expect(r.noteItems).toBeDefined();
    expect(r.noteItems!.length).toBeGreaterThan(0);
  });

  it('无落盘交付区时为 undefined', () => {
    const r = parseTaskdoc(SAMPLE_V2)!;
    expect(r.landing).toBeUndefined();
  });

  it('v4.1: CommitGroup 新格式按 commit 分组', () => {
    const md = `---
session: ccc-1111-2222-3333-444455556666
project: TestProject
generated: 2026-07-12
source: offline-llm
messageCount: 10
generator: main
---

# Session 任务线

## Session 概述
- **整体目标**: 测试 commit 分组

## 任务列表

### Task 1: 测试
- **边界**: msg 1 - 10 (10 条)
- **摘要**: 测 commit 分组
- **phases**:
  #### 阶段1: 执行
  - **区间**: msg 1-10 (10 条)
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=T, hasPlanning=F, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=abc

## 落盘交付
### 目标回扣
原计划目标: 测 commit
实际交付: 测完
偏差: 无

### 改动文件
- commit 63832d3: parseTaskdoc v4 分块解析
  - \`src/parseTaskdoc.ts\` — v4 分块解析
  - \`src/parseTaskdoc.test.ts\` — 38 测试
- commit ec8ae33: taskdoc 重生成
  - \`docs/record/cchv.taskdoc.md\` — v4 重生成

### 验证结果
- tsc: 0 errors
- commits: 63832d3, ec8ae33

### 需注意
- 假设: 用户未要求 X
- 技术债: toast 硬编码
`;
    const r = parseTaskdoc(md)!;
    const l = r.landing!;
    // CommitGroup 新格式:2 个 commit group
    expect(l.changedFiles).toHaveLength(2);
    expect(l.changedFiles[0]!.commit).toBe('63832d3');
    expect(l.changedFiles[0]!.message).toContain('parseTaskdoc');
    expect(l.changedFiles[0]!.files).toHaveLength(2);
    expect(l.changedFiles[0]!.files[0]!.path).toBe('src/parseTaskdoc.ts');
    expect(l.changedFiles[1]!.commit).toBe('ec8ae33');
    expect(l.changedFiles[1]!.files).toHaveLength(1);
    // verificationItems 归类:tsc + git commits
    const vCats = r.verificationItems!.map((v) => v.category);
    expect(vCats).toContain('tsc');
    expect(vCats).toContain('git commits');
    // noteItems 归类:assumption + tech-debt
    const nCats = r.noteItems!.map((n) => n.category);
    expect(nCats).toContain('assumption');
    expect(nCats).toContain('tech-debt');
    // sessionStats: hasCommit=T 的 phase 计入(toolCallTotal=0,criticCount=0)
    expect(r.sessionStats.taskCount).toBe(1);
    expect(r.sessionStats.phaseCount).toBe(1);
  });

  it('v4.2: 未分组标题行清空 currentGroup,未 commit 文件不归到最后 commit(critic Critical-1)', () => {
    const md = `---
session: ddd-1111-2222-3333-444455556666
project: TestProject
generated: 2026-07-12
source: runtime-landing
messageCount: 10
generator: main
---

# Session 任务线

## Session 概述
- **整体目标**: 测未分组文件不归错 commit

## 任务列表

### Task 1: 测试
- **边界**: msg 1 - 10 (10 条)
- **摘要**: 测未分组
- **phases**:
  #### 阶段1: 执行
  - **区间**: msg 1-10 (10 条)
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=T, hasPlanning=F, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=abc

## 落盘交付
### 目标回扣
原计划目标: 测未分组
实际交付: 测完
偏差: 无

### 改动文件
- commit 63832d3: parseTaskdoc v4 分块解析
  - \`src/parseTaskdoc.ts\` — v4 分块解析
- 未分组(未 commit 的文档/配置):
  - \`~/.claude/templates/landing-report.md\` — 模板更新
  - \`.planning/plan.md\` — 计划文档

### 验证结果
- tsc: 0 errors

### 需注意
- 假设: 用户未要求 X
`;
    const r = parseTaskdoc(md)!;
    const l = r.landing!;
    // 2 个 group:1 个 commit group + 1 个未分组(commit="")
    expect(l.changedFiles).toHaveLength(2);
    expect(l.changedFiles[0]!.commit).toBe('63832d3');
    expect(l.changedFiles[0]!.files).toHaveLength(1);
    expect(l.changedFiles[0]!.files[0]!.path).toBe('src/parseTaskdoc.ts');
    // 第 2 个 group 是未分组(commit 空),含 2 个未 commit 文件——不归到 63832d3
    expect(l.changedFiles[1]!.commit).toBe('');
    expect(l.changedFiles[1]!.files).toHaveLength(2);
    expect(l.changedFiles[1]!.files[0]!.path).toBe('~/.claude/templates/landing-report.md');
    expect(l.changedFiles[1]!.files[1]!.path).toBe('.planning/plan.md');
  });

  // --- 容错 ---

  it('容错:缺 frontmatter 仍解析 body', () => {
    const noFm = `# Session 任务线

## Session 概述
无 frontmatter 的样本。

## 任务列表

### Task 1: 测试任务
- **边界**: msg 0 - 10 (11 条)
- **摘要**: 测试。
- **phases**:

  #### 阶段1: 理解
  - **区间**: msg 0-5 (6 条)
  - **工具调用**: Read×2
  - **harness价值**: 无显著
  - **flags**: inferred=T, hasCritic=F, hasUserInterruption=F, leadUuid=
`;
    const r = parseTaskdoc(noFm)!;
    expect(r.meta.session).toBe('');
    expect(r.tasks).toHaveLength(1);
    expect(r.tasks[0].phases[0]!.flags.inferred).toBe(true);
    expect(r.tasks[0].phases[0]!.flags.leadUuid).toBe('');
  });

  it('容错:工具调用格式漂移尽量提取', () => {
    const drift = `---
session: abc
project: test
generated: 2026-07-12
source: offline-llm
messageCount: 10
generator: main
---

# Session 任务线

## Session 概述
漂移测试。

## 任务列表

### Task 1: 漂移测试
- **边界**: msg 0 - 10 (11 条)
- **摘要**: 测试。
- **phases**:

  #### 阶段1: 执行
  - **区间**: msg 0-10 (11 条)
  - **工具调用**: Bash x 3, Edit x 5
  - **harness价值**: 无显著
  - **flags**: inferred=F, hasCritic=F, hasUserInterruption=F, leadUuid=
`;
    const r = parseTaskdoc(drift)!;
    const p = r.tasks[0].phases[0]!;
    // "x" 也应被识别为计数分隔符
    expect(p.toolCalls).toContainEqual({ name: 'Bash', count: 3 });
    expect(p.toolCalls).toContainEqual({ name: 'Edit', count: 5 });
  });

  it('容错:无任何 task 只有概述不返回 null', () => {
    const onlyOverview = `---
session: abc
project: test
generated: 2026-07-12
source: offline-llm
messageCount: 10
generator: main
---

# Session 任务线

## Session 概述
只有概述没任务。
`;
    const r = parseTaskdoc(onlyOverview)!;
    expect(r.overview.overallGoal).toContain('只有概述没任务');
    expect(r.tasks).toEqual([]);
  });

  // --- 回环范式 ---

  it('回环范式:同名阶段重复', () => {
    const loopback = `---
session: abc
project: test
generated: 2026-07-12
source: offline-llm
messageCount: 20
generator: main
---

# Session 任务线

## Session 概述
回环测试。

## 任务列表

### Task 1: 回环任务
- **边界**: msg 0 - 20 (21 条)
- **摘要**: 执行中跳回理解。
- **phases**:

  #### 阶段1: 理解
  - **区间**: msg 0-3 (4 条)
  - **工具调用**: Read×1
  - **harness价值**: 初次理解。
  - **flags**: inferred=F, hasCritic=F, hasUserInterruption=F, leadUuid=uuid-1

  #### 阶段2: 执行
  - **区间**: msg 4-10 (7 条)
  - **工具调用**: Edit×3
  - **harness价值**: 执行实现。
  - **flags**: inferred=F, hasCritic=F, hasUserInterruption=T, leadUuid=uuid-2

  #### 阶段3: 理解
  - **区间**: msg 11-14 (4 条)
  - **工具调用**: Read×2
  - **harness价值**: 用户指出方向错,重新理解。
  - **flags**: inferred=F, hasCritic=F, hasUserInterruption=T, leadUuid=uuid-3

  #### 阶段4: 执行
  - **区间**: msg 15-20 (6 条)
  - **工具调用**: Edit×4
  - **harness价值**: 重新执行。
  - **flags**: inferred=F, hasCritic=F, hasUserInterruption=F, leadUuid=uuid-4
`;
    const r = parseTaskdoc(loopback)!;
    expect(r.tasks[0].phases).toHaveLength(4);
    expect(r.tasks[0].phases[0].phase).toBe('理解');
    expect(r.tasks[0].phases[1].phase).toBe('执行');
    expect(r.tasks[0].phases[2].phase).toBe('理解');
    expect(r.tasks[0].phases[3].phase).toBe('执行');
    // 验证 leadUuid 各自独立
    expect(r.tasks[0].phases[0].flags.leadUuid).toBe('uuid-1');
    expect(r.tasks[0].phases[2].flags.leadUuid).toBe('uuid-3');
  });

  // --- 整体结构断言 ---

  it('v4 完整样本类型正确', () => {
    const r: Taskdoc | null = parseTaskdoc(SAMPLE_V4);
    expect(r).not.toBeNull();
    expect(r!.tasks.length).toBe(2);
    expect(r!.tasks[0].phases.length).toBe(3);
    // 每个 phase 都有 flags 对象
    for (const phase of r!.tasks[0].phases) {
      expect(phase.flags).toBeDefined();
      expect(Array.isArray(phase.flags.skillUsed)).toBe(true);
    }
  });
});

  it('v4.2.1: phase 名带括号说明仍能解析(如 `理解(读报告+调研现状)` → 理解)', () => {
    const md = `---
session: eee-1111-2222-3333-444455556666
project: TestProject
generated: 2026-07-12
source: offline-llm
messageCount: 10
generator: agent
---

# Session 任务线

## Session 概述
- **整体目标**: 测 phase 名带括号

## 任务列表

### Task 1: 测试
- **边界**: msg 1 - 10 (10 条)
- **摘要**: 测括号
- **phases**:
  #### 阶段1: 理解(读报告+调研现状)
  - **区间**: msg 1-5 (5 条)
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=F, hasPlanning=F, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=abc
  #### 阶段2: 执行(后端实现)
  - **区间**: msg 6-10 (5 条)
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=F, hasPlanning=F, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=def

## 落盘交付
### 目标回扣
原计划目标: 测括号
实际交付: 测完
偏差: 无

### 验证结果
- tsc: 0 errors

### 需注意
- 假设: 测试用
`;
    const r = parseTaskdoc(md)!;
    expect(r.tasks[0]!.phases).toHaveLength(2);
    expect(r.tasks[0]!.phases[0]!.phase).toBe('理解');
    expect(r.tasks[0]!.phases[1]!.phase).toBe('执行');
    expect(r.sessionStats.phaseCount).toBe(2);
  });

  it('v4.2.1: 合并阶段名 `执行+验证` 解析为执行(第一个匹配)', () => {
    const md = `---
session: fff-1111-2222-3333-444455556666
project: TestProject
generated: 2026-07-12
source: offline-llm
messageCount: 10
generator: agent
---

# Session 任务线

## Session 概述
- **整体目标**: 测合并阶段

## 任务列表

### Task 1: 测试
- **边界**: msg 1 - 10 (10 条)
- **摘要**: 测合并
- **phases**:
  #### 阶段1: 执行+验证
  - **区间**: msg 1-10 (10 条)
  - **flags**:
    - inferred=F, hasCritic=F, hasReviewer=F, hasUserInterruption=F, hasCommit=F, hasPlanning=F, hasAutomemory=F, hasBasicMemory=F
    - skillUsed=, leadUuid=abc

## 落盘交付
### 目标回扣
原计划目标: 测合并
实际交付: 测完
偏差: 无

### 验证结果
- tsc: 0 errors

### 需注意
- 假设: 测试用
`;
    const r = parseTaskdoc(md)!;
    expect(r.tasks[0]!.phases).toHaveLength(1);
    expect(r.tasks[0]!.phases[0]!.phase).toBe('执行');
    expect(r.sessionStats.phaseCount).toBe(1);
  });
