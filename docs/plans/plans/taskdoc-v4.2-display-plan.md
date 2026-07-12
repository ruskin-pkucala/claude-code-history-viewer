# taskdoc v4.2 修改计划

> 2026-07-12 | 用户反馈四问题修复

## 问题根因(已确认)

### 问题1:runtime-landing 报告 phase 消息区间统计全 0
- **根因**:runtime-landing 报告(2d2e017b 两份)的 phase 区间字段写的是 `session 前段`/`session 中段` 自然语言,parseBoundary 正则 `msg\s+(\d+)\s*-\s*(\d+)\s*\((\d+)\s*条\)` + 降级 `\d+` 都匹配不到数字,返回全 0
- **对照**:5ed9044c(offline-llm)区间写 `msg 7-136 (130 条)`,解析正确
- **影响**:PhaseStream 第 173 行 `phaseMsgCount` 显示 `0 msgs`,右上角 `0-0`;但 sessionStats 的 phaseCount/taskCount 对(phase 解析出来了)
- **不是代码 bug,是落盘报告内容格式问题**

**修正后方案(critic Critical-2 采纳选项 A:一致诚实)**:
- **解析器**:不加编造逻辑,保持诚实 0(无数据源时诚实的 0 比编造数字好)
- **既有报告不修 phase 区间**:保持 `session 前段` 自然语言,解析器返回 0。**不自相矛盾地"估算分配"**——估算的数字同样是假数据
- **模板层**:强约束下次必须写 `msg X-Y (N 条)` 格式
- **UI 层体验优化**:phase 的 messageCount 为 0 时,PhaseStream 不显示 `0 msgs` / `0-0`(改为不显示消息数 badge,或显示"未记录区间"灰色小字),避免误导用户以为真有 0 条消息

### 问题2:左列表无相对时间 + 无倒序
- taskdoc frontmatter 有 `generated: 2026-07-12`,可算"多少时间前"
- 当前左列表按文件名排序,无时间维度

### 问题3:CommitGroup 展开无文件
- **根因(critic Critical-1 修正)**:v4.1 报告改动文件区第 123-131 行——6 个 commit 行(顶层 `-`)后跟 3 个文件行(顶层 `-`,非缩进,是 `.planning/` 和模板文件,未 commit)。parseChangedFilesSection 只看 `^\s*-\s*` 前缀**不看缩进层级**,导致这 3 个文件行被归到最后一个 commit `caed3c4`(但它们不属于该 commit)。所以 commit 1-5 的 files=[],commit 6 的 files=3(归错)
- **对照**:v4 版 2d2e017b 报告改动文件区是平铺 15 个 `- \`path\` — note`(无 commit 行),降级为单 CommitGroup,files=15 ✓
- **根因本质**:commit 行和文件行无缩进层级区分,解析器无法正确关联;且未 commit 文件与 commit 文件混在一起

**修正后方案**:
- **模板层**:① commit 行下必须跟缩进文件行;② **未 commit 的文件(如 `.planning/`/模板)放独立"未分组"区**(降级为 commit="" 的单 CommitGroup),不与 commit 行混
- **解析器层**:parseChangedFilesSection 当前逻辑已能处理(无 commit 行→降级单 group)。可选增强:文件行顶层非缩进 + 前面有 commit 行时,视为未分组(开新 group)。**但 critic 未要求改解析器逻辑,保持现状**——模板指引把未 commit 文件单独分区即可避免归错
- **既有报告**:`cchv_2d2e017b_v4_1.taskdoc.md` 第 129-131 行的 3 个未 commit 文件从最后 commit 下移出,单独成区(或给每个 commit 补正确文件行——但 runtime-landing 主窗口记得每个 commit 改了什么,可补)

### 问题4:验证结果/需注意分段冗长
- 当前 VerificationItemsDisplay/NoteItemsDisplay 是 `category 标题 + items 列表`的分段式,无折叠
- 用户要求:改 CommitGroup 同款折叠容器,给摘要/数字统计,全绿可空折叠,有失败才展开

## 方案

### 改动1:解析器对模糊区间降级 + 模板强制格式(问题1)

**两层修**:

**A. 模板层**(`~/.claude/templates/landing-report.md`):
- 区间字段格式要求:`msg <startIdx>-<endIdx> (<count> 条)`
- runtime-landing 时主窗口知道当前 session 的消息数,可写实际行号区间(至少写 `msg 1-30 (30 条)` 量级)
- 给出范例:即使不知道精确行号,也要写 `msg 1-15 (15 条)` 而非 `session 前段`

