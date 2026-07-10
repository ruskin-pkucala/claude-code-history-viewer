/**
 * extractTasks 单元测试(骨架B,启发式任务边界提取)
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
    timeGapMin: 0,
    ...overrides,
  };
}

function makeAssistantTag(idx: number, phase: Phase | null, overrides: Partial<MessageTag> = {}): MessageTag {
  return makeTag({ idx, phase, ...overrides });
}

function makeUserTag(idx: number, isReal = true, timeGapMin = 0, overrides: Partial<MessageTag> = {}): MessageTag {
  return makeTag({ idx, isRealUserTurn: isReal, timeGapMin, ...overrides });
}

// 最小 ClaudeMessage 桩(仅 extractSummary 需要 content)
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

  it('单任务无边界信号 → 1 个 SessionTask, confidence=low', () => {
    const tags = [
      makeAssistantTag(0, '理解'),
      makeUserTag(1, true),
      makeAssistantTag(2, '执行'),
      makeAssistantTag(3, '落盘'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(4));
    expect(tasks).toHaveLength(1);
    expect(tasks[0].confidence).toBe('low');
    expect(tasks[0].messageCount).toBe(4);
    expect(tasks[0].id).toBe('task-1');
  });

  it('落盘后接新 user 输入 → 强信号切 2 个任务', () => {
    const tags = [
      makeAssistantTag(0, '理解'),
      makeUserTag(1, true),
      makeAssistantTag(2, '落盘'),
      makeUserTag(3, true, 1), // 落盘后新 user → 强信号
      makeAssistantTag(4, '理解'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(5));
    expect(tasks).toHaveLength(2);
    expect(tasks[1].confidence).toBe('high');
    expect(tasks[1].startIdx).toBe(3);
  });

  it('时间间隔 >= 5min 的 user 输入 → 中信号切任务, confidence=medium', () => {
    const tags = [
      makeAssistantTag(0, '执行'),
      makeUserTag(1, true),
      makeUserTag(2, true, 6), // 6min 间隔 → 中信号
    ];
    const tasks = extractTasks(tags, makeStubMessages(3));
    expect(tasks).toHaveLength(2);
    expect(tasks[1].confidence).toBe('medium');
  });

  it('连续[理解]且前段[落盘] → 在 user 处切任务(强信号,因落盘后接新user)', () => {
    const tags = [
      makeAssistantTag(0, '落盘'),
      makeUserTag(1, true, 0.5), // 落盘后接新 user → 强信号
      makeAssistantTag(2, '理解'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(3));
    expect(tasks).toHaveLength(2);
    expect(tasks[1].confidence).toBe('high');
    expect(tasks[1].startIdx).toBe(1);
  });

  it('两候选间隔 < 8 条 → 合并(宁少勿碎)', () => {
    const tags = [
      makeAssistantTag(0, '执行'),
      makeUserTag(1, true, 6),   // 中信号候选
      makeUserTag(2, true, 0.1), // 距上一候选仅 1 条 → 合并掉
      makeAssistantTag(3, null),
    ];
    const tasks = extractTasks(tags, makeStubMessages(4));
    // 候选1(idx=1)和候选2(idx=2)间隔1<8 → 合并,最终只有候选1存活
    expect(tasks).toHaveLength(2);
  });

  it('summary 取首条 isRealUserTurn 的前 40 字', () => {
    const tags = [
      makeAssistantTag(0, null),
      makeUserTag(1, true),
    ];
    const longInput = '这是一个很长的用户输入内容用来测试摘要截断功能是否正常工作应该在这里被截断了才对';
    const msgs = [
      makeStubMessage(0, ''),
      makeStubMessage(1, longInput),
    ];
    const tasks = extractTasks(tags, msgs);
    expect(tasks[0].summary).toBe(longInput.slice(0, 40));
    expect(tasks[0].summary.length).toBe(40);
  });

  it('harness 聚合:agentCalls 计数', () => {
    const tags = [
      makeAssistantTag(0, '规划', { toolSignals: { ...makeTag({ idx: 0 }).toolSignals, agentType: 'critic' } }),
      makeUserTag(1, true),
      makeAssistantTag(2, '执行', { toolSignals: { ...makeTag({ idx: 2 }).toolSignals, agentType: 'critic' } }),
    ];
    const tasks = extractTasks(tags, makeStubMessages(3));
    const ac = tasks[0].harness.agentCalls;
    expect(ac).toContainEqual({ type: 'critic', count: 2 });
  });

  it('harness 聚合:planningFiles=true', () => {
    const tags = [
      makeAssistantTag(0, '执行', { toolSignals: { ...makeTag({ idx: 0 }).toolSignals, writtenPath: '/proj/.planning/task_plan.md' } }),
      makeUserTag(1, true),
    ];
    const tasks = extractTasks(tags, makeStubMessages(2));
    expect(tasks[0].harness.planningFiles).toBe(true);
    expect(tasks[0].harness.hasPlanningDoc).toBe(true);
  });

  it('harness 聚合:slashCommands 去重', () => {
    const tags = [
      makeUserTag(0, true, 0, { toolSignals: { ...makeTag({ idx: 0 }).toolSignals, slashCommand: '/handoff' } }),
      makeUserTag(1, true, 0, { toolSignals: { ...makeTag({ idx: 1 }).toolSignals, slashCommand: '/handoff' } }),
    ];
    const tasks = extractTasks(tags, makeStubMessages(2));
    expect(tasks[0].harness.slashCommands).toEqual(['/handoff']);
  });

  it('leadUuid 取区间首条 tag 的 uuid', () => {
    const tags = [makeAssistantTag(0, null), makeUserTag(1, true)];
    const tasks = extractTasks(tags, makeStubMessages(2));
    expect(tasks[0].leadUuid).toBe('uuid-0');
  });

  it('全部 tags 无 isRealUserTurn → summary 为兜底文本', () => {
    const tags = [makeAssistantTag(0, '理解'), makeAssistantTag(1, '执行')];
    const tasks = extractTasks(tags, makeStubMessages(2));
    expect(tasks[0].summary).toBe('(无用户输入)');
  });

  it('多信号组合:强信号+中信号 → 正确切分', () => {
    const tags = [
      makeAssistantTag(0, '理解'),
      makeUserTag(1, true),
      makeAssistantTag(2, '落盘'),
      makeUserTag(3, true, 0.5),  // 强信号(落盘后新user)
      makeAssistantTag(4, '理解'),
      makeAssistantTag(5, null),  // 填充(拉开间距)
      makeAssistantTag(6, null),  // 填充
      makeAssistantTag(7, null),  // 填充
      makeAssistantTag(8, null),  // 填充
      makeAssistantTag(9, null),  // 填充
      makeAssistantTag(10, null), // 填充
      makeAssistantTag(11, null), // 填充
      makeUserTag(12, true, 7),   // 中信号(时间间隔,距tag3=9>8不合并)
      makeAssistantTag(13, '执行'),
    ];
    const tasks = extractTasks(tags, makeStubMessages(14));
    expect(tasks).toHaveLength(3);
    expect(tasks[1].confidence).toBe('high');
    expect(tasks[2].confidence).toBe('medium');
  });

  it('decisionPoints 计数', () => {
    const tags = [
      makeAssistantTag(0, '理解', { toolSignals: { ...makeTag({ idx: 0 }).toolSignals, isAskUserQuestion: true } }),
      makeUserTag(1, true),
      makeAssistantTag(2, '理解', { toolSignals: { ...makeTag({ idx: 2 }).toolSignals, isAskUserQuestion: true } }),
    ];
    const tasks = extractTasks(tags, makeStubMessages(3));
    expect(tasks[0].harness.decisionPoints).toBe(2);
  });
});
