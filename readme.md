# Chronicles Decree

Chronicles Decree is a chat app for long stories and roleplay with language models. It runs on your own computer, opens in the browser, and keeps your chats and cards in a local folder. You bring the model: an API key for a provider, or a model program on your own machine.

- **One card for any size of story:** a universe card holds a single character, a scene or a whole world, with scenarios, greetings, characters and lore.
- **A party beside the narrator:** other characters can answer in the same turn, each with its own model if you like.
- **Made for long chats:** older turns are compressed or summarized, and the prompt is ordered so that providers can reuse their cache, which lowers cost.
- **Several windows:** open chats, panels and editors side by side or on another monitor; they stay in sync.
- **Also built in:** pictures, speech, tracked stats, import of SillyTavern cards, and accounts for sharing one server.

> **Status:** pre-1.0, with no ready-made downloads yet: [build it from source](#build-package--run). Data formats may still change between versions; a database the server cannot read stops with an error instead of being changed silently.

Jump to: [Install](#installation--security) | [Features](#key-features) | [How it works](#core-design--architecture) | [Privacy](#privacy--remote-access) | [Documentation](#where-the-documentation-is)

---

## Core Design & Architecture

### Why Chronicles Decree?

Chronicles Decree avoids fragmented plugin ecosystems in favor of a unified foundation, engineered to keep long-form narratives fast, affordable, and coherent without giving up flexibility.

- **One Flexible, Scope-Agnostic Card:** A single Universe Card shape covers a 1-on-1 character chat, a focused scene, or a full world simulation. A card carries instructions and post-instructions, selectable **scenarios** (each with its own instructions, greetings, image style, and post text), optional lorebook/regex/tags, full characters that can join the party, a gallery, and declarative card extensions. Traditional character cards generalize into this hierarchy instead of a separate card type; a character sheet is also reusable as the user's persona.
- **Built-In Cache Stability (ScrollCache):** Most frontends cache well until a sliding window shifts or a dynamic lore injection changes the middle of the prompt, invalidating the whole prefix. ScrollCache structures every payload as a **cached prefix** (static blocks + scroll blocks + request-rule revision) plus a **volatile tail** that is rebuilt per request and never hashed. Prefix reuse is shared only when the prefix hash matches, so dynamic state (transient lore, extension values, current message, post instructions) never busts the cache. Between deliberate rebuilds, new turns and triggered lore are only appended behind the prefix, and compressed/summary buckets keep long sessions inside the connection's context window.
- **Two-Tier Memory That Prevents Context Bloat:** Recent rounds stay verbatim in the prompt; older rounds are compressed; the oldest residual occupies a summary head. Compression and summaries are separate from scroll bucket settings: a bucket set to zero never sends stored compressed or summary text. Summaries come from the model itself (the shipped `<preplan>` rule) or from commands.
- **Decoupled Multi-Connection Routing:** Main narration, each party member, grouped party turns, universe follow-ups, image prompt-writing, and guided generation can each resolve a different connection. Connections bind a model, options, tokenizer, context size, and scroll/party behavior; APIs carry endpoint, protocol, auth, and concurrency. Shared provider identity lets party and follow-up calls reuse the chat prefix, while specialized profiles get their own cache entries instead of overwriting the scene chain.
- **Cohesive Story Tools Built In:** Lorebooks, request/response regex, promptbook supplements, quick replies, a per-chat party roster, a card extension store, background image generation with variants and entity galleries, chat branching, full-text history search, portable sharing bundles, guided artifact generation, and payload previews all share one data model and one server instead of third-party extensions.
- **Local-First & Multi-User Ready:** Stories, cards, media, and databases stay in a local data directory. One installation can run in single-user mode (default) or multi-user mode with accounts, invitations, isolated profile spaces, step-up authentication, and admin controls.

### System Topology

```text
Browser UI (Vue 3 + Nuxt UI; Pinia; one SharedWorker sync host -> Dexie mirror + outbox)
  |  REST + HTTP streaming (POST text/event-stream; seq ids; Last-Event-ID; idempotency keys)
  v
Go server (chronicles) ---> provider HTTP APIs (chat, images, models)
  |                      \-> optional Node.js companion (loopback LLMLingua-2)
  v
SQLite tiers: App_Core.db + users/<id>/profile.db + users/<id>/chats/Chat_<id>.db
```

- **Server:** Go API server owning REST resources, resumable LLM streams, the three SQLite tiers, backup/restore, the generic namespaced UI-state datastore, and a generic static host for UI theme folders. It is UI-agnostic: the primary UI is a separate project, and alternative UIs share only the HTTP contract (starting with `GET /capabilities`).
- **Interface:** the primary UI project (`ui/nuxtui/`) is built with Vue 3.5, strict TypeScript, Vite, Vue Router, Pinia, Dexie 4, RxJS/VueUse, Zod, Nuxt UI v4, and Tailwind CSS v4 (light/dark only theme tokens). One SharedWorker per origin owns transport, outbox drain, SSE stream consumption, Zod validation, and Dexie writes; tabs and popout windows are identical peers reading shared documents through `liveQuery`. Views can always rebuild from REST/state snapshots; stream deltas are materialized once in the shared client DB as documents (rows, live turn, jobs). See [ui/nuxtui/docs/functional-spec.md](ui/nuxtui/docs/functional-spec.md) and [ui/nuxtui/docs/blueprint.md](ui/nuxtui/docs/blueprint.md).
- **Companion (Optional):** Node.js sidecar serving LLMLingua-2 prompt compression over a loopback HTTP API. The server supervises it asynchronously and compresses later when it is absent or not ready; its absence never blocks server boot. See [companion/README.md](companion/README.md) and [server/docs/companion.md](server/docs/companion.md).
- **Storage:** three isolated SQLite tiers with one owning manager and one handle per file (WAL mode, foreign keys, busy timeout, immediate write transactions): system `App_Core.db` (accounts, sessions, invitations, system config), profile `users/<id>/profile.db` (profile config, libraries, entities, card extension definitions, secrets, media index, UI state), and per-chat `users/<id>/chats/Chat_<id>.db` (settings, rows/log, chat lorebook, party roster, images, favorites/starred, search index, extension store data). Each tier versions its own schema and fails loudly on a newer schema. See [server/docs/storage.md](server/docs/storage.md).
- **Streaming & actions:** LLM work is submitted as queued actions to per-owner FIFO queues (`POST /chats/{id}/actions`, `POST /characters/{id}/actions`, `POST /guided/actions`) with required `Idempotency-Key` headers. Each job exposes one ordered, resumable SSE log with monotonic `id:` sequence numbers, `Last-Event-ID` resume, a `snapshot` event on gaps, and exactly one terminal event. Cancel is a queued action; a dropped connection never cancels work. See [server/docs/streaming.md](server/docs/streaming.md) and [server/docs/http-api.md](server/docs/http-api.md).

### Recommendations & Notes

- **Set Context Size Explicitly:** Every connection must have a positive context size (or the chat must set one); there is no hidden fallback constant. The resolved max context window drives scroll budgets, trimming, and token counting. Model metadata is informational only.
- **Central Thread Model:** A chat is built around one primary narrative stream (the scene/primary assistant). Party members and universe follow-ups are extra stages inside the same operation; they never open or advance a turn.
- **Connections and Caching:** Cache identity is base URL + secret account + model + cache-affecting option variant, not the connection row id. When two connections differ only in cache-affecting options or model, name them distinctly (for example `Model Normal` and `Model Creative`). Switching connection identity selects a new cache entry; a rebuild drops the stored response-id chain.

---

## Installation & Security

### Build, Package & Run

Release bundles, archives, Linux installer/systemd units, and the container asset are assembled by root `scripts/` + `packaging/`; see [packaging/README.md](packaging/README.md) for installer flags, container usage, and env/flags precedence, and [server/docs/tooling.md](server/docs/tooling.md) for the build contract.

Prerequisites for building from source:

- Go 1.27.3 or newer (the version in [server/go.mod](server/go.mod)).
- Node.js 22.12 or newer (CI uses 22) with npm.
- PowerShell 7 for the `.ps1` scripts, or bash for the `.sh` scripts.

The build scripts do not install UI dependencies. On a fresh clone, and after the lockfile changes, run this once from the repository root:

```sh
cd ui/nuxtui
npm ci
cd ../..
```

1. **Build release bundles:** from the repository root, run `scripts/build.ps1` (or `scripts/build.sh`). It builds the primary UI (`ui/nuxtui/`, base `/`), cross-builds `chronicles` for `linux-amd64` and `windows-amd64` with version `git describe --tags --always --dirty` (or `-Version`/`--version`), verifies the stamped binary version, and assembles `dist/<os>-<arch>/` containing the binary, `VERSION`, `defaults/` (copy of `server/defaults/`), `themes/nuxtui/`, `companion/` sources/setup scripts, and platform overlay files from `packaging/<os>/` (`install.sh`, `chronicles.service` on Linux). Pass `-Target <os>-<arch>` / `--target` to build one target.
2. **Create archives:** run `packaging/archive.ps1` or `packaging/archive.sh` to wrap each bundle into `dist/chronicles-<version>-<os>-<arch>.tar.gz` (Linux) or `.zip` (Windows) with one top-level `chronicles-<version>-<os>-<arch>/` folder.
3. **Run a bundle:** from `dist/<os>-<arch>/`, run `./chronicles` (`./chronicles.exe` on Windows); unset paths resolve next to the executable (`data/`, `defaults/`, `themes/`). Every flag has a `CHRONICLES_*` environment equivalent, and flags win; the list is in [packaging/README.md](packaging/README.md#env-and-flags-precedence). The default listen address comes from shipped app defaults (`127.0.0.1:8080`).
4. **Linux install (systemd):** extract `chronicles-<version>-linux-amd64.tar.gz` and run `sudo ./install.sh`; `--check` validates the bundle and `VERSION`/`-version` without changes, `--dry-run` prints planned actions and the rendered unit. It creates the `chronicles` service user, installs to `/opt/chronicles`, prepares `/var/lib/chronicles` (`0700`), and installs/enables `chronicles.service`.
5. **Docker server:** on an always-on Linux machine, start the app with the compose file; setup, HTTPS, backup and update are in [packaging/container/README.md](packaging/container/README.md).
6. **Optional companion:** with Node.js 20+ installed, run `install_companion.cmd` (Windows) or `./install_companion.sh` from the bundle, or `chronicles -companion-setup`; a running server picks it up; see [companion/docs/setup.md](companion/docs/setup.md) and [companion/README.md](companion/README.md). Without it, turns can still be compressed in the browser or by a model.
7. **Check a change:** `scripts/verify.ps1` (or `.sh`) runs the server and UI checks. The browser tests are separate: `cd ui/nuxtui && npm run smoke:browser` (against a mock server; once before: `npx playwright install chromium`) and `npm run smoke:real` (against the built server).

Open the listen URL printed in the log and create the first account. From another machine, or through a container port, the setup page asks for the setup code printed in the server log and for a password.

### Development

From `ui/nuxtui/`, after `npm ci`:

- `npm run dev` starts the Vite dev server (by default `http://localhost:5173`) with an in-memory mock of the API. It does not start or proxy to the Go server, and mock data is lost on restart.
- `npm run verify` runs the UI type check, tests, static checks, build, and mock smoke.

To try the UI against the real server, build a bundle for your platform (for example `scripts/build.ps1 -Target windows-amd64`, or `scripts/build.sh --target linux-amd64`) and run the binary from `dist/<os>-<arch>/`.

### Privacy & Remote Access

- **Local-First Data:** Chats, cards, media, and databases stay in the configured data directory. Story content is sent only to the LLM/image provider APIs you configure. Model metadata is cached locally from a periodic snapshot refresh (24h TTL; failed refreshes keep the prior cache).
- **Accounts & Sessions:** single-user mode is the default; multi-user mode adds accounts, hashed invitations, and admin controls. Passwords use PBKDF2-SHA256 with per-password salt; sessions use short-lived HttpOnly SameSite cookies with rotating refresh tokens (replay outside a grace window revokes the session family); sensitive actions can require password step-up; verification attempts are throttled.
- **Secrets at Rest:** provider credentials are write-only and encrypted per profile with AES-256-GCM using a per-profile key file. Secret listings expose only metadata, and deleting a secret or API row is refused while referenced. Backups include the session signing key and profile secret keys, so store backups privately.
- **Remote Access:** the server listens on `127.0.0.1:8080` by default. Static UI files load without a session, while every API call authenticates. To open the app on your phone or another computer, set a password and use Settings > Admin > Other devices: it sets up a trusted HTTPS address with a free DuckDNS name, your own domain (Cloudflare or deSEC), or Tailscale, and opens no port to the internet ([home access](server/docs/home-access.md)). Your own tunnel or reverse proxy works too. Set a password first: a proxy on the same machine can make every visitor look local. For an HTTPS proxy or tunnel on the same machine, add `127.0.0.1` to `http.trusted_proxies`, or browser changes are rejected as cross-origin. See [server/docs/security.md](server/docs/security.md).

---

## ScrollCache & Memory

- **Order:** a prompt is built in a fixed order: instructions, cards and baked lore first, then the story, then what changes every turn, with the newest message last. There is no table of loose anchors to maintain.
- **Cached start, fresh end:** the first part stays the same from turn to turn, so the provider can read it from its cache. The end is rebuilt for every request, so instructions, triggered lore and tracked state stay next to the newest message.
- **Append or rebuild:** new turns and newly triggered lore are added behind the cached part. A full rebuild happens only for a reason, such as an edit, an expired cache, a number of turns, or a full context.
- **Budgets:** instructions and the newest message always fit or the request fails with an error that names what is too large; instructions are never cut. Recent rounds come next, then lore up to its cap, and the rest is shared between older turns in full, compressed turns and summaries. Simple mode picks the shares from the context size, the Traditional preset sends plain history only, and Advanced takes shares by hand.
- **Compression:** older chat turns are shortened in the background by LLMLingua-2, in the companion or in the browser, or by a model of your choice. Until a turn is compressed its original text is used. Lore and cards are only compressed on request and with a review.
- **Scene tracking:** shipped defaults ask the model to open with a short `<preplan>` block (place, actors, changes, time). A rule hides it from the reply and stores it as that turn's summary; edit or disable the rule to change this.
- **Recall and search:** old turns can be found with full-text search, and optionally be recalled into the prompt, marked as past.

```mermaid
flowchart LR
    subgraph Prefix["Cached part"]
        direction TB
        S["Instructions, example, promptbook, scenario, party cast, baked lore"]
        H["Summaries, compressed turns, older and recent turns"]
        S --> H
    end
    subgraph Tail["Rebuilt every request"]
        direction TB
        T["Newest turns with triggered lore, tracked state, post instructions, newest message"]
    end
    Prefix --> Tail -->|"Send"| LLM["LLM provider"]
```

Details: [prompting](server/docs/prompting.md), [budgets and rebuilds](server/docs/prompting-scroll.md), [cache](server/docs/prompting-cache.md), [compression](server/docs/companion.md).

---

## Key Features

### Connections & Providers

- **APIs and connections:** an API holds the address, protocol and key; a connection adds the model and its settings. Several connections can share one API. Protocols: OpenAI-compatible, OpenRouter, NanoGPT and KoboldCpp, including models on your own computer ([providers](server/docs/providers.md)).
- **Different models for different jobs:** main replies, party members, images, guided generation and speech can each use their own connection.
- **Parallel calls:** calls run side by side up to the limits you set. When a provider refuses, the app waits, retries and lowers its pace, then speeds up again ([generation](server/docs/generation.md)).
- **Usage:** tokens, cache hits, cost and timing are recorded per call, to compare with the provider's own records ([usage](server/docs/usage.md)).

### Universe Cards & Settings

- **One card format:** instructions that can be switched on or off, scenarios with their own greetings, whole characters, lorebook, regex rules, gallery and tracked state ([writing cards by hand](server/docs/card-format.md)).
- **Settings in layers:** shipped defaults, then your profile, then the chat. An empty setting inherits, and clearing one restores the inherited value ([configuration](server/docs/configuration.md)).
- **Promptbook, quick replies and regex:** reusable instruction blocks, text snippets with a `/shortcut`, and rules that change the request, the reply or only the display.

### Lorebooks

- **Triggers:** an entry can be always on or fire by keyword, by text similarity, every few turns, or by chance, and entries can trigger each other. Each entry says which prompts it may appear in: your chat, the party, or the universe.
- **Limits:** lore has a cap as a share of the context. Entries marked "ignore budget" always go in when they trigger.
- **Starred notes:** quick notes for one chat, built on the same entries ([lore](server/docs/prompting-lore.md)).

### Party

- **Characters that speak beside the narrator:** members reply by trigger, by toggle, while they are in the scene, or when you ask them. They answer one by one or in one grouped call, and the universe can react afterwards.
- **Part of the turn:** members never open a turn of their own. Each can have its own connection and instructions ([party](server/docs/party.md)).

### Images, Speech & Commands

- **Images:** generated in the chat with `/image`, by the model, or every few replies, and placed in the timeline with variants. Characters and universes have galleries ([images](server/docs/images-media.md)).
- **Speech:** replies can be read aloud by a speech connection or by the browser's voices, and the browser can take dictation ([speech](server/docs/speech.md)).
- **Commands:** slash commands, quick replies and rules on the reply run once and never wait for the model. They set summaries, tracked state, images, expressions and reply choices, with [conditions and arithmetic](server/docs/command-expressions.md) ([commands](server/docs/actions.md)).

### Guided Generation & Tracked State

- **Guided generation:** turns a short brief into a universe, scenarios, greetings, a character or a lorebook that you review before saving ([guided](server/docs/guided.md)).
- **Tracked state:** a card can declare data to track, such as stats or an inventory. Replies update it through commands, the current values return to the prompt every turn, and it never changes the chat itself ([extensions](server/docs/extensions.md)).

### Windows & Appearance

- **Any surface, anywhere:** chats, panels and editors open in a side panel, a dialog, a page or their own browser window, and all windows stay in sync.
- **Simple first:** common controls are in view, and every other setting stays reachable. Light and dark themes. The browser must support SharedWorker.

### Library, Branching & Sharing

- **Branching:** continue from any turn in a copy of the chat, with its party, lore, state and images. The original stays as it is.
- **Sharing:** export and import universes, characters, lorebooks, promptbook entries, connections and chats. Secrets are never included. SillyTavern character cards can be imported ([libraries and sharing](server/docs/libraries-sharing.md)).
- **Backups:** admins can create backups and restore them from the app ([storage](server/docs/storage.md)).

---

## Where the documentation is

Each project keeps its own design docs in its own folder. Every page says what its part is for, the rules it keeps, and how it works today.

| Looking for | Go to |
|---|---|
| Design principles, product decisions and their reasons | [docs/DESIGN.md](docs/DESIGN.md) |
| How the parts fit together | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| **Prompt building (scroll)**: order, budgets, cache, lore | [prompting](server/docs/prompting.md) (start here), [prompting-scroll](server/docs/prompting-scroll.md) (budgets and rebuilds, the main rules), [prompting-cache](server/docs/prompting-cache.md), [prompting-lore](server/docs/prompting-lore.md), [prompting-blocks](server/docs/prompting-blocks.md) |
| **Writing cards by hand**: every field, storage, regex rules | [card-format](server/docs/card-format.md) |
| Every other server part (chat, party, generation, images, providers, storage, ...) | [server/docs/index.md](server/docs/index.md) |
| The interface: behavior, layout, look, sync | [functional-spec](ui/nuxtui/docs/functional-spec.md), [design-rules](ui/nuxtui/docs/design-rules.md), [information-architecture](ui/nuxtui/docs/information-architecture.md), [surface-composition](ui/nuxtui/docs/surface-composition.md), [design-system](ui/nuxtui/docs/design-system.md), [blueprint](ui/nuxtui/docs/blueprint.md) |
| The compression companion | [companion/README.md](companion/README.md) |
| What is planned or open | [docs/plans/PLAN.md](docs/plans/PLAN.md), [docs/plans/backlog.md](docs/plans/backlog.md) |
| Terms, folder layout | [docs/glossary.md](docs/glossary.md), [docs/layout.md](docs/layout.md) |
| Generated lists (routes, database, defaults, tests) and card examples | [docs/generated/](docs/generated/) |
| What changed, by day | [docs/changelog/](docs/changelog/), older days in [docs/archive/changelog/](docs/archive/changelog/) |
| Docs from before the December 2026 rebuild | `git show a634dc28^:docs/<path>` |

---

## License

[AGPL-3.0](LICENSE): anyone may use, change and share the app. Whoever shares a changed version, or lets others use one over a network, must offer them its source under the same license. Code and data by others: [third-party notices](server/THIRD_PARTY_NOTICES.txt).

---

## Plans

What is being worked on is in [docs/plans/PLAN.md](docs/plans/PLAN.md); open points and ideas are in [docs/plans/backlog.md](docs/plans/backlog.md).
