# 配置说明

`config.json` 是纯 JSON，不能写注释，所以说明放在这里。

## 配置文件在哪

插件首次启动时会生成：

```
$PM_DATA_ROOT/ingest/config.json
```

`PM_DATA_ROOT` 默认是 `~/.dsh/unified-memory`。改完保存即生效，**不需要重启 DSH**。

首次启动还会把这份说明复制到 `$PM_DATA_ROOT/ingest/configuration.md`，方便直接对照。

## 写入链开关

| 键 | 默认 | 作用 |
|---|---|---|
| `enabled` | `true` | 总闸。`false` 时三条链全部停止，连对话都不记录 |
| `capture` | `true` | L0 原始对话落盘（不调模型） |
| `extract` | `true` | L1 事实卡提取（需要 LLM） |
| `distill` | `true` | L2 长期记忆蒸馏（需要 LLM） |

`extract` / `distill` 在没有 LLM 配置时会**打印告警后优雅跳过**，不会报错。LLM 配置写在 `cordis.patch.yml` 的 `config.llm` 里。

## 检索行为

| 键 | 默认 | 作用 |
|---|---|---|
| `fourForcesEnabled` | `true` | 四股力乘法门控：相关度是门票，重要度 / 新鲜度 / 强度只在相关池内调名次。改 `false` 即回滚到旧排序 |
| `flashbackEnabled` | `false` | 双轨闪回，最多补 1 条远期同构记忆，不参与主排序 |
| `fallbackMode` | `'off'` | 抽取失败兜底：`'off'` 不产卡且不推进游标；`'llm'` 用 `fallbackLlm` 重试一次；`'heuristic'` 离线正则兜底（易产生低质量卡） |
| `fallbackLlm` | `null` | 备用模型端点 `{ baseUrl, apiKey, model }`，仅 `fallbackMode: 'llm'` 时生效 |
| `temporalWindowEnabled` | `false` | 时间窗口硬过滤总开关（默认关 = 与旧行为一致） |
| `temporalEarliestEnabled` | `false` | 「最早」类时间查询的种子注入 |
| `temporalPureTimeProminence` | `false` | 纯时间问句按重要度而非时间倒序排序 |
| `temporalMinPool` | `3` | 硬过滤命中不足此数量时软回退全库 |
| `eventTsEnabled` | `false` | 排序时间口径改用事件发生时间 `eventTs`（默认用 `createdAt`） |

## continuity 注入（可选）

默认 `hotCardMode: "topN"`，行为与旧版一致。显式改为 `continuity` 后启用近期记忆连续性：C1 取 7 天语义近邻、C2 取 24 小时会话摘要、C3 保留轮次、pulse 补位；预算按 token 与字符双判据闭合，超限完整回退 topN。

| 键 | 默认 | 作用 |
|---|---|---|
| `hotCardMode` | `topN` | `topN` 为旧行为；`continuity` 启用连续性轨 |
| `c1WithinMs` | `604800000`（7 天） | C1 语义近邻窗口 |
| `c2WithinMs` | `86400000`（24 小时） | C2 会话摘要窗口 |
| `c1Details` | `2` | C1 最多详情卡数 |
| `c2Limit` | `9` | C2 最多代表行数 |
| `continuityMaxChars` | `2200` | hot 区字符上限 |
| `approvedTokenCap` / `approvedCharCap` | `0`（自动） | 显式预算上限；0 表示按基础预算计算 |

## 压缩回忆（compacted recall）

> **配置位置：** `compactedRecall` 从 `cordis.patch.yml` 的插件 `config` 读取，改完需重启 DSH；写在下面的 `ingest/config.json` **不会生效**。

默认开启。它只影响已被压缩覆盖的会话；未压缩会话的行为完全不变。

| 键 | 默认 | 作用 |
|---|---|---|
| `compactedRecall.enabled` | `true` | 总开关；`false` 时轻提示和 B 层自动召回都停止 |
| `compactedRecall.hintOnCompact` | `true` | 是否在压缩后发一次性 `memory_search` 轻提示 |
| `compactedRecall.bLayer` | `true` | 是否注入 `<compacted-session-recall>` 自动召回块 |

