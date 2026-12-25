# Changelog

## v2.3.0 — 2026-12-25

### 新增

- **派单加固与防死循环（dispatch）**：`dispatch_send` 新增 `kind: 'dispatch' | 'notice'`（`notice` 为免回执单向通知，不开派单债务）、自动补齐【需要回执】/【不需要回执·知悉】与【结束】边框、同一任务最多 3 条消息（`E_DISPATCH_ROUND_CAP`）、回执/结案摘要 200 字守卫（超长截断并提示落盘 `artifactPath`）、402/配额耗尽熔断器（`E_DISPATCH_QUOTA_TRIPPED`，支持显式 `resetQuotaBreaker` 复位）。台账 `ledger.begin` 对已有 taskId 改为追加计数而非重复建单。
- **JEV 主路精排**：`rerankL0Candidates` 优先调用本地 JEV `/v1/systemone` 端点（默认端口 `8788`，可用 `opts.jevPort` 或环境变量 `TYPESAFE_PORT` 覆盖，`opts.jevTimeoutMs` 控制超时），并对响应做严格 schema 校验；仅在失败/超时/返回不合法时才回退 StartLux 本地推理，StartLux 输出改为严格 JSON 校验（拒绝缺项/多余项/非法布尔值）。
- **控制台密钥只改密钥支持**：`endpoint-config` 支持单独保存或清除 API Key 覆盖（空串清除本层覆盖并回退继承），`applyEndpointOverrides` 与 `lib/index.js` 向量端点继承逻辑修复为「缺失字段从 profile 补齐」，避免只改 key 丢失 `baseUrl`/`model`；`client.js` 密钥框提供暗文显示切换，提交后不回显明文。
- **可选单向通知工具 `work_notify`**：默认关闭，需 `config.workNotify.enabled: true` 显式开启；支持 `targetSession`、`restrictedSessions`（防回声循环）、`noticesPath` 配置。受夜间安静时段与频率限制保护，未配置目标或宿主控制器不可用时安全降级为本地 JSONL 通知队列落盘。

### 配置默认值模板补齐

- `lib/ingest/config.js` 的 `DEFAULT_LIVE` 补齐运行代码已在读取的默认键：`fallbackMode`（默认 `'off'`）、`fallbackLlm`（默认 `null`）、`temporalWindowEnabled` / `temporalEarliestEnabled` / `temporalPureTimeProminence` / `temporalMinPool` / `eventTsEnabled`（默认关闭，与旧行为一致）。开源版写入链开箱默认（`enabled` / `capture` / `extract` / `distill` 为 `true`）保持不变。

### 可移植性修复

- `startlux-rerank` 移除默认 `llama-server` 二进制与模型文件的固定磁盘路径，改为通过 `STARTLUX_LLAMA_SERVER` / `STARTLUX_MODEL` 环境变量或 `opts.serverBin` / `opts.modelPath` 显式指定；未配置时 `isStartLuxAvailable()` 返回 `false`，相关测试按预期跳过。

### 测试

- 新增 `selftest-dispatch-hardening.mjs`（18 项）、`selftest-l0-jev-primary.mjs`（11 项 mock 场景）、`selftest-work-notify.mjs`（17 项含 apply 接线）。
- `selftest-inject-declarations.mjs` 补入 `sessionController` 软取断言（A2c）与框架方法 `inject`/`get` 非服务识别。
- 修复 `selftest-compacted-recall-p2p3.mjs` 写死日期导致随时间滑出 30 天窗口的时间炸弹（改为相对当前时间生成测试数据），33/33 通过。

## v2.2.0 — 2026-11-26

### 新增

- **压缩回忆（compacted-recall）**：`memory_search` 新增 `scope: "compacted_current_session"`，只检索当前会话已提交压缩覆盖的历史。
- **阶段 2 · L0 兜底**：L0 轮次改用统一分片枚举器（活跃分片 + `_archive/` 归档 + 旧目录），按 `u.id` 生成稳定 ID；与 engram 按未覆盖消息 ID 集合去重，`memory_get` 可直接读回 `l0round:` 卡片，不写入 hits/磁盘。
- **阶段 3 · B 层自动召回**：新增 `<compacted-session-recall>` 注入块，按 append-only 会话事件流重建 compactionId，同一压缩严格一次；in-flight 防并发、失败可重试、重启不重复。

