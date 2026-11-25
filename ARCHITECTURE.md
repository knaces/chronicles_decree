# Architecture

**Status:** current (Tier 1). Structure and dependency rules only; subsystem
behavior lives in [docs/subsystems/](docs/subsystems/) and machine facts in
[docs/generated/](docs/generated/). `readme.md` is the conceptual overview and
may lag. `AGENTS.md` holds working rules and commands, not subsystem prose.

Chronicles Decree ("ScrollCache Engine") is an LLM roleplay/chat platform: one
Go binary serves the REST/SSE API and the built Lit web frontend, stores state in
SQLite, and can supervise an optional Python compression companion. It is
unreleased, so breaking changes are allowed and there is no compatibility layer
to preserve.

## Processes and boundaries

```text
browser (Lit SPA, workers)
  |  REST + SSE (HTTP/1.1 or TLS)
  v
chronicles-server  --->  provider HTTP APIs (chat, images, models)
  |                      \-> optional companion: loopback LLMLingua-2
  v
SQLite: App_Core.db + users/<id>/profile.db + Chat_<id>.db
```

- The browser holds no database copy; profile defaults reach it through
  `GET /defaults` (originals/seed values) and resolved views.
- The compression companion is a child process when `app.companion.autolaunch`
  is true; it is never required, and compression always falls back to the
  in-process heuristic. See [docs/subsystems/prompting.md](docs/subsystems/prompting.md).
- Image generation is decoupled from text streaming: it runs as its own job
  kind and reports through job events.

## Status snapshot

Server (Go packages: auth/bootstrap/space/storage/api/tokenizer/secrets/httpapi/universe/chat/scroll/user/promptbook/quickreplies/lorebooks/lorebookmgr/character/identity/defaults/jsonc/chatsettings/media/imageasset/bundle implemented, plus image provider adapters and the TTS stub) supports per-profile auth/spaces, REST CRUD, streaming replies (SSE + replay), the transient turn-group/draft regeneration system, profile-private promptbook supplements, the lorebook trigger engine (consolidated static references + living appends + transient probability notes), character sheets with per-chat party participants, the configuration-driven party turn engine (individual/grouped reactions + universe reaction modes), per-chat starred lorebook entries (a quick-edit shortlist over ordinary lorebook entries, capped at 24), named chats with turn-level branching, queued image generation (two-step textgen + provider, or native multimodal image output), profile quick replies with optional slash shortcuts, dice rolls (`/roll 2d6+3` resolved into the prompt), command-driven reply metadata (`/db`, `/lastreply`, and the optional `<db>` block), and two sharing layers (primary JSON bundles plus optional tar.zst folder archives for universes/characters). Prompt blocks are assembled by one ordered contributor list in `scroll/contributors.go` (cache order pinned by tests), per-chat overrides share one sparse merge (`chatsettings`), and job kinds map to registered runners. WebUI (Vite + Lit) ships a functional shell: setup/login gate (`login-screen`, `state/auth`), landing page vs chat page with `?chat`/`?landing` routing and Back/Forward, context-aware menus (landing + chat) built on the `components/menu/` subsystem (`app-menu`, typed `MenuCommand` dispatch, shared builders) with hover/click nested dropdowns: landing **Generation ▾** first and chat **Global ▾ → Generation ▸** first, then the libraries and **Settings ▾** (sharing `settings-tabs`: tabs + Users for admins, with no Generation row); Search history is the last landing item; selecting a tab opens Settings at the chosen tab (deep-linkable via `?window=settings&tab=`), chat history with edit/reorder and inline image cards, last reply with transient draft carousels/regenerate, prompt bar with `/image` and quick replies, media rail, generation queue, status bar, child windows via BroadcastChannel, and the in-browser compression worker (on by default). Remaining stubs: tts. Optional TLS: `-tls-cert`/`-tls-key` (plain HTTP otherwise; the startup log states the scheme). The WebUI also ships a same-bundle mobile pass (one-pane chat with overlay drawer rails, phone composer, touch targets, compact history rows, a single-line header whose landing menu collapses into one `app-menu` compact accordion trigger, a scrollable landing explorer, and full-height starred/context overlays) and an installable PWA manifest (D-086 resolved 2026-11-20). Update the owning subsystem page as milestones land.

## Repository layout

