# Clean-state recreation

**Status:** active. The clean seed tree is `clean/`; the legacy tree (repo root outside `clean/`) is read-only reference until cutover.

## Locked decisions

- **Server:** recreate from purpose-based design pages. Old code/docs are references only, never copied structure. Existing tests are an oracle for non-obvious behavior, not a porting target.
- **Server role:** REST API + modern HTTP streaming for LLM chat + generic namespaced UI-state datastore + generic static UI host for any UI build. No UI-framework/theme-specific server code.
- **UI state (D2):** keep a clean generic server datastore (rows addressed by `namespace`, `key`, `scope`); UI consumes it through one specialized Pinia + Dexie sync layer so components never touch sync, transport, or DB.
- **UI stack (default project `ui/default/`):** Vue 3.5 + strict TypeScript, Vite, Vue Router, Pinia, Dexie 4, RxJS + `@vueuse/rxjs`, `@vueuse/core`, Zod, OpenVue 1.2.0 + `@openvue/themes` (Aura preset) + `@openvue/forms` (preferred vendor form package); one icon package. No PrimeVue dependency. Use core PrimeVue-compatible OpenVue components directly; specialize only when needed by composing vendor components/subcomponents/pass-through; visual customization/polish is later (minor). `ui/` is a multi-project container; other UI projects (`ui/<theme>/`, different framework/design/mobile/legacy) may coexist and share only the server API contract.
- **UI sync:** one SharedWorker per origin owns transport, stream consumption, outbox drain, Zod validation, and Dexie writes; tabs and popouts are identical peers. Real same-origin worker asset (never blob/data URL). Views can always rebuild from REST/state snapshots; deltas are an optimization materialized once in Dexie shared state. Browsers without SharedWorker get a capability notice screen; no in-tab fallback (D5 closed; old browsers unsupported).
- **UI windows:** no in-page floating window manager; declarative surfaces host in rails/panels, overlays, pages, or their own real browser windows (`/popout/<surface>`) for multi-monitor use; windows are peers and persist surface/window state in the generic UI-state store; progressive disclosure hides complexity by default but every configuration stays reachable.
- **Theme scope:** one Aura preset + light/dark; no theme designer or custom CSS pipeline.
- **Data compatibility:** pre-1.0 reset allowed; no legacy migrations or compatibility shapes carried forward; version bump fails loud.
- **Layout / ownership:** `server/`, `ui/` (multi-project container with primary `ui/default/`), `companion/`, `defaults/`, `scripts/`, `packaging/`, `docs/`; `build/` and `dist/` generated. Each project/folder owns its AGENTS.md, docs, dependencies/lockfile, build/test scripts, and internal scripts; root docs are overview/links only, and root `scripts/` + packaging orchestrate and assemble releases together.
- **Verification:** ladder only (types -> scoped unit/API -> minimal browser smoke); no forced Playwright parity/baseline/expected-fail suites.
- **Folders:** `ui/` owns all UI docs; `server/` owns all server docs; no blurring.

## Phases

### Phase 0 - Design seed (complete)

Outputs under `clean/`:
- Root docs: `AGENTS.md`, `docs/AGENTS.md`, `docs/{ARCHITECTURE,DESIGN,layout,verification,glossary,dropped}.md`, `docs/plans/recreation.md`; folder `AGENTS.md` files for `server/`, `ui/`, `companion/`, `defaults/`, `scripts/`, `packaging/`.
- Server design pages (`server/docs/`, index in [server/docs/index.md](../../server/docs/index.md)): storage, configuration, security, providers, prompting, prompting-scroll, prompting-lore, actions, chat, chat-reply, generation, streaming, guided, images-media, libraries-sharing, defaults-seed, http-api, static-host, ui-datastore, companion, tooling. Companion sidecar protocol in `companion/docs/protocol.md`.
- Deliberate-drop list: [docs/dropped.md](../../docs/dropped.md).
- UI clean-room: [ui/default/docs/functional-spec.md](../../ui/default/docs/functional-spec.md) (Pass 1), [ui/default/docs/blueprint.md](../../ui/default/docs/blueprint.md) (Pass 2), `ui/AGENTS.md` (multi-project convention), `ui/default/AGENTS.md` (stack + boundary rules).