### 安全与兼容

- 注入指纹改为单一标签注册表，覆盖 L0 / hot / pulse / ongoing / compacted-session-recall。
- `capture` 注入过滤与预算清洗登记 B 块，伪造闭合标签统一降级。

### 测试

- `selftest-compacted-recall.mjs` **90/90**；`selftest-compacted-recall-p2p3.mjs` **33/33**。
- 陌生人全量 **63 套全绿 / pass=11 fail=0**；安全审计阻断 0、数据泄露 0。

## v2.1.10 — 2026-11-19

### 修复

- `maybeAssemble` 补 `readStateStrict` 导入，修复静默 ReferenceError。
- `readEntry` 多行空行截断修复；补锁所有权存活判断与状态原子写。
- nudge 增加非数组 messages 守卫；新增 section-probe / nudge 跨进程 / diary 回归测试。

## v2.1.9 — 2026-11-19

### 修复

- 补回 diary nudge 的 `once:true` 持久认领与跨进程锁。
- 补回 section 探针 8 MiB 轮转。

### 对照

- `lib/` 103/103 文件对应；continuity 关键链路无功能差异；剩余为公司/开源有意适配。

## v2.1.8 — 2026-11-19

### 修复

- 补齐 v2.1.7 漏掉的底层引擎：`working-memory.assemblePreview/commitPreview`、`retriever.recentCardRefs/recentRounds`、`pureSearch`、`withinMs` 五路过滤、`embedQueryMemo`、L0 轮次增量保鲜。
- 合入 `budget` 注入清洗、`observe.log` 关键错误免抽样、diary/memory 工具的 `exec` 会话透传与 ongoing-thread 日志修正。

### 测试

- 新增 10 套真实 continuity / retriever / WM 集成测试；陌生人全量 **60 套全绿**（pass=11 fail=0）。

## v2.1.7 — 2026-11-19

### 新增

- continuity 模式（可选）：`hotCardMode: "continuity"`，C1/C2/C3/pulse 预算闭合；默认仍为 legacy topN。
- 新增 `lib/prefetch-continuity.js` 与 `lib/inject-fingerprint.js`。

### 修复

- `<ongoing-thread>` 移到 `<hot-memory>` 外层，可独立增量剥离。
- 同会话 `diary-nudge` 按日期 + sessionKey 去重，跨 apply/热重载共享状态。
- 纯 `diary-nudge` 不再进入注入回捞席位。

### 测试

- 新增 inject-fingerprint（11/11）、nudge-e2e（2/2）、continuity budget/flat/negative 套件；陌生人全量 50 套全绿。

## v2.1.6 — 2026-11-16

### 兼容性

- Node.js 最低版本改为 **22.15**（`node:zlib` 的 zstd API 从该版本开始提供）；`engines`、README 与 CI 矩阵同步。

### 整理

- **公开面**：移除 `docs/PUSH-TO-GITHUB.md`、`docs/PARITY-REPORT.md`；`lib/ingest/CONFIG-NOTES.md` 改写为 `docs/configuration.md`；README 的安全承诺改为与实际一致（本机存储 / 远端端点 / 控制台密钥不回显）；安装步骤补真实 URL 与 LLM 前置说明。
- **目录**：45 个 `selftest*.mjs` 迁入 `tests/`；测试发现器同时扫描 `tests/`，并拒绝「0 套全绿」；变异测试区分「测试失败」与「模块加载/语法错误」。
- **发布**：新增 `.github/workflows/check.yml`（push/PR 跑 `npm run check` 与陌生人全量）；`release.yml` 在创建 Release 前校验标签/包版本/版本说明，执行 `npm run check:release` 与 `npm run check:package`。
- **打包**：`files` 收紧为运行时必需文件；新增真实 tarball 内容检查（必需文件在、内部文档/测试/脚本不在）。

