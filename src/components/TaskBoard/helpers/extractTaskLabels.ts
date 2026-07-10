/**
 * 消息标签提取预处理(纯函数)
 *
 * 遍历 messages 产出 MessageTag[],供 Step2/Step3 两个骨架消费。
 * 设计依据见 .planning/2026-07-10-task-board-two-layer/task_plan.md「Step1 算法」节。
 */

import type { ClaudeMessage, ContentItem, ToolUseContent } from '@/types';
import {
  extractClaudeMessageContent,
  getToolUseBlock,
} from '@/utils/messageUtils';
import { getCardSemantics } from '@/utils/cardSemantics';
import { type MessageTag, type Phase, extractPhase } from '../types';

// lazy: agentType/skillName/writtenPath 只取首个 tool_use block(一条消息并行多 tool_use 时漏后续)。
// 天花板:单消息并行多 agent/skill 调用(实际罕见)。
// 升级触发:若发现遗漏,改为聚合全部 tool_use block。

/** slash 命令提取正则:user 文本中的 <command-name>/xxx
 *  \S+ 会在遇到 < 时停止(xxx 不含 <,因为后面跟 </command-name> 闭合标签) */
const SLASH_COMMAND_REGEX = /<command-name>\/([^\s<]+)/;

/** 从 assistant 消息 content array 提取所有 tool_use block */
function extractToolUseBlocks(content: string | ContentItem[] | Record<string, unknown> | undefined): ToolUseContent[] {
  if (!Array.isArray(content)) return [];
  return content.filter((b): b is ToolUseContent => b.type === 'tool_use');
}

/** 在 tool_use blocks 中找第一个匹配 name 的 block input 字段 */
function findFirstToolInput(blocks: ToolUseContent[], namePredicate: (name: string) => boolean, field: string): string | null {
  for (const b of blocks) {
    if (namePredicate(b.name)) {
      const val = b.input?.[field];
      if (typeof val === 'string') return val;
    }
  }
  return null;
}

/** 提取 agentType:Agent/Task 的 subagent_type(仅 assistant,避免 tool_result 重复计数) */
function extractAgentType(msg: ClaudeAssistantMessage): string | null {
  const blocks = extractToolUseBlocks(msg.content);
  return findFirstToolInput(blocks, n => n === 'Agent' || n === 'Task', 'subagent_type');
}

/** 提取 skillName:Skill 的 input.skill */
function extractSkillName(msg: ClaudeAssistantMessage): string | null {
  const blocks = extractToolUseBlocks(msg.content);
  return findFirstToolInput(blocks, n => n === 'Skill', 'skill');
}

/** 提取 writtenPath:Write/Edit 的 input.file_path */
function extractWrittenPath(msg: ClaudeAssistantMessage): string | null {
  const blocks = extractToolUseBlocks(msg.content);
  return findFirstToolInput(blocks, n => n === 'Write' || n === 'Edit', 'file_path');
}

/** 是否含 AskUserQuestion tool_use */
function hasAskUserQuestion(msg: ClaudeAssistantMessage): boolean {
  return extractToolUseBlocks(msg.content).some(b => b.name === 'AskUserQuestion');
}

/** 是否含 mcp__basic-memory 前缀的 tool_use */
function hasMcpBasicMemory(msg: ClaudeAssistantMessage): boolean {
  return extractToolUseBlocks(msg.content).some(b => b.name.startsWith('mcp__basic-memory'));
}

/** 从 user 消息文本提取 slash 命令 */
function extractSlashCommand(msg: ClaudeUserMessage): string | null {
  const text = extractClaudeMessageContent(msg);
  if (!text) return null;
  const match = text.match(SLASH_COMMAND_REGEX);
  return match ? `/${match[1]}` : null;
}

/** 判定 user 消息是否为真实输入(非纯 tool_result) */
function isRealUserTurnMsg(msg: ClaudeUserMessage): boolean {
  const content = msg.content;
  // string content = 真实输入
  if (typeof content === 'string') return content.trim().length > 0;
  // array:需含至少一个 text block 且非空
  if (Array.isArray(content)) {
    return content.some(b => b.type === 'text' && typeof b.text === 'string' && b.text.trim().length > 0);
  }
  return false;
}