- `server/` — Go backend; one binary serves both the API and the frontend. Code in `server/src`.
- `server/src/` - packages: `main.go` (wiring only), `auth` (accounts/sessions), `bootstrap` (fresh-start guard), `backup` (data snapshots + staged restore), `space` (per-profile stack), `httpapi` (hosting/routes/SSE/middleware), `storage` (the only `database/sql` importer; schema + versioned migrations + backup snapshots), `api` (api+connections+transport), `modelinfo` (cached LiteLLM model metadata), `regex` (pre/post processing), `tokenizer`, `compressor` (LLMLingua-2), `action` (reply-block tag → parse → dispatch registry), `scroll` (sliding window + prompt contributors), `chatsettings` (per-chat setting keys + sparse override merge), `bundle` (optional tar.zst sharing archives), `lorebooks` (engine), `lorebookmgr` (book/entry CRUD for the three public scopes: user, universe, chat), `promptbook` (user supplements, named to match lorebook), `quickreplies` (profile composer snippets + slash shortcuts), `user` (profile identity/config), `universe` (scenario entry point), `character` (global defs; party *membership* lives in `chat`), `identity` (date-code names, display stripping, slot allocation, fingerprints, version compare), `sparse` (one sparse-patch merge policy for chat settings + profile config), `guided` (scope templates/variables/parsers), `texttemplate` (the `{{NAME}}`/`{{IF FLAG:...}}`/`{{IF UR:...}}` renderer), `chat` (sessions/chatlog/roster/jobs/favorites), `image` (drivers), `media` (generated asset store), `imageasset` (shared entity gallery shape + file ops), `fsutil` (bounded tree/file copy), `tts` (placeholder), `defaults` (JSONC defaults loader), `jsonc` (comment stripper + `<<< >>>` text delimiters), `apperr` (error sentinels), `macros` (`{{user}}`/`{{party}}`/`{{allparty}}`/`{{allnotuser}}`).
- `webui/` — Chronicles UI; `default/` is the default UI folder, `index.html` redirects to it.
- `defaults/` — shipped defaults (JSON/JSONC, strict: an unknown key stops startup with file+key; `<data>/defaults/configs/` may override `app.*`/`user.scroll.*` at runtime, and the generated key reference is `docs/generated/defaults.md`): `defines/` (`instructions.json`: party/universe generation prompts + pacing, image textgen, guided schemas, and the default profile regex/promptbook presets; `guided_universe.txt`/`guided_scenario.txt`/`guided_greeting.txt`: the guided scope templates (`{{NAME}}`, `{{IF FLAG:...}}`, one `{{IF UR:...}}`); `formatting.json`: instruction-grouping delimiters + party post wrap) and `configs/` (`app.json`: listen/port, `sqlite.synchronous`, companion, compression; `scroll.json`: grouping, cache lifecycle, budget); `defaults.LoadDir` deep-merges defines then configs into one document and maps `guided_<scope>.txt` by filename into `user.guided.<scope>.template` (an unknown `guided_*.txt` fails startup). `universe/` (scanned live; each folder is a card) and `character/` (scanned at space open and on `POST /characters/reload`; one folder per sheet, card `<name>.json` preferred with `character.json`/lone-JSON fallbacks, folder name as `source_key`) are shipped assets in the same tree.
- `companion/` — pure-Python LLMLingua-2 compression companion (`compressor_server.py`, loopback HTTP `127.0.0.1:8099`; plain HTTP, no UI — a TLS handshake gets a JSON 400 hint and one warning line, and `GET /` describes the sidecar); separate venv/process, copied into `builds/<target>/companion/` by the packaging scripts (autolaunched by the server when `app.companion.autolaunch` is true). The environment installer lives in the binary (`-companion-setup`, `-companion-setup-check`, `-companion-uv`, `-companion-cuda`; packaged Windows builds also ship `setup-companion.cmd`, a double-click wrapper that needs no PowerShell policy); `companion/setup-windows.ps1` / `setup.sh` are developer conveniences. Interpreter choice is import-checked and shared with startup resolution (`companion.ResolvePython`): `app.companion.python`, then `app.companion.venv`, then `<companion>/.venv`, then launcher/PATH Pythons; `companion.Dir()` is the one script-directory seam and startup logs the script + chosen interpreter. A package ships the source but no venv, so setup is a one-time per-install step; a custom venv needs `app.companion.venv` (or `python`). Backups when Python cannot be installed: uv-managed, portable Python + `app.companion.python`, an external sidecar (WSL/Docker/LAN) via `compressor.server.endpoint`, or no sidecar at all (heuristic + browser worker). A bundled/frozen companion is deferred (D-087).
- `packaging/` — Linux deployment assets: systemd unit, install/uninstall scripts, package README (shipped inside `builds/<target>/`).
- `builds/` — build outputs.
- `docs/` — working documentation: curated guides + `generated/` facts + `archive/` retired material. Start at `docs/README.md`.


