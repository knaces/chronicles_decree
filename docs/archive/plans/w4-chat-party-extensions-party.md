# W4 party phase spec

**Parent:** [w4-chat-party-extensions.md](w4-chat-party-extensions.md). **Design:** [party.md](../../../server/docs/party.md), [chat.md](../../../server/docs/chat.md), [prompting-cache.md](../../../server/docs/prompting-cache.md), [streaming.md](../../../server/docs/streaming.md), [http-api.md](../../../server/docs/http-api.md), [storage.md](../../../server/docs/storage.md). Chat specs: [w4-chat-party-extensions-chat.md](w4-chat-party-extensions-chat.md).

Freezes party state DDL (appended to chat tier migration 2), party manager ownership/selection contracts, party route/DTO names, and phase P acceptance.

## 1. Frozen DDL (chat tier migration 2, party tables)

Added in the same storage change as the chat core tables; columns are real columns per storage rules.

```sql
CREATE TABLE party_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  next_member_seq INTEGER NOT NULL DEFAULT 1 CHECK (next_member_seq >= 1),
  order_mode TEXT NOT NULL DEFAULT 'roster' CHECK (order_mode IN ('roster', 'random')),
  response_mode TEXT NOT NULL DEFAULT 'individual' CHECK (response_mode IN ('individual', 'individual-turn', 'grouped')),
  universe_reaction TEXT NOT NULL DEFAULT 'off' CHECK (universe_reaction IN ('off', 'user', 'grouped', 'individual')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE party_member (
  member_id TEXT PRIMARY KEY,
  position INTEGER NOT NULL DEFAULT 0,
  is_user INTEGER NOT NULL DEFAULT 0 CHECK (is_user IN (0, 1)),
  name TEXT NOT NULL DEFAULT '',
  character_id TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  present INTEGER NOT NULL DEFAULT 0 CHECK (present IN (0, 1)),
  trigger_mode TEXT NOT NULL DEFAULT 'normal' CHECK (trigger_mode IN ('normal', 'sticky')),
  triggers_json TEXT NOT NULL DEFAULT '[]',
  toggles_json TEXT NOT NULL DEFAULT '{}',
  toggle_state_json TEXT NOT NULL DEFAULT '{}',
  last_spoke_turn INTEGER NOT NULL DEFAULT 0,
  connection_id TEXT NOT NULL DEFAULT '',
  overrides_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX idx_party_member_position ON party_member(position, member_id);
```

- `party_state` is one aggregate row (`id=1`) created with the chat's party state; `revision` is the roster/party CAS token for `PUT /party`.
- User/persona row: reserved `member_id = 'user'`, `is_user = 1`, `position = 0`, always present; `character_id` selects a persona character sheet or empty for the profile persona. NPC member ids are decimal strings allocated from `next_member_seq` (`"1"`, `"2"`, ...), allocated once per new member and never recycled after removal.
- Per-member persistence: `enabled`; `present`, `last_spoke_turn`, `toggle_state_json` (sticky presence/flow state); `trigger_mode` (`normal|sticky`), `triggers_json`, `toggles_json`; `connection_id` member override; `overrides_json` typed per-member overrides owned by party manager: `response_connection_id`, `generation_connection_id`, `instruction_append` (strings; trimmed; empty `instruction_append` allowed; unknown keys/non-strings reject).
- Connection precedence: member connection/overrides -> chat party-response/generation override (`party.response_connection_id`/`party.generation_connection_id`) -> party/group role connection -> chat connection; frozen as `party.ResolveConnection(ConnectionChoice)` (W5 selects chat override and role connection by call kind). Prompt layering: shipped -> profile `prompting.party.instruction_append` -> member `overrides.instruction_append`.
- Chat settings: sparse `party.enabled` absent defaults enabled (opt-out); only explicit false disables (`party.PartyEnabled`).
- Per-turn selection is computed, never stored: nothing writes selection/order list rows; turn membership remains derived from `chat_row (position, id)` and party never creates a boundary/turn.

