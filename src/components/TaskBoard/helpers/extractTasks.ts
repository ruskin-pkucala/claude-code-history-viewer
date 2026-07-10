/**
 * 任务边界提取器(骨架B,启发式+置信度)
 *
 * 从 MessageTag[] 切出 SessionTask[],每个任务卡代表一个方法论任务。
 * 边界信号:强(落盘后接新user)、中(时间间隔/连续[理解]且前段[落盘]/[验证])。
 * 合并规则:两候选间隔 <8 条消息则合并(宁少勿碎)。
 * 设计依据见 .planning/2026-07-10-task-board-two-layer/task_plan.md Step2 算法节。
 */

import type { ClaudeMessage } from '@/types';
import { extractClaudeMessageContent } from '@/utils/messageUtils';
import type { MessageTag, SessionTask, HarnessUsage, Phase } from '../types';

/** 两候选边界间隔 < 此值则合并 */
const MERGE_GAP_THRESHOLD = 8;
/** 时间间隔 >= 此值(分钟)且为 user 真实输入则视为中信号边界 */
const TIME_GAP_THRESHOLD_MIN = 5;
/** 无用户输入时的兜底摘要 */
const NO_USER_INPUT_SUMMARY = '(无用户输入)';

type SignalStrength = 'strong' | 'medium' | 'none';

interface BoundaryCandidate {
  idx: number;
  strength: SignalStrength;
}

/** 找候选边界:返回每个候选的位置和信号强度 */
function findBoundaryCandidates(tags: MessageTag[]): BoundaryCandidate[] {
  const candidates: BoundaryCandidate[] = [];
  let lastPhase: Phase | null = null;

  for (let i = 0; i < tags.length; i++) {
    const tag = tags[i]!;
    if (tag.phase) lastPhase = tag.phase;
    if (!tag.isRealUserTurn) continue;

    let strength: SignalStrength = 'none';

    // 强信号:落盘阶段后接新 user 真实输入
    if (lastPhase === '落盘') {
      strength = 'strong';
    }

    // 中信号:连续[理解]且前段[落盘]或[验证]
    if (strength === 'none' && i + 1 < tags.length) {
      const nextTag = tags[i + 1]!;
      if (nextTag.phase === '理解' && (lastPhase === '落盘' || lastPhase === '验证')) {
        strength = 'medium';
      }
    }

    // 中信号:时间间隔 >= 5min
    if (strength === 'none' && tag.timeGapMin >= TIME_GAP_THRESHOLD_MIN) {
      strength = 'medium';
    }

    if (strength !== 'none') {
      candidates.push({ idx: i, strength });
    }
  }
  return candidates;
}

/** 合并间隔过近的候选(宁少勿碎) */
function mergeCloseBoundaries(candidates: BoundaryCandidate[]): BoundaryCandidate[] {
  if (candidates.length <= 1) return candidates;
  const merged: BoundaryCandidate[] = [candidates[0]!];
  for (let i = 1; i < candidates.length; i++) {
    const prev = merged[merged.length - 1]!;
    const curr = candidates[i]!;
    if (curr.idx - prev.idx < MERGE_GAP_THRESHOLD) continue;
    merged.push(curr);
  }
  return merged;
}

/** 根据边界信号确定置信度 */
function computeConfidence(
  startIdx: number,
  boundaries: BoundaryCandidate[],
): 'high' | 'medium' | 'low' {
  const hasStrong = boundaries.some(b => b.idx === startIdx && b.strength === 'strong');
  if (hasStrong) return 'high';
  const hasMedium = boundaries.some(b => b.idx === startIdx && b.strength === 'medium');
  if (hasMedium) return 'medium';
  return 'low';
}

/** 从 tags 区间聚合 HarnessUsage */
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

/** 提取任务摘要:首条 isRealUserTurn 的 content 前 40 字 */
function extractSummary(
  tags: MessageTag[], messages: ClaudeMessage[], startIdx: number, endIdx: number,
): string {
  for (let i = startIdx; i <= endIdx; i++) {
    if (tags[i]!.isRealUserTurn && i < messages.length) {
      const text = extractClaudeMessageContent(messages[i]!);
      if (text) return text.slice(0, 40);
    }
  }
  return NO_USER_INPUT_SUMMARY;
}

/**
 * 从 MessageTag[] 切出 SessionTask[]。纯函数,无副作用。
 * 容错:tags 为空返回空数组;无边界信号则整个区间一个 low 置信度任务。
 */
export function extractTasks(tags: MessageTag[], messages: ClaudeMessage[]): SessionTask[] {
  if (tags.length === 0) return [];

  const candidates = findBoundaryCandidates(tags);
  const merged = mergeCloseBoundaries(candidates);

  // 按候选边界切区间;首个任务从 idx=0 开始
  const boundaries = [0, ...merged.map(b => b.idx)];

  const tasks: SessionTask[] = [];
  for (let t = 0; t < boundaries.length; t++) {
    const startIdx = boundaries[t]!;
    const endIdx = t + 1 < boundaries.length ? boundaries[t + 1]! - 1 : tags.length - 1;

    tasks.push({
      id: `task-${t + 1}`,
      startIdx,
      endIdx,
      confidence: computeConfidence(startIdx, merged),
      phases: [], // Step3 填充
      messageCount: endIdx - startIdx + 1,
      summary: extractSummary(tags, messages, startIdx, endIdx),
      harness: aggregateHarness(tags, startIdx, endIdx),
      leadUuid: tags[startIdx]!.uuid,
    });
  }
  return tasks;
}
