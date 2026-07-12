/**
 * taskdoc v4 解析器(分块解析 + 结构化字段)
 *
 * 输入:taskdoc markdown 字符串(后端 read_taskdoc 返回)
 * 输出:{ meta, overview, tasks, metaObservation, landing }
 *
 * v4 核心变更(相对 v2):
 * - overview 从 string 改为结构化对象(4 字段)
 * - toolCalls 带 note
 * - keyIssues/keyDecisions 结构化(从 string[] 改为对象数组)
 * - compliance 多行块解析(协议事件叙事)
 * - verification 多行块解析(仅验证阶段)
 * - flags 扩展到 10 字段 + 两行支持
 * - thinking 字段(区别于 harnessValue)
 * - metaObservation / relatedSessions / landing 新增
 * - 分块解析模式替换逐行 fieldValue
 *
 * 解析容错:格式漂移时尽量提取已知字段,未知行跳过而非报错。
 * 兼容 v2 历史:旧格式(纯字符串 keyIssues/keyDecisions、flat overview、无 compliance/verification/落盘区)降级处理。
 * 看板消费此输出;无 taskdoc 时看板走空状态(不 fallback 规则填语义字段)。
 */

/** 五阶段方法论(v4 生成时 task 内只写规划/执行/验证,但保留五值兼容 v2 历史) */
export type Phase = '理解' | '规划' | '执行' | '验证' | '落盘';

/** 工具调用统计(带 note,note 为调用目的) */
export interface ToolCallStat {
  name: string;
  count: number;
  note?: string;
}

/** 结构化关键问题 */
export interface KeyIssue {
  issue: string;
  impact?: string;
  resolved?: string;
}

/** 结构化关键决策 */
export interface KeyDecision {
  chosen: string;
  alternatives?: string;
  reason?: string;
}

/** compliance 协议事件叙事(核心字段) */
export interface ComplianceEntry {
  protocol: string;
  how: string;
  outcome: string;
}

/** verification 验证结果(仅验证阶段) */
export interface Verification {
  method: string;
  result: string;
  coverage: string;
}

/** flags 客观布尔(8 布尔 + skillUsed 数组 + leadUuid) */
export interface PhaseFlags {
  inferred: boolean;
  hasCritic: boolean;
  hasReviewer: boolean;
  hasUserInterruption: boolean;
  hasCommit: boolean;
  hasPlanning: boolean;
  hasAutomemory: boolean;
  hasBasicMemory: boolean;
  skillUsed: string[];
  leadUuid: string;
}

/** taskdoc v4 阶段详情(每个折叠容器) */
export interface TaskdocPhase {
  phase: Phase;
  startIdx: number;
  endIdx: number;
  messageCount: number;
  toolCalls: ToolCallStat[];
  /** 决策前的心智路径(v4 新增,区别于 harnessValue) */
  thinking: string;
  /** harness 叙事(含规范遵守)。无则空字符串 */
  harnessValue: string;
  /** 关键问题(结构化)。无则空数组 */
  keyIssues: KeyIssue[];
  /** 关键决策(结构化)。无则空数组 */
  keyDecisions: KeyDecision[];
  /** compliance 协议事件叙事。无则空数组 */
  compliance: ComplianceEntry[];
  /** verification 验证结果(仅验证阶段)。无则 undefined */
  verification?: Verification;
  flags: PhaseFlags;
}

/** taskdoc v4 任务 */
export interface TaskdocTask {
  /** 任务标题(### Task N: 后的一行) */
  title: string;
  startIdx: number;
  endIdx: number;
  messageCount: number;
  /** /compact 截断点行号。无则空数组 */
  compactBreaks: number[];
  summary: string;
  phases: TaskdocPhase[];
}

/** taskdoc frontmatter */
export interface TaskdocMeta {
  session: string;
  project: string;
  generated: string;
  source: string;
  messageCount: number;
  generator: string;
  /** 可选,跨项目报告关联的其他 session UUID */
  relatedSessions?: string[];
}

/** session 级理解阶段(结构化) */
export interface SessionOverview {
  overallGoal: string;
  taskLandscape: string;
  restatement: string;
  constraints: string;
}

