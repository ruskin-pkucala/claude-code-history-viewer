/**
 * Task Board 数据模型 + 阶段声明提取
 *
 * 两层看板结构:SessionTask(骨架B,启发式粗任务) 内含 PhaseSegment[](骨架A,按声明折叠)。
 * MessageTag 是预处理层原子,供两个骨架共用。
 *
 * 设计依据见 .planning/2026-07-10-task-board-two-layer/task_plan.md「数据模型」节。
 */

// 用户 CLAUDE.md 方法论的 5 个阶段
export type Phase = '理解' | '规划' | '执行' | '验证' | '落盘';

// 阶段声明正则:匹配 [理解] 和 [理解阶段] 两种变体
export const PHASE_DECLARATION_REGEX = /^\s*\[(理解|规划|执行|验证|落盘)(?:阶段)?\]/;

/** 从文本中提取阶段声明;无声明返回 null */
export function extractPhase(text: string | null): Phase | null {
  if (!text) return null;
  const match = text.match(PHASE_DECLARATION_REGEX);
  return match ? (match[1] as Phase) : null;
}

// 阈值:low 置信度任务 messageCount 超过此值时 UI 显示警告
export const LOW_CONFIDENCE_MSG_THRESHOLD = 100;

/**
 * harness 使用集合(任务/阶段级聚合)。
 * MessageTag 级不存完整 HarnessUsage(避免每条消息一个对象的开销),
 * 只存 toolSignals 原子信号;HarnessUsage 在聚合时从 tags 算。
 */
export interface HarnessUsage {
  // agent 调度(只计 tool_use.name=="Agent"|"Task" 的 assistant 消息,不计 tool_result 避免重复计数)
  agentCalls: { type: string; count: number }[];
  // skill 调用(tool_use.name=="Skill" + input.skill)
  skills: string[];
  // planning-with-files 使用(Write/Edit file_path 含 .planning/)
  planningFiles: boolean;
  // automemory 写入(Write/Edit file_path 含 memory/ 或 MEMORY.md)
  automemoryWrites: boolean;
  // Basic Memory(Skill input.skill 前缀 "basic-memory:";或 mcp__basic-memory tool_use)
  basicMemory: boolean;
  // slash 命令(user 文本 <command-name>/xxx;弱信号)
  slashCommands: string[];
  // 阶段决策点(tool_use.name=="AskUserQuestion" 计数;强信号)
  decisionPoints: number;
  // 产物信号(复用 getCardSemantics)
  hasCommit: boolean;
  hasPlanningDoc: boolean;
}

// lazy: hooks/skillListing/agentListing 信号首版拿不到(依赖 attachment,Rust 未解析)。
// 升级触发:扩 RawLogEntry 加 attachment 字段后补。

/** 消息标签(预处理产出,两种骨架共同输入层) */
export interface MessageTag {
  idx: number;
  uuid: string;
  /** assistant 文本声明的阶段;非 assistant 或无声明 → null */
  phase: Phase | null;
  toolSignals: {
    isCommit: boolean;
    isGit: boolean;
    isFileEdit: boolean;
    isShell: boolean;
    isError: boolean;
    isMcp: boolean;
    /** tool_use.name=="Agent"|"Task" 时 input.subagent_type(只 assistant 消息) */
    agentType: string | null;
    /** tool_use.name=="Skill" 时 input.skill */
    skillName: string | null;
    /** Write/Edit 的 input.file_path */
    writtenPath: string | null;
    /** tool_use.name=="AskUserQuestion" */
    isAskUserQuestion: boolean;
    /** tool_use.name 前缀 "mcp__basic-memory" */
    isMcpBasicMemory: boolean;
    /** user 文本 <command-name>/(\S+) 提取 */
    slashCommand: string | null;
  };
  /** type=user 且 content 有真实文本(非纯 tool_result/IDE 事件/notification) */
  isRealUserTurn: boolean;
  /** type=user 时,过滤后的真实文本(排除 IDE 事件/notification 等);非 user 或无真实文本 → 空字符串 */
  userText: string;
  /** 与前一条消息的时间间隔(分钟);首条或解析失败 → 0 */
  timeGapMin: number;
}

/** 阶段段(骨架A,纯按声明折叠,高准确率) */
export interface PhaseSegment {
  phase: Phase;
  startIdx: number;
  endIdx: number;
  messageCount: number;
  summary: string;
  /** 该段 harness(从 tags 聚合) */
  harness: HarnessUsage;
  leadUuid: string;
  /** true = 由工具密度启发式推断(无阶段声明),UI 用虚线圆点区分 */
  inferred?: boolean;
}

/** 任务卡(骨架B,启发式粗任务,带置信度) */
export interface SessionTask {
  id: string;
  startIdx: number;
  endIdx: number;
  confidence: 'high' | 'medium' | 'low';
  phases: PhaseSegment[];
  messageCount: number;
  summary: string;
  /** 该任务 harness(各阶段累加去重) */
  harness: HarnessUsage;
  leadUuid: string;
}