## 2. Ownership, selection, and stage contracts

- Package layout (frozen): `server/internal/party/**` owns party state, roster, triggers, sticky presence, selection, and stage ordering; it is the single SQL writer of `party_state`/`party_member` and opens chat data through `*chat.Store` sessions. `httpapi/party_*.go` owns party route registration/DTOs/handlers. `chat` does not import `party` (avoid package cycles): chat's `PromptSource` consumes party through an injected reader interface/closure (`party.Manager.PromptRoster(ctx, tx storage.Tx) (scroll.PartyRoster, error)`), wired in `space` phase I; chat branch copies party state through `party.Manager.Clone(ctx, srcTx, dstTx storage.Tx) error` (partitioned reads/writes; single party writer) provided by phase P and called by chat's branch transaction.
- Roster/lifecycle: chat creation initializes `party_state` (defaults above) and the user row from the profile persona selection (`ProfilePersona` hook; space wires profile key `party.user_character_id`, empty row fallback when unset); party manager updates roster/settings/member config with CAS on `party_state.revision`; new member inserts allocate the next `member_id` and increment `next_member_seq`; deleting a member deletes its row and leaves the id retired; user row cannot be deleted or reordered from position 0; `overrides_json`/`triggers_json`/`toggles_json`/`toggle_state_json` are strict validated JSON shapes for their declared keys (unknown keys rejected); preserved stored `toggle_state` sanitizes to declared boolean entries (corrupt stored values never become PUT validation errors).
- PUT omission matrix: `User` full replace (empty name resolves from character display name when `character_id` set, else empty; empty `character_id` clears); `Order`/`ResponseMode`/`UniverseReaction` required non-empty valid enum; `Members` omitted/nil clears NPC roster, existing ids update in place, empty id allocates next non-recycling id, unknown/retired id validates, omitted ids remove; member scalars `Name`/`CharacterID`/`ConnectionID` replace (empty clears; empty name resolves from character); empty `TriggerMode` normalizes to `normal`; nil pointer/slice/map fields (`Enabled`, `Present`, `LastSpokeTurn`, `Triggers`, `Toggles`, `ToggleState`, `Overrides`) preserve existing flow state, non-nil replaces (empty non-nil clears); new members default enabled true, present false, normal trigger mode, empty collections, turn 0; `expected_revision` must equal current revision (0 on existing conflicts with current `Party`).
- Selection per turn: pure function over roster state + turn/trigger context: candidates are enabled, resolvable members (missing character -> skip or stage error, never a synthetic boundary); disabled/unresolvable skipped with no presence change. `normal` ignores persisted `Present` and fires solely via `memberFires`; `sticky` with `Present=true` is selected every turn regardless of triggers/toggles until `OFFSTAGE`/removal/config; `sticky` with `Present=false` enters only via `memberFires` and records `Selection.PresenceChanges[id]=true` (true-only newly entering map). `Manager.ApplyPresence(ctx, chatID, sel)` persists entering presence in one write transaction (revision/clock) with one `ChangeParty` publish after session release; `ApplyOffstage(p, memberID)` remains pure and callers persist via `SetPresent(false)`. Ordering is `roster` (position order) or `random` with injectable seed/Rand; `random` shuffles output order and breaks equal `LastSpokeTurn` ties in `individual-turn` by randomized order rank (not roster id/ID tie). Response mode `individual` selects all triggered members, `individual-turn` selects one triggered member, `grouped` selects the group call (`party:group`); universe reaction mode `off|user|grouped|individual` selects reacting members (`user` adds deferred notice only when members are selected, no call). Selection never mutates chat rows/settings.
- Trigger grammar freeze: `always`; `keyword:<non-empty csv>` (reject empty/blank entries); `turn:(universe|round|any):<every>=1>`; `probability:<finite 0..1>`; `toggle:<declared toggle name>`; unprefixed token matches active label `TriggerContext.Active[token]`; `Explicit[id]`/`Active[id]` select member directly; no triggers and no toggles fires every turn. PUT validation rejects malformed prefixed tokens, unknown colon prefixes, and undeclared toggle tokens against effective toggles; stored legacy malformed/unknown-prefix tokens are tolerated at read/eval and never fire (stored toggle tokens evaluate via active toggle state; undeclared tokens only reject at PUT). `toggle_state` trims input keys and rejects blank/trimmed duplicates and undeclared toggles.
- Stage slot math (single helper in party package; chat manager owns position allocation/row writes): primary main stage sits at `boundary_position + 1000`; party member `seq` sits at `main + seq*1000` (seq 1..N); grouped party one `party:group` at `main+1000`; universe slots start at `main + (partyStageCount+1)*1000` where `partyStageCount = len(PartyStageSlots)` (grouped party count 1 -> universe at `main+2000`; individual N -> universe at `main+(N+1)*1000`; grouped universe one `universe:1`, individual M `universe:1..M`; no gaps/collisions). Every slot is reserved before its call starts through the chat manager's shared stage allocator (`StageReserver` has `ReserveStage` + `DropStage`); `ReserveStageSlots` validates duplicate stage names before reserving any, and on failure at slot i drops previously reserved slots `[0..i)` in reverse via `DropStage`, returning the original reserve error. W5 runner settles/drops stages through chat overlay helpers (`Stages`/`DropStages`, owned by chat). Party/universe stages never open/modify a turn/boundary; party rows carry `member_id`, `origin = party` (or `universe`), `meta.phase = party`/`universe`; grouped output parses `<turn character="Name">...</turn>` sections into per-member rows per [party.md](../../../server/docs/party.md); empty/silent stage removes with no row; every started stage ends in exactly one terminal event.
- Grouped mapping freeze: case-insensitive trimmed display-name first match; one `MemberSection` per `member_id` max; duplicate sections mapping to the same member merge in original order joined with `"\n\n"`; blank sections are silence/dropped; unmatched sections stay unmatched in original order.
- Prompt roster conversion: `PromptRoster` returns `scroll.PartyRoster` with members ordered by position (including user row `IsUser=true`, `ID="user"`), `Names` populated for all roster members, user `Persona`, member `ConnectionID`, and shallow-cloned `Overrides`; character resolution happens in the source using W2 character manager, not in party SQL.
- Publish/flow guards: party writes release the chat session before publishing one `ChangeParty`; validation/conflict/no-op writes publish nothing; `SetPresent`, `RecordLastSpoke`, and `SetToggleState` skip revision/updated_at/publish when the stored value is unchanged.
- Branch/delete: `Clone` copies `party_state` (preserving `next_member_seq` so ids stay non-recycling in the branch) and all member rows between chat DB transactions; chat delete removes the DB file (party state included); no direct SQL from other packages.