## v2.1.5 — 2026-11-16

### 新增（默认关闭）

- **详情档策略可配置**：`workingMemory.recency.detailPolicy` 支持 `recency`（默认）/ `relevance` / `hybrid`。
  - `recency`：保持原行为——按 `createdAt` 新→旧取前 `detailTop` 条给 full/summary。
  - `relevance`：按 `finalScore` 降序取前 `detailTop` 条；排序为严格全序（分数相同按候选顺序、再按 cardId）。
  - `hybrid`：`finalScore` 第 1 名拿 full，剩余名额按 recency 补；全部缺时间戳时按相关性补满，不空置。
- 配置键在 `WM_DEFAULTS.recency` 注册，写错值会回落 `recency` 并记 `wm-detail-policy-unknown`。

### 说明

- **默认行为不变**：`detailPolicy` 缺省为 `recency`，输出与升级前逐字节一致。
- 不改检索排序、分簇、预算与渲染格式，只改「哪些卡拿详情档」。

### 测试

- `selftest-p4` 新增 J 组 8 条：默认策略、relevance、hybrid 的 `detailTop=1/2` 退化、非法值回落、默认与显式 recency 一致、全缺时间补位。

## v2.1.4 — 2026-11-10

### 修复

- **主区页面仍无法滚动**：v2.1.2 只让 `.pm-main` 滚动，但 DSH 的 `main` 插槽外层没有高度约束，滚动条不触发。现在改为**根容器滚动**：`.pm-root` 加 `max-height:100vh; overflow-y:auto`，侧栏 `position:sticky` 固定，主区内容可正常下滑到底。
- 说明：生产端同时修了 `sync-runtime.mjs` 漏 `client.js` 的问题（前端改动此前不会进入运行时副本）。开源版由宿主直接加载 `client.js`，无此问题。

## v2.1.3 — 2026-11-10

### 优化

- **「超时」文案易误读**：模型线路卡片上的「超时 45s」实际是**配置的超时上限**，不是报错次数。统一改为「超时上限 45s」，避免被当成超时故障。

## v2.1.2 — 2026-11-10

### 修复

- **模型线路页底部被裁切、无法下滑**：控制台外壳 `.pm-shell{overflow:hidden}` + 主区没有独立滚动，宿主给固定高度时「智能降级策略 / 抽取失败后的处理 / 备用模型凭据」整段被裁掉。
  现在 `.pm-main` 独立纵向滚动（`overflow-y:auto` + `min-height:0`），顶栏 sticky 常驻；嵌入设置页保持 `height:auto`，不出现双滚动条。

### 测试

- `selftest-dashboard` 新增断言：`client.js` 必须包含 `overflow-y:auto`。

## v2.1.1 — 2026-11-10

### 修复

- **「待重启」永远消不掉**：开源版 `index.js` 漏了启动时的 `c = applyEndpointOverrides(c)`。后果有两个：控制台保存的地址/模型/密钥**根本没生效**；覆盖配置的指纹永远不落账 ⇒ `hasPendingEndpointRestart()` 恒为真 ⇒ 重启后仍显示「待重启」。已补接线，并加静态回归断言（`selftest-dashboard`）。

### 测试

- 新增接线断言：`index.js` 必须包含 `applyEndpointOverrides(c)`。

## v2.1.0 — 2026-11-09

### 新增

- **内置图形控制台**（`client.js` + `/api/unified-memory`）：DSH 侧栏「记忆中枢」/ 设置分区可直接打开。四个页面：运行总览、记忆管线、模型线路、运行遥测。
- **模型线路可视化配置**：L1 / E1 / E2 / R1 可改 Base URL、模型名、向量维度、超时、启停；「测试连接」实打 `/embeddings` 或 `/chat/completions` 并校验索引维度兼容。
- **API Key write-only**：页面填写的密钥只写入本机 `$PM_DATA_ROOT/ingest/model-endpoints.json`（600 权限），永不回显、不返回状态接口、不内置进浏览器包；留空保持原样。
- 支持「恢复配置继承」，清掉页面覆盖值回落到 `config.json` / DSH profile。

