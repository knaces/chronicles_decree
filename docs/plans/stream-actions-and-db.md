# Streamed reply actions, rule targets, and `/db` writes (D-052 next slice)

Status: **phases 1-8 landed 2026-11-22**. The rule model, two-section
engine, block-group flags, editor, per-chat disable list, image seed, per-stream
gate (prefix hold, 3 s block cap, retraction), boundary find-on-span rendering,
reply-context command macros (`{{selfid}}`/`{{targetid}}`), `/lastreply`,
`/db` get/set, `POST /chats/{id}/db`, the optional `<db>` block/toggle, and the
COT migration (seeded `rx_preplan_summary`; no `<preplan>` action or
`summarizer` package) are live. The search recent fallback now orders by
position. Pre-release: the rule format was replaced, not migrated. Related:
[llm-instruction-parse.md](llm-instruction-parse.md), **D-111** (extension
table), **D-112** (view pipeline macros/regex, separate), **D-113** (image
delivery/hosting revisit), **D-114** (post-refactor implementation audit:
resolved in this slice; remaining extension work stays D-111/D-112/D-113).

## Core goal - do not lose this

This is a **regex system revamp**, not just a command feature. It generalizes
the old bespoke `<preplan>` COT extractor into one included `from_provider`
rule: the rule strips the block and writes its text to the reply summary
through `/lastreply`. After that migration there is **no original COT
extractor** (`summarizer.Extract`/`<preplan>` action). The Scroll/ScrollCache
engine does not care where a stored summary came from - only that
`chatlog.summary` exists. The image rule is already on the new track
(`from_provider`, boundary, `capture_once`, `/image raw $1`); it is the second
consumer that proved the command seam.

## Two rule sections

The old `inbound`/`outbound` names are retired. Rules live in two structurally
separate lists because their fields differ.

### `from_provider` - provider -> server, destructive, saved

| Target | Meaning |
|---|---|
| `to_user_response` | the universe response to a user message |
| `to_party_response` | the universe response to a party message |
| `to_party_generation` | a party LLM generated turn |

These rules rewrite the incoming message that gets stored. The section carries
a destructive-change note.

### `to_provider` - server -> provider, reactive, never stored

| Target | Meaning |
|---|---|
| `user_message` | the request to the universe for a user message |
| `party_message` | the request to the universe for a party message |
| `party_generation_request` | the request for a party LLM turn |

These rules patch the request as it is built.

### Scope flags (`to_provider` only)

Checked flags select which request text the rule touches; at least one is
required. Each Scroll block is classified **once** into a group when the prompt
is built (`prompt.BlockGroup(block)`), so rules never enumerate sources.

| Flag | Block group | Scroll sources |
|---|---|---|
| `instruction` | prompt instructions/context | `card-instruction`, `card-example`, `card-post-instruction`, `user-supplement` (promptbook), `chat-define`, `final-instruction`, and party **generation instructions** |
| `lore` | reference/context data | `lorebook-baked`, `lorebook-append`, `lorebook-transient`, character-sheet G5 blocks, **`party-cast`**, **`state`**, **`state-writer`**, **`dynamic-note`** (world data, not rules) |
| `scenario` | scenario text | `scenario-instruction`, `scenario-post-instruction` |
| `history` | all chat turns, **including the last reply** | every `chat-turn` block plus `summary-head`; `older_than` (default `-1`) is the cutoff inside this set |

- `history` includes every chat turn, **including the last reply**; `older_than`
  is the scope control inside history.
- **`older_than` is newest-first**: turn 0 is the last reply. A history block is
  included when its age is **greater than** `older_than`:
  - `-1` (default) = last reply + all history;
  - `0` = all history minus the last reply;
  - `x >= 1` = history older than turn x (the newest `x+1` turns are excluded).
- Implementation: the prompt's history blocks already carry an age from the
  newest turn; compare `age > older_than` and walk history bottom-up. The
  common `-1` case needs no counting beyond "all"; only a bounded newest
  window is relevant when a cutoff is set. The prompt is already built, so
  this does not re-enumerate the chat.
- `grouping` blocks are structural delimiters and are never matched.
- "Party members are lore unless the block is an instruction": cast/sheets and
  party lore are `lore`; the party generation prompt text is `instruction`.
