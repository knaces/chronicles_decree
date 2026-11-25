# Architecture

**Status:** current (Tier 1). Structural boundaries, dependency rules, and core
invariants only. Subsystem behavior lives in [docs/subsystems/](docs/subsystems/)
(with [docs/scrollcache.md](docs/scrollcache.md) as the deep Scroll spec) and
generated facts in [docs/generated/](docs/generated/). [README.md](README.md)
is the conceptual overview and may lag; [AGENTS.md](AGENTS.md) holds working
rules and commands.

Chronicles Decree ("ScrollCache Engine") is an LLM roleplay/chat platform: one
CGo-free Go binary serves the REST/SSE API and the built Lit frontend, persists
state in SQLite, and can supervise an optional Python LLMLingua-2 compression
sidecar. The project is unreleased: breaking changes are allowed and there is no
compatibility layer to preserve.

## Processes and boundaries

```text
browser (Lit SPA + compression/UI workers)
  |  REST + SSE (HTTP/1.1, optional TLS)
  v
chronicles-server  --->  provider HTTP APIs (chat, images, models)
  |                      \-> optional companion: loopback LLMLingua-2
  v
SQLite: App_Core.db + users/<id>/profile.db + chats/Chat_<id>.db
```

- The browser holds no database copy. Shipped defaults and resolved views reach
  it through `GET /defaults` and the REST API; cross-window state syncs through
  `BroadcastChannel` plus REST ID verification.
- Compression never blocks Scroll assembly. The browser ONNX worker is the
  default path; the per-profile server worker runs asynchronously and always
  falls back to the in-process Go heuristic when the Python sidecar is absent or
  not ready. See [docs/subsystems/prompting.md](docs/subsystems/prompting.md).
- Image generation is decoupled from text streaming: it runs as its own job
  kind and reports progress through job events. The remaining backend stub is
  `tts`.

## Package split and dependency direction

`storage` is the **only** package that imports `database/sql`; it owns handle
lifecycle (WAL, DSN pragmas, lazy idle close) and raw typed record repositories
(`json.RawMessage` config blobs). Domain managers own types, validation, and
business rules. `storage` never imports a domain package, so cycles are
structurally impossible.

```text
httpapi  -->  managers (chat, api, universe, character, lorebookmgr, ...)  -->  storage
chat     -->  api, scroll, character, universe
scroll   -->  tokenizer, compressor, lorebooks, promptbook
api      -->  regex  (pre/post transforms at the transport boundary)
```

- **Strict rule:** nothing imports `httpapi`.
- **Single-merge policy:** per-chat overrides and profile config patches share
  one sparse-patch merge (`sparse` / `chatsettings`).

## Storage tiers

Three isolated SQLite tiers, each with its own schema-version table, bumped only
by appending migrations (see [docs/subsystems/data.md](docs/subsystems/data.md)):

| Tier | File | Owns |
|---|---|---|
| System | `App_Core.db` | Accounts, login families/tokens, invites, system config |
| Profile | `users/<id>/profile.db` | Connections/APIs/secrets, libraries, universes, characters, media index, prompt defaults |
| Chat | `users/<id>/chats/Chat_<id>.db` | Settings, chatlog, drafts/groups, lorebook, party roster, images, favorites, FTS index |

Every handle opens with `WAL` + pragmas on the DSN, `SetMaxOpenConns(1)`, and
closes lazily when idle. Cross-tier references are explicit IDs; only
`universe_character` cascades.

## Configuration scopes

Runtime values resolve strictly from broad to narrow:

`application -> profile -> profile domain (selected connection/card/scenario) -> local (chat/request)`

Every runtime setting has exactly one owner; the inventory and owner matrix is
[docs/subsystems/configuration.md](docs/subsystems/configuration.md). Shipped
JSON/JSONC defaults under `defaults/` are strict: unknown keys or unknown
`guided_*.txt` templates fail startup fast.

## Request, write, and invalidation lifecycle

1. **HTTP edge (`httpapi`):** `Wrap` (recover, request ID, log) -> route ->
   auth/space guard -> strict JSON decode -> manager call -> `apperr` status
   mapping.
2. **Concurrency and transactions:** chat mutations serialize through a striped
   per-chat lock; multi-row writes execute inside one `storage` transaction.
   Read windows use `BeginRead` / `BeginChatRead`.
3. **In-process invalidation (`notify.Bus`):** each profile space owns one bus.
   Managers publish `KindCharacters`, `KindPromptbook`, `KindUniverses`,
   `KindProfile`, or `KindLorebook` (with scope/target/chat/ref/action) **after
   commit**; route handlers never decide invalidation. `scroll.Manager.Subscribe`
   is the sole subscriber: chat-scoped lorebook edits map to
   `Notify(ChangeLorebook)`, broader edits to `NotifyAll(ChangeSettings)`.
