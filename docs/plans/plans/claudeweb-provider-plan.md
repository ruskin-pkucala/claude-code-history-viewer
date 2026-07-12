# ClaudeWeb Provider 新增 — 实施方案（压缩上下文后按此执行）

> 状态：方案已通过 critic 审查（REVISE→已修正）+ 用户确认路线。待执行。
> 用户意图：**在 UI 里把这批 Claude.ai 网页数据单独列出**，不混入 Claude Code。
> 创建：2026-07-10。

## 一、背景与需求

用户在 `data/` 放了 **Claude.ai 网页版官方导出**（Export Account Data）。核心是 `conversations.json`（34MB），用户**之后不会再有新导出**（一次性静态快照）。

数据结构（已实测）：
- 顶层 `[ {conversation} × 90 ]`。
- conversation：`{ uuid, name(缺21个), summary(缺24个), created_at, updated_at, account, chat_messages: [...] }`。**3 个会话 chat_messages 为空**。
- chat_message：`{ uuid, text, content:[...], sender:'human'|'assistant', created_at, updated_at, attachments, files, parent_message_uuid }`。共 1099 条（human 548 / assistant 551）。
- content block 类型分布：thinking 1490 / text 1374 / tool_use 1279 / tool_result 1274 / **token_budget 262**。
- tool_use 的 name 是 **claude.ai 专有命名**（view/create_file/str_replace/bash_tool/web_search/web_fetch/present_files/…），非 Claude Code 命名——渲染器按 tool_use 通用渲染即可，不强依赖 name。
- tool_result.content 形状恒为 `list`，即 `[{type:'text',text}]` 嵌套。
- **消息树是扁平成对模型**：assistant 的 `parent_message_uuid` 指向其前一条 human，且 assistant.uuid **可能**与其前一条 human 共享 uuid（成对）。首条 parent 为 `00000000...`。
- 其余文件（users.json / memories.json / projects/*.json / design_chats/*.json）是元数据，无 chat_messages，**不纳入**。

时间跨度：2026-01-19 ～ 2026-07-02。每会话消息数 min=0 / max=74 / mean=12.2 / 中位=6。

## 二、已确认决策

1. **新建独立 provider** `claudeweb`（ProviderId::ClaudeWeb）。不走转换脚本（会违背 UI 独立标识意图）。
2. **固定路径探测**，不做「选文件」UI。
3. **不进全局 stats**（不改 stats.rs）。
4. scan 时**预处理拆分**为小文件，解决性能。

## 三、critic 问题处置（已归档 `.planning/critic-feedback.md`）

| 问题 | 处置 |
|---|---|
| C1 转换脚本更简 | 不采纳。用户要 UI 独立标识，转换脚本违背核心意图。 |
| C2 全量读 34MB 卡顿 | 采纳：scan 拆 90 个小文件，load/search 变 O(单 session)。 |
| M1 扁平树 uuid 冲突 | 采纳：生成唯一 uuid `claudeweb-<conv_uuid>-<msg_idx>` + 线性 parent 链。 |
| M2 漏 stats.rs | 默认不进 stats（见决策 3）。注册点维持 ~7 处。 |
| M3 detect 路径 | 采纳：`~/.claude-web/conversations.json` + `CLAUDE_WEB_HOME` 环境变量。 |

前端核实（M1 已降级风险）：
- `flattenMessageTree.ts:130` `new Map(msgs.map(m=>[m.uuid,m]))` 用 uuid 去重 → **uuid 必须唯一**，复用成对 uuid 会丢消息。
- `createFlattenedMessage` 的 depth **恒为 0** → CCHV 是线性时间序展示，不靠 parent_uuid 做缩进；parent_uuid 仅用于建 DFS 顺序 + 命令合并。
- root 找不到时有全平铺 fallback（`:171-178`）→ 线性 parent 链足够，不会崩。

## 四、实现规格

### 4.1 数据源入口（detect）
- 默认路径：`~/.claude-web/conversations.json`（Windows: `C:\Users\<user>\.claude-web\conversations.json`）。
- 环境变量 `CLAUDE_WEB_HOME` 覆盖整个目录（对齐 gemini `GEMINI_HOME`）。
- `detect()` 返回 `ProviderInfo { id:"claudeweb", display_name:"Claude.ai", base_path:<dir>, is_available: <文件存在> }`。
- 开发验证：可设 `CLAUDE_WEB_HOME=e:/SynologyDrive/26年工作/工具类/claude-code-history-viewer/data`，但该目录文件名是 `conversations.json`，detect 检查的就是它。

### 4.2 数据模型映射
- **整份 conversations.json = 1 个 ClaudeProject**（path = 文件路径，name = "Claude.ai 导出" 或取首会话名）。
- **90 个 conversation = 90 个 ClaudeSession**。`ClaudeSession.file_path` 编码为 `claudeweb://<conv_uuid>`（对齐 gemini 的 scheme）。session_id = conv_uuid。
- scan 时算 session_count/message_count/first&last_message_time/last_modified（从 conversation 的 created_at/updated_at + chat_messages 首尾时间）。

### 4.3 scan 预处理拆分（解 C2）
scan_projects 读 34MB 一次 → 遍历 90 conversation → 每个 conversation 写成 `~/.claude-web/cache/<conv_uuid>.jsonl`（每行一个转好的 ClaudeMessage JSON）。
- 后续 load_messages 只读对应小文件 → O(单 session)。
- search 遍历 cache 目录所有小文件（或直接在 scan 缓存的解析结果上搜）。
- `lazy:` 标注：单文件 ≤200MB 可承受全量解析；超限改流式 JSON 解析。升级触发：detect 到文件 >200MB。

### 4.4 消息转换（核心，chat_message → ClaudeMessage）
用 `build_provider_message(provider, uuid, session_id, timestamp, message_type, role, content, model)`（utils.rs:443）构造，再单独赋值 parent_uuid（构造器写死 None）。
- `uuid` = `claudeweb-<conv_uuid>-<msg_idx>`（唯一，解 M1）。
- `parent_uuid` = 首条置 None；其余 = 前一条消息的 uuid（线性链）。
- `session_id` = conv_uuid。
- `timestamp` = chat_message.created_at（ISO，已带 Z）。
- `message_type` = sender 映射：`human`→`user`，`assistant`→`assistant`。
- `role` = 同 sender（`user`/`assistant`）。
- `content` = chat_message.content（原样透传 serde_json::Value 数组）。**丢弃 token_budget block**（转换时 filter 掉，加注释「token_budget 无渲染器，262 block 不影响可读性」）。
- `model` = None（claude.ai 导出无 model 字段）。
- tool_use / tool_use_result：claude.ai 把它们直接放在 content 数组里（tool_use block / tool_result block），不像 Claude Code 拆到顶层 toolUse/toolUseResult 字段。**先只透传 content**，让渲染器按 content block 渲染（CCHV 的 messageRenderer 支持 content 数组里的 tool_use/tool_result）。如需抽 tool_use_result 顶层字段，后续观察渲染效果再补。
- 3 个空会话：仍生成 session（message_count=0），cache 文件为空或不存在；load_messages 返回空 Vec。

### 4.5 四个函数签名（对齐 gemini.rs 范式）
```rust
pub fn detect() -> Option<ProviderInfo>
pub fn scan_projects() -> Result<Vec<ClaudeProject>, String>          // 读+拆分缓存+返回1个project
pub fn load_sessions(project_path: &str, exclude_sidechain: bool) -> Result<Vec<ClaudeSession>, String>
pub fn load_messages(session_path: &str) -> Result<Vec<ClaudeMessage>, String>  // session_path = claudeweb://<uuid>
pub fn search(query: &str, limit: usize) -> Result<Vec<ClaudeMessage>, String>
```
注意 load_sessions/load_messages 入参是 project_path / session_path 字符串，provider 自己解析（参考 gemini.rs 怎么剥 `gemini://` 前缀）。

## 五、注册点清单（7 处）

1. **`src-tauri/src/providers/claudeweb.rs`**（新建，核心工作量）
2. **`src-tauri/src/providers/mod.rs`**：
   - `pub mod claudeweb;`
   - `ProviderId` enum 加 `ClaudeWeb`
   - `as_str()` → `"claudeweb"`
   - `parse("claudeweb")` → `Some(Self::ClaudeWeb)`
   - `display_name()` → `"Claude.ai"`
   - `detect_providers()` 加 `if let Some(info) = claudeweb::detect() { providers.push(info); }`
3. **`src-tauri/src/commands/multi_provider.rs`**：scan_all_projects / load_provider_sessions / load_provider_messages / search_all_providers 四处分发各加 1 行 `"claudeweb" => ...`。
4. **`src/types/core/session.ts`**（:11）：`ProviderId` 联合类型加 `"claudeweb"`。
5. **`src/utils/providers.ts`**：PROVIDER_IDS / PROVIDER_TRANSLATIONS / PROVIDER_SESSION_CAPABILITIES（全 false）/ PROVIDER_BADGE_STYLES 四处加条目。
6. **i18n 5 语言 `common.json`**：加 `"common.provider.claudeweb"`（en="Claude.ai", zh-CN/zh-TW="Claude.ai 网页版", ko="Claude.ai(웹)", ja="Claude.ai(ウェブ)"）。

## 六、明确不做（边界）

- 不改 stats.rs → **需注意：分析仪表盘不显示这批数据**；detect_*_provider 的 else 分支可能把 claudeweb 误判为 Claude Code 统计——但因 all_stats_providers() 不含 claudeweb，根本不会去扫，无副作用。
- 不纳入 design_chats / projects / memories.json。
- 不做「选择文件」UI。
- 不做 subagent 适配（claude.ai 导出无 sidechain 概念）。

## 七、验证标准

1. `cd src-tauri && cargo build` 通过。
2. `cd src-tauri && cargo clippy --all-targets --all-features -- -D warnings` 通过。
3. `cd src-tauri && cargo fmt --all -- --check` 通过。
4. `pnpm tsc --build .` 通过。
5. `pnpm lint` 通过。
6. `pnpm run i18n:validate` 通过（5 语言 key 同步）。
7. **运行时**：把 `data/conversations.json` 放到 `~/.claude-web/`（或设 CLAUDE_WEB_HOME）→ CCHV 扫到 1 个 ClaudeWeb 项目 + 90 session → 点开非空 session 渲染正常（human/assistant/text/thinking/tool_use/tool_result）→ 用已知 8 条消息的会话0（uuid ce188bc6...）核对消息数 = 8、无 uuid 冲突丢失。

## 八、预估

核心 claudeweb.rs：半天～1 天。注册点：1-2 小时。

## 九、关键文件索引

- 范式参考：`src-tauri/src/providers/gemini.rs`（scheme 编码 / scan/load 范式）
- 构造器：`src-tauri/src/utils.rs:443 build_provider_message`
- 数据结构：`src-tauri/src/models/session.rs`（ClaudeProject/ClaudeSession）、`models/message.rs:97`（ClaudeMessage）
- 分发中枢：`src-tauri/src/commands/multi_provider.rs`
- provider 注册：`src-tauri/src/providers/mod.rs`
- 前端硬编码：`src/utils/providers.ts`、`src/types/core/session.ts:11`
- 数据样本：`data/conversations.json`（34MB）
