# 每日日报 v2:图表 + 标题优化(方案)

## 目标
让 `--export-daily` 输出的日报更"给人看":开头加 3 个文本图表,session 标题更可读,token 数值可读化,加耗时。

## 已定决策
- **图表形式**:文本图表(`█`/`░` 块字符 + emoji 标题),零依赖,微信原生文本兼容
- **图表内容**:① 24h token 分布 ② 工具/模型占比 ③ 项目 token 排名
- **标题根治**:数据层智能回退 + (后续)LLM 补刀

## 新日报结构(v2)

```markdown
# AI 工作日报 · 2026-07-09

⏰ 24小时 token 消耗(万)
00-02 ██ 6
02-04 ████████ 32
...
18-20 ████████████████████████ 90
...

🔧 来源占比
claude  ██████████████████░░ 88%
zcode  █░░░░░░░░░░░░░░░░░░░ 8%

📊 项目 token 排名(万)
cchv开发   ████████████████████████ 90
SiteVision ████████ 33
...

---

(Hermes 生成的 LLM 综述段)

---

**总览**:16 个 session · 5 个项目 · 1.49亿 tokens · 活跃 6.2 小时

## <项目名>  (N sessions · 9007万 tok · 耗时 1h20m)
- `09:49` <清洗后的标题>  ·  945 msg · 1h15m
...
```

## 改动拆解(全在 export_daily.rs,可能扩展 stats 复用)

### 改动 1:数据结构扩展 — 支持按小时/按 model 聚合
当前 `build_session_token_stats_from_messages` 只产 per-session 汇总。图表 ①② 需要更细粒度。

**方案**:在 `export_daily.rs` 内新增一个轻量聚合(不污染 stats.rs):
```rust
struct DailyAggregates {
    hourly_tokens: [u64; 24],              // 24 小时 token(本地时区)
    provider_tokens: HashMap<String, u64>, // provider_id -> tokens
    model_tokens: HashMap<String, u64>,    // model_name -> tokens(仅 assistant 消息有 model)
    total_active_minutes: u64,             // 有消息的小时跨度(粗略活跃度)
}
```
在 `build_entry_from_messages` 里,遍历 messages 时**顺带**累加 hourly(按 message.timestamp 的本地小时)+ model(assistant 消息的 model 字段)。provider 在 `collect_*_entries` 已知(遍历 spec 时记)。

> 复用判断:`build_session_token_stats_from_messages` 内部已遍历 messages 算 token,但我们改不了它的签名(改共享文件风险)。所以在 export_daily 自己的遍历里**额外**累加 hourly/model——多一次轻量遍历可接受(数据已在内存)。

### 改动 2:三个文本图表渲染函数
```rust
fn render_hourly_chart(agg: &DailyAggregates) -> String   // 24h,每2小时一柱(12柱,避免手机太宽)
fn render_source_chart(agg: &DailyAggregates) -> String    // provider 占比横向条
fn render_project_chart(entries: &[DailyEntry]) -> String  // 项目 token 排名横向条
```
- 用 `█`(U+2588)填 + `░`(U+2591)空,固定宽度(如 20 格)。
- 数值用"万"为单位(`tokens / 10000`)。
- 包在 markdown ``` 代码块里(等宽对齐)。
- 三图放在日报**最前**(综述之前),给"全局感"。

### 改动 3:标题智能回退(改 extract_session_title)
当前回退链:`summary → 首条 user text → (无标题)`。
新增"低质 user 文本"判定 → 降级:
```rust
fn is_low_quality_title(text: &str) -> bool {
    // 报错/命令/碎片的特征
    text.len() < 8                                    // 太短("好像按完了")
    || text.contains('$') || text.contains('#')       // 终端提示符("admin@...$ mv")
    || text.starts_with("Error") || text.contains("error:")  // 纯报错
    || regex_path_like(text)                          // 像路径("project_path must be...")
}
```
回退链改为:`summary → 首条**高质量** user text(跳过低质)→ 首条 assistant 首句 → (无标题)`。
- 遍历 messages 时,收集 user 文本和 assistant 首句;优先返回第一个高质量的 user,否则 assistant。
- Claude 的 `type:summary` 消息若有 `summary` 字段,作为最高优先(Claude Code 自动生成的会话主题)。

### 改动 4:去重合并(改 render_markdown 的 session 列表)
同 project 内,标题前 N 字相似(如前 15 字相同,或 Jaro 相似度 >0.8)→ 合并:
```
- `19:11` 目前全局自动压缩... · 2 msg   ← 三条合并
- `19:19` (同主题,接续)
- `19:39` (同主题,接续)
```
合并为:
```
- `19:11~19:39` 目前全局自动压缩与 automemory 设置排查 (×3) · 21 msg · 28min
```
**保守阈值**,宁可漏合不可误合(两个真不同的 session 被合并是 bug)。

### 改动 5:token 可读化(改 format_ktok / format_thousands)
统一"万"为单位:
- `< 10000` → 原值
- `< 100000000`(1亿)→ `X万`(如 9007万)
- `>= 1亿` → `X.XX亿`(如 1.49亿)
总览行的 `1.49亿 tokens` 和 session 行的 `9007万 tok` 统一这套。

### 改动 6:加耗时
- `DailyEntry` 加 `duration_minutes: u64`(从 first/last message time 算)。
- 项目行加"耗时 Xh Ym"。
- 总览加"活跃 X 小时"(所有 session 时长和,或去重重叠——首版简单求和,标注 lazy)。

## 不做(边界)
- 不做图片图表(文本图表先验证;不够再升级)。
- 不做 LLM 逐条摘要(本轮数据层;LLM 补刀留后续)。
- 不改 stats.rs 共享函数(本地产物层自己累加,避免回归风险)。
- 不改 Hermes prompt(本轮只改 CCHV 数据层;Hermes 拿到更好的输入自然产出更好)。

## 验证标准
1. 单元测试:图表渲染(空数据/单峰/多峰)、标题回退(各低质类型)、去重(相似/不相似)、token 格式化(各量级)。
2. 手动:`cchv --export-daily 2026-07-09` → 看三图 + 清洗后标题 + 去重效果。
3. 门禁:cargo build/clippy --all-targets/tsc(if 前端无关则跳)/vitest。
4. 微信预览:生成后 `hermes send --to weixin --file <日报>` 看手机显示(可选,你本地做)。

## 风险
| 风险 | 对策 |
|------|------|
| 文本图表在微信手机换行 | 每2小时一柱(12柱),单行宽度 < 40 字符 |
| 去重误合并 | 保守阈值(前15字相同),宁可漏合 |
| 标题回退取 assistant 首句也可能差 | assistant 首句若也低质,继续降级到 (无标题),不强凑 |
| 多一次 messages 遍历影响性能 | 数据已在内存,轻量;若慢再优化 |

## 派工
派 implementer 实现(全在 export_daily.rs + 可能 models 不动),tester 补测试,主窗口验收 CLI 输出 + 微信预览。
