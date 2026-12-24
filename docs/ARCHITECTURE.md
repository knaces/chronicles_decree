# Architecture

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

## Boundaries

- **Server is the sole source of truth:** REST resources, LLM streaming endpoints, the three SQLite tiers, a generic namespaced UI-state datastore, and a static host for any UI build (static files or SPA). The server never parses UI routes and contains no UI-framework specifics.
- **UI is a separate project family and sync client:** `ui/` is a container of independent UI projects (primary project `ui/nuxtui/`), sibling projects like `companion/`; the server is UI-agnostic (REST + streaming + generic UI-state datastore + generic static host for theme folders: primary at `/`, others at `/<theme>/`). Alternative UI projects (refactors, mobile, legacy, alternate designs) coexist as `ui/<theme>/` and share only the API contract. In the primary project one specialized layer (SharedWorker + Dexie/Pinia facade) owns transport, streaming, outbox drain, validation, and Dexie writes; components read reactive models and enqueue intents only. Tabs and popout windows are identical peers; surfaces are hosted in rails/overlays/pages or real browser windows for multi-monitor use.
- **Companion is optional:** compression is reached through one interface; absence degrades quality/cost, never boot.
- **Providers are isolated:** one provider layer speaks all upstream protocols; prompt assembly and chat never speak provider wire formats.

## Ownership (one writer per concern)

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

## Storage tiers

Three isolated SQLite tiers: system (`App_Core.db`: accounts, sessions, invites, system config), profile (`users/<id>/profile.db`: connections, libraries, entities/card extension definitions, media index, prompt defaults, one generic UI-state table), chat (`users/<id>/chats/Chat_<id>.db`: settings (overrides + creation snapshots), chatlog/turns, lorebook, party roster, images, favorites/starred refs, search index, card extension data in one table keyed `(ext_uid, namespace, entry)`). Each tier owns its schema version and migrations; chat mutations serialize on a per-chat lock; cross-tier references are explicit ids. Every durable table/entity carries timestamps and a compare token; updates use expected-state compare-and-swap (409 on mismatch).

## Request lifecycle

1. **HTTP edge:** recover/request-id/headers/log -> route -> auth/space guard -> strict JSON decode -> manager call -> error mapping.
2. **Write path:** manager validates and applies rules -> one storage transaction -> commit -> notify -> response.
3. **Stream path:** the owner action queue starts/settles a job -> one shared SSE framing helper streams events (`id:`, `event:`, `data:`, `Last-Event-ID`, heartbeat) -> commit turns canonically -> terminal event; `cancel` is an action type; unknown/lost job ids return 410 `job_lost`.
4. **Read path:** REST projections of manager state; multi-statement reads use read transactions.

## Core invariants

- **Durable updates are timestamped/revisioned:** every durable row/entity has timestamps + a compare token in real columns (not meta blobs); writes supply expected state and conflict on mismatch.
- **Commit before notify:** no invalidation leaves a manager before its transaction commits; per-chat locks are never held across provider or stream waits.
- **Queued actions:** LLM work starts/steers/cancels only through per-owner queued action messages; `cancel` is an action type; the UI outbox mirrors the queue.
- **Streams are projections:** a stream never owns canonical state; turn commit is the single source of truth; reconnect resumes by event id, never re-derives state from text. REST state snapshots are always a valid baseline; deltas are an optimization materialized once in the shared client DB as documents (rows, live turn, jobs), never a per-window protocol or view log.
- **Idempotency at the edge:** action submissions carry message/idempotency keys so retries and reconnects never duplicate turns or jobs.
- **One mechanism per concern:** one prompt pipeline, one notification bus, one scope-resolution chain, one sparse patch merge, one stream framing, one error mapping.
- **Strict boundaries:** nothing imports `httpapi`; managers do not import `httpapi`; prompting does not import provider protocols; the UI tightly contains all sync/storage code in one layer.

## Map

- Server aspects: [../server/AGENTS.md](../server/AGENTS.md) and [../server/docs/index.md](../server/docs/index.md)
- UI projects: [../ui/AGENTS.md](../ui/AGENTS.md) (primary project: [../ui/nuxtui/AGENTS.md](../ui/nuxtui/AGENTS.md))
- Design principles: [DESIGN.md](DESIGN.md); layout: [layout.md](layout.md); glossary: [glossary.md](glossary.md); verification: [verification.md](verification.md); roadmap: [plans/recreation.md](plans/recreation.md)
