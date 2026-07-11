/**
 * TaskBoard - 任务看板主组件
 *
 * 双数据源:
 * 1. taskdoc(优先):异步加载 LLM 生成的 taskdoc markdown,parseTaskdoc 解析。
 * 2. 启发式管道(fallback):无 taskdoc 时走 extractTaskLabels→extractTasks→extractPhaseSegments。
 *
 * 渲染:空 messages → 提示选择 session;无 taskdoc 且无阶段声明 → 空状态;
 * 顶部 session 级 harness 概览 + 卡片网格。
 */

import { useMemo, useCallback, useEffect, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore } from '@/store/useAppStore';
import type { ClaudeMessage } from '@/types';
import { extractTaskLabels } from './helpers/extractTaskLabels';
import { extractTasks } from './helpers/extractTasks';
import { extractPhaseSegments } from './helpers/extractPhaseSegments';
import type { SessionTask, HarnessUsage } from './types';
import type { Taskdoc, TaskdocPhase } from './helpers/parseTaskdoc';
import { parseTaskdoc } from './helpers/parseTaskdoc';
import { listTaskdocs, readTaskdoc } from '@/services/taskdocApi';
import { TaskCard } from './TaskCard';
import { HarnessBadges } from './HarnessBadges';

/** 默认 taskdoc 目录:~/.claude-history-viewer/taskdocs/ */
const DEFAULT_TASKDOC_DIR = (() => {
  // lazy: Windows 默认路径。非 Windows 用户需在 settings 配置。
  // 升级触发:加 settings UI 输入框后改为动态检测 home 目录。
  const home = process.env.USERPROFILE ?? process.env.HOME ?? '';
  return home ? `${home}/.claude-history-viewer/taskdocs` : '';
})();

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
 * 双数据源:taskdoc(优先) → 启发式管道(fallback)。
 */
export function TaskBoard() {
  const messages = useAppStore((s) => s.messages);
  const selectedSession = useAppStore((s) => s.selectedSession);
  const taskdocDir = useAppStore(
    (s) => s.userMetadata.settings.taskdocDir ?? DEFAULT_TASKDOC_DIR,
  );

  // --- taskdoc 异步加载 ---
  const [taskdoc, setTaskdoc] = useState<Taskdoc | null>(null);
  const sessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    const sid = selectedSession?.actual_session_id ?? selectedSession?.session_id ?? null;
    if (!sid || !taskdocDir) {
      setTaskdoc(null);
      sessionIdRef.current = null;
      return;
    }
    // 同一 session 不重复加载
    if (sid === sessionIdRef.current) return;
    sessionIdRef.current = sid;

    let cancelled = false;

    listTaskdocs(taskdocDir)
      .then((list) => {
        if (cancelled) return;
        // 按 session UUID 匹配 taskdoc 文件
        const match = list.find((m) => m.session === sid);
        if (!match) {
          setTaskdoc(null);
          return;
        }
        return readTaskdoc(match.fileName, taskdocDir);
      })
      .then((md) => {
        if (cancelled || !md) return;
        const parsed = parseTaskdoc(md);
        setTaskdoc(parsed);
      })
      .catch(() => {
        if (cancelled) return;
        setTaskdoc(null);
      });

    return () => { cancelled = true; };
  }, [selectedSession, taskdocDir]);

  // --- 启发式管道(fallback) ---
  const heuristicTasks = useMemo(() => {
    const tags = extractTaskLabels(messages as ClaudeMessage[]);
    const rawTasks = extractTasks(tags, messages as ClaudeMessage[]);
    return rawTasks.map((t) => ({
      ...t,
      phases: extractPhaseSegments(tags, messages as ClaudeMessage[], t.startIdx, t.endIdx),
    }));
  }, [messages]);

  // --- 数据源选择:taskdoc 优先,启发式 fallback ---
  const tasks: SessionTask[] = useMemo(() => {
    if (taskdoc && taskdoc.tasks.length > 0) {
      // taskdoc → SessionTask 适配(后续步骤 5 做 PhaseStream UI 时完善)
      // 当前:仅用 taskdoc 的 task 级信息填充 SessionTask 骨架
      return taskdoc.tasks.map((td, i) => ({
        id: `taskdoc-${i}`,
        startIdx: td.startIdx,
        endIdx: td.endIdx,
        confidence: 'high' as const, // taskdoc 是 LLM 生成,置信度高
        messageCount: td.messageCount,
        summary: td.summary,
        leadUuid: td.phases[0]?.leadUuid ?? '',
        harness: {
          agentCalls: [],
          skills: [],
          planningFiles: false,
          automemoryWrites: false,
          basicMemory: false,
          slashCommands: [],
          decisionPoints: 0,
          hasCommit: false,
          hasPlanningDoc: false,
        },
        phases: td.phases.map((p) => ({
          phase: p.phase,
          startIdx: p.startIdx,
          endIdx: p.endIdx,
          messageCount: p.messageCount,
          summary: p.harnessValue,
          harness: {
            agentCalls: p.toolCalls.map((tc) => ({ type: tc.name, count: tc.count })),
            skills: [],
            planningFiles: false,
            automemoryWrites: false,
            basicMemory: false,
            slashCommands: [],
            decisionPoints: 0,
            hasCommit: false,
            hasPlanningDoc: false,
          },
          leadUuid: p.leadUuid,
          inferred: p.inferred,
        })),
      }));
    }
    return heuristicTasks;
  }, [taskdoc, heuristicTasks]);

  // session 级 harness 聚合
  const sessionHarness = useMemo(() => aggregateSessionHarness(tasks), [tasks]);

  // taskdoc phases 按 task 索引映射(供 PhaseStream 用)
  const taskdocPhasesMap = useMemo(() => {
    if (!taskdoc || taskdoc.tasks.length === 0) return new Map<number, TaskdocPhase[]>();
    const map = new Map<number, TaskdocPhase[]>();
    taskdoc.tasks.forEach((td, i) => {
      map.set(i, td.phases);
    });
    return map;
  }, [taskdoc]);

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
        {tasks.map((task, i) => (
          <TaskCard
            key={task.id}
            task={task}
            taskdocPhases={taskdocPhasesMap.get(i)}
            onNavigate={handleNavigate}
          />
        ))}
      </div>
    </div>
  );
}
