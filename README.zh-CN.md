# dsh-unified-memory

> 一个 **本地优先、会遗忘、会强化** 的 DSH 长期记忆插件。
> 不依赖外部向量库 · 不锁定格式 —— 你的记忆就是一堆你自己拥有的 JSONL 文件；可选模型端点只在你配置后才会使用。

简体中文 | [English](README.md)

---

## 目录

- [它是什么](#它是什么)
- [为什么还要再造一个记忆系统](#为什么还要再造一个记忆系统)
- [它怎么工作](#它怎么工作)
- [安装](#安装)
- [配置](#配置)
- [图形控制台](#图形控制台)
- [注册了哪些工具](#注册了哪些工具)
- [数据长什么样](#数据长什么样)
- [测试](#测试)
- [安全模型](#安全模型)
- [已知边界](#已知边界)
- [许可证](#许可证)

---

## 它是什么

给跑在 DSH 上的 AI 助手加一层长期记忆。它把对话沉淀成**卡片**，然后在每一轮里决定*该想起什么*——靠的是四股互相拉扯的力，而不是单纯的关键词匹配。

核心想法：**记忆不是存储问题，是选择问题。**
把所有东西都存下来很容易。难的是决定什么该浮上来、什么该安静地淡下去。

---

## 为什么还要再造一个记忆系统

市面上大多数「AI 记忆」实现，是这两种之一：

| 做法 | 问题 |
|---|---|
| 往上下文文件里不断追加 | 无限膨胀，最后根本塞不进 |
| 向量库 + top-k 检索 | 不区分重要度和时间；去年随口一句和昨天的决定，召回强度一样 |

这个插件把回忆当成**带衰减的排序问题**：

- 被标记为重要的决策，几个月后还找得到。
- 随口一句，几周后就淡了——除非它一直在被用到。
- 检索会记录**采纳**：被搜出来但从没被用过的卡，不会因此涨权重。

---

## 它怎么工作

### 四层结构

```
L0  原始对话        conversations/*.jsonl   每一轮都在，可回放
L1  事实卡          records/*.jsonl         按窗口提炼的事实
L2  长期记忆        engrams.jsonl           持久卡片 + 超图
L3  人格与公理      soul.md / 宿主公理      永不衰减
```

L0 / L1 是**流水**，会老去。L2 承载长期主线。L3 是焊死的。

### 四股力

每张卡被四个力同时拉扯：

| 力 | 含义 |
|---|---|
| **相关度** | 与当前查询的 BM25 / 向量 / 图邻近度 |
| **重要度** | 长期看有多要紧（纠错和决策排得高） |
| **新鲜度** | 按「最后一次被想起」线性衰减，寿命随使用次数增长 |
| **强度** | 它实际上被用过多少次 |

新鲜度**不是固定半衰期**，而是一条按使用次数延长的线性寿命：

| 项 | 规则 |
|---|---|
| 基石卡（`is_axiom`） | 恒为 1，永不衰减 |
| 其余卡片 | `lifespan = 30 天 + hits × 1 天`；`recency = 1 − 距上次被想起的天数 / lifespan` |

用得越多寿命越长（第 1000 次使用和第 1 次一样 +1 天，没有门槛、没有封顶），超过 lifespan 自然归零。**重要度不再决定半衰期。**

旧版那套指数分档（180 / 60 / 21 天）只在把 `linearDecay` 设为 `false` 回滚时才会用到，已不是默认行为。

### 检索管线

```
查询
  -> BM25 过一遍卡片池          （永远开着，零依赖）
  -> + 向量相似度               （可选，任何 OpenAI 兼容的 embedding 端点）
  -> + 超图扩散                 （可选，沿 episode / 实体边扩散）
  -> 四股力重排
  -> 按预算注入到本轮
```

BM25 之后的每一级都能单独关掉。**向量服务挂了就退化成 BM25，绝不会有「检索不可用」这种结局。**

### 派单回执状态机

这个功能不是设计出来的，是被真实使用逼出来的：当你把一件事派给别的 agent，你需要知道*它到底怎么了*，而不只是「发出去了」。

`dispatch_send` -> `dispatch_scan` -> `dispatch_close`，把一单任务跟踪过八个状态：

```
pending -> confirmed -> in_progress
                          |-> busy_ignored      收到了但没处理
                          |-> delivery_lost     压根没投到
                          |-> orphaned          干完了但回执丢了
                          |-> dead_target       目标真死
                          |-> undetermined      读不到，不猜
                                      -> closed  销账
```

不可动摇的一条：**`inactive` 是健康的空闲态，永远不等于「死了」。** 把两者混为一谈会造出假警报，而假警报比没有警报更糟。

---

## 安装

### 前置条件

- **Node.js ≥ 22.15**
- **DSH ≥ 0.1.7-rc.1** —— 这是一个 DSH 插件，不是独立守护进程。它需要宿主提供 `ctx.tools`、`ctx.sessions`、`ctx.sessionPersistence`，以及可选的 `ctx.agentTeams`。

### 步骤

```bash
git clone https://github.com/txjyt0599-cell/dsh-unified-memory.git dsh-unified-memory
cd dsh-unified-memory
npm install --omit=dev        # 除了 DSH 这个 peer，没有任何运行时依赖
```

把它加进你的 DSH profile 插件列表，然后重启 DSH 让模块加载。插件包内自带 `cordis.patch.yml`，安装后 DSH 会读取；若你的 profile 是手动列插件，把 `dsh-unified-memory` 写进列表即可。

产卡（`extract` / `distill`）需要可用的 LLM 端点；没有配置时写入链仍会记录原始对话，抽取与蒸馏会打印告警后跳过。

验证加载是否干净：

```bash
node scripts/smoke-apply.mjs
```

它用一个模拟 ctx 跑一遍 `apply(ctx, config)`，覆盖注册与启动接线；模拟环境无法复现所有宿主运行时，因此它只是冒烟门禁，不是「绝不崩溃」的保证。

---

## 配置

全部配置都是可选的，不配也能跑。完整开关表见 [docs/configuration.md](docs/configuration.md)。**开箱时写入链和四股力门控已经是开着的**——这正是一次新安装能真正攒下记忆的原因。有两样默认关闭，因为它们要么不可逆、要么属可选项：冷宫归档（搬卡不可逆）与闪回。完整对照见[默认值](#默认值--开箱是什么状态)。

### continuity 注入（可选）

默认 `hotCardMode` 是 `topN`（旧行为）。显式设为 `"continuity"` 后启用 C1（7 天语义）、C2（24 小时会话摘要）、C3 轮次与 pulse，预算按 token/字符双判据闭合；闭合失败会完整回退 `topN`。完整键见 [docs/configuration.md](docs/configuration.md)。

```yaml
config:
  hotCardMode: continuity
  c1WithinMs: 604800000
  c2WithinMs: 86400000
  c1Details: 2
  c2Limit: 9
  continuityMaxChars: 2200
```

### 环境变量

| 变量 | 默认 | 用途 |
|---|---|---|
| `PM_DATA_ROOT` | `~/.dsh/unified-memory` | 卡库、索引、日志的位置 |
| `DSH_HOME` | `~/.dsh` | DSH 主目录（数据根从它推导） |
| `PM_DIARY_ROOT` | `<数据根>/diary` | 日记文件写入位置 |
| `PM_SESSIONS_ROOT` | `~/.dsh/sessions` | DSH 会话存储（事件溯源时读取） |
| `PM_DIARY_PROMPTS` | *未设* | 指向覆盖日记提示词的 JSON 文件 |

### 模型配置 —— 最容易踩的一节

**存在两套独立的模型端点，管的是不同的事。跳过这一节，插件看起来一切正常，但永远不会记住任何东西。**

| 配置块 | 驱动什么 | 缺失后果 |
|---|---|---|
| `llm:` | **产卡**（extract / distill） | **一张卡都不会生成。** 搜索能用，但库永远是空的。 |
| `embedding:` | 向量检索 | 退化成纯 BM25。仍可用，但对「换个说法」的召回变弱。 |

两者都不致命——插件是安静降级而不是崩溃。**恰恰因为安静，所以特别容易配错而不自知。**

#### 填在哪里

写在 `cordis.patch.yml` 的 `config:` 下：

```yaml
config:
  # ... 其他配置 ...

  # 想让记忆真正攒起来，这段是必需的
  llm:
    enabled: true
    baseUrl: 'http://127.0.0.1:8080/v1'
    apiKey: 'not-needed-for-local'
    model: 'your-model-name'
    maxTokens: 4000
    temperature: 0.2
    timeoutMs: 60000

  # 可选 —— 不填就是纯 BM25
  embedding:
    baseUrl: 'http://127.0.0.1:8080/v1'
    apiKey: 'not-needed-for-local'
    model: 'bge-m3'
    dimensions: 1024
```

两者都是标准 OpenAI 兼容端点，任何供应商都行——本地 llama.cpp / Ollama，或者云端 API。

`dimensions` 必须和你的 embedding 模型真实输出维度一致，否则向量索引会建错。

#### 另一条路：从 DSH profile 继承

如果你的 DSH profile 里已经有 `embedding:` 段，那就别在这里再写一份，指过去就行：

```yaml
config:
  profilePath: '~/.dsh/profiles/web/cordis.patch.yml'
```

密钥直接从那个文件读——**不会经过 agent 上下文，也不会写进日志。**

#### 快速自检

配好之后跑一下冒烟，看有没有 LLM 那一行：

```bash
node scripts/smoke-apply.mjs
```

如果 `llm:` 没配，插件会打一条 `ingest-llm-unavailable` 然后跳过产卡。**看到这行就等于「你的 key 没接上」。**

### 日记提示词

日记子系统自带的是**与角色无关的通用提示词**。想用自己的声音，把 `PM_DIARY_PROMPTS` 指向一个 JSON 文件：

```json
{
  "master": "用第一人称写今天的日记……",
  "self": "用第一人称写一页只给自己看的私记……"
}
```

---

## 图形控制台

插件自带一个网页控制台：装好后在 DSH 侧栏出现「记忆中枢」，也可以从 **设置 → 记忆中枢** 打开（需要 DSH Web 档；headless 环境没有 `webServer` 时自动跳过，不影响记忆主功能）。

| 页面 | 能做什么 |
|---|---|
| **运行总览** | 卡数、索引状态（模型 / 维度 / 兼容性）、四条线路是否就绪、遥测占比 |
| **记忆管线** | 开关与数值滑块的集中管理（热配置，保存即生效） |
| **模型线路** | L1 语义炼成 · E1 向量主路 · E2 本地备路 · R1 本地精排，逐条编辑 |
| **运行遥测** | 各档位注入次数、延迟、降级原因 |

模型线路可直接改 **Base URL / 模型名 / API Key / 向量维度 / 超时 / 启停**，并点「测试连接」实际打一次 `/embeddings` 或 `/chat/completions`（向量会校验维度与现有索引是否兼容）。

**API Key 是 write-only 的**：填入即写入本机 `$PM_DATA_ROOT/ingest/model-endpoints.json`（本机明文文件，请妥善保管），输入框默认暗文显示（可切换显隐），页面与状态接口均不回显明文、浏览器包不内置任何密钥；留空保持原密钥不变，支持**只填新密钥保存**（缺失的 Base URL / 模型名自动从 DSH profile 继承补齐）。「恢复配置继承」可以清掉某条线路的页面覆盖值。

保存地址、参数或密钥的改动都会标记「待重启」，不会在运行中途静默切换线路，**重启 DSH 后生效**。

## 注册了哪些工具

| 工具 | 作用 |
|---|---|
| `memory_search` | 搜索长期记忆 |
| `memory_get` | 取一张卡的全文 |
| `memory_refute` | 标记某条记忆是错的，并记录纠正 |
| `diary_write` | 写日记 |
| `diary_read` | 读最近的日记 |
| `diary_config` | 查看或修改日记开关 |
| `dispatch_send` | 派一单任务并开始跟踪 |
| `dispatch_scan` | 对账：跟踪中的任务到底是什么状态 |
| `dispatch_close` | 销账并留结论 |
| `hotreload_probe` | 只读自检（loader / fiber / entry） |
| `hotreload_dryrun` | 报告「如果要重载会做什么」，但不动手 |
| `hotreload_apply` | **永远拒绝执行** —— 见下 |
| `work_notify` | **可选，默认关闭**：向指定会话发单向进度通知/唤醒（需 `config.workNotify.enabled: true` 开启，带安静时段与频率保护） |

> **`hotreload_apply` 为什么拒绝：** 进程内自热重载被认真研究过，结论是**在没有外部重载器的前提下无法安全做到**。被 dispose 的 fiber 不留下任何活的 context 可供重新 apply，而且那条「保险」路径和它要保护的操作共享同一个失败原因。**「拒绝」本身就是这个功能。** 事故复盘写在 `lib/dispatch/hotreload-exec.js`。

### 压缩回忆（compacted recall）

- `memory_search({ scope: "compacted_current_session" })` 只检索**当前会话已提交压缩覆盖**的历史；`query:"*"` 浏览、`query:"关键词"` 检索。
- 压缩后若只剩 L0 原始轮次，插件会按未覆盖消息 ID 兜底召回；`memory_get` 可直接读取 `l0round:` 卡片，且不会把它当成一次命中记账。
- 自动召回块 `<compacted-session-recall>` 同一 compactionId 严格只出现一次，失败回合会释放占位，重启后从 append-only 事件流恢复。

---

## 数据长什么样

```
$PM_DATA_ROOT/
├── ingest/
│   ├── conversations/      L0 原始轮次
│   ├── records/            L1 提炼出的事实
│   ├── engrams.jsonl       L2 持久卡片
│   └── ongoing-thread.json 会话之间的交接快照
├── hypergraph/             情节 / 实体索引分片
├── embeddings/             向量索引
├── dispatch/               派单台账（预写日志，崩溃可恢复）
├── logs/                   诊断日志（轮转，有体积上限）
└── diary/                  日记状态与索引
```

**全是普通文件。** 你可以直接读、用 `cp -r` 备份、搬到另一台机器、或者删掉重来。没有数据库要迁移。

---

## 测试

```bash
npm run check                    # 四道便宜闸 —— 约 20 秒，改完就跑
npm run check:as-stranger        # 假装自己是别人 —— 约 40 秒
npm run check:release            # 全量：所有已发现套件以陌生人身份跑 —— 约 2 分钟
npm run check:package            # 检查真实 tarball：该有的在、内部记录不在 —— 约 5 秒
node tests/selftest-dispatch-machine.mjs   # 跑单个套件
```

每道闸问的是不同的问题，且每一道都是因为别的闸漏掉过真问题才加上来的：

| 闸 | 问什么 | 什么时候会红 |
|---|---|---|
| `scripts/smoke-apply.mjs` | `apply()` 在假 ctx 上跑得通吗 | 插件会让宿主机启动就崩 |
| `scripts/check-tracked-imports.mjs` | `lib/` 引用的东西真的**提交**了吗 | 源码目录被 `.gitignore` 静默排掉 —— 本地测试全绿，全新 clone 必崩 |
| `scripts/check-syntax.mjs` | 每个已提交的 JS 文件**能不能解析** | 某个没人 import 的文件坏着躺在那儿 —— 它从不加载，别的检查都看不见 |
| `scripts/check-hardcodes.mjs` | 有没有哪条路径指向**我的机器** | 有 `C:/Users/…` 或没展开的 `~/…` 混进去 —— Node 不展开 `~`，它变成**相对路径**，会在你的目录里悄悄建一个名叫 `~` 的文件夹 |

**`tests/` 下的 `selftest*.mjs` 套件**覆盖接线、检索、渲染、跨源合并、缓存契约、派单状态迁移、日记行为、开箱默认值。需要**已有数据**的套件（卡库 / tdai 对话 / 画像文件 / 场景块）在全新安装上会**打印原因后跳过**——缺素材不是判据失败，更不能伪装成失败或伪装成通过。为确认"跳过"不是把坏掉的东西藏起来，这些套件另外拿一份**真实卡库的只读副本**重跑过：跨源 52/52、p4 70/70、ingest 430/430（2069 张卡）。

### 最要紧的那道闸：`check-as-stranger`

上面每一道闸，都是在**我的机器、我的 home、我攒下的数据**上跑的。全绿只能证明「我这儿跑得通」，证明不了别人 clone 下来能不能用——而那三个 bug 正好长在这条缝里：配置里未展开的 `~` 造出一个名叫 `~` 的目录、会话回溯写死 `C:/Users/…`、冒烟脚本其实在测"坏路径能不能扛住"。

`check-as-stranger` 就是来堵这条缝的。它复制一份仓库，把 `USERPROFILE`／`HOME` 指向一个**空目录**，`PM_DATA_ROOT` 指向**空数据**，然后：

1. 以那个陌生人的身份跑完四道闸；
2. 把仓库自带的 `cordis.patch.yml` **原样**加载，真调一次 `apply()`；
3. 断言：没有冒出名叫 `~` 的目录、数据确实落在 `PM_DATA_ROOT`、`lib/` 与 `scripts/` 里没有开发机路径；
4. 加 `--full` 时，以陌生人身份跑完所有已发现的套件。

它**拒绝给"没跑起来的东西"打分**：如果 `apply()` 直接崩了，"没有 `~` 目录"这一条会报**跳过**而不是通过——因为崩掉的 `apply()` 根本没机会建任何目录，那里打绿勾就是撒谎。

**全仓库一条铁律：不许写 `~/…`。** Node 不展开它。要路径就调 `lib/paths.js` 的 `dataPath()` / `dshHome()` / `sessionsRoot()`，或者写绝对路径——剩下的交给 `check-hardcodes`。

贯穿始终的设计原则：**每一个检查都要配一个真的会失败的负例。** 不会失败的检查不是检查。

---

## 安全模型

```bash
node scripts/security-audit.mjs    # 密钥、个人路径、私人内容、凭据文件
node scripts/data-leak-audit.mjs   # 真实卡片 ID、会话 ID、时间戳
```

**这个插件不做的事：**

- 没有遥测。不回家报到。
- 记忆数据默认保存在本机 `$PM_DATA_ROOT` 下。
- 如果你配置了远端 LLM、embedding 或重排端点，这些调用所需的输入会发送到你配置的端点。
- 网页控制台录入的密钥保存在本机 `$PM_DATA_ROOT/ingest/model-endpoints.json`，不会通过状态接口回显，也不会写入日志；密钥也可以来自你的 DSH profile。

**你必须做的事：**

- 把 `$PM_DATA_ROOT` 排除在版本控制之外。自带的 `.gitignore` 已经处理了。
- 把数据目录当私密内容对待——里面是你的对话，明文。
- 把 `$PM_DATA_ROOT/ingest/model-endpoints.json` 当密钥文件保护——里面可能保存 API Key。

---

## 默认值 —— 开箱是什么状态

首次启动时，插件会在 `$PM_DATA_ROOT/ingest/config.json` 生成一份配置模板，下面这些**默认已经打开**：

| 开关 | 默认 | 说明 |
|---|---|---|
| `enabled` / `capture` / `extract` / `distill` | **开** | 写入链从一开始就在跑 |
| `fourForcesEnabled` | **开** | 启用乘法门控 + 线性衰减（寿命随使用次数增长） |
| `flashbackEnabled` | 关 | 可选旁路，默认不启用 |
| `coldArchiveEnabled` / `coldArchiveAutoApply` | **关** | 搬卡是不可逆的物理动作，**故意不自动** |

改动生成的配置文件即可调整，**改完即时生效，不需要重启**。

想退回旧排序：把 `fourForcesEnabled` 改成 `false` —— 一个字段回滚，不用改代码。

---

## 已知边界

写出来，因为一个把话说太满的记忆系统比没有更糟：

| 边界 | 说明 |
|---|---|
| **依赖 DSH** | 不是独立服务。需要宿主提供会话、工具、持久化服务。 |
| **热重载做不到** | 进程内自重载不留活 context，必须完整重启 DSH。 |
| **控制台需 Web 档** | 图形控制台依赖 DSH 的 `webServer`；headless 环境自动跳过，配置请改文件。 |
| **向量可选** | 没有端点就是纯 BM25——精确词强，换说法弱。 |
| **产卡需要 LLM** | `capture` 和交接快照不需要；`extract` / `distill` 需要。 |
| **交接只有最后一轮** | `ongoing-thread.json` 只存一份快照，每轮覆盖。它是连贯性辅助，不是转录。 |
| **场景隔离默认关** | 未标注场景的卡永远可见。 |
| **假设单写者** | 两个进程写同一个数据根会冲突。 |
| **没有跨机同步** | 自己解决（它就是个文件夹，rsync 就够）。 |

---

## 发布记录

| 版本 | 日期 | 要点 |
|---|---|---|
| [v2.3.0](releases/v2.3.0.md) | 2026-12-25 | 派单防死循环与配额熔断、JEV 主路精排、控制台密钥只改密钥修复、可选 `work_notify` 工具 |
| [v2.2.0](releases/v2.2.0.md) | 2026-11-26 | 压缩回忆：L0 兜底、`compacted_current_session` 范围、一次性 `<compacted-session-recall>` 块 |
| [v2.1.10](releases/v2.1.10.md) | 2026-11-19 | 日记 assemble/readEntry 修复、锁所有权守卫、跨进程 nudge 测试 |
| [v2.1.9](releases/v2.1.9.md) | 2026-11-19 | 生产/发布对照收尾：nudge 锁、endpoint 编码、section 探针轮转 |
| [v2.1.8](releases/v2.1.8.md) | 2026-11-19 | continuity 运行时补齐：working-memory preview、retriever 过滤、集成测试 |
| [v2.1.7](releases/v2.1.7.md) | 2026-11-19 | 可选 continuity 模式、注入指纹、会话级 nudge 去重 |
| [v2.1.6](releases/v2.1.6.md) | 2026-11-16 | 仓库整理：公开文档、`tests/` 目录、发布门禁 |
| [v2.1.5](releases/v2.1.5.md) | 2026-11-16 | 可选详情档策略（默认 recency；relevance / hybrid 需显式配置） |
| [v2.1.4](releases/v2.1.4.md) | 2026-11-10 | 根容器滚动，修复主区页面仍无法下滑 |
| [v2.1.3](releases/v2.1.3.md) | 2026-11-10 | 「超时」文案改为「超时上限」（避免误读为故障） |
| [v2.1.2](releases/v2.1.2.md) | 2026-11-10 | 修复模型线路页无法下滑、底部设置被裁切 |
| [v2.1.1](releases/v2.1.1.md) | 2026-11-10 | 修复控制台「待重启」永不消失（漏 applyEndpointOverrides 接线） |
| [v2.1.0](releases/v2.1.0.md) | 2026-11-09 | 内置图形控制台：总览 / 管线 / 可编辑模型线路 / write-only API Key |
| [v2.0.3](releases/v2.0.3.md) | 2026-11-09 | 读侧标题兜底；日记根目录脏值回退 |
| [v2.0.2](releases/v2.0.2.md) | 2026-11-07 | `memory_search` 翻页断层修复 |
| [v2.0.1](releases/v2.0.1.md) | 2026-11-07 | 热度直通排序 + pulse 同源排重 |
| [v2.0.0](releases/v2.0.0.md) | 2026-11-07 | 去个人化运行时；enumerate 档位；k 只升不降；分页检索（30/20/10） |

---

## 许可证

**PolyForm Noncommercial 1.0.0** —— 个人学习、研究、教学及其他**非商业用途**免费使用。**禁止任何商业用途**，如需商用请单独向作者取得商业授权。

完整条款见 [LICENSE](LICENSE)。

> 说明：由于带有「禁止商用」限制，本项目属于**源码可见（source-available）**，不属于 OSI 定义的开源软件。

### 通俗说明

| | |
|---|---|
| ✅ 可以 | 自己用、学习研究、教学、修改、分发（保留许可证与署名）、非营利组织使用 |
| ❌ 不可以 | 用于盈利产品或服务、公司内部商业运营、对外提供收费 SaaS、作为商业产品的一部分发布 |
| ❓ 想商用 | 需单独取得商业授权 |