工具侧：`memory_search({ scope: "compacted_current_session" })` 只搜索当前会话已提交压缩覆盖的历史；`query: "*"` 浏览，`query: "关键词"` 检索。

## 冷宫归档（默认关，故意的）

| 键 | 默认 | 作用 |
|---|---|---|
| `coldArchiveEnabled` | `false` | 定时统计冷卡（只统计，不搬） |
| `coldArchiveAutoApply` | `false` | 是否真的搬进冷宫。**搬卡不可逆**，默认不自动，要开请自行确认 |
| `coldArchiveAgeDays` | `60` | 多少天没被用到算冷 |

也可以不开定时器，手动执行（先确认再跑）：

```bash
node scripts/cold-archive.mjs --apply
```

## 优先级

**这些开关只从 `config.json` 读（活配置）。** 写在 `cordis.patch.yml` 里的同名键对写入链**不生效**。

唯一例外是 `fourForcesEnabled`：在 profile 里显式写了会优先于本文件。

`compactedRecall` 也是例外：它从 `cordis.patch.yml` 的插件 `config` 读取，不写在本文件。

## 可选工具 `work_notify`（默认关闭）

`work_notify` 用于工作会话向指定会话发送单向进度通知。它写在 `cordis.patch.yml` 插件 `config` 中（需重启生效），默认不注册：

| 键 | 默认 | 作用 |
|---|---|---|
| `workNotify.enabled` | `false` | 设为 `true` 才注册 `work_notify` 工具 |
| `workNotify.targetSession` | `''` | `wake` 模式唤醒的目标会话 id；为空时 `wake` 自动降级为 `notice` 入队 |
| `workNotify.restrictedSessions` | `[]` | 额外禁止调用本会话的会话 id 列表（支持末尾 `*`，如 `heartbeat-*`），防回声循环 |
| `workNotify.noticesPath` | `$PM_DATA_ROOT/work-notify/notices.jsonl` | 通知队列落盘路径（也可用环境变量 `PM_WORK_NOTICES_PATH` 指定） |

保护规则：目标会话自身与 `restrictedSessions` 中的会话调用一律拒绝（`E_ONE_WAY_ONLY`）；本地时间 00:00–07:00 为安静时段，且同源 60 秒内、全局每小时最多 3 次 `wake`，超限自动降级为本地落盘。

## 模型端点与密钥

网页控制台可以配置 L1 / E1 / E2 / R1 四条线路（Base URL、模型名、维度、超时、启停、API Key）。

- 控制台录入的密钥写入 `$PM_DATA_ROOT/ingest/model-endpoints.json`（本机明文文件，请妥善保护，切勿提交到版本库）；
- 支持**只填密钥保存**：缺失的 `baseUrl` / `model` / 维度会自动从 DSH profile 继承补齐；
- 密钥输入框默认 password 暗文显示（可切换显隐）；状态接口与前端回显**永不回传**密钥明文；
- 留空密钥表示保持原有密钥；显式提交空串可清除页面层覆盖，回退到 profile 继承密钥；
- 端点与密钥的改动保存后标记「待重启」，**重启 DSH 后生效**。

### 本地精排兜底（JEV 主路 + StartLux）

L0 候选精排优先请求本地 JEV 服务，失败时回退 StartLux 本地推理（可选，默认不绑定外部文件）：

- JEV：默认地址 `http://127.0.0.1:8788/v1/systemone`，端口可用环境变量 `TYPESAFE_PORT` 或 `opts.jevPort` 覆盖；
- StartLux：如需本地 GGUF 兜底，通过环境变量 `STARTLUX_LLAMA_SERVER`（`llama-server` 路径）与 `STARTLUX_MODEL`（模型文件路径）指定，或在调用参数传 `serverBin` / `modelPath`。

## 数据目录

```
config.json     本配置
conversations/  L0 原始对话
records/        L1 事实卡
engrams.jsonl   L2 长期记忆
model-endpoints.json  控制台保存的模型线路与密钥
```