**B. 解析器层**(`parseTaskdoc.ts`):
- parseBoundary 对模糊区间(`session 前段`)保持返回 0(无数据源时诚实的 0 比编造数字好)
- 但加一个降级:如果区间有 `前段/中段/后段` 关键词,可以给一个 placeholder 提示而非全 0
- **决策:不加降级编造数字**——诚实的 0 + 模板指引下次写对,比编造数字符合"不怕丢"精神(编造的数字是假数据,更危险)。只在模板层强约束

**C. 既有报告修复**:
- 2d2e017b 两份报告的 phase 区间字段手动改为 `msg X-Y (N 条)` 格式(根据实际 messageCount 估算)
- 或者:解析器从 task.messageCount 反推(但 task 的 messageCount 也来自 parseBoundary,同样 0)

**最终决策**:
- 模板加强制格式指引(主)
- 解析器不加编造逻辑(保持诚实 0)
- 既有 2d2e017b 两份报告手动修区间字段(根据 session 消息总数 60/30 估算分配)

### 改动2:左列表加相对时间 + 按时间倒序(问题2)

**TaskBoard.tsx**:
- listTaskdocs 返回的 TaskdocMeta 需带时间。当前只返回 session/project/fileName/sizeBytes
- **方案A(后端加字段)**:TaskdocMeta 加 `generatedAt: string`(从 frontmatter `generated:` 字段解析),list_taskdocs 返回
- **方案B(前端从文件 mtime)**:左列表用文件修改时间。但 frontmatter 的 `generated:` 更准(mtime 可能受 git/编辑影响)
- **决策走方案A**:后端解析 generated 字段(已有 parse_frontmatter_id 模式,加个 generated 解析),前端算相对时间

**相对时间显示**:
- 复用项目已有相对时间工具(会话面板的"X天前"逻辑),或写个简单 formatRelative
- 显示在 fileName 右侧,灰色小字

**排序**:
- 左列表按 generatedAt 倒序(最新在上)
- 当前按 fileName 字典序,改为按时间倒序

### 改动3:CommitGroup 文件行渲染 + 模板指引(问题3)

**模板层**(`landing-report.md`):
- 改动文件区格式指引:`- commit <hash>: <message>` 后**必须**跟缩进的 `- \`path\` — note` 文件行
- 给范例

**解析器层**:parseChangedFilesSection 当前逻辑已对(commit 行创建 group,后续文件行 push 到 group.files)。问题纯在落盘报告没写文件行。解析器不需改。

**渲染层**:CommitGroupItem 当前 `group.files.map` 已对。不需要改。

**既有报告**:
- v4.1 版 2d2e017b 报告改动文件区:6 个 commit 行,每个下面补缩进文件行
- v4 版 2d2e017b 报告改动文件区:平铺格式,降级为单 group,已能显示 ✓(不重写)

### 改动4:验证结果/需注意改折叠容器(问题4)

**TaskdocDetail.tsx**:
- VerificationItemsDisplay 改为:每个 category 一个折叠容器
  - 标题:`category 名 + items.length + 关键词状态标签`(critic Major-2:不从文本正则挖数字,用 items.length + 状态色)
  - 状态色:items 里有 `fail`/`error`(非 0)/`失败` → 红色,全绿(`0 error`/`passed`/`通过`) → 绿色,中性 → 默认
  - 默认折叠(全绿),有 fail/error 才默认展开
- NoteItemsDisplay 同样改折叠容器
  - 标题:`category 名 + items.length 条`
  - 默认折叠(需注意通常条目少,展开看也行;有 `技术债`/`断裂`/`未生效` → 默认展开)

**摘要怎么算(critic Major-2 采纳)**:
- 验证:标题 = `category 名 (N items)` + 状态色(关键词扫描 items 文本,有 fail/error→红,全绿→绿)
- 需注意:标题 = `category 名 (N items)`,有 tech-debt/breakage 关键词→橙色标记
- **不从文本正则提取数字**(避免 "reviewer: APPROVE WITH COMMENTS, 3 Minor" 误提取 "3")

**折叠容器复用(critic Minor-2 采纳)**:不新写组件,复用 CommitGroupItem 的紧凑折叠模式(border + px-2 py-1 + ChevronRight)。提取一个通用折叠原语 `<Collapsible>`(只管 open/toggle + 透传 className)或直接内联同样的 toggle 逻辑

