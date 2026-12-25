# dsh-unified-memory

> A **local-first, self-forgetting, self-reinforcing** long-term memory plugin for [DSH](https://github.com/deepseek-ai).
> No external vector DB. No lock-in. Your memory is a folder of JSONL files you own — optional model endpoints are used only when you configure them.

[English](README.md) | [简体中文](README.zh-CN.md)

---

> 结构图：[docs/STRUCTURE.md](docs/STRUCTURE.md)（自动生成，npm run structure 可重算）

## Table of contents

- [What it is](#what-it-is)
- [Why another memory system](#why-another-memory-system)
- [How it works](#how-it-works)
- [Install](#install)
- [Configuration](#configuration)
- [Web console](#web-console)
- [Tools it registers](#tools-it-registers)
- [Data layout](#data-layout)
- [Testing](#testing)
- [Security model](#security-model)
- [Known limitations](#known-limitations)
- [Release notes](#release-notes)
- [License](#license)

---

## What it is

A long-term memory layer for an AI assistant running on DSH. It turns conversations into durable **cards**, then decides *what to recall* on each turn using four competing forces rather than plain keyword search.

The core idea: **memory is not storage, it is selection.**
Storing everything is easy. The hard part is deciding what deserves to surface now, and what should quietly fade.

---

## Why another memory system

Most "AI memory" implementations are one of two things:

| Approach | Problem |
|---|---|
| Append to a context file | Grows without bound, eventually unusable |
| Vector store + top-k | Ignores importance and time; a throwaway remark from last year retrieves as strongly as a decision you made yesterday |

This plugin treats recall as a **ranking problem with decay**:

- A decision marked important stays reachable for months.
- A passing remark fades in weeks unless it keeps being used.
- Retrieval tracks *adoption* — a card that is fetched but never used does not gain weight.

---

## How it works

### Four layers

```
L0  raw conversation     conversations/*.jsonl    every turn, replayable
L1  fact cards           records/*.jsonl          extracted facts per window
L2  long-term memory     engrams.jsonl            durable cards + hypergraph
L3  persona & axioms     soul.md / host axioms    never decays
```

L0/L1 are *streams* — they age out. L2 holds the long-term line. L3 is permanent.

### The four forces

Every card is scored by four competing forces:

| Force | Meaning |
|---|---|
| **Relevance** | BM25 / vector / graph proximity to the current query |
| **Importance** | How much this matters long-term (corrections and decisions rank high) |
| **Recency** | Linear decay from the last time the card was recalled; lifespan grows with use |
| **Strength** | How often it has actually been used |

Recency is **not a fixed half-life** — it is a linear lifespan that grows with use:

| Case | Rule |
|---|---|
| Axiom (`is_axiom`) | always 1, never decays |
| Everything else | `lifespan = 30 days + hits × 1 day`; `recency = 1 − days since last recall / lifespan` |

The more a card is used, the longer it lives (the 1000th use adds the same +1 day as the first — no threshold, no cap), and it naturally reaches zero past its lifespan. **Importance no longer determines a half-life.**

The old exponential tiers (180 / 60 / 21 days) only apply when `linearDecay` is set back to `false` as a rollback; they are not the default.

### Retrieval pipeline

```
query
  -> BM25 over the card pool        (always on, zero dependencies)
  -> + vector similarity            (optional, any OpenAI-compatible embedding endpoint)
  -> + hypergraph propagation       (optional, spreads along episode/entity edges)
  -> four-force rerank
  -> budgeted injection into the turn
```

Every stage after BM25 can be turned off independently. **If the vector service dies, retrieval degrades to BM25 — it never fails closed.**

### Dispatch receipt state machine

A non-obvious feature that grew out of real use: when you hand a task to another agent, you need to know *what actually happened to it*, not just that it was sent.

`dispatch_send` -> `dispatch_scan` -> `dispatch_close` tracks a task through eight states:

```
pending -> confirmed -> in_progress
                          |-> busy_ignored
                          |-> delivery_lost
                          |-> orphaned
                          |-> dead_target
                          |-> undetermined
                                      -> closed
```

The non-negotiable rule: **`inactive` is a healthy idle state, never "dead."** Conflating the two produces false alarms, which are worse than no alarm.

---

## Install

### Prerequisites

- **Node.js >= 22.15**
- **DSH >= 0.1.7-rc.1** — this is a DSH plugin, not a standalone daemon. It needs host services (`ctx.tools`, `ctx.sessions`, `ctx.sessionPersistence`, and optionally `ctx.agentTeams`).

### Steps

```bash
git clone https://github.com/txjyt0599-cell/dsh-unified-memory.git dsh-unified-memory
cd dsh-unified-memory
npm install --omit=dev        # no runtime dependencies except the DSH peer
```

Add it to your DSH profile's plugin list, then restart DSH so the module is loaded. The package ships `cordis.patch.yml`; DSH reads it when the plugin is installed. If your profile lists plugins manually, add `dsh-unified-memory` to that list.

Card extraction (`extract` / `distill`) needs an LLM endpoint. Without one, the writing chain still captures raw turns, and extraction/distillation skip with a warning.

Verify it loads cleanly:

```bash
node scripts/smoke-apply.mjs
```

That runs `apply(ctx, config)` against a mock context. It covers registration and startup wiring; a mock cannot reproduce every host runtime, so treat it as a smoke gate rather than a guarantee.

---

## Configuration

All configuration is optional, and the plugin works without any of it. The full switch table lives in [docs/configuration.md](docs/configuration.md). **Out of the box the writing chain and the four-force gate are already on** — that is what makes a fresh install actually accumulate memories. Two things stay off by default because they are either destructive or optional: cold-archive (moving cards is irreversible) and flashback. See [Defaults](#defaults--what-works-out-of-the-box) for the full table.

### Continuity mode (optional)

Default `hotCardMode` is `topN` (legacy). Set `hotCardMode: "continuity"` to enable C1 (7-day semantic), C2 (24-hour session reps), C3 rounds and pulse with a closed token/char budget; falls back to `topN` if the budget cannot close. Full keys are in [docs/configuration.md](docs/configuration.md).

```yaml
config:
  hotCardMode: continuity
  c1WithinMs: 604800000
  c2WithinMs: 86400000
  c1Details: 2
  c2Limit: 9
  continuityMaxChars: 2200
```

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PM_DATA_ROOT` | `~/.dsh/unified-memory` | Card stores, indexes, logs |
| `DSH_HOME` | `~/.dsh` | DSH home (data root is derived from it) |
| `PM_DIARY_ROOT` | `<data root>/diary` | Where diary files are written |
| `PM_SESSIONS_ROOT` | `~/.dsh/sessions` | DSH session storage (read for event sourcing) |
| `PM_DIARY_PROMPTS` | *(unset)* | Path to a JSON file overriding diary prompts |

### Machine facts and scene roots — opt-in, empty by default

Both are **empty by default**: the plugin assumes nothing about your hardware or your
directory layout. Declare them only if you want that behaviour.

```yaml
config:
  # Facts you want the model to treat as ground truth for YOUR machine.
  # Rendered as a <host_axioms> block at the top of the static system section.
  # (Static text only — keep it short; it is re-sent every turn and costs tokens.)
  hostAxioms:
    - '主显卡 <model>，显存 <N> GB'
    - '本机 CPU <model>，<N> 核'

  # Directory prefixes used by scene isolation (path prefix match, no guessing).
  # Empty = no inference at all; every card stays visible.
  sceneRoots:
    project-a: ['/path/to/project-a']
    project-b: ['C:/work/project-b']
```

> v1.x shipped the author's own values here (a specific GPU model and a fixed set of
> project folders). **v2.0.0 removed them** — see [releases/v2.0.0.md](releases/v2.0.0.md).

### Models — the part that catches everyone

**Two separate model endpoints exist, and they control different things. If you skip this section, the plugin will appear to work but will never remember anything.**

| Config block | What it powers | If missing |
|---|---|---|
| `llm:` | **Card production** (extract / distill) | **No cards are ever created.** Search works, but the pool stays empty. |
| `embedding:` | Vector retrieval | Falls back to pure BM25. Still usable, weaker on paraphrase. |

Neither is fatal — the plugin degrades quietly rather than crashing. That is exactly why it is easy to misconfigure and not notice.

#### Where to put them

Add them under `config:` in your `cordis.patch.yml`:

```yaml
config:
  # ... the other keys ...

  # REQUIRED for memory to actually accumulate
  llm:
    enabled: true
    baseUrl: 'http://127.0.0.1:8080/v1'
    apiKey: 'not-needed-for-local'
    model: 'your-model-name'
    maxTokens: 4000
    temperature: 0.2
    timeoutMs: 60000

  # OPTIONAL — omit for BM25-only retrieval
  embedding:
    baseUrl: 'http://127.0.0.1:8080/v1'
    apiKey: 'not-needed-for-local'
    model: 'bge-m3'
    dimensions: 1024
```

Both are plain OpenAI-compatible endpoints, so any provider works — a local llama.cpp / Ollama server, or a hosted API.

`dimensions` must match your embedding model's real output size, or the vector index will be built wrong.

#### Alternative: inherit from your DSH profile

If your DSH profile already declares an `embedding:` block, leave the plugin's `embedding:` out and just point it at the profile:

```yaml
config:
  profilePath: '~/.dsh/profiles/web/cordis.patch.yml'
```

The key is read directly from that file — **it never passes through the agent context and is never written to logs.**

#### Quick check

After configuring, run the smoke test and look for the LLM line:

```bash
node scripts/smoke-apply.mjs
```

If `llm:` is unset, the plugin logs `ingest-llm-unavailable` and skips card production. Seeing that line means your key is not wired up.

### Diary prompts

The diary subsystem ships with **generic, role-agnostic prompts**. To use your own voice, point `PM_DIARY_PROMPTS` at a JSON file:

```json
{
  "master": "Write today's diary in first person...",
  "self": "Write a private note in first person..."
}
```

---

## Web console

The plugin ships an optional web console: once installed, a **Memory** entry appears in the DSH sidebar (also under **Settings → Memory**). It needs the DSH Web profile — in a headless host there is no `webServer`, so the console silently skips and the memory plugin keeps working.

| Page | What it does |
|---|---|
| **Overview** | Card count, index status (model / dimension / compatibility), endpoint readiness, telemetry share |
| **Pipeline** | Boolean switches and numeric sliders (hot config, effective on save) |
| **Model routes** | L1 chat · E1 embedding · E2 local fallback · R1 local rerank, editable one by one |
| **Telemetry** | Injection counts per tier, latency, degrade reasons |

Each route can be edited in place — **Base URL, model, dimensions, timeout, enabled** — and "Test connection" performs a real `/embeddings` or `/chat/completions` call (vector routes also check dimension compatibility with the existing index).

**API keys are write-only**: a key typed in the console is written to `$PM_DATA_ROOT/ingest/model-endpoints.json` (a local plaintext file — keep it private). The password input masks by default (with a show/hide toggle), is never echoed back or returned by the status API, and the browser bundle never embeds keys. Leaving the field empty keeps the existing key; saving a key-only change inherits missing `baseUrl` / `model` / dimensions from your DSH profile. "Restore inheritance" removes a route's console override.

Endpoint and key changes are staged and marked as pending restart — **restart DSH for them to take effect**.

Address and parameter changes are marked **restart pending** and never switch the live route mid-run.

## Tools it registers

| Tool | What it does |
|---|---|
| `memory_search` | Search long-term memory |
| `memory_get` | Fetch one card in full |
| `memory_refute` | Mark a memory as wrong and record the correction |
| `diary_write` | Write a diary entry |
| `diary_read` | Read recent entries |
| `diary_config` | Inspect or change diary switches |
| `dispatch_send` | Dispatch a task and start tracking it |
| `dispatch_scan` | Reconcile tracked tasks against reality |
| `dispatch_close` | Close out a task with a verdict |
| `hotreload_probe` | Read-only self-inspection (loader / fiber / entry) |
| `hotreload_dryrun` | Report what a reload *would* do, without doing it |
| `hotreload_apply` | **Deliberately always refuses** — see below |

> **Why `hotreload_apply` refuses:** in-process self-reload was investigated and found to be **not safely achievable** without an external reloader. A disposed fiber leaves no live context to re-apply into, and the rescue path shares the same failure as the operation it guards. The refusal *is* the feature. Post-mortem is in `lib/dispatch/hotreload-exec.js`.

### Compacted recall

- `memory_search({ scope: "compacted_current_session" })` searches only history covered by committed compactions in the current session; use `query:"*"` to browse or `query:"keywords"` to search.
- If only raw L0 rounds remain after compaction, the plugin falls back to uncovered message IDs. `memory_get` can read `l0round:` cards directly without recording a hit.
- The automatic `<compacted-session-recall>` block is emitted at most once per compactionId; failed turns release the slot, and restarts rebuild state from the append-only event stream.

---

## Data layout

```
$PM_DATA_ROOT/
├── ingest/
│   ├── conversations/      L0 raw turns
│   ├── records/            L1 extracted facts
│   ├── engrams.jsonl       L2 durable cards
│   └── ongoing-thread.json hand-off snapshot between sessions
├── hypergraph/             episode / entity index shards
├── embeddings/             vector index
├── dispatch/               dispatch ledger (write-ahead, crash-recoverable)
├── logs/                   diagnostics (rotated, size-capped)
└── diary/                  diary state and index
```

**Everything is plain files.** Read them, back them up with `cp -r`, move them to another machine, or delete them and start over. There is no database to migrate.

---

## Testing

```bash
npm run check                    # four cheap gates — ~20s, run this constantly
npm run check:as-stranger        # pretend to be someone else — ~40s
npm run check:release            # everything, including every discovered suite as a stranger — ~2min
npm run check:package            # inspect the real tarball: required files in, internal records out — ~5s
node tests/selftest-dispatch-machine.mjs   # run one suite
```

Each gate answers a different question, and each exists because the others missed something real:

| Gate | Question | Fails when |
|---|---|---|
| `scripts/smoke-apply.mjs` | Does `apply()` survive a mock context? | Startup wiring throws before the plugin can register |
| `scripts/check-tracked-imports.mjs` | Is everything `lib/` imports actually **committed**? | A source directory was silently dropped by `.gitignore` — every local test passes, every fresh clone dies |
| `scripts/check-syntax.mjs` | Does every committed JS file even **parse**? | A file that nothing imports was left broken; it never loads, so nothing else notices |
| `scripts/check-hardcodes.mjs` | Does any shipped path point at *my* machine? | A `C:/Users/…` or an unexpanded `~/…` reaches your box — Node does not expand `~`, so it becomes a **relative** path and quietly creates a directory literally named `~` |

**The `selftest*.mjs` suites under `tests/`** cover wiring, retrieval, rendering, cross-source merging, cache contracts, dispatch state transitions, diary behavior, and out-of-the-box defaults. Suites that need an existing card store, tdai conversations, a persona file or scene blocks **skip with a printed reason** on a fresh install — a missing input is not a failing check, and it must not look like one. They were re-run against a full read-only copy of a real store (2 069 cards, 52/52 cross-source, 70/70 p4, 430/430 ingest) to confirm the skip is not hiding a break.

### The gate that matters most: `check-as-stranger`

Every check above runs on **your** machine, with **your** home directory and **your** accumulated data. Passing them proves nothing about a fresh clone — and that gap is exactly where three bugs lived: a `~/…` in the shipped config that created a directory named `~`, a hardcoded `C:/Users/…` in the session-archive reader, and a smoke test that measured "does a bad path crash?" instead of "does the plugin load?".

`check-as-stranger` closes it. It copies the repo, points `USERPROFILE` / `HOME` at an **empty directory**, points `PM_DATA_ROOT` at **empty data**, and then:

1. runs all four gates as that stranger;
2. loads your shipped `cordis.patch.yml` verbatim and calls `apply()` for real;
3. asserts no directory named `~` appeared, that data landed under `PM_DATA_ROOT`, and that no dev-machine path survives in `lib/` or `scripts/`;
4. with `--full`, runs every discovered suite as that stranger.

It refuses to grade what it could not run: if `apply()` throws, the "no `~` directory" check reports **skipped**, not passed — because a crashed `apply()` builds no directories, and a green tick there would be a lie.

**One rule that applies to every path in this repo:** never write `~/…`. Node does not expand it. Use the `lib/paths.js` helpers (`dataPath()`, `dshHome()`, `sessionsRoot()`) or an absolute path — `check-hardcodes` enforces the rest.

Design rule followed throughout: **every check has a negative test that actually fails when the invariant breaks.** A check that cannot fail is not a check.

---

## Security model

```bash
node scripts/security-audit.mjs    # secrets, personal paths, private content, credentials
node scripts/data-leak-audit.mjs   # real card IDs, session IDs, timestamps
```

**What this plugin does NOT do:**

- No telemetry. No phone-home.
- Memory data stays on this machine by default, under `$PM_DATA_ROOT`.
- If you configure remote LLM, embedding, or rerank endpoints, the inputs required for those calls are sent to the endpoints you configure.
- Keys entered in the web console are stored in `$PM_DATA_ROOT/ingest/model-endpoints.json` on this machine. They are never returned by the status API and never written to logs; keys can also come from your DSH profile.

**What you must do:**

- Keep `$PM_DATA_ROOT` out of version control. The bundled `.gitignore` excludes it.
- Treat the data directory as private — it contains conversations in plain text.
- Treat `$PM_DATA_ROOT/ingest/model-endpoints.json` as a secret — it may contain API keys.

---

## Defaults — what works out of the box

On first start the plugin writes a config template to `$PM_DATA_ROOT/ingest/config.json` and everything below is already on:

| Switch | Default | Notes |
|---|---|---|
| `enabled` / `capture` / `extract` / `distill` | **on** | Writing chain active from the start |
| `fourForcesEnabled` | **on** | Enable the multiplicative gate + linear decay (lifespan grows with use) |
| `flashbackEnabled` | off | Optional side channel, off by default |
| `coldArchiveEnabled` / `coldArchiveAutoApply` | **off** | Moving cards is a physical, hard-to-undo action — deliberately not automatic |

Edit the generated file to change any of these; **changes take effect immediately, no restart needed.**

To turn the four-force gate back off (the old behaviour), set `fourForcesEnabled: false` — it is a one-field rollback, no code change required.

---

## Known limitations

Stated explicitly, because a memory system that overstates itself is worse than none:

| Limitation | Detail |
|---|---|
| **Depends on DSH** | Not a standalone service. Needs host services for sessions, tools, persistence. |
| **Hot reload impossible** | In-process self-reload leaves no live context. Requires a full DSH restart. |
| **Console needs the Web profile** | The web console depends on the DSH `webServer`; headless hosts skip it — configure via files instead. |
| **Vector search optional** | Without an endpoint it is BM25 only — strong on exact terms, weaker on paraphrase. |
| **Card extraction needs an LLM** | `capture` and the hand-off snapshot work without one; `extract`/`distill` need an LLM channel. |
| **Hand-off is last-turn only** | `ongoing-thread.json` holds one snapshot, overwritten each turn. A continuity aid, not a transcript. |
| **Scene isolation is opt-in** | Off by default; unlabeled cards are always visible. |
| **Single writer assumed** | Two processes writing the same data root will conflict. |
| **No cross-machine sync** | Bring your own (this is a folder — rsync works fine). |

---

## Release notes

| Version | Date | Highlights |
|---|---|---|
| [v2.3.0](releases/v2.3.0.md) | 2026-12-25 | Dispatch loop/quota guards, JEV-primary reranking, key-only console saves, optional `work_notify` tool |
| [v2.2.0](releases/v2.2.0.md) | 2026-11-26 | Compacted recall: L0 fallback, `compacted_current_session` scope, one-shot `<compacted-session-recall>` blocks |
| [v2.1.10](releases/v2.1.10.md) | 2026-11-19 | Diary assemble/readEntry fixes, lock owner guard, cross-process nudge tests |
| [v2.1.9](releases/v2.1.9.md) | 2026-11-19 | Production/release parity: nudge lock, endpoint encoding, section probe rotation |
| [v2.1.8](releases/v2.1.8.md) | 2026-11-19 | Continuity runtime completion: working-memory preview, retriever filters, integration tests |
| [v2.1.7](releases/v2.1.7.md) | 2026-11-19 | Optional continuity mode, injection fingerprints, per-session nudge dedupe |
| [v2.1.6](releases/v2.1.6.md) | 2026-11-16 | Repository cleanup: public docs, `tests/` layout, release gates |
| [v2.1.5](releases/v2.1.5.md) | 2026-11-16 | Optional detail-tier policy (`recency` default / `relevance` / `hybrid`) |
| [v2.1.4](releases/v2.1.4.md) | 2026-11-10 | Root-container scrolling so the main console page can scroll |
| [v2.1.3](releases/v2.1.3.md) | 2026-11-10 | Clarify endpoint "timeout" label as an upper bound |
| [v2.1.2](releases/v2.1.2.md) | 2026-11-10 | Fix model-routes page not scrolling; bottom settings were clipped |
| [v2.1.1](releases/v2.1.1.md) | 2026-11-10 | Fix "restart pending" never clearing (missing `applyEndpointOverrides` wiring) |
| [v2.1.0](releases/v2.1.0.md) | 2026-11-09 | Built-in web console: overview, pipeline, editable model routes, write-only API keys |
| [v2.0.3](releases/v2.0.3.md) | 2026-11-09 | Read-side title fallback; diary root dirty-env fallback |
| [v2.0.2](releases/v2.0.2.md) | 2026-11-07 | `memory_search` pagination gap fix |
| [v2.0.1](releases/v2.0.1.md) | 2026-11-07 | Hot-buffer ordering + cross-session pulse dedupe |
| [v2.0.0](releases/v2.0.0.md) | 2026-11-07 | De-personalised runtime; enumerate tier; k only raises; paged retrieval (30/20/10); `memory_search` pagination |
| v1.1.1 | 2026-11-03 | Patch release |
| v1.1.0 | 2026-11-01 | Verbatim anchors + two-stage source elevator |

## License

**PolyForm Noncommercial 1.0.0** — free for personal, research, educational, and other noncommercial use. **Commercial use is not permitted** without a separate commercial license from the author.

See [LICENSE](LICENSE) for the full text.

> Note: because of the noncommercial restriction, this project is **source-available**, not OSI-approved open source.
