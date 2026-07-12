/**
 * PhaseStream - 阶段流组件(v4 重构)
 *
 * 废弃启发式后只走 taskdoc 路径:
 * - 删除 fromPhaseSegment / phases?: PhaseSegment[] 参数
 * - 删除 PhaseRenderData.harness 字段 + 旧模型 summary/harness 渲染分支
 * - PhaseContainer 补全 v4 新字段渲染(thinking/compliance/verification/结构化 keyIssues/keyDecisions/toolCalls note/新 flags badge)
 *
 * 每个 PhaseContainer 渲染:
 * - 头:阶段标签(语义色) + flags badge(8 布尔 + inferred 虚线圆点) + 工具调用 badge(带 note tooltip) + 消息数 + 折叠箭头
 * - body:thinking / harnessValue / 工具调用详情 / 关键问题(结构化) / 关键决策(结构化) / compliance 事件列表 / verification(验证阶段)
 * - 跳转按钮(leadUuid 非空时)→ C1 异步编排跳消息视图
 */

import { useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronRight, ExternalLink, AlertTriangle, Diamond, CheckCircle, ShieldCheck,
} from 'lucide-react';
import type { TaskdocPhase, PhaseFlags } from './helpers/parseTaskdoc';
import type { Phase } from './helpers/parseTaskdoc';
import { Markdown } from '@/components/common/Markdown';
import { cn } from '@/lib/utils';

/**
 * outcome 语义色判定(改动 H)。
 * lazy: 关键词匹配不保证 100% 准,天花板是"覆盖常见协议 outcome 词"。
 * 升级触发:outcome 语义色不准时扩关键词表或改用结构化 outcome 字段。
 */
function outcomeColor(outcome: string): string {
  const lower = outcome.toLowerCase();
  // 通过/采纳 → 绿
  if (lower.includes('通过') || lower.includes('采纳') || lower.includes('pass')) {
    return 'text-emerald-600 dark:text-emerald-400';
  }
  // 叫停/否决/拒绝 → 红
  if (lower.includes('叫停') || lower.includes('否决') || lower.includes('拒绝') || lower.includes('stop')) {
    return 'text-red-600 dark:text-red-400';
  }
  // 退回/重审/暂缓 → 橙
  if (lower.includes('退回') || lower.includes('重审') || lower.includes('暂缓') || lower.includes('return')) {
    return 'text-amber-600 dark:text-amber-400';
  }
  return 'text-muted-foreground';
}

/**
 * verification result 语义色判定(改动 H)。
 * lazy: 同 outcomeColor,关键词匹配天花板。
 */
function verificationResultColor(result: string): string {
  const lower = result.toLowerCase();
  if (lower.includes('通过') || lower.includes('0 error') || lower.includes('passed') || lower.includes('success')) {
    return 'text-emerald-600 dark:text-emerald-400';
  }
  if (lower.includes('失败') || lower.includes('error') || lower.includes('fail')) {
    return 'text-red-600 dark:text-red-400';
  }
  return 'text-foreground';
}

/** 阶段 → 语义色(Tailwind bg) */
const PHASE_COLORS: Record<Phase, string> = {
  '理解': 'bg-blue-500',
  '规划': 'bg-violet-500',
  '执行': 'bg-amber-500',
  '验证': 'bg-emerald-500',
  '落盘': 'bg-slate-500',
};

/** 阶段 → 文字色 */
const PHASE_TEXT_COLORS: Record<Phase, string> = {
  '理解': 'text-blue-500',
  '规划': 'text-violet-500',
  '执行': 'text-amber-500',
  '验证': 'text-emerald-500',
  '落盘': 'text-slate-500',
};

