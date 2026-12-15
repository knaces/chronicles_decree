# Glossary

| Term | Meaning |
|---|---|
| Universe | Scope-agnostic instruction anchor (micro to macro: single NPC/event up to world simulation): instruction sets, post-instructions, scenarios (with greetings), optional lorebook/regex/tags, cast, gallery. Core composable primitive. |
| Scenario | Selectable overlay on a universe; carries its own instructions, greetings, image style, and post text. |
| Greeting | Prefilled boundary message of a scenario; variants live in chat settings (`greetings` + `greeting_index`); only the current scenario's newest greeting is variant-selectable. |
| Character | Reusable cast entity: specialized sheet (description, notes, extra lore entries, party text) plus gallery; also usable as a user persona. |
| Persona | Character marked as the user's self in a chat; controls `{{user}}` identity and the chat define. |
| Cast | Universe-local character folder (`characters/<key>.json`) embedded in a universe card. |
| Party | Roster of characters that can speak in a chat; party turns are stages that never open a turn. |
| Lorebook / lore entry | Book of triggerable entries; homes `G1` chat, `G2` universe, `G4` user, `G5` character (`G3` reserved); natively supported in all scopes. |
| Starred lorebook entry / quick note | Chat-scoped simplified view over ordinary lorebook entries (typically transient + ignore-budget, always-on) used for author-note-style injection; edited quickly, renders through the normal transient lore path. |
| Card extension / extension store | Card-declared tracked-data definition; per-chat records keyed `(ext_uid, namespace, entry)` (same single-table compound-key pattern as UI state), validated/revisioned, low-criticality sandbox written by commands/regex extraction, injected as current-state volatile tail data, displayed via generic table or trusted renderers. |
| Update token (revision/updated_at) | First-class durable column on every table/entity; writes supply expected state for compare-and-swap (409 on mismatch). |
| Promptbook | Profile-owned named prompt supplements referenced from profile/chat settings, never from cards. |
| Quick reply | Profile snippet with a `/` shortcut, optionally categorized and ordered. |
| API row / connection | API row: endpoint, protocol, auth, concurrency. Connection: model, options, routing, tokenizer, context size, limits. |
| Secret | Write-only encrypted credential referenced by name/account from API rows. |
| Connection role | Named default connection slot (normal chat, party text, universe reaction, image, image text). |
| Profile / space | Per-account data directory and manager stack (`users/<id>/`); one space per account. |
| Chat | One conversation bound to a universe/scenario/greeting, settings, party, lorebook, chat log, images, favorites, search. |
| Row | A settled message in the chat log; identity = id, order = `(position, id)`. |
| Boundary | A `user` row or greeting row that opens a turn. |
| Turn | A boundary plus all rows ordered after it until the next boundary; ordinal derived from boundary count. |
| Current turn / tail | Transient overlay over rows after the last boundary plus live candidates; never holds a user row. |
| Stage | Generation phase in a turn: `universe_primary`, `party:<id>`, `universe_followup`. |
| Candidate | One generated alternative for a stage/message; only the selected one is persisted; live candidates are memory-only. |
| Main slot | The single payload slot carrying new user text (`MainText`), turn refs (`MainTurnRefs`), or continuation (`MainContinue`). |
| Job | Server-owned async operation (reply, regenerate, continue, image, entity image, guided, future TTS) with a state and one event log. |
| Stream | SSE response attached to a job; carries ordered events with `id:` sequence numbers and exactly one terminal event. |
| Snapshot / resync | `GET /chats/{id}/state` read plus the stream `snapshot` event replacing client job/chat state on gaps or reconnect. |
| Idempotency key | Client-stable key on job-creating POSTs; replay attaches or replays instead of creating a duplicate job. |
| Guided artifact | Structured content result from a guided template/schema call (universe, scenarios, greetings, character sheet, future lorebook). |
| Scroll | Read-only context assembly that fits prompt blocks into the context window under budgets and cache rules. |
| MCW | Max context window used by scroll budgets (connection context size or chat setting). |
| Budget buckets | Hard order `INSTRUCT -> CT -> MRT -> LB`; available `AT` split into R (recent), V (verbatim), C (compressed), S (summary). |
| Surface | Audience slice of scoped prompt blocks: `user`, `party`, `universe`; lore `surfaces` (D-161) filter entries per surface. |
| Scroll profile / scope ID | Named payload shape (`scene`, `party-piggyback`, `party-short`, `universe-party`, `universe-short`, `image-textgen`) and its stable caller id (`main`, `party:<memberId>`, `party:group`, `universe:...`, `image`). |
| Cache entry | Engine state per `(chat, provider identity, surface, grouping, profile, scope id)`; owns blocks, prefix hash, prompt cache key, response-id chain, TTLs. |
| Prefix hash | Hash over static blocks + scroll blocks (summary/middle/verbatim/lore appends) + request-rule revision; never includes transient lore, action writer, volatile turns, post instructions, or main. |
| Prompt cache key / MainKey | Prompt cache key = `cd-`(chat, provider identity, prefix hash), shared on equal prefix; MainKey hashes the main message and gates response-id reuse only. |
| Party | Secondary chat cast generating stages beside the primary and triggering universe reactions; never opens/advances a turn. |
| Sticky presence / OFFSTAGE | Sticky-mode party member stays present until an `OFFSTAGE` output or removal; normal mode triggers per turn. |
| Action queue / message key | Per-owner FIFO queue for queued LLM operations (`send`, `regenerate`, `continue`, `party`, `cancel`, image, guided); unique message key (`Idempotency-Key`) dedupes, group/owner lock serializes; one active generation action, cancel applied immediately; mirrored by the UI outbox; distinct from commands/action tags. |
| Command | Deterministic fire-and-forget `/name args` control (composer, quick reply, response rule, or action tag) parsed/executed once; no tool protocol. |
| Action tag | Registered in-band tag hidden during streaming, stripped from stored text, and dispatched after streaming; unknown tags stay visible. |
| Surface host / window | Where a UI surface runs: rail/panel, overlay, page, or a real browser window (`/popout/<surface>`); OS windows provide multi-monitor use and are peers. |
| Lore trigger methods | Cadence, keyword/score, probability; OR order; recursion passes; transient; ignore-budget; surfaces. |
| Bundle | Portable archive of library entities (JSON bundle or tar.zst with manifest). |
| Shared folder | Public or profile drop folder for exchange files; no automatic import/export. |
| Seed / provenance | Shipped defaults applied to profile config as missing leaves with per-leaf status/hash; reimport resets selected leaves. |
| UI state | Generic server-side JSON rows in one table addressed `(ui, namespace, key, scope)` with revisions and a change feed. |
| UI project / theme folder | Independent app under `ui/<theme>/` (own deps/docs/build); its built static folder lives under the server's themes root and is served at `/` (default project) or `/<theme>/` (others). |
| Companion | Optional Python LLMLingua-2 sidecar over loopback for prompt compression. |
| Job lost | Typed stream error when a live job cannot be resumed (e.g. server restart); the client resyncs from the state snapshot. |
| Capabilities | `GET /capabilities` handshake: API version, feature flags, build version. |
