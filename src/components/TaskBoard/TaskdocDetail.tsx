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
  CommitGroup,
  VerificationItem,
  NoteItem,
  SessionStats,
} from './helpers/parseTaskdoc';
import { PhaseContainer } from './PhaseStream';
import { Markdown } from '@/components/common/Markdown';
import { cn } from '@/lib/utils';

/** 验证结果 category → 显示名映射 */
const VERIFICATION_CATEGORY_LABELS: Record<string, string> = {
  'tsc': 'TypeScript',
  'lint': 'Lint',
  'cargo': 'Rust',
  'test': 'Tests',
  'i18n': 'i18n',
  'git commits': 'Git Commits',
  'integration': 'Integration',
  'other': 'Other',
};

/** 需注意 category → 显示名映射 */
const NOTE_CATEGORY_LABELS: Record<string, string> = {
  'assumption': 'Assumptions',
  'tech-debt': 'Tech Debt',
  'handoff': 'Handoff',
  'version-control': 'Version Control',
  'automemory': 'AutoMemory',
  'known-breakage': 'Known Breakage',
  'other': 'Other',
};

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

/** 单个 stat 卡片(数字大号 + label) */
function StatCard({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex flex-col items-center justify-center p-1.5 bg-muted/30 rounded">
      <span className="text-lg font-semibold text-foreground leading-tight">{value}</span>
      <span className="text-2xs text-muted-foreground">{label}</span>
    </div>
  );
}