## Package split and dependency direction

### Package split (the subsystem rule)

`storage` is the ONLY package importing `database/sql` — handle lifecycle (open/WAL/lazy-close) + raw typed record repos (`APIRecord`/`ConnectionRecord` with `json.RawMessage` config blobs). Domain packages own types/validation/logic and call storage. Storage never imports a domain package → no cycles possible. Dependency direction: `httpapi → managers (chat, api, universe, ...) → storage`; `chat → api, scroll, character, universe`; `scroll → tokenizer, compressor, lorebooks, promptbook`; `api → regex` (pre/post at the transport boundary). Nothing imports httpapi.

## Storage tiers

Three tiers, one schema-version table each, bumped only by appending a
migration (see [docs/subsystems/data.md](docs/subsystems/data.md)):

| Tier | File | Owns |
|---|---|---|
| System | `App_Core.db` | accounts, login families/tokens, invites, system config |
| Profile | `users/<id>/profile.db` | connections/APIs/secrets, libraries, universes, characters, media index, prompt defaults |
| Chat | `users/<id>/chats/Chat_<id>.db` | settings, chatlog, drafts/groups, lorebook, party, images, favorites, FTS index |

Every handle opens with WAL + pragmas on the DSN, `SetMaxOpenConns(1)`, and is
closed lazily when idle. Cross-tier references are explicit; only
`universe_character` cascades. `storage` is the only package importing
`database/sql`.

## Configuration scopes

`application -> profile -> profile domain (selected connection/card/scenario)
-> local (chat/request)`. Every runtime value has exactly one owner; the
inventory and owner matrix is [docs/subsystems/configuration.md](docs/subsystems/configuration.md)
(C0 complete; C1 still decides the seed contract). The scope rules are also
summarized in [AGENTS.md](AGENTS.md) and the plan in
[docs/plans/scoped-configuration.md](docs/plans/scoped-configuration.md).

## Request lifecycle

1. `httpapi.Wrap` (recover, request id, log) -> route -> auth/space guard.
2. Handler decodes strictly, calls a manager, maps errors through `apperr`.
3. Managers (`chat`, `api`, `universe`, `character`, ...) own types and rules
   and call `storage` for rows. Nothing imports `httpapi`.
4. Chat writes go through a striped per-chat lock; multi-row writes are one
   storage transaction. Read-only windows use `BeginRead`/`BeginChatRead`.
5. Managers publish on the change bus after commit; the Scroll subscriber
   decides rebuild vs append.

Reply path: user turn -> `Scroll.ContextWindow` -> one block->message pass
(`chat/prompt`, macros + request regex) -> provider stream -> response regex
-> draft -> party/universe phases -> commit. See
[docs/subsystems/chat.md](docs/subsystems/chat.md) and
[docs/subsystems/generation.md](docs/subsystems/generation.md).

## Prompt payload order (cache contract)

Static (cached) -> Scroll (baked history, summary head, compressed middle,
verbatim window, appends) -> transient (re-rolled references) -> volatile
(dynamic notes, newest turns verbatim, post instructions). One ordered
contributor list owns this order and a golden test pins it; never sort it.
See [docs/subsystems/prompting.md](docs/subsystems/prompting.md).

## Invalidation and extension seams

### Extension seams (D-003/D-005)

interface-only contracts for the remaining stubs — `tts.Provider` (synthesis, modeled on the image drivers). The server compressor landed (heuristic + LLMLingua-2 HTTP sidecar); its `Provider` interface stays as the adapter seam. Implementing one is an adapter plus a job runner/registration, never a scheduler or prompt-path branch; removal conditions are documented in `docs/temporary-code.md`.

### Change bus (`server/src/notify/`)

