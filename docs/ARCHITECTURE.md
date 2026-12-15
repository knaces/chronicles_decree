# Architecture

**Status:** current (Tier 1). Topology, dependency direction, storage tiers, config scope chain, request lifecycle, and global ownership only. Contracts: [subsystems/](subsystems/); facts: [generated/](generated/); overview: [readme.md](../readme.md); commands: [AGENTS.md](../AGENTS.md).

Chronicles Decree ("ScrollCache Engine") is an LLM roleplay/chat platform: one CGo-free Go binary serves the REST/SSE API and built UI folders (one folder per UI id; the server never parses UI routes), persists state in SQLite, and can supervise an optional Python LLMLingua-2 sidecar; breaking changes are allowed until 1.0. Layout: `server/` backend (`main` is wiring), `webui/` Lit SPA, `defaults/` shipped JSON/JSONC, `companion/` optional sidecar, `packaging/` and `builds/` deployment assets.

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

- The browser holds no database copy; values arrive through `GET /defaults` and the REST API, windows sync over `BroadcastChannel` plus REST id verification, an open chat follows one chat-wide sync stream (`epoch`/`seq`) for current-turn text, and a cross-window app intent (`APP_INTENT`: turn jump) is applied by the master alone, which drops a chat it is not showing.

## Package split and dependency direction

`storage` is the only package that imports `database/sql`; it owns handle lifecycle and typed repositories (`json.RawMessage` config blobs).
Domain managers own types, validation, and business rules; `storage` never imports a domain package, so cycles are structurally impossible.

```text
httpapi  -->  managers (chat, api, universe, character, lorebookmgr, ...)  -->  storage
chat     -->  api, scroll, character, universe
scroll   -->  tokenizer, compressor, lorebooks, promptbook
api      -->  regex  (pre/post transforms at the transport boundary)
```

- **Strict rule:** nothing imports `httpapi`; `main` only wires managers and the server; `notify.Bus` is the one in-process invalidation channel.
- **One mechanism:** prefer extending one mechanism with several consumers over keeping two copies in sync; profile and chat overrides share one sparse-patch merge (`sparse` / `chatsettings`).

## Storage tiers

| Tier | File | Owns |
|---|---|---|
| System | `App_Core.db` | Accounts, login families/tokens, invites, system config |
| Profile | `users/<id>/profile.db` | APIs/connections/secrets, libraries, universes, characters, media index, prompt defaults, per-UI `ui_state` |
| Chat | `users/<id>/chats/Chat_<id>.db` | Settings, chatlog, lorebook, party roster, images, favorites, FTS index |

Three isolated tiers; each owns its own `schema_version` and changes only by appended migrations (owner: [data.md](subsystems/data.md)); every handle opens with WAL and pragmas on the DSN, `SetMaxOpenConns(1)`, and closes lazily when idle, and cross-tier references are explicit ids with only `universe_character` cascading.

## Configuration scopes

Runtime values resolve strictly broad to narrow: `application -> profile -> profile domain (connection/card/scenario) -> local (chat/request)`; every runtime setting has one owner, the model is [configuration.md](subsystems/configuration.md), the key matrix is [configuration-owners.md](subsystems/configuration-owners.md), and shipped `defaults/` JSON/JSONC is strict (unknown keys or guided templates fail startup).

## Request, write, and invalidation lifecycle

1. **HTTP edge:** `Wrap` (recover, request id, headers, log) -> route -> auth/space guard -> strict JSON decode -> manager call -> `apperr` status mapping.
2. **Transactions and reads:** chat mutations serialize through a striped per-chat lock; writes use one `storage` transaction and multi-statement reads use `BeginRead` / `BeginChatRead`.
3. **Invalidation:** each profile space owns one `notify.Bus`; managers publish `KindCharacters`, `KindPromptbook`, `KindUniverses`, `KindProfile`, `KindConnections`, or `KindLorebook` after commit, and `scroll.Manager.Subscribe` is the sole subscriber.

## Core invariants

- **One writer per concern:** only `storage` writes SQL, only `httpapi` decodes HTTP bodies, only `api` speaks provider protocols, only `scroll` owns prompt order and budgets.
- **Commit before notify:** no event leaves a manager before its transaction commits; per-chat locks are never held across provider calls.
- **Extension seams:** stubs such as `tts.Provider` and adapters such as `compressor.Provider` are interface contracts wired through job runners, never branches in the prompt pipeline.
- **Temporary markers:** every `TODO`/`FIXME`/`XXX`/`HACK` names what is temporary and when it can be removed; the live list is [generated/temporary-code.md](generated/temporary-code.md).
- **Version policy:** the build version is stamped from `git describe` and packaged `VERSION`/`-version` must match; schema tiers version independently; at 1.0 migrations, previous-format import, and operator backup/restore become release gates.
- **React theme pipeline:** `theme/active` row -> `UiConfig` -> `buildMantineTheme` + CSS-variable resolver + `<style id="ui-tokens">`; layer order `mantine, mantine-window, mantine-border-animate, ui-base, ui-components, ui-overrides`; only `design/z-index.ts` owns overlay constants.

## Subsystem index

| Page | Owns |
|---|---|
| [data.md](subsystems/data.md) | Storage tiers, handle lifecycle, migrations, snapshots, staged restore |
| [configuration.md](subsystems/configuration.md) | Scope chain, precedence, seeds, materialization |
| [configuration-owners.md](subsystems/configuration-owners.md) | Per-key owner matrix and second-owner traps |
| [providers.md](subsystems/providers.md) | APIs, connections, protocols, transport, secrets, tokenizer, model catalog |
| [http.md](subsystems/http.md) | Mounting, middleware, decode/errors, route families, static, SSE |
| [security.md](subsystems/security.md) | Auth modes, sessions/rotation, profile spaces, admin |
| [chat.md](subsystems/chat.md) (+ [reply](subsystems/chat-reply.md)) | Sessions, turns, current-turn candidates, party turns, branching, search, reply pipeline |
| [prompting.md](subsystems/prompting.md) (+ [scroll budget/cache](subsystems/prompting-scroll.md), [lore](subsystems/prompting-lore.md)) | Contributor order, payload contract, macros, regex, actions, scroll budgets, lore triggers |
| [generation.md](subsystems/generation.md) | Job queues, pools, SSE replay, image pipeline, media |
| [libraries.md](subsystems/libraries.md) (+ [sharing](subsystems/libraries-sharing.md)) | Universes, characters, lorebooks, promptbook, quick replies, bundles |
| [guided.md](subsystems/guided.md) | Guided scope kinds, templates, schema validation, stepper |
| [ui.md](subsystems/ui.md) (+ [styling](subsystems/ui-styling.md), [editor family](subsystems/ui-editor.md)) | WebUI shell, routing, state modules, child windows, API client, theme tokens, editor shell/draft/guard, settings nav, collections |