- State notes, the state writer instruction, and dynamic notes are **lore**:
  they augment the world, they are not instruction rules.
- `older_than` is enabled only with `history`.
- Flags are OR'd; every combination of groups is valid (e.g. `lore` +
  `scenario`, or `instruction` + `history`).

Confirmed: `card-post-instruction` -> `instruction` (a post-instruction block
is still an instruction), `scenario-post-instruction` -> `scenario`. The one
remaining call is `summary-head` -> `history` (compressed older content).

## Rule shape

```json
{
  "to_provider": [
    {
      "id": "rx_9a2k",
      "name": "strip_tracking",
      "note": "drop stale tracker blocks from older turns",
      "targets": ["user_message", "party_message", "party_generation_request"],
      "find": "<tracker>.*?</tracker>",
      "flags": "is",
      "replace": "",
      "command": "",
      "capture_once": false,
      "instruction": false,
      "lore": false,
      "scenario": false,
      "history": true,
      "older_than": 4,
      "enabled": true
    }
  ],
  "from_provider": [
    {
      "id": "rx_4k9m",
      "name": "image_tag",
      "note": "queue an image and hide the block",
      "targets": ["to_user_response"],
      "boundary_begin": "<image[^>]*>",
      "boundary_end": "</image>",
      "find": "<image>(.*?)</image>",
      "flags": "is",
      "replace": "",
      "command": "/image raw $1",
      "capture_once": true,
      "enabled": true
    }
  ]
}
```

- The list determines the side; there is no `side` field.
- `id` is stable, generated locally (`rx_` + base36 random); copies get a new
  one. Per-chat override is `regex.disabled: ["rx_..."]` in the chat's
  `universe_settings`, cloned with settings/branches.
- `capture_once` is available in **both** sections: run `find` on the first
  valid match and stop instead of scanning for all matches. For
  `from_provider` it also stops the stream gate after the first captured block;
  for `to_provider` it is per block application.
- `note` is list/editor metadata only.
- Boundaries are optional and `from_provider`-only.
- The legacy `direction`/`directions`/`scope` fields and six channel strings
  are removed.

## Boundary semantics (`from_provider` only)

- **No boundary** = no stream scanning. The rule runs once on the entire reply
  at reply finish (the normal final pass).
- **Boundary set** = continuous scanning while the reply streams. The gate
  captures text from `boundary_begin` through `boundary_end`, then `find` runs
  on the captured span. The replacement is computed from the find match
  (`$1..`); text outside the find match is kept. No find match inside the span
  = span emitted unchanged, no command.
- The gate emits the find-processed span at close; commands run once in the
  final pass, never twice.
- The final pass is authoritative: action extraction and `from_provider` regex
  run on the full text, and the result is what gets stored.

## Stream gate (`from_provider` streams)

`server/src/chat/streamgate.go`, pure and tested without storage, wired around
`onDelta` for `to_user_response`, `to_party_response`, and
`to_party_generation`:

```text
visible --(text before earliest possible start)-> prefix
prefix  --(start matches)----------------------> block
prefix  --(cannot match / prefix hold)---------> visible (flush)
block   --(end matches)------------------------> visible (emit find-processed span)
block   --(hard hold / max chars)--------------> visible (release, mark failed for this stream)
```

- Prefix hold ~400 ms; **hard 3 s** open-block hold (constant). On expiry,
  release the text, mark that rule failed for the stream, continue.
- `LiteralPrefix()` prefilter; start regex only on a ~4 KiB tail; end regex
  only inside the block (~8 KiB cap); Go RE2 is linear-time; a start regex
  that can match empty is rejected.
- Built-in action tags (`<preplan>`, `<state>`, `<db>`) are gated too when they
  apply; `MainOnly` actions do not gate party streams.
- **Retraction**: `ReplyEventRetract{Chars int}` + SSE `retract {chars}` (runes,
  current stream); the client trims the pending buffer and re-renders. Used
  for prefix leaks; a cap-released block stays visible and `done` replaces the
  pending box.
- No provider pause; normal prose never holds.

## Editor layouts (two sections)

Each section has its own list, add button, and **collapse all / expand all**.
The collapse line shows enable/id/name/note plus badges (side, target count,
destructive for `from_provider`, flag summary for `to_provider`).

