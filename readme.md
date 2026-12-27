# Chronicles Decree

Chronicles Decree is a chat app for long stories and roleplay with language models. It runs on your own computer, opens in the browser, and keeps your chats and cards in a local folder. You bring the model: a key for a provider, or a model program on your own machine.

> **In development, before 1.0.** It is usable today, but it changes often and data formats can change between versions. A version that cannot read older data says so and leaves the data as it is.

## Why Chronicles Decree?

- **One card for any size of story.** A universe card holds a single character, a scene or a whole world: instructions, scenarios with their own greetings, whole characters, lore, rules, pictures and tracked values. SillyTavern cards can be imported.
- **Long chats stay affordable.** Many providers charge less for a prompt start they have seen before. The app keeps the start of the prompt the same from turn to turn and rebuilds only the end, so lore, tracked values and instructions stay fresh without giving up that discount.
- **Long chats keep their memory.** Recent turns are sent in full, older ones compressed or as summaries, shared out over the context size you set.
- **A cast, not one voice.** Party characters can answer beside a narrator, or you chat with them as equals without one. Each can use its own model.
- **One app instead of many add-ons.** Lorebooks, regex rules, commands, pictures, speech, guided writing, search and backups come with it and work on the same data.
- **Your screen, your layout.** Chats, panels and editors open side by side or in windows of their own, also on another monitor, and stay in sync.
- **Yours.** Everything is stored locally, and the app has no telemetry. It works for one person without a password, or for several with accounts.

