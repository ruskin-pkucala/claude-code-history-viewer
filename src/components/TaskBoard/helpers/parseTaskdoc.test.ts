/**
 * parseTaskdoc 单元测试
 *
 * 用合成样本 + 真实结构片段验证解析器:
 * - frontmatter 解析
 * - task 级边界/compact断点/摘要
 * - phase 级区间/工具调用/harness价值/关键问题/关键决策/flags
 * - 容错:格式漂移/缺失字段不崩溃
 * - 回环范式:同名阶段重复
 */

import { describe, it, expect } from 'vitest';
import { parseTaskdoc } from './parseTaskdoc';

const SAMPLE = `---
session: 5ed9044c-3908-4ff6-886e-41baf92d2a56
project: claude-code-history-viewer
generated: 2026-07-11
source: offline-llm
messageCount: 524
generator: main
---

# Session 任务线

## Session 概述
这是测试 session,做了 A 和 B。

## 任务列表

### Task 1: 实现 ClaudeWeb provider
- **边界**: msg 6 - 1095 (1090 条)
- **compact断点**: msg 262, msg 264
- **摘要**: 从 data/ 目录的 conversations.json 接入 CCHV 展示,critic 审查后采纳 scan 拆分方案。
- **phases**:

  #### 阶段1: 理解
  - **区间**: msg 6-136 (131 条)
  - **工具调用**: Bash×10, Agent×1, TaskOutput×1
  - **harness价值**: Explore agent 映射 7 处注册点。复述三要素。
  - **关键决策**: 用户拍板用独立 provider 而非转换脚本。
  - **flags**: inferred=F, hasCritic=F, hasUserInterruption=F, leadUuid=a1d5ca58-47a4-4f7d-a03d-a2052ee7e2aa

  #### 阶段2: 规划
  - **区间**: msg 137-228 (92 条)
  - **工具调用**: Agent×1, Bash×4, AskUserQuestion×1
  - **harness价值**: critic 审查 REVISE,2 Critical + 3 Major。C2 改变方案为 scan 拆分。
  - **关键问题**: critic 抓到 uuid 成对共享会丢消息。
  - **关键决策**: scan 时拆 90 个小文件 vs 进程内缓存,选前者。
  - **flags**: inferred=F, hasCritic=T, hasUserInterruption=F, leadUuid=769490f3-f033-4c58-93ea-8a8080b4209f

  #### 阶段3: 落盘
  - **区间**: msg 229-261 (33 条)
  - **工具调用**: Write×1, Bash×1
  - **harness价值**: 方案文档落盘,为 compact 后恢复做准备。
  - **flags**: inferred=F, hasCritic=F, hasUserInterruption=F, leadUuid=0c6ec424-e811-48ac-ae62-44b31e0f2d35

### Task 2: 修复测试 fixture
- **边界**: msg 1096 - 1240 (145 条)
- **摘要**: claudeweb 提交后 fixture 失败,补 claudeweb 到列表。
- **phases**:

  #### 阶段1: 理解
  - **区间**: msg 1096-1118 (23 条)
  - **工具调用**: Bash×2, Read×1
  - **harness价值**: reflog 证伪并行会话假设。
  - **flags**: inferred=F, hasCritic=F, hasUserInterruption=F, leadUuid=9e5f4aaf-4ddc-42ae-865e-2d0dcbe75550
`;