```text
from_provider  [destructive: rewrites the saved message]
  [enabled] id | name | note        (collapse line with badges)
  targets [ToUserResponse | ToPartyResponse | ToPartyGeneration]
  boundary_begin | boundary_end | find | flags
  replace | command
  capture_once toggle
  [copy to to_provider] [delete] [reorder]

to_provider  [reactive request patching, never stored]
  [enabled] id | name | note        (collapse line with badges)
  targets [UserMessage | PartyMessage | PartyGenerationRequest]
  find | flags
  replace | command
  capture_once toggle | instruction | lore | scenario | history [older_than, default -1]
  [copy to from_provider] [delete] [reorder]
```

- Enabled toggle first, then read-only id, then name/note.
- Loaded rules start collapsed, new rules expanded.
- **Copy to the other section** duplicates the rule with the analogous target
  preselected (editable) and a side suffix on the name:
  `user_message` <-> `to_user_response`, `party_message` <->
  `to_party_response`, `party_generation_request` <-> `to_party_generation`.
- Per-chat overrides live in a new **Regex** tab in Chat Settings, showing both
  sections with on/off toggles.

## Engine split

Two compiled engines, because the sides never process the same text:

- `CompileRequest(rules)` -> request engine;
  `ApplyRequest(text, target, kind, age)` + `CommandsRequest(...)`, where
  `kind` is `instruction` | `lore` | `scenario` | `history`. A rule
  matches when its `targets` contain the target and its flags contain the
  block kind (plus the history age window). Targets: `user_message`,
  `party_message`, `party_generation_request`.
- `CompileResponse(rules)` -> response engine; `ApplyResponse(text, target)`
  returns text + commands. Targets: `to_user_response`, `to_party_response`,
  `to_party_generation`.
- `chat/prompt.Messages` derives the block kind from the Scroll block source
  and applies `ApplyRequest`; reply paths apply `ApplyResponse`.
- The seeded `image_tag` lives in `from_provider` / `to_user_response` with
  boundaries.
- Ordering is per section (card rules then profile rules); cross-side order is
  irrelevant.

## Term/API replacement (phase 1)

- Remove `inbound`/`outbound` package docs, `Direction`, `Directions`,
  `TargetChannels`, `MatchesChannel`, `IsOutboundChannel`, and the six channel
  constants.
- Add the six target constants, the block-kind values, and the two engines.
- Replace call sites: prompt assembly (`ApplyRequest` with target + flags),
  reply paths (`ApplyResponse` with target).
- Tests assert request-side rules touch only request text and response-side
  rules touch generated/stored text; scope flags select block groups, and
  `history` includes the last reply.

## Rule changes and Scroll invalidation

Treat a regex rule change exactly like an instruction change:

- Any effective rule edit - profile or card rules, either section, or a
  per-chat `regex.disabled` change - publishes a data change and invalidates
  open Scroll engines (rebuild on the next pull), recompiles the engines, and
  changes the rule revision used by the cache identity. Rule edits are rare, so
  coarse invalidation is the default.
- **Static rules do not invalidate per turn.** An unchanged rule always
  produces the same output; only writes invalidate.
- Rationale: a changed rule can change request text, which invalidates the
  provider prompt cache; treating it like an instruction edit is consistent
  and safe.
- **Optional granularity (deferred optimization, not phase 1):** a
  `from_provider`-only change cannot change request text, and a `to_provider`
  change to history/older blocks often leaves the static prefix intact. A
  later revision-aware check can skip the rebuild when the effective request
  text is unchanged. Do not build it now.
- Tests: any rule edit marks engines dirty and changes the revision; unchanged
  rules produce no invalidation.

## Commands: `/db`, `/lastreply`, `<db>`

One in-process executor. `/db` is generic (filters + an ordinal that always
resolves to one row); `/lastreply` is the only "last reply" convenience and
resolves pending first, committed second. Grammar is key=value; `text=` consumes
the rest of the command verbatim.

### `/db` - committed rows

```text
/db <get|set> [scope=chathistory]
    [turn=<id>]
    [owner=<universe|user|party|ID>] [target=<universe|user|party|ID>]
    [role=<user|assistant|system>] [origin=<normal|party|universe>]
    [images=<exclude|include>]
    [back=<n>] field=<field> [text=<value>]
```

