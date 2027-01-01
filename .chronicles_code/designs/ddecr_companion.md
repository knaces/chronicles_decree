---
id: ddecr_companion
kind: design
---
# Compression companion

## Companion supervision and compression service <!-- id: ddecr_companion.1 -->

**Purpose.** Supervise the optional Node.js LLMLingua-2 compression sidecar over loopback and use it to write chat `compressed_text` in the background. It also compresses a text on request for the user to review (`POST /compression/preview`), storing nothing; that uses the first method of the profile's list that runs on the server and can work, this sidecar or the LLM method (ddecr_companion.5). Only a real model (this sidecar, the browser engine, or a chat model), a command, or the user by hand writes `compressed_text`; while none can run, turns stay uncompressed, prompts use their original text, and they are compressed later. Companion absence never blocks server boot or chat.

refs: companion/src/, server/internal/companion/, server/internal/syscontrol/

### Sidecar contract (details in [../../companion/docs/protocol.md](../contracts/cdecr_companion.md)) <!-- id: ddecr_companion.2 -->

- Loopback HTTP server: `GET /health` reports liveness and readiness separately; `POST /compress` takes text/model/quantize and returns compressed text; `POST /shutdown` requires the per-launch token. No auth/TLS on loopback; non-loopback binds are refused or warned.
- Models load in the background and cache per (model, quantize); `/compress` answers 503 while its model loads or downloads, and a failed load is retried by a later request. Inference is serialized per sidecar. Readiness is false with an explicit error when its libraries cannot load.

### Server supervision <!-- id: ddecr_companion.3 -->

