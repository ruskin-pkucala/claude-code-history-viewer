/**
 * 阶段流提取器(骨架A,纯按声明折叠)
 *
 * 在 SessionTask 区间内,按连续相同 phase 声明折叠成 PhaseSegment[]。
 * 无声明的区间归入前一段的延续(兜底)。
 * 无任何声明时,用工具密度启发式推断伪阶段(inferred=true)。
 */

import type { ClaudeMessage } from '@/types';
import { extractClaudeMessageContent } from '@/utils/messageUtils';
import type { MessageTag, PhaseSegment, HarnessUsage, Phase } from '../types';

/** 摘要截断长度 */
const SUMMARY_MAX_LEN = 40;

/** 从 tags 区间聚合 HarnessUsage(同 extractTasks 的实现,但作用于阶段粒度) */
function aggregateHarness(tags: MessageTag[], startIdx: number, endIdx: number): HarnessUsage {
  const agentCallMap = new Map<string, number>();
  const skillSet = new Set<string>();
  let planningFiles = false;
  let automemoryWrites = false;
  let basicMemory = false;
  const slashSet = new Set<string>();
  let decisionPoints = 0;
  let hasCommit = false;
  let hasPlanningDoc = false;

  for (let i = startIdx; i <= endIdx; i++) {
    const ts = tags[i]!.toolSignals;
    if (ts.agentType) agentCallMap.set(ts.agentType, (agentCallMap.get(ts.agentType) ?? 0) + 1);
    if (ts.skillName) skillSet.add(ts.skillName);
    if (ts.writtenPath) {
      const p = ts.writtenPath;
      if (p.includes('.planning/') || p.includes('task_plan.md') || p.includes('findings.md') || p.includes('progress.md')) planningFiles = true;
      if (p.includes('/memory/') || p.includes('MEMORY.md')) automemoryWrites = true;
    }
    if (ts.isMcpBasicMemory || (ts.skillName?.startsWith('basic-memory') ?? false)) basicMemory = true;
    if (ts.slashCommand) slashSet.add(ts.slashCommand);
    if (ts.isAskUserQuestion) decisionPoints++;
    if (ts.isCommit) hasCommit = true;
  }
  if (planningFiles) hasPlanningDoc = true;

  return {
    agentCalls: Array.from(agentCallMap.entries()).map(([type, count]) => ({ type, count })),
    skills: Array.from(skillSet),
    planningFiles,
    automemoryWrites,
    basicMemory,
    slashCommands: Array.from(slashSet),
    decisionPoints,
    hasCommit,
    hasPlanningDoc,
  };
}

/** 取段首条 assistant 文本的前 40 字作摘要 */
function extractSegmentSummary(
  tags: MessageTag[], messages: ClaudeMessage[], startIdx: number, endIdx: number,
): string {
  for (let i = startIdx; i <= endIdx; i++) {
    if (tags[i]!.phase !== null && i < messages.length) {
      const text = extractClaudeMessageContent(messages[i]!);
      if (text) return text.slice(0, SUMMARY_MAX_LEN);
    }
  }
  // 无声明的段:取首条 assistant 文本
  for (let i = startIdx; i <= endIdx; i++) {
    if (tags[i]!.phase !== null && i < messages.length) continue;
    if (i < messages.length) {
      const text = extractClaudeMessageContent(messages[i]!);
      if (text) return text.slice(0, SUMMARY_MAX_LEN);
    }
  }
  return '';
}

/** 找段首条有声明的消息 uuid */
function findLeadUuid(tags: MessageTag[], startIdx: number): string {
  for (let i = startIdx; i < tags.length; i++) {
    if (tags[i]!.phase !== null) return tags[i]!.uuid;
  }
  return tags[startIdx]!.uuid;
}

/** 判断 assistant 消息是否有工具调用(用于推断阶段) */
function hasToolUse(msg: ClaudeMessage): boolean {
  if (msg.type !== 'assistant') return false;
  const content = msg.content;
  if (!Array.isArray(content)) return false;
  return content.some(b => b.type === 'tool_use');
}

/**
 * 无阶段声明时,用工具密度启发式推断伪阶段。
 * 规则:连续 assistant 无 tool_use → 理解;有工具调用 → 执行;commit → 落盘。
 * 标记 inferred=true,UI 用虚线圆点区分。
 */
