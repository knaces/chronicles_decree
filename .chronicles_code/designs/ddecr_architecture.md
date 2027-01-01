---
id: ddecr_architecture
kind: design
---
# Architecture, layout and build

## Architecture <!-- id: ddecr_architecture.1 -->

Chronicles Decree ("ScrollCache Engine") is a local-first LLM narrative chat platform built from three cooperating processes and one domain model.

```text
browser UI (Vue 3 + Nuxt UI; one SharedWorker sync host; Dexie mirror + outbox + Pinia)
   |  REST + modern HTTP streaming (POST text/event-stream; ids; Last-Event-ID; idempotency keys)
   v
go server (chronicles)  --->  provider HTTP APIs (chat, images, models)
   |                      \->  optional companion (loopback LLMLingua-2)
   v
SQLite tiers: App_Core.db (system) + users/<id>/profile.db (profile) + chats/Chat_<id>.db (chat)
```

### Boundaries <!-- id: ddecr_architecture.2 -->

- **Server is the sole source of truth:** REST resources, LLM streaming endpoints, the three SQLite tiers, a generic namespaced UI-state datastore, and a static host for any UI build (static files or SPA). The server never parses UI routes and contains no UI-framework specifics.
- **UI is a separate project family and sync client:** `ui/` is a container of independent UI projects (primary project `ui/nuxtui/`), sibling projects like `companion/`; the server is UI-agnostic (REST + streaming + generic UI-state datastore + generic static host for theme folders: each at `/<theme>/`). Alternative UI projects (refactors, mobile, legacy, alternate designs) coexist as `ui/<theme>/` and share only the API contract. In the primary project one specialized layer (SharedWorker + Dexie/Pinia facade) owns transport, streaming, outbox drain, validation, and Dexie writes; components read reactive models and enqueue intents only. Tabs and popout windows are identical peers; surfaces are hosted in rails/overlays/pages or real browser windows for multi-monitor use.
- **Companion is optional:** compression is reached through one interface; absence degrades quality/cost, never boot.
- **Providers are isolated:** one provider layer speaks all upstream protocols; prompt assembly and chat never speak provider wire formats.

refs: companion/, ui/, ui/nuxtui/

### Ownership (one writer per concern) <!-- id: ddecr_architecture.3 -->

| Concern | Owner | Boundary |
|---|---|---|
| SQLite handles, transactions, migrations | storage | only package importing `database/sql`; typed repos |
| Configuration resolution | config manager | scope chain `application -> profile -> profile domain (connection/card/scenario) -> local (chat/request)`; one owner per key |
| Auth, sessions, profile spaces | auth/space managers | single- and multi-user modes; profile isolation |
| Providers, connections, secrets, models | provider/secrets/modelinfo/tokenizer managers | one protocol layer; API/connection settings, secrets at rest, catalog/tokenizer; no prompt logic |
| Prompt assembly, scopes, profiles, cache identity, budgets, lore | prompting (scroll) | contributors + surfaces/scopes + cache entry keys/prefix hash + token budgets + lore triggers; no provider or HTTP logic |
| Per-space composition | space manager | profile/chat manager stack, per-space scroll engine + command registry + PromptSource, generation manager + reply pipeline (`SetStageRunner`, `SetActionQueue`), connection-precedence resolver + profile connection-ref validator hook, generalized delete-guard scan, chat/library scroll change subscribers, cache keeper (presence + warm-call dispatch), wires httpapi route modules/SSE helper |
| Chat sessions and turn state machine | chat manager | turns, reply variants, branching, settlement, edits/deletes, search, shared position allocator |
| Party roster, triggers, selection, stage slots | party manager | single writer of party state; per-turn selection; never opens turns or boundaries |
| Commands and action tags | command/action manager | registry/parser, quick replies, response-regex command collection, stream-gate hiding |
| Card extensions (extension store) | extension manager | card definitions, chat-scoped records `(ext_uid, namespace, entry)` (validated, revisioned, low-criticality), command targets, transient prompt contributor, display metadata |
| Backup and restore | backup manager | snapshots/manifests, staged restore, apply-pending/rollback |
| Generation jobs, action queues, streams | generation manager | per-owner queued action messages (shared shape with the UI outbox), idempotency, job lifecycle, pools, replayable stream state; sole writer of durable action rows (`chat_action` via chat sessions, `owner_action` profile tx); calls providers via provider layer (`OpenChat`/`ChatStream`, open-before-delta) |
| Images and media | image/media manager | image rows (`chat_image` writer via held chat sessions + shared allocator), image jobs, variants, media store bytes (`<spaceDataDir>/media/` relative paths/containment), entity gallery (`entity_media` writer), delivery |
| Guided generation | guided manager | scope kinds, templates/schemas, override resolution, preview, JSON extraction/validation, card job executor |
| Libraries and sharing | library/entity managers | universes, characters, lorebooks, promptbook, quick replies, bundles, import/export |
| Defaults and seeding | defaults/seed manager | strict shipped content, catalog, materialization |
| UI-state datastore | uistate manager | generic one-table `(ui, namespace, key, scope)` rows, revisions, merge patches, caps, change feed |
| HTTP edge, stream framing, static host | httpapi | only HTTP body decoder, error mapping, auth/space guards, static fallback for HTML only |
| Invalidation | notify bus | one bus per profile space; published after commit and after chat session release; space subscribers map chat/profile/library/connection changes to the scroll engine; image/action row mutations never invalidate scroll (job state in-memory + state snapshot; row transitions emit `artifact` events) |
| Companion supervision | companion manager | process lifecycle, health, loopback client |

