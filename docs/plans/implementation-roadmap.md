# Implementation roadmap (parallel tracks, sessions, sidekicks)

**Purpose.** Execution plan over the design seed. Design pages own behavior; this page owns workstreams, parallelism, session/subagent boundaries, and entry points so each session reads only its brief and the contracts it touches. Deep implementation detail stays in code and tests, never here.

## Core aspects (never lose these)

- **Universe cards, micro to macro:** one card spans a single NPC/event to a world simulation; instruction sets/post instructions, scenarios/greetings, cast, lorebook, regex, promptbook, gallery compose from it.
- **Card extensions (extension store):** card-declared tracked-data definitions; chat-scoped records keyed `(ext_uid, namespace, entry)` with timestamps/revisions/CAS in one generic table (same compound-key pattern as UI state); low-criticality sandbox; command/regex extraction; current-state volatile tail contributor (excluded from prefix); declarative basic table + trusted UI renderers.
- **Scoped prompting:** surfaces `user/party/universe`; promptbook placement/scope; regex targets/blocks; macros; planned lore `surfaces` (D-161) and view transform (D-112).
- **Scroll cache engine:** profiles, scope IDs, prefix hash, prompt cache key, per-entry response chains; budgets, rebuild/append, compression.
- **Secondary party:** roster, triggers, sticky presence/OFFSTAGE, response modes, stages, universe reactions; never opens a turn.
- **LLM chat loop:** rows -> boundaries -> turns -> overlay; per-owner queued action messages (one active generation action; cancel is an action type; UI outbox mirrors the server queue); provisional stream -> canonical commit; stop without marker; R1-R6/continue/branch/edit/delete/move; snapshot resync.
- **Fire-and-forget commands:** slash commands, quick replies, response regex/action tags, generated commands; provider tools only as a later optional adapter.
- **Flexible multi-window UI:** multi-project `ui/` container (default project `ui/default/`, theme folders served at `/` and `/<theme>/`); declarative surface definitions/hosts (rail/panel, overlay, page, real browser window); multi-monitor through OS windows; progressive disclosure (simple defaults, every setting reachable); one Pinia/Dexie sync layer with Dexie rows as shared state + outbound/inbound queue (unique message key for dedupe, group lock for ordering, liveQuery reactivity, stale local baseline -> full refresh; views can always rebuild from REST snapshots, deltas materialized once); generic server UI-state datastore.
- **Supporting aspects:** storage/config/auth/providers/libraries/sharing/guided/images/media/companion/defaults/tooling.

## Tracks and dependency graph

| Track | Scope | Design pages | Depends on | Parallel with |
|---|---|---|---|---|
| **W0 Bootstrap** | Repo scaffold at root; install pinned Go and npm packages + commit lockfiles; root orchestration scripts + project-local scripts (`server/scripts`, `ui/default/scripts`) + docsgen contract skeleton; default UI project scaffold (`ui/default/`) + theme-host routing | `docs/layout.md`, `server/docs/tooling.md`, `ui/default/docs/blueprint.md` 1-4 | none | - |
| **W1 Core plumbing** | Storage tiers/handles/migrations/backup, config scopes/seeds, auth/spaces/secrets, HTTP edge/errors, static host, defaults/seed | storage, configuration, security, http-api, static-host, defaults-seed | W0 | UI Phase 0 gate (after W0 scaffold) |
| **W2 Providers and content** | Provider registry/transport/connections/secrets/modelinfo/tokenizer, libraries/identity/import-export/bundles, defaults catalogs/seed units | providers, libraries-sharing, defaults-seed | W1 | W3, W6 (disjoint packages) |
| **W3 Scroll prompting core** | Pipeline/contributors/scopes, profiles, cache entries/prefix/response chains, budgets/rebuild/compression, lore (surfaces hook), macros/regex, commands/actions, extension-state contributor | prompting, prompting-cache, prompting-scroll, prompting-lore, actions | W1, W2 interfaces (defaults/config/lorebook storage) | W2, W6 |
| **W4 Chat and party operations** | Chat rows/positions/greetings/branch/search/edit-lease, turn overlay/operations R1-R6/continue/move, party roster/triggers/stages/reactions, card extension store (definitions/data/revisions, compound key `(ext_uid, namespace, entry)`) | chat, party, extensions | W1, W3 | W5, W7 |
| **W5 Reply pipeline, jobs, streaming** | Owner action queue/queued actions, reply stages/settlement/stop/stream gate, jobs/queues/pools/idempotency, modern streaming + event log, images/media/guided execution, TTS seam | chat-reply, generation, streaming, images-media, guided | W2 providers, W3, W4 | W7 UI sync engine (contract fixtures) |
| **W6 Ops systems** | Generic UI-state datastore + feed, backup/restore, companion supervision/compression, admin/gates, D-117/D-168 seams | ui-datastore, companion, security, configuration | W1 | W2, W3 |
| **W7 UI sync engine** | Zod contracts, Dexie schema, SharedWorker host, outbox, stream reducer/resync, UI-state client | `ui/default/docs/blueprint.md` 1-8, server contract pages | W0 scaffold; frozen contracts; integration after W1/W3/W5 | W2-W5 |
| **W8 UI shell/features** | Surface host/window registry, shell, chat workspace/composer/jobs, settings IA/collections, guided/media/popouts | `ui/default/docs/functional-spec.md`, `ui/default/docs/blueprint.md` 9-14 | W7; real flows after W4/W5 | internal parallel slices on disjoint folders |
| **W9 Cutover** | Packaging/version, docsgen final, browser smoke, release checks, cutover | tooling, verification, recreation.md | all | - |

