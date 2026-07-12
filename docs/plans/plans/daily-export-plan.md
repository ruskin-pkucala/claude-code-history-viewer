# 阶段 3:每日总结导出 — 方案(v2,经 critic 修正)

## 目标(CCHV 端职责,严格收窄)

新增 headless CLI `--export-daily`,把指定日期、跨所有 provider 的 session 聚合成一份 Markdown 摘要级日报,写本地文件或 stdout。

> CCHV 只做纯数据导出。LLM 综述、cron 编排、消息投递全部放外部(Hermes)。

## 已定决策(用户拍板)

| 维度 | 决策 |
|------|------|
| 格式 | Markdown |
| 粒度 | 摘要级(每 session 一行) |
| LLM 综述 | 放 Hermes agent,CCHV 不碰 |
| 交付 | 本地存档文件 |

## v1 → v2 关键修正(critic RECONSIDER 推翻的部分)

| v1 错误假设 | v2 修正(经核实) |
|------------|----------------|
| ❌ D1 复用 `scan_all_projects` + `load_provider_sessions`(两层) | ✅ 它是 async+依赖 tauri runtime,headless 调用会 panic;且只给元数据不给 token。改用:直接调同步 `providers::xxx::scan_projects()` + 复用 stats.rs 聚合 |
| ❌ D3 ZCode 增删字段现成准确 | ✅ `ClaudeSession` 结构本身无增删字段;ZCode 也没填。**所有 provider 都拿不到 session 级增删 → 首版整列砍掉** |
| ❌ D4 复用 `export.rs:689 session_title` | ✅ 它是私有 fn、签名/回退链不对、跨 provider 喂不进。**新写** `extract_session_title` |
| ❌ token 从 usage 累加(session 级可得) | ✅ `ClaudeSession` **无 token 字段**,必须 load_messages 后累加。复用 stats.rs 的 `build_session_token_stats_from_messages`(已含去重+时间过滤) |

## 核心架构:复用 stats.rs 聚合(不走 multi_provider)

`SessionTokenStats`(`models/stats.rs:4`,pub struct)恰好含日报全部字段:
```
session_id / project_name / total_tokens / message_count
first_message_time / last_message_time / summary / most_used_tools
```

