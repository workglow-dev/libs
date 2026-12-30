# CLAUDE.md

Guidance for Claude Code (claude.ai/code) working in this repository.

## Commands

Use **Node.js 24+**. The SQLite backend is the built-in `node:sqlite`, stable only from
Node 24 (experimental and flag-gated before that) — Vitest or `npx` under an older Node
produces misleading SQLite failures.

**TypeScript 7.** `tsc` is the native (Go) compiler, so `build-types` calls it directly and
there is no separate `tsgo` binary or `@typescript/native-preview` dependency any more.

```sh
bun run build              # Full build (packages + integrations + examples, via Turbo)
bun run build:packages     # Packages only
bun run build:types        # Type declarations only
bun run watch              # Turbo watch mode
bun run dev                # Turbo dev mode

bun run test               # bun test + vitest
bun run test:bun           # Bun native tests only
bun run test:vitest        # Vitest tests only
bun test <testfilename>    # One test file

bun run lint               # oxlint (+ tsgolint type-aware) across the repo; CI runs this
bun run format             # oxlint --fix + oxfmt write
bun run format-check       # oxfmt --check
bun run clean              # Remove dist, node_modules, .turbo, tsbuildinfo
```

**Run the narrowest test slice you can** — the full suite is very slow. Prefer
`bun scripts/test.ts <section> vitest` (see [Testing](#testing)).

## Linting

`oxlint` replaces ESLint; `oxlint-tsgolint` supplies the type-aware rules. One
`.oxlintrc.json` at the root covers every workspace -- oxlint walks up to find
it, so `bunx oxlint` works from any package directory. There are no per-package
`lint` scripts and no turbo `lint` task: the whole tree lints in under a second,
which is less than the fan-out cost.

`bun run lint` builds types first (`build:types`, turbo-cached) because
`--type-aware` resolves cross-package imports through `dist/*.d.ts`. Without
them every such import types as `any` and the type-aware rules quietly find
nothing instead of failing.

Two things ESLint checked that oxlint cannot: `eslint-plugin-regexp` (60 rules,
`no-super-linear-backtracking` among them -- the ReDoS guard) and
`react/no-deprecated`. Most type-aware rules are staged off with the finding
counts recorded beside them in the config; each is a cleanup of its own, not
part of the linter swap.

Disable comments still work spelled either way -- `eslint-disable-next-line` and
the ESLint plugin names (`@typescript-eslint/no-namespace`,
`react-hooks/exhaustive-deps`) both resolve -- so existing ones were left alone.

## Monorepo structure

Bun workspaces + Turborepo. Packages live in `packages/`, providers in `providers/`,
examples in `examples/`. Build order comes from Turbo's dependency graph (`turbo.json`).

```
util, sqlite            (foundation)
  → storage             (KV, Tabular, Queue, Vector abstractions)
  → job-queue           (scheduling, rate-limiting)
  → task-graph          (core DAG pipeline engine)
  → dataset, tasks      (KnowledgeBase, documents, chunks; utility tasks)
  → ai                  (AI task base classes, model registry, provider helpers)
     web-search         (WebSearchTask + provider registry; depends on tasks, NOT on ai)
  → providers/*         (anthropic, openai, gemini, ollama, ...)
  → test                (integration tests), workglow (meta-package), debug (DevTools formatters)
```

### Specs and plans live in the PRD repo

Cross-repo design specs and implementation plans belong in the sibling `prd` repo
(`prd/docs/superpowers/specs/` and `.../plans/`), which also carries skills to use.

**Never reference a plan, spec, PRD, or security-scan finding from a source comment**
("per plan …", "implements spec …", "see Task N in …", "C-1", "HIGH-2"). Those artifacts
change independently; comments must explain the code in front of them.

### Per-package build

Each package builds two runtime targets via `bun build --target=X`:
`src/browser.ts` → `dist/browser.js`, `src/node.ts` → `dist/node.js`, with `src/common.ts`
re-exported by both. Types via `tsc` (composite + incremental). Conditional `exports` in
`package.json` resolve per runtime.

**No `"bun"` export condition** — without one, Bun resolves `"import"` and loads the node
build. Adding one means a `src/bun.ts`, a `--target=bun` build and the export condition: a
third bundle and a third `.d.ts` to keep in sync for no behavior change. **Nothing in the
monorepo qualifies today.** `@workglow/util`'s `"."` and `"./worker"` were the last two,
for a `Worker.bun.ts` that was byte-identical to `Worker.browser.ts`; Bun implements
`node:worker_threads` over the same primitive as its web `Worker`, so a thread spawned
either way is reachable through `parentPort` and one `Worker.node.ts` serves Node and Bun
both. `@workglow/sqlite` `"./storage"` had gone the same way earlier, onto the shared
`node:sqlite` driver. The browser keeps its own build for the one reason Bun never had: a
static `node:worker_threads` import cannot be bundled for it. The empty set is pinned by
`packages/test/src/test/util/BunExportConditions.test.ts`, which fails until the fixture
and this paragraph are updated together.

Exceptions: `providers/*` ship `./ai` and `./ai-runtime` instead of browser/node. A vendor
may add further subpaths for surfaces outside the AI task framework: `@workglow/anthropic`,
`@workglow/openai`, `@workglow/openrouter` and `@workglow/google-gemini` also ship
`./web-search`, which implements `@workglow/web-search`'s provider interface and is loaded by
neither AI entry. `@workglow/util` has extra named exports — `/schema`, `/graph`, `/worker`,
`/media`, `/compress`.

## Code style

### TypeScript (from `.cursor/rules/`)

- **No default exports** — named exports only (except framework-required)
- **No enums** — `as const` objects, derive types with `keyof typeof`
- **`interface extends`** over `&` intersection (performance)
- **`readonly`** by default; omit only when genuinely mutable
- **`T | undefined`** over `T?` — force callers to be explicit
- **Discriminated unions** over bags of optionals
- **Explicit return types** on top-level module functions (except JSX components)
- **`import type`** for type-only imports; top-level `import type { T }`, not inline `{ type T }`
- **Never import from** `index`, `node`, `bun`, `browser`, `common` — import the specific module
- **`any` in generics is OK** when TS can't match runtime logic to types; elsewhere prefer `unknown`
- **`I` prefix** for public interfaces (`ITask`, `IKvStorage`, `IWorkflow`)
- **Concise JSDoc** only when behavior isn't self-evident; use `@link`; none for obvious code

### Formatting (`.oxfmtrc.json`)

Spaces, double quotes, semicolons, trailing commas (es5), 100 char width. Format with `oxfmt`
(`bun run format` / `bun run format-check`).

Imports are organized by the editor's TypeScript Organize Imports action on save
(`source.organizeImports`). Barrel and entry modules whose import order is load-bearing
(they register into `TaskRegistry` and the provider registries as a module side effect)
carry `// organize-imports-ignore`. The editor does not honor that marker; do not run
Organize Imports on those files.

### License header

Every source file starts with:

```ts
/**
 * @license
 * Copyright <YEAR> Steven Roussey <sroussey@gmail.com>
 * SPDX-License-Identifier: Apache-2.0
 */
```

`<YEAR>` is the year the file was **created**. Never bump it on an edit.

## Key packages

### `@workglow/task-graph` — core engine

See `packages/task-graph/README.md` and `src/EXECUTION_MODEL.md`.

**Task** — base class for pipeline nodes; implement `execute()` and optionally
`executePreview()`. Required statics: `type`, `category`, `title`, `description`,
`cacheable`, `inputSchema()`, `outputSchema()` (declared `as const satisfies DataPortSchema`).

**TaskGraph** — low-level DAG (`addTask`, `addDataflow`, `run`, `runPreview`).
**Workflow** — builder (`addTask`, `pipe`, `parallel`, `run`).
**Control flow** — `GraphAsTask`, `IteratorTask`, `MapTask`, `ReduceTask`, `WhileTask`,
`ConditionalTask`.

- `run()` → `execute()` — full run, cached, ends COMPLETED
- `runPreview()` → `executePreview()` — UI previews only, stays PENDING, must be fast
- Lifecycle: `PENDING → PROCESSING → COMPLETED | FAILED | ABORTED`

`taskGraphJsonShapeError` / `validateTaskGraphJsonShape` (`TaskGraphJsonShape.ts`) check a
`TaskGraphJson` structurally before `createGraphFromGraphJSON` touches it.

Schemas are JSON Schema. `format` annotations drive runtime type resolution
(`"model"`, `"model:EmbeddingTask"`, `"storage:tabular"`, `"knowledge-base"`);
`x-ui-manual: true` marks user-added ports. Register classes with `TaskRegistry.registerTask`.

### `@workglow/storage`

`IKvStorage`, `ITabularStorage`, `IQueueStorage`, `IVectorStorage` over InMemory, SQLite,
PostgreSQL, DuckDB, Supabase, IndexedDB, FsFolder. Storages emit `put`/`get`/`delete`/`deleteAll`.
`x-auto-generated: true` gives integers auto-increment and strings a UUID.

Tabular criteria are a bare value (equality), `{ value, operator }` with `= != < <= > >=`, the
list shapes `in` / `not-in`, and `like` (case-sensitive SQL LIKE, `\` escape; build "contains"
with `escapeLikePattern`). Every backend routes a criterion through `normalizeCriterion` and
switches on its `kind`, so a new shape surfaces as a type error rather than as a literal value;
SQLite renders `like` as a translated `GLOB`, because its own `LIKE` folds ASCII case.

### `@workglow/knowledge-base`

`KnowledgeBase` owns document storage (tabular) and chunk storage (vector).
`createKnowledgeBase({ name, vectorDimensions })`; `registerKnowledgeBase` / `getKnowledgeBase`
/ `getGlobalKnowledgeBases` form a global registry that RAG tasks resolve string IDs against
at runtime. `TypeKnowledgeBase()` is the schema helper (format `"knowledge-base"`).

`Document` wraps a `DocumentRootNode` tree plus metadata; `ChunkRecord` is a flat chunk with
tree linkage (`nodePath`, `depth`); `ChunkVectorStorageSchema` / `ChunkVectorPrimaryKey` are
the vector storage schema. Key methods: `upsertDocument`, `upsertChunk`, `similaritySearch`
(or `search` with an installed `onSearch` callback), `clearChunks`, `getAllChunks`,
`putBulk`, `deleteDocument` (cascades to chunks).

### `@workglow/ai`

`AiTask`, `StreamingAiTask`, `AiVisionTask` extend `Task`; execution is delegated to an
`IAiExecutionStrategy` resolved per-model from `AiProviderRegistry`. Model system:
`ModelRepository`, `ModelRegistry`, `AiProviderRegistry`.

RAG tasks: `ChunkVectorUpsertTask` (`knowledgeBase` + `chunks` + `vector`, optional
`doc_title`), `ChunkRetrievalTask` (`knowledgeBase` + `query` + `model`, with
`method: "similarity" | "hybrid"`), `HierarchyJoinTask`, `RerankerTask`,
`QueryExpanderTask`, `TextChunkerTask`, `HierarchicalChunkerTask`.

`AgentTask` is the turn loop: one `ToolCallingTask` per round, then the tools the model asked
for, then their results back to it, until the model answers or `maxRounds` runs out.
`messages` goes in and comes back out, so the host owns the conversation. **Every `tool_use`
is answered** — an unknown tool, arguments failing the tool's schema, a throw, a person
declining — because dropping the call orphans it and the provider rejects the next round. A
tool is backed by a registered task (looked up by `taskType`, else `name`) or by a
`ToolDefinition.execute` function, which is handed a `ToolExecuteContext` — the tool-use id
its answer belongs to, and the run's signal — and may throw a `ToolCallError` to report a
failure in its own words rather than wrapped. The turn also emits a `snapshot` of `messages`
after every message it records, so a host can mirror the conversation while the turn is still
running; a `snapshot` rather than an object-delta because an array delta is folded as an upsert
list and successive whole-list snapshots would append into a transcript several times its
length. **A tool card reads `tool-call` events, not those snapshots** — one per call per state
(`pending` → `running` → `completed | failed`), so a card has its whole life on the wire
instead of being reconstructed by diffing transcripts, which reports outcomes only as one
batch after the last call and never says which call is running. Every call passes all three
states, the ones nothing executes for included (unknown tool, rejected arguments, refused
approval), so a host draws one lifecycle rather than one per way a call can end. A tool reaching beyond `INFERENCE_ENTITLEMENTS` is put to
`IHumanConnector` as a `confirm` first: `requiresApproval` overrides that per tool,
`approval: "never"` turns it off for a headless run, and with no connector registered such a
call is refused rather than run.

**A turn that must end in a typed answer** passes `outputSchema`: the loop adds a
`submit_answer` tool (`AGENT_SUBMIT_TOOL_NAME`) taking that schema, ends with
`stopReason: "submitted"` and the answer on `object` when a call passes it, and answers a
failing one as a correction to make, so the model resubmits instead of the host failing the
turn. A model that replies in text is reminded twice, then the turn ends `"answered"` with no
`object`; no reminder is sent on the last round or once the time is gone, since nothing could
answer it, so the returned `messages` never end in one. An unset object port reaches the task as `{}`, and an empty schema counts as none.
`checkSubmission` is where a host enforces what a schema cannot say — a section left empty
that the document plainly has, two figures that must agree: given an answer that passed the
schema and the turn so far, a returned reason goes back to the model as the submit call's
error. It is turned away at most twice, then accepted, so a check can never hold a turn; the
reasons are on `submissionRejections`.
The rest are controls a batch host needs: `toolConcurrency` (opt-in; a round holding a call
put to a person still runs one at a time, and results return in the order asked),
`maxRoundRetries` (default 2, for a `RetryableJobError`, waiting as the provider's
retry-after says within 1–60 s), `roundTimeoutMs` (a provider can accept a request and never answer;
past it the round is abandoned as a retryable failure, so the retries cover it; a round's text and
reasoning are forwarded live, and an attempt that fails takes back exactly what it forwarded with a
`text-retract` per port, so the folded ports read as if it never ran and earlier rounds are untouched;
reasoning goes out on the turn's own `reasoning` port, a
blank line between rounds, and is absent from the output when no round returned any), and
budgets — `maxInputTokens`, `maxCostUsd` (refused without a price card,
since a budget it cannot measure never stops anything), `maxDurationMs` — each ending the turn
`"budget"`, never between a `tool_use` and its result. **Both token and cost budgets fail closed
on a round they cannot measure**: a round reporting no prompt count (no usage, or output only)
ends a `maxInputTokens` turn `"budget"` after it, and a round that cannot be priced (no usage, or
an `estimated` one) ends a `maxCostUsd` turn the same way — counting it as 0 would let a capped
turn run to `maxRounds` for free. An estimated usage does count against `maxInputTokens`, which
is why runtimes that report nothing (Cactus, Chrome AI) emit one on `finish`. That rule stops a
turn that would **go on**; it never relabels one that ended. A round in which the model answered
without a tool ends `"answered"`, measured or not and over the cap or not, because the answer is
complete and a host reading `"budget"` as "truncated" would discard it. `"budget"` on that path
means only that an `outputSchema` turn still owed its submission and the measured spend had
reached a cap, so it could not be reminded; after a round it merely could not measure it is still
reminded (twice at most), while the optional review is skipped.
Every round leaves an `AgentStep` on `steps` (timings, attempts, each tool's outcome and
size, usage, cost) and rides on the `snapshot` beside `messages`; `costUsd` totals them when
every round could be priced.
A tool with an `execute` function is handed the turn's `deadline` on its `ToolExecuteContext`
(undefined without `maxDurationMs`; a task-backed tool never receives it): the loop stops only
between rounds, so a tool that can bound its own work caps it there. A retry wait that would pass
the deadline ends the turn `"budget"` instead of sleeping. `announceTimeLeft` appends the time
left to the text of each round's last tool result, and the notice stays in the returned
`messages` — the model cannot budget time it is never told about, and a long command started in
the last minutes is how a turn runs past its budget.
`reviewPrompt` is sent once per turn, the first time the model replies without a tool call, so it
checks its answer against what it was asked before the turn ends; the model may go back to its
tools. A chat host that passes it on every turn gets a review each turn. It is skipped with
`outputSchema` (that is `checkSubmission`'s job) and when no round, budget or time is left. The
turn's `text` then carries both replies.

**A provider can be handed its own turn back.** A run-fn that can replay its own output emits it
once per round on `ToolCallingTask`'s `nativeTurn` port (`{ provider, payload }`), and `AgentTask`
keeps it on the assistant message's `reasoning` block (`provider`, `payload`). That provider's
converter then replays the payload verbatim instead of rebuilding the turn — the OpenAI Responses
items with their encrypted reasoning, Anthropic's content blocks with their signed thinking — and
only while the turn's call ids still match it (by count and order: each call's id, name and arguments, and for Anthropic the turn's text too), so
a host that changed or dropped a call id gets the rebuilt turn. The `provider` is `openai:<model>`
or `anthropic:<model>` (the provider name and its API model name), because encrypted reasoning and
signed thinking are readable only by the model that wrote them, so a turn is replayed only to that
model and rebuilt after a model switch. A reasoning model handed nothing back starts its thinking
over every round, spending output tokens re-deriving it. The payload stays on the message, so a
turn that is not truly replayable must not be emitted at all: OpenAI emits one only when encrypted
reasoning was requested (`include: ["reasoning.encrypted_content"]`, sent only for a reasoning
model, that is when reasoning effort is not `none`) and every reasoning item came back with it,
since a reasoning item replayed without it is looked up by id and fails where nothing is stored.
Anthropic emits none when it cannot capture the turn verbatim — a block or delta type it does not
reproduce, a thinking block without its signature, or an empty text block dropped ahead of a
thinking block. Anthropic binds a thinking block's signature to the conversation before it, so
the replay must be append-only; a request it rejects as edited is retried once with every thinking
block stripped. History trimming measures a message without its payload.
`provider_config.replay_reasoning: false` turns the OpenAI replay off; Anthropic has no such
switch. DeepSeek's `replay_reasoning` is a different mechanism: it controls replaying the
`reasoning_content` text, not a native turn.

**The loop and the model call can live in different places.** A host whose tools are closures
(they draw on a screen, ask a person, read state only that process holds) but whose model is
reachable only through a backend binds `AGENT_ROUND_RUNNER` on the run's registry: every round is
then handed to it as a `ToolCallingTaskInput` and answered as a `ToolCallingTaskOutput`, while the
loop and every tool stay in-process. The runner streams back through its `AgentRoundContext`:
text, reasoning, and `onTextRetract` for text its own call withdrew, which the turn caps at what
that attempt forwarded. A serialized graph cannot carry the closures, so without it a
host chooses between tools that work and a model it can reach. A registry binding, not an input,
for the same reason as `AGENT_APPROVAL_OPT_OUT`: where a turn's model calls go is the host's call.

Conversation helpers for a host keeping its own message list, none of which run inside a
task: `normalizeHistoryForModel` / `trimHistoryForModel` (`ChatHistory.ts`), and
`collectToolUseIds` / `uniquifyToolCallIds` / `repairDuplicateToolCallIds` (`ToolCallIds.ts`).

`AgentTask.ts` keeps only the loop's orchestration; each concern it drives is its own module,
unit-tested in `packages/ai/src/task/__tests__/`: `AgentTurnBudget` (tokens, cost, deadline —
`exhausted()` answers the answer path, `mustStopLoop()` the loop, so changing what an answered
turn reports cannot move where the loop stops), `AgentRoundAttempt` (one round's retries,
timeout, and the live deltas a failed attempt takes back), `AgentTurnPolicy` (submit tool, reminders, review, time-left notice)
and `AgentToolRound` (dispatching a round's calls and building their results).

`validateModelAuthoredSchema` (`ModelAuthoredSchema.ts`) bounds a JSON Schema a model wrote
before a host renders a form from it, beside `sanitizeToolArgs`, which bounds the arguments.

**Cache checkpoints** — `CacheCheckpointTask` (requires `["cache.checkpoint"]`) warms a
prompt prefix and emits a `checkpoint` handle (`format: "cache-checkpoint"`) that
`ToolCallingTask` / `TextGenerationTask` / `AiChatTask` accept to send only the tail;
the first two can `emitCheckpoint` to chain a new one. An emitted checkpoint supersedes
its parent unless `keepParentCheckpoint`; all are run-scoped and disposed with the run's
`ResourceScope`. Providers map them to their own primitive (Anthropic `cache_control`,
OpenAI prefix replay, Gemini server-side `CachedContent`, local providers KV sessions).
Run-fns receive an `AiSessionContext` (`sessionId`, `emitCheckpointId`, `prefix`,
`ownedSession`) rather than a scalar session id; inject a shared `resourceScope` in the run
config to share checkpoints across separate runs. Details on the per-provider degradation
paths (including OpenAI's derived `prompt_cache_key`) live with those types.

### `@workglow/web-search`

`WebSearchTask` plus a provider registry. One normalized shape serves both plain search APIs
and model-grounded search: `results` is always present (for a grounded provider these are its
citations), and `answer` only from providers that synthesize one.

**Server-side only.** Every commercial search API authenticates with a request header, which
forces a CORS preflight none of them answer, and a browser-executed search would expose the
key to any visitor. The browser entry registers the **task** (so a builder UI can render and
validate the node) and **no providers**; running it there throws from the registry.

Providers declare a `WebSearchCapabilities` record and the task enforces it. `domainFilter` is
three-valued — `"native"`, `"query-operator"` (the task rewrites the query with `site:`), or
`false`. `excludeDomainFilter` defaults to `domainFilter` and exists because OpenAI's
`web_search` takes `filters.allowed_domains` with no blocked equivalent; `exclusiveDomainDirections`
exists because Anthropic's takes one list or the other, never both. Over-declaring is the
failure the whole record prevents: `"auto"` would route an option to a provider that cannot
honor it and the adapter would throw after selection rather than before.

Date filtering is **never emulated** — post-filtering by `publishedDate` breaks `maxResults`
and drops every result whose date the provider omitted, so `dateFilter: false` means such a
request is refused rather than approximated. The other half of that rule is that a provider
declaring `dateFilter: true` has to send something for every range this task accepts: both
Brave's `freshness` and Gemini's `timeRangeFilter` take a closed interval, so a half-open
range is filled at the open end. Dropping it reports a bound as honored on a search that ran
unfiltered, which is worse than refusing the request.

A domain entry naming no domain is refused for the same reason, and for **every** provider
rather than only the ones translating to `site:`. An entry cannot be empty or carry
whitespace, parentheses or quotes — a host cannot contain them, so such a value is not a
malformed domain but a value the caller did not mean (most often a list pasted into one
entry), and there is no portable `site:` quoting to rescue it with anyway. Dropping it
silently is the same trade the date rule refuses, one step worse: the `site:` translation
emits no clause for an empty list and the task clears the list afterwards, so one bad entry
in a single-entry list removes the restriction from both paths and the search runs across the
whole web, succeeds, and reports nothing. Validating for every provider is what keeps the
same entry from being refused on one route and forwarded verbatim to a vendor API on another.
`queryOperators` keeps filtering as a backstop, so no future call site can splice a value
that restructures a query.

`provider` is a required input with no default, mirroring `response_type` on `FetchUrlTask` —
which provider serves a request decides its cost, rate limit and quality. `"auto"` opts into
capability routing; the provider that ran is always reported on the `provider` output port. A
**pinned** provider that cannot honor an option throws rather than rerouting.

**A credential is named for a provider, never for the request.** `credential_keys` maps
provider name → credential-store key, and the key sent is the one named for the provider that
runs, so a key issued for one vendor cannot reach another; routing prefers a provider a key is
named for, since naming one states which vendors the caller holds a key for. The single
`credential_key` port stays for a pinned provider, where the vendor is unambiguous, and is
refused with `"auto"` — routing picks the vendor at run time, so an unnamed key would go
wherever it landed. `scanGraphForCredentials` reads the map through its `additionalProperties`
value schema, which is what still unlocks the store for the run.

Seven providers ship: `brave`, `tavily`, `searxng` here; `anthropic`, `openai`, `openrouter`,
`gemini` as a `./web-search` subpath on their vendor package, registered explicitly
(`registerAnthropicWebSearchProvider()` and friends) rather than on import. **No provider
auto-registers, the three built-ins included**: `node.ts` registers the task class and
nothing else, and the host states which providers exist by calling
`registerBuiltInWebSearchProviders()` or `registerWebSearchProvider()`. Registering on
import would put Brave in front of `"auto"` routing in an app that only imported
`@workglow/anthropic/web-search`, and stand a SearXNG instance up from an environment
variable nobody read. The `workglow` meta-package re-exports it, and the CLI's
`registerCliTasks` registers `WebSearchTask` and **no provider**: a saved graph naming it
opens, `task list` shows it, and running it fails with the registry's instruction to register
one. The CLI never picks a search vendor for the operator; a downstream CLI built on
`runWorkglowCli()` registers the providers it wants in its `registerTasks` hook.

HTTP adapters (Brave, Tavily, SearXNG) execute by **owning a `FetchUrlTask`**, inheriting
credential resolution via `credential_key`, SafeFetch's redirect/SSRF checks, retry/backoff
and per-attempt timeouts — but not the response cache: the owned fetch runs `cacheable: false`,
since a search answers what the web says now. They do **not** inherit the queue's rate limiter:
`FetchUrlTask` refuses `credential_key` on the queued path (a queued payload is persisted,
secret included), so every keyed provider runs inline, and bounding a `MapTask` fan-out against
a metered quota is the caller's job. The grounded adapters live in their vendor packages and
use the vendor SDK, which is what keeps this package free of any dependency on `@workglow/ai`.
Each hands `context.signal` to the SDK call, not just to a `throwIfAborted()` before it —
otherwise an aborted run leaves a grounded turn in flight and pays for it.

Two Anthropic-specific traps the adapter handles: a `web_search_tool_result` block carries a
**list** on success and an error **object** on failure — at HTTP 200, raising nothing — so
reading it unbranched records a quota failure as a search that found nothing; and a
server-tool turn can stop with `stop_reason: "pause_turn"`, which must be resumed by pushing
the paused assistant content back or the answer is silently truncated.

Port-crossing types (`SearchResult`, `WebSearchUsage`, `WebSearchTaskOutput`) are `type`
aliases, not interfaces: TypeScript gives an alias an implicit index signature and an interface
none, so the interface form is not assignable to the `DataPorts` constraint `Task` imposes.

Only SearXNG needs no API key and has no quota, so it is the only one whose integration test
runs unmocked (`.integration.test.ts`, skipped unless `WEB_SEARCH_SEARXNG_URL` is set).

All seven run `runWebSearchProviderConformance` (`@workglow/test-contract/web-search`) over a
mocked transport, in `packages/test/src/test/web-search/`. It reads the capability record and
asserts the behaviour that record promises, rather than listing what each provider does — an
option declared unservable is refused before the vendor is reached, one declared servable
reaches the wire. Over-declaring is what it exists to catch, because that failure does not
throw: the adapter has nowhere to put the option, drops it, and returns a search reporting
the provider, the query and a plausible result set with the restriction gone.

### `providers/*`

Standalone packages with optional peer deps, each exposing `./ai` (main thread) and
`./ai-runtime` (worker/inline): anthropic, openai, google-gemini, xai, meta, deepseek, ollama,
huggingface-transformers, huggingface-inference, huggingface-diffusers, node-llama-cpp, tf-mediapipe,
chrome-ai.
Shared cloud helpers live in `@workglow/ai/provider-utils`.

**Every per-model decision reads one profile.** Each provider has a `<Prefix>_ModelProfiles.ts`
built with `makeModelProfileResolver` (`@workglow/ai`): rows keyed by canonical id, ordered
family rules for ids with no row, a normalizer that reduces every spelling a gateway sends
(`anthropic/…`, `us.anthropic.…-v1:0`, `…@date`, `models/…`, `:tag`) to that id, and one
fallback — the only place the provider guesses. Capability inference, the effort policy
(`makeProfileEffortPolicy`), request building, model search and pricing guards all read the
resolver, never the raw id, so a model cannot be an image model to the list and a chat model
to the request, and a gateway spelling cannot reach one site and miss another. A new model is
a row; a new behavior is a profile field. A provider with a pricing table keeps the two in
step: `describeModelProfileContract` (`packages/test/src/test/ai-provider/modelProfileContract.ts`)
fails when a priced model has no row or a row has no price and is not named unpriced, and
asserts that every reader agrees with every row in every spelling.

**Whether a model is still served is a lifecycle table, not a profile field.** A cloud provider
keeps `<Prefix>_ModelLifecycle.ts` (`makeModelLifecycleResolver`, `@workglow/ai`), keyed by the
same canonical id and normalizer as its profile rows, and holding the vendor's dates rather than a
status: `deprecated`, `routed` (`{ on, to }` — the request still succeeds, answered by another
model at its rates, which is why it goes unnoticed) and `retired` (requests fail). The state is
computed for a day, so an announced shutdown takes effect on its date with no edit. It is read
live through `AiProvider.modelLifecycle()` and never stored on a record, since a saved model's
status changes without the record changing. Model search drops retired ids from both the
fallback and the vendor's live list and puts the state of the rest on `ModelSearchResultItem.lifecycle`;
a fallback list offers only `active` models, which the profile contract checks. Local runtimes
keep the base answer, `active`.

**An HF Transformers tool-calling turn is read by the model's own `response_template`** when its
tokenizer ships one (`HFT_ResponseTemplate.ts`), and by `<think>` tags plus the family parsers of
`ToolCallParsers.ts` otherwise; those parsers are also tried on a call the template cannot read. A
template types arguments by the tool's schema and needs no family guessed from the model path. It
is split in two first, one part that finds the regions and one that parses a call's body, because
the Transformers.js parser throws on a region that does not parse and would take the turn's text
with it. A call cut off at the token limit is dropped, not run with the arguments it got to. A
parameter that accepts a string keeps the one the model wrote: Transformers.js alone would cast
`"02139"` to a number where the schema allows both. A format that marks no calls (Llama 3.2's)
opens one at any JSON that starts with a `name`, so what names no offered tool goes back into the
answer. The streamer keeps special tokens on this path only, since templates mark regions with them.
A grammar-constrained call generates its body alone, so the template does not read it. That path and
structured generation both hide the template from the structured-output processor, which would reject
the call tag the first puts in its prompt, and in the second would constrain nothing until the
thinking closes, by when the token limit may have come.
`AiChatTask` and `TextGenerationTask` have no `reasoning` port and do not use it.

An HF Transformers model with `pipeline: "image-text-to-text"` is a vision-language model:
transformers.js has no `pipeline()` for it, so `getPipeline` caches `{ processor, tokenizer, model }`
(`AutoProcessor` + `AutoModelForImageTextToText`) under the same key, in-use count and LRU, and
chat, text generation and tool calling hand its images to the processor (`HFT_VisionLanguage.ts`).
Which argument a processor takes first differs by class (LFM2-VL and LLaVA take the images first).
Before any weights download it refuses what cannot chat: a `model_type`
`AutoModelForImageTextToText` does not map (Janus is `multi_modality`), and a processor with no
tokenizer or chat template (Florence-2, Moondream and PaliGemma are driven by task prompts). Only
a missing image processor is reported as a retryable incomplete cache.
It keeps no KV session — image features sit in the positions a prefix cache would skip — so a
checkpoint's prefix is rendered in full each round, and it declares neither `cache.checkpoint` nor
the json-mode / rewriter / summary capabilities, whose run-fns drive a text pipeline.
Its profile kind is `vision-language`, and for HFT the `pipeline` a record loads with outranks
both its `pipeline_task` hint and its name: an image-text-to-text load is one whatever it is
called, and any other load is never one, because it runs text-only.

**HF Diffusers (`@workglow/huggingface-diffusers`) owns a pipeline cache, not a client.** A
Diffusers.js pipeline is several GB on the GPU, so it is loaded once, kept resident (one at a time
by default, `maxPipelines`), and released by `model.dispose` when the run's resource scope says so:
a host wanting a pipeline warm across runs picks an inactivity dispose strategy. The SDK keeps a
load's `signal` for the pipeline's whole life, so the cache owns that controller and a run's signal
only ever reaches a call; the last run waiting on a load abandons it. A pipeline takes one call at a
time, chained so a run giving up in the queue cannot start the next beside a running one. On Node
and Bun, `ensureHfdRuntime` installs the `webgpu` addon as `navigator.gpu` and an in-memory
IndexedDB (`fake-indexeddb`), the only store the SDK caches weights in; a non-offloading pipeline's
weight ranges are dropped from it once loaded, since the GPU holds them. With `cacheDir` set,
`HfdDiskCache` keeps the ranges the SDK reads in files instead, by standing in for the thread's
global `fetch` (the SDK's own `fetch` option reaches neither every pipeline nor the shader kernels),
and the in-memory store is installed only for `cpu_offload`. A file's version is the etag of the
Hub's own reply, never the CDN's, whose hosts differ between requests; no file handle is held
between two reads, because Bun raises an uncaught error for one that is collected open. `model.download-remove`
deletes the cached ranges by Hub URL prefix from the SDK's databases, which it opens exactly as the
SDK does: there is no public eviction.

**`*_JobRunFns.ts` runs inside a worker** with its own `globalServiceRegistry`. Never read
main-thread state (credential stores, service registries) there — resolve it in the task
class (e.g. `AiTask.getJobInput()`) and pass it through the serialized job input.

Rules for writing a run-fn:

- **Never accumulate output.** A provider stream function (`AiProviderStreamFn`) yields
  `text-delta` / `object-delta` events and a `finish` carrying `{} as Output`. `StreamingAiTask` / `TaskRunner` does the accumulating. Do not
  "helpfully" put accumulated data on the finish event.
- **One-shot run-fns are the exception** — meta-ops (`provider.model-info`,
  `provider.model-search`, `model.count-tokens`, `model.unload`, `model.download`),
  embeddings (`text.embedding`, `image.embedding`), and one-shot vision/classification
  (`image.classification`, `image.segmentation`, …) emit a single `finish` whose `data` IS
  the full `Output`, and no deltas. `collectStream` (`@workglow/ai/capability`) returns
  `finish.data` directly in this mode and rejects a stream that mixes the two.
- **Structured generation is the other exception** — run-fns serving
  `["text.generation", "json-mode"]` must populate `finish.data.object`, since
  `StructuredGenerationTask` re-validates one definitive object and drives its retry loop
  from it. Build it with `createPartialJsonStream()` (`@workglow/util/worker`, or
  `/schema` off-worker) rather than re-parsing a growing buffer (O(n²), blocks the
  worker). Use `finishObject()`, not `finish()` — `finish()` is typed `JsonValue` and
  honestly returns an array or scalar root, which the task cannot use. See that module's
  JSDoc for `skipPreamble` (last-complete-wins) and the live-root aliasing contract;
  one-shot repair of an already-accumulated buffer stays on `parsePartialJson`.
- **Report usage, don't narrate it.** Emit `usage` events carrying a **cumulative**
  `Usage` snapshot — the same channel cloud providers use, so local runs surface counts
  with no special case. Never put token counts in a `phase` message: prose is invisible
  to cost math and renders twice. Reserve `phase` for the stage label (`Prefilling`).
  Helpers: `createDecodeUsageReporter` (`HFT_Streaming.ts`, wired into `createStreamingTextStreamer`)
  and `createEstimatedOutputUsageReporter` (`provider-utils/UsageMapping.ts`) for
  OpenAI-compatible APIs that only bill on the final chunk. Provisional estimates are for
  the progress counter only — `finish.usage` supersedes them for cost math. A runtime that
  counts nothing at all (Cactus, Chrome AI) puts `estimateCallUsage` on `finish.usage`
  instead of leaving it absent: flagged `estimated`, it is never priced or persisted as
  spend, but an agent's `maxInputTokens` has something to count.
- **Deltas do not drive progress.** `StreamProcessor` translates only `phase` events into
  `updateProgress`, and `StreamingAiTask` emits one `Generating` phase latched on the
  first delta — so a run-fn that says nothing renders as one static line.
- **Capability collision:** task types sharing a `requires` set (e.g. `AiChatTask` and
  `TextGenerationTask` on `["text.generation"]`) share one registered run-fn, which MUST
  discriminate on a field one caller always sends and the other never does (e.g.
  `Array.isArray(input.messages) && input.messages.length > 0`).

**Reasoning travels between rounds, and each provider carries it its own way.** DeepSeek and
the llama.cpp server replay `reasoning_content`; Ollama replays `thinking`; HF Transformers
hands `reasoning_content` to the chat template; node-llama-cpp replays thought segments.
OpenAI and Anthropic replay a native turn, and OpenRouter carries `reasoning_details` as one
keyed `openrouter:<model>`; all three replay it only while the turn's calls still match (each call's
id, name and arguments, in order), so a host that changed or dropped one gets the rebuilt turn, and OpenRouter emits none for Anthropic
thinking cut off before its signature, or for a turn one of whose calls it filtered out. **A tool-calling run-fn converts `messages` with a
converter that keeps tool calls and prefers `messages` over `prompt`:** `AgentTask` sends both
every round, and a converter that reads `prompt` or flattens to text shows the model its first
turn again and never a tool result. A history holding tool calls or tool results must never go
through `toTextFlatMessages`; HF Transformers still uses it, but only on the path where the
history has no tool messages and no reasoning yet, where it loses nothing. Tool-result images go
in a user message after the tool message (OpenAI, xAI, Meta, DeepSeek Flash, OpenRouter, HF Inference, Ollama, and an HF
Transformers vision-language model); Gemini 3+ takes them in
`functionResponse.parts`, and older models, which reject that with HTTP 400, get a user turn of
their own — beside the response they leak their thinking into the answer. A model that reads
text only (DeepSeek V4 Pro, an HF Transformers text-generation model, node-llama-cpp, Cactus, Chrome AI) is shown the image named
in the result (`textOnlyToolResult`, `@workglow/ai/provider-utils`), never sent it and never left
without a word of it: a result missing what the tool returned is the one most likely to be
called for again.
`runToolTurnConformance` (`@workglow/test-contract/ai-provider`) pins these rules per provider
over its own transport answering from a script (`*_ToolTurn.test.ts`): a provider declares how it
streams and replays reasoning and where a tool's images go, and an opt-out carries its reason.

### `examples/cli` — the CLI and its web console

`workglow web` (`src/web/`, client in `src/web/client/`) serves the same commands the
terminal runs. Three load-bearing properties:

- **A run is a child process of the same binary**, given fd 3 for an NDJSON event stream
  and fd 4 for prompt answers. The reporting branch lives in `withCli` — the seam every
  command already runs graphs through — which is why the console works for commands
  nobody wrote it for.
- **Pure presentation lives in `src/ui/model/`** and imports no renderer, so Ink rows and
  browser rows cannot disagree. A test there fails if anything imports ink or react. Two
  models there decide what a run looks like as a whole. `runCensus` walks the whole tree —
  owned subgraphs and live Map clones, not just the graph's top level — into a ledger that
  only ever grows, which is what lets the footer say `184 / 460 tasks` on a three-task
  graph and not walk backwards when an iteration retires; a node still PENDING while its
  own children run is an ownership wrapper (`context.own(new Workflow())`) and is counted
  as scaffolding rather than as a task that can never land. `runViewport` turns that tree
  into one plan of per-list caps, shrinking the **deepest** list first so a Map's own row
  survives to explain the detail beneath it. Each cap is spent as a **window over the work
  in flight**, not as the head or the tail of the list: rows sort completed → running →
  pending, so for a graph that runs in order the tail is work that has not started and the
  head is work that finished minutes ago — the running row sat off screen above both, and a
  step landing scrolled it no closer. The window sits on the running rows with one settled
  row of context above them, walks forward as steps land, and names what it holds back at
  each end. The region drawing them holds a high-water height: it grows with its content,
  never shrinks on its own, and is capped by the window — a footer that slides up the screen
  whenever a list gets shorter is a footer nobody can read. What the plan could not price (a
  wrapped label, a subgraph the rows drew before the census walked it) is given back off the
  top, where each list keeps its settled context, behind a one-column gutter which costs no
  rows at exactly the moment rows ran out. `adoptPolledProgress` is the third:
  `Task.progress` initialises to `0` and the runner re-stamps `0` at start, neither
  announced and neither a measurement — the graph needs a number in the denominator of
  its average — so a row (and `runAggregateProgress` for the run's own bar) takes a zero
  only once something has actually reported or landed, and is indeterminate until then.
  Drawn as a determinate zero it reads "0% and stuck", which is what every task that
  reports no progress of its own showed above a subtree visibly moving.
- **Extensions cross the seam as data, never code**: `registerWebPanel`,
  `registerWebFieldWidget`, `registerWebStatusWidget`, `registerCommandSchemaProvider`,
  `registerCommandFieldAnnotations`, `registerCommandAnnotation`. No client bundle to
  ship, no plugin loader. Annotation patterns match a command path (`"*"` = one segment,
  trailing `"**"` = the rest); the more literal pattern wins per key. A field widget's
  `search` receives the rest of the form (`WebFieldWidgetContext`), which is what makes a
  scoped picker possible. A command annotation also states what an `all`-style command
  **runs** — its siblings, in order — and `annotateCommandTree` stamps both sides of that
  from the one declaration: each member's step, and the siblings the `all` leaves out,
  since `all` is a name that routinely covers less than the group it sits in.
  `PanelData` covers `table` (with per-row tones), `kv`, `stats`,
  `timeline`, `markdown`, `empty` and `error`; a status widget contributes meters **or** text
  lines, since most of what an operator checks has no denominator to draw a bar against.

`workglow agent chat` is the terminal consumer of `AgentTask`: a line-based REPL that
streams the model's reply straight to stdout — so the transcript stays in scrollback, which
the Ink run UI's clear-on-complete would erase — prints one row per tool call off the task's
own progress messages, and carries `messages` from one turn's output into the next's input.
`--tools` takes task type names and **has no default**: what an agent may call decides what it
can reach. Approvals go through `PromptHumanConnector`, the connector for anything prompting
BETWEEN runs rather than during one: `InkHumanConnector` needs a mounted
`HumanInteractionHost` and throws without one, while this draws its own prompt and gives the
screen back. It has no `followUp` — a modal prompt settles the question it asked — and
decides form-vs-approval through the same `humanPromptModel` the Ink panel and the console
read, which is `@workglow/util`'s rather than this package's.

**The same command serves the web console**, because a chat needs no channel the console did
not already have: each turn runs through `withCli` so its rows and text report up the event
stream, and the next message is asked for as an ordinary `elicit` whose field carries
`format: "chat-message"` — the marker the console keys on to draw a composer instead of a
one-line field, and to fold the answer into a transcript instead of a form somebody once
filled in. A reported session does NOT install `PromptHumanConnector`: the channel installs
its own connector, and overriding it would point a console session's approvals at an Ink
prompt on a process whose stdout is a pipe. `chatTranscript` (`web/client/state.ts`) zips
what the console sent against the `AgentTask` rows it saw, one turn per message, so the
conversation is derived rather than a second copy of the run.

`workglow mcp serve` is the second server the CLI hosts: the registered tasks offered to
MCP clients as tools, one per task type, named for the registered type itself (`task list`
prints the same types with the `Task` suffix trimmed) and carrying the
task's own input schema. It **requires a bearer token by default** — generated per process
and printed with a ready-made client config, pinnable through `WORKGLOW_MCP_TOKEN` or
`--token` for a config that must survive a restart, and droppable only by saying `--no-auth`
out loud. Loopback by default for the same reason the console is.

A task that asks a person asks the MCP client, not the terminal: each tool call runs
against a child registry carrying an `McpElicitationConnector` bound to that call. Bound
per call rather than per process because the connector answers on one call's stream —
and because `relatedRequestId` is what puts the elicitation on that stream at all. Without
it the request rides the session's standalone SSE stream, which the spec leaves optional,
and a client that never opened one has it dropped silently while the task waits forever.
`elicitation.test.ts` pins this with a hand-rolled client, since the SDK's opens that
stream eagerly and so cannot tell the two apart.

**The parts of it worth sharing are not here.** `@workglow/mcp/server` holds them, because
builder and embarc want the same server without the CLI around it: `createTaskMcpServer`
(the tool surface, over any transport), `startMcpHttpServer` (`node:http`),
`McpSessionRouter` (the Streamable HTTP session map, for a host that already has a web
framework) and `authorizeBearer`. The token property above is the CLI's own only in how it
generates one: `startMcpHttpServer` requires `token`, and a host serving unauthenticated
has to write `null` — refused outright on a wildcard bind, where nothing else decides who
may run a task. It is built on the SDK's low-level `Server` rather than
`McpServer` because tasks describe themselves in JSON Schema and `registerTool` takes only
Zod — going through it would mean converting a schema to Zod and back to publish it.

`workglow a2a serve <id>` is the third: one saved agent — a graph holding a single
`AgentTask`, in the agents folder — published to A2A peers, with the same token story as
`mcp serve` (`WORKGLOW_A2A_TOKEN`, `--token`, `--no-auth`) and its own default port. The
card's `description` is not the system prompt: the card is public. `@workglow/a2a/tasks` is
imported from `registerCliTasks` so a saved workflow can name `A2AAgentTask`.

**A downstream CLI reuses this, it does not copy it.** `runWorkglowCli()`
(`src/bootstrap.ts`, exported from `lib.ts`) is the entire body of the `workglow` binary
behind `registerTasks` / `registerCommands` hooks — `workglow.ts` is just a call to it, and
`@workglow/sec`'s `sec-base` is a second caller. Keeping the body here is also what keeps the HuggingFace worker
resolvable — its URL is relative to that module.

The client bundles via `bun run build-web` into `dist/web` and is part of `build-example`. Its webfont link is
deliberately non-render-blocking; a blocking font link blanks the console on any machine
that cannot reach the CDN.

### `examples/agent-eval` — the harness comparison

This example runs `AgentTask`, opencode and pi on public benchmarks (Terminal-Bench 2.0,
Aider Polyglot, SWE-bench Verified) through **Harbor**, with the same model for all three, and
compares them task by task. Harbor is a Python tool and needs Docker; it ships the opencode and
pi adapters.

What the Workglow arm is:

- **The agent.** `src/bin/workglow-agent.ts` is `AgentTask` plus four coding tools (`read`,
  `bash`, `edit`, `write`). The tools match pi's defaults and limits on purpose, so the
  Workglow–pi gap measures the loop and not the tools.
- **How it gets into the container.** It is bundled into one Node file. `harbor/workglow_agent.py`
  uploads that bundle into each task container, so a run measures the checkout it was built
  from: rebuild with `bun run build-agent` after touching `AgentTask`.

Two rules hold for every run:

- **Parity.** `run` sets the turn cap and the reasoning level explicitly for every arm, because
  the three harnesses' defaults differ enough to decide the result.
- **Blocked trials.** A trial whose container or install failed is _blocked_, and is excluded
  from every rate rather than counted as a failure.

`mock-model` is a scripted Anthropic API. With it, the whole pipeline runs offline with no key
and no cost.

### `@workglow/util`

`EventEmitter`, `ServiceRegistry` (DI), `DirectedAcyclicGraph`, `DataPortSchema`/`JsonSchema`,
`SchemaUtils`/`SchemaValidation`, `uuid4`, `sleep`, `WorkerManager`/`WorkerServer`, vector
math, tensor types.

`IHumanConnector` lives here, and so does `humanPromptModel` — the pure function deciding
whether a request is drawn as an acknowledgement, a form or an approval. It shipped from
`@workglow/cli` until a browser app needed it and could not take it: that package's
dependencies include ink, react, commander, `@napi-rs/keyring`, `node-llama-cpp` and two
model SDKs, which nobody installs for a hundred-line pure function. Builder wrote its own
switch instead, and one of its two connectors answered a `confirm` with `action: "accept"`
and a content payload — an approval reported as a form nobody filled in. `@workglow/cli`
re-exports it from `./human`, so every existing caller is unchanged.

`WorkerManager` is written against the web `Worker` interface, and `Worker.node.ts` presents
`node:worker_threads` through it. Two mismatches there are silent rather than loud, so leave
the adaptation in place: `worker_threads` rejects a **stringified** `file://` URL
(`ERR_WORKER_PATH`) while every call site passes `new URL(…, import.meta.url)`, and its
`Worker` is an `EventEmitter`, so a `message` listener gets the deserialized value where
`WorkerManager` reads `event.data`. A Node worker thread also has no global `postMessage` —
only `parentPort` — which is why `WorkerServerBase` takes its sender as a `post` option
rather than reaching for the global. `lib: ["dom"]` in the root tsconfig means none of the
three typecheck as errors; `WorkerManager.roundtrip.test.ts` covers them over a real thread,
under both runners.

### `@workglow/a2ui`

[A2UI](https://a2ui.org) support: the wire types, the checks that make an agent-authored
surface safe to draw, and `A2UISurfaceTask`, which draws one. An agent sends a declarative
description of an interface — a flat list of components addressed by id, plus a JSON data
model they read through — and the host renders it with its own widgets. **Nothing the agent
sends executes.** Three subpaths: `./protocol` (wire types, batch validation, JSON-pointer
patching, the fold from a message stream to surface state, and the binding layer),
`./catalog` (the component allowlist, the check enforcing it, the client-side functions it
declares, and the prompt text that teaches an agent to write against it), and `./tasks`
(`A2UISurfaceTask` plus the `IA2UIConnector` seam a host implements, resolved through
`A2UI_CONNECTOR`).

**There is no renderer here, on purpose** — a renderer is a framework choice and every one
of them needs the same things above. `basePath` is the part easy to get subtly wrong: it is
what makes a repeated row read the Nth item rather than the first, so a renderer resolving
every path against the root draws a list where every row shows the same data, which looks
like a rendering bug and is a resolution one.

`./tasks` is re-exported by the `workglow` meta-package, which is what makes a saved graph
JSON naming `"A2UISurfaceTask"` resolve for a host that installed `workglow` rather than
reaching for this package by name — the same reason `@workglow/a2a/tasks` is.

### `@workglow/webcontainer`

A coding agent whose tools run inside a [WebContainer](https://webcontainers.io) in the browser
tab, so model-written code executes there and cannot reach the host. Two subpaths:
`./sandbox` (tools, prompt, `runSandboxAgent`; written against a `SandboxPort`, so it imports no
WebContainer code) and `./container` (the only module that loads `@webcontainer/api`, an optional
peer). `examples/webcontainer-agent` is the demo page; builder's agent chat uses the same package.

Three properties are easy to break. **The tools are created once per sandbox and kept across
turns** (`sandboxTools` on `runSandboxAgent`): servers outlive a turn so the preview stays live,
and a run given them never stops them, not even when it fails or is stopped; creating them per turn
kills the preview on every follow-up. **Background starts are serialized**, because the container
announces a listening port without saying which process owns it; `stop_servers` bumps an epoch so a
start still queued or spawning stands down. **Cancellation is listened for before `spawn`**, or a
Stop clicked mid-start leaves the program running. The page must be cross-origin isolated
(`COEP: require-corp`, `COOP: same-origin`); one container boots per page.

### `@workglow/triggers`

Pure-timer triggers — `IntervalTrigger`, `PollingTrigger`, `CronTrigger` — plus the
`Workflow` lifecycle methods that start a workflow from one. No new dependencies, no host
HTTP server, no persistence, so it runs unchanged in Node, Bun and the browser.
`bindWorkflowTrigger` / `listenWorkflow` are the free functions; the fluent `Workflow`
methods exist only after `installWorkflowTriggers()`.

**Importing this package installs nothing.** A module body patching `Workflow.prototype`
would make every barrel re-exporting it side-effectful — `workglow`'s included, which also
reaches `@workglow/duckdb`, `postgres`, `sqlite` and `mcp`, none of which declare
`sideEffects`, so a bundler would have to keep all of them in the app's bundle. Ask for the
patch instead; it is idempotent.

`WebhookTrigger` is the one trigger kind the design named and this package does not ship:
it needs a host HTTP server, which is the dependency every other trigger here avoids.

### `@workglow/tasks`

`InputTask`, `OutputTask`, `LambdaTask`, `DelayTask`, `FetchUrlTask`, `JavaScriptTask`,
`JsonTask`, `MergeTask`, `SplitTask`, `ArrayTask`, MCP tasks, scalar/vector math.
Register with `registerCommonTasks({ fileSystemTasks })` — the flag is required, and decides whether `FileGrepTask`/`FileLoaderTask`/`FileSedTask` are resolvable by type name (and so nameable by graph JSON the host did not author).

## Testing

The parameterized conformance suites are a published package, `@workglow/test-contract`
(`packages/test-contract/`), one subpath per contract — an adapter written outside this
repository inherits the assertions instead of re-deriving them. `@workglow/test` stays
private and holds the concrete tests. See `packages/test-contract/README.md`.

Tests live mostly in `packages/test/src/test/`; both `bun test` and `vitest` run.
Import from `vitest`. Generic suites are extracted to shared helpers
(e.g. `runGenericJobQueueTests`) and called per backend; gate with
`describe.skipIf(!RUN_QUEUE_TESTS)`.

```sh
bun scripts/test.ts [--all] [kinds...] [sections...] [runners...] [options]
bun scripts/test.ts --changed [base]    # packages affected since base (default origin/main)
bun scripts/test.ts vitest unit --shard 2/4   # one of the four parallel CI unit jobs
```

Sections are **discovered**, never enumerated; `--check-sections` fails if any test file
is unreachable by section+kind selection. Note `packages/test/src/test/task-graph*/` is
section `graph` — `task-graph` selects that package's co-located `__tests__`.
`--changed` delegates package selection to Turbo, so dependents run too.

**`--shard i/N`** partitions whatever the selection resolves to; the blocking workflow runs
the unit slice as four parallel shards. `scripts/lib/testShards.ts` deals the partition from
a **sorted** list — each shard runs on its own machine, so an order-dependent partition could
put a file in two shards or in none. An empty shard passes.

**`fsModuleCache` is on**, persisting transforms to `node_modules/.vitest-cache`. It is a
per-project option and these projects set `extends: false`, so it lives in `shared`, with an
explicit path because the default resolves against each project's own root. Nothing prunes
it between whole-cache wipes (vitest clears it when `bun.lock` changes);
`npx vitest --clearCache` resets it. CI does not carry it between runs; it is a local win.

**Test credentials are hydrated once per run**, not once per test file: `vitest.globalSetup.ts`
and `spawnRunner` in `scripts/test.ts` (Bun has no global-setup hook) do it before any worker
spawns, and the per-file preload then finds nothing to decrypt. It stays wired so a single
file run directly still gets its keys. Do not put the work back in a per-file hook — opening
the store is a 600k-iteration PBKDF2 derivation per credential.

**Running the same files under Bun** — `bun test` resolves `import { vi } from "vitest"` to
its own compatibility shim, which is missing `setSystemTime`, `stubGlobal`/`stubEnv` and
their `unstubAll*` pairs, the async timer variants, and `waitFor`. `scripts/lib/preload-vitest-compat.ts`
(wired in through `bunfig.toml`'s `[test].preload`) installs those on the shim's shared `vi`
object, each guarded so a Bun release that ships its own wins. Two Bun timer quirks are
baked into it: `advanceTimersByTime(0)` still advances a whole millisecond, so a "flush"
spelled that way fires a timer due at `t` while the test believes it stands at `t - 1`; and
a synchronous advance drains the microtask queue before returning, which Vitest's does not.

`runnerFor()` in `scripts/lib/testDiscovery.ts` tags a file `bun` (imports `bun:test`) or
`vitest` (declares a `@vitest-environment`, or calls into Vitest's module registry —
`vi.mock` and friends), and the runner drops each from the other's selection. Bun has no
test environments, and it runs `mock.module` where it is written rather than hoisted, so an
unhoisted mock silently does nothing while the module under test already holds the real
dependency. `testDiscovery.test.ts` fails on a file that matches either signal and is not
tagged. A case that genuinely cannot be expressed on one engine — JavaScriptCore caps regex
backtracking where V8 runs away, Bun swaps `undici` for an `Agent` with no `close` — gets a
named, documented `skipIf` rather than a rewrite.

**Vitest projects** — the root `vitest.config.ts` derives one project per workspace from
the same discovery the runner uses. Anything path-shaped in shared project options must be
**absolute**; a relative `setupFiles` or `typecheck.tsconfig` resolves against each
package root and silently fails to load. `testDiscovery.test.ts` fails if a discovered
test file falls outside every project root — such a file does not error, it just stops
running.

**Coverage** — vitest resolves every `@workglow/*` specifier to the package's `src`
(`scripts/lib/workspaceSource.ts`), so a cross-package suite covers `packages/ai/src/**`
and not `packages/ai/dist/node.js`. Resolution still goes through `exports`, so `dist`
still has to exist: build, or `use-source`, first. Only the nightly workflow collects
coverage (`WORKGLOW_COVERAGE=1`, unit + integration in one job, minus the sections that
download models or call live APIs); `WORKGLOW_TEST_TARGET=dist` turns the rewrite off to
exercise the bundles instead, and refuses coverage there. The include/exclude globs are
repo-root-relative, so coverage and `--project` cannot be combined.

**A red `main` opens an issue.** `.github/workflows/ci-alert.yml` runs on `workflow_run`
for `Build & Test`, `CodeQL` and both nightly workflows, and `scripts/ci-alert.ts` keeps
ONE open issue per workflow, labelled `ci-nightly` and titled `CI red on main: <name>`: a
failed run opens it (run URL, commit, failed jobs), each further failure comments on it, the
next green run closes it. Only `push` / `schedule` / `workflow_dispatch` runs of this
repository's `main` count — never a PR, never a cancellation (`Build & Test` cancels an
in-flight `main` run on the next push). Without it a red schedule is a row in the Actions
tab: the type-drift guard was once red for a month unseen. `workflow_run` matches by
`name:`, so renaming a watched workflow means editing that list;
`scripts/ciAlert.test.ts` fails on a listed name no workflow has, or a `schedule`
workflow left off it. It runs from the default branch only, so a change to it cannot be
tried on a PR. `require-green-ci` also refuses a release while the latest finished
type-drift guard run on `main` is red.

## Developing without building

`bun run use-source` makes every package resolve to its source. It does **not** touch
`package.json`: `exports` keeps pointing at `./dist/*` and the script writes re-export
stubs into each gitignored `dist` folder (`dist/node.js` becomes
`export * from "../src/node.ts"`, `dist/node.d.ts` the declaration equivalent), so
`git status` stays clean and there is nothing
to revert before committing.

`bun run use-dist` removes the stubs (found by a `@workglow-source-stub` sentinel, so real
build output is never deleted) and rebuilds; `--no-build` skips the rebuild.
`publish-workspaces.ts` refuses any workspace still containing stubs.

`bun run link-all` / `unlink-all` register every workspace for `bun link` consumers (sec,
embarc-data, builder). The full libs → sec → embarc-data chain is driven from embarc-data:
run `bun run dev-link` there, or `bun ./dev-link.ts` from the parent `workglow/` folder.