`notify.Bus` is the in-process invalidation channel. Managers embed `notify.Publisher` and the space calls `SetNotifier(bus.Publish)`; each write publishes the data family it changed (`KindCharacters`/`KindPromptbook`/`KindUniverses`/`KindProfile`, and `KindLorebook` with `Scope`/`Target`/`ChatID`/`RefID`/`Action`) after commit, so no route handler decides what to invalidate. `scroll.Manager.Subscribe(bus)` is the one subscriber: chat-scoped entry edits map to `Notify(ChangeLorebook)`, everything else to `NotifyAll(ChangeSettings)`. A manager without a notifier is a no-op, so unit tests wire only what they exercise. `space.open` owns one bus per profile.

## Hosting and frontend boundary

### Static hosting

`httpapi.MountStatic(mux, root)` serves `GET /` from the built webui; API patterns win by ServeMux specificity. `-webui-root` flag (default `<exe dir>/webui`); build copies `webui/index.html` + `webui/default/` into `builds/<target>/webui/`.

The frontend is one bundle: master shell plus child windows resolved from
`?window=`. See [docs/subsystems/ui.md](docs/subsystems/ui.md).

## Server file layout

`scroll/` splits the engine into `engine.go` (manager + engine lifecycle/state), `rebuild.go` (the pull cycle: refresh decision, rebuild, rollAppend, compose), `allocate.go` (window arithmetic + logical-turn grouping), `lore.go` (living lorebook triggers/appends/transient references + scan context), `characters.go` (party cast + character-sheet G5 synthesis), `refs.go` (connection/tokenizer resolution, settings keys, reference readers), and `contributors.go` (the ordered static/volatile contributor list); `chat/jobs*.go` splits job types/construction (`jobs.go`), submission/dedupe (`jobs_submit.go`), queue+run+finish (`jobs_schedule.go`), call resources/retry/failure classification (`jobs_calls.go`), views+cancel (`jobs_views.go`), and config/prune (`jobs_config.go`), with pools in `chat/pools.go` and replay/live event buffers in `chat/job_events.go`; `chat/draft*.go` splits draft types+persistence (`drafts.go`), group/draft state machine + timers (`draft_groups.go`), variant selection/commit (`draft_variants.go`), greeting seeding (`draft_greeting.go`), regeneration (`draft_regenerate.go`), and committed-turn/draft helpers (`draft_turns.go`); `chat/party*.go` splits trigger types/parse/validate (`party_triggers.go`), settings + patch/apply + the settings layer (`party_settings.go`), roster reads/writes + cast names (`party_roster.go`), trigger/state surgery (`partyconfig.go`), selection/engine (`party_turns.go`), universe reactions (`party_universe.go`), and reaction prompts + grouped parsing (`party_prompt.go`); `chat/chat.go` keeps the package contract, Scroll boundary, setting keys, Manager/constructor, locks, connection helpers, and dependency setters, with sessions/turns/preview/info/party-facade/lifecycle split into `session_create.go`, `turns.go`, `preview.go`, `session_info.go`, `party_facade.go`, `lifecycle.go`, and `refs.go`; `chat/image.go` keeps the image row/view API, with execution in `chat/image_job.go`, the assistant-anchor helper in `chat/image_turn.go`, settings in `chat/image_settings.go`, prompt construction in `chat/image_prompt.go`, and shared backend/textgen stages in `chat/image_pipeline.go`; regex command parsing/execution lives in `chat/regex_commands.go`; `chat/prompt/` is the single block→message transform + budget; `storage/chatlog.go` keeps the row type and append paths, with reads (`chatlog_read.go`), single-row edits (`chatlog_edit.go`), compression state (`chatlog_compressed.go`), ordering (`chatlog_position.go`), and deletion (`chatlog_delete.go`) split out; `httpapi` splits chat sessions/turns/party/drafts per resource (`chat_routes.go`, `turn_routes.go`, `party_routes.go`, `draft_routes.go`) and API/connection rows plus discovery/models/probes (`api_routes.go`, `connection_routes.go`, `api_discovery.go`, `api_models.go`, `connection_probe.go`) over one JSON write shape in `route.go` (`route[TReq]` decode→call→status/JSON, `handleErr` for bodiless handlers, `startJob`/`finishJob` for job starts with the legacy SSE branch; hand-written streaming/upload/provider/auth handlers are named in the doc comment), and its route tests are split per resource over shared fixtures in `httpapi_test.go`.

## Subsystem index