Rules differ by action:

- **`set`**: one of
  - `turn=<id>`, or
  - an explicit `back=<n>` (the sorted position), with optional
    `owner`/`target`/`role`/`origin` filters. No default `back` for a write.
  - A future query filter may be accepted when it resolves to exactly one row.
  - `role`/`origin` alone never select; the position or `turn` does.
- **`get`**: filters are optional and `back` defaults to `0` (newest matching).

- `turn=<id>` selects one committed row exactly. `back` counts matching rows
  **by the real ordering `position`** (newest first), not by row id, `ts`, or
  insertion order; ties break on row id. `back=0` is the newest match.
- **Position is the default ordering everywhere.** Any selector that means
  newest/previous/nth must order by `chatlog.position` (descending for newest,
  ascending for previous), never `id` or DB row order. Add an audit step that
  checks existing turn/draft/image selectors follow this (turns already do;
  verify `/db`, `/lastreply`, and image-related scopes).
- `owner` / `target` are symmetric row filters; numeric values are **party
  attachment ids** (0 = user, >0 = NPC), not a `party#` prefix:
  - `owner=universe` = authored by the universe (main replies and reactions);
  - `owner=user` (or `0`) = the member-0 user row;
  - `owner=party` = any party member; `owner=3` = member 3;
  - `target=universe|user|party|3` mirrors that on the destination side.
  `target=party` matches `party` and `party_group`; numeric targets match
  `TargetMember` or `TargetMembers`. Rows without meta fall back to
  role/member/origin conventions (user turn -> owner=user/target=universe;
  party turn -> owner=member/target=universe; universe turn -> owner=universe,
  target from meta or user).
- `images=exclude` (default) keeps image display rows out of results;
  `images=include` allows them for scopes that can return them. v1
  `scope=chathistory` is message-only, so this is a forward-looking filter.
- Combinations are not pre-validated (e.g. `owner=user target=user` simply
  matches nothing); a no-match error tells the caller to widen or use `turn=`.
- `scope` defaults to `chathistory` in v1; any other scope is rejected until it
  lands.
- v1 field: `summary` (1-2048 bytes, whitespace collapsed; any role). Later
  fields extend the same registry: `text` (destructive, must use the normal edit
  path), `compressed` (compressor-owned, explicit opt-in), `meta.*`, and new
  scopes (state, party, extension D-111). Each entry declares type, max size,
  and write policy.
- `get` returns the value to the composer/debug view. A model-emitted `get` is
  recorded but cannot inject into the current prompt (no tool/return channel
  yet); do not pretend otherwise.
- Writes call `chat.Manager.SetTurnSummary` + `storage.SetChatTurnSummary`:
  one UPDATE, chat lock, `ChangeEdited` notify, activity bump, chat-scoped
  validation. No draft commits, no raw SQL.

### `/lastreply` - pending or committed reply

```text
/lastreply [owner=<universe|user|party|ID>
            [target=<universe|user|party|ID>]]
    field=<field> [text=<value>]
```

- Uses the same owner/target vocabulary as `/db`, applied to the current group
  first:
  1. the pending draft(s) in the current group (the current stream first),
     ordered by `turn_draft.position`;
  2. the current reply's own summary override when no draft exists yet (the
     action result channel);
  3. the newest committed row for that owner/target, ordered by
     `chatlog.position`.
- Defaults: `owner` = the current reply's owner, `target` = its target.
- `owner=universe` with both the main reply and a universe reaction pending is
  ambiguous: default to the main reply; `target=party` (or a numeric target)
  selects the reaction. `owner=party` matching several pending members is
  ambiguous: error and tell the caller to use a numeric owner.
- `owner=user` is rejected (the user row is not a generated reply).
- A not-yet-created cross-member draft gets a group-scoped pending override
  applied at draft creation.
- New `chat.Manager.SetDraftSummary` for pending drafts; the committed fallback
  uses `SetTurnSummary`. Pending writes do not commit the group and do not
  rebuild Scroll.
- v1 field: `summary`; later fields share the registry.

### Context macros (`{{selfid}}`, `{{targetid}}`)