### 说明

- 控制台依赖 DSH Web 档的 `webServer`；headless 环境自动跳过，不影响记忆主功能。
- 地址/参数改动标记「待重启」，运行中不切换线路。

### 测试

- 新增 `selftest-dashboard.mjs`（路由、状态脱敏、端点编辑、布局、客户端注入）。
- 陌生人 --full 全绿（45 套）。

## v2.0.3 — 2026-11-09

### 修复

- **读侧标题兜底**：`finalizeTitle` 在「清洗 + 提炼」后仍不合格、且正文含中文时，改取正文首句（剥掉 `【…】` 类前缀，截 24 字）作标题。只取原文片段，不伪造内容；解决「（无标题）」「半句」这类脏标题在检索层一直显示的问题。
- **日记根目录脏值回退**：`PM_DIARY_ROOT` 可能被上游以 GBK 解码（实测出现 `鏃ヨ` 乱码），原实现直接采信 ⇒ 日记后端指向不存在的目录、`health()` 报 not-found。现在「路径存在才采信，否则回退 `PM_WORKSPACE/日记` 或数据目录」。

### 测试

- 44 套件全绿（含 `check-as-stranger --full`，在「别人的机器」上跑）。
- 安全审计 / 数据泄露审计 / 硬编码检查：0 阻断。
- 结构图重生成：99 文件 / 13 模块 / 527 导出 / 36 边。

## v2.0.2 — 2026-11-07

### 修复

- **memory_search 翻页断层**：旧实现用 `seen = (page - 1) * 30` 写死偏移。第一页若用 `limit:5` 只给 5 条，第二页 `limit:30` 会从第 31 条切 ⇒ **第 6~30 条整段跳过**；page≥3 时阶梯 30+20+10 也与 30 的倍数不符。
  改为按 `session + query` 记录**已发放 id 游标**，翻页用 `excludeIds` 精确续读，只取本组 `limit` 条。任意 limit 变化都不再漏条。
- 工具描述补充：翻页请沿用同一 `limit`（建议 30）。

### 测试

- 新增 `selftest-memory-search-paging.mjs`（9 项）：先 5 条 → 第二页必须从第 6 条续（旧版是第 31 条）、三页合并 45 条无洞无重、覆盖连续。
- 生产 verify 全绿；开源 selftest 43/43；check-as-stranger --full 44 套件全绿。

## v2.0.1 — 2026-11-07

### 修复

- **热度直通区不是严格时间倒序**：`buildHotBuffer` 先拼「近期轮次(3)」再拼「近期卡(5)」，两段各自有序但拼接后整体无序
  （实测 17:53 → 17:52 → 16:08 → **17:54** → 14:49）。改为两段先收集、合并后统一 `b.t - a.t` 排序，再按 2200 字预算截断。
- **cross-session-pulse 与 hot 卡段重复**：两者调用同一个 `recentCrossSession`（同 4h 窗口、同 perSessionCap，limit 4 vs 5）
  ⇒ pulse 必然是 hot 的子集，同一事件被注入两遍。pulse 现在跳过 hot 已送出的 id。

### 测试

- 新增 `selftest-prefetch-hot.mjs`（4 项）：hot 块非空、整体严格时间倒序、最新卡在最前、pulse 同源不重复。
- 生产 verify 全绿；开源 selftest 42/42；check-as-stranger --full 43 套件全绿。

## v2.0.0 — 2026-11-07

### 本版新增（定版补充）

- **与生产分支全量对齐**：9 个新模块（card-locator / time-window / shadow-decay / persona-drift /
  entry-shadow / signal-miss / l0-cache / l1-l2-link / shard-files）+ 28 项修复
  （P0 2 / P1 8 / P2 6 / 复审整改 5 / 检索与衰减 3），共 81 文件、+5,750 −1,078 行。