/** 计算与前一条消息的时间间隔(分钟) */
function computeTimeGapMin(curr: ClaudeMessage, prev: ClaudeMessage | null): number {
  if (!prev) return 0;
  const currMs = Date.parse(curr.timestamp);
  const prevMs = Date.parse(prev.timestamp);
  if (isNaN(currMs) || isNaN(prevMs)) return 0;
  return (currMs - prevMs) / 60000;
}

// 类型守卫内联(避免 import 额外 type guard 增加耦合)
type ClaudeAssistantMessage = Extract<ClaudeMessage, { type: 'assistant' }>;
type ClaudeUserMessage = Extract<ClaudeMessage, { type: 'user' }>;

/** 为单条 assistant 消息构造 toolSignals 子对象 */
function buildAssistantToolSignals(msg: ClaudeAssistantMessage, content: string) {
  const toolUseBlock = getToolUseBlock(msg);
  const cardSem = getCardSemantics(msg, content, toolUseBlock, 'assistant', null);
  return {
    isCommit: cardSem.isCommit,
    isGit: cardSem.isGit,
    isFileEdit: cardSem.isFileEdit,
    isShell: cardSem.isShell,
    isError: cardSem.isError,
    isMcp: cardSem.isMcp,
    agentType: extractAgentType(msg),
    skillName: extractSkillName(msg),
    writtenPath: extractWrittenPath(msg),
    isAskUserQuestion: hasAskUserQuestion(msg),
    isMcpBasicMemory: hasMcpBasicMemory(msg),
    slashCommand: null as string | null, // assistant 不提 slash
  };
}

/** 为非 assistant 消息构造空 toolSignals(user 的 slashCommand 例外) */
function buildUserToolSignals(msg: ClaudeUserMessage) {
  return {
    isCommit: false,
    isGit: false,
    isFileEdit: false,
    isShell: false,
    isError: false,
    isMcp: false,
    agentType: null as string | null,
    skillName: null as string | null,
    writtenPath: null as string | null,
    isAskUserQuestion: false,
    isMcpBasicMemory: false,
    slashCommand: extractSlashCommand(msg),
  };
}

/** 为 system/summary 等消息构造全 false toolSignals */
function buildEmptyToolSignals() {
  return {
    isCommit: false,
    isGit: false,
    isFileEdit: false,
    isShell: false,
    isError: false,
    isMcp: false,
    agentType: null as string | null,
    skillName: null as string | null,
    writtenPath: null as string | null,
    isAskUserQuestion: false,
    isMcpBasicMemory: false,
    slashCommand: null as string | null,
  };
}

/** 为单条消息构造 MessageTag(核心逻辑,调上面各辅助) */
function buildTag(msg: ClaudeMessage, idx: number, prev: ClaudeMessage | null): MessageTag {
  const content = extractClaudeMessageContent(msg) ?? '';
  const uuid = msg.uuid;

  // phase:只对 assistant 跑
  let phase: Phase | null = null;
  let toolSignals: MessageTag['toolSignals'];
  let isRealUserTurn = false;

  if (msg.type === 'assistant') {
    phase = extractPhase(content);
    toolSignals = buildAssistantToolSignals(msg, content);
  } else if (msg.type === 'user') {
    toolSignals = buildUserToolSignals(msg);
    isRealUserTurn = isRealUserTurnMsg(msg);
  } else {
    toolSignals = buildEmptyToolSignals();
  }

  return {
    idx,
    uuid,
    phase,
    toolSignals,
    isRealUserTurn,
    timeGapMin: computeTimeGapMin(msg, prev),
  };
}

/**
 * 遍历 messages 产出 MessageTag[]。纯函数,无副作用。
 * 容错:content 可能是 Record(非 string/array),extractClaudeMessageContent 返回 null,各字段安全降级。
 */
export function extractTaskLabels(messages: ClaudeMessage[]): MessageTag[] {
  return messages.map((msg, idx) => {
    const prev = idx > 0 ? messages[idx - 1] : null;
    return buildTag(msg, idx, prev ?? null);
  });
}
