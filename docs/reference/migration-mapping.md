# Claude Code 数据迁移对照表（最终版）

**备份位置**: `C:\Users\Ruskin\cchv-data-migration-backup-20260709-074305`
**迁移操作**: 将旧 Desktop 路径下的 JSONL 会话文件移到新 SynologyDrive 路径对应的目录

## 编码规则
- 驱动器字母小写，其余 ASCII 保留原大小写
- 路径分隔符 `\` `/` 和冒号 `:` → `-`
- 每个非 ASCII 字符（中文等） → `-`

## 合并决策（已确认）
- ✅ SiteVision 相关 5 个旧目录 → 全部合并到 `e--SynologyDrive-26--------SiteVision`
- ✅ 智子人流 18 sessions → 合并到阿里-智子人流目录
- ✅ LabPulse 2 个旧目录（实验室管理平台 + LabPulse）→ 合并到同一目录

---

## 最终映射表

### 合并组 A: SiteVision → `e--SynologyDrive-26--------SiteVision` (MERGE, 14 existing)

| # | 旧项目 | Ses | 旧 .claude 目录 |
|---|--------|-----|-----------------|
| A1 | SiteVision 主项目 | 73 | `c--Users-Ruskin-Desktop-26------SiteVision` |
| A2 | SiteVision/site-vision-frontend | 2 | `c--Users-Ruskin-Desktop-26------SiteVision-site-vision-frontend` |
| A3 | SiteVision worktree: compassionate | 1 | `C--Users-Ruskin-Desktop-26------SiteVision--claude-worktrees-compassionate-bouman-d73cfc` |
| A4 | SiteVision worktree: eager | 1 | `C--Users-Ruskin-Desktop-26------SiteVision--claude-worktrees-eager-curran-7f224a` |
| A5 | SiteVision worktree: magical | 1 | `C--Users-Ruskin-Desktop-26------SiteVision--claude-worktrees-magical-curie-42c8cd` |

**合计**: 78 旧 sessions + 14 已有 = 92 sessions

### 合并组 B: LabPulse → `e--SynologyDrive-26--------LabPulse` (CREATE)

| # | 旧项目 | Ses | 旧 .claude 目录 |
|---|--------|-----|-----------------|
| B1 | 实验室管理平台（含 worktree 子对话） | 127 | `C--Users-Ruskin-Desktop-26-------------` |
| B2 | LabPulse（原型类下） | 2 | `c--Users-Ruskin-Desktop-26----------LabPulse` |

**合计**: 129 sessions

### 合并组 C: 阿里-智子人流 → `e--SynologyDrive-26-----------------------` (CREATE)

| # | 旧项目 | Ses | 旧 .claude 目录 |
|---|--------|-----|-----------------|
| C1 | 智子人流（含 PassengerFlowManagement、zhizi-frontend 等子目录） | 18 | `C--Users-Ruskin-Desktop-26----------` |

**合计**: 18 sessions
**注意**: `e--SynologyDrive-26--------PassengerFlowManagement` 已有 2 sessions，保持独立不合并

### 独立迁移

| # | 旧项目 | Ses | 旧 .claude 目录 | 新 .claude 目录 | 操作 |
|---|--------|-----|-----------------|-----------------|------|
| D1 | CSPON交通-选址部分 | 1 | `C--Users-Ruskin-Desktop-26------CSPON-------` | `e--SynologyDrive-26--------CSPON-------` | CREATE |
| D2 | ClaudeScholar | 2 | `C--Users-Ruskin-Desktop-26------ClaudeScholar` | `e--SynologyDrive-26--------ClaudeScholar` | CREATE |
| D3 | Hermes | 3 | `C--Users-Ruskin-Desktop-26------Hermes` | `e--SynologyDrive-26--------Hermes` | CREATE |
| D4 | 实验室网站 → HomePage | 3 | `c--Users-Ruskin-Desktop-26-----------` | `e--SynologyDrive-26--------HomePage` | CREATE |
| D5 | AI-Harness-Kit | 1 | `c--Users-Ruskin-Desktop-26------AI-Harness-Kit` | `e--SynologyDrive-26--------AI-Harness-Kit` | CREATE |
| D6 | PPT制作工具 | 3 | `c--Users-Ruskin-Desktop-26------PPT----` | `e--SynologyDrive-26--------PPT----` | CREATE |
| D7 | cspon平台/cspon → CSPONPlatform | 1 | `c--Users-Ruskin-Desktop-26------cspon---cspon` | `e--SynologyDrive-26--------CSPONPlatform` | CREATE |

**合计**: 14 sessions

---

## 汇总
- **15 个旧目录** → **10 个新目录**
- **239 sessions** 需要迁移
- 3 个合并组 (A/B/C) + 7 个独立迁移 (D1-D7)
- 1 个需 MERGE (SiteVision 已有 14 sessions)
- 9 个需 CREATE

## 不迁移的目录（保留原位）
- `e--SynologyDrive-26--------PassengerFlowManagement` (2 sessions) — 独立项目，不合并到阿里-智子人流
- `e--SynologyDrive-26--------claude-code-history-viewer` (2 sessions) — 本项目，不需要迁移

## ZCode SQLite 迁移（待执行）
ZCode 的 session 表有 `directory` 列，需要 UPDATE 旧 directory 值为新路径。
