# CCHV 时间戳排序修复方案

## 背景与根因

用户迁移/修改 JSONL 文件后,目录树中大量 session/project 的时间戳都变成了"2 小时前"(对应修改时间),丢失了按真实对话时间排序。

**根因**:CCHV 在排序和展示时使用**文件系统 mtime**,而非 JSONL 内容中的真实 `timestamp` 字段。

### 当前数据流(已核实)

```
JSONL 内容 timestamp 字段
   │
   ├─ load.rs:403-406  → first_timestamp / last_timestamp(已解析,已存在!)
   │                      ↓
   │                  session.first_message_time / session.last_message_time(已存在!)
   │
   └─ ❌ 但排序/展示不用它,改用:

文件系统 mtime
   │
   ├─ project.rs:258-263  → project.last_modified(mtime 取目录下最新文件)
   ├─ load.rs:258-265     → session.last_modified(mtime)
   │
   ├─ projectSlice.ts:90  → project 排序用 last_modified      ← 根因 A
   ├─ SessionList.tsx:201 → session 排序用 last_modified       ← 根因 B
   └─ multi_provider.rs:279 → 跨 provider 排序用 last_modified ← 根因 C
```

### 关键有利条件(降低风险)

1. **内容时间戳已在解析**:`load.rs` 已经提取 `first_timestamp`/`last_timestamp`,并填入 `first_message_time`/`last_message_time`。后端无需新增解析。
2. **缓存层已解耦**:缓存失效检测(`load.rs:951`)用的是独立的 `modified_time` 字段(mtime),**不是**展示用的 `last_modified`。改展示时间不动缓存逻辑。
3. **前端字段已就绪**:`ClaudeSession` 已同时携带 `last_message_time` 和 `last_modified` 两个字段。

## 真正目标

> **目录树中 project 和 session 按真实对话发生时间排序与显示,迁移/编辑文件不破坏时间顺序。**

不是"消灭 mtime",而是"排序/展示优先用内容时间戳,mtime 仅留作缓存失效检测"(那个用途 mtime 是正确的,不能动)。

## 修复方案(分层,最小改动)

### 决策原则
- 内容时间戳(`last_message_time`)优先;
- 缺失时回退 mtime(`last_modified`),保证空文件/损坏文件不报错;
- **不改缓存失效逻辑**(`modified_time` 字段不动)。

### 改动点(共 4 处)

#### 1. 后端 — Claude project.last_modified 改用内容时间戳
**文件**:`src-tauri/src/commands/project.rs:237-300`

当前:遍历 project 下 JSONL,取 `metadata().modified()` 的最大值。
改为:取每个 JSONL **末条消息的 content timestamp** 的最大值;解析失败/无 timestamp 回退该文件的 mtime。

**注意**:`extract_cwd_from_session_file` 已在逐文件读取内容,可在同一次遍历中顺带取末条 timestamp(避免二次读盘)。cwd 候选选择逻辑(277-286 行用 modified 比较)联动改为用 content timestamp。

`last_modified` 字段语义不变(仍是 rfc3339 字符串),只是数据来源从 mtime 换成 content timestamp。前端无需改类型。

#### 2. 后端 — session.last_modified 改用内容时间戳
**文件**:`src-tauri/src/commands/session/load.rs:258-265, 630`

当前:`last_modified = mtime`。
改为:`last_modified = last_timestamp.clone().unwrap_or(mtime_rfc3339)`。
(即:`last_message_time` 存在就用它,否则回退 mtime。)

`last_modified` 字段保留(前端大量引用),但语义从"文件修改时间"变为"最后消息时间(回退 mtime)"。

#### 3. 前端 — session 排序
**文件**:`src/components/ProjectTree/components/SessionList.tsx:201-203`

当前:`new Date(a.last_modified)`。
改为:`new Date(a.last_message_time || a.last_modified)`。
(若方案 2 已让 `last_modified` 永远等于内容时间,此步可跳过;但前端加 fallback 更稳,防止字段缺失。)

#### 4. 前端 — project 排序
**文件**:`src/store/slices/projectSlice.ts:85-103`

`projectTimestamp()` 当前读 `project.last_modified`。方案 1 后端已把该字段改为内容时间戳,**此处可能无需改动**。验证后确认。

#### 5. 跨 provider 排序(核查,可能无需改)
**文件**:`src-tauri/src/commands/multi_provider.rs:279-285`

各 provider 的 `last_modified` 来源不同:
- Claude:方案 2 后 = content timestamp ✓
- ZCode:来自 DB `time_updated` 或类似(需核查是否已是内容时间)
- Codex:JSONL mtime(需核查)

核查后统一:确保各 provider 的 `last_modified` 都是"最后消息时间"语义。若 ZCode/Codex 已是,则仅 Claude 需改。

## 不改什么(边界)

- **`modified_time` 字段 / `load.rs:951` 缓存失效逻辑**:不动。mtime 用于检测文件变化是对的。
- **`first_message_time`/`last_message_time` 解析逻辑**:不动,已正确。
- **mtime 作为"文件被改动"信号**:保留,只是不再用于排序展示。

## 验证标准(可执行)

1. **单元测试**(`load.rs`):
   - 给定一个 JSONL,末条 timestamp = T1,mtime = T2(T2 > T1),断言 `session.last_modified` == T1。
   - 给定空 JSONL / 无 timestamp 字段,断言回退 mtime(不 panic)。

2. **集成验证(手动)**:
   - 找一个之前迁移过的 project(oldest mtime = 2026-07-09 的那些),启动 app,确认目录树时间回到真实对话时间(6-7 月),而非"2 小时前"。
   - 触摸(touch)一个旧 JSONL 刷新其 mtime,确认排序**不变**(因为不再用 mtime 排序)。

3. **回归**:确认 session 列表仍按时间倒序;确认空文件不崩溃。

## 风险与对策

| 风险 | 对策 |
|------|------|
| project 级遍历逐文件取末条 timestamp 增加读盘 | 复用已有的 cwd 遍历,同一次 read 取 timestamp;`extract_cwd_from_session_file` 已读首行,扩展为也取末条(或仅取末行) |
| 个别 JSONL 损坏/无 timestamp | 回退 mtime,fallback 链保证不报错 |
| ZCode/Codex provider 的 last_modified 语义不一致 | 核查后统一,逐 provider 处理 |
| 前端 `last_modified` 语义变更影响其他展示位(SessionBoard/SessionMeta 等) | 这些是"最后修改"展示,改为内容时间更合理;但需 grep 全量引用点核查,确认无"文件系统修改时间"语义依赖 |

## 工作量评估

- 后端:project.rs(中等,遍历逻辑改动)+ load.rs(小,1 处回退)= 中
- 前端:SessionList.tsx(小,1 处 fallback)= 小
- provider 核查:multi_provider.rs + ZCode/Codex 加载逻辑 = 中(需读各 provider 代码)
- 测试:2-3 条单元测试 + 手动验证 = 小

**建议派 agent 执行**:复杂度来自"怎么做"(跨 4 文件 + 多 provider 核查),派 implementer 实现,tester 补测试,主窗口验收。

## 开放问题(待确认)

1. **project 级别的内容时间**:取"目录下所有 JSONL 末条 timestamp 的最大值",还是"主 session(非 sidechain)末条 timestamp 的最大值"?当前 mtime 逻辑含 sidechain(`estimate_message_count` 注释已标记此口径不一致)。倾向与 session_count 一致(只算主 session)。
2. **是否保留 mtime 作为单独字段供前端"文件修改时间"展示**?目前没有这个需求,倾向不保留(YAGNI)。