- **结构树**：`docs/STRUCTURE.md`（Mermaid 分层图 + 依赖边）+ `docs/structure.json` +
  `npm run structure` 一键重算；另有 normify 项目 `normify-unified-memory`（112 模块 / 488 API / 102 依赖）。
- **隐私门禁加固（红队复审整改）**：英文助手名规则上线，全仓库 538 处个人化文本清零；
  发布链 `npm run check:release` 全链 exit 0（personal 0 / security 0 / data-leak 0 / 陌生人 42 套件全绿）。

### 修复：运行期代码里的个人痕迹（重要）

社区反馈 `section.js` 把作者本机的硬件公理（显卡型号 / 显存 / 防误报规则）
硬编码进静态段，于是**每个使用者每一轮 system prompt 都被注入约 250 字符
与该用户机器完全无关的内容**。已全面清理同类问题：

| 位置 | 问题 | 处理 |
|---|---|---|
| `lib/section.js` | 作者本机硬件公理焊进 system prompt 静态段 | 改为 `config.hostAxioms`（字符串数组，**默认空**）；能力保留、个人数据移除 |
| `lib/scoring/importance.js` | 重要度正则写死具体显卡型号（示例显卡/示例核显/示例副卡） | 改为通用硬件词 |
| `lib/scenes.js` | 场景根表写死作者的项目目录 | 默认空表 + `config.sceneRoots` / `makeSceneRoots()` |
| `lib/retrieval/*` | 检索域词表写死作者项目词汇（项目甲 / 素材图） | 移除，只留通用技术/记忆词 |
| `lib/diary/index.js` | 日记技术词过滤含作者显卡型号与私有项目名 | 移除 |
| `lib/retrieval/zstd-extract.py` | 转录导出把角色名硬编码成作者助手的自称/称呼 | 改用标准 `user`/`assistant` |

**新增防回归闸门**：`scripts/check-personal-data.mjs`，扫描 `lib/` 下所有运行期文件
（跳过注释），命中「具体硬件型号 / 助手自称 / 作者私有项目名 / 开发机路径」即失败，
已接入 `npm run check`。

### 修复：一条会随时间失效的测试（AA19c）

`selftest-ingest` 的 AA19c 断言「beliefRevision 关闭时不得写卡」，但夹具旧卡的
`createdAt` 是固定时间戳，而 distill 用 `Date.now()` 算 ageDays —— 跑得越晚旧卡越"老"，
一旦超过 `retireAfterDays`，去重就会走「退役旧卡 + 写新卡」分支，断言必然变红。
（实测：2026-10-23 通过，2026-11-07 失败，代码未变。）
已把夹具阈值改成「今天距该时间戳的天数 + 100 天」，让测试与真实时间脱钩；
**断言本身未改**。全套自测由 40/41 恢复为 **41/41**。

### 新增：检索档位与按需分页

#### 枚举意图档（enumerate）

「列出所有变更」「按序号逐条列一遍」「从头到尾完整记录」这类查询要的是**完整集合**，
不是最相关的那几条。原先它们会落到 temporal（30 条）或 factual（24 条）档，
长链（几十次变更）必然答不全。新增 `enumerate` 档：topic 16 / episode 32 / **fact 60**。

判据从严，必须出现明确的"列全"信号；**不因出现「变更」二字就放行**
（「变更窗口是什么时候」仍是普通时间问）。

#### 强命令升档（只升不降）

`search(q, { k })` 的 `k` 现在有两种含义：

| 情形 | 行为 |
|---|---|
| `k` > 内部档位 | **升档**（受 `maxFactK=120` 硬上限保护） |
| `k` ≤ 内部档位 | **不动** —— 内部档位是调过的最优值，外部随手传的小值不该降级它 |
| 带 `page` / `excludeIds` | 按分页阶梯给一组 |

