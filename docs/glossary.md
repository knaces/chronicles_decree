# Glossary

| Term | Meaning |
|---|---|
| Universe | Scope-agnostic instruction anchor (micro to macro: single NPC/event up to world simulation): instruction sets, post-instructions, scenarios (with greetings), optional lorebook/regex/tags, bundled characters, gallery. Core composable primitive. |
| Scenario | Selectable overlay on a universe; carries its own instructions, post text, greetings, and image style (layered image-style bias); applies to the chat it is selected in (no scenario scope); switching appends the opener as a boundary or replaces the tail, never stacks. |
| Greeting | Prefilled boundary message of a scenario; initial choice picked at chat creation (`greeting_index`); variants live in chat settings (`greetings` + `greeting_index`); only the current scenario's newest greeting is variant-selectable; never a regenerate target. |
| Character | Reusable cast entity: specialized sheet (description, notes, extra lore entries, party-only personality/example text, gallery); also usable as a user persona. |
| Insertion foundation | One entry spec shared by lorebook entries, character sheet blocks, and starred notes: text, keywords/triggers, priority/order, surfaces/scope, transient/budget, recursion; per-variant defaults + hidden advanced overrides; instruction sets are structural instructions, not entries. |
| Persona | Character marked as the user's self in a chat; controls `{{user}}` identity and the chat define. |
| Bundled character | Full character sheet stored in a universe card with a `key`; joins a chat only through the party, as a copy in the library. |
| Party | Roster of user and LLM characters in a chat; LLM members generate stages beside the primary and trigger universe reactions; never open or advance a turn; chat may append party/universe instruction text. |
| Lorebook / lore entry | Book of triggerable entries; homes `G1` chat, `G2` universe, `G4` user, `G5` character (`G3` reserved); natively supported in all scopes. |
| Starred note / quick note | Pinning system over chat `G1` lorebook entries (no fixed cap): quick-create makes a transient, ignore-budget, always-on tail entry that never affects the prefix cache and is edited in place and saved as you type; it can move to a lorebook and keep its star; starring an existing entry leaves its settings alone; dangling pins resolve missing and are remove-only; no second content store. |
| Card extension / extension store | Card-declared tracked-data definition; per-chat records keyed `(ext_uid, namespace, entry)` (same single-table compound-key pattern as UI state), validated/revisioned, low-criticality sandbox written by commands/regex extraction, injected as current-state volatile tail data, shown in the State panel from a declarative `display`. |
| Choices | Answers offered under the newest reply as buttons; stored per reply text in `meta.choices`, written by `<choices>` or `/choices`. |
| Update token (revision/updated_at) | First-class durable column on every table/entity; writes supply expected state for compare-and-swap (409 on mismatch). |
| Promptbook | Profile-owned named prompt supplements referenced from profile/chat settings, never from cards; profile default promptbook and default lorebook attachments preselect new chats. |
| Quick reply | Profile snippet with a `/` shortcut, optionally categorized and ordered. |
| API row / connection | API row: endpoint, protocol, auth, concurrency. Connection: model, options, routing, tokenizer, context size, limits. |
| Connection role | Capability-level profile default connection slot: normal chat (`chat.connection_id`; new-chat preselection and cleared override inheritance, never silent server fallback), party text (response + generation pair), universe reaction (optional; uses the generation role), image (`image.connection_id`), image text (`image.text_connection_id`), guided (`guided.connection_id`). |
| Connection override | Chat `connection_id` is a live override: clear restores the profile default; a missing default blocks with an inline warning, never a silent substitute; quick switch locks during an active text job. |
| Cache identity | Base URL + secret account + model + cache-affecting variant; never connection row id, sampling/limits, or connection scroll. Same identity shares a cache; different identity is a separate cache. |
| Secret | Write-only encrypted credential referenced by name/account from API rows. |
| Profile / space | Per-account data directory and manager stack (`users/<id>/`); one space per account. |
| Auth modes | Single (default): passwordless first setup creates an admin; loopback clients auto-enter. Multi-user: accounts/roles/admin plus invitations. Modes switch both ways with remediation; at least one active admin always exists. |
| Profile defaults | Seed-backed profile config plus default lorebook and promptbook attachment lists; profile reset preserves API credentials/secrets and restores shipped defaults. |
| Chat | One conversation bound to a universe/scenario/greeting, settings, party, lorebook, chat log, images, favorites, search. |
| Row | A settled message in the chat log; identity = id, order = `(position, id)`. |
| Boundary | A `user` row or greeting row that opens a turn. |
| Turn | A boundary plus all rows ordered after it until the next boundary; ordinal derived from boundary count. |
| Current turn / tail | Rows after the last boundary plus the reserved positions of running stages; never holds a user row. |
| Stage | Generation phase in a turn: `main`, `party:<memberId>`, `party:group`, `universe:<n>`. |
| Variant | One alternative text of a reply, stored on its row; only the selected one is the row text that prompts and search read. |
| Main slot | The single payload slot carrying new user text (`MainText`), turn refs (`MainTurnRefs`), or continuation (`MainContinue`). |
| Job | Server-owned async operation (reply, regenerate, continue, image, entity image, guided, speech) with a state and one event log. |
| Stream | SSE response attached to a job; carries ordered events with `id:` sequence numbers and exactly one terminal event. |
| Snapshot / resync | `GET /chats/{id}/state` read plus the stream `snapshot` event replacing client job/chat state on gaps or reconnect. |
| Idempotency key | Client-stable key on job-creating POSTs; replay attaches or replays instead of creating a duplicate job. |
| Guided artifact | Structured content result from a guided template/schema call (universe, scenarios, greetings, character sheet, lorebook, lore entry). |
| Guided workflow | Transient dialog stepper/chaining universe -> scenarios -> greetings (+character); host-draft context structured summary sent identically to preview and generation; stale-host guard; accepted results merge into host draft (greeting targets selected scenario append/replace; universe replaces shell; scenarios appended), never writes server; host Save only. |
| Scroll | Read-only context assembly that fits prompt blocks into the context window under budgets and cache rules. |
| MCW | Max context window used by scroll budgets (explicit connection context size or chat setting; no silent fallback). |
| Budget buckets | Hard order `INSTRUCT -> CT -> MRT -> LB`; available `AT` split into R (append headroom), V (verbatim), C (compressed), S (summary). |
| Surface | Audience slice of scoped prompt blocks: `user`, `party`, `universe`; lore `surfaces` filter entries per surface. |
| Scroll profile / scope ID | Named payload shape (`scene`, `party-piggyback`, `party-short`, `universe-party`, `universe-short`, `image-textgen`) and its stable caller id (`main`, `party:<memberId>`, `party:group`, `universe:...`, `image`). |
| Cache entry | Engine state per `(chat, cache identity, surface, grouping, profile, scope id)`; owns blocks, prefix hash, prompt cache key, response-id chain, TTLs. |
| Prefix hash | Hash over static blocks + scroll blocks (summary/middle/verbatim) + request-rule revision; never includes lore appends, transient lore, action writer, volatile turns, post instructions, or main. |
| Prompt cache key / MainKey | Prompt cache key = `cd-`(chat, cache identity), stable while the prefix grows; MainKey hashes the main message and gates response-id reuse only. |
| Sticky presence / OFFSTAGE | Sticky-mode party member stays present until an `OFFSTAGE` output or removal; normal mode triggers per turn. |
| Action queue / message key | Per-owner FIFO queue for queued LLM operations (`send`, `regenerate`, `continue`, `party`, `cancel`, `image`, `image.regenerate`, entity `image.generate`, guided); unique message key (`Idempotency-Key`) dedupes, group/owner lock serializes; one active generation action, cancel applied immediately; mirrored by the UI outbox; distinct from commands/action tags. |
| Command | Deterministic fire-and-forget `/name args` control (composer, quick reply, response rule, or action tag) parsed/executed once; no tool protocol. |
| Action tag | Registered in-band tag hidden during streaming, stripped from stored text, and dispatched after streaming; unknown tags stay visible. |
| Surface host / window | Where a UI surface runs: rail/panel, overlay, page, or a real browser window (`/popout/<surface>`); OS windows provide multi-monitor use and are peers, pin context, transfer hosts with state intact, and closing a window/popout restores the prior host. |
| Lore trigger methods | Turn, keyword (fuzzy + match window + BM25 fallback), probability; OR order; recursion passes (separate); transient; ignore-budget; surfaces. |
| Bundle | Portable archive of library entities (JSON bundle or tar.zst with manifest). |
| Shared folder | Public or profile drop folder for exchange files; no automatic import/export. |
| Seed / provenance | Shipped defaults applied to profile config as missing leaves with per-leaf status/hash; reimport resets selected leaves. |
| UI state | Generic server-side JSON rows in one table addressed `(ui, namespace, key, scope)` with revisions and a change feed. |
| UI project / theme folder | Independent app under `ui/<theme>/` (own deps/docs/build); its built static folder lives under the server's themes root and is served at `/` (default project) or `/<theme>/` (others). |
| Companion | Optional Node.js LLMLingua-2 sidecar over loopback for prompt compression. |
| Job lost | Typed stream error when a live job cannot be resumed (e.g. server restart); the client resyncs from the state snapshot. |
| Capabilities | `GET /capabilities` handshake: API version, feature flags, build version. |

## Decision ids

Design pages cite old design items by id. The register itself ended with the December 2026 rebuild; its text is in git (`git show a634dc28^:docs/plans/PLAN.md` and `a634dc28^:docs/archive/deferred-resolved.md`). Ids cited today:

| Id | Subject |
|---|---|
| D-031, D-119 | Retrieval: relevance scoring, vectors, web search ([retrieval](plans/retrieval.md)) |
| D-038, D-107 | Chat sharing bundle; names of shared files |
| D-052 | Scripting in the command system: math and conditions, not a script engine |
| D-056 | Character expressions |
| D-083 | Resending a captured provider request without storing the result |
| D-087 | Packaging and setup of the companion |
| D-088, D-110, D-113 | Gallery work; moving and editing images in a chat; image links |
| D-106 | SillyTavern card import |
| D-112 | Display-only macros and regex over the shown history |
| D-121 | Copying a chat lorebook into a user lorebook |
| D-144, D-158 | Guided generation: diagnostics; more content kinds |
| D-161 | Lore `surfaces`, separate from trigger scope |
| D-162 | Model metadata sources |
| D-164, D-165 | Tags, favorites and sorting for universes and new chats |
| D-170 | Compression split: the system owns server policy, the profile owns its own choices |
