# 任务交付书:基于 claude-code-history-viewer 二次开发

> 本文档自包含。请完整阅读后再动手。文末有「执行检查清单」。

---

## 0. 一句话目标

把开源项目 **claude-code-history-viewer (CCHV)** fork 到本地,在它已有的「跨工具会话浏览器 + 像素时间线 + 热力图 + 导出」基础上,**新增一个 ZCode provider**,并扩展 Git 提交关联与每日总结导出,做成一个能做「AI 会话宏观管理」的看板工具。

分阶段推进,**阶段 0(跑通验证)是当前唯一要执行的范围**。阶段 1-3 待阶段 0 完成后、由用户确认 Board 体验达标后再启动。

---

## 1. 环境事实(已核验,不要重复探测)

| 项 | 值 |
|----|----|
| 操作系统 | Windows 11 (win32 10.0.26200 x64),Shell = cmd.exe |
| Rust | rustc 1.96.0 / cargo 1.96.0 ✅ |
| Node | v24.13.0 ✅ |
| pnpm | 10.28.1(项目要求 pnpm@10.13.1,corepack 会自动锁定)✅ |
| git | 2.33.0.windows.2(偏旧,但够用)|
| gh CLI | 2.95.0,已认证,账号 `ruskin-pkucara`,scopes 含 `repo` ✅ |
| E 盘可用空间 | 499 GB ✅ |

### 目标 clone 路径(已确认为空目录)
```
E:\SynologyDrive\26年工作\工具类\claude-code-history-viewer
```

### 用户的三处 AI 会话数据(都在本地,只读消费即可)

**① Claude Code / Claude Code for VSCode**
- 路径:`C:\Users\Ruskin\.claude\projects\<项目slug>\*.jsonl`
- 规模:**36 个项目 / 1412 个 session**
- 格式:每行一个 JSON 事件;首条 `type:"user"` 的 `message.content` 即主题
- **CCHV 原生支持,无需任何改动即可自动发现**

**② ZCode(本机正在使用的工具,你读这段文字的就是它)**
- 路径:`C:\Users\Ruskin\.zcode\cli\db\db.sqlite`
- 规模:**83 个 session**(最早 2026-06-18)
- 格式:SQLite。核心是 `session` 表,字段非常丰富(见下方 schema)
- **CCHV 不支持,这是本次二次开发的核心新增项**

**③ Git 提交**(分散在各项目仓库)
- 用各项目目录的 `git log` 按时间窗与 session 关联
- CCHV 已定义 `GitCommit` 结构体但未做关联,是阶段 2 的工作

### ZCode db.sqlite 的关键 schema(阶段 1 会用到,先记下)

```sql
CREATE TABLE session (
  id text primary key,              -- 形如 sess_xxx 或 sess_subagent_xxx
  project_id text not null,         -- 形如 proj_c-users-ruskin-desktop
  directory text not null,          -- 真实工作目录,如 C:\Users\Ruskin\Desktop
  slug text not null,
  title text not null,              -- ★ 会话主题,直接可用(无需再调 AI 总结)
  version text not null,
  summary_additions integer,        -- ★ 代码新增行数(部分 session 为 NULL)
  summary_deletions integer,        -- ★ 代码删除行数
  summary_files integer,            -- ★ 变更文件数
  summary_diffs text,               -- 完整 diff 文本
  time_created integer not null,    -- ★ 毫秒级 unix 时间戳
  time_updated integer not null,
  task_type text default 'interactive',  -- interactive / subagent_child / ...
  title_source text default 'first_input',
  ...
);

CREATE TABLE message (
  id text primary key,
  session_id text references session(id),
  time_created integer not null,
  time_updated integer not null,
  data text not null                 -- JSON,含 role/content
);

CREATE TABLE part (                  -- 消息内的细分块(工具调用/结果等)
  id text primary key,
  message_id text references message(id),
  session_id text,
  time_created integer not null,
  data text not null
);
```

**最实用的查询**:
```sql
SELECT title, datetime(time_created/1000,'unixepoch','localtime') AS created,
       task_type, summary_additions, summary_deletions, summary_files
FROM session ORDER BY time_created DESC;
```

---

## 2. CCHV 架构速览(已读源码确认,都是事实)

- **技术栈**:Tauri 2(Rust 后端 `src-tauri/`)+ React 19 + Zustand + Tailwind v4 + Radix UI(`src/`)
- **已内置的能力**(你不需要重写):
  - 25 个 provider 插件(`src-tauri/src/providers/*.rs`,一文件一 provider)
  - **SessionBoard**:像素时间线(`src/components/SessionBoard/SessionBoard.tsx`)
  - **SessionActivityTimeline + ContributionGrid**:每日热力图
  - **RecentEditsViewer**:代码 diff 查看
  - **HTML/JSON 导出**:`src-tauri/src/export.rs`
