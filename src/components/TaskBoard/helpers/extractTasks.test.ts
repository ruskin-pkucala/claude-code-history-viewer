/**
 * extractTasks 单元测试(骨架B,启发式任务边界提取)
 *
 * 核心原则:默认不切,只有明确信号才切新任务。
 * 强信号:落盘/验证后接新 user、时间间隔>10min。
 * 中信号:阶段跳回[理解]=话题切换。
 */

import { describe, it, expect } from 'vitest';
import { extractTasks } from './extractTasks';
import type { MessageTag, Phase } from '../types';
import type { ClaudeUserMessage } from '@/types';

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

  it('单用户消息无阶段完成信号 → 1 个任务, confidence=low', () => {
    const tags = [
      makeAssistantTag(0, '理解'),
      makeUserTag(1, true, 0, '帮我修复bug'),
      makeAssistantTag(2, '执行'),
      makeAssistantTag(3, '验证'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(4));
    expect(tasks).toHaveLength(1);
    expect(tasks[0].confidence).toBe('low');
  });

  it('落盘后接新 user → 强信号切 2 个任务', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeAssistantTag(1, '理解'),
      makeAssistantTag(2, '落盘'),
      makeUserTag(3, true, 1, '新需求2'), // 落盘后 → 强信号
      makeAssistantTag(4, '理解'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(5));
    expect(tasks).toHaveLength(2);
    expect(tasks[1].confidence).toBe('high');
    expect(tasks[1].startIdx).toBe(3);
  });

  it('验证后接新 user → 强信号切 2 个任务', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeAssistantTag(1, '执行'),
      makeAssistantTag(2, '验证'),
      makeUserTag(3, true, 1, '新需求2'), // 验证后 → 强信号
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

  it('时间间隔 <10min → 默认不切(同任务内补充)', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeAssistantTag(1, '执行'),
      makeUserTag(2, true, 3, '补充信息'), // 3min → 不切
      makeAssistantTag(3, '执行'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(4));
    expect(tasks).toHaveLength(1); // 不切,整个是一个任务
  });

  it('执行阶段后用户消息导致跳回理解 → 中信号切任务(话题切换)', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeAssistantTag(1, '执行'),
      makeUserTag(2, true, 1, '换个话题'),
      makeAssistantTag(3, '理解'), // 跳回理解 → 话题切换
    ];
    const tasks = extractTasks(tags, makeStubMessages(4));
    expect(tasks).toHaveLength(2);
    expect(tasks[1].confidence).toBe('medium');
  });

  it('执行阶段后用户消息,AI继续执行 → 不切(同任务补充)', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeAssistantTag(1, '执行'),
      makeUserTag(2, true, 0.5, '注意边界条件'),
      makeAssistantTag(3, '执行'), // 仍是执行 → 不切
    ];
    const tasks = extractTasks(tags, makeStubMessages(4));
    expect(tasks).toHaveLength(1);
  });

  it('两候选间隔 <2 条 → 合并', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeAssistantTag(1, '落盘'),
      makeUserTag(2, true, 0.1, '需求2'), // 强信号
      makeUserTag(3, true, 0.1, '需求3'), // 距上一候选 1 条 → 合并掉
      makeAssistantTag(4, '理解'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(5));
    expect(tasks).toHaveLength(2); // 需求2和3合并
  });

  it('summary 取首条 isRealUserTurn 的 userText(截断 80 字)', () => {
    const tags = [
      makeAssistantTag(0, null),
      makeUserTag(1, true, 0, 'A'.repeat(100)),
    ];
    const msgs = makeStubMessages(2);
    const tasks = extractTasks(tags, msgs);
    expect(tasks[0].summary).toBe('A'.repeat(80));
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

  it('多信号组合:强+中 → 正确切分', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeAssistantTag(1, '理解'),
      makeAssistantTag(2, '落盘'),
      makeUserTag(3, true, 0.5, '需求2'),     // 强信号(落盘后)
      makeAssistantTag(4, '理解'),
      makeAssistantTag(5, '执行'),
      makeUserTag(6, true, 2, '换个方向'),     // 中信号(执行→理解切换)
      makeAssistantTag(7, '理解'),            // 跳回理解
    ];
    const tasks = extractTasks(tags, makeStubMessages(8));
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
      makeAssistantTag(1, '执行'),
      makeUserTag(2, true, 0.5, '继续'), // 短短语 → 不切
      makeAssistantTag(3, '执行'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(4));
    expect(tasks).toHaveLength(1);
  });

  it('长间隔后的"继续"仍应切新任务(>10min)', () => {
    const tags = [
      makeUserTag(0, true, 0, '需求1'),
      makeAssistantTag(1, '执行'),
      makeUserTag(2, true, 15, '继续'), // 15min 间隔 → 强信号,即使短短语
      makeAssistantTag(3, '理解'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(4));
    expect(tasks).toHaveLength(2);
    expect(tasks[1].confidence).toBe('high');
  });
});