/** 落盘交付区(目标回扣) */
export interface GoalRecap {
  planned: string;
  actual: string;
  deviation: string;
}

/** 改动文件条目 */
export interface ChangedFile {
  path: string;
  note: string;
}

/** 落盘交付区 */
export interface LandingDelivery {
  goalRecap: GoalRecap;
  doneWhat: string;
  changedFiles: ChangedFile[];
  /** 落盘级关键决策(和 phase 级不同,纯字符串) */
  keyDecisions: string[];
  verificationResult: string;
  notes: string;
}

/** 解析结果 */
export interface Taskdoc {
  meta: TaskdocMeta;
  overview: SessionOverview;
  tasks: TaskdocTask[];
  /** session 级元观察。无则 undefined */
  metaObservation?: string;
  /** 落盘交付区。无则 undefined */
  landing?: LandingDelivery;
}

// --- 字符串工具 ---

/** 取 frontmatter 字段值 */
function extractFrontmatterField(fm: string, key: string): string {
  const re = new RegExp(`^${key}:\\s*(.+?)\\s*$`, 'm');
  const m = fm.match(re);
  return m ? (m[1] ?? '').trim() : '';
}

/** 取 **bold**: 后的值,trim */
function fieldValue(line: string, key: string): string | null {
  const re = new RegExp(`\\*\\*${key}\\*\\*\\s*:\\s*(.*)$`);
  const m = line.match(re);
  return m ? (m[1] ?? '').trim() : null;
}

/** 解析 "msg 6 - 1095 (1090 条)" → { start, end, count } */
function parseBoundary(text: string): { startIdx: number; endIdx: number; messageCount: number } {
  const m = text.match(/msg\s+(\d+)\s*-\s*(\d+)\s*\((\d+)\s*条\)/);
  if (m) {
    return {
      startIdx: parseInt(m[1] ?? '0', 10),
      endIdx: parseInt(m[2] ?? '0', 10),
      messageCount: parseInt(m[3] ?? '0', 10),
    };
  }
  const nums = text.match(/\d+/g) ?? [];
  if (nums.length >= 3) {
    return {
      startIdx: parseInt(nums[0] ?? '0', 10),
      endIdx: parseInt(nums[1] ?? '0', 10),
      messageCount: parseInt(nums[2] ?? '0', 10),
    };
  }
  return { startIdx: 0, endIdx: 0, messageCount: 0 };
}

/** 解析 "msg 262, msg 264" → [262, 264] */
function parseCompactBreaks(text: string): number[] {
  const matches = text.match(/\d+/g);
  if (!matches) return [];
  return matches.map((n) => parseInt(n, 10));
}

// --- 工具调用解析 ---

/** 解析工具调用 "Bash×3(运行迁移脚本), Edit×5(改parseTaskdoc)" → [{name, count, note?}] */
function parseToolCalls(text: string): ToolCallStat[] {
  const stats: ToolCallStat[] = [];
  // 匹配 Name×N 或 Name×N(note) 或 Name x N
  // lazy: 嵌套 × 只取整串不递归(如 Agent×2(researcher→general-purpose×1) 的 note 含 ×,不递归解析)
  const re = /([A-Za-z_][A-Za-z0-9_]*)\s*[×x]\s*(\d+)(?:\(([^)]*)\))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const name = m[1] ?? '';
    const count = parseInt(m[2] ?? '0', 10);
    const note = m[3];
    stats.push(note ? { name, count, note } : { name, count });
  }
  return stats;
}

// --- 关键问题/关键决策结构化解析 ---

/** 解析关键问题 "<问题> | 影响: <影响> | 解决: <如何>" → {issue, impact?, resolved?} */
function parseKeyIssue(line: string): KeyIssue {
  const parts = line.split('|').map((s) => s.trim());
  if (parts.length === 1) {
    return { issue: parts[0] ?? '' };
  }
  const result: KeyIssue = { issue: '' };
  for (const part of parts) {
    if (part.startsWith('影响:')) {
      result.impact = part.slice(3).trim();
    } else if (part.startsWith('解决:')) {
      result.resolved = part.slice(3).trim();
    } else if (!result.issue) {
      result.issue = part;
    }
  }
  return result;
}

