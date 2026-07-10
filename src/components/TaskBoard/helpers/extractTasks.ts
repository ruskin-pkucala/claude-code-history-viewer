/**
 * 任务边界提取器(骨架B,启发式+置信度)
 *
 * 核心逻辑:用户消息 = 需求入口,按上下文分类为新任务/补充。
 * 强信号:落盘/验证后接新 user、时间间隔>10min。
 * 弱信号:短短语延续("继续"/"ok"等)、同阶段补充。
 * 中信号(默认):切新任务。
 * 合并规则:两候选间隔 <3 条消息则合并(宁少勿碎)。
 */

import type { ClaudeMessage } from '@/types';
import { extractClaudeMessageContent } from '@/utils/messageUtils';
import type { MessageTag, SessionTask, HarnessUsage, Phase } from '../types';

/** 两候选边界间隔 < 此值则合并(仅紧邻的两条 user 消息) */
const MERGE_GAP_THRESHOLD = 2;
/** 时间间隔 >= 此值(分钟)视为强信号边界 */
const TIME_GAP_STRONG_THRESHOLD_MIN = 10;
/** 无用户输入时的兜底摘要 */
const NO_USER_INPUT_SUMMARY = '(无用户输入)';
/** 摘要截断长度 */
const SUMMARY_MAX_LEN = 80;

/** 短短语延续判定:≤4 字的常见延续语 */
const SHORT_CONTINUATION_RE = /^(?:继续|ok|好|好的|可以|执行|都做|都行|继续吧|go|done|yes|yep|继续做|接着做|做吧)$/i;

type SignalStrength = 'strong' | 'medium' | 'weak' | 'none';

interface BoundaryCandidate {
  idx: number;
  strength: SignalStrength;
}

/** 从位置 idx 向后找第一条带阶段声明的 assistant 消息的阶段 */
function findNextAssistantPhase(tags: MessageTag[], idx: number): Phase | null {
  for (let i = idx + 1; i < tags.length; i++) {
    if (tags[i]!.phase !== null) return tags[i]!.phase;
  }
  return null;
}

/** 判断用户文本是否为短短语延续(不切新任务) */
function isShortContinuation(text: string): boolean {
  return SHORT_CONTINUATION_RE.test(text.trim());
}

/** 找候选边界:返回每个候选的位置和信号强度
 *  核心原则:默认不切,只有明确信号才切新任务。
 *  强信号:落盘/验证后接新 user、时间间隔>10min。
 *  中信号:用户文本明显是新需求(非短短语,且阶段跳回理解=话题切换)。
 *  弱信号/none:短短语、"继续"、同阶段补充 → 不切。
 */
function findBoundaryCandidates(tags: MessageTag[]): BoundaryCandidate[] {
  const candidates: BoundaryCandidate[] = [];
  let lastPhase: Phase | null = null;

  for (let i = 0; i < tags.length; i++) {
    const tag = tags[i]!;
    if (tag.phase) lastPhase = tag.phase;
    if (!tag.isRealUserTurn) continue;

    // 强信号:落盘/验证阶段后接新 user 真实输入 → 前任务已结束
    if (lastPhase === '落盘' || lastPhase === '验证') {
      candidates.push({ idx: i, strength: 'strong' });
      continue;
    }

    // 强信号:时间间隔 >10min → 大概率新任务(不管文本内容)
    if (tag.timeGapMin >= TIME_GAP_STRONG_THRESHOLD_MIN) {
      candidates.push({ idx: i, strength: 'strong' });
      continue;
    }

    // 弱信号:短短语延续 → 不切新任务
    if (isShortContinuation(tag.userText)) {
      continue;
    }

    // 中信号:前阶段是执行/规划/理解,且 AI 下条回复跳回[理解] → 话题切换,新任务
    if (lastPhase === '执行' || lastPhase === '规划') {
      const nextPhase = findNextAssistantPhase(tags, i);
      if (nextPhase === '理解') {
        candidates.push({ idx: i, strength: 'medium' });
        continue;
      }
    }

    // 默认:不切(用户消息是当前任务的补充/确认)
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

/** 提取任务摘要:优先用 userText(已过滤 IDE 事件),fallback 到 assistant 首条文本 */
function extractSummary(
  tags: MessageTag[], messages: ClaudeMessage[], startIdx: number, endIdx: number,
): string {
  // 优先:首条 isRealUserTurn 的 userText
  for (let i = startIdx; i <= endIdx; i++) {
    if (tags[i]!.isRealUserTurn && tags[i]!.userText.length > 0) {
      return tags[i]!.userText.slice(0, SUMMARY_MAX_LEN);
    }
  }
  // Fallback:首条 assistant 消息的文本
  for (let i = startIdx; i <= endIdx; i++) {
    if (messages[i]?.type === 'assistant') {
      const text = extractClaudeMessageContent(messages[i]!);
      if (text) return text.slice(0, SUMMARY_MAX_LEN);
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

  // 首个任务从第一条 isRealUserTurn 开始(如果有的话),否则从 0
  const firstUserIdx = tags.findIndex(t => t.isRealUserTurn);
  const taskStart = firstUserIdx >= 0 ? firstUserIdx : 0;

  // 按候选边界切区间
  const boundaries = [taskStart, ...merged.filter(b => b.idx > taskStart).map(b => b.idx)];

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