#### Design decisions established in the seed

- **Streaming (locked, queued action messages):** LLM operations are queued action messages on per-owner action queues (shared envelope shape with the UI outbox: owner, type, payload, idempotencyKey, group/seq, state); one active generation action per owner; `cancel` is an action type applied immediately (no separate cancel route; Stop & Send enqueues cancel then send; raw transport abort only detaches). One ordered event log per action/job with monotonic `id:` seq, `snapshot` on gap, read-only `GET /jobs/{jobID}/events` attach/resume, terminal events; durable idempotency records cover all actions. Chat-wide sync stream is gone; resync uses `GET /chats/{id}/state`.
- **Prompting and cache:** one pipeline/renderer; contributors fixed order; prefix = static + scroll blocks (summary/middle/verbatim/lore appends) + request-rule revision; transient lore, action writer, volatile turns, post instructions, and main are tail (never hashed). Profiles own layouts/prefix rules; one cache entry per `(chat, provider identity, surface, grouping, profile, scope ID)`; prompt cache key = prefix-derived and shared; response-id chains per entry (party member/group/universe scope IDs) never overwrite scene; lore surfaces are a first-class dimension from day one; context size must be explicit (no 48000 fallback). Core spec: [prompting-cache.md](../../server/docs/prompting-cache.md).
- **Party and commands:** party is secondary support (roster/triggers/sticky presence/response modes/stages/reactions; never opens a turn) in [party.md](../../server/docs/party.md); commands/actions are fire-and-forget (slash commands, quick replies, response regex/action tags, generated commands) in [actions.md](../../server/docs/actions.md), with provider tool calling only a later optional adapter.
- **Card extensions (extension store):** card-declared declarative definitions; per-chat records keyed `(ext_uid, namespace, entry)` in one generic table (same compound-key pattern as UI state) with timestamps/revisions/CAS; low-criticality sandbox written by command/regex extraction; current-state volatile tail contributor (never history or prefix); declarative basic table + trusted UI renderers; no card code execution ([extensions.md](../../server/docs/extensions.md)).
- **Durability standard:** every durable table/entity carries created_at/updated_at + compare token in real columns; updates require expected state (compare-and-swap, 409 on mismatch); one generic UI-state table keyed `(ui, namespace, key, scope)` (no per-UI physical tables); system tier stays SQLite for transactional auth/session data.
- **Chat/turn:** D-169 model retained as purpose (rows/boundaries/turns/overlay/candidates, one regenerate primitive R1-R6, memory-only candidates, no persisted generation/stop state, single overlay writer, 409 live-job guards); image rows share one position allocator.
- **Ownership:** profile config has one writer (profile-config manager); one seed mechanism; one status owner for companion/compression; one import decision contract; one position allocator; system config has one owner; backup/restore is one state machine.
- **UI state datastore:** generic per-profile rows keyed `(ui, namespace, key, scope)` in one `ui_state` table, revisions + RFC 7396 patches, caps, entity-scope cleanup, per-profile ordered change feed; consumed only through one Pinia + Dexie sync layer.
- **Server/UI boundary:** the server is UI-agnostic (REST + streaming + generic UI-state datastore + generic static host for theme folders); its static host serves a configured themes root with the default theme at `/` and others at `/<theme>/` (direct file access, index resolution, optional HTML-only fallback), never reading manifests/routes/framework or exposing discovery routes. `ui/` is a multi-project container (projects are independent like `companion/`); the default project is `ui/default/`; additional UI projects (`ui/<theme>/`) coexist and share only the API contract.
- **UI:** surface host model (rails/panels, overlays, pages, real browser windows `/popout/*` for multi-monitor; windows are peers, no in-page floating manager/drag/z-order); progressive disclosure (simple defaults, every setting reachable); light/dark Aura only; single live text job with Stop & Send and no client prompt queue; one scroll owner; collections via one workspace/editor template.
- **Execution:** detailed workstreams, dependency graph, parallel waves, session briefs, and sidekick task sizes live in [implementation-roadmap.md](implementation-roadmap.md).
- **Verification:** types/vet -> scoped unit/API/component tests -> minimal browser smoke; no forced Playwright parity/baseline/expected-fail suites, no coverage floors.

#### Open items carried to implementation