/** 解析关键决策 "选 <A> | 备选 <B,C> | 理由 <为什么>" → {chosen, alternatives?, reason?} */
function parseKeyDecision(line: string): KeyDecision {
  const parts = line.split('|').map((s) => s.trim());
  if (parts.length === 1) {
    return { chosen: parts[0] ?? '' };
  }
  const result: KeyDecision = { chosen: '' };
  for (const part of parts) {
    if (part.startsWith('选')) {
      result.chosen = part.slice(1).trim();
    } else if (part.startsWith('备选')) {
      result.alternatives = part.slice(2).trim();
    } else if (part.startsWith('理由')) {
      result.reason = part.slice(2).trim();
    } else if (!result.chosen) {
      result.chosen = part;
    }
  }
  return result;
}

// --- flags 多行扫描 ---

const DEFAULT_FLAGS: PhaseFlags = {
  inferred: false,
  hasCritic: false,
  hasReviewer: false,
  hasUserInterruption: false,
  hasCommit: false,
  hasPlanning: false,
  hasAutomemory: false,
  hasBasicMemory: false,
  skillUsed: [],
  leadUuid: '',
};

const toBool = (v: string): boolean => v.toLowerCase().startsWith('t') || v === 'true' || v === '1';

/** 从 flags 值串提取布尔(key=value 模式) */
function extractFlagBool(text: string, key: string): boolean {
  const re = new RegExp(`${key}\\s*=\\s*([A-Za-z0-9]+)`);
  const m = text.match(re);
  return m ? toBool(m[1] ?? '') : false;
}

/** 从 flags 值串提取字符串(key=value 模式,取到下一个 , key= 或行末) */
function extractFlagStr(text: string, key: string): string {
  // 零宽非贪婪:取到下一个 ", word=" 或行末,避免吃掉后续 key 的值
  // .*? 允许空值(如 skillUsed=, leadUuid=... 时 skillUsed 值为空)
  const re = new RegExp(`${key}\\s*=\\s*(.*?)(?:\\s*,\\s*\\w+\\s*=|$)`);
  const m = text.match(re);
  return m ? (m[1] ?? '').trim() : '';
}

/**
 * 解析 flags(可能一行也可能两行)。
 * 块解析模式:找 **flags**: 标记行,如果标记行有值→单行格式;
 * 如果标记行值为空→收集后续缩进的 - key=value 行(两行格式)。
 * 最后对收集到的所有值统一提取。
 */
function parseFlags(phaseBody: string): PhaseFlags {
  const flags: PhaseFlags = { ...DEFAULT_FLAGS };
  const lines = phaseBody.split('\n');
  const flagLines: string[] = [];
  let inBlock = false;

  for (const line of lines) {
    if (line.includes('**flags**')) {
      // 单行格式:标记行本身有值
      const fv = fieldValue(line, 'flags');
      if (fv !== null && fv !== '') {
        flagLines.push(fv);
      }
      // 两行格式:标记行值为空,后续缩进行是值
      inBlock = true;
      continue;
    }
    if (inBlock) {
      // 遇到下一个 ** 字段标记 → 结束 flags 块
      if (line.match(/^\s*-\s*\*\*[^*]+\*\*\s*:/)) {
        inBlock = false;
        continue;
      }
      // 收集缩进的 - key=value 行
      const itemMatch = line.match(/^\s*-\s*(.+)$/);
      if (itemMatch) {
        flagLines.push((itemMatch[1] ?? '').trim());
      }
    }
  }

  const combined = flagLines.join(', ');
  if (!combined) return flags;

  flags.inferred = extractFlagBool(combined, 'inferred');
  flags.hasCritic = extractFlagBool(combined, 'hasCritic');
  flags.hasReviewer = extractFlagBool(combined, 'hasReviewer');
  flags.hasUserInterruption = extractFlagBool(combined, 'hasUserInterruption');
  flags.hasCommit = extractFlagBool(combined, 'hasCommit');
  flags.hasPlanning = extractFlagBool(combined, 'hasPlanning');
  flags.hasAutomemory = extractFlagBool(combined, 'hasAutomemory');
  flags.hasBasicMemory = extractFlagBool(combined, 'hasBasicMemory');

  // skillUsed: 整行取值,逗号分隔去空格得数组
  const skillStr = extractFlagStr(combined, 'skillUsed');
  if (skillStr) {
    flags.skillUsed = skillStr.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
  }

  flags.leadUuid = extractFlagStr(combined, 'leadUuid');
  return flags;
}