Jump to: [Features](#features) | [Install](#install) | [Privacy](#privacy-and-remote-access) | [How it works](#how-it-works) | [Documentation](#documentation) | [License](#license)

---

## Features

### Models and connections

- **Providers:** OpenRouter, NanoGPT, Anthropic, OpenAI, DeepSeek, xAI, Google Gemini and more are ready to pick, and so is any other OpenAI-compatible address. A ChatGPT plan can pay for chats through OpenAI's own sign-in ([list](server/docs/provider-presets.md), [ChatGPT plan](server/docs/chatgpt-plan.md)).
- **On your own computer:** KoboldCpp, llama.cpp, LM Studio, Ollama, TabbyAPI and text-generation-webui.
- **A model for each job:** the story, party members, pictures, guided writing and speech can each use their own connection.
- **Side by side, within your limits:** when a provider refuses, the app waits, retries and lowers its pace, then speeds up again ([generation](server/docs/generation.md)).
- **Usage:** tokens, cache hits, cost and timing of every call, to compare with the provider's own records ([usage](server/docs/usage.md)).

### Cards and settings

- **Universe cards:** instructions that can be switched on or off, scenarios, characters, lorebook, regex rules, gallery and tracked state ([writing cards by hand](server/docs/card-format.md)). Characters can bring their own instructions, rules and values too ([character parts](server/docs/character-parts.md)).
- **Ten universes to start with,** from a plain assistant to adventure, mystery and a tabletop game.
- **Guided writing:** turns a short brief into a universe, scenarios, greetings, a character or a lorebook that you review before saving. A lorebook can also be drawn from web pages and documents ([guided](server/docs/guided.md)).
- **Promptbook, quick replies and regex:** reusable instructions, text snippets with a `/shortcut`, and rules that change the request, the reply or only the display.
- **Settings in layers:** shipped defaults, then your profile, then the chat ([configuration](server/docs/configuration.md)).

### Lorebooks

- **Triggers:** an entry can be always on, or fire by keyword, by relevance to the text, every few turns, or by chance, and entries can trigger each other. Each entry says where it may appear: the story, the party, or the universe.
- **Relevance:** word statistics find what keywords miss; an embedding model can be added.
- **Limits:** lore has a cap as a share of the context. Entries marked "ignore budget" always go in when they trigger.
- **Starred notes:** quick notes for one chat, built on the same entries ([lore](server/docs/prompting-lore.md)).

### Party

- **Narrative:** members speak beside the narrator when their triggers fire, while they are in the scene, or when you ask them, and the universe can react afterwards ([party](server/docs/party.md)).
- **Free-form:** you and the characters talk as equals, without a narrator. They answer you and each other until you pause or join in ([free-form party](server/docs/party-chat.md)).

### Pictures and speech

- **Pictures in the story:** made with `/image`, by the model, or every few replies, with versions, limits and galleries. They come from a provider or from Automatic1111, Forge, SD.Next, ComfyUI, SwarmUI or KoboldCpp ([images](server/docs/images-media.md), [picture programs](server/docs/picture-programs.md)).
- **Expressions and backgrounds:** a character's picture can follow the feeling of each reply, and the picture behind the chat can follow the place ([expressions](server/docs/expressions.md), [backgrounds](server/docs/backgrounds.md)).
- **Speech:** replies are read aloud by a speech connection or the browser's voices, with a voice for each speaker, and the browser can take dictation ([speech](server/docs/speech.md)).

### Commands and tracked state

- **Tracked state:** a card can track values such as stats or an inventory. Replies update them through commands, the current values return to the prompt every turn, and a card can bring its own layout to show them ([extensions](server/docs/extensions.md), [card layout](server/docs/card-layout.md)).
- **Commands:** slash commands, quick replies and rules on the reply run without another call to the model and can use [conditions and arithmetic](server/docs/command-expressions.md) ([commands](server/docs/actions.md)).
- **Choices:** the model can offer answers as buttons under its reply; typing your own always works ([choices](server/docs/choices.md)).

### Library and sharing

- **Branch or go back:** continue from any turn in a copy of the chat, or take the same chat back to an earlier message.
- **Import and export:** universes, characters, lorebooks, promptbook entries, connections and chats, or your whole profile in one file. Cards can also be imported from a link. Shared files never hold your keys; only the profile file can, when you ask for it ([libraries and sharing](server/docs/libraries-sharing.md)).
- **Backups:** made and restored in the app ([storage](server/docs/storage.md)).

### Look and windows

- **Made for reading:** several color sets, each light and dark.
- **Simple first:** common controls are in view, and every other setting stays reachable. The browser must support SharedWorker.

---

## Install

There are no ready-made downloads yet, so the app is built from source. Afterwards it is one folder with one program to start.

### Build, package & run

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

---

## Privacy and remote access

- **Local-First Data:** Chats, cards, media, and databases stay in the configured data directory. Story content is sent only to the providers and programs you connect. Model metadata is cached locally from a periodic snapshot refresh (24h TTL; failed refreshes keep the prior cache).
- **Accounts & Sessions:** single-user mode is the default; multi-user mode adds accounts, hashed invitations, and admin controls. Passwords use PBKDF2-SHA256 with per-password salt; sessions use short-lived HttpOnly SameSite cookies with rotating refresh tokens (replay outside a grace window revokes the session family); sensitive actions can require password step-up; verification attempts are throttled.
- **Secrets at Rest:** provider credentials are write-only and encrypted per profile with AES-256-GCM using a per-profile key file. Secret listings expose only metadata, and deleting a secret or API row is refused while referenced. Backups include the session signing key and profile secret keys, so store backups privately.
- **Remote Access:** the server listens on `127.0.0.1:8080` by default. Static UI files load without a session, while every API call authenticates. To open the app on your phone or another computer, set a password and use Settings > Admin > Other devices: it sets up a trusted HTTPS address with a free DuckDNS name, your own domain (Cloudflare or deSEC), or Tailscale, and opens no port to the internet ([home access](server/docs/home-access.md)). Your own tunnel or reverse proxy works too. Set a password first: a proxy on the same machine can make every visitor look local. For an HTTPS proxy or tunnel on the same machine, add `127.0.0.1` to `http.trusted_proxies`, or browser changes are rejected as cross-origin. See [server/docs/security.md](server/docs/security.md).

---

## How it works

### Prompt and memory (ScrollCache)

- **Order:** a prompt is built in a fixed order: instructions, cards and baked lore first, then the story, then what changes every turn, with the newest message last. There is no table of loose anchors to maintain.
- **Cached start, fresh end:** the first part stays the same from turn to turn, so the provider can read it from its cache. The end is rebuilt for every request, so instructions, triggered lore and tracked state stay next to the newest message.
- **Append or rebuild:** new turns and newly triggered lore are added behind the cached part. A full rebuild happens only for a reason, such as an edit, an expired cache, a number of turns, or a full context.
- **Budgets:** instructions and the newest message always fit or the request fails with an error that names what is too large; instructions are never cut. Recent rounds come next, then lore up to its cap, and the rest is shared between older turns in full, compressed turns and summaries. Simple mode picks the shares from the context size, the Traditional preset sends plain history only, and Advanced takes shares by hand.
- **Compression:** older chat turns are shortened in the background by LLMLingua-2, in the companion or in the browser, or by a model of your choice. Until a turn is compressed its original text is used. Lore and cards are only compressed on request and with a review.
- **COT as summary:** with the shipped split, the model opens each reply with a short `<preplan>` block (place, people, what happens, changes). A rule hides it from the reply and keeps it as that turn's summary. The Traditional preset does without it.
- **Recall and search:** old turns can be found with full-text search. Quoting them in the prompt, marked as past, is optional and off by default.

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

### Parts of the system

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

### Good to know

- **Set Context Size Explicitly:** Every connection must have a positive context size (or the chat must set one); there is no hidden fallback constant. The resolved max context window drives scroll budgets, trimming, and token counting. Model metadata is informational only.
- **Central Thread Model:** A chat is built around one primary narrative stream (the scene/primary assistant). Party members and universe follow-ups are extra stages inside the same operation; they never open or advance a turn.
- **Connections and Caching:** Cache identity is base URL + secret account + model + cache-affecting option variant, not the connection row id. When two connections differ only in cache-affecting options or model, name them distinctly (for example `Model Normal` and `Model Creative`). Switching connection identity selects a new cache entry; a rebuild drops the stored response-id chain.

---

## Documentation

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