> 为什么「小于也不砍」很重要：早期实现一律按传入 `k` 截断，调用方传 6 就把 24 条砍成 6 条，
> 材料骤减直接导致现值准确率大幅下滑。档位属于插件，调用方只应能"要更多"，不能"要更少"。

#### 按需分页 30 → 20 → 10

一次性拉 120 条 token 太贵。现在可以按组翻页：

```js
search(q, { page: 1 })                        // 30 条, hasMore: true
search(q, { page: 2, excludeIds: ids1 })      // 20 条, 零重复
search(q, { page: 3, excludeIds: ids1.concat(ids2) })  // 10 条
```

返回体新增 `hasMore` / `page` / `pageSize` / `nextPageSize`。
池子到底就返回 0 条 + `hasMore: false`，**绝不硬凑**；库外查询仍然返回 0 条（北极星⑥）。

#### 改进：`memory_search` 把分页能力交给模型自己判断

以前模型只能传 `query / limit / temporal`，`limit` 硬上限还是 10 ——
想"多回忆一点"也拉不动，只能靠用户追问。现在：

- 新增 `page` 参数（1=30、2=20、3+=10）
- `limit` 上限 10 → **30**（盘点类查询够用）
- 返回 `hasMore`，并在工具描述里写明：**覆盖不全就自己把 page 加 1**，插件自动跳过已返回的卡

这样"分页"不再由用户触发，而是模型可自行使用的能力。

## v1.1.0 — 2026-11-01

### 新增：原文锚点（可降级查回原话）

卡片此前是可读性的天花板 —— 抽取式保真只有 18–46%，一旦把对话提炼成卡，细节就丢。
这一版给每张新卡存两件东西：

- `source_message_ids` —— 指向原文的门牌（按 id 可回查全文）
- `verbatim` —— 内联的原话片段（不依赖任何外部文件，永不失效）

读取侧是新增的 `lib/ingest/verbatim-lookup.js`：启动建一次索引（约 4.6 万条 / 300ms），
之后 O(1) 取。查不到返回 `null`，**不猜**。

两个字段都不参与 BM25（BM25 只读 title/summary/content），老卡词频分布零扰动。

### 改进：回溯电梯改成二级降级

之前 `resolveSourceRef` 是 `sessionId` 判断在前，而新卡 100% 有 `sessionId` ——
结果 `source_message_ids` 那条分支**一次都没跑过**，等于白加。

现在：

```
一级  message_ids  ── 按 id 精确取原文（约 1ms，不用猜关键词）
二级  sessionId    ── grep 关键词模糊搜（旧卡 / 锚点丢失时的兜底）
```

一级命中即 early-return，**失败才降级，绝不两条并跑**。

### 明确：resolved 记忆绝不降权、绝不过滤

已解决的问题往往是最有价值的经验（「串流键盘失灵，根因 XX，修法 YY」——
三个月后键盘再坏，这张卡必须能召回）。

检索侧只跳 `retired`（那是去重/版本退休），`resolved` 照常按原权重召回。
代码里焊了红线注释，并配了带变异验证的守护测试。

### 新增：字段白名单生成器

`scripts/gen-schema-whitelist.mjs` —— 终结「引用不存在字段」这类事故。
白名单不只记「存不存在」，还记**哪个库 / 覆盖率 / 语义口径**，
因为同一字段在不同库里覆盖率可以差 20% 以上。

### 新增：三个守护测试

| 测试 | 覆盖 |
|---|---|
| `selftest-resolved-no-penalty.mjs` | resolved 不降权红线（含变异验证：故意插入过滤必须变红）|
| `selftest-verbatim-anchor.mjs` | 原文锚点取值 / 回查 / 降级 / 查不到不猜 |
| `selftest-tracer-two-stage.mjs` | 二级降级链路（含 early-return 结构纪律）|

纯净安装没有用户会话数据时，依赖真实数据的断言会 **SKIP** 而不是 FAIL。

---

## v1.0.0 — 2026-10-31

首个公开发布版。