复用路径:
1. **改可见性**(改共享文件,标注):`stats.rs` 的 `build_session_token_stats_from_messages`(2008)、`collect_provider_global_file_stats`(941)、`process_session_file_for_global_stats`(625)、`dedup_token_totals`(1514)从私有 `fn` 改 `pub(crate) fn`。理由:这些是已验证的聚合逻辑(#283 去重、时间过滤),日报复用比自己重写更稳。范围声明:只改可见性,不改逻辑。
2. `export_daily.rs` 直接调 `providers::xxx::scan_projects()`(同步 pub fn,绕开 tauri runtime)拿各 provider 的 project 列表。
3. 逐 project 调 `providers::xxx::load_sessions()` + `load_messages()`,喂给 `build_session_token_stats_from_messages`。
4. **rayon `par_iter` 并行**(参考 stats.rs:1134 范式)——首版就用,不做"先串行再优化"。

## CLI 接口

```
cchv --export-daily <YYYY-MM-DD|today|yesterday> \
     [--providers claude,zcode,codex,...]   # 默认全部已检测 provider
     [--output <file>]                       # 默认 stdout
```

- `today`/`yesterday` → 本地日期;`YYYY-MM-DD` 直用。
- 无 `--output` → stdout;有 → `fs_utils::atomic_rename` 原子写。
- 与 `--export`(单 session)在 `run()` 里并列分发,**互斥**(同给报错)。
- 复用 `cli_args::extract_flag_value`(`cli_args.rs:39-56`)。

## 日报 Markdown 结构

```markdown
# AI 工作日报 · 2026-07-09

**总览**:12 个 session · 3 个项目 · 47,200 tokens

---

## claude-code-history-viewer  (2 sessions · 20.1k tok)
- `14:02` 时间戳排序修复                    8.1k tok · 18 msg
- `16:30` ZCode provider 收尾               12.0k tok · 42 msg

## SiteVision  (3 sessions · 18.5k tok)
- `09:15` 数据接入调试                      9.0k tok · 25 msg
- ...
```

> 无增删列(C1)。无 git commits(M3)。token 用千分位。

## 字段来源(全部从 SessionTokenStats / ClaudeSession 取,无臆造)

| 日报字段 | 来源 | 备注 |
|---------|------|------|
| session 时间 | `SessionTokenStats.last_message_time` → `HH:MM` | 与 Board 按日分桶一致 |
| 标题 | `extract_session_title`(新写):summary → 首条 user content 截 60 字 → `(无标题)` | 不复用 export.rs |
| token | `SessionTokenStats.total_tokens` | 已含 #283 去重 |
| 消息数 | `SessionTokenStats.message_count` | |
| 项目分组 | `SessionTokenStats.project_name` | 跨 provider 各自的 project |

## 实现拆解

### 文件 1: `src-tauri/src/export_daily.rs`(新文件,~200 行)

```rust
pub fn run_export_daily(args: &[String]) -> i32
```

职责链:
1. 解析参数(复用 cli_args)。
2. 调 `providers::xxx::scan_projects()` 收集所有 provider 的 project(同步,绕 tauri runtime)。
3. rayon `par_iter` 并行:逐 project → `load_sessions(exclude_sidechain=true)` → 逐 session `load_messages` → `build_session_token_stats_from_messages`(带日期 s_limit/e_limit)。
4. 按 `last_message_time` 本地日期 == 目标日过滤(`is_within_date_limits` 复用)。
5. 按 project_name 分组,组内按时间排序。
6. 渲染 Markdown(纯字符串拼装;标题反引号转义 m5)。
7. 输出:`--output` 原子写,否则 stdout。**错误一律 stderr**(M4),stdout/file 只写正常内容。

### 文件 2: `src-tauri/src/lib.rs`(改 ~8 行)

在 `run()`(`lib.rs:83-108`)的 `--export` 分发旁加 `--export-daily` 分支,`std::process::exit(export_daily::run_export_daily(&args))`。放 `--export` 检测旁,二者互斥。

### 文件 3: `src-tauri/src/commands/stats.rs`(改可见性,~4 处)

`build_session_token_stats_from_messages`、`collect_provider_global_file_stats`、`process_session_file_for_global_stats`、`dedup_token_totals` 从 `fn` 改 `pub(crate) fn`。**只改可见性不改逻辑**。

## 边界处理(Minor 全部纳入)

- **m1 跨午夜 session**:归 `last_message_time` 所在日(与 Board 一致)。lazy:不按消息粒度切分到两天,升级触发=用户反馈漏算昨天的活。
- **m2 sidechain**:`load_sessions` 显式传 `exclude_sidechain=true`,主链 session 才算"一天的工作"。
- **m3 空 session**:跳过 `message_count==0` 的 session。
- **m4 Windows 二进制名**:`Claude Code History Viewer.exe` 带空格。Hermes 脚本里用全路径加引号,或评估加 `cchv` shim(脚本侧处理,CCHV 不强制)。
- **m5 markdown 转义**:session 标题里的反引号替换为单引号,避免提前闭合代码块。

## 不做(边界)

- HTML 日报格式(YAGNI)。
- app 内日报页面(本次只 CLI)。
- LLM 调用(放 Hermes)。
- git commits(M3:时间过滤要新写、多数 provider path 非 git 工作树、混排增 LLM 负担)。
- 代码增删列(C1:所有 provider 都拿不到)。
- 改现有 `--export` 单 session 逻辑。

## 验证标准

1. **单元测试**(`export_daily.rs`):
   - 日期过滤:混合日期只留目标日;跨午夜 session 归 last_message_time 日。
   - markdown 渲染:分组正确、空 session 跳过、标题回退链、反引号转义。
   - exclude_sidechain:true 时 sidechain 不出现。
   - fixture 用 TempDir 造假数据(参考 zcode.rs:1125 测试模式)。
2. **手动 CLI**:
   - `cchv --export-daily today` → stdout 干净 markdown(无错误混入)。
   - `--export-daily 2026-07-08 --output r.md` → 原子写入。
   - `--export` + `--export-daily` 同给 → 报错。
   - 故意造一个坏 provider 路径 → stderr 有 warning,stdout 仍输出其余。
3. **回归**:现有 `--export` 单 session 不受影响;stats.rs 改可见性后原有 stats 命令编译/测试通过。

## 风险

| 风险 | 对策 |
|------|------|
| stats.rs 改可见性影响其他调用者 | 只改可见性不改签名/逻辑;改完跑 stats 相关测试 |
| 跨 provider 读取慢 | rayon 并行;实测若仍慢,加 provider 级并行粒度 |
| headless 下 provider scan 失败 | 单 provider 失败走 stderr warning 不中断 |
| markdown 标题特殊字符 | m5 转义 |

## 工作量

- `export_daily.rs` 新文件 ~200 行(含测试)
- `lib.rs` 分发 ~8 行
- `stats.rs` 可见性改 ~4 处(零逻辑改动)
- 复用 `build_session_token_stats_from_messages` + rayon + cli_args + fs_utils,零新依赖

派 implementer 实现 + tester 补测试,主窗口验收 CLI 输出。

## 范围声明(改共享文件)

本次会改 `src-tauri/src/commands/stats.rs` 的 4 个函数可见性(`fn` → `pub(crate) fn`)。这是为了复用已验证的聚合逻辑(#283 去重、时间过滤),避免在 export_daily.rs 重写易出错的 token 累加。**只改可见性,不改任何逻辑**。改完跑 stats 相关测试确认回归。
