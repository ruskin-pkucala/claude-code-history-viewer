/**
 * TaskdocDetail - taskdoc v4 详情面板
 *
 * 右详情面板分区:
 * 7a. 报告头(frontmatter:project/generated/session + messageCount + relatedSessions + source 标签)
 * 7b. Session 概述(结构化 4 子项:overallGoal/taskLandscape/restatement/constraints)
 * 7c. 任务流(每个 TaskdocTask 一块,可折叠,内含 phases 折叠容器)
 * 7d. Session 元观察
 * 7e. 落盘交付(目标回扣 + 做了什么 + 改动文件 + 关键决策 + 验证结果 + 需注意)
 */

import { useState, useCallback, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, ExternalLink, Diamond, CheckCircle, ShieldCheck, Lightbulb } from 'lucide-react';
import type {
  Taskdoc,
  TaskdocTask,
  ChangedFile,
} from './helpers/parseTaskdoc';
import { PhaseContainer } from './PhaseStream';
import { cn } from '@/lib/utils';

/** 可折叠区块容器 */
function CollapsibleSection({
  title,
  icon,
  defaultOpen = true,
  children,
}: {
  title: string;
  icon?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const handleToggle = useCallback(() => setOpen((p) => !p), []);
  return (
    <div className="border border-border/50 rounded-lg mb-3">
      <button
        type="button"
        onClick={handleToggle}
        className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-muted/30 rounded-t-lg transition-colors"
        aria-expanded={open}
      >
        {icon}
        <span className="text-sm font-medium text-foreground">{title}</span>
        <ChevronRight className={cn('w-3.5 h-3.5 text-muted-foreground ml-auto transition-transform', open && 'rotate-90')} />
      </button>
      {open && <div className="px-3 pb-3">{children}</div>}
    </div>
  );
}

/** 标签行(label: value) */
function LabeledText({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <div className="flex flex-col gap-0.5 mb-2">
      <span className="text-2xs font-semibold text-muted-foreground">{label}</span>
      <span className="text-xs text-foreground leading-relaxed">{value}</span>
    </div>
  );
}

/** 7a. 报告头 */
function ReportHeader({
  taskdoc,
  onNavigateToPhase,
}: {
  taskdoc: Taskdoc;
  onNavigateToPhase: (leadUuid: string, sessionUuid: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { meta } = taskdoc;

  const handleSessionClick = useCallback(() => {
    if (meta.session) onNavigateToPhase('', meta.session);
  }, [meta.session, onNavigateToPhase]);

  return (
    <div className="mb-4 pb-3 border-b border-border/50">
      <div className="flex items-center gap-2 flex-wrap mb-2">
        {meta.project && (
          <span className="text-xs font-semibold text-foreground bg-muted/50 rounded px-2 py-0.5">{meta.project}</span>
        )}
        {meta.generated && (
          <span className="text-2xs text-muted-foreground">{meta.generated}</span>
        )}
        {meta.source && (
          <span className={cn(
            'text-2xs rounded px-1.5 py-0.5',
            meta.source === 'runtime-landing' ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-700',
          )}>
            {meta.source}
          </span>
        )}
      </div>
      <div className="flex items-center gap-3 flex-wrap text-2xs text-muted-foreground">
        {meta.session && (
          <button
            type="button"
            onClick={handleSessionClick}
            className="inline-flex items-center gap-1 text-blue-500 hover:text-blue-700 transition-colors font-mono"
            title={t('session.taskBoard.jumpToSession', { defaultValue: 'Jump to session' })}
          >
            <ExternalLink className="w-3 h-3" />
            {meta.session.slice(0, 8)}
          </button>
        )}
        {meta.messageCount > 0 && (
          <span>{t('session.taskBoard.messageCount', { count: meta.messageCount, defaultValue: '{{count}} msgs' })}</span>
        )}
        {meta.relatedSessions && meta.relatedSessions.length > 0 && (
          <span className="text-muted-foreground/70">
            {t('session.taskBoard.relatedSessions', { count: meta.relatedSessions.length, defaultValue: '+{{count}} related' })}
          </span>
        )}
      </div>
    </div>
  );
}

/** 7b. Session 概述(结构化 4 子项) */
function OverviewSection({ taskdoc }: { taskdoc: Taskdoc }) {
  const { t } = useTranslation();
  const { overview } = taskdoc;
  if (!overview.overallGoal && !overview.taskLandscape && !overview.restatement && !overview.constraints) return null;

  return (
    <CollapsibleSection
      title={t('session.taskBoard.sessionOverview', { defaultValue: 'Session Overview' })}
      icon={<Lightbulb className="w-3.5 h-3.5 text-blue-500" />}
    >
      <LabeledText label={t('session.taskBoard.overallGoal', { defaultValue: 'Overall Goal' })} value={overview.overallGoal} />
      <LabeledText label={t('session.taskBoard.taskLandscape', { defaultValue: 'Task Landscape' })} value={overview.taskLandscape} />
      <LabeledText label={t('session.taskBoard.restatement', { defaultValue: 'Restatement' })} value={overview.restatement} />
      <LabeledText label={t('session.taskBoard.constraints', { defaultValue: 'Constraints / Assumptions' })} value={overview.constraints} />
    </CollapsibleSection>
  );
}

/** 7c. 单个任务块(含 phases 折叠容器) */
function TaskBlock({
  task,
  sessionUuid,
  onNavigateToPhase,
}: {
  task: TaskdocTask;
  sessionUuid: string;
  onNavigateToPhase: (leadUuid: string, sessionUuid: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const handleToggle = useCallback(() => setOpen((p) => !p), []);

  return (
    <div className="border border-border/50 rounded-lg mb-3">
      {/* 任务头 */}
      <button
        type="button"
        onClick={handleToggle}
        className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-muted/30 rounded-t-lg transition-colors"
        aria-expanded={open}
      >
        <ChevronRight className={cn('w-3.5 h-3.5 text-muted-foreground transition-transform', open && 'rotate-90')} />
        <h3 className="text-sm font-medium text-foreground flex-1">{task.title}</h3>
        <span className="text-2xs text-muted-foreground shrink-0">
          {t('session.taskBoard.taskBoundary', { start: task.startIdx, end: task.endIdx, defaultValue: 'msg {{start}}-{{end}}' })}
        </span>
        {task.messageCount > 0 && (
          <span className="text-2xs text-muted-foreground shrink-0">
            {t('session.taskBoard.messageCount', { count: task.messageCount, defaultValue: '{{count}} msgs' })}
          </span>
        )}
      </button>
      {open && (
        <div className="px-3 pb-3">
          {/* task 级摘要 + compact 断点 */}
          {task.summary && <p className="text-xs text-muted-foreground mb-2 leading-relaxed">{task.summary}</p>}
          {task.compactBreaks.length > 0 && (
            <p className="text-2xs text-muted-foreground/70 mb-2 font-mono">
              {t('session.taskBoard.compactBreaks', { defaultValue: 'compact breaks' })}: {task.compactBreaks.join(', ')}
            </p>
          )}
          {/* phases 折叠容器列表 */}
          {task.phases.length > 0 && (
            <div className="mt-2">
              {task.phases.map((phase, i) => (
                <PhaseContainer
                  key={`${phase.phase}-${phase.startIdx}-${i}`}
                  phase={phase}
                  sessionUuid={sessionUuid}
                  onNavigate={onNavigateToPhase}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 7d. Session 元观察 */
function MetaObservationSection({ taskdoc }: { taskdoc: Taskdoc }) {
  const { t } = useTranslation();
  if (!taskdoc.metaObservation) return null;
  return (
    <CollapsibleSection
      title={t('session.taskBoard.metaObservation', { defaultValue: 'Session Meta-Observation' })}
      icon={<ShieldCheck className="w-3.5 h-3.5 text-slate-500" />}
    >
      <p className="text-xs text-foreground leading-relaxed whitespace-pre-wrap">{taskdoc.metaObservation}</p>
    </CollapsibleSection>
  );
}

/** 7e. 落盘交付 */
function LandingSection({ taskdoc }: { taskdoc: Taskdoc }) {
  const { t } = useTranslation();
  const { landing } = taskdoc;
  if (!landing) return null;

  return (
    <CollapsibleSection
      title={t('session.taskBoard.landing', { defaultValue: 'Landing Delivery' })}
      icon={<CheckCircle className="w-3.5 h-3.5 text-emerald-500" />}
    >
      {/* 目标回扣 */}
      {(landing.goalRecap.planned || landing.goalRecap.actual || landing.goalRecap.deviation) && (
        <div className="mb-3 p-2 bg-muted/20 rounded">
          <span className="text-2xs font-semibold text-muted-foreground block mb-1">
            {t('session.taskBoard.goalRecap', { defaultValue: 'Goal Recap' })}
          </span>
          {landing.goalRecap.planned && (
            <p className="text-xs text-foreground"><span className="text-muted-foreground">{t('session.taskBoard.planned', { defaultValue: 'Planned' })}: </span>{landing.goalRecap.planned}</p>
          )}
          {landing.goalRecap.actual && (
            <p className="text-xs text-foreground"><span className="text-muted-foreground">{t('session.taskBoard.actual', { defaultValue: 'Actual' })}: </span>{landing.goalRecap.actual}</p>
          )}
          {landing.goalRecap.deviation && (
            <p className="text-xs text-foreground"><span className="text-muted-foreground">{t('session.taskBoard.deviation', { defaultValue: 'Deviation' })}: </span>{landing.goalRecap.deviation}</p>
          )}
        </div>
      )}
      {/* 做了什么 */}
      {landing.doneWhat && <LabeledText label={t('session.taskBoard.doneWhat', { defaultValue: 'What was done' })} value={landing.doneWhat} />}
      {/* 改动文件(v4.1: CommitGroup[],批次2 改折叠渲染,这里临时平铺让编译过) */}
      {landing.changedFiles.length > 0 && (
        <div className="mb-2">
          <span className="text-2xs font-semibold text-muted-foreground block mb-1">
            {t('session.taskBoard.changedFiles', { defaultValue: 'Changed Files' })}
          </span>
          <ul className="space-y-0.5">
            {landing.changedFiles.flatMap((cg, gi) =>
              cg.files.map((cf: ChangedFile, fi: number) => (
                <li key={`${gi}-${fi}`} className="text-xs text-foreground flex flex-col">
                  {cg.commit && <span className="text-2xs text-muted-foreground/70 font-mono">{cg.commit}: {cg.message}</span>}
                  <span className="font-mono text-blue-600 dark:text-blue-400">{cf.path}</span>
                  {cf.note && <span className="text-muted-foreground text-2xs">{cf.note}</span>}
                </li>
              )),
            )}
          </ul>
        </div>
      )}
      {/* 关键决策 */}
      {landing.keyDecisions.length > 0 && (
        <div className="mb-2">
          <span className="text-2xs font-semibold text-muted-foreground block mb-1">
            {t('session.taskBoard.keyDecisionsLabel', { defaultValue: 'Key Decisions' })}
          </span>
          <ul className="space-y-0.5">
            {landing.keyDecisions.map((kd, i) => (
              <li key={i} className="text-xs text-foreground flex items-start gap-1">
                <Diamond className="w-3 h-3 text-violet-500 shrink-0 mt-0.5" />
                <span>{kd}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* 验证结果 */}
      {landing.verificationResult && <LabeledText label={t('session.taskBoard.verificationResult', { defaultValue: 'Verification Result' })} value={landing.verificationResult} />}
      {/* 需注意 */}
      {landing.notes && <LabeledText label={t('session.taskBoard.notes', { defaultValue: 'Notes' })} value={landing.notes} />}
    </CollapsibleSection>
  );
}

/**
 * taskdoc 详情面板。
 * 接收解析后的 Taskdoc,渲染 v4 全字段。
 */
export function TaskdocDetail({
  taskdoc,
  onNavigateToPhase,
}: {
  taskdoc: Taskdoc;
  onNavigateToPhase: (leadUuid: string, sessionUuid: string) => Promise<void>;
}) {
  const sessionUuid = taskdoc.meta.session;

  return (
    <div>
      {/* 7a. 报告头 */}
      <ReportHeader taskdoc={taskdoc} onNavigateToPhase={onNavigateToPhase} />

      {/* 7b. Session 概述 */}
      <OverviewSection taskdoc={taskdoc} />

      {/* 7c. 任务流 */}
      {taskdoc.tasks.length > 0 && (
        <div className="mb-3">
          {taskdoc.tasks.map((task, i) => (
            <TaskBlock
              key={`${task.title}-${i}`}
              task={task}
              sessionUuid={sessionUuid}
              onNavigateToPhase={onNavigateToPhase}
            />
          ))}
        </div>
      )}

      {/* 7d. Session 元观察 */}
      <MetaObservationSection taskdoc={taskdoc} />

      {/* 7e. 落盘交付 */}
      <LandingSection taskdoc={taskdoc} />
    </div>
  );
}
