/**
 * TaskBoard - 任务看板主组件
 *
 * 从 store 取 messages,用 useMemo 派生 tasks(经 extractTaskLabels→extractTasks→extractPhaseSegments)。
 * 渲染:空 messages → 提示选择 session;tasks 为空 → 无阶段声明空状态;
 * 顶部 session 级 harness 概览 + 卡片网格。
 * 设计依据见 task_plan.md Step4「TaskBoard」节。
 */

import { useMemo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/store/useAppStore';
import type { ClaudeMessage } from '@/types';
import { extractTaskLabels } from './helpers/extractTaskLabels';
import { extractTasks } from './helpers/extractTasks';
import { extractPhaseSegments } from './helpers/extractPhaseSegments';
import type { SessionTask, HarnessUsage } from './types';
import { TaskCard } from './TaskCard';
import { HarnessBadges } from './HarnessBadges';

/** 从多个 task 的 harness 聚合出 session 级 harness */
function aggregateSessionHarness(tasks: SessionTask[]): HarnessUsage {
  const agentCallMap = new Map<string, number>();
  const skillSet = new Set<string>();
  let planningFiles = false;
  let automemoryWrites = false;
  let basicMemory = false;
  const slashSet = new Set<string>();
  let decisionPoints = 0;
  let hasCommit = false;
  let hasPlanningDoc = false;

  for (const task of tasks) {
    const h = task.harness;
    for (const ac of h.agentCalls) {
      agentCallMap.set(ac.type, (agentCallMap.get(ac.type) ?? 0) + ac.count);
    }
    for (const s of h.skills) skillSet.add(s);
    if (h.planningFiles) planningFiles = true;
    if (h.automemoryWrites) automemoryWrites = true;
    if (h.basicMemory) basicMemory = true;
    for (const sc of h.slashCommands) slashSet.add(sc);
    decisionPoints += h.decisionPoints;
    if (h.hasCommit) hasCommit = true;
    if (h.hasPlanningDoc) hasPlanningDoc = true;
  }

  return {
    agentCalls: Array.from(agentCallMap.entries()).map(([type, count]) => ({ type, count })),
    skills: Array.from(skillSet),
    planningFiles,
    automemoryWrites,
    basicMemory,
    slashCommands: Array.from(slashSet),
    decisionPoints,
    hasCommit,
    hasPlanningDoc,
  };
}

/** session 级 harness 概览条 */
function SessionHarnessOverview({ harness }: { harness: HarnessUsage }) {
  const { t } = useTranslation();
  return (
    <div className="bg-white rounded-lg shadow-sm border border-gray-200 px-4 py-3 mb-4">
      <h2 className="text-xs font-medium text-gray-500 mb-2">{t('session.taskBoard.sessionHarnessOverview')}</h2>
      <HarnessBadges harness={harness} />
    </div>
  );
}

/** 空状态:无阶段声明 */
function EmptyState({ onSwitchToMessages }: { onSwitchToMessages: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <p className="text-gray-500 text-sm mb-4">
        {t('session.taskBoard.noPhaseDeclaration')}
      </p>
      <button
        className="px-4 py-2 text-sm bg-gray-100 text-gray-700 rounded hover:bg-gray-200 transition-colors"
        onClick={onSwitchToMessages}
      >
        {t('session.taskBoard.switchToMessages')}
      </button>
    </div>
  );
}

/** 空状态:未选择 session */
function NoSessionState() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <p className="text-gray-400 text-sm">{t('session.taskBoard.noSession')}</p>
    </div>
  );
}

/**
 * 任务看板主组件。
 * 跳转接线:navigateToMessage → setAnalyticsCurrentView('messages')。
 * 不需灌缓存:看板从 store.messages 派生,点跳转时 messages 必在。
 */
export function TaskBoard() {
  const messages = useAppStore((s) => s.messages);

  // 派生 tasks:extractTaskLabels → extractTasks → 每任务 extractPhaseSegments
  const tasks = useMemo(() => {
    const tags = extractTaskLabels(messages as ClaudeMessage[]);
    const rawTasks = extractTasks(tags, messages as ClaudeMessage[]);
    return rawTasks.map((t) => ({
      ...t,
      phases: extractPhaseSegments(tags, messages as ClaudeMessage[], t.startIdx, t.endIdx),
    }));
  }, [messages]);

  // session 级 harness 聚合
  const sessionHarness = useMemo(() => aggregateSessionHarness(tasks), [tasks]);

  // 跳转接线:navigateToMessage → 切到消息视图
  const handleNavigate = useCallback((uuid: string) => {
    useAppStore.getState().navigateToMessage(uuid);
    useAppStore.getState().setAnalyticsCurrentView('messages');
  }, []);

  // 切回消息视图(空状态按钮)
  const switchToMessages = useCallback(() => {
    useAppStore.getState().setAnalyticsCurrentView('messages');
  }, []);

  // 空 messages → 提示选择 session
  if (messages.length === 0) {
    return <NoSessionState />;
  }

  // tasks 为空 → 无阶段声明空状态
  if (tasks.length === 0) {
    return <EmptyState onSwitchToMessages={switchToMessages} />;
  }

  return (
    <div className="h-full overflow-y-auto p-4">
      {/* session 级 harness 概览 */}
      <SessionHarnessOverview harness={sessionHarness} />

      {/* 卡片网格:2列(lg),1列(sm) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {tasks.map((task) => (
          <TaskCard key={task.id} task={task} onNavigate={handleNavigate} />
        ))}
      </div>
    </div>
  );
}