## 3. Frozen party route/DTO names (`RegisterPartyRoutes`)

All `AccessSession`; handler files `httpapi/party_routes.go`, `party_dto.go`, `party_handlers.go`; JSON snake_case, unix ms timestamps, int64 CAS. Party never creates turns/boundaries; actions that generate party responses remain W5 owner actions (`/party` command maps to R3).

| Method / path | Request | Response |
|---|---|---|
| `GET /chats/{id}/party` | `NoRequest` | `PartyResponse{Party Party}` |
| `PUT /chats/{id}/party` | `PartyPutRequest{ExpectedRevision int64; User PartyUserInput; Members []PartyMemberInput; Order string; ResponseMode string; UniverseReaction string}` | `PartyResponse{Party Party}` |

DTO shapes:

- `Party{User PartyUser; Members []PartyMember; Order string; ResponseMode string; UniverseReaction string; CreatedAt int64; UpdatedAt int64; Revision int64}`.
- `PartyUser{Name string; CharacterID string}`; `PartyUserInput{Name string; CharacterID string}`.
- `PartyMember{ID string; Name string; CharacterID string; Enabled bool; Present bool; TriggerMode string; Triggers []string; Toggles map[string]bool; ToggleState map[string]any; LastSpokeTurn int; ConnectionID string; Overrides map[string]any; CreatedAt int64; UpdatedAt int64; Revision int64}`.
- `PartyMemberInput{ID string; Name string; CharacterID string; Enabled *bool; Present *bool; TriggerMode string; Triggers []string; Toggles map[string]bool; ToggleState map[string]any; LastSpokeTurn *int; ConnectionID string; Overrides map[string]any}`. `PUT` follows the omission matrix in section 2: existing ids update in place preserving nil pointer/slice/map flow state, new members (empty `ID`) allocate a new non-recycling id, omitted ids are removed, user row configured by `User` and always returned at position 0, empty `TriggerMode` resets `normal`; `Order` in `roster|random`, `ResponseMode` in `individual|individual-turn|grouped`, `UniverseReaction` in `off|user|grouped|individual` required non-empty valid enums (invalid/empty -> 400 validation); revision mismatch or `expected_revision=0` on existing -> 409 conflict with current `Party`.
- `PartyResponse{Party Party}` wraps the full aggregate; no per-member mutation routes in W4.