### Storage tiers <!-- id: ddecr_architecture.4 -->

Three isolated SQLite tiers: system (`App_Core.db`: accounts, sessions, invites, system config), profile (`users/<id>/profile.db`: connections, libraries, entities/card extension definitions, media index, prompt defaults, one generic UI-state table), chat (`users/<id>/chats/Chat_<id>.db`: settings (values copied at creation + the chat's own), chatlog/turns, lorebook, party roster, images, favorites/starred refs, search index, card extension data in one table keyed `(ext_uid, namespace, entry)`). Each tier owns its schema version and migrations; chat mutations serialize on a per-chat lock; cross-tier references are explicit ids. Every durable table/entity carries timestamps and a compare token; updates use expected-state compare-and-swap (409 on mismatch).

### Request lifecycle <!-- id: ddecr_architecture.5 -->

1. **HTTP edge:** recover/request-id/headers/log -> route -> auth/space guard -> strict JSON decode -> manager call -> error mapping.
2. **Write path:** manager validates and applies rules -> one storage transaction -> commit -> notify -> response.
3. **Stream path:** the owner action queue starts/settles a job -> one shared SSE framing helper streams events (`id:`, `event:`, `data:`, `Last-Event-ID`, heartbeat) -> commit turns canonically -> terminal event; `cancel` is an action type; unknown/lost job ids return 410 `job_lost`.
4. **Read path:** REST projections of manager state; multi-statement reads use read transactions.

### Core invariants <!-- id: ddecr_architecture.6 -->

- **Durable updates are timestamped/revisioned:** every durable row/entity has timestamps + a compare token in real columns (not meta blobs); writes supply expected state and conflict on mismatch.
- **Commit before notify:** no invalidation leaves a manager before its transaction commits; per-chat locks are never held across provider or stream waits.
- **Queued actions:** LLM work starts/steers/cancels only through per-owner queued action messages; `cancel` is an action type; the UI outbox mirrors the queue.
- **Streams are projections:** a stream never owns canonical state; turn commit is the single source of truth; reconnect resumes by event id, never re-derives state from text. REST state snapshots are always a valid baseline; deltas are an optimization materialized once in the shared client DB as documents (rows, live turn, jobs), never a per-window protocol or view log.
- **Idempotency at the edge:** action submissions carry message/idempotency keys so retries and reconnects never duplicate turns or jobs.
- **One mechanism per concern:** one prompt pipeline, one notification bus, one scope-resolution chain, one sparse patch merge, one stream framing, one error mapping.
- **Strict boundaries:** nothing imports `httpapi`; managers do not import `httpapi`; prompting does not import provider protocols; the UI tightly contains all sync/storage code in one layer.

### Map <!-- id: ddecr_architecture.7 -->

- Server aspects: [../server/AGENTS.md](../../server/AGENTS.md) and [../server/docs/index.md](ddecr_map.md)
- UI projects: [../ui/AGENTS.md](../../ui/AGENTS.md) (primary project: [../ui/nuxtui/AGENTS.md](../../ui/nuxtui/AGENTS.md))
- Design principles: DESIGN.md (ddecr_principles.1); layout: layout.md (ddecr_architecture.8); glossary: glossary.md (ddecr_principles.11); verification: [verification.md](../../docs/verification.md); plans: [plans/PLAN.md](../plans/backlog.md)

## Project layout <!-- id: ddecr_architecture.8 -->

| Path | Owns | First doc |
|---|---|---|
| `server/` | Go API server (UI-agnostic): REST, LLM streaming, generic UI-state datastore, generic static UI host, SQLite, companion supervision | [../server/AGENTS.md](../../server/AGENTS.md) |
| `server/defaults/` | Shipped JSON/JSONC content owned by the server: prompt templates, seed universes/characters/lorebooks, settings catalogs | [../server/defaults/AGENTS.md](../../server/defaults/AGENTS.md) |
| `server/build/` | Generated Go cross-build output (gitignored): `<os>-<arch>/chronicles[.exe]` | - |
| `ui/` | UI projects container (independent projects like `companion/`): each subfolder is its own project/theme; shared theme-hosting convention only | [../ui/AGENTS.md](../../ui/AGENTS.md) |
| `ui/nuxtui/` | Primary UI project (Nuxt UI v4 + Tailwind v4 + SharedWorker/Dexie/Pinia sync); theme id `nuxtui`, served at `/nuxtui/`; Vite build output in `ui/nuxtui/dist/` (gitignored) | [../ui/nuxtui/docs/AGENTS.md](../../ui/nuxtui/docs/AGENTS.md) |
| `companion/` | Optional Node.js compression sidecar | [../companion/AGENTS.md](../../companion/AGENTS.md) |
| `scripts/` | Root orchestration/release scripts: build all projects, cross-project verify/docsgen/version, assemble `dist/` | [../scripts/AGENTS.md](../../scripts/AGENTS.md) |
| `packaging/` | Installer, container, release assets | [../packaging/AGENTS.md](../../packaging/AGENTS.md) |
| `docs/` | Cross-cutting architecture, principles, glossary, verification, plans | ARCHITECTURE.md (ddecr_architecture.1) |
| `dist/` | Completed release packages (gitignored): `dist/<os>-<arch>/` bundles and `chronicles-decree-<version>-<os>-<arch>` archives | - |

refs: companion/, packaging/, scripts/, server/, server/defaults/, ui/, ui/nuxtui/

### Ownership rules <!-- id: ddecr_architecture.9 -->

- Each source folder owns its design pages under `<folder>/docs/`; cross-cutting docs link, never restate. Project-specific documentation is read only when working in that project (server docs for server work, `ui/<project>/docs` for that UI project, companion docs for the sidecar).
- Each project/folder owns its own dependencies/lockfile, build/test scripts, internal scripts folder (e.g. `ui/nuxtui/scripts/`, `server/scripts/` when needed, `companion/` setup scripts), and build output folder (`server/build/`, `ui/<project>/dist/`). Root `scripts/` only orchestrates projects, docsgen/checks, versioning, and release packaging; repo root `dist/` holds completed packages only.
- Each folder has one `AGENTS.md` (<= 25 lines): what lives here, folder-specific commands/rules, links to its design pages.
- Root `AGENTS.md` carries only universal rules and the map. Folder rules load only when working in that folder.
- Generated reference output (routes, request shapes, DB schema, tests, packages, machine-readable `http-contract.json`) lives under `docs/generated/` and is never hand-edited.
- The server's generic static host serves a configured themes root containing one folder per UI project build (packaged `themes/<theme>/`; each at `/<theme>/`, the primary one included) with direct file access, index resolution, and optional HTML-only fallback. UI projects are independent projects under `ui/` (like `companion/`), share only the server API contract, and the server knows nothing about their routes, framework, or state implementation.

refs: companion/, scripts/, server/scripts/, ui/, ui/nuxtui/scripts/

## Tooling: build, docs generation, packaging, versioning <!-- id: ddecr_architecture.10 -->

**Purpose.** Provide checked-in scripts for build/verify/docs/version, generate reference docs from code so they cannot drift, and package releases. Tooling keeps code and docs honest without becoming a second product.

refs: packaging/, scripts/, server/cmd/

### Scripts and build ownership <!-- id: ddecr_architecture.11 -->

- **Root scripts orchestrate/publish:** `build` cross-builds the server (`CGO_ENABLED=0`) into `server/build/<target>/`, builds UI projects (`npm run build` -> `ui/<project>/dist/`), stamps the version (below) into the binary and the bundle's `VERSION`, and assembles completed packages in `dist/<target>/` with `LICENSE`, `THIRD_PARTY_NOTICES.txt`, `defaults/` runtime content from `server/defaults/` (folder docs excluded), the primary UI build as `themes/nuxtui/`, companion sources/setup scripts, and platform packaging assets. Root `verify` runs project verify commands plus docsgen/contract checks; `docs` runs docsgen (generate or `-check`).
- **What belongs to a bundle:** people start the program where it was built, so `dist/<target>/` can hold their `data` and installed companion packages. Both build scripts assemble in `server/build/<target>/bundle/`; `scripts/bundle.mjs` then puts it in place. It writes `dist/<target>.files`, the list of what the bundle put there, and replaces, removes, and archives only those files. It stops before any change while the program runs from that folder.
- **Version:** the root `VERSION` file is the only source (`1.0.0-beta.N`, or `-alpha.N`; plain `1.0.0` only when the user confirms it). A build of the commit tagged `v<version>` carries it as it is; any other build adds `+<commit>` (`.dirty` with uncommitted changes); `--version` / `-Version` overrides. Sign-in after an update follows the hash of the executable and UI entry page (`buildID`), not this text. `package.json` versions are npm metadata and nothing reads them.
- **Projects own internal build/test scripts:** `server/` (Go module + `server/scripts/` when added), `ui/<project>/` (`package.json` scripts + project `scripts/` for its build/test/lint/contract checks), `companion/` (npm build/test). Root scripts call them and never duplicate internal steps.
- **Root build commands:** `scripts/build.ps1 [-Target <os>-<arch>] [-Version <v>]` / `scripts/build.sh [--target <os>-<arch>] [--version <v>]`; default targets `linux-amd64`, `windows-amd64`; intermediates stay project-local (`server/build/<target>/`, `ui/nuxtui/dist/`); completed bundles `dist/<target>/`; missing required input fails early naming the path (exit 1), bad flag/version exits 2.

refs: companion/, scripts/, scripts/bundle.mjs, server/, server/defaults/, server/scripts/, ui/nuxtui/package.json

### Docs generation <!-- id: ddecr_architecture.12 -->

- One generator produces `docs/generated/`: DB schema from real fresh stores, route table from route registration, **request and response** shapes for every route (including job and stream endpoints), defaults catalog, package/dependency graph, test inventory. Generated files are never hand-edited; `-check` fails on drift.
- Contract checks verify docs structure (ownership, links, ASCII) and that every package has an owning design page.

### Packaging and versioning <!-- id: ddecr_architecture.13 -->

- Layout: per-project intermediates (`server/build/<target>/`, `ui/<project>/dist/`), root `dist/` completed bundles/archives, `packaging/` installer/container assets consuming `dist/`.
- Linux install creates a service user, a private data directory, documented env/flags precedence, and a systemd restart policy; `VERSION` and `-version` must match the build tag.
- The app is AGPL-3.0 (root `LICENSE`), commercial use included: who shares or hosts a changed version offers its source. Every bundle, install and image carries the text, and Settings > About links the source.
- Every bundle, install and image carries a `THIRD_PARTY_NOTICES.txt` that `scripts/notices.mjs` writes in the build: the Go modules linked for that target, the npm packages Vite put into the UI (`bundled-packages.json`), and the texts kept by hand (`server/THIRD_PARTY_NOTICES.txt`, `packaging/notices/`). A part without a license text fails the build.
- Pre-1.0: version bumps make stale files fail loudly, and databases migrate in place; schema tiers version independently; bundle formats carry their own version.
- Deployment overrides are validated defaults (see configuration).

refs: packaging/, packaging/notices/, scripts/notices.mjs, server/THIRD_PARTY_NOTICES.txt

### Ownership <!-- id: ddecr_architecture.14 -->

| Concern | Owner | Rule |
|---|---|---|
| Root orchestration/release scripts | root `scripts/` | build all, verify, docsgen, version, package; call project scripts; no duplicated internal steps |
| Internal build/test scripts | each project (`server/`, `ui/<project>/`, `companion/`) | own deps/lockfiles/scripts/docs; root does not own their internals |
| Generated reference docs | docs generator | `-check` runs in verification |
| Release bundles and installers | packaging | consumes `dist/`; no product rules |
| Version stamping | build script | matches git tag and packaged VERSION |

refs: companion/, scripts/, server/

### Invariants <!-- id: ddecr_architecture.15 -->

- Docs generation covers every registered route's request and response shape; a route without a shape fails the check.
- Build is reproducible from a clean checkout with defaults and UI build present; missing companion source fails packaging.
- Root build asserts that the UI `index.html` references `/nuxtui/assets/`: a UI build takes its address from the name of its project folder.
- An installer or an update replaces the shipped theme folder only; other folders in `themes/` belong to the owner.
- Release bundles ship `server/defaults/` runtime content only; folder docs (`AGENTS.md`) never enter `dist/`.
- No manual edits to `docs/generated/`.
- No script deletes a `dist/<target>/` folder or packs one whole; an archive never holds `data`.

refs: server/defaults/

### Failure modes <!-- id: ddecr_architecture.16 -->

- docsgen drift -> `-check` fails naming the differing file; regenerate.
- Missing UI/project build or defaults/companion at packaging -> fail early with the missing path.
- Wrong UI base (`/<dir>/assets/...`) or shipped `AGENTS.md` -> build fails before `dist/` assembly.
- Program running from `dist/<target>/` -> the build stops before it starts and names the program.
- No `dist/<target>.files` -> archiving stops; build again.
- Version mismatch between binary, tag, and `VERSION` -> build/packaging failure.

### Future hooks <!-- id: ddecr_architecture.17 -->

- New generated sections (stream event catalogue, capability matrix) follow the generate-and-check contract.
- Packaging options stay in `packaging/`.

refs: packaging/