- **provider 架构极干净**:**无 trait、无宏**,每个 provider 就是几个约定名字的公开函数。新增一个 provider = 复制模板文件 + 改 8 处 Rust + 5 处前端。
- **最佳模板**:`src-tauri/src/providers/kiro.rs`(247 行,读 SQLite,完整实现了 5 个函数)—— 阶段 1 的 ZCode provider 就照它抄。

### provider 必须实现的 5 个公开函数(签名)
```rust
pub fn detect() -> Option<ProviderInfo>;
pub fn scan_projects() -> Result<Vec<ClaudeProject>, String>;
pub fn load_sessions(project_path: &str, exclude_sidechain: bool) -> Result<Vec<ClaudeSession>, String>;
pub fn load_messages(session_path: &str) -> Result<Vec<ClaudeMessage>, String>;
pub fn search(query: &str, limit: usize) -> Result<Vec<ClaudeMessage>, String>;
```

### Board 时间线唯一强依赖的字段(阶段 1 必须填对)
前端 `useActivityData.ts` 仅消费 `session.last_message_time`(RFC3339 字符串)做按日分桶。
→ ZCode provider 只要把 `time_created`(毫秒时间戳)转成 RFC3339 填进 `last_message_time`/`first_message_time`/`last_modified`,时间线就能渲染。工具里有 `crate::utils::ms_to_iso()` 可直接用。

---

## 3. 阶段 0:跑通 CCHV 验证(★ 当前唯一执行范围 ★)

### 目标
让用户亲手看到 CCHV 接入 1412 个 Claude session 后的 Board/热力图/时间线效果,确认是否符合「宏观管理」预期,再决定是否投入阶段 1。

### 步骤(严格按序)

**步骤 1 — Fork 并 clone 到指定路径**
```bash
# 在 cmd 或 git-bash 里执行。fork 会推送到用户 GitHub 账号 ruskin-pkucala。
gh repo fork jhlee0409/claude-code-history-viewer --clone --remote
```
⚠️ `gh repo fork --clone` 默认 clone 到**当前工作目录下的同名子目录**。需要先 cd 到目标父目录,再 fork,再把目录移过去;或直接用下面更可控的方式:
```bash
# 推荐:手动 clone(拿到完整 git 历史,可推送)
cd "E:\SynologyDrive\26年工作\工具类"
git clone https://github.com/jhlee0409/claude-code-history-viewer.git claude-code-history-viewer
cd claude-code-history-viewer
# 再 fork 到账号下,并把 fork 设为 origin、上游设为 upstream
gh repo fork jhlee0409/claude-code-history-viewer --remote=false
git remote set-url origin https://github.com/ruskin-pkucala/claude-code-history-viewer.git
git remote add upstream https://github.com/jhlee0409/claude-code-history-viewer.git
git remote -v   # 验证:origin=ruskin-pkucala, upstream=jhlee0409
```
> 注意:旧 git(2.33)可能不支持某些新 flag,上面的命令都用了最基础的形式,安全。

**步骤 2 — 绕过 just/mise(关键!否则构建会失败)**

CCHV 的 `src-tauri/tauri.conf.json` 第 9-10 行用了 `just vite-dev` / `just frontend-build`,而 justfile 又依赖 `mise` 工具链管理器。为最快验证,把这两行改成直接调用 vite/pnpm:

编辑 `src-tauri/tauri.conf.json`:
```json
"beforeDevCommand": "vite",
"beforeBuildCommand": "pnpm build",
```
(原来是 `"just vite-dev"` 和 `"just frontend-build"`)

这样完全绕过 just/mise。**这是一次性本地改动,建议先不要 commit**,或单独 commit 标注 `chore: bypass just/mise for local windows build`。

**步骤 3 — 安装前端依赖**
```bash
cd "E:\SynologyDrive\26年工作\工具类\claude-code-history-viewer"
pnpm install
```
- 项目 `packageManager` 字段锁定 pnpm@10.13.1,corepack 会自动处理。
- 依赖较多,首次可能 3-8 分钟。若卡住/超时,切国内镜像:
  ```bash
  pnpm config set registry https://registry.npmmirror.com
  pnpm install
  ```

**步骤 4 — 首次构建运行**
```bash
pnpm tauri:dev
```
- 首次会编译整个 Rust 后端,**预计 5-15 分钟**(之后增量很快)。
- 完成后会自动弹出 Tauri 桌面窗口。
- Windows 用 WebView2(Win10/11 自带,通常无需额外装)。

