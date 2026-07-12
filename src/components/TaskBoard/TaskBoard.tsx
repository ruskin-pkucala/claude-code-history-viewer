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

import { useEffect, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileText, FolderOpen, Loader2, AlertCircle, ChevronDown } from 'lucide-react';
import { OverlayScrollbarsComponent } from 'overlayscrollbars-react';
import { useAppStore } from '@/store/useAppStore';
import { listTaskdocs, readTaskdoc, type TaskdocMeta } from '@/services/taskdocApi';
import { parseTaskdoc, type Taskdoc } from './helpers/parseTaskdoc';
import { TaskdocDetail } from './TaskdocDetail';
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
 * 从文件名去掉 .taskdoc.md 后缀,显示用。
 */
function stripExtension(fileName: string): string {
  return fileName.replace(/\.taskdoc\.md$/, '');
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

  const taskdocDir = selectedProject ? deriveTaskdocDir(selectedProject.actual_path) : '';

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
        setTaskdocs(list);
        const first = list.length > 0 ? list[0] : null;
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
            disabled={projects.length === 0}
            aria-label={t('session.taskBoard.projectLabel', { defaultValue: 'Project' })}
          >
            {projects.length === 0 && (
              <option value="">{t('session.taskBoard.noProject', { defaultValue: 'No projects' })}</option>
            )}
            {projects.map((p) => (
              <option key={p.path} value={p.path}>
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
                  return (
                    <li key={td.fileName}>
                      <button
                        type="button"
                        onClick={() => handleSelectFile(td.fileName)}
                        aria-current={isActive ? 'true' : undefined}
                        className={cn(
                          'w-full text-left px-3 py-2 text-xs font-mono transition-colors flex items-center gap-1.5',
                          isActive
                            ? 'bg-accent/15 text-accent border-l-2 border-accent'
                            : 'text-muted-foreground hover:text-foreground hover:bg-muted/50 border-l-2 border-transparent',
                        )}
                      >
                        <FileText className="w-3 h-3 shrink-0" />
                        {stripExtension(td.fileName)}
                      </button>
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