## 实施批次

### 批次1:模板更新(问题1+3 写侧根因)
- `~/.claude/templates/landing-report.md`:
  - 区间字段:已有 `msg X-Y (N 条)` 格式定义(第 41 行),加**强制提醒**:"不可写 session 前段等自然语言,runtime-landing 时至少写 `msg <估计行号> (<条>) ` 量级"
  - 改动文件区:已有 commit 下缩进文件行格式(第 82-87 行),加**强制提醒**:"未 commit 文件(如 .planning/模板)放独立未分组区,不与 commit 行混"
  - 给范例对比(正例 vs 错例)

### 批次2:后端 TaskdocMeta 加 generatedAt(问题2 数据源)
- `src-tauri/src/commands/taskdoc.rs`:parse_frontmatter_id 加 generated 字段解析(复用 SESSION_LINE_RE 模式加 GENERATED_LINE_RE),TaskdocMeta 加 generated_at
- `src/services/taskdocApi.ts`:TaskdocMeta 接口加 generatedAt
- **critic Major-1 空值降级**:generatedAt 为空(旧格式/遗漏)返回空字符串;前端排序空值降级到 fileName 字典序兜底;相对时间空时不显示
- Rust 测试:parse_frontmatter 提取 generated + 空 generated 降级

### 批次3:前端左列表相对时间 + 倒序(问题2)
- `src/components/TaskBoard/TaskBoard.tsx`:左列表按 generatedAt 倒序(空降级 fileName)+ 显示相对时间
- **critic Minor-1**:grep 确认项目无 formatRelative(已确认 src/utils/time.ts 只有 formatDate/formatTime/formatDateDivider/formatDuration),新写 formatRelative
- formatRelative:用 `Intl.RelativeTimeFormat` + 现有 i18n locale(getLocale),不新增 i18n key;输入 generatedAt(YYYY-MM-DD),输出"N 天前"

### 批次4:验证/需注意折叠容器(问题4)
- `src/components/TaskBoard/TaskdocDetail.tsx`:VerificationItemsDisplay/NoteItemsDisplay 改折叠
- 摘要:category 名 + items.length + 关键词状态色(critic Major-2,不从文本正则挖数字)
- 折叠容器复用 CommitGroupItem 紧凑模式(critic Minor-2,不新写组件)
- 提取通用 `<Collapsible>` 原语(open/toggle + className 透传)

### 批次5:既有报告修复(问题1+3 既有数据)
- **critic Critical-2 选项 A**:`cchv_2d2e017b.taskdoc.md` + `cchv_2d2e017b_v4_1.taskdoc.md` 的 phase 区间**不修**(保持 session 前段,解析器诚实返回 0)。UI 层(批次4 的 PhaseStream)处理 0 值显示
- **critic Critical-1**:`cchv_2d2e017b_v4_1.taskdoc.md` 第 129-131 行的 3 个未 commit 文件从最后 commit 下移出,单独成未分组区(或给每个 commit 补正确文件行——runtime-landing 主窗口记得每个 commit 改了什么,可补,选此)
- v4 版 `cchv_2d2e017b.taskdoc.md` 改动文件区平铺 15 文件已能降级显示 ✓(critic Major-3 修正:15 非 13),不动
- `cchv_5ed9044c.taskdoc.md` 区间格式已对(`msg 7-136 (130 条)`)✓,改动文件平铺降级 ✓,不动

### 批次6:i18n(critic Minor-3 预估 key)
- 相对时间:走 JS `Intl.RelativeTimeFormat`,不新增 key
- 折叠摘要:可能新增 1-2 key(`session.taskBoard.itemsCount` = "{{count}} items"),5 语言
- 如批次4 完成后确认无需新 key,跳过此批

## 验证
1. tsc + vitest + lint + i18n:validate
2. parseTaskdoc 单测加:模糊区间(`session 前段`)返回 0 的断言(锁定不编造)
3. Rust 测试:parse_frontmatter 提取 generated
4. 集成验证:跑 parseTaskdoc 对修后的 2d2e017b 两份报告,确认区间数字非 0 + CommitGroup files 非空
5. GUI 实测留用户

## 不做(YAGNI)
- 不在解析器编造模糊区间的数字(诚实 0 + 模板指引)
- 不重生成 5ed9044c(它的区间格式已对,CommitGroup 是平铺降级已能显示)
- v5 覆盖度扩展(下轮)
