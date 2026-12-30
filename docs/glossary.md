# Glossary

The words of the code and the design pages. The words players see are explained in the [in-app guide](../ui/nuxtui/src/guide/en/glossary.md).

| Term | Meaning |
|---|---|
| Universe | Scope-agnostic instruction anchor (micro to macro: single NPC/event up to world simulation): instruction sets, post-instructions, scenarios (with greetings), optional lorebook/regex/tags, bundled characters, gallery. Core composable primitive. |
| Scenario | Selectable overlay on a universe; carries its own instructions, post text, greetings, and image style (layered image-style bias); applies to the chat it is selected in (no scenario scope); switching appends the opener as a boundary or replaces the tail, never stacks. |
| Greeting | Prefilled boundary message of a scenario; initial choice picked at chat creation (`greeting_index`); variants live in chat settings (`greetings` + `greeting_index`); only the current scenario's newest greeting is variant-selectable; never a regenerate target. |
| Avatar | The first picture of a character's or universe's gallery; shown beside its name. Initials without one. |
| Character | Reusable cast entity: specialized sheet (description, a lorebook of its own, appearance and personality that join with the description, example dialogue, gallery); also usable as a user persona. |
| Insertion foundation | One entry spec shared by lorebook entries, the description of a character, and starred entries: text, keywords/triggers, priority/order, surfaces/scope, transient/budget, recursion; per-variant defaults + hidden advanced overrides; instruction sets are structural instructions, not entries. |
| Persona | Character marked as the user's self in a chat; controls `{{user}}` identity and the chat define. |
| Free-form party | Chat type `party`: user and members as equals, no narrator; the server weighs who is next, the windows pace it. The other type is Narrative (`story`). |
| Bundled character | Full character sheet stored in a universe card with a `key`; joins a chat only through the party, as a copy in the library. |
| Party | Roster of user and LLM characters in a chat; in a narrative chat LLM members generate stages beside the primary, trigger universe reactions, and never open or advance a turn; chat may append party/universe instruction text. |
| Lorebook / lore entry | Book of triggerable entries; homes `G1` chat (exactly one book per chat), `G2` universe, `G4` user, `G5` character (`G3` reserved); natively supported in all scopes. A chat references the lorebooks of its universe and library and lays its own changes over them. |
| Starred entry | A lorebook entry with a star, listed under Starred for quick access (no fixed cap, no second content store). The star changes nothing about the entry. Add note makes a transient, ignore-budget entry with cadence 1 in the chat's lorebook, which never affects the prefix cache; it can be about a party member (`character_id`). |
| Creator's notes | The `note` of a definition (universe, scenario, instruction, character, lorebook, promptbook entry, regex rule): for people, to know what it is without opening it. One line of it shows in library lists and pickers. Never in a chat or picture prompt; guided add may read and write it, since it helps the user make definitions. Not lore. |
| Card extension / extension store | Card-declared tracked-data definition; per-chat records keyed `(ext_uid, namespace, entry)` (same single-table compound-key pattern as UI state), validated/revisioned, low-criticality sandbox written by commands/regex extraction, injected as current-state volatile tail data, shown in the State panel from a declarative `display`. |
| Choices | Answers offered under the newest reply as buttons; stored per reply text in `meta.choices`, written by `<choices>` or `/choices`. |
| Update token (revision/updated_at) | First-class durable column on every table/entity; writes supply expected state for compare-and-swap (409 on mismatch). |
| Promptbook | Profile-owned named prompt supplements referenced from profile/chat settings, never from cards; profile default promptbook and default lorebook attachments preselect new chats. |
| Quick reply | Profile snippet with a `/` shortcut, optionally categorized, ordered, and limited to one chat style. |
| API row / connection | API row: endpoint, protocol, auth, concurrency. Connection: model, options, routing, tokenizer, context size, limits. |
| Connection role | Capability-level profile default connection slot: normal chat (`chat.connection_id`), party text (response + generation pair), universe reaction (optional; uses the generation role), rewording (`reword.connection_id`), image (`image.connection_id`), image text (`image.text_connection_id`), guided (`guided.connection_id`). |
| Creation default | A profile setting that a new chat or connection copies and then holds; later changes in Settings reach only what is made after them ([configuration](../server/docs/configuration.md#creation-defaults)). |
| Chat connection | `connection_id` of the chat, copied from the default when it is made; none blocks with an inline warning, never a silent substitute; quick switch locks during an active text job. |
| Cache identity | Base URL + secret account + model + cache-affecting variant; never connection row id, sampling/limits, or connection scroll. Same identity shares a cache; different identity is a separate cache. |
| Secret | Write-only encrypted credential referenced by name/account from API rows. |
| Profile / space | Per-account data directory and manager stack (`users/<id>/`); one space per account. |
| Auth modes | Single (default): passwordless first setup creates an admin; this computer and the home network auto-enter. Multi-user: accounts/roles/admin plus invitations. Modes switch both ways with remediation; at least one active admin always exists. |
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
| MCW | Max context window used by scroll budgets (the context size of the connection; no silent fallback). |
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
| Lore trigger methods | Turn, keyword (match window, fuzzy, word order), relevance, probability; OR order; recursion passes (separate); transient; ignore-budget; surfaces. |
| Bundle | Portable archive of library entities (JSON bundle, or a zip archive with its pictures). |
| Shared folder | Public or profile drop folder for exchange files; no automatic import/export. |
| Seed / provenance | Shipped defaults applied to profile config as missing leaves with per-leaf status/hash; reimport resets selected leaves. |
| UI state | Generic server-side JSON rows in one table addressed `(ui, namespace, key, scope)` with revisions and a change feed. |
| UI project / theme folder | Independent app under `ui/<theme>/` (own deps/docs/build); its built static folder lives under the server's themes root and is served at `/<theme>/`. |
| Shipped / start / landing UI | The one the server comes with (`nuxtui`), the one that shows the login page and is given to new accounts, and the one an account gets when it opens the bare address ([static-host](../server/docs/static-host.md)). |
| Saved look | Theme, color set, appearance and custom CSS under one name, kept with the display settings and exchanged as a file. |
| Companion | Optional Node.js LLMLingua-2 sidecar over loopback for prompt compression. |
| Job lost | Typed stream error when a live job cannot be resumed (e.g. server restart); the client resyncs from the state snapshot. |
| Capabilities | `GET /capabilities` handshake: API version, feature flags, build version. |