| Page | Owns |
|---|---|
| [docs/subsystems/data.md](docs/subsystems/data.md) | storage tiers, migrations, backup |
| [docs/subsystems/providers.md](docs/subsystems/providers.md) | APIs, connections, protocols, tokens, secrets |
| [docs/subsystems/chat.md](docs/subsystems/chat.md) | sessions, turns, drafts, branch, search |
| [docs/subsystems/prompting.md](docs/subsystems/prompting.md) | Scroll, lore insertion, macros, regex, compression |
| [docs/subsystems/generation.md](docs/subsystems/generation.md) | jobs, pools, streaming, images |
| [docs/subsystems/libraries.md](docs/subsystems/libraries.md) | universes, characters, lorebooks, promptbook, quick replies |
| [docs/subsystems/http.md](docs/subsystems/http.md) | routes, errors, middleware, SSE |
| [docs/subsystems/security.md](docs/subsystems/security.md) | auth, sessions, spaces, admin |
| [docs/subsystems/ui.md](docs/subsystems/ui.md) | WebUI shell, state, components, theming |

## Architecture facts to respect

- **Backend:** Go stdlib `net/http` + `http.ServeMux` (no heavy framework). REST for control, **SSE** for streaming (HTTP/2 multiplexing). SSE requires graceful cancellation/interruption and a replay buffer (track event IDs; in-memory ring buffer, ~last 50 events) so clients catch up after drops.
- **Server layers (spec §Server Backend):** API abstract layer (connections referenced by ID; chat- or image-type; connect/keepalive/requests) · token abstract layer (tokenizer chosen per API connection, e.g. cl100k_base/o200k_base/Llama3) · core system (Scroll + session manager) · HTTP communication layer serving the frontend.
- **Storage:** SQLite in **WAL mode**, two isolated tiers:
  - `App_Core.db` — global auth/system DB: users, sessions, system config.
  - `users/<id>/profile.db` — per-profile libraries/connections/secrets/lorebooks; `Chat_[ID].db` per chat — settings, chat log, lorebook, party. Per-profile and per-chat isolation is intentional.
- **The "Scroll" (core concept):** a sliding context window targeting **24k-48k tokens**, deliberately *not* rebuilt every turn (prompt-cache friendly). Rebuild trigger (RB defaults to **16**):
  `if (newSession || currentContextTokens >= MaxWindow || scrollTurns >= RB) { executeCWPayloadRebuild() }`
  Same-session rule (spec verbatim): `(last message chat_sid) = (current chat_sid) && ts_lastactivity within 5 minutes including session_keepalive`.
- **Payload block order matters for KV-caching — do not reorder:**
  1. Static block (100% cached): core rules, system overrides, system instructions, scenario, chat defines, baked lorebook references.
  2. Scroll block (mostly cached + new appends): baked history → summary head → LLMLingua-2 compressed middle → base verbatim window → new appends/user message.
  3. Transient block (re-evaluated every pull): `transient: true` and probability-fired references, ordered by priority.
  4. Volatile block (not cached): dynamic notes, **latest 4 turns verbatim**, post instructions.

  Fill priority on rebuild: verbatim tail first, then compressed turns, then `<preplan>` summaries.
