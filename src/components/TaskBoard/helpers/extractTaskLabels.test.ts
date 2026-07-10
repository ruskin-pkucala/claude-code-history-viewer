/**
 * extractTaskLabels 单元测试
 *
 * 测试用例覆盖:phase 提取(含变体/非 assistant)、toolSignals(agent/skill/write/slash/
 * askUserQuestion/mcpBasicMemory/commit)、isRealUserTurn、timeGapMin、空数组、容错。
 */

import { describe, it, expect } from 'vitest';
import { extractTaskLabels } from './extractTaskLabels';
import type { ClaudeAssistantMessage, ClaudeUserMessage, ContentItem, ToolUseContent } from '@/types';

// ============================================================================
// 工厂函数
// ============================================================================

const BASE_TS = '2025-06-26T10:00:00.000Z';

function makeAssistant(overrides: Partial<ClaudeAssistantMessage> = {}): ClaudeAssistantMessage {
  return {
    type: 'assistant',
    role: 'assistant',
    uuid: 'test-uuid',
    sessionId: 'test-session',
    timestamp: BASE_TS,
    content: [],
    ...overrides,
  };
}

function makeUser(overrides: Partial<ClaudeUserMessage> = {}): ClaudeUserMessage {
  return {
    type: 'user',
    role: 'user',
    uuid: 'test-uuid',
    sessionId: 'test-session',
    timestamp: BASE_TS,
    content: '',
    ...overrides,
  };
}

function textBlock(text: string): ContentItem {
  return { type: 'text', text } as ContentItem;
}

function toolUseBlock(name: string, input: Record<string, unknown> = {}, id = 'toolu-1'): ToolUseContent {
  return { type: 'tool_use', id, name, input };
}

// ============================================================================
// 测试
// ============================================================================

