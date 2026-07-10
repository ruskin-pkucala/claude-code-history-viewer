/**
 * extractTasks 单元测试(骨架B,启发式任务边界提取)
 *
 * 核心逻辑:用户消息 = 需求入口。每条 isRealUserTurn 默认是 medium 信号边界。
 * 强信号:落盘/验证后接新 user、时间间隔>10min。
 * 弱信号:短短语延续("继续"/"ok"等)→ 不切。
 */

import { describe, it, expect } from 'vitest';
import { extractTasks } from './extractTasks';
import type { MessageTag, Phase } from '../types';
import type { ClaudeUserMessage } from '@/types';

// 工厂:构造 MessageTag
const BASE_TS = '2025-06-26T10:00:00.000Z';

function makeTag(overrides: Partial<MessageTag> & { idx: number }): MessageTag {
  return {
    uuid: `uuid-${overrides.idx}`,
    phase: null,
    toolSignals: {
      isCommit: false, isGit: false, isFileEdit: false, isShell: false,
      isError: false, isMcp: false, agentType: null, skillName: null,
      writtenPath: null, isAskUserQuestion: false, isMcpBasicMemory: false,
      slashCommand: null,
    },
    isRealUserTurn: false,
    userText: '',
    timeGapMin: 0,
    ...overrides,
  };
}

function makeAssistantTag(idx: number, phase: Phase | null, overrides: Partial<MessageTag> = {}): MessageTag {
  return makeTag({ idx, phase, ...overrides });
}

function makeUserTag(idx: number, isReal = true, timeGapMin = 0, userText = '用户输入', overrides: Partial<MessageTag> = {}): MessageTag {
  return makeTag({ idx, isRealUserTurn: isReal, timeGapMin, userText: isReal ? userText : '', ...overrides });
}

function makeStubMessage(idx: number, content: string): ClaudeUserMessage {
  return { type: 'user', role: 'user', uuid: `uuid-${idx}`, sessionId: 's1', timestamp: BASE_TS, content } as ClaudeUserMessage;
}

function makeStubMessages(count: number) {
  return Array.from({ length: count }, (_, i) => makeStubMessage(i, `用户输入${i}`));
}