/** sessionStats stat 卡片网格(改动 B) */
function SessionStatsGrid({ stats }: { stats: SessionStats }) {
  const { t } = useTranslation();
  // agentsSpawned 非空时渲染 badge 行
  const agents = stats.agentsSpawned;

  return (
    <div className="mb-3">
      <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5 mb-1.5">
        <StatCard value={stats.taskCount} label={t('session.taskBoard.statTaskCount', { defaultValue: 'Tasks' })} />
        <StatCard value={stats.phaseCount} label={t('session.taskBoard.statPhaseCount', { defaultValue: 'Phases' })} />
        <StatCard value={stats.criticCount} label={t('session.taskBoard.statCriticCount', { defaultValue: 'Critic' })} />
        <StatCard value={stats.reviewerCount} label={t('session.taskBoard.statReviewerCount', { defaultValue: 'Reviewer' })} />
        <StatCard value={stats.askUserCount} label={t('session.taskBoard.statAskUserCount', { defaultValue: 'Ask User' })} />
        <StatCard value={stats.toolCallTotal} label={t('session.taskBoard.statToolCallTotal', { defaultValue: 'Tool Calls' })} />
      </div>
      {agents.length > 0 && (
        <div className="flex items-center gap-1 flex-wrap">
          <span className="text-2xs text-muted-foreground">{t('session.taskBoard.statAgentsSpawned', { defaultValue: 'Agents' })}:</span>
          {agents.map((a, i) => (
            <span key={i} className="text-2xs bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-400 rounded px-1.5 py-0.5">
              {a.type}×{a.count}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** 7b. Session 概述(结构化 4 子项) */
function OverviewSection({ taskdoc }: { taskdoc: Taskdoc }) {
  const { t } = useTranslation();
  const { overview, sessionStats } = taskdoc;
  const hasOverview = overview.overallGoal || overview.taskLandscape || overview.restatement || overview.constraints;
  if (!hasOverview && sessionStats.taskCount === 0) return null;

  return (
    <CollapsibleSection
      title={t('session.taskBoard.sessionOverview', { defaultValue: 'Session Overview' })}
      icon={<Lightbulb className="w-3.5 h-3.5 text-blue-500" />}
    >
      {/* stat 卡片(改动 B) */}
      {sessionStats.taskCount > 0 && <SessionStatsGrid stats={sessionStats} />}
      {/* 概述 4 子项 */}
      <LabeledText label={t('session.taskBoard.overallGoal', { defaultValue: 'Overall Goal' })} value={overview.overallGoal} />
      <LabeledText label={t('session.taskBoard.taskLandscape', { defaultValue: 'Task Landscape' })} value={overview.taskLandscape} />
      {/* restatement 改用 Markdown 渲染(改动 F) */}
      {overview.restatement && (
        <div className="flex flex-col gap-0.5 mb-2">
          <span className="text-2xs font-semibold text-muted-foreground">{t('session.taskBoard.restatement', { defaultValue: 'Restatement' })}</span>
          <Markdown className="prose-sm max-w-none">{overview.restatement}</Markdown>
        </div>
      )}
      <LabeledText label={t('session.taskBoard.constraints', { defaultValue: 'Constraints / Assumptions' })} value={overview.constraints} />
    </CollapsibleSection>
  );
}

/** 7c. 单个任务块(含 phases 折叠容器) */
function TaskBlock({
  task,
  taskIndex,
  sessionUuid,
  onNavigateToPhase,
}: {
  task: TaskdocTask;
  taskIndex: number;
  sessionUuid: string;
  onNavigateToPhase: (leadUuid: string, sessionUuid: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const handleToggle = useCallback(() => setOpen((p) => !p), []);

  return (
    <div id={`task-${taskIndex}`} className="border border-border/50 rounded-lg mb-3 scroll-mt-2">
      {/* 任务头 */}
      <button
        type="button"
        onClick={handleToggle}
        className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-muted/30 rounded-t-lg transition-colors"
        aria-expanded={open}
      >
        <ChevronRight className={cn('w-3.5 h-3.5 text-muted-foreground transition-transform', open && 'rotate-90')} />
        <h3 className="text-sm font-medium text-foreground flex-1">{task.title}</h3>
        {/* v4.2:startIdx=0 且 endIdx=0 时不显示区间(runtime-landing 区间写自然语言时解析为 0) */}
        {task.startIdx === 0 && task.endIdx === 0 ? null : (
          <span className="text-2xs text-muted-foreground shrink-0">
            {t('session.taskBoard.taskBoundary', { start: task.startIdx, end: task.endIdx, defaultValue: 'msg {{start}}-{{end}}' })}
          </span>
        )}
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

/** 单个 CommitGroup 可折叠条目(改动 C) */
function CommitGroupItem({ group, groupIndex }: { group: CommitGroup; groupIndex: number }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(groupIndex === 0);
  const handleToggle = useCallback(() => setOpen((p) => !p), []);
  const hasCommit = group.commit.length > 0;
  const headerLabel = hasCommit
    ? `${group.commit}: ${group.message}`
    : t('session.taskBoard.ungroupedFiles', { defaultValue: 'Ungrouped' });

  return (
    <div className="border border-border/30 rounded mb-1 last:mb-0">
      <button
        type="button"
        onClick={handleToggle}
        className="w-full flex items-center gap-1.5 px-2 py-1 text-left hover:bg-muted/30 rounded transition-colors"
        aria-expanded={open}
      >
        <ChevronRight className={cn('w-3 h-3 text-muted-foreground shrink-0 transition-transform', open && 'rotate-90')} />
        {hasCommit ? (
          <span className="text-2xs font-mono text-blue-600 dark:text-blue-400 shrink-0">{group.commit}</span>
        ) : null}
        <span className="text-2xs text-foreground truncate">{hasCommit ? group.message : headerLabel}</span>
      </button>
      {open && (
        <ul className="px-2 pb-1.5 space-y-0.5">
          {group.files.map((cf: ChangedFile, fi: number) => (
            <li key={fi} className="text-xs text-foreground flex flex-col pl-4">
              <span className="font-mono text-blue-600 dark:text-blue-400">{cf.path}</span>
              {cf.note && <span className="text-muted-foreground text-2xs">{cf.note}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * 验证状态判定(critic Major-2:不从文本正则挖精确数字,只判状态)。
 * 有 fail/error(非 0)/失败 → fail;全绿(0 error/passed/通过/APPROVE) → pass;中性 → neutral。
 * lazy: 关键词匹配天花板同 outcomeColor;升级触发:归类不准时扩关键词表。
 */
type VerifyStatus = 'pass' | 'fail' | 'neutral';

function verificationStatus(items: string[]): { status: VerifyStatus; color: string } {
  const text = items.join(' ').toLowerCase();
  // 红:有失败/错误(排除 "0 error" 这种全绿表达)
  const hasFail = /\b(fail|failed|failure)\b/.test(text)
    || /错误/.test(text)
    || /失败/.test(text)
    || (/error/.test(text) && !/0 error/.test(text) && !/0 errors/.test(text));
  if (hasFail) return { status: 'fail', color: 'text-red-600 dark:text-red-400' };
  // 绿:全通过
  const hasPass = /0 error/.test(text) || /passed/.test(text) || /通过/.test(text)
    || /approve/.test(text) || /success/.test(text) || /全绿/.test(text);
  if (hasPass) return { status: 'pass', color: 'text-emerald-600 dark:text-emerald-400' };
  return { status: 'neutral', color: 'text-muted-foreground' };
}

/**
 * 扫描 items 文本判断需注意状态色。
 * 有 tech-debt(技术债)/断裂/未生效 → 橙;handoff/交接 → 蓝;其他 → 默认。
 */
function noteStatusColor(category: string, items: string[]): string {
  if (category === 'tech-debt' || category === 'known-breakage') return 'text-amber-600 dark:text-amber-400';
  if (category === 'handoff') return 'text-blue-600 dark:text-blue-400';
  if (category === 'assumption') return 'text-muted-foreground';
  void items;
  return 'text-muted-foreground';
}

/**
 * 紧凑折叠条目(复用 CommitGroupItem 折叠模式,critic Minor-2)。
 * 标题 + 可选右侧摘要 + 展开内容。
 */
function CompactCollapsible({
  title,
  badge,
  defaultOpen = false,
  children,
}: {
  title: string;
  badge?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const handleToggle = useCallback(() => setOpen((p) => !p), []);
  return (
    <div className="border border-border/30 rounded mb-1 last:mb-0">
      <button
        type="button"
        onClick={handleToggle}
        className="w-full flex items-center gap-1.5 px-2 py-1 text-left hover:bg-muted/30 rounded transition-colors"
        aria-expanded={open}
      >
        <ChevronRight className={cn('w-3 h-3 text-muted-foreground shrink-0 transition-transform', open && 'rotate-90')} />
        <span className="text-2xs font-semibold text-foreground truncate flex-1">{title}</span>
        {badge}
      </button>
      {open && <div className="px-2 pb-1.5">{children}</div>}
    </div>
  );
}

/** 验证结果分组渲染(改动 D + v4.2 折叠容器 + v4.2.1 状态文字标签) */
function VerificationItemsDisplay({ items }: { items: VerificationItem[] }) {
  const { t } = useTranslation();
  const statusLabelMap: Record<VerifyStatus, string> = {
    pass: t('session.taskBoard.allPassed', { defaultValue: 'all passed' }),
    fail: t('session.taskBoard.hasErrors', { defaultValue: 'has errors' }),
    neutral: t('session.taskBoard.neutral', { defaultValue: 'info' }),
  };
  return (
    <div className="space-y-1">
      {items.map((vi, i) => {
        const label = VERIFICATION_CATEGORY_LABELS[vi.category] ?? vi.category;
        const { status, color } = verificationStatus(vi.items);
        const hasFail = status === 'fail';
        return (
          <CompactCollapsible
            key={i}
            title={label}
            defaultOpen={hasFail}
            badge={
              <span className="flex items-center gap-1 shrink-0">
                <span className={cn('text-2xs font-medium', color)}>{statusLabelMap[status]}</span>
                <span className="text-2xs text-muted-foreground">·{vi.items.length}</span>
              </span>
            }
          >
            <ul className="space-y-0.5 pl-1">
              {vi.items.map((item, j) => (
                <li key={j} className={cn('text-xs leading-relaxed', color)}>{item}</li>
              ))}
            </ul>
          </CompactCollapsible>
        );
      })}
    </div>
  );
}

/** 需注意分组渲染(改动 E + v4.2 折叠容器) */
function NoteItemsDisplay({ items }: { items: NoteItem[] }) {
  return (
    <div className="space-y-1">
      {items.map((ni, i) => {
        const label = NOTE_CATEGORY_LABELS[ni.category] ?? ni.category;
        const color = noteStatusColor(ni.category, ni.items);
        const shouldExpand = ni.category === 'tech-debt' || ni.category === 'known-breakage' || ni.category === 'handoff';
        return (
          <CompactCollapsible
            key={i}
            title={label}
            defaultOpen={shouldExpand}
            badge={
              <span className={cn('text-2xs shrink-0', color)}>{ni.items.length}</span>
            }
          >
            <ul className="space-y-0.5 pl-1">
              {ni.items.map((item, j) => (
                <li key={j} className="text-xs text-foreground leading-relaxed">{item}</li>
              ))}
            </ul>
          </CompactCollapsible>
        );
      })}
    </div>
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
      {/* 改动文件(改动 C:CommitGroup 折叠渲染) */}
      {landing.changedFiles.length > 0 && (
        <div className="mb-2">
          <span className="text-2xs font-semibold text-muted-foreground block mb-1">
            {t('session.taskBoard.changedFiles', { defaultValue: 'Changed Files' })}
          </span>
          {landing.changedFiles.map((cg, gi) => (
            <CommitGroupItem key={gi} group={cg} groupIndex={gi} />
          ))}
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
      {/* 验证结果(改动 D:分组渲染,降级显示原 string) */}
      {taskdoc.verificationItems && taskdoc.verificationItems.length > 0 ? (
        <div className="mb-2">
          <span className="text-2xs font-semibold text-muted-foreground block mb-1">
            {t('session.taskBoard.verificationResult', { defaultValue: 'Verification Result' })}
          </span>
          <VerificationItemsDisplay items={taskdoc.verificationItems} />
        </div>
      ) : (
        landing.verificationResult && <LabeledText label={t('session.taskBoard.verificationResult', { defaultValue: 'Verification Result' })} value={landing.verificationResult} />
      )}
      {/* 需注意(改动 E:分组渲染,降级显示原 string) */}
      {taskdoc.noteItems && taskdoc.noteItems.length > 0 ? (
        <div className="mb-2">
          <span className="text-2xs font-semibold text-muted-foreground block mb-1">
            {t('session.taskBoard.notes', { defaultValue: 'Notes' })}
          </span>
          <NoteItemsDisplay items={taskdoc.noteItems} />
        </div>
      ) : (
        landing.notes && <LabeledText label={t('session.taskBoard.notes', { defaultValue: 'Notes' })} value={landing.notes} />
      )}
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
              taskIndex={i}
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
