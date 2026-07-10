/**
 * HarnessBadges - harness 使用徽标渲染
 *
 * 紧凑渲染 HarnessUsage 的各字段:agent 调度/skill/planning/automemory 等。
 * TaskCard 和 PhaseStream 共用此组件。
 * 设计依据见 task_plan.md Step4「HarnessBadges」节。
 */

import type { HarnessUsage } from './types';

/** agent type → 图标映射 */
const AGENT_ICONS: Record<string, string> = {
  critic: '\u{1F6E1}',     // 🛡
  reviewer: '\u{1F441}',    // 👁
  implementer: '\u{1F527}', // 🔧
  tester: '\u{1F9EA}',      // 🧪
  debugger: '\u{1F41B}',    // 🐛
  explorer: '\u{1F50D}',    // 🔍
  researcher: '\u{1F4DA}',  // 📚
};

/** 未知 agent type 的兜底图标 */
const DEFAULT_AGENT_ICON = '\u{1F916}'; // 🤖

/** 单个 agent 调用徽标 */
function AgentBadge({ type, count }: { type: string; count: number }) {
  const icon = AGENT_ICONS[type] ?? DEFAULT_AGENT_ICON;
  return (
    <span className="inline-flex items-center gap-0.5 text-xs text-gray-600 bg-gray-100 rounded px-1.5 py-0.5">
      <span>{icon}</span>
      <span>{count}</span>
    </span>
  );
}

/** skill / slashCommand chip 列表(最多 maxVisible 个,超出 +N) */
function ChipList({ items, maxVisible }: { items: string[]; maxVisible: number }) {
  if (items.length === 0) return null;
  const visible = items.slice(0, maxVisible);
  const overflow = items.length - maxVisible;
  return (
    <span className="inline-flex items-center gap-1 flex-wrap">
      {visible.map((item, i) => (
        <span key={i} className="text-xs text-gray-600 bg-gray-100 rounded px-1.5 py-0.5 truncate max-w-[120px]">
          {item}
        </span>
      ))}
      {overflow > 0 && (
        <span className="text-xs text-gray-400">+{overflow}</span>
      )}
    </span>
  );
}

/** 单个图标+布尔徽标 */
function IconBadge({ icon, active }: { icon: string; active: boolean }) {
  if (!active) return null;
  return <span className="text-sm">{icon}</span>;
}

/**
 * 渲染 HarnessUsage 徽标。全空时不渲染任何内容。
 * 紧凑布局,不占太多空间。
 */
export function HarnessBadges({ harness }: { harness: HarnessUsage }) {
  const hasContent =
    harness.agentCalls.length > 0 ||
    harness.skills.length > 0 ||
    harness.planningFiles ||
    harness.automemoryWrites ||
    harness.basicMemory ||
    harness.slashCommands.length > 0 ||
    harness.decisionPoints > 0 ||
    harness.hasCommit;

  if (!hasContent) return null;

  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      {/* agent 调度 */}
      {harness.agentCalls.map((ac: { type: string; count: number }) => (
        <AgentBadge key={ac.type} type={ac.type} count={ac.count} />
      ))}

      {/* skills */}
      <ChipList items={harness.skills} maxVisible={3} />

      {/* planning / automemory / basicMemory */}
      <IconBadge icon="\u{1F4C1}" active={harness.planningFiles} />  {/* 📁 */}
      <IconBadge icon="\u{1F9E0}" active={harness.automemoryWrites} /> {/* 🧠 */}
      <IconBadge icon="\u{1F517}" active={harness.basicMemory} />     {/* 🔗 */}

      {/* slash commands */}
      <ChipList items={harness.slashCommands} maxVisible={2} />

      {/* 决策点 */}
      {harness.decisionPoints > 0 && (
        <span className="inline-flex items-center gap-0.5 text-xs text-gray-600 bg-gray-100 rounded px-1.5 py-0.5">
          <span>{'❓'}</span> {/* ❓ */}
          <span>{harness.decisionPoints}</span>
        </span>
      )}

      {/* commit */}
      <IconBadge icon="✅" active={harness.hasCommit} /> {/* ✅ */}
    </div>
  );
}
