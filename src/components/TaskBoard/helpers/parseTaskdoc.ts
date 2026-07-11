/**
 * taskdoc v2 解析器
 *
 * 输入:taskdoc markdown 字符串(后端 read_taskdoc 返回)
 * 输出:{ overview, tasks: TaskdocTask[] }
 *
 * taskdoc v2 结构(见 .planning/taskdocs/_schema/SCHEMA.md):
 * - frontmatter: session/project/generated/source/messageCount/generator
 * - # Session 任务线 → ## Session 概述 → ## 任务列表 → ### Task N
 * - 每个 Task: 边界/compact断点/摘要/phases[]
 * - 每个 Phase: 区间/工具调用/harness价值/关键问题/关键决策/flags
 *
 * 解析容错:格式漂移时尽量提取已知字段,未知行跳过而非报错。
 * 看板消费此输出;无 taskdoc 时看板走空状态(不 fallback 规则填语义字段)。
 */

/** 五阶段方法论 */
export type Phase = '理解' | '规划' | '执行' | '验证' | '落盘';

/** 工具调用统计(纯计数,无 note) */
export interface ToolCallStat {
  name: string;
  count: number;
}

/** taskdoc v2 阶段详情(每个折叠容器) */
export interface TaskdocPhase {
  phase: Phase;
  startIdx: number;
  endIdx: number;
  messageCount: number;
  toolCalls: ToolCallStat[];
  /** harness 叙事(含规范遵守)。无则空字符串 */
  harnessValue: string;
  /** 关键问题。无则空数组 */
  keyIssues: string[];
  /** 关键决策。无则空数组 */
  keyDecisions: string[];
  inferred: boolean;
  hasCritic: boolean;
  hasUserInterruption: boolean;
  /** 段首消息 uuid,看板跳转。无则空字符串 */
  leadUuid: string;
}

/** taskdoc v2 任务 */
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
}

/** 解析结果 */
export interface Taskdoc {
  meta: TaskdocMeta;
  overview: string;
  tasks: TaskdocTask[];
}

// --- 正则 ---

/** 字符串工具:提取字段值 */
function extractFrontmatterField(fm: string, key: string): string {
  const re = new RegExp(`^${key}:\\s*(.+?)\\s*$`, 'm');
  const m = fm.match(re);
  return m ? m[1].trim() : '';
}