These are **command-level context variables**, filled like the other
placeholders from the generated message's reply meta (`OwnerKind`/`OwnerMember`,
`TargetKind`/`TargetMember(s)`). The user row is party id `0`.

| Macro | Expands to |
|---|---|
| `{{selfid}}` | the owner id: `0` (user), a party attachment id, or `universe` |
| `{{targetid}}` | the target id: `0` (user), a party attachment id, `universe`, or `party` for a party group |

- Party turn -> `selfid=<id>`, `targetid=universe`.
- Universe reply to the user -> `selfid=universe`, `targetid=0`.
- Universe reaction -> `selfid=universe`, `targetid=<party id>` (single) or
  `party` (group).
- Expansion is at the **command** level: the command text is expanded before
  parsing, so `owner={{selfid}} target={{targetid}}` feeds `/db`/`/lastreply`
  directly. `find` and `replace` are not command fields and are not expanded;
  the raw generated text is unchanged.
- Existing `{{self}}` stays the entity/author name macro (card/character);
  these are the granular id variants, not a redefinition.
- Names for display can be added later (`{{selfname}}`/`{{targetname}}`) without
  overloading the id macros.

### Parsing rules (the text tail is unescaped)

- The command is `action` (`get|set` for `/db`; implied `set` for `/lastreply`)
  followed by whitespace-separated `key=value` tokens, except `text=`.
- **`text=` is the last key and consumes the remainder verbatim** (spaces,
  `=`, quotes, newlines, even another `text=`). Trim one leading space after
  `text=` and trim the outer text; internal whitespace is preserved. `text=` is
  required for `set`, rejected for `get`, and empty is invalid for v1
  (`summary` must be non-empty).
- Tokens before `text=` are strict: unknown keys, duplicate keys, or a value
  with spaces are errors. Keys are lower-cased; enum values are lower-cased;
  numeric ids must parse. `text=` appearing before the end is not special
  (everything after is text), so callers must put it last.
- One command per `<db>` block or regex match; multiple actions use multiple
  blocks. Values are validated by the field registry after parsing.

### Model block `<db>`

`from_provider` replies only (`to_user_response`, `to_party_response`), default
off, stripped like `<state>`, bodies are `/db` or `/lastreply` commands.
Instruction text lives in `defaults/defines/instructions.json user.db`, added
by a volatile action-writer contributor when enabled. Per-chat toggle
`actions: {"db": false}`. Errors are non-fatal.

### Dispatch and routes

- One parser/executor shared by the `<db>` action, regex commands, and the
  composer.
- Composer `/db` uses one typed route `POST /chats/{id}/db {command}` because
  filters/ordinals are resolved server-side; `/lastreply` is model/rule-only.
  (A client-side `PATCH turn {summary}` mapping would duplicate the filter
  resolver, so the generic route is justified.)
- `/db get` returns the value for the composer/console; model get is logged only.
- Authority: active profile + chat only; owners/ids validated; admin cannot
  cross profiles.
- Extension target (D-111): `/db ... scope=extension ...` later; the registry is
  shaped for it.

### Replacing the `<preplan>` COT extractor (core refactor)

The old source of summaries is the bespoke pipeline: the `<preplan>` action in
`chat/actions.go`, `summarizer.Extract` in the reply/party/universe paths, and
`preplanSummary` feeding `CreateDraft`. The insert writer (`AppendReply*` ->
`chatlog.summary`) exists; what is missing is an **update/current-reply** writer
and the generalized source. This is what phases 5-7 replace:

- Add a seeded `from_provider` rule (id `rx_preplan_summary`):
  ```json
  {
    "name": "preplan_summary",
    "note": "Extract the <preplan> COT anchor into the reply summary and hide the block.",
    "targets": ["to_user_response", "to_party_response", "to_party_generation"],
    "boundary_begin": "<preplan>",
    "boundary_end": "</preplan>",
    "find": "<preplan>([\\s\\S]*?)</preplan>",
    "replace": "",
    "command": "/lastreply field=summary text=$1",
    "capture_once": true,
    "enabled": true
  }
  ```
  `$1` expands from the find capture; `text=` consumes the remainder; the rule
  works for the main reply, party turns, and universe reactions. If a stream
  does not emit `<preplan>`, nothing matches.