describe('extractTaskLabels', () => {

  // --- 空数组 ---
  it('空数组返回空数组', () => {
    expect(extractTaskLabels([])).toEqual([]);
  });

  // --- phase 提取 ---
  it('assistant 首个 text block 以 [理解] 开头 → phase===理解', () => {
    const msg = makeAssistant({
      uuid: 'a1',
      content: [textBlock('[理解]\n分析需求中...')],
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].phase).toBe('理解');
  });

  it('assistant 首个 text block 以 [规划阶段] 开头 → phase===规划(变体)', () => {
    const msg = makeAssistant({
      uuid: 'a2',
      content: [textBlock('[规划阶段]\n制定方案中...')],
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].phase).toBe('规划');
  });

  it('assistant 无阶段声明 → phase===null', () => {
    const msg = makeAssistant({
      uuid: 'a3',
      content: [textBlock('正在处理代码...')],
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].phase).toBe(null);
  });

  it('user 消息含 [理解] 文本 → phase===null(不对 user 提 phase)', () => {
    const msg = makeUser({
      uuid: 'u1',
      content: '[理解] 帮我分析这个需求',
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].phase).toBe(null);
  });

  // --- agentType ---
  it('assistant 含 tool_use name=Agent input.subagent_type=critic → agentType===critic', () => {
    const msg = makeAssistant({
      uuid: 'a4',
      content: [
        textBlock('[规划]\n交 critic 审查'),
        toolUseBlock('Agent', { subagent_type: 'critic' }),
      ],
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].toolSignals.agentType).toBe('critic');
  });

  // --- skillName ---
  it('assistant 含 tool_use name=Skill input.skill=planning-with-files → skillName', () => {
    const msg = makeAssistant({
      uuid: 'a5',
      content: [
        textBlock('[规划]\n用 planning-with-files'),
        toolUseBlock('Skill', { skill: 'planning-with-files' }),
      ],
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].toolSignals.skillName).toBe('planning-with-files');
  });

  // --- writtenPath ---
  it('assistant 含 tool_use name=Write input.file_path 含 .planning/ → writtenPath 含 .planning/', () => {
    const msg = makeAssistant({
      uuid: 'a6',
      content: [
        textBlock('[落盘]\n写 plan'),
        toolUseBlock('Write', { file_path: '/proj/.planning/task_plan.md' }),
      ],
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].toolSignals.writtenPath).toContain('.planning/');
  });

  // --- slashCommand ---
  it('user 文本含 <command-name>/handoff → slashCommand===/handoff', () => {
    const msg = makeUser({
      uuid: 'u2',
      content: '<command-message>handoff</command-message>\n<command-name>/handoff</command-name>',
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].toolSignals.slashCommand).toBe('/handoff');
  });

  // --- isRealUserTurn ---
  it('isRealUserTurn:user content 是字符串 "帮我改bug" → true', () => {
    const msg = makeUser({ uuid: 'u3', content: '帮我改bug' });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].isRealUserTurn).toBe(true);
  });

  it('isRealUserTurn:user content 是 array 全 tool_result(无 text block)→ false', () => {
    const msg = makeUser({
      uuid: 'u4',
      content: [
        { type: 'tool_result', tool_use_id: 'tu-1', content: 'result text' } as ContentItem,
      ],
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].isRealUserTurn).toBe(false);
  });

  // --- timeGapMin ---
  it('timeGapMin:两条消息间隔 6 分钟 → 第二条 timeGapMin≈6', () => {
    const msg1 = makeAssistant({ uuid: 'm1', timestamp: '2025-06-26T10:00:00.000Z' });
    const msg2 = makeAssistant({ uuid: 'm2', timestamp: '2025-06-26T10:06:00.000Z' });
    const tags = extractTaskLabels([msg1, msg2]);
    expect(tags[0].timeGapMin).toBe(0); // 首条
    expect(tags[1].timeGapMin).toBeCloseTo(6, 1);
  });

  // --- isCommit ---
  it('isCommit:assistant 含 bash 命令 git commit → isCommit true', () => {
    const msg = makeAssistant({
      uuid: 'a7',
      content: [
        textBlock('[落盘]\n提交代码'),
        toolUseBlock('bash', { command: 'git commit -m "feat: add task board"' }),
      ],
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].toolSignals.isCommit).toBe(true);
  });

  // --- 容错:content 是 Record ---
  it('content 是 Record(非 string/array)→ 不崩,各字段降级', () => {
    const msg = makeAssistant({
      uuid: 'a8',
      content: { weird: 'object' } as unknown as string | ContentItem[],
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].phase).toBe(null);
    expect(tags[0].toolSignals.agentType).toBe(null);
    expect(tags[0].toolSignals.skillName).toBe(null);
    expect(tags[0].toolSignals.writtenPath).toBe(null);
    expect(tags[0].toolSignals.isCommit).toBe(false);
  });

  // --- 补充:isAskUserQuestion ---
  it('assistant 含 AskUserQuestion tool_use → isAskUserQuestion true', () => {
    const msg = makeAssistant({
      uuid: 'a9',
      content: [
        textBlock('[理解]\n需确认方案'),
        toolUseBlock('AskUserQuestion', { question: '用方案A还是B?' }),
      ],
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].toolSignals.isAskUserQuestion).toBe(true);
  });

  // --- 补充:isMcpBasicMemory ---
  it('assistant 含 mcp__basic-memory 前缀 tool_use → isMcpBasicMemory true', () => {
    const msg = makeAssistant({
      uuid: 'a10',
      content: [
        textBlock('[落盘]\n写 memory'),
        toolUseBlock('mcp__basic-memory__bm-remember', { content: 'test' }),
      ],
    });
    const tags = extractTaskLabels([msg]);
    expect(tags[0].toolSignals.isMcpBasicMemory).toBe(true);
  });

  // --- 补充:idx / uuid 正确传递 ---
  it('idx 和 uuid 正确传递', () => {
    const msgs = [
      makeAssistant({ uuid: 'idx-0' }),
      makeAssistant({ uuid: 'idx-1' }),
      makeAssistant({ uuid: 'idx-2' }),
    ];
    const tags = extractTaskLabels(msgs);
    expect(tags[0].idx).toBe(0);
    expect(tags[0].uuid).toBe('idx-0');
    expect(tags[1].idx).toBe(1);
    expect(tags[2].uuid).toBe('idx-2');
  });
});
