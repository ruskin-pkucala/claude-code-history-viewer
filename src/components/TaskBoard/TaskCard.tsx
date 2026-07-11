/**
 * TaskCard - 任务卡组件
 *
 * 展示:summary(标题) + 经历阶段徽标 + HarnessBadges + 置信度。
 * 点卡片展开/折叠内嵌 PhaseStream;点标题区跳转消息流。
 * 设计依据见 task_plan.md Step4「TaskCard」节。
 */

import { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { SessionTask, Phase } from './types';
import type { TaskdocPhase } from './helpers/parseTaskdoc';
import { LOW_CONFIDENCE_MSG_THRESHOLD } from './types';
import { HarnessBadges } from './HarnessBadges';
import { PhaseStream } from './PhaseStream';

/** 阶段 → 语义色(小圆点用) */
const PHASE_DOT_COLORS: Record<Phase, string> = {
  '理解': 'bg-blue-500',
  '规划': 'bg-violet-500',
  '执行': 'bg-amber-500',
  '验证': 'bg-emerald-500',
  '落盘': 'bg-slate-500',
};

/** 提取任务经历过的阶段(去重,保持出现顺序) */
function extractVisitedPhases(phases: SessionTask['phases']): Phase[] {
  const seen = new Set<Phase>();
  const result: Phase[] = [];
  for (const p of phases) {
    if (!seen.has(p.phase)) {
      seen.add(p.phase);
      result.push(p.phase);
    }
  }
  return result;
}

/** 置信度徽标 */
function ConfidenceBadge({ confidence }: { confidence: SessionTask['confidence'] }) {
  const { t } = useTranslation();
  if (confidence === 'high') return null;

  const isLow = confidence === 'low';
  const colorClass = isLow ? 'text-red-600 bg-red-50' : 'text-amber-600 bg-amber-50';
  const label = isLow ? t('session.taskBoard.lowConfidence') : t('session.taskBoard.mediumConfidence');

  return (
    <span className={`inline-flex items-center gap-1 text-xs rounded px-1.5 py-0.5 ${colorClass}`}>
      <span>{'⚠'}</span>
      <span>{label}</span>
    </span>
  );
}

/** 经历阶段徽标行:小圆点+文字 */
function PhaseBadges({ phases }: { phases: SessionTask['phases'] }) {
  const visited = extractVisitedPhases(phases);
  if (visited.length === 0) return null;

  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      {visited.map((phase) => (
        <span key={phase} className="inline-flex items-center gap-1 text-xs text-gray-600">
          <span className={`w-2 h-2 rounded-full ${PHASE_DOT_COLORS[phase]}`} />
          <span>{phase}</span>
        </span>
      ))}
    </div>
  );
}

/**
 * 任务卡。点卡片展开/折叠 PhaseStream;点标题区跳转。
 */
export function TaskCard({
  task,
  taskdocPhases,
  onNavigate,
}: {
  task: SessionTask;
  /** taskdoc v2 阶段数据(有则优先于 task.phases) */
  taskdocPhases?: TaskdocPhase[];
  onNavigate: (uuid: string) => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);

  const handleTitleClick = useCallback(() => {
    onNavigate(task.leadUuid);
  }, [onNavigate, task.leadUuid]);

  const handleCardClick = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  // low 置信度且消息数超阈值时的额外警告
  const showLowWarning =
    task.confidence === 'low' && task.messageCount > LOW_CONFIDENCE_MSG_THRESHOLD;

  return (
    <div className="bg-white rounded-lg shadow-sm border border-gray-200 hover:shadow-md transition-shadow">
      {/* 标题区:可点击跳转 */}
      <div
        className="px-4 pt-3 pb-2 cursor-pointer hover:bg-gray-50 rounded-t-lg transition-colors"
        onClick={handleTitleClick}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleTitleClick(); }}
        aria-label={t('session.taskBoard.jumpToTask', { summary: task.summary })}
      >
        <h3 className="text-sm font-medium text-gray-900 line-clamp-2">{task.summary}</h3>
      </div>

      {/* 卡片体:点击展开/折叠 */}
      <div
        className="px-4 pb-3 cursor-pointer"
        onClick={handleCardClick}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleCardClick(); }}
        aria-expanded={expanded}
        aria-label={expanded ? t('session.taskBoard.collapseTask') : t('session.taskBoard.expandTask')}
      >
        {/* 元信息行 */}
        <div className="flex items-center gap-2 flex-wrap mt-1">
          <span className="text-xs text-gray-400">{t('session.taskBoard.messageCount', { count: task.messageCount })}</span>
          <ConfidenceBadge confidence={task.confidence} />
        </div>

        {/* 阶段徽标 */}
        <div className="mt-2">
          <PhaseBadges phases={task.phases} />
        </div>

        {/* harness 徽标 */}
        <div className="mt-2">
          <HarnessBadges harness={task.harness} />
        </div>

        {/* low 置信度 + 大消息数警告 */}
        {showLowWarning && (
          <p className="text-xs text-red-500 mt-2">
            {t('session.taskBoard.mayContainMultipleTasks')}
          </p>
        )}

        {/* 无阶段声明兜底 */}
        {task.phases.length === 0 && (
          <p className="text-xs text-gray-400 mt-2">
            {t('session.taskBoard.noPhaseSuggestion')}
          </p>
        )}

        {/* 展开的 PhaseStream */}
        {expanded && (taskdocPhases && taskdocPhases.length > 0 || task.phases.length > 0) && (
          <div className="mt-3" onClick={(e) => e.stopPropagation()}>
            <PhaseStream taskdocPhases={taskdocPhases} phases={task.phases} onNavigate={onNavigate} />
          </div>
        )}
      </div>
    </div>
  );
}