- Remove the `<preplan>` entry from `chat/actions.go`, the
  `summarizer.Extract` calls, and `preplanSummary`. `extractReplyBlocks` returns
  only the visible text; no summary is passed into `CreateDraft` from the old
  extractor.
- Commands must run **after the draft exists** on every path (main, party,
  universe, regeneration). `/lastreply` then writes the draft's summary. If the
  rule is disabled/deleted, the block stays visible and the summary is empty
  (Scroll falls back to compressed/original text) - that is the user's choice,
  not a silent fallback to the old extractor.
- The image rule is already migrated; verify the seed, remove any remaining
  special-case path if found, and keep `/image raw $1` as the command consumer.
- Tests: the rule strips `<preplan>` and writes the summary; the committed turn
  carries it; disabling/removing the rule leaves the block visible and the
  summary empty; no `summarizer` references remain.

## Implementation fit (audited against the current code, 2026-11-22)

The design matches the existing model; these are the concrete seams and gaps:

- **Meta fields exist exactly**: `storage.TurnMeta{OwnerKind, OwnerMember,
  TargetKind, TargetMember, TargetMembers, ...}` (`storage/turnmeta.go`).
  Current values in use: main `owner=universe target=user`; party
  `owner=party/<id> target=universe`; universe reaction
  `owner=universe target=party|party_group` (+ `TargetMember(s)`); user
  `owner=user target=universe`; greeting `owner=greeting target=user`
  (`chat/turns.go`, `chat/reply.go`, `chat/party_turns.go`,
  `chat/party_universe.go`, `chat/draft_greeting.go`). The `owner`/`target`
  filters map directly onto those fields; greeting rows need an owner value
  decision (`greeting`, or map to `universe`).
- **Party ids are the attachment index**: `party.id` (0 = user, monotonic >0 =
  NPC, `storage.NextPartyID`). Numeric `owner=3`/`target=3` are those ids.
- **Position ordering**: `chatlog` reads use `ORDER BY position` (full list
  ascending; newest window `position DESC, id DESC`), `turn_draft` uses
  `ORDER BY ..., position, slot`, and `image` uses `position DESC, id DESC`
  (`storage/chatlog_read.go`, `storage/drafts.go`, `storage/image.go`). This
  matches the rule. **One exception to fix:** the search "recent" fallback
  (empty query) orders by `c.ts DESC, c.id DESC`
  (`storage/search.go`); switch it to `c.position DESC, c.id DESC` and add a
  test. `turn_group` orders by `created_at` but that is a group list, not turn
  order; `/lastreply` uses the current group only.
- **Drafts already carry position + meta** (`turn_draft.position`,
  `turn_draft.meta`) and variants carry `Summary` (`chat/variants.go`,
  `storage/drafts.go`), so pending resolution and draft summary updates have
  what they need.
- **Summary writers**: the insert path already exists (`AppendReplyMeta` /
  `AppendChatTurn` write `chatlog.summary`), and the old source is
  `summarizer.Extract`. There is no **update** writer for a committed row and
  no draft-summary setter. Phases 5-6 add those; phase 7 replaces the source
  with the seeded `<preplan>` rule. Scroll's summary head reads any stored
  summary (`scroll/allocate.go summaryTurnText`), so the source is irrelevant.
- **Command context (landed):** `runRegexCommands` and `action.Request` now
  carry the reply context (`owner`/`target`), so `{{selfid}}`/`{{targetid}}`
  expand at command execution. `regex.CompileMacros` expands
  `{{user}}`/`{{self}}`; the id macros survive compile (no collision).
- **`{{self}}` stays entity-name**; `{{selfid}}`/`{{targetid}}` are new and
  command-level only.
- **`scope=chathistory` is chatlog-only**; images live in the separate `image`
  table, so `images=exclude` is a forward-looking filter for future scopes, not
  a v1 effect. User asks to remove image results: default `exclude` is correct.
- **`/db` route and `<db>` action (landed):** `POST /chats/{id}/db`, the
  strip-only `<db>` action, the volatile action-writer instruction, and the
  `actions.db` toggle exist as described above.

## Post-refactor audit (D-114, 2026-11-22)