// --- compliance 多行块解析 ---

/**
 * 从 phaseBody 提取 compliance 块。
 * 找 **compliance**: 标记行后,收集缩进的 `- <协议名>: <怎么走> → <结果>` 行。
 * 用 → 分隔 how 和 outcome。
 */
function parseComplianceBlock(phaseBody: string): ComplianceEntry[] {
  const lines = phaseBody.split('\n');
  const entries: ComplianceEntry[] = [];
  let inBlock = false;

  for (const line of lines) {
    if (line.includes('**compliance**')) {
      inBlock = true;
      continue;
    }
    if (inBlock) {
      // 遇到下一个 ** 字段标记 → 结束 compliance 块
      if (line.match(/^\s*-\s*\*\*[^*]+\*\*\s*:/)) {
        inBlock = false;
        continue;
      }
      // 收集缩进的 `- <协议名>: <怎么走> → <结果>` 行
      const itemMatch = line.match(/^\s*-\s*(.+?)\s*:\s*(.+)$/);
      if (itemMatch) {
        const protocol = (itemMatch[1] ?? '').trim();
        const rest = (itemMatch[2] ?? '').trim();
        // M2 修复:用 lastIndexOf('→') 分割(outcome 通常是最后短语),how 含 → 不截断
        const arrowIdx = rest.lastIndexOf('→');
        let how = rest;
        let outcome = '';
        if (arrowIdx >= 0) {
          how = rest.slice(0, arrowIdx).trim();
          outcome = rest.slice(arrowIdx + 1).trim();
        }
        entries.push({ protocol, how, outcome });
      }
    }
  }
  return entries;
}

// --- verification 多行块解析 ---

/**
 * 从 phaseBody 提取 verification 块。
 * 找 **verification**: 标记行后,收集 - method: / - result: / - coverage: 行。
 * 三字段都可选,给默认空串。
 */
function parseVerificationBlock(phaseBody: string): Verification | undefined {
  const lines = phaseBody.split('\n');
  let inBlock = false;
  let method = '';
  let result = '';
  let coverage = '';
  let found = false;

  for (const line of lines) {
    if (line.includes('**verification**')) {
      inBlock = true;
      found = true;
      continue;
    }
    if (inBlock) {
      // 遇到下一个 ** 字段标记 → 结束 verification 块
      if (line.match(/^\s*-\s*\*\*[^*]+\*\*\s*:/)) {
        inBlock = false;
        continue;
      }
      const methodMatch = line.match(/^\s*-\s*method\s*:\s*(.+)$/);
      if (methodMatch) {
        method = (methodMatch[1] ?? '').trim();
        continue;
      }
      const resultMatch = line.match(/^\s*-\s*result\s*:\s*(.+)$/);
      if (resultMatch) {
        result = (resultMatch[1] ?? '').trim();
        continue;
      }
      const coverageMatch = line.match(/^\s*-\s*coverage\s*:\s*(.+)$/);
      if (coverageMatch) {
        coverage = (coverageMatch[1] ?? '').trim();
        continue;
      }
    }
  }
  return found ? { method, result, coverage } : undefined;
}

// --- overview 结构化解析 ---

