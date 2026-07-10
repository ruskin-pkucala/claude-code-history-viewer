/**
 * extractPhaseSegments 单元测试(骨架A,按声明折叠)
 */

import { describe, it, expect } from 'vitest';
import { extractPhaseSegments } from './extractPhaseSegments';
import type { MessageTag, Phase } from '../types';
import type { ClaudeUserMessage } from '@/types';

const BASE_TS = '2025-06-26T10:00:00.000Z';

function makeTag(idx: number, phase: Phase | null): MessageTag {
  return {
    idx, uuid: `uuid-${idx}`, phase,
    toolSignals: {
      isCommit: false, isGit: false, isFileEdit: false, isShell: false,
      isError: false, isMcp: false, agentType: null, skillName: null,
      writtenPath: null, isAskUserQuestion: false, isMcpBasicMemory: false,
      slashCommand: null,
    },
    isRealUserTurn: false, timeGapMin: 0,
  };
}

function makeStubMsg(idx: number, content: string): ClaudeUserMessage {
  return { type: 'user', role: 'user', uuid: `uuid-${idx}`, sessionId: 's1', timestamp: BASE_TS, content } as ClaudeUserMessage;
}

function makeStubMsgs(count: number) {
  return Array.from({ length: count }, (_, i) => makeStubMsg(i, `内容${i}`));
}

describe('extractPhaseSegments', () => {
  it('空区间(startIdx>endIdx) → 空数组', () => {
    expect(extractPhaseSegments([], [], 1, 0)).toEqual([]);
  });

  it('无阶段声明 → 空数组', () => {
    const tags = [makeTag(0, null), makeTag(1, null), makeTag(2, null)];
    expect(extractPhaseSegments(tags, makeStubMsgs(3), 0, 2)).toEqual([]);
  });

  it('单阶段 → 1 个 PhaseSegment', () => {
    const tags = [makeTag(0, '理解'), makeTag(1, null), makeTag(2, null)];
    const segs = extractPhaseSegments(tags, makeStubMsgs(3), 0, 2);
    expect(segs).toHaveLength(1);
    expect(segs[0].phase).toBe('理解');
    expect(segs[0].messageCount).toBe(3);
  });

  it('连续相同 phase → 合并为一段', () => {
    const tags = [makeTag(0, '执行'), makeTag(1, '执行'), makeTag(2, '执行')];
    const segs = extractPhaseSegments(tags, makeStubMsgs(3), 0, 2);
    expect(segs).toHaveLength(1);
    expect(segs[0].phase).toBe('执行');
  });

  it('不同 phase → 多段', () => {
    const tags = [
      makeTag(0, '理解'),
      makeTag(1, null),
      makeTag(2, '规划'),
      makeTag(3, null),
      makeTag(4, '执行'),
    ];
    const segs = extractPhaseSegments(tags, makeStubMsgs(5), 0, 4);
    expect(segs).toHaveLength(3);
    expect(segs[0].phase).toBe('理解');
    expect(segs[1].phase).toBe('规划');
    expect(segs[2].phase).toBe('执行');
  });

  it('无 phase 的 tag 归入前一段', () => {
    const tags = [
      makeTag(0, '理解'),
      makeTag(1, null),  // 归入理解
      makeTag(2, null),  // 归入理解
      makeTag(3, '执行'),
    ];
    const segs = extractPhaseSegments(tags, makeStubMsgs(4), 0, 3);
    expect(segs).toHaveLength(2);
    expect(segs[0].phase).toBe('理解');
    expect(segs[0].endIdx).toBe(2); // tag 1,2 归入理解
    expect(segs[1].phase).toBe('执行');
    expect(segs[1].startIdx).toBe(3);
  });

  it('leadUuid 取首条有声明的消息 uuid', () => {
    const tags = [makeTag(0, '理解'), makeTag(1, null)];
    const segs = extractPhaseSegments(tags, makeStubMsgs(2), 0, 1);
    expect(segs[0].leadUuid).toBe('uuid-0');
  });

  it('harness 聚合在阶段级', () => {
    const tag0 = makeTag(0, '执行');
    tag0.toolSignals.isCommit = true;
    const tags = [tag0, makeTag(1, '验证')];
    const segs = extractPhaseSegments(tags, makeStubMsgs(2), 0, 1);
    expect(segs[0].harness.hasCommit).toBe(true);
    expect(segs[1].harness.hasCommit).toBe(false);
  });

  it('完整五阶段流程', () => {
    const tags = [
      makeTag(0, '理解'),
      makeTag(1, '规划'),
      makeTag(2, '执行'),
      makeTag(3, '验证'),
      makeTag(4, '落盘'),
    ];
    const segs = extractPhaseSegments(tags, makeStubMsgs(5), 0, 4);
    expect(segs).toHaveLength(5);
    expect(segs.map(s => s.phase)).toEqual(['理解', '规划', '执行', '验证', '落盘']);
  });
});
