/**
 * PhaseStream - 卡内阶段流组件
 *
 * 纵向时间线,每段一行:阶段标签(语义色) + summary + HarnessBadges。
 * 点段 → onNavigate(phase.leadUuid) 跳转到消息流。
 * 设计依据见 task_plan.md Step4「PhaseStream」节。
 */

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { PhaseSegment, Phase } from './types';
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

/** 单个阶段段行 */
function PhaseRow({
  segment,
  onNavigate,
}: {
  segment: PhaseSegment;
  onNavigate: (uuid: string) => void;
}) {
  const { t } = useTranslation();
  const handleClick = useCallback(() => {
    onNavigate(segment.leadUuid);
  }, [onNavigate, segment.leadUuid]);

  return (
    <div
      className="flex items-start gap-2 cursor-pointer hover:bg-gray-50 rounded px-2 py-1.5 transition-colors"
      onClick={handleClick}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleClick(); }}
      aria-label={t('session.taskBoard.jumpToPhase', { phase: segment.phase, summary: segment.summary })}
    >
      {/* 时间线圆点:推断阶段用虚线边框 */}
      <div className="flex flex-col items-center pt-1 shrink-0">
        <div className={`w-2.5 h-2.5 rounded-full ${segment.inferred ? 'border-2 border-dashed ' + PHASE_COLORS[segment.phase] : PHASE_COLORS[segment.phase]}`} />
      </div>

      {/* 内容 */}
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className={`text-xs font-medium ${PHASE_TEXT_COLORS[segment.phase]} ${segment.inferred ? 'italic' : ''}`}>
            {segment.phase}{segment.inferred ? `(${t('session.taskBoard.inferredPhase')})` : ''}
          </span>
          <span className="text-xs text-gray-400">
            {t('session.taskBoard.phaseMsgCount', { count: segment.messageCount })}
          </span>
        </div>
        {segment.summary && (
          <p className="text-sm text-gray-700 truncate mt-0.5">{segment.summary}</p>
        )}
        <div className="mt-1">
          <HarnessBadges harness={segment.harness} />
        </div>
      </div>
    </div>
  );
}

/**
 * 阶段流:纵向时间线,每段一行。
 * phases 为空时不渲染(由 TaskCard 层兜底显示"无阶段声明")。
 */
export function PhaseStream({
  phases,
  onNavigate,
}: {
  phases: PhaseSegment[];
  onNavigate: (uuid: string) => void;
}) {
  if (phases.length === 0) return null;

  return (
    <div className="ml-2 border-l-2 border-gray-200 pl-2 space-y-0.5">
      {phases.map((seg, i) => (
        <PhaseRow key={`${seg.phase}-${seg.startIdx}-${i}`} segment={seg} onNavigate={onNavigate} />
      ))}
    </div>
  );
}