/** flags badge 紧凑渲染(8 布尔 + skillUsed)。m3 修复:标签走 i18n。 */
function FlagsBadges({ flags }: { flags: PhaseFlags }) {
  const { t } = useTranslation();
  const badges: { label: string; cls: string }[] = [];
  if (flags.hasCritic) badges.push({ label: t('session.taskBoard.flagCritic', { defaultValue: 'critic' }), cls: 'bg-violet-100 text-violet-700' });
  if (flags.hasReviewer) badges.push({ label: t('session.taskBoard.flagReviewer', { defaultValue: 'reviewer' }), cls: 'bg-indigo-100 text-indigo-700' });
  if (flags.hasUserInterruption) badges.push({ label: `⚡ ${t('session.taskBoard.flagInterrupt', { defaultValue: 'interrupt' })}`, cls: 'bg-amber-100 text-amber-700' });
  if (flags.hasCommit) badges.push({ label: `✅ ${t('session.taskBoard.flagCommit', { defaultValue: 'commit' })}`, cls: 'bg-emerald-100 text-emerald-700' });
  if (flags.hasPlanning) badges.push({ label: `📁 ${t('session.taskBoard.flagPlanning', { defaultValue: 'planning' })}`, cls: 'bg-blue-100 text-blue-700' });
  if (flags.hasAutomemory) badges.push({ label: `🧠 ${t('session.taskBoard.flagAutomemory', { defaultValue: 'automemory' })}`, cls: 'bg-pink-100 text-pink-700' });
  if (flags.hasBasicMemory) badges.push({ label: `🔗 ${t('session.taskBoard.flagBasicMemory', { defaultValue: 'basic-mem' })}`, cls: 'bg-teal-100 text-teal-700' });
  if (flags.skillUsed.length > 0) {
    badges.push({ label: `skill: ${flags.skillUsed.join(', ')}`, cls: 'bg-slate-100 text-slate-700' });
  }
  if (badges.length === 0) return null;
  return (
    <div className="flex items-center gap-1 flex-wrap">
      {badges.map((b, i) => (
        <span key={i} className={cn('text-2xs rounded px-1 py-0.5', b.cls)}>{b.label}</span>
      ))}
    </div>
  );
}

/** 工具调用 badge 行(带 note tooltip) */
function ToolCallBadges({ calls }: { calls: TaskdocPhase['toolCalls'] }) {
  if (calls.length === 0) return null;
  return (
    <div className="flex items-center gap-1 flex-wrap">
      {calls.map((tc, i) => (
        <span
          key={i}
          className="inline-flex items-center gap-0.5 text-2xs bg-muted/50 text-foreground rounded px-1.5 py-0.5"
          title={tc.note ?? ''}
        >
          <span className="font-medium">{tc.name}</span>
          <span className="text-muted-foreground">×{tc.count}</span>
          {tc.note && <span className="text-muted-foreground/70">({tc.note})</span>}
        </span>
      ))}
    </div>
  );
}