- **Position ordering:** every turn/draft/image selector orders by `position`;
  the search recent fallback was the one exception and now uses
  `position DESC, id DESC`. `turn_group` still orders by `created_at`, which is
  a group list, not turn order.
- **Summary source:** the `summarizer` package and `<preplan>` action are gone.
  The seeded `rx_preplan_summary` rule strips the block and runs
  `/lastreply field=summary text=$1`; pending writes go through
  `SetDraftSummary`, committed writes through `SetTurnSummary` ->
  `storage.SetChatTurnSummary`. Disabling/deleting the rule leaves the block
  visible and the summary empty.
- **Command order:** `<db>` bodies and response-rule commands run after the
  draft exists on the main, party, universe-reaction, and both regeneration
  paths. `/lastreply` sees the current group's drafts first, then holds a
  summary for an imminent or placeholder draft, then falls back to the newest
  committed row by position.
- **`<db>` toggle:** the block is stripped like `<state>`; its bodies execute
  only when `actions.db` is on. The instruction is a volatile action-writer
  block in the state-writer slot. The composer route is explicit and not
  gated.
- **Macros:** `{{selfid}}`/`{{targetid}}` expand in command text only; find,
  replace, and generated text are untouched. `{{self}}` stays the entity name.
- **Image rule:** unchanged; `from_provider`/`to_user_response`, boundary,
  `capture_once`, `/image raw $1`.
- **Known gaps (tracked separately):** model `/db get` has no return channel
  (the value is returned to the caller and dropped); `images=include` is
  forward-looking because v1 `scope=chathistory` is message-only; extension
  scopes (D-111), view-side macros/regex (D-112), and image delivery (D-113)
  remain separate projects.

## UI post-processing (D-112, separate)

Macros stay live. The review's note is a **view** change: apply macros +
`from_provider` regex to rendered history text (display-only) on top of
rich-text, so the view matches the transformed output. No storage/submission
change; tracked separately.

## Phases

| Phase | Scope | Effort |
|---|---|---|
| 0 | Confirm remaining decisions | S |
| 1 | Rule model/editor/engine split (landed) | M-L |
| 2 | Stream gate for `from_provider` + retraction (landed) | M |
| 3 | Boundary gates: find-on-span, LiteralPrefix (landed) | M |
| 4 | Reply context plumbing + `{{selfid}}`/`{{targetid}}` command expansion; `runRegexCommands`/`action.Request` carry owner/target (landed) | M |
| 5 | `/lastreply` pending -> current override -> committed; `SetDraftSummary`; command phase after draft creation (landed) | M |
| 6 | `/db` generic executor (`get`/`set`, filters, `back` by position, summary, images filter); `SetTurnSummary`; `POST /chats/{id}/db`; `<db>` action/instruction/toggle (landed) | M-L |
| 7 | COT migration: seed `rx_preplan_summary`; remove `<preplan>` action/`summarizer.Extract`/`preplanSummary`; unify command order; verify the image rule (landed) | M |
| 8 | Position-ordering audit/fix (`storage/search.go` recent fallback) + D-114 full implementation audit (landed) | M |
| 9 | View pipeline macros/regex (D-112, separate) | S-M |
| 10 | Extension table (D-111, separate) | M-L |
| 11 | Image delivery/hosting revisit (D-113, separate) | M-L |

Not planned: Risor/scripting; per-member rule targeting.

## Tests

- Sections: two lists; targets valid per section; no cross-section ids; copy
  mapping; per-chat disable.
- Request engine: each flag selects the right block kind; `history` includes
  the last reply; `older_than` defaults to `-1` and `age > older_than` gives
  `-1` = all, `0` = minus last reply, `x` = older than turn x; multiple flags
  OR.
- Invalidation: any rule edit marks the engine dirty and changes the revision;
  unchanged rules produce no invalidation; the optional revision-aware skip
  (from_provider-only / static-prefix-preserving changes) is deferred and not
  tested now.
- Response engine: targets route to the right reply text; boundaries gate;
  final pass stores the transform.
- Rules: id assignment, notes, `capture_once` first match in both sections,
  clean-break parse.