- Model residency is app `companion.allowed_models` (`base`, `large`; empty = all), `preload`, and `max_resident` (0 = no limit), passed to a launched sidecar as `--allow`, `--preload`, and `--max-resident`; a change needs a restart. An external sidecar takes its operator's own flags.
- Startup is asynchronous and never blocks listening. The sidecar is launched only when it can run: Node.js 20 or newer (`app.companion.node`, else `node` on PATH, else the Windows default folder), its installed packages, and the built script. The packages are in the app folder or, normally, in a folder of the user that every copy of the app shares ([../../companion/docs/setup.md](../../companion/docs/setup.md#where-it-is-installed)); the status names the place and the command that removes it.
- App `companion.enabled: false` means the administrator does not use the companion: state `off`, nothing is launched, probed or logged, controls are refused, and what needs it says switched off instead of not working (`server_compression_block: "off"`). It applies at once: a sidecar the server launched is ended, an external one is left alone. Switching on looks for it again. An explicit `compression.server.endpoint` is a setting of its own and stays in use. `autolaunch: false` is different: it still connects to a sidecar that runs.
- When it cannot run, the state is `not_set_up`: it is logged once with the setup command (`companion.setup_command` in the admin status), is not an error, and is checked again every minute, so a finished setup needs no restart. The server never installs packages by itself.
- The supervisor probes `/health` periodically, separates liveness from readiness, applies startup grace, replaces a sidecar after three missed probes, restarts a dead one with backoff (2 s doubling to 30 s, then every 5 minutes, without a limit), launches with a random shutdown token passed by environment (`CHRONICLES_SHUTDOWN_TOKEN`, never argv) and the model folder (`CHRONICLES_COMPANION_CACHE`), and cleans up via job object on Windows; external sidecars are never killed or shut down.
- A live sidecar that is still loading is never killed. One whose libraries failed to load cannot recover, so it is replaced every 5 minutes.
- Controls (`StartManaged`/`StopManaged`/`RestartManaged`), the periodic loop step, and `Healthy` probes share one operation lock so launches never duplicate, probes are single-flight, and Close blocks in-flight steps without post-Close status overwrites.
- One status owner: supervisor, compressor service, and admin controls read one health/status model (no per-profile duplicate health caches).

### Compression service <!-- id: ddecr_companion.4 -->

- Ownership: the administrator sets up the server engine and offers it (app `compression.server.enabled`, Server > Compression server); each profile opts in or out (`use_server`, `server_profile: off`); the server engine runs only when both are on. The browser engine is the profile's own choice, needs nothing from the administrator, and is primary when enabled, with the server engine as the optional fallback. It ships off because it downloads a large model. This fits both a small host serving laptop browsers and a single local app, where the one user is also the administrator. Scope limits (`allowed_profiles`, custom rate range) apply only while the server engine is on for that profile.
- Server compression policy is system-owned; the profile owns compression opt-in, allowed server options, scan thresholds, and the priority-ordered `compression.engines` registry (`{id, enabled}` entries, `server|browser|llm`); server engine settings stay at app `compression.server.*`. The per-space coordinator scans existing chat DBs, skips leased/source-empty candidates, and offers candidates in registry order. It acquires `AcquireCompressionLease` under the selected engine owner, calls providers outside chat sessions, writes through `WriteCompressed(..., model)`, and always releases the lease; stale CAS writes are no-ops and per-chat failures do not fail other chats. The server is the terminal fallback: it handles candidates when no higher-priority browser engine is ready. With browser first, a ready browser poll makes the scan defer candidates for the browser claim route; a browser-only registry does no work until a browser session is ready. With server first, browser polls get no claims while the server engine is ready; when it is not (sidecar down, failing, or loading), they may claim. The server switches (app `compression.server.enabled: false`, profile `use_server: false`, `server_profile: off`) turn off only the server entry; arbitration skips it, so an enabled browser entry behind it may claim. All-engines-off performs no compression. An empty `compression.server.endpoint` resolves to the app companion listen/port endpoint; an explicit one is probed itself.
- Kept names: for chat turns, the words of the persona's and every party member's name are added to `force_tokens`, for the sidecar and as `keep_words` on browser claims, so a first name alone is kept too. Single letters and words such as "the" are left out; a hyphenated name counts whole and by part. They are read when a turn is compressed: a rename or party change does not redo stored text. Preview of card or lore text adds none. The LLM method's shipped instructions ask for names themselves.
- Waiting: a tick does nothing, takes no lease, and logs nothing while the sidecar is not ready. A text that keeps failing or does not get shorter waits 10 minutes, doubling to a day, so it never blocks the others. A 503 pauses the server engine for 15 seconds; an unreachable sidecar or three failures in a row pause it for 1 minute, doubling to 10. The reason is logged once per change and shown as `status.compression.reason`; a success or a changed endpoint, model, or quantize clears the pause. Rows stay eligible throughout, so compression never gives up. Disabling does not clear stored compressed text (row edits do).
- Browser claim protocol: `/compression/claim` re-resolves the effective profile config and returns `enabled:false` with no claims unless the browser engine is enabled. Clients stop polling on `enabled:false`. Successful claims use owner `browser:<session_id>` and the same free/expired lease and CAS rules; a live foreign lease is never preempted. Session IDs are trimmed and limited to 128 bytes, and each open space retains at most 256 recent readiness sessions for the two-minute readiness window; `Space` owns this map independent of worker startup/shutdown. The scan resolves config once per tick while each claim resolves it independently, so a profile order change racing an already-running scan/claim is best-effort; leases still prevent competing writes and are not preempted. The adapter wakes on profile/compression changes and coalesced chat mutations (`Space.EnqueueCompression`) and closes before the chat DB/store on space close.
- Companion health is cached with a short TTL for the service; operator setup commands (setup, setup-check, reinstall) are available.

### LLM method <!-- id: ddecr_companion.5 -->

An alternative to LLMLingua, off by default, best with a cheap or local model. It is the `llm` entry of `compression.engines` (the shipped list leaves it out) and `compression.llm`: `connection_id` (its own chat connection), `mode`, `min_chars`, `context_rows`, and the two prompts. It needs no sidecar and no administrator switch, writes the same `compressed_text` through the same lease and CAS, and records the connection's model.

- **`trim`** drops filler and keeps the wording; it reads the turn alone. **`summary`** rewrites the turn and also reads the `context_rows` messages before it. One turn at a time, never a range of turns. Both instructions are texts of the profile (Settings > Compression); the shipped ones keep what they are unsure about.
- **Paid only when used:** it takes rows that left or will next leave the verbatim part of a prompt built since the start (`ScrollEngine.CompressibleRows`), from `min_chars` on. A chat that fits its window, was not opened, or uses the traditional preset costs nothing. Other rows go to the next engine in the list; a browser engine behind it does not claim.
- **Checked:** an answer that is empty, cut off, not shorter, too short, or mostly words the model was not given is dropped and the original stays; that text waits a day. Three failures in a row pause the engine as for the sidecar.
- **Calls** run one at a time as auxiliary calls inside the connection's limits, are dropped while there is no room, and appear in the chat's usage as `compression`.
- **On request:** a preview always uses `trim`, whatever `mode` says, because a reference text must keep its facts. Its failures are shown to the user and do not pause the engine; its cost is under `other` in the usage list (ddecr_providers.24), as the text belongs to no chat.

### Embeddings <!-- id: ddecr_companion.6 -->

The same sidecar embeds text for lore matching by meaning (ddecr_prompting.39, "matching-by-meaning") (`POST /embed`); `/health` says `embed: true` when its build can. A model is loaded and downloaded on the first request for it, and the request answers 503 until it is ready. A running sidecar without the route is older than the server and needs a restart (a repository checkout also needs `npm run build` in `companion/`).

refs: companion/

### Stored text <!-- id: ddecr_companion.7 -->

- Only chat history is compressed, in the background, never while a message is sent; instructions, cards, and lore are not (prompting-lore.md (ddecr_prompting.39)). How a prompt uses the text is decided by prompting-scroll.md (ddecr_prompting.23) alone.
- **One writer:** `compress` owns the lease protocol and is the only writer of non-empty `compressed_text`, by compare-and-swap on the source text; the model is kept in `compressed_model`. Leases need a committed `chat_row`.
- **By command or by hand:** `/db chat turn <selector> compressed <text>` and Message info (`GET`/`PUT /chats/{id}/rows/{rowID}/compressed`, "" clears) go through `SetCompressed`: it overwrites the stored text, revokes a lease, and records `command` as the model. A text that is not shorter than its message is refused. Engines skip a message that has one, so they never overwrite it.
- **Edits clear it:** the chat row owner clears the compressed columns and revokes the lease in the same transaction as a row edit, delete, or version change. A late write is then rejected.
- **Access** only through the chat manager's session-held wrappers: `ScanCompressed`, `ClearCompressed`, `CompressAgain`, `AcquireCompressionLease`, `ReleaseCompressionLease`, `WriteCompressed(ctx, chatID, turnID, source, text, leaseToken, model)`. The session is released before a provider call.
- **Scan:** registered chats oldest-first; missing, locked, leased, empty, newest, and short turns are skipped; an error in one chat does not stop the others.
- **Settings changes** count for turns compressed from then on; stored texts stay. Turning compression off stops the scan and clears nothing. There is no action that clears all of them.
- **Compress again** (Settings > Compression, `POST /compression/again`) has stored texts written again with the current settings: in chats with a prompt built since the start, the turns a next prompt could still use (`ScrollEngine.CompressibleRows`), never one set by command or by hand. The old text stays in use until the new one is there, and the new one enters a prompt at its next rebuild, which this never causes.
- Rates are light, balanced, strong, or custom. The companion may take settings per job. A user may opt out of server compression; a profile never sets server policy.

### Ownership <!-- id: ddecr_companion.8 -->

| Concern | Owner | Rule |
|---|---|---|
| Sidecar protocol and script | companion folder | health, compress, shutdown |
| Node.js resolution, setup, launch, supervision, status | server companion manager | async boot, one status model |
| Compression scheduling and writes | compressor service (system policy) + per-space worker adapter | lease + CAS on source; model persisted; no chat session held across provider call |
| Health page and admin controls | admin + companion manager | reuse the same status model |

### Invariants <!-- id: ddecr_companion.9 -->

- Companion failure or unavailability never blocks boot, chat, or prompt assembly; prompts use original text wherever compressed text is missing.
- Only one health/status owner; probes never kill a healthy-but-loading process.
- Compression writes are single-writer via lease and compare-and-swap and never overwrite edited text.
- Sidecar listens on loopback unless explicitly configured; shutdown requires the token.

### Failure modes <!-- id: ddecr_companion.10 -->

- Not installed -> status `not_set_up` with what is missing; the setup command in the log, Server > Companion and Server > Compression server; `GET /profile/effective` answers `server_compression_block: "not_installed"`, so the UI says that instead of "try again later"; turns wait uncompressed and go into prompts word for word, which the context details show as an empty Compressed row.
- Sidecar crash or hang -> supervisor restarts with backoff; the lease is released and the row is retried later.
- Lease lost or stale -> write rejected; next scan retries.
- Model download fails -> the request reports it, the server engine pauses, and a later request downloads again. A file cut off by a crash is removed before the next load, unless it changed in the last minute (another process may be writing it).

### Future hooks <!-- id: ddecr_companion.11 -->

- A device choice (GPU inference); the sidecar runs on the CPU ([backlog](../plans/backlog.md)).
- Open points of browser compression: [backlog](../plans/backlog.md).