/** 解析 "msg 6 - 1095 (1090 条)" → { start, end, count } */
function parseBoundary(text: string): { startIdx: number; endIdx: number; messageCount: number } {
  // msg <s> - <e> (<n> 条)
  const m = text.match(/msg\s+(\d+)\s*-\s*(\d+)\s*\((\d+)\s*条\)/);
  if (m) {
    return {
      startIdx: parseInt(m[1], 10),
      endIdx: parseInt(m[2], 10),
      messageCount: parseInt(m[3], 10),
    };
  }
  // 退化:只匹配数字
  const nums = text.match(/\d+/g) ?? [];
  if (nums.length >= 3) {
    return {
      startIdx: parseInt(nums[0], 10),
      endIdx: parseInt(nums[1], 10),
      messageCount: parseInt(nums[2], 10),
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

/** 解析工具调用 "Bash×3, Edit×5, Agent×2" → [{name, count}] */
function parseToolCalls(text: string): ToolCallStat[] {
  const stats: ToolCallStat[] = [];
  // 匹配 Name×N 或 Name×N(子类型说明,忽略括号内容)
  const re = /([A-Za-z_][A-Za-z0-9_]*)\s*[×x]\s*(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    stats.push({ name: m[1], count: parseInt(m[2], 10) });
  }
  return stats;
}

/** 解析 flags 行 "inferred=T, hasCritic=F, hasUserInterruption=F, leadUuid=abc" */
function parseFlags(text: string): {
  inferred: boolean;
  hasCritic: boolean;
  hasUserInterruption: boolean;
  leadUuid: string;
} {
  const get = (key: string): string => {
    const re = new RegExp(`${key}\\s*=\\s*(\\S+)`);
    const m = text.match(re);
    return m ? m[1].trim() : '';
  };
  const toBool = (v: string): boolean => v.toLowerCase().startsWith('t') || v === 'true' || v === '1';
  return {
    inferred: toBool(get('inferred')),
    hasCritic: toBool(get('hasCritic')),
    hasUserInterruption: toBool(get('hasUserInterruption')),
    leadUuid: get('leadUuid'),
  };
}

/** 取 **bold**: 后的值,trim */
function fieldValue(line: string, key: string): string | null {
  const re = new RegExp(`\\*\\*${key}\\*\\*\\s*:\\s*(.*)$`);
  const m = line.match(re);
  return m ? m[1].trim() : null;
}

const PHASES: Phase[] = ['理解', '规划', '执行', '验证', '落盘'];

function isPhaseName(s: string): s is Phase {
  return (PHASES as string[]).includes(s.trim());
}

/**
 * 解析 taskdoc markdown → Taskdoc。容错:格式漂移时尽量提取,严重错误返回 null。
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
    const fm = fmMatch[1]!;
    meta.session = extractFrontmatterField(fm, 'session');
    meta.project = extractFrontmatterField(fm, 'project');
    meta.generated = extractFrontmatterField(fm, 'generated');
    meta.source = extractFrontmatterField(fm, 'source');
    meta.generator = extractFrontmatterField(fm, 'generator');
    const mc = extractFrontmatterField(fm, 'messageCount');
    meta.messageCount = mc ? parseInt(mc, 10) || 0 : 0;
  }

  const body = fmMatch ? markdown.slice(fmMatch[0].length) : markdown;

  // Session 概述(## Session 概述 到 下一个 ## 或 文末)
  const overviewMatch = body.match(/##\s*Session 概述\s*\n([\s\S]*?)(?=\n##\s|$)/);
  const overview = overviewMatch ? overviewMatch[1]!.trim() : '';

  // 任务列表:按 ### Task N 切分
  const taskHeaderRe = /###\s*Task\s+\d+\s*:\s*(.+?)\n/g;
  const taskHeaders: { title: string; start: number }[] = [];
  let hm: RegExpExecArray | null;
  while ((hm = taskHeaderRe.exec(body)) !== null) {
    taskHeaders.push({ title: hm[1]!.trim(), start: hm.index });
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
        startIdx = b.startIdx;
        endIdx = b.endIdx;
        messageCount = b.messageCount;
        continue;
      }
      const compact = fieldValue(line, 'compact断点');
      if (compact !== null) {
        compactBreaks = parseCompactBreaks(compact);
        continue;
      }
      const sum = fieldValue(line, '摘要');
      if (sum !== null) {
        summary = sum;
        continue;
      }
    }

    // phases:按 #### 阶段N: 切分
    const phaseHeaderRe = /####\s*阶段\d+\s*:\s*(.+?)\n/g;
    const phaseHeaders: { phase: string; start: number }[] = [];
    let pm: RegExpExecArray | null;
    while ((pm = phaseHeaderRe.exec(phasesPart)) !== null) {
      phaseHeaders.push({ phase: pm[1]!.trim(), start: pm.index });
    }

    for (let j = 0; j < phaseHeaders.length; j++) {
      const ph = phaseHeaders[j]!;
      if (!isPhaseName(ph.phase)) continue;
      const phaseBody = phasesPart.slice(
        ph.start,
        j + 1 < phaseHeaders.length ? phaseHeaders[j + 1]!.start : phasesPart.length,
      );

      let pStart = 0, pEnd = 0, pCount = 0;
      let toolCalls: ToolCallStat[] = [];
      let harnessValue = '';
      const keyIssues: string[] = [];
      const keyDecisions: string[] = [];
      let flags = { inferred: false, hasCritic: false, hasUserInterruption: false, leadUuid: '' };

      for (const line of phaseBody.split('\n')) {
        const region = fieldValue(line, '区间');
        if (region !== null) {
          const b = parseBoundary(region);
          pStart = b.startIdx;
          pEnd = b.endIdx;
          pCount = b.messageCount;
          continue;
        }
        const tools = fieldValue(line, '工具调用');
        if (tools !== null) {
          toolCalls = parseToolCalls(tools);
          continue;
        }
        const hv = fieldValue(line, 'harness价值');
        if (hv !== null) {
          harnessValue = hv;
          continue;
        }
        const ki = fieldValue(line, '关键问题');
        if (ki !== null) {
          if (ki) keyIssues.push(ki);
          continue;
        }
        const kd = fieldValue(line, '关键决策');
        if (kd !== null) {
          if (kd) keyDecisions.push(kd);
          continue;
        }
        const fl = fieldValue(line, 'flags');
        if (fl !== null) {
          flags = parseFlags(fl);
          continue;
        }
      }

      phases.push({
        phase: ph.phase,
        startIdx: pStart,
        endIdx: pEnd,
        messageCount: pCount,
        toolCalls,
        harnessValue,
        keyIssues,
        keyDecisions,
        inferred: flags.inferred,
        hasCritic: flags.hasCritic,
        hasUserInterruption: flags.hasUserInterruption,
        leadUuid: flags.leadUuid,
      });
    }

    tasks.push({
      title: th.title,
      startIdx,
      endIdx,
      messageCount,
      compactBreaks,
      summary,
      phases,
    });
  }

  if (tasks.length === 0 && !overview) return null;
  return { meta, overview, tasks };
}