/** 从概述块文本提取结构化 overview(4 字段),降级为 flat 文本 */
function parseOverview(blockText: string): SessionOverview {
  let overallGoal = '';
  let taskLandscape = '';
  let restatement = '';
  let constraints = '';

  for (const line of blockText.split('\n')) {
    const og = fieldValue(line, '整体目标');
    if (og !== null) { overallGoal = og; continue; }
    const tl = fieldValue(line, '任务全景');
    if (tl !== null) { taskLandscape = tl; continue; }
    const rs = fieldValue(line, '复述三要素');
    if (rs !== null) { restatement = rs; continue; }
    const cs = fieldValue(line, '关键约束/假设');
    if (cs !== null) { constraints = cs; continue; }
  }

  // 降级:4 个子项都没匹配到 → flat 文本
  if (!overallGoal && !taskLandscape && !restatement && !constraints) {
    return { overallGoal: blockText.trim(), taskLandscape: '', restatement: '', constraints: '' };
  }
  return { overallGoal, taskLandscape, restatement, constraints };
}

// --- 落盘交付区解析 ---

/** 从 body 提取落盘交付区(## 落盘交付 到文末或下一个 ## ) */
function parseLanding(body: string): LandingDelivery | undefined {
  // m5 修复:贪婪匹配吃到末尾,无 $ 锚定(避免尾随空行截断)
  const landingMatch = body.match(/##\s*落盘交付\s*\n([\s\S]*)/);
  if (!landingMatch) return undefined;

  const landingBody = landingMatch[1] ?? '';
  // 按 ### 子节切分
  const sectionRe = /###\s+(.+?)\n([\s\S]*?)(?=\n###\s|$)/g;
  const sections: { title: string; content: string }[] = [];
  let sm: RegExpExecArray | null;
  while ((sm = sectionRe.exec(landingBody)) !== null) {
    sections.push({ title: (sm[1] ?? '').trim(), content: (sm[2] ?? '').trim() });
  }

  const goalRecap: GoalRecap = { planned: '', actual: '', deviation: '' };
  let doneWhat = '';
  const changedFiles: ChangedFile[] = [];
  const keyDecisions: string[] = [];
  let verificationResult = '';
  let notes = '';

  for (const sec of sections) {
    const title = sec.title;
    if (title.includes('目标回扣')) {
      parseGoalRecapSection(sec.content, goalRecap);
    } else if (title.includes('做了什么')) {
      doneWhat = sec.content;
    } else if (title.includes('改动文件')) {
      parseChangedFilesSection(sec.content, changedFiles);
    } else if (title.includes('关键决策')) {
      // 落盘级关键决策(纯字符串,每行一条)
      for (const line of sec.content.split('\n')) {
        const trimmed = line.trim();
        if (trimmed) keyDecisions.push(trimmed.replace(/^\d+\.\s*/, ''));
      }
    } else if (title.includes('验证结果')) {
      verificationResult = sec.content;
    } else if (title.includes('需注意')) {
      notes = sec.content;
    }
  }

  return { goalRecap, doneWhat, changedFiles, keyDecisions, verificationResult, notes };
}

/** 解析目标回扣子节 */
function parseGoalRecapSection(content: string, target: GoalRecap): void {
  for (const line of content.split('\n')) {
    const plannedMatch = line.match(/原计划目标\s*[:：]\s*(.+)$/);
    if (plannedMatch) { target.planned = (plannedMatch[1] ?? '').trim(); continue; }
    const actualMatch = line.match(/实际交付\s*[:：]\s*(.+)$/);
    if (actualMatch) { target.actual = (actualMatch[1] ?? '').trim(); continue; }
    const devMatch = line.match(/偏差\s*[:：]\s*(.+)$/);
    if (devMatch) { target.deviation = (devMatch[1] ?? '').trim(); continue; }
  }
}

/** 解析改动文件子节 */
function parseChangedFilesSection(content: string, target: ChangedFile[]): void {
  for (const line of content.split('\n')) {
    // - `<path>` — <改动说明>  或  - <path> — <note>
    const m = line.match(/^\s*-\s*[`"]?(.+?)[`"]?\s*(?:—|->|：|:)\s*(.+)$/);
    if (m) {
      target.push({ path: (m[1] ?? '').trim(), note: (m[2] ?? '').trim() });
    }
  }
}

// --- Phase 常量 ---

const PHASES: Phase[] = ['理解', '规划', '执行', '验证', '落盘'];

function isPhaseName(s: string): s is Phase {
  return (PHASES as string[]).includes(s.trim());
}

// --- 分块解析辅助 ---

/**
 * 从 phaseBody 提取结构化关键问题(多条,每行一条)。
 * 格式:<问题> | 影响: <影响> | 解决: <如何>
 */
function extractKeyIssues(phaseBody: string): KeyIssue[] {
  const issues: KeyIssue[] = [];
  for (const line of phaseBody.split('\n')) {
    const fv = fieldValue(line, '关键问题');
    if (fv !== null && fv !== '') {
      issues.push(parseKeyIssue(fv));
    }
  }
  return issues;
}

/**
 * 从 phaseBody 提取结构化关键决策(多条,每行一条)。
 * 格式:选 <A> | 备选 <B,C> | 理由 <为什么>
 */
function extractKeyDecisions(phaseBody: string): KeyDecision[] {
  const decisions: KeyDecision[] = [];
  for (const line of phaseBody.split('\n')) {
    const fv = fieldValue(line, '关键决策');
    if (fv !== null && fv !== '') {
      decisions.push(parseKeyDecision(fv));
    }
  }
  return decisions;
}

/**
 * 解析单个 phase 块。
 * 分块解析模式:多行块(compliance/verification)用专用块解析器,
 * 单行字段用 fieldValue,flags 用多行扫描。
 */
function parsePhaseBlock(phaseBody: string, phaseName: Phase): TaskdocPhase {
  let startIdx = 0, endIdx = 0, messageCount = 0;
  let toolCalls: ToolCallStat[] = [];
  let thinking = '';
  let harnessValue = '';

  for (const line of phaseBody.split('\n')) {
    const region = fieldValue(line, '区间');
    if (region !== null) {
      const b = parseBoundary(region);
      startIdx = b.startIdx; endIdx = b.endIdx; messageCount = b.messageCount;
      continue;
    }
    const tools = fieldValue(line, '工具调用');
    if (tools !== null) { toolCalls = parseToolCalls(tools); continue; }
    const th = fieldValue(line, 'thinking');
    if (th !== null) { thinking = th; continue; }
    const hv = fieldValue(line, 'harness价值');
    if (hv !== null) { harnessValue = hv; continue; }
  }

  // 多行块字段:compliance / verification
  const compliance = parseComplianceBlock(phaseBody);
  const verification = parseVerificationBlock(phaseBody);

  // | 分隔字段:keyIssues / keyDecisions
  const keyIssues = extractKeyIssues(phaseBody);
  const keyDecisions = extractKeyDecisions(phaseBody);

  // flags 多行扫描
  const flags = parseFlags(phaseBody);

  return {
    phase: phaseName,
    startIdx,
    endIdx,
    messageCount,
    toolCalls,
    thinking,
    harnessValue,
    keyIssues,
    keyDecisions,
    compliance,
    // verification 仅验证阶段有意义,但解析器不强制(读到就解析)
    verification,
    flags,
  };
}

// --- 主解析函数 ---

/**
 * 解析 taskdoc markdown → Taskdoc。容错:格式漂移时尽量提取,严重错误返回 null。
 * 永远不抛异常(字段级错误降级为默认值)。
 */
export function parseTaskdoc(markdown: string): Taskdoc | null {
  if (!markdown || !markdown.trim()) return null;

  // frontmatter
  const fmMatch = markdown.match(/^---\n([\s\S]*?)\n---\n/);
  const meta: TaskdocMeta = {
    session: '',
    project: '',
    generated: '',
    source: '',
    messageCount: 0,
    generator: '',
  };
  if (fmMatch) {
    const fm = fmMatch[1] ?? '';
    meta.session = extractFrontmatterField(fm, 'session');
    meta.project = extractFrontmatterField(fm, 'project');
    meta.generated = extractFrontmatterField(fm, 'generated');
    meta.source = extractFrontmatterField(fm, 'source');
    meta.generator = extractFrontmatterField(fm, 'generator');
    const mc = extractFrontmatterField(fm, 'messageCount');
    meta.messageCount = mc ? parseInt(mc, 10) || 0 : 0;
    // relatedSessions: [uuid1, uuid2] 解析为数组
    const rs = extractFrontmatterField(fm, 'relatedSessions');
    if (rs) {
      const arr = rs.replace(/[\][]/g, '').split(',').map((s) => s.trim()).filter((s) => s.length > 0);
      if (arr.length > 0) meta.relatedSessions = arr;
    }
  }

  const body = fmMatch ? markdown.slice(fmMatch[0].length) : markdown;

  // Session 概述(## Session 概述 到 下一个 ## 或 文末)
  const overviewMatch = body.match(/##\s*Session 概述\s*\n([\s\S]*?)(?=\n##\s|$)/);
  const overview = overviewMatch ? parseOverview(overviewMatch[1] ?? '') : parseOverview('');

  // Session 元观察(## Session 元观察 到 下一个 ## 或 文末)
  const metaObsMatch = body.match(/##\s*Session 元观察\s*\n([\s\S]*?)(?=\n##\s|$)/);
  const metaObservation = metaObsMatch ? (metaObsMatch[1] ?? '').trim() : undefined;

  // 落盘交付区(## 落盘交付 到文末)
  const landing = parseLanding(body);

  // 任务列表:按 ### Task N 切分
  const taskHeaderRe = /###\s*Task\s+\d+\s*:\s*(.+?)\n/g;
  const taskHeaders: { title: string; start: number }[] = [];
  let hm: RegExpExecArray | null;
  while ((hm = taskHeaderRe.exec(body)) !== null) {
    taskHeaders.push({ title: (hm[1] ?? '').trim(), start: hm.index });
  }

  const tasks: TaskdocTask[] = [];
  for (let i = 0; i < taskHeaders.length; i++) {
    const th = taskHeaders[i]!;
    const taskBody = body.slice(th.start, i + 1 < taskHeaders.length ? taskHeaders[i + 1]!.start : body.length);

    // task 级字段
    let startIdx = 0, endIdx = 0, messageCount = 0;
    let compactBreaks: number[] = [];
    let summary = '';
    const phases: TaskdocPhase[] = [];

    // 在 phases 标记之前的部分解析 task 级字段
    const phasesSplit = taskBody.split(/\n-\s*\*\*phases\*\*/);
    const taskHeaderPart = phasesSplit[0] ?? taskBody;
    const phasesPart = phasesSplit[1] ?? '';

    for (const line of taskHeaderPart.split('\n')) {
      const boundary = fieldValue(line, '边界');
      if (boundary !== null) {
        const b = parseBoundary(boundary);
        startIdx = b.startIdx; endIdx = b.endIdx; messageCount = b.messageCount;
        continue;
      }
      const compact = fieldValue(line, 'compact断点');
      if (compact !== null) { compactBreaks = parseCompactBreaks(compact); continue; }
      const sum = fieldValue(line, '摘要');
      if (sum !== null) { summary = sum; continue; }
    }

    // phases:按 #### 阶段N: 切分
    const phaseHeaderRe = /####\s*阶段\d+\s*:\s*(.+?)\n/g;
    const phaseHeaders: { phase: string; start: number }[] = [];
    let pm: RegExpExecArray | null;
    while ((pm = phaseHeaderRe.exec(phasesPart)) !== null) {
      phaseHeaders.push({ phase: (pm[1] ?? '').trim(), start: pm.index });
    }

    for (let j = 0; j < phaseHeaders.length; j++) {
      const ph = phaseHeaders[j]!;
      if (!isPhaseName(ph.phase)) continue;
      const phaseBody = phasesPart.slice(
        ph.start,
        j + 1 < phaseHeaders.length ? phaseHeaders[j + 1]!.start : phasesPart.length,
      );
      phases.push(parsePhaseBlock(phaseBody, ph.phase));
    }

    tasks.push({ title: th.title, startIdx, endIdx, messageCount, compactBreaks, summary, phases });
  }

  if (tasks.length === 0 && !overview.overallGoal && !landing) return null;
  const result: Taskdoc = { meta, overview, tasks };
  if (metaObservation) result.metaObservation = metaObservation;
  if (landing) result.landing = landing;
  return result;
}