- **Compression pipeline (M-compress):** browser-first, with a per-profile server worker for sidecar setups. **Server write path:** `PUT /chats/{id}/turns/{turnID}/compressed {"text"}` → `storage.SetCompressedText` (`compressed=1`, `compressed_text=…`), 204; 404 unknown turn; 400 empty text; strict decode. The compressor never notifies scroll — the engine reads `compressed_text` at its next rebuild (raw fallback if absent); `ClearCompressedText` is the reset seam, and text mutations clear the columns because that state is the work queue. **WebUI worker (`app/src/workers/compressor.ts`):** module worker; adapter lazily imports `@huggingface/transformers`, tokenizes once and runs the model over overlapping token windows, keeping the top `rate` fraction of tokens via `state/compressor-score.ts`. Browser models are ONNX checkpoints: `Xenova/distilroberta-base` (default, q8), `Xenova/distilbert-base-uncased` (faster), then the TinyBERT/XLM-R LLMLingua-2 keep/drop classifiers. MaskedLM checkpoints are scored by token entropy of the vocabulary distribution, LLMLingua-2 checkpoints by keep/drop logits. Quantization is configured (`compressor.quantize`: `auto`/`q8`/`q4`/`q4f16`/`fp16`/`fp32`) and the settings only offer exports the selected checkpoint ships; the worker cache keys on model+dtype, so changing either reloads it. Text is processed in token windows: `compressor.chunkSize` (128/256/512, default 256) and `compressor.chunkOverlap` (0–30%, default 20), with overlap used only as model context so emitted tokens are never duplicated. The sidecar has its own `compressor.server.quantize` (`auto`/`int8`/`fp16`), sent with each `/compress` request, plus LLMLingua's `force_tokens` and `drop_consecutive` (defaults in `defaults/configs/app.json app.compression.server`, edited per profile in Settings → Compression). Model-load failures (including stale saved ids - no migration) post `unavailable`/`error` with the underlying message after the session-only fallback ladder is exhausted; Settings offers **retry model load** (which restarts at the configured checkpoint) and shows download progress. **Controller (`app/src/state/compressor.ts`):** `selectCompressible` = older than the newest `keep_turns`, `compressed=0`, text ≥ `min_chars`, oldest-first; one turn at a time; per-turn PUT. **Leader election:** Web Locks `compress-chat-<id>` (BroadcastChannel fallback), released on tab hidden/unmount. **Triggers:** chat switch, TURN_UPDATE broadcasts, 10s poll. **Config:** `defaults/configs/app.json app.compression` is the shipped base; `user.config.compressor = {enabled, rate(0.65), keep_turns, min_chars, chunk_size(256), chunk_overlap(20), model, quantize, server}` overrides it (localStorage mirror for offline); the browser worker is **on by default**. **Status:** store carries `compressorStatus`/`compressorBacklog`/progress/error plus the session `compressorFallback` (active smaller model + reason, never persisted); status bar renders off/loading/ready(+queued)/working(n)/unavailable/error with a `(fallback <model>)` suffix. The Scroll budget level owns the effective keep rate and on/off switch for both runtimes: `compressor.KeepForLevel` is the one mapping (`scroll.CompressionKeep` delegates to it), `compressor.ConfigFromProfile`/`ApplyScrollLevel` applies it to the server worker, and the stored `compressor.rate` is only the fallback for profiles without a level. **Server worker (`compressor.Service`):** enabled by default, per profile; scans oldest turns (skipping the newest `keepTurns`, short text, already-compressed rows) after chat mutations/keepalives. `provider=auto` probes the bundled Python companion (`companion/compressor_server.py`, loopback `GET /health` + `POST /compress {text,rate,model}`); `/health` answers **200 even when it cannot compress** (`{"ready":false,"error":...}`, e.g. a missing `llmlingua`), and `companion.Probe` separates liveness (2xx) from readiness (`ready`/`status`). The supervisor only restarts a process that stops answering (five failed starts in a row drop it to a five-minute retry); a not-ready companion is logged once, left running, and the pure-Go heuristic is used until the environment is fixed. `provider=llmlingua2` still degrades to the heuristic when no endpoint is set. `defaults/configs/app.json app.companion {autolaunch, listen, port, python, venv}` makes `main.go` supervise the Python process (launch with `--host/--port` and a per-instance `--shutdown-token`, health checks, restart on exit or when it stops answering, logs piped); closing the server calls `POST /shutdown` with that token, waits up to 5s, then kills the child, and on Windows the child is also in a kill-on-close job object so a force-killed server still stops it. `autolaunch: false` expects an external sidecar (never stopped by the server). Server config lives under `user.config.compressor.server` (`enabled`/`provider`/`endpoint`/`model`/`quantize`/`timeoutSecs`). The Go build stays CGo-free and compression never blocks the Scroll.
- **`<preplan>` blocks:** front-loaded chain-of-thought state tracking (telegraphic LOC/ACTORS/CHANGES/CLOCK, under 30 words); system extracts them as old-history summaries and fully strips them from the displayed text.
- **Lorebooks (SillyTavern-style):** entries are named rule maps. After the `enabled` gate, trigger methods are OR'd by priority: turn count (1 = every turn), keyword (exact/fuzzy), BM25, and probability (0-100, last-priority path); probability 0 is an explicit disabled method, and an entry with no configured method (including no probability) is always-on (the deliberate default). Baked references live in the static block, newly triggered references append to the scroll block, and transient/probability references render in the late transient block.
- **Frontend (planned):** Lit web components; cross-tab/floating-window sync via **BroadcastChannel** with explicit event schema (`{ type: 'CHAT_UPDATE', id, payload }`) plus REST ID verification; image generation is decoupled from text streaming and uses fixed-size placeholder cards to avoid layout reflow.