4. **Reply pipeline:** user turn -> `Scroll.ContextWindow` -> one block-to-message
   pass (`chat/prompt`: macros + request regex) -> provider stream (SSE with an
   in-memory replay buffer for reconnects) -> response regex -> draft/variant
   state -> party and universe reaction phases -> commit.

## Core invariants (do not break)

- **Prompt block order (KV-cache contract):** one ordered contributor list in
  `scroll/contributors.go` owns block order and is never sorted (a golden test
  pins it). New prompt systems add a contributor, not a branch in `rebuild()`.
  1. **Static (fully cached):** card instructions, card example, promptbook,
     scenario, chat defines, party cast, baked lorebook references.
  2. **Scroll (mostly cached, appends at the tail):** summary head ->
     compressed middle -> verbatim window (newest turns; `recent_rounds` default
     4) -> living lorebook appends.
  3. **Transient (re-rolled every pull):** transient and probability-fired
     lorebook references, ordered by priority.
  4. **Volatile (uncached):** dynamic notes, post-instructions, action writer.
- **Scroll rebuild rule:** one max context window per chat (chat
  `context.settings.max_tokens` -> connection `context_size` ->
  `DefaultMaxWindow` 48000) and the payload never exceeds it. Rebuild only when
  the engine is unbuilt/dirty, the last activity is more than 5 minutes old,
  `rebuild_turns` is reached (`0` = auto `MCW/4000`, clamped 4..32), or
  `total_tokens + pending > MCW`. Fill order is verbatim tail, then compressed
  turns, then `<preplan>` summaries. See [docs/scrollcache.md](docs/scrollcache.md)
  for the budget arithmetic.
- **Lorebook trigger precedence:** after the `enabled` gate, methods are OR'd by
  priority: turn cadence -> keyword (exact/fuzzy) -> BM25 score -> probability
  (`0` disables that method; an entry with no configured method is always-on).
  Baked references are static, new triggers append to Scroll, and transient /
  probability references render in the transient block.
- **Extension seams:** remaining stubs (`tts.Provider`) and adapters
  (`compressor.Provider`) are interface-only contracts wired through job
  runners or service providers, never branches in the prompt pipeline. Removal
  conditions live in [docs/temporary-code.md](docs/temporary-code.md).

## Repository layout

- `server/` — Go backend; `main.go` is wiring only. Packages split by domain
  (auth, space, httpapi, storage, api, scroll, chat, character, universe,
  lorebooks, promptbook, compressor, image, tts, ...). See the subsystem index
  below rather than a per-file inventory.
- `webui/` — Vite + Lit single-bundle SPA (`default/` is the active UI); child
  windows resolve via `?window=`, served statically by `httpapi.MountStatic`.
- `defaults/` — shipped strict JSON/JSONC configs (`configs/`), instruction and
  template definitions (`defines/`), and bundled universe/character cards.
  Runtime overrides live under `<data>/defaults/configs/`.
- `companion/` — optional Python LLMLingua-2 sidecar (`127.0.0.1:8099`),
  installed with `-companion-setup*` and supervised when
  `app.companion.autolaunch` is true. Never required.
- `packaging/` & `builds/` — deployment assets and build outputs.
- `docs/` — working documentation: `subsystems/`, `generated/`, `plans/`,
  `archive/`.

## Subsystem index

| Page | Owns |
|---|---|
| [docs/subsystems/data.md](docs/subsystems/data.md) | Storage tiers, migrations, snapshots and staged restore |
| [docs/subsystems/providers.md](docs/subsystems/providers.md) | APIs, connections, protocols, tokenizers, secrets |
| [docs/subsystems/chat.md](docs/subsystems/chat.md) | Sessions, turns, drafts/variants, party turns, branching, search |
| [docs/subsystems/prompting.md](docs/subsystems/prompting.md) | Scroll windowing, lorebook engine, macros, regex, compression |
| [docs/subsystems/generation.md](docs/subsystems/generation.md) | Job queues, pools, SSE streaming/replay, image pipeline |
| [docs/subsystems/libraries.md](docs/subsystems/libraries.md) | Universes, characters, lorebooks, promptbook, quick replies, bundles |
| [docs/subsystems/http.md](docs/subsystems/http.md) | Routes, middleware, error sentinels, static hosting |
| [docs/subsystems/security.md](docs/subsystems/security.md) | Auth, sessions, profile spaces, admin controls |
| [docs/subsystems/ui.md](docs/subsystems/ui.md) | WebUI shell, state stores, workers, menus, mobile/PWA |
