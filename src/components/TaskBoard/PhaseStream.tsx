/**
 * PhaseStream - 卡内阶段流组件
 *
 * 每个阶段渲染为折叠容器:
 * - 阶段标签(语义色) + flags badge(hasCritic/hasUserInterruption/inferred)
 * - 工具调用 badge(Bash×3, Edit×5 ...)
 * - harness 叙事
 * - 关键问题
 * - 关键决策
 * - 消息数 + 跳转
 *
 * 支持两种数据源:
 * 1. TaskdocPhase(taskdoc v2):完整信息密度
 * 2. PhaseSegment(启发式管道):适配后渲染,部分字段缺失
 */

import { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { PhaseSegment, Phase } from './types';
import type { TaskdocPhase, ToolCallStat, KeyIssue, KeyDecision } from './helpers/parseTaskdoc';
import { HarnessBadges } from './HarnessBadges';

/** 阶段 → 语义色映射(Tailwind class) */
const PHASE_COLORS: Record<Phase, string> = {
  '理解': 'bg-blue-500',
  '规划': 'bg-violet-500',
  '执行': 'bg-amber-500',
  '验证': 'bg-emerald-500',
  '落盘': 'bg-slate-500',
};

/** 阶段 → 文字色映射 */
const PHASE_TEXT_COLORS: Record<Phase, string> = {
  '理解': 'text-blue-500',
  '规划': 'text-violet-500',
  '执行': 'text-amber-500',
  '验证': 'text-emerald-500',
  '落盘': 'text-slate-500',
};

/** 统一的 phase 渲染数据(适配新旧模型) */
interface PhaseRenderData {
  phase: Phase;
  startIdx: number;
  endIdx: number;
  messageCount: number;
  leadUuid: string;
  inferred?: boolean;
  /** 新模型独有 */
  toolCalls?: ToolCallStat[];
  harnessValue?: string;
  keyIssues?: KeyIssue[];
  keyDecisions?: KeyDecision[];
  hasCritic?: boolean;
  hasUserInterruption?: boolean;
  /** 旧模型独有 */
  summary?: string;
  harness?: PhaseSegment['harness'];
}

/** 从 TaskdocPhase 转为渲染数据 */
function fromTaskdocPhase(p: TaskdocPhase): PhaseRenderData {
  return {
    phase: p.phase,
    startIdx: p.startIdx,
    endIdx: p.endIdx,
    messageCount: p.messageCount,
    leadUuid: p.flags.leadUuid,
    inferred: p.flags.inferred,
    toolCalls: p.toolCalls,
    harnessValue: p.harnessValue,
    keyIssues: p.keyIssues,
    keyDecisions: p.keyDecisions,
    hasCritic: p.flags.hasCritic,
    hasUserInterruption: p.flags.hasUserInterruption,
  };
}

/** 从 PhaseSegment 转为渲染数据 */
function fromPhaseSegment(s: PhaseSegment): PhaseRenderData {
  return {
    phase: s.phase,
    startIdx: s.startIdx,
    endIdx: s.endIdx,
    messageCount: s.messageCount,
    leadUuid: s.leadUuid,
    inferred: s.inferred,
    summary: s.summary,
    harness: s.harness,
  };
}

/** 工具调用 badge 行 */
function ToolCallBadges({ calls }: { calls: ToolCallStat[] }) {
  if (calls.length === 0) return null;
  return (
    <div className="flex items-center gap-1 flex-wrap">
      {calls.map((tc) => (
        <span
          key={tc.name}
          className="inline-flex items-center gap-0.5 text-xs bg-gray-100 text-gray-700 rounded px-1.5 py-0.5"
        >
          <span className="font-medium">{tc.name}</span>
          <span className="text-gray-400">×{tc.count}</span>
        </span>
      ))}
    </div>
  );
}

/** 单个阶段折叠容器 */
function PhaseContainer({
  data,
  onNavigate,
}: {
  data: PhaseRenderData;
  onNavigate: (uuid: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  const handleClick = useCallback(() => {
    onNavigate(data.leadUuid);
  }, [onNavigate, data.leadUuid]);

  const handleToggle = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setOpen((prev) => !prev);
  }, []);

  return (
    <div className="border border-gray-200 rounded-md mb-2 last:mb-0">
      {/* 头部:阶段标签 + flags + 消息数 + 折叠按钮 */}
      <div
        className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-gray-50 rounded-t-md transition-colors"
        onClick={handleToggle}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleToggle(e as unknown as React.MouseEvent); }}
        aria-expanded={open}
      >
        {/* 阶段圆点 */}
        <div className={`w-2.5 h-2.5 rounded-full shrink-0 ${data.inferred ? 'border-2 border-dashed ' + PHASE_COLORS[data.phase] : PHASE_COLORS[data.phase]}`} />

        {/* 阶段名 */}
        <span className={`text-xs font-medium ${PHASE_TEXT_COLORS[data.phase]} ${data.inferred ? 'italic' : ''}`}>
          {data.phase}
        </span>

        {/* 消息数 */}
        <span className="text-xs text-gray-400">
          {t('session.taskBoard.phaseMsgCount', { count: data.messageCount })}
        </span>

        {/* flags(紧凑) */}
        {data.hasCritic && <span className="text-xs bg-violet-100 text-violet-700 rounded px-1 py-0.5">critic</span>}
        {data.hasUserInterruption && <span className="text-xs bg-amber-100 text-amber-700 rounded px-1 py-0.5">⚡</span>}

        {/* 折叠箭头 */}
        <span className="ml-auto text-gray-400 text-xs">{open ? '▾' : '▸'}</span>
      </div>

      {/* 展开内容 */}
      {open && (
        <div className="px-3 pb-3 space-y-2 border-t border-gray-100">
          {/* 工具调用 */}
          {data.toolCalls && data.toolCalls.length > 0 && (
            <div>
              <span className="text-xs text-gray-500 font-medium">{t('session.taskBoard.toolCallsLabel')}</span>
              <div className="mt-1">
                <ToolCallBadges calls={data.toolCalls} />
              </div>
            </div>
          )}

          {/* harness 叙事 */}
          {data.harnessValue && data.harnessValue !== '无显著' && (
            <div>
              <span className="text-xs text-gray-500 font-medium">{t('session.taskBoard.harnessValueLabel')}</span>
              <p className="text-xs text-gray-700 mt-0.5 leading-relaxed">{data.harnessValue}</p>
            </div>
          )}

          {/* 关键问题 */}
          {data.keyIssues && data.keyIssues.length > 0 && (
            <div>
              <span className="text-xs text-gray-500 font-medium">{t('session.taskBoard.keyIssuesLabel')}</span>
              <ul className="mt-0.5 space-y-0.5">
                {data.keyIssues.map((ki, i) => (
                  <li key={i} className="text-xs text-red-600 flex items-start gap-1">
                    <span className="shrink-0">⚠</span>
                    <span>
                      {ki.issue}
                      {ki.impact && <span className="text-gray-500"> | 影响: {ki.impact}</span>}
                      {ki.resolved && <span className="text-emerald-600"> | 解决: {ki.resolved}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* 关键决策 */}
          {data.keyDecisions && data.keyDecisions.length > 0 && (
            <div>
              <span className="text-xs text-gray-500 font-medium">{t('session.taskBoard.keyDecisionsLabel')}</span>
              <ul className="mt-0.5 space-y-0.5">
                {data.keyDecisions.map((kd, i) => (
                  <li key={i} className="text-xs text-gray-700 flex items-start gap-1">
                    <span className="shrink-0 text-violet-500">◆</span>
                    <span>
                      {kd.chosen}
                      {kd.alternatives && <span className="text-gray-400"> | 备选: {kd.alternatives}</span>}
                      {kd.reason && <span className="text-gray-500"> | 理由: {kd.reason}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* 旧模型:summary + harness */}
          {data.summary && (
            <p className="text-sm text-gray-700">{data.summary}</p>
          )}
          {data.harness && (
            <HarnessBadges harness={data.harness} />
          )}

          {/* 跳转按钮 */}
          <button
            className="text-xs text-blue-500 hover:text-blue-700 transition-colors"
            onClick={handleClick}
          >
            {t('session.taskBoard.jumpToPhaseStart')}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * 阶段流:折叠容器列表。
 * 支持 TaskdocPhase[](新) 和 PhaseSegment[](旧) 两种输入。
 */
export function PhaseStream({
  taskdocPhases,
  phases,
  onNavigate,
}: {
  taskdocPhases?: TaskdocPhase[];
  phases?: PhaseSegment[];
  onNavigate: (uuid: string) => void;
}) {
  // 统一转为渲染数据
  const renderData: PhaseRenderData[] = taskdocPhases
    ? taskdocPhases.map(fromTaskdocPhase)
    : (phases ?? []).map(fromPhaseSegment);

  if (renderData.length === 0) return null;

  return (
    <div className="space-y-0">
      {renderData.map((d, i) => (
        <PhaseContainer
          key={`${d.phase}-${d.startIdx}-${i}`}
          data={d}
          onNavigate={onNavigate}
        />
      ))}
    </div>
  );
}