function inferPhasesFromToolDensity(
  tags: MessageTag[], messages: ClaudeMessage[], startIdx: number, endIdx: number,
): PhaseSegment[] {
  const segments: { phase: Phase; startIdx: number; endIdx: number }[] = [];
  let currentPhase: Phase | null = null;
  let segStart = startIdx;

  for (let i = startIdx; i <= endIdx; i++) {
    let inferredPhase: Phase;

    if (tags[i]!.toolSignals.isCommit) {
      inferredPhase = '落盘';
    } else if (messages[i]?.type === 'assistant' && hasToolUse(messages[i]!)) {
      inferredPhase = '执行';
    } else if (messages[i]?.type === 'assistant') {
      inferredPhase = '理解';
    } else {
      // user/system 消息:继承前一段,不触发分段
      continue;
    }

    if (inferredPhase !== currentPhase) {
      if (currentPhase !== null) {
        segments.push({ phase: currentPhase, startIdx: segStart, endIdx: i - 1 });
      }
      currentPhase = inferredPhase;
      segStart = i;
    }
  }

  // 最后一组
  if (currentPhase !== null) {
    segments.push({ phase: currentPhase, startIdx: segStart, endIdx: endIdx });
  }

  // 构造 PhaseSegment,标记 inferred
  return segments.map(g => ({
    phase: g.phase,
    startIdx: g.startIdx,
    endIdx: g.endIdx,
    messageCount: g.endIdx - g.startIdx + 1,
    summary: extractSegmentSummary(tags, messages, g.startIdx, g.endIdx),
    harness: aggregateHarness(tags, g.startIdx, g.endIdx),
    leadUuid: findLeadUuid(tags, g.startIdx),
    inferred: true,
  }));
}

/**
 * 在 task 区间内按阶段声明折叠成 PhaseSegment[]。纯函数,无副作用。
 * 连续相同 phase 的 tag 归入同一段;无 phase 的 tag 归入前一段的延续。
 * 若首个 tag 无 phase,归入首个出现的 phase(前向查找)。
 * 若整个区间无 phase,用工具密度推断伪阶段。
 */
export function extractPhaseSegments(
  tags: MessageTag[], messages: ClaudeMessage[], startIdx: number, endIdx: number,
): PhaseSegment[] {
  if (startIdx > endIdx) return [];

  // 收集区间内所有 phase 声明的位置
  const phasePositions: { idx: number; phase: Phase }[] = [];
  for (let i = startIdx; i <= endIdx; i++) {
    const phase = tags[i]!.phase;
    if (phase) phasePositions.push({ idx: i, phase });
  }

  // 无任何声明 → 用工具密度推断伪阶段
  if (phasePositions.length === 0) {
    return inferPhasesFromToolDensity(tags, messages, startIdx, endIdx);
  }

  // 按连续相同 phase 分组
  const groups: { phase: Phase; startIdx: number; endIdx: number }[] = [];
  let currentGroup = { phase: phasePositions[0]!.phase, startIdx: startIdx, endIdx: phasePositions[0]!.idx };

  for (let p = 1; p < phasePositions.length; p++) {
    const pos = phasePositions[p]!;
    if (pos.phase === currentGroup.phase) {
      // 同阶段延续:扩展 endIdx 到当前位置
      currentGroup.endIdx = pos.idx;
    } else {
      // 阶段切换:落盘当前组,开新组
      currentGroup.endIdx = pos.idx - 1;
      groups.push(currentGroup);
      currentGroup = { phase: pos.phase, startIdx: pos.idx, endIdx: pos.idx };
    }
  }
  // 最后一组的 endIdx 扩展到区间末尾
  currentGroup.endIdx = endIdx;
  groups.push(currentGroup);

  // 构造 PhaseSegment
  return groups.map(g => ({
    phase: g.phase,
    startIdx: g.startIdx,
    endIdx: g.endIdx,
    messageCount: g.endIdx - g.startIdx + 1,
    summary: extractSegmentSummary(tags, messages, g.startIdx, g.endIdx),
    harness: aggregateHarness(tags, g.startIdx, g.endIdx),
    leadUuid: findLeadUuid(tags, g.startIdx),
  }));
}