- Gate: no boundary = final-only; boundary = continuous scan; no hold in prose;
  literal/regex starts; split starts; prefix leak retract; find-on-span;
  no-find span unchanged; 3 s cap; max chars; EOS; MainOnly party filtering;
  retract rune counts.
- Commands (`/db`): `turn` exact; `owner`/`target`/`role`/`origin` filters;
  `back` picks the nth newest match **by position**; no default `back` for set;
  out-of-range/contradictory selectors error; exactly one row for set; `get`
  returns the value; `images=exclude` default.
- Commands (`/lastreply`): pending draft wins; current-reply override when no
  draft exists; committed fallback by position; `owner=universe` main vs
  `target=party` reaction; cross-member pending override; `owner=user`
  rejected; field/type validation.
- Context macros: `{{selfid}}`/`{{targetid}}` expand from reply meta in command
  text only (party -> member/universe; main -> universe/0; reaction ->
  universe/member or party); no expansion in find/replace/raw text; user = 0.
- COT migration: the seeded `rx_preplan_summary` rule strips `<preplan>` from
  the streamed/stored reply and writes its capture to the draft summary;
  disabling/removing the rule leaves the block visible and the summary empty;
  no `summarizer` references remain; image rule still strips/queues.
- Position audit: recent search fallback, `/db` `back`, `/lastreply` committed
  fallback and draft selection all order by position; add regression tests.
- WebUI: two sections, collapsed/expand-all, badges, enabled/id order, flags,
  Regex tab, command help, retract trim.

## Risks

| Risk | Mitigation |
|---|---|
| Scope-flag mapping ambiguous | Pin the block-kind partition before phase 1; tests per flag |
| Two sections vs one list | Two lists in storage; no side field |
| Term/API rename touches many call sites | One mechanical pass; tests assert request vs response text |
| 3 s hold hides text | Open blocks only; short prefix hold; release + final pass |
| Boundary regex cost | Bounded windows, LiteralPrefix, RE2 linear, empty-match rejected |
| Find mismatch in span | Span unchanged, no command |
| Commands writing history | Summary-only, `from_provider` replies, opt-in, capped, chat-scoped |

## Open decisions

1. `summary-head` -> `history`: confirm (the last remaining source placement;
   the rest are pinned).
2. `/db` grammar: key=value, `text=` last and unescaped - confirm.
3. `/db set` requires `turn=` or an explicit `back=` (position order) with
   optional owner/target/role/origin filters; `get` defaults `back=0`. No
   role/origin-only writes. Confirm.
4. `owner`/`target` values are `universe|user|party|<party attachment id>`
   (numeric, no `party#` prefix); `party` is the wildcard. Confirm.
5. All newest/previous/nth selection orders by `position` (not id/ts/row order);
   add an audit + tests for turns, drafts, and images. Confirm.
6. `/lastreply owner=universe` defaults to the main reply; `target=party`/numeric
   selects the reaction; `owner=party` across several pending members errors.
   Confirm.
7. Context macros are `{{selfid}}`/`{{targetid}}`, command-level only, expanding
   to `0` (user), a party attachment id, `universe`, or `party` (group target).
   Existing `{{self}}` remains the entity/author name. Confirm.
8. Composer `/db` uses the generic `POST /chats/{id}/db {command}`;
   `/lastreply` stays model/rule-only. Confirm.
9. Model-emitted `/db get` is logged but not injected into the prompt (no tool
   channel yet). Confirm or defer `get` for the model path.
10. Field registry v1 is `summary` only; `text`, `compressed`, `meta.*`, and the
    extension scope are later. `text=` empty is invalid for v1. Confirm.
11. COT migration: seed `rx_preplan_summary` exactly as above (boundary + find +
    `/lastreply field=summary text=$1`), remove the `<preplan>` action and
    `summarizer.Extract`, and require commands to run after draft creation.
    Confirm the rule shape and the removal.
12. Greetings are static first messages; they are not macro/command targets.
    `/db turn=<id>` can still address a greeting row explicitly; no
    `owner=greeting` needed.
13. The search "recent" fallback (`storage/search.go`, empty query) switches to
    `position DESC`; add the position audit/tests.
14. **D-114** tracks the full post-refactor implementation audit after this
    lands: missing/undocumented implementations, dead code, remaining old
    extractors, and any surface that still bypasses the position rule.