describe('extractTasks', () => {
  it('空数组返回空数组', () => {
    expect(extractTasks([], [])).toEqual([]);
  });

  it('单 user 消息 → 1 个任务, confidence=medium(默认信号)', () => {
    const tags = [
      makeAssistantTag(0, '理解'),
      makeUserTag(1, true, 0, '用户输入'),
      makeAssistantTag(2, '执行'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(3));
    expect(tasks).toHaveLength(1);
    expect(tasks[0].confidence).toBe('medium');
    expect(tasks[0].startIdx).toBe(1); // 首任务从首条 isRealUserTurn 开始
  });

  it('落盘后接新 user 输入 → 强信号切 2 个任务', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeAssistantTag(1, '理解'),
      makeAssistantTag(2, '落盘'),
      makeUserTag(3, true, 1, '需求2'), // 落盘后新 user → 强信号
      makeAssistantTag(4, '理解'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(5));
    expect(tasks).toHaveLength(2);
    expect(tasks[1].confidence).toBe('high');
    expect(tasks[1].startIdx).toBe(3);
  });

  it('验证后接新 user 输入 → 强信号切 2 个任务', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeAssistantTag(1, '执行'),
      makeAssistantTag(2, '验证'),
      makeUserTag(3, true, 1, '需求2'), // 验证后新 user → 强信号
      makeAssistantTag(4, '理解'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(5));
    expect(tasks).toHaveLength(2);
    expect(tasks[1].confidence).toBe('high');
  });

  it('时间间隔 >10min → 强信号切任务', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeAssistantTag(1, '执行'),
      makeUserTag(2, true, 12, '需求2'), // 12min → 强信号
    ];
    const tasks = extractTasks(tags, makeStubMessages(3));
    expect(tasks).toHaveLength(2);
    expect(tasks[1].confidence).toBe('high');
  });

  it('时间间隔 <10min → 中信号切任务(默认)', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeAssistantTag(1, '执行'),
      makeUserTag(2, true, 6, '需求2'), // 6min → 中信号
    ];
    const tasks = extractTasks(tags, makeStubMessages(3));
    expect(tasks).toHaveLength(2);
    expect(tasks[1].confidence).toBe('medium');
  });

  it('两候选间隔 <3 条 → 合并(宁少勿碎)', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeUserTag(1, true, 0.1, '需求2'), // 距上一候选 1 条 → 合并掉
      makeAssistantTag(2, null),
    ];
    const tasks = extractTasks(tags, makeStubMessages(3));
    expect(tasks).toHaveLength(1); // 合并后只有 1 个任务
  });

  it('summary 取首条 isRealUserTurn 的 userText(截断 80 字)', () => {
    const tags = [
      makeAssistantTag(0, null),
      makeUserTag(1, true, 0, 'A'.repeat(100)),
    ];
    const msgs = makeStubMessages(2);
    const tasks = extractTasks(tags, msgs);
    expect(tasks[0].summary).toBe('A'.repeat(80));
    expect(tasks[0].summary.length).toBe(80);
  });

  it('harness 聚合:agentCalls 计数', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求'),
      makeAssistantTag(1, '规划', { toolSignals: { ...makeTag({ idx: 1 }).toolSignals, agentType: 'critic' } }),
      makeAssistantTag(2, '执行', { toolSignals: { ...makeTag({ idx: 2 }).toolSignals, agentType: 'critic' } }),
    ];
    const tasks = extractTasks(tags, makeStubMessages(3));
    const ac = tasks[0].harness.agentCalls;
    expect(ac).toContainEqual({ type: 'critic', count: 2 });
  });

  it('harness 聚合:planningFiles=true', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求'),
      makeAssistantTag(1, '执行', { toolSignals: { ...makeTag({ idx: 1 }).toolSignals, writtenPath: '/proj/.planning/task_plan.md' } }),
    ];
    const tasks = extractTasks(tags, makeStubMessages(2));
    expect(tasks[0].harness.planningFiles).toBe(true);
    expect(tasks[0].harness.hasPlanningDoc).toBe(true);
  });

  it('harness 聚合:slashCommands 去重', () => {
    const tags = [
      makeUserTag(0, true, 0, '用户输入', { toolSignals: { ...makeTag({ idx: 0 }).toolSignals, slashCommand: '/handoff' } }),
      makeUserTag(1, true, 0, '用户输入', { toolSignals: { ...makeTag({ idx: 1 }).toolSignals, slashCommand: '/handoff' } }),
    ];
    const tasks = extractTasks(tags, makeStubMessages(2));
    expect(tasks[0].harness.slashCommands).toEqual(['/handoff']);
  });

  it('全部 tags 无 isRealUserTurn → summary 为兜底文本', () => {
    const tags = [makeAssistantTag(0, '理解'), makeAssistantTag(1, '执行')];
    const tasks = extractTasks(tags, makeStubMessages(2));
    expect(tasks[0].summary).toBe('(无用户输入)');
  });

  it('多信号组合:强信号+中信号 → 正确切分', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),      // 首任务
      makeAssistantTag(1, '理解'),
      makeAssistantTag(2, '落盘'),
      makeUserTag(3, true, 0.5, '需求2'),     // 强信号(落盘后新user)
      makeAssistantTag(4, '理解'),
      makeAssistantTag(5, null),
      makeAssistantTag(6, null),
      makeAssistantTag(7, null),
      makeAssistantTag(8, null),
      makeUserTag(9, true, 7, '需求3'),       // 中信号(时间间隔7min)
      makeAssistantTag(10, '执行'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(11));
    expect(tasks).toHaveLength(3);
    expect(tasks[1].confidence).toBe('high');
    expect(tasks[2].confidence).toBe('medium');
  });

  it('decisionPoints 计数', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求'),
      makeAssistantTag(1, '理解', { toolSignals: { ...makeTag({ idx: 1 }).toolSignals, isAskUserQuestion: true } }),
      makeAssistantTag(2, '理解', { toolSignals: { ...makeTag({ idx: 2 }).toolSignals, isAskUserQuestion: true } }),
    ];
    const tasks = extractTasks(tags, makeStubMessages(3));
    expect(tasks[0].harness.decisionPoints).toBe(2);
  });

  it('短短语延续("继续"/"ok"等)不切新任务', () => {
    const tags = [
      makeUserTag(0, true, 0, '开始实现功能'),
      makeAssistantTag(1, null),
      makeUserTag(2, true, 0.5, '继续'), // 短短语 → 不切
      makeAssistantTag(3, '执行'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(4));
    expect(tasks).toHaveLength(1);
  });
});