describe('parseTaskdoc', () => {
  it('空输入返回 null', () => {
    expect(parseTaskdoc('')).toBeNull();
    expect(parseTaskdoc('   ')).toBeNull();
  });

  it('解析 frontmatter 全字段', () => {
    const r = parseTaskdoc(SAMPLE)!;
    expect(r.meta.session).toBe('5ed9044c-3908-4ff6-886e-41baf92d2a56');
    expect(r.meta.project).toBe('claude-code-history-viewer');
    expect(r.meta.generated).toBe('2026-07-11');
    expect(r.meta.source).toBe('offline-llm');
    expect(r.meta.messageCount).toBe(524);
    expect(r.meta.generator).toBe('main');
  });

  it('解析 Session 概述', () => {
    const r = parseTaskdoc(SAMPLE)!;
    expect(r.overview).toContain('这是测试 session');
    expect(r.overview).toContain('A 和 B');
  });

  it('切出正确数量的 task', () => {
    const r = parseTaskdoc(SAMPLE)!;
    expect(r.tasks).toHaveLength(2);
    expect(r.tasks[0].title).toBe('实现 ClaudeWeb provider');
    expect(r.tasks[1].title).toBe('修复测试 fixture');
  });

  it('解析 task 级边界', () => {
    const r = parseTaskdoc(SAMPLE)!;
    expect(r.tasks[0].startIdx).toBe(6);
    expect(r.tasks[0].endIdx).toBe(1095);
    expect(r.tasks[0].messageCount).toBe(1090);
  });

  it('解析 compact 断点', () => {
    const r = parseTaskdoc(SAMPLE)!;
    expect(r.tasks[0].compactBreaks).toEqual([262, 264]);
    // 无 compact 断点的 task
    expect(r.tasks[1].compactBreaks).toEqual([]);
  });

  it('解析 task 摘要', () => {
    const r = parseTaskdoc(SAMPLE)!;
    expect(r.tasks[0].summary).toContain('conversations.json');
    expect(r.tasks[0].summary).toContain('scan 拆分');
  });

  it('解析 phase 数量(允许同名重复)', () => {
    const r = parseTaskdoc(SAMPLE)!;
    expect(r.tasks[0].phases).toHaveLength(3);
    expect(r.tasks[0].phases[0].phase).toBe('理解');
    expect(r.tasks[0].phases[1].phase).toBe('规划');
    expect(r.tasks[0].phases[2].phase).toBe('落盘');
  });

  it('解析 phase 区间', () => {
    const r = parseTaskdoc(SAMPLE)!;
    const p0 = r.tasks[0].phases[0]!;
    expect(p0.startIdx).toBe(6);
    expect(p0.endIdx).toBe(136);
    expect(p0.messageCount).toBe(131);
  });

  it('解析工具调用纯计数', () => {
    const r = parseTaskdoc(SAMPLE)!;
    const p0 = r.tasks[0].phases[0]!;
    expect(p0.toolCalls).toContainEqual({ name: 'Bash', count: 10 });
    expect(p0.toolCalls).toContainEqual({ name: 'Agent', count: 1 });
    expect(p0.toolCalls).toContainEqual({ name: 'TaskOutput', count: 1 });
  });

  it('解析 harness 价值', () => {
    const r = parseTaskdoc(SAMPLE)!;
    const p1 = r.tasks[0].phases[1]!;
    expect(p1.harnessValue).toContain('critic');
    expect(p1.harnessValue).toContain('REVISE');
    expect(p1.harnessValue).toContain('scan 拆分');
  });

  it('解析关键问题(无则空数组)', () => {
    const r = parseTaskdoc(SAMPLE)!;
    expect(r.tasks[0].phases[1].keyIssues).toContain('critic 抓到 uuid 成对共享会丢消息。');
    // 无关键问题的 phase → 空数组
    expect(r.tasks[0].phases[0].keyIssues).toEqual([]);
  });

  it('解析关键决策(无则空数组)', () => {
    const r = parseTaskdoc(SAMPLE)!;
    expect(r.tasks[0].phases[0].keyDecisions[0]).toContain('独立 provider');
    expect(r.tasks[0].phases[2].keyDecisions).toEqual([]);
  });

  it('解析 flags 客观字段', () => {
    const r = parseTaskdoc(SAMPLE)!;
    const p1 = r.tasks[0].phases[1]!;
    expect(p1.inferred).toBe(false);
    expect(p1.hasCritic).toBe(true);
    expect(p1.hasUserInterruption).toBe(false);
    expect(p1.leadUuid).toBe('769490f3-f033-4c58-93ea-8a8080b4209f');
  });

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
    expect(r.tasks[0].phases[0].inferred).toBe(true);
    expect(r.tasks[0].phases[0].leadUuid).toBe('');
  });

  it('容错:工具调用格式漂移尽量提取', () => {
    const drift = `---
session: abc
project: test
generated: 2026-07-11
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
generated: 2026-07-11
source: offline-llm
messageCount: 10
generator: main
---

# Session 任务线

## Session 概述
只有概述没任务。
`;
    const r = parseTaskdoc(onlyOverview)!;
    expect(r.overview).toContain('只有概述没任务');
    expect(r.tasks).toEqual([]);
  });

  it('回环范式:同名阶段重复(第二个理解是新阶段)', () => {
    const loopback = `---
session: abc
project: test
generated: 2026-07-11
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
    expect(r.tasks[0].phases[0].leadUuid).toBe('uuid-1');
    expect(r.tasks[0].phases[2].leadUuid).toBe('uuid-3');
  });
});