- Phase 0 UI: icon package (prefer vendor icon set) and form approach (`@openvue/forms` preferred; bounded `useDraft` only if it does not fit) spike; exact pins + lockfiles installed in W0 per [implementation-roadmap.md](implementation-roadmap.md).
- Server plans that already reserve seams: D-117 security hardening (unified throttling, refresh overlap returns winning credential, sessions/audit), D-141, D-162 + context-size backfill, D-144/D-158 guided, D-110/D-088/D-113/D-134/D-153 images, D-005 TTS, D-083 replay, D-106, D-038/D-107, D-111/D-052/D-056 actions, D-119/D-031 retrieval, D-163/D-168/D-170 companion/admin/compression split, D-164/D-165 universe tags/sorts.

#### Session log (2026-12-15)

Seed written from five server research dossiers and two UI dossiers extracted from the legacy docs/code/tests; old code untouched as read-only reference.
Key traps recorded: legacy `api` did not own regex despite docs; rebuild/append lore corpus mismatch; two seed/marker mechanisms and multi-writer `user.config`; image row full-record overwrites; legacy docs drift and stale UI scans in docsgen.

#### Review pass (2026-12-15)

Corrected from code/plans review: post instructions are volatile tail (not prefix); prefix hash = static+scroll blocks (incl. lore appends) + request-rule revision. Added [prompting-cache.md](../../server/docs/prompting-cache.md) (surfaces/profiles/grouping/scope IDs/cache entries/prefix/prompt-cache key/per-entry response chains incl. party member/group/universe IDs), [party.md](../../server/docs/party.md) (roster/triggers/sticky/modes/stages/positions/parse policy/prompt+prefix reuse), chat LLM loop in [chat.md](../../server/docs/chat.md); rewrote [actions.md](../../server/docs/actions.md) around the fire-and-forget command system; added scope/card composition tables in prompting; UI docs now specify the surface host/multi-window/multi-monitor model and progressive disclosure; [implementation-roadmap.md](implementation-roadmap.md) defines tracks, waves, session briefs, and sidekick sizing.
Next session entry point: user review of the reviewed seed, then W0 bootstrap in the roadmap.

#### Data and extension pass (2026-12-15)

Manager map completed in ARCHITECTURE (providers/secrets/modelinfo/tokenizer, commands/actions, card extensions/extension store, backup/restore). Storage standard updated: timestamps/revision compare-and-swap on every durable table/entity (not meta-only), one generic UI-state table keyed `(ui, namespace, key, scope)` (no per-UI physical tables), system tier kept SQLite for transactional auth/session data, chat tier includes chat creation snapshots/overrides and card extension data in one table keyed `(ext_uid, namespace, entry)`. Added [extensions.md](../../server/docs/extensions.md) (card-defined tracked state: low-criticality sandbox, command/regex extraction, volatile tail injection excluded from prefix, generic table + trusted renderers); updated prompting/prompting-cache/actions/http-api/chat/storage/libraries/configuration/party/UI functional spec + blueprint/glossary/roadmap.

### Phase 1 - Project bootstrap

- Promote `clean/` to the new repo root; move legacy trees to a read-only archive folder.
- Scaffold `server/` module, scripts, docsgen; establish contract check from the first aspect.

### Phase 2 - Server aspects (fresh session per aspect, dependency order)

Order: storage -> configuration -> HTTP edge/auth/security -> providers/models -> defaults/seed + libraries -> prompting (book/macros/regex/actions -> scroll -> lore) -> chat/turn flow -> generation/jobs/streaming -> images/media/guided/TTS -> UI datastore + static host + admin/backup + companion -> tooling/packaging.
Each aspect starts from its design page and future hooks, writes acceptance tests for the non-obvious contracts, implements, verifies scoped, and updates docs.

### Phase 3 - UI

Phase 0 gate (pinned deps, kitchen-sink route, boundary lint, wrapper allowlist, static-host + SharedWorker proof) -> slices: sync engine/outbox -> shell + chat (list, open, read, send/stream/stop, drafts, errors) -> settings IA + collections -> guided/popouts/media -> cutover.

### Phase 4 - Cutover and release tooling

Packaging, versioning, docs finalize; remove the legacy reference; final smoke.
