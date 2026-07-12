/**
 * TaskBoard - 任务看板主组件(v4 重构)
 *
 * 从 session 绑定的卡片网格改为项目绑定的两栏半布局(taskdoc 文件驱动)。
 * 对标 DailyReportViewer 的状态自管模式(list + read 两步异步加载)。
 *
 * 布局:顶部项目下拉 + 左记录列表(w-64) + 右详情(flex-1)
 * 数据流:store.projects → 派生 taskdoc 目录 → listTaskdocs → readTaskdoc → parseTaskdoc → 渲染
 * 跳转:phase 的 leadUuid + session UUID → 异步编排跳消息视图(C1)
 */

import { useEffect, useCallback, useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { FileText, FolderOpen, Loader2, AlertCircle, ChevronDown } from 'lucide-react';
import { OverlayScrollbarsComponent } from 'overlayscrollbars-react';
import { useAppStore } from '@/store/useAppStore';
import { listTaskdocs, readTaskdoc, type TaskdocMeta } from '@/services/taskdocApi';
import { parseTaskdoc, type Taskdoc, type TaskdocTask, type Phase } from './helpers/parseTaskdoc';
import { TaskdocDetail } from './TaskdocDetail';
import { formatRelative } from '@/utils/time';
import { cn } from '@/lib/utils';

type LoadState = 'idle' | 'loading' | 'error';

/**
 * 规范化项目路径为正斜杠,拼上 docs/record/。
 * Windows actual_path 含反斜杠,统一转正斜杠传后端,后端 canonicalize 处理。
 * m6 修复:去尾斜杠后再拼,避免双斜杠。
 */
function deriveTaskdocDir(actualPath: string): string {
  const normalized = actualPath.replace(/\\/g, '/').replace(/\/+$/, '');
  return `${normalized}/docs/record/`;
}

/**
 * 按 generatedAt 倒序排(最新在上)。generatedAt 为空(旧格式/遗漏)降级到 fileName
 * 字典序兜底,排到尾部。critic Major-1:`new Date('')` 是 Invalid Date,这里先判空。
 * lazy: 日级精度排序,同日按 fileName 二级排序保持稳定。
 */
function sortByRecency(docs: TaskdocMeta[]): TaskdocMeta[] {
  return [...docs].sort((a, b) => {
    const ta = a.generatedAt ? new Date(a.generatedAt).getTime() : NaN;
    const tb = b.generatedAt ? new Date(b.generatedAt).getTime() : NaN;
    // 两者都有效 → 时间倒序(大在前)
    if (!Number.isNaN(ta) && !Number.isNaN(tb)) {
      if (ta !== tb) return tb - ta;
      return a.fileName.localeCompare(b.fileName);
    }
    // a 有效 b 无效 → a 在前
    if (!Number.isNaN(ta)) return -1;
    // b 有效 a 无效 → b 在前
    if (!Number.isNaN(tb)) return 1;
    // 两者都无效 → fileName 兜底
    return a.fileName.localeCompare(b.fileName);
  });
}

/**
 * 从文件名去掉 .taskdoc.md 后缀,显示用。
 */
function stripExtension(fileName: string): string {
  return fileName.replace(/\.taskdoc\.md$/, '');
}

/**
 * 阶段 → 语义色圆点(Tailwind bg),与 PhaseStream.PHASE_COLORS 保持一致。
 * 改动 1:左列表子任务树用此色渲染阶段圆点。
 * lazy: 硬编码副本(约束不改 PhaseStream),PhaseStream 改色时需同步此处。
 */
const PHASE_DOT_COLORS: Record<Phase, string> = {
  '理解': 'bg-blue-500',
  '规划': 'bg-violet-500',
  '执行': 'bg-amber-500',
  '验证': 'bg-emerald-500',
  '落盘': 'bg-slate-500',
};

/**
 * 取 overallGoal 首句(第一个句号/换行前的内容),截断到 ~40 字。
 * 改动 1:左列表父条目副标题。
 */
function extractFirstSentence(text: string, maxLen = 40): string {
  if (!text) return '';
  // 首句:到第一个句号/换行
  const firstLine = text.split(/[。\n]/)[0] ?? text;
  if (firstLine.length <= maxLen) return firstLine;
  return `${firstLine.slice(0, maxLen)}…`;
}

/**
 * 取 task 经历的阶段(去重,保持出现顺序)。
 * 改动 1:子任务圆点列表。
 */
function getTaskPhases(task: TaskdocTask): Phase[] {
  const seen = new Set<Phase>();
  const result: Phase[] = [];
  for (const p of task.phases) {
    if (!seen.has(p.phase)) {
      seen.add(p.phase);
      result.push(p.phase);
    }
  }
  return result;
}

/**
 * 跳转编排(C1 修复):
 * leadUuid 依赖 messages 已加载,项目绑定后无 selectedSession/messages。
 * 需异步编排:找到 session 所属项目 → selectProject → selectSession → navigateToMessage。
 * 参考 GlobalSearchModal:201-204 的编排模式。
 */
async function navigateToPhaseStart(leadUuid: string, sessionUuid: string): Promise<void> {
  // m4 修复:允许 leadUuid 为空(session 级跳转),只要求 sessionUuid 非空。
  if (!sessionUuid) return;
  const store = useAppStore.getState();
  const { selectProject, selectSession, navigateToMessage, setAnalyticsCurrentView, projects, sessions, selectedProject } = store;

  // 先在当前 sessions 里找
  let matchedSession = sessions.find(
    (s) => s.actual_session_id === sessionUuid || s.session_id === sessionUuid,
  ) ?? null;
  let matchedProject = selectedProject;

  // 当前 sessions 里找不到 → 遍历 projects 加载
  if (!matchedSession) {
    for (const project of projects) {
      try {
        const provider = project.provider ?? 'claude';
        const { api } = await import('@/services/api');
        const projectSessions = provider !== 'claude'
          ? await api<unknown[]>('load_provider_sessions', {
              provider, projectPath: project.path, excludeSidechain: store.excludeSidechain,
            })
          : await api<unknown[]>('load_project_sessions', {
              projectPath: project.path, excludeSidechain: store.excludeSidechain,
            });
        const found = (projectSessions as Array<{ actual_session_id?: string; session_id?: string }>).find(
          (s) => s.actual_session_id === sessionUuid || s.session_id === sessionUuid,
        );
        if (found) {
          matchedProject = project;
          matchedSession = found as Parameters<typeof selectSession>[0];
          break;
        }
      } catch {
        // 单个项目加载失败,继续遍历
      }
    }
  }

  if (!matchedSession || !matchedProject) return;

  // 切视图 + 设 target + 加载 messages
  setAnalyticsCurrentView('messages');
  // m4 修复:leadUuid 非空才设 target;为空时只切 session 消息视图(不设 target)
  if (leadUuid) {
    navigateToMessage(leadUuid);
  } else {
    console.warn('[TaskBoard] leadUuid 为空,仅切到 session 消息视图,不设跳转 target');
  }
  // M1 修复:去掉 selectedProject 路径比较守卫(闭包过期)。
  // await 后 selectedProject 是旧值,守卫误判。无条件调 selectProject(对齐 GlobalSearchModal:200-204)。
  await selectProject(matchedProject);
  await selectSession(matchedSession);
}

/**
 * 任务看板主组件。
 * 状态自管:taskdocs 列表 + selectedFileName + 解析后的 taskdoc。
 */
export function TaskBoard() {
  const { t } = useTranslation();
  const projects = useAppStore((s) => s.projects);
  const selectedProject = useAppStore((s) => s.selectedProject);
  const selectProject = useAppStore((s) => s.selectProject);

  const [taskdocs, setTaskdocs] = useState<TaskdocMeta[]>([]);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [listState, setListState] = useState<LoadState>('idle');
  const [listError, setListError] = useState<string | null>(null);
  const [taskdoc, setTaskdoc] = useState<Taskdoc | null>(null);
  const [contentState, setContentState] = useState<LoadState>('idle');
  const [contentError, setContentError] = useState<string | null>(null);
  // v4.2.2:只显示有 taskdoc 的项目(下拉过滤),用户反馈同名项目+无 taskdoc 项目太多
  const [projectsWithTaskdocs, setProjectsWithTaskdocs] = useState<Set<string>>(new Set());

  const taskdocDir = selectedProject ? deriveTaskdocDir(selectedProject.actual_path) : '';

  // v4.2.2:projects 变化时批量检查哪些项目有 taskdoc(并行调 listTaskdocs 取 length>0)
  // lazy: 每个 project 一次 IPC,90+ 项目并行可接受(Tauri IPC 快,listTaskdocs 只是 read_dir);
  // 升级触发:项目数 >500 时改后端批量命令 list_projects_with_taskdocs。
  useEffect(() => {
    if (projects.length === 0) {
      setProjectsWithTaskdocs(new Set());
      return;
    }
    let cancelled = false;
    Promise.all(
      projects.map(async (p) => {
        try {
          const dir = deriveTaskdocDir(p.actual_path);
          const list = await listTaskdocs(dir);
          return list.length > 0 ? p.path : null;
        } catch {
          return null;
        }
      }),
    ).then((results) => {
      if (cancelled) return;
      setProjectsWithTaskdocs(new Set(results.filter((r): r is string => r !== null)));
    });
    return () => { cancelled = true; };
  }, [projects]);

  // 派生:只显示有 taskdoc 的项目(selectedProject 即使不在集合里也保留,避免选中态丢失)
  const visibleProjects = useMemo(
    () => projects.filter((p) => p.path === selectedProject?.path || projectsWithTaskdocs.has(p.path)),
    [projects, projectsWithTaskdocs, selectedProject],
  );

  // useEffect#1:依赖 selectedProject.actual_path,listTaskdocs 填左列表 + 默认选第一条
  useEffect(() => {
    if (!selectedProject || !taskdocDir) {
      setTaskdocs([]);
      setSelectedFileName(null);
      setTaskdoc(null);
      setListState('idle');
      return;
    }

    let cancelled = false;
    setListState('loading');
    setListError(null);

    listTaskdocs(taskdocDir)
      .then((list) => {
        if (cancelled) return;
        const sorted = sortByRecency(list);
        setTaskdocs(sorted);
        const first = sorted.length > 0 ? sorted[0] : null;
        setSelectedFileName(first ? first.fileName : null);
        setListState('idle');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setListError(message);
        setListState('error');
      });

    return () => { cancelled = true; };
  }, [selectedProject, taskdocDir]);

  // useEffect#2:依赖 selectedFileName + 项目,readTaskdoc + parseTaskdoc 填右详情
  useEffect(() => {
    if (!selectedFileName || !taskdocDir) {
      setTaskdoc(null);
      setContentState('idle');
      return;
    }

    let cancelled = false;
    setContentState('loading');
    setContentError(null);

    // C1 修复:拼完整路径再传,Rust canonicalize 需绝对路径。
    // taskdocDir 已规范化为正斜杠,用 / 分隔即可(参照 DailyReportViewer:91-92)。
    const fullPath = `${taskdocDir}${taskdocDir.endsWith('/') ? '' : '/'}${selectedFileName}`;
    readTaskdoc(fullPath, taskdocDir)
      .then((md) => {
        if (cancelled) return;
        const parsed = parseTaskdoc(md);
        setTaskdoc(parsed);
        setContentState('idle');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setContentError(message);
        setContentState('error');
      });

    return () => { cancelled = true; };
  }, [selectedFileName, taskdocDir]);

  const handleSelectFile = useCallback((fileName: string) => {
    setSelectedFileName(fileName);
  }, []);

  /**
   * 改动 1:子任务点击 handler。
   * 若点的不是当前选中文件 → 先 selectFile(触发详情重新加载),等渲染后滚动;
   * 若已是当前文件 → 直接滚动到对应 TaskBlock。
   * setTimeout 等 React 渲染 + OverlayScrollbars 挂载完成。
   */
  const handleSubTaskClick = useCallback((fileName: string, taskIndex: number) => {
    if (fileName !== selectedFileName) {
      setSelectedFileName(fileName);
    }
    // 等详情渲染(新选文件需等 parseTaskdoc 跑完,用 setTimeout 兜底)
    setTimeout(() => {
      document.getElementById(`task-${taskIndex}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 100);
  }, [selectedFileName]);

  const handleNavigateToPhase = useCallback(async (leadUuid: string, sessionUuid: string) => {
    await navigateToPhaseStart(leadUuid, sessionUuid);
  }, []);

  const isEmpty = listState === 'idle' && taskdocs.length === 0;
  const hasListError = listState === 'error';
  const hasNoProject = !selectedProject;

  return (
    <div className="h-full flex flex-col">
      {/* 顶部项目下拉 */}
      <div className="shrink-0 border-b border-border/50 bg-card/30 px-3 py-2">
        <div className="flex items-center gap-2">
          <FolderOpen className="w-3.5 h-3.5 text-accent shrink-0" />
          <span className="text-xs font-semibold text-foreground shrink-0">
            {t('session.taskBoard.projectLabel', { defaultValue: 'Project' })}
          </span>
          <select
            className="text-xs bg-transparent border border-border/50 rounded px-2 py-1 text-foreground max-w-[300px] truncate focus:outline-none focus:border-accent"
            value={selectedProject?.path ?? ''}
            onChange={(e) => {
              const matched = projects.find((p) => p.path === e.target.value);
              if (matched) selectProject(matched);
            }}
            disabled={visibleProjects.length === 0}
            aria-label={t('session.taskBoard.projectLabel', { defaultValue: 'Project' })}
          >
            {visibleProjects.length === 0 && (
              <option value="">{t('session.taskBoard.noProjectWithTaskdoc', { defaultValue: 'No projects with task records' })}</option>
            )}
            {visibleProjects.map((p) => (
              <option key={p.path} value={p.path} className="bg-background text-foreground">
                {p.name}
              </option>
            ))}
          </select>
          <ChevronDown className="w-3 h-3 text-muted-foreground shrink-0" />
        </div>
      </div>

      {/* 两栏:左记录列表 + 右详情 */}
      <div className="flex-1 min-h-0 flex">
        {/* 左记录列表 */}
        <aside
          className="w-64 shrink-0 border-r border-border/50 bg-card/30 flex flex-col"
          aria-label={t('session.taskBoard.listAriaLabel', { defaultValue: 'Task records' })}
        >
          <div className="px-3 py-3 border-b border-border/50">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <FileText className="w-3.5 h-3.5 text-accent" />
              {t('session.taskBoard.listTitle', { defaultValue: 'Task Records' })}
            </div>
            <p className="text-2xs text-muted-foreground mt-0.5">
              {t('session.taskBoard.listSubtitle', { count: taskdocs.length, defaultValue: '{{count}} records' })}
            </p>
          </div>
          <OverlayScrollbarsComponent
            className="flex-1"
            options={{ scrollbars: { theme: 'os-theme-custom', autoHide: 'leave' } }}
          >
            {hasListError ? (
              <div className="p-3 text-2xs text-destructive flex items-start gap-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{listError}</span>
              </div>
            ) : listState === 'loading' ? (
              <div className="p-3 flex items-center gap-1.5 text-2xs text-muted-foreground">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                {t('session.taskBoard.loading', { defaultValue: 'Loading...' })}
              </div>
            ) : (
              <ul className="py-1">
                {taskdocs.map((td) => {
                  const isActive = td.fileName === selectedFileName;
                  // 改动 1:选中项的 taskdoc 已就绪时展开子任务树(懒加载)
                  const showSubTasks = isActive && taskdoc && taskdoc.tasks.length > 0;
                  // 副标题:选中项取 overallGoal 首句;未选中无副标题
                  const subtitle = isActive && taskdoc
                    ? extractFirstSentence(taskdoc.overview.overallGoal)
                    : '';
                  return (
                    <li key={td.fileName}>
                      {/* 父条目 */}
                      <button
                        type="button"
                        onClick={() => handleSelectFile(td.fileName)}
                        aria-current={isActive ? 'true' : undefined}
                        className={cn(
                          'w-full text-left px-3 py-2 transition-colors flex flex-col gap-0.5',
                          isActive
                            ? 'bg-accent/15 text-accent border-l-2 border-accent'
                            : 'text-muted-foreground hover:text-foreground hover:bg-muted/50 border-l-2 border-transparent',
                        )}
                      >
                        <span className="flex items-center gap-1.5">
                          <FileText className="w-3 h-3 shrink-0" />
                          <span className="font-mono text-xs flex-1 truncate">{stripExtension(td.fileName)}</span>
                          {td.generatedAt && (
                            <span
                              className="text-2xs text-muted-foreground/70 shrink-0"
                              title={td.generatedAt}
                            >
                              {formatRelative(td.generatedAt)}
                            </span>
                          )}
                        </span>
                        {subtitle && (
                          <span className="text-2xs text-muted-foreground pl-6 truncate" title={taskdoc?.overview.overallGoal ?? ''}>
                            {subtitle}
                          </span>
                        )}
                      </button>
                      {/* 子任务列表(选中且 taskdoc 就绪时展开) */}
                      {showSubTasks && taskdoc && (
                        <ul className="pb-1">
                          {taskdoc.tasks.map((task, taskIdx) => {
                            const phases = getTaskPhases(task);
                            return (
                              <li key={taskIdx}>
                                <button
                                  type="button"
                                  onClick={() => handleSubTaskClick(td.fileName, taskIdx)}
                                  className="w-full text-left pl-6 pr-3 py-1 text-2xs text-muted-foreground hover:text-foreground hover:bg-muted/30 transition-colors flex items-center gap-1.5 border-l-2 border-transparent"
                                >
                                  {/* 阶段色圆点(该 task 经历的阶段去重) */}
                                  <span className="flex items-center gap-0.5 shrink-0">
                                    {phases.map((ph) => (
                                      <span key={ph} className={cn('w-1.5 h-1.5 rounded-full', PHASE_DOT_COLORS[ph])} />
                                    ))}
                                  </span>
                                  <span className="truncate">{task.title}</span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </OverlayScrollbarsComponent>
        </aside>

        {/* 右详情 */}
        <div className="flex-1 min-w-0 flex flex-col">
          {hasNoProject ? (
            <div className="h-full flex flex-col items-center justify-center px-6 text-center">
              <div className="w-16 h-16 rounded-2xl bg-muted/50 flex items-center justify-center mb-4">
                <FolderOpen className="w-8 h-8 text-muted-foreground/50" />
              </div>
              <p className="text-base font-medium text-foreground mb-1">
                {t('session.taskBoard.noProjectTitle', { defaultValue: 'Select a project' })}
              </p>
              <p className="text-sm text-muted-foreground max-w-sm">
                {t('session.taskBoard.noProjectDesc', { defaultValue: 'Choose a project from the dropdown above to view its task records.' })}
              </p>
            </div>
          ) : isEmpty ? (
            <div className="h-full flex flex-col items-center justify-center px-6 text-center">
              <div className="w-16 h-16 rounded-2xl bg-muted/50 flex items-center justify-center mb-4">
                <FileText className="w-8 h-8 text-muted-foreground/50" />
              </div>
              <p className="text-base font-medium text-foreground mb-1">
                {t('session.taskBoard.emptyTitle', { defaultValue: 'No task records' })}
              </p>
              <p className="text-sm text-muted-foreground max-w-sm">
                {t('session.taskBoard.emptyDesc', { defaultValue: 'No taskdoc files found in this project. Task records are generated during session landing.' })}
              </p>
              <p className="text-2xs text-muted-foreground/70 mt-3 font-mono break-all">
                {taskdocDir}
              </p>
            </div>
          ) : contentState === 'error' ? (
            <div className="h-full flex flex-col items-center justify-center px-6 text-center">
              <AlertCircle className="w-8 h-8 text-destructive mb-3" />
              <p className="text-sm font-medium text-foreground mb-1">
                {t('session.taskBoard.loadErrorTitle', { defaultValue: 'Failed to load' })}
              </p>
              <p className="text-xs text-muted-foreground">{contentError}</p>
            </div>
          ) : (
            <OverlayScrollbarsComponent
              className="flex-1"
              options={{ scrollbars: { theme: 'os-theme-custom', autoHide: 'leave' } }}
            >
              <div className="p-3 md:p-6">
                {contentState === 'loading' ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {t('session.taskBoard.loading', { defaultValue: 'Loading...' })}
                  </div>
                ) : taskdoc ? (
                  <TaskdocDetail taskdoc={taskdoc} onNavigateToPhase={handleNavigateToPhase} />
                ) : null}
              </div>
            </OverlayScrollbarsComponent>
          )}
        </div>
      </div>
    </div>
  );
}