Freeze an interface note in the owning design page before two tracks depend on it. Contracts are the listed design pages; do not create parallel specs.

## Package installation (W0; per-track additions explicit)

Installing dependencies is part of the work; commit lockfiles (`server/go.sum`, `ui/default/package-lock.json`; each UI project owns its own lockfile).

- **Server (W0):** Go 1.27 (current `go.mod`). From `server/`: `go mod init chronicles-decree/server`, then
  `go get modernc.org/sqlite@v1.62.0 github.com/pkoukk/tiktoken-go@v0.1.8 github.com/klauspost/compress@v1.18.0 golang.org/x/sys@v0.49.0`, then `go mod tidy`.
  SQLite stays CGo-free (`modernc.org/sqlite`). Add Go deps only when a design page requires them.
- **UI (W0):** from `ui/default/` (the default project), on Windows `cmd /c npm install ...` (or `& "C:\Program Files\nodejs\npm.cmd" install ...`).
  - Runtime: `vue@^3.5`, `vue-router`, `pinia`, `dexie@^4`, `rxjs`, `@vueuse/rxjs`, `@vueuse/core`, `zod`, `openvue@1.2.0`, `@openvue/themes` (`@openvue/forms` removed in U).
  - Dev: `typescript`, `vite`, `@vitejs/plugin-vue`, `vue-tsc`, `vitest`, `@vue/test-utils`.
  - Pin exact versions in `package.json` during W0 (record them there; lockfile committed). Forms: bounded per-editor draft controllers over core OpenVue inputs (`@openvue/forms` removed in U: unused and its zod resolver subpath is broken). One icon package (prefer the vendor icon set) chosen in Phase 0.
  - `@playwright/test` pinned for the single happy-path browser smoke (`ui/default/tests/smoke.spec.ts`, `npm run smoke:browser`; outside verify/CI); no parity/visual harness.
- **Companion (when W6 starts):** Python 3.10-3.12 venv; `pip install -r companion/requirements.txt`; setup scripts own the rest.
- **No unused installs:** every runtime dependency must be imported by production code (inverted dependency manifest); new deps need a design-page reason.

## Parallel batches (waves)