/** 单个阶段折叠容器(v4 全字段渲染) */
function PhaseContainerImpl({
  phase: p,
  sessionUuid,
  onNavigate,
}: {
  phase: TaskdocPhase;
  sessionUuid: string;
  onNavigate: (leadUuid: string, sessionUuid: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  const handleToggle = useCallback(() => setOpen((prev) => !prev), []);

  const handleJump = useCallback(() => {
    onNavigate(p.flags.leadUuid, sessionUuid);
  }, [p.flags.leadUuid, sessionUuid, onNavigate]);

  const hasLeadUuid = p.flags.leadUuid.length > 0;
  const isVerified = p.phase === '验证';

  return (
    <div className="border border-border/50 rounded-md mb-2 last:mb-0">
      {/* 头部:阶段标签 + flags + 消息数 + 折叠按钮 */}
      <div
        className="flex items-center gap-2 px-3 py-2 cursor-pointer hover:bg-muted/30 rounded-t-md transition-colors"
        onClick={handleToggle}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleToggle(); }}
        aria-expanded={open}
      >
        {/* 阶段圆点(inferred 用虚线) */}
        <div className={cn(
          'w-2.5 h-2.5 rounded-full shrink-0',
          p.flags.inferred ? `border-2 border-dashed ${PHASE_COLORS[p.phase]}` : PHASE_COLORS[p.phase],
        )} />

        {/* 阶段名 */}
        <span className={cn(
          'text-xs font-medium',
          PHASE_TEXT_COLORS[p.phase],
          p.flags.inferred && 'italic',
        )}>
          {p.phase}
        </span>

        {/* 消息数(v4.2:messageCount=0 时不显示,避免误导。runtime-landing 区间写自然语言时解析为 0) */}
        {p.messageCount > 0 && (
          <span className="text-2xs text-muted-foreground">
            {t('session.taskBoard.phaseMsgCount', { count: p.messageCount, defaultValue: '{{count}} msgs' })}
          </span>
        )}

        {/* 工具调用 badge(紧凑) */}
        <div className="flex items-center gap-1 flex-wrap">
          {p.toolCalls.map((tc, i) => (
            <span key={i} className="text-2xs bg-muted/50 text-foreground rounded px-1 py-0.5" title={tc.note ?? ''}>
              {tc.name}×{tc.count}
            </span>
          ))}
        </div>

        {/* 折叠箭头 */}
        <ChevronRight className={cn('ml-auto w-3 h-3 text-muted-foreground transition-transform', open && 'rotate-90')} />
      </div>

      {/* 展开内容 */}
      {open && (
        <div className="px-3 pb-3 divide-y divide-border/30">
          {/* flags badge 行(全量) */}
          {p.flags && (
            <div className="pt-2 first:pt-0">
              <FlagsBadges flags={p.flags} />
            </div>
          )}

          {/* thinking(为什么这么想)— 改动 F:用 Markdown */}
          {p.thinking && (
            <div className="pt-2 first:pt-0">
              <span className="text-2xs font-semibold text-muted-foreground block mb-0.5">
                {t('session.taskBoard.thinkingLabel', { defaultValue: 'Thinking' })}
              </span>
              <Markdown className="prose-sm max-w-none">{p.thinking}</Markdown>
            </div>
          )}

          {/* harnessValue(做了什么 + 价值)— 改动 F:用 Markdown */}
          {p.harnessValue && p.harnessValue !== '无显著' && (
            <div className="pt-2 first:pt-0">
              <span className="text-2xs font-semibold text-muted-foreground block mb-0.5">
                {t('session.taskBoard.harnessValueLabel', { defaultValue: 'Harness Value' })}
              </span>
              <Markdown className="prose-sm max-w-none">{p.harnessValue}</Markdown>
            </div>
          )}

          {/* 工具调用详情(带 note) */}
          {p.toolCalls.length > 0 && (
            <div className="pt-2 first:pt-0">
              <span className="text-2xs font-semibold text-muted-foreground block mb-0.5">
                {t('session.taskBoard.toolCallsLabel', { defaultValue: 'Tool Calls' })}
              </span>
              <ToolCallBadges calls={p.toolCalls} />
            </div>
          )}

          {/* 关键问题(结构化) */}
          {p.keyIssues.length > 0 && (
            <div className="pt-2 first:pt-0">
              <span className="text-2xs font-semibold text-muted-foreground block mb-0.5">
                {t('session.taskBoard.keyIssuesLabel', { defaultValue: 'Key Issues' })}
              </span>
              <ul className="space-y-0.5">
                {p.keyIssues.map((ki, i) => (
                  <li key={i} className="text-xs text-foreground flex items-start gap-1">
                    <AlertTriangle className="w-3 h-3 text-red-500 shrink-0 mt-0.5" />
                    <span>
                      {ki.issue}
                      {ki.impact && <span className="text-muted-foreground"> | {t('session.taskBoard.impact', { defaultValue: 'Impact' })}: {ki.impact}</span>}
                      {ki.resolved && <span className="text-emerald-600"> | {t('session.taskBoard.resolved', { defaultValue: 'Resolved' })}: {ki.resolved}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* 关键决策(结构化) */}
          {p.keyDecisions.length > 0 && (
            <div className="pt-2 first:pt-0">
              <span className="text-2xs font-semibold text-muted-foreground block mb-0.5">
                {t('session.taskBoard.keyDecisionsLabel', { defaultValue: 'Key Decisions' })}
              </span>
              <ul className="space-y-0.5">
                {p.keyDecisions.map((kd, i) => (
                  <li key={i} className="text-xs text-foreground flex items-start gap-1">
                    <Diamond className="w-3 h-3 text-violet-500 shrink-0 mt-0.5" />
                    <span>
                      {kd.chosen}
                      {kd.alternatives && <span className="text-muted-foreground"> | {t('session.taskBoard.alternatives', { defaultValue: 'Alternatives' })}: {kd.alternatives}</span>}
                      {kd.reason && <span className="text-muted-foreground"> | {t('session.taskBoard.reason', { defaultValue: 'Reason' })}: {kd.reason}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* compliance 事件列表 — 改动 H:outcome 语义色 */}
          {p.compliance.length > 0 && (
            <div className="pt-2 first:pt-0">
              <span className="text-2xs font-semibold text-muted-foreground block mb-0.5">
                {t('session.taskBoard.complianceLabel', { defaultValue: 'Compliance' })}
              </span>
              <ul className="space-y-1">
                {p.compliance.map((c, i) => (
                  <li key={i} className="text-xs text-foreground flex items-start gap-1">
                    <ShieldCheck className="w-3 h-3 text-slate-500 shrink-0 mt-0.5" />
                    <span>
                      <span className="font-medium">{c.protocol}</span>
                      <span className="text-muted-foreground">: {c.how}</span>
                      {c.outcome && (
                        <span className={outcomeColor(c.outcome)}> → {c.outcome}</span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* verification(仅验证阶段)— 改动 H:result 语义色 */}
          {isVerified && p.verification && (
            <div className="pt-2 first:pt-0 p-2 bg-emerald-50 dark:bg-emerald-900/20 rounded">
              <span className="text-2xs font-semibold text-emerald-700 dark:text-emerald-400 flex items-center gap-1 mb-1">
                <CheckCircle className="w-3 h-3" />
                {t('session.taskBoard.verificationLabel', { defaultValue: 'Verification' })}
              </span>
              {p.verification.method && (
                <p className="text-xs text-foreground"><span className="text-muted-foreground">{t('session.taskBoard.method', { defaultValue: 'Method' })}: </span>{p.verification.method}</p>
              )}
              {p.verification.result && (
                <p className="text-xs"><span className="text-muted-foreground">{t('session.taskBoard.result', { defaultValue: 'Result' })}: </span><span className={verificationResultColor(p.verification.result)}>{p.verification.result}</span></p>
              )}
              {p.verification.coverage && (
                <p className="text-xs text-foreground"><span className="text-muted-foreground">{t('session.taskBoard.coverage', { defaultValue: 'Coverage' })}: </span>{p.verification.coverage}</p>
              )}
            </div>
          )}

          {/* 跳转按钮(leadUuid 非空时) */}
          {hasLeadUuid ? (
            <div className="pt-2 first:pt-0">
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs text-blue-500 hover:text-blue-700 transition-colors"
                onClick={handleJump}
              >
                <ExternalLink className="w-3 h-3" />
                {t('session.taskBoard.jumpToPhaseStart', { defaultValue: 'Jump to phase start' })}
              </button>
            </div>
          ) : (
            <div className="pt-2 first:pt-0">
              <span className="text-2xs text-muted-foreground/50" title={t('session.taskBoard.noUuidTooltip', { defaultValue: 'Offline data has no UUID, cannot navigate' })}>
                {t('session.taskBoard.noUuid', { defaultValue: 'No UUID (offline data)' })}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 阶段流:折叠容器列表(v4 只走 taskdoc 路径)。
 * 废弃了 fromPhaseSegment / phases?: PhaseSegment[] 双数据源。
 */
export function PhaseStream({
  phases,
  sessionUuid,
  onNavigate,
}: {
  phases: TaskdocPhase[];
  sessionUuid: string;
  onNavigate: (leadUuid: string, sessionUuid: string) => Promise<void>;
}) {
  if (phases.length === 0) return null;
  return (
    <div className="space-y-0">
      {phases.map((p, i) => (
        <PhaseContainerImpl
          key={`${p.phase}-${p.startIdx}-${i}`}
          phase={p}
          sessionUuid={sessionUuid}
          onNavigate={onNavigate}
        />
      ))}
    </div>
  );
}

/** re-export PhaseContainer 给 TaskdocDetail 直接用 */
export { PhaseContainerImpl as PhaseContainer };