## 4. P phase acceptance

- Party state/roster: defaults created at chat creation; user row fixed at position 0; new member ids allocate monotonically and removed ids never recycle; duplicate ids/unknown fields/invalid enums rejected; omission matrix and required-field validation covered table-driven; CAS revision conflict (including `expected_revision=0`) returns current; deleted member retirement persists; `Clone` preserves state/counter and branches independently; `instruction_append` member override validates/trims; `toggle_state` trims input keys and sanitizes preserved corruption; malformed trigger tokens and undeclared toggle tokens reject at PUT while legacy stored tokens are tolerated and never fire.
- Selection/trigger/sticky: per-turn selection candidates enabled+resolvable; sticky present selected every turn without triggers; entering sticky reports true-only `PresenceChanges` and persists via `ApplyPresence`; normal ignores persisted `Present`; disabled/unresolvable skipped with no presence change; roster vs seeded random ordering and random rank tie-break in `individual-turn` (same seed deterministic, different seeds pick either tied member); `OFFSTAGE`/`SetPresent(false)` clears next-turn selection; `individual`/`individual-turn`/`grouped` / universe `off|user|grouped|individual` selections (`user` deferred notice only when members selected); missing character skipped/error policy; `Select` never mutates chat rows/boundaries/notifies; grouped duplicate sections merge per member with `"\n\n"`.
- Stage/position: slot math helper vectors using party stage count (`len(PartyStageSlots)`): boundary+1000, main+seq*1000, grouped party at main+1000 with universe at main+2000, individual N with universe at main+(N+1)*1000, grouped/individual universe stages; party/universe never opens a boundary/turn; grouped parse mapping/merge/empty silence/unmatched policy (parse/commit owned by W5); `ReserveStageSlots` duplicate validation before reserving, reverse rollback via `DropStage` on failure returning original error, shared chat allocator (no second allocator) with grouped+universe real-allocator coverage; reservation leaves no overlay/position leak.
- Prompt/connection: `PromptRoster` fills `ConnectionID`, shallow-cloned `Overrides`, user `Persona`, order/names; `ResolveConnection` precedence vector; `party.enabled` absent defaults enabled; `PromptRoster`/party settings parser tests; `RecordLastSpoke`/`SetToggleState` same-value no-op guards; Put/flow writes release session before publish (callback subscriber Get test) and success/validation/conflict publish behavior; published `ChangeParty` counts.
- Routes/tests: route registration metadata through `DefaultRouteModules`, strict body decode, validation/conflict envelopes, GET/PUT party roundtrip, docsgen metadata builds.