**步骤 5 — 验证数据接入**
打开窗口后确认:
- 左侧项目树自动出现 ~36 个 Claude 项目(路径来自 `C:\Users\Ruskin\.claude\projects\`)
- 切到 SessionBoard 视图,应看到热力图(ContributionGrid)和时间线
- 选一个项目能看到会话列表、消息内容、token 统计

**步骤 6 — 决策关卡(不要跳过)**
请用户实际操作 Board。**只有当用户确认「这就是我想要的宏观管理形态」后,才进入阶段 1。** 如果差距明显,停下来和用户讨论方向调整(例如:改用 `--serve` server 模式走浏览器;或在 SessionBoard 基础上自定义看板组件)。

### 阶段 0 验收标准
- [ ] fork 在 `ruskin-pkucala/claude-code-history-viewer`,本地 clone 完整
- [ ] `pnpm tauri:dev` 能成功启动并弹出窗口
- [ ] 窗口内能看到用户全部 Claude 项目与会话
- [ ] SessionBoard 热力图/时间线正常渲染
- [ ] 用户已实际体验并给出「是否继续阶段 1」的明确答复

---

## 4. 阶段 1:新增 ZCode provider(阶段 0 验收后启动)

> 让用户的 83 个 ZCode session 也出现在 Board 上。

### Rust 后端(3 个文件,8 处改动)

**A. 新建 `src-tauri/src/providers/zcode.rs`** —— 复制 `kiro.rs` 作模板,改 4 处:
1. `get_db_path()` → 指向 `dirs::home_dir().join(".zcode/cli/db/db.sqlite")`
2. `open_db()` → 不变(只读 + 5s busy timeout)
3. `scan_projects()` → SQL 改为按 `project_id` 分组查询 `session` 表:
   ```sql
   SELECT project_id, directory, COUNT(*) as cnt, MAX(time_updated) as last_upd
   FROM session GROUP BY project_id ORDER BY last_upd DESC
   ```
   `ClaudeProject.path` 用 `format!("zcode://{project_id}")`,`actual_path` 用 `directory` 字段
4. `load_sessions(project_path, _)` → 剥掉 `zcode://` 前缀,SQL:
   ```sql
   SELECT id, title, time_created, time_updated, task_type,
          summary_additions, summary_deletions, summary_files
   FROM session WHERE project_id = ?1 ORDER BY time_updated DESC
   ```
   把 `title` 填进 `ClaudeSession.summary`(主题现成!),`time_created` 用 `ms_to_iso()` 转成 `first_message_time`,`time_updated` 转成 `last_message_time`/`last_modified`
5. `load_messages(session_path)` → 剥掉前缀,从 `message` 表查:
   ```sql
   SELECT data FROM message WHERE session_id = ?1 ORDER BY time_created
   ```
   每个 `data` 是 JSON,解析出 role/content 构造 `ClaudeMessage`(时间戳用 `message.time_created`)
6. `search(query, limit)` → `WHERE data LIKE ?`,过滤 user/assistant 消息

**B. `src-tauri/src/providers/mod.rs`**(3 处)
- 顶部加 `pub mod zcode;`
- `ProviderId` enum 加 `Zcode` 变体 + 在 `as_str()`/`parse()`/`display_name()` 三个 match 里加分支
- `detect_providers()` 加一行 `if let Some(info) = zcode::detect() { providers.push(info); }`

**C. `src-tauri/src/commands/multi_provider.rs`**(5 处分发点)
- `providers_to_scan` 默认列表加 `"zcode"`
- `sync_scanners` 数组加 zcode 的 scan_projects
- `load_provider_sessions` 的 match 加 `"zcode" => zcode::load_sessions(...)`
- `load_provider_messages` 的 match 加 `"zcode" => zcode::load_messages(...)`
- `search_all_providers` 的 if 块加 zcode + 其默认列表加 `"zcode"`

> 不需要改:`lib.rs`(命令已注册)、`watcher.rs`(只 watch Claude 目录)、Tauri 命令层。

### 前端(2 个文件,5 处改动)

**D. `src/types/core/session.ts:11`** —— `ProviderId` union 加 `"zcode"`

**E. `src/utils/providers.ts`**(4 处)
- `PROVIDER_IDS` 数组(line 3)加 `"zcode"`
- `PROVIDER_TRANSLATIONS` 加 `{ key: "zcode", fallback: "ZCode" }`
- `PROVIDER_SESSION_CAPABILITIES` 加一条(照 `kiro`/`amazonq` 的全 false 只读条目抄)
- `PROVIDER_BADGE_STYLES` 加一个 Tailwind 颜色类
- `getProviderId` 的 switch(line 241)加 `case "zcode"`

**F.(可选)`src/i18n/locales/en/common.json`** —— 加 `common.provider.zcode`(fallback 已覆盖,不强制)

### 阶段 1 验收标准
- [ ] `pnpm tauri:dev` 启动后,Board/项目树里出现 ZCode 项目和 83 个 session
- [ ] 时间线正确按日分桶(ZCode session 出现在对应日期)
- [ ] 点开 ZCode session 能看到消息内容
- [ ] 搜索能搜到 ZCode 会话

---

## 5. 阶段 2:Git 提交关联(可选,阶段 1 后)

在 `SessionActivityTimeline` 上叠加一条 git commit 轨道:
- 数据源:各项目 `directory` 跑 `git log --since/--until --format=%h,%aI,%s`
- 复用现有 `GitCommit { hash, author, date, message, timestamp }` 结构体
- 按时间窗(session 的 first/last time)关联,显示在对应日期行旁

---

## 6. 阶段 3:每日总结导出(可选,阶段 2 后)

扩展 `src-tauri/src/export.rs`,新增按日聚合导出:
- 输入:某一天
- 输出:Markdown/HTML 日报,含当天所有 session 的主题(title)+ 代码增删统计 + 当天 git 提交
- 复用 export.rs 已有的单 session 渲染逻辑,加一个批量化外壳

---

## 7. 已知风险与应对(给执行 agent)

| 风险 | 应对 |
|------|------|
| 首次 Rust 编译慢/失败 | 正常,5-15 分钟。若报缺 WebView2,Win10/11 一般自带;真缺就装 `Microsoft Edge WebView2 Runtime` |
| `just`/`mise` 绕过不彻底 | 回退:装 `just`(`cargo install just`),保留原 beforeDevCommand。但 mise 仍需装,所以优先坚持绕过方案 |
| `pnpm install` 卡住 | 切 `https://registry.npmmirror.com` 镜像 |
| git 2.33 偏旧 | 阶段 0/1 命令都用基础形式,不受影响。若 fork 推送遇怪问题,可临时升级 git |
| Tauri 沙箱/CSP 限制访问 `.zcode` | CCHV 后端是 Rust 直接读文件系统,不走前端 fetch,无 CSP 问题。只读打开 sqlite 也安全 |
| ZCode db 被占用(WAL) | 用 `OpenFlags::SQLITE_OPEN_READ_ONLY` + `busy_timeout(5s)`,与运行中的 ZCode 不冲突(kiro.rs 已验证此模式) |
| SynologyDrive 同步冲突 | clone 进同步目录,E:\ 下会有同步开销。可接受;若编译产物(target/)被同步拖慢,把 `target/` 加入 SynologyDrive 忽略 |

---

## 8. 执行检查清单(按顺序打勾)

### 阶段 0
- [ ] Fork 到 `ruskin-pkucala/claude-code-history-viewer`
- [ ] clone 到 `E:\SynologyDrive\26年工作\工具类\claude-code-history-viewer`
- [ ] origin/upstream remote 配置正确
- [ ] tauri.conf.json 第 9-10 行改为 `vite` / `pnpm build`
- [ ] `pnpm install` 成功
- [ ] `pnpm tauri:dev` 成功弹出窗口
- [ ] 窗口内可见 ~36 个 Claude 项目
- [ ] SessionBoard 热力图/时间线渲染正常
- [ ] **用户已实际体验并明确答复是否进入阶段 1**

> ⚠️ 阶段 0 第 9 项未通过前,**不要开始阶段 1**。

---

## 9. 重要原则(给执行 agent)

1. **每一步都先验证再下一步**。不要一口气把阶段 0-3 全做完——阶段 0 是用户明确设的决策关卡。
2. **改动尽量小、可回退**。tauri.conf.json 的绕过改动单独 commit,方便日后 sync upstream 时处理冲突。
3. **只读消费用户数据**。ZCode/Claude 的数据文件只读不写,provider 一律用 `SQLITE_OPEN_READ_ONLY`。
4. **遇到不确定的方向问题,停下来问用户**,不要替用户做产品决策(比如「Board 长得不对」要不要重写,这是用户的事)。
5. **Windows 路径用反斜杠或正斜杠均可**(Rust/Node 都接受),但 shell 命令里注意引号转义。

---

## 10. 参考文件位置(在 clone 后的仓库内)

| 用途 | 路径 |
|------|------|
| provider 最佳模板(SQLite) | `src-tauri/src/providers/kiro.rs` |
| provider 注册中心 | `src-tauri/src/providers/mod.rs` |
| provider 分发 | `src-tauri/src/commands/multi_provider.rs` |
| 统一数据模型 | `src-tauri/src/models/session.rs`、`message.rs` |
| Board 时间线数据流 | `src/store/slices/boardSlice.ts`、`src/components/SessionBoard/useActivityData.ts` |
| 导出逻辑 | `src-tauri/src/export.rs` |
| 构建配置(需改) | `src-tauri/tauri.conf.json`(第 9-10 行)|
| 前端 provider 清单(需改) | `src/utils/providers.ts`、`src/types/core/session.ts` |

— 文档结束 —
