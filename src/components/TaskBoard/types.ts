/**
 * Task Board 类型定义
 *
 * v4 重构后只保留 Phase 类型(从 parseTaskdoc 导入,这里 re-export 供组件用)。
 * 启发式管道(MessageTag/PhaseSegment/SessionTask/HarnessUsage)已废弃删除。
 * HarnessBadges 组件也废弃(v4 用 PhaseFlags 8 布尔 + skillUsed 替代 HarnessUsage)。
 *
 * Phase 统一从 parseTaskdoc.ts 导入,此文件仅做 re-export 避免循环依赖。
 */

export type { Phase } from './helpers/parseTaskdoc';