| Wave | Parallel work | Notes |
|---|---|---|
| 0 | W0 bootstrap | one fast session: repo scaffold, install pinned Go/npm packages + lockfiles, scripts, docsgen contract skeleton, UI build/worker skeleton |
| 1 | W1 core plumbing (storage/config and auth/http can be parallel chunks) + UI Phase 0 gate | keeps `server/` and `ui/` disjoint; UI gate needs only static-host stub |
| 2 | W2 providers/content, W3 prompting core, W6 ops systems | disjoint packages; W2/W3 agree only on config/defaults interfaces |
| 3 | W4 chat/party, W7 UI sync engine | W7 works from frozen prompt/cache/streaming contracts; W4 consumes W3 interfaces |
| 4 | W5 reply/jobs/streaming/images/guided, W8 UI shell + chat | W8 integration uses real W5 endpoints; contract fixtures only for unit isolation |
| 5 | W8 remaining UI slices (settings/collections, surfaces/popouts, admin) | parallel on disjoint folders (`views/settings`, `views/library`, `components/...`) |
| 6 | W9 cutover | packaging, browser smoke, docs final, cutover |

Waves guide ordering: any track whose dependencies are green may start early. Never start on a missing prerequisite, a stubbed owner, or an unfrozen shared contract.

## Session model and subagent use

- **Aspect session (main):** one fresh session per track or coherent chunk. Reads its design page(s) plus only the contract sections it touches. Writes one owner/feature set. Ends with scoped checks and a brief design-page update if a rule changed.
- **Brief template:** Purpose (what the aspect is for) / Scope (design pages + files) / Contracts (invariants + frozen interfaces) / Work (base/owner first, then thin variants) / Acceptance (scoped checks/tests) / Stop conditions (missing prerequisite, contract conflict, unclear design).
- **Explore:** targeted legacy-oracle lookups only (exact behavior/test/plan for a question); never for designing.
- **Sidekick (small single-seam tasks):** <= a few files, one purpose, clear acceptance; use for leaves while the main session owns a core seam. Examples:
  - config: one key + owner-matrix entry + seed unit + effective-read exposure.
  - provider: one dialect/option mapping + fixture test.
  - prompting: one macro/regex flag/scope filter/contributor test; one promptbook placement/scope check.
  - lore: one trigger field/validation + editor wiring + test.
  - party/chat: one trigger/selector or stage-mask entry; one greeting/patch notification; one guard test.
  - extension: one extension field/schema check, command target, or viewer fallback.
  - streaming/jobs: one event payload field + contract + reducer; one job kind/cancel hook.
  - ui-state/companion: one admin route or health field; one lease/retry fix.
  - UI: one collection editor field/page, one surface body/host, one settings tab, one job card state; one a11y/keyboard fix.
  - tooling: one docsgen section, packaging path, or check script.
- **Implementor (scoped execution):** compartmentalized multi-file work against a frozen contract; parallel only on disjoint files/packages.
- **Handoff:** status, touched files, invariants established, open seams. No plan restatement.
- **Do not** split one aggregate/owner across parallel workers; keep coupled seams in one session unless the interface is frozen.

## Token-efficient execution rules

- Implement from the design page's purpose + invariants; read legacy code only as a targeted oracle for non-obvious behavior (specific symbol/test), never as a template.
- Write only tests for non-obvious contracts (`docs/verification.md`); skip trivial, internal, and legacy tests.
- Build shared mechanics once (owner/base/registry); variants stay thin and declarative.
- UI: use core PrimeVue-compatible OpenVue components directly first; specialize only when needed and compose vendor components/subcomponents/props/slots/pass-through; defer visual customization/polish.
- One pass per seam: commit/publish/invalidate, cache entry keys, stage terminals, outbox groups are built once and reused.
- If disk contradicts the design: stop, fix the owning design page briefly, then continue; never patch around or add a second owner.
- Keep sessions small; context is cheaper than rework. Reuse a session only when files overlap heavily.

## Entry point

1. Review the seed (this page + design pages). Streaming is locked: queued action messages on per-owner action queues (shared envelope with the UI outbox; cancel is an action type; Stop & Send = cancel then send; raw transport abort only detaches), durable idempotency records, resumable job streams, no chat-wide sync stream. SharedWorker unsupported browsers show a notice screen only (no fallback).
2. W0 bootstrap: create the repo/module/scripts, install the pinned packages and commit lockfiles in `ui/default/`, run the docsgen contract skeleton, verify `server` builds and `ui/default` Phase 0 gate (including theme-folder static-host routing).
3. Start Wave 1; open each session with that track's design pages only.
