# Party and universe reactions (secondary support)

**Purpose.** Let a chat host a cast of characters (the party) that speak alongside the primary assistant without becoming turn boundaries, and let the universe react to the conversation or to party messages. Party is secondary support: it adds stages to a turn, never a second conversation model.

## Model

- **Roster:** chat-scoped party members referencing characters; new-chat roster seeds from active card `cast` rows. Row 0 is the user/persona (profile persona selected via key `party.user_character_id`, or a selected character persona, feeding `{{user}}`/chat define; when neither is configured the row stays empty until configured via `PUT /chats/{id}/party`, with explicit empty-name fallback); NPC member ids come from a non-recycling roster counter. Each member has enabled, character sheet, connection id, typed overrides (`response_connection_id`, `generation_connection_id`, `instruction_append` strings), trigger/toggle config, flow state (`present`, `last_spoke` turn, toggle state).
- **PUT contract:** `User` full replace (empty name resolves from character display name when `character_id` set, else empty; empty `character_id` clears); `Order`/`ResponseMode`/`UniverseReaction` required valid enums; `Members` omitted/nil clears the NPC roster, existing ids update in place, empty ids allocate the next non-recycling id, unknown/retired ids validate, omitted ids remove; member `Name`/`CharacterID`/`ConnectionID` replace (empty clears; empty name resolves from character); empty `TriggerMode` resets to `normal`; nil pointer/slice/map fields (`Enabled`, `Present`, `LastSpokeTurn`, `Triggers`, `Toggles`, `ToggleState`, `Overrides`) preserve existing state, non-nil replaces (empty non-nil clears). New members default enabled true, present false, normal trigger mode, empty collections, turn 0. `expected_revision` must equal current `party_state.revision` (0 on existing is a conflict with current `Party`).
- **Selection:** per turn only enabled, resolvable members are candidates; disabled/unresolvable members are skipped with no presence change. A `sticky` member with `Present=true` is selected every turn regardless of triggers/toggles until `OFFSTAGE`, removal, or config; a `sticky` member with `Present=false` enters only when `memberFires` and is recorded in `Selection.PresenceChanges` (true-only newly entering ids) persisted with `Manager.ApplyPresence`; `normal` members ignore persisted `Present` and fire solely via `memberFires`. `OFFSTAGE`/`SetPresent(false)` clears presence so the next turn selects only by trigger. Order is roster or random (seeded/injected Rand); random shuffles output order and breaks equal `LastSpokeTurn` ties in `individual-turn` by randomized order rank (not roster id), keeping LastSpokeTurn fairness. `individual-turn` picks one triggered member.
- **Trigger grammar:** `always`; `keyword:<non-empty csv>` (case-insensitive substring); `turn:(universe|round|any):<every>=1>` (count multiple); `probability:<finite 0..1>`; `toggle:<declared toggle name>`; unprefixed tokens match `TriggerContext.Active[label]` active-label fallback. `memberFires` first selects on `Explicit[memberID]` or `Active[memberID]`, then active declared toggles, then trigger tokens; no triggers and no toggles fires every turn. PUT validation rejects malformed prefixed tokens, unknown colon prefixes, and undeclared toggle tokens against effective toggles; stored legacy malformed/unknown-prefix tokens are tolerated at read/eval and never fire (stored toggle tokens evaluate against active toggle state; undeclared ones are rejected only at PUT). `toggle_state` input keys trim (reject blank/trimmed duplicates) and validate against trimmed declared toggles; preserved stored toggle state sanitizes to declared boolean entries so stored corruption never becomes a PUT validation error.
- **Response modes:** party `individual` (one call per selected member), `individual-turn` (one member this turn), `grouped` (one call for the group; output parsed as `<turn character="Name">...</turn>` sections into one row per member). Grouped mapping: case-insensitive trimmed display-name first match; one section per member id max, duplicate sections for the same member merge in original order joined with `"\n\n"`; blank sections are silence/dropped; unmatched sections stay unmatched. Universe reaction: `user` (no call; deferred notice accompanies selection only when members are selected), `grouped` (one reaction call), `individual` (one call per reacting member). Party never owns a boundary/turn opener.
- **Stages and positions:** `party:<memberId>` per member, `party:group` for grouped calls, `universe:<n>` for universe reactions. Primary main at `boundary+1000`; party member `seq` at `main+seq*1000`; grouped party has one `party:group` at `main+1000`; universe slots start at `main+(partyStageCount+1)*1000` where `partyStageCount = len(PartyStageSlots)` (grouped party count 1 -> universe at `main+2000`; individual N -> universe at `main+(N+1)*1000`; grouped universe one `universe:1`, individual M `universe:1..M`; no gaps/collisions). Every slot is reserved before its call starts through the chat manager's shared stage allocator (`StageReserver` `ReserveStage`/`DropStage`); duplicate stage names reject before any reservation; reserve failure rolls back earlier slots in reverse and returns the original error. A dropped/empty stage emits a terminal remove and no row.

## Prompt and cache

- Party prompts use the `party` surface: profile `party-piggyback` when the call shares the chat's provider identity (`ProviderIdentityKey`) and specialization is off (connection `party.specialize` false default; reuses the party-surface payload prefix; party instructions, member info/example, wrapper blocks, main are volatile), else `party-short` (grouping `party_rows`, own leading prefix, universe instructions excluded; connection `party.max_window` int default 0 = connection context size caps the short window).
- Universe reactions use the `universe` surface: `universe-party` (piggyback prefix) or `universe-short`; the primary/party row is the main (stripped from history) and reacting members/results are appended as profile blocks.
- Party/universe instruction layering: shipped text -> profile `prompting.party.instruction_append` -> chat/party instruction append overrides (additive; clear restores profile/shipped) -> member `overrides.instruction_append`; universe instruction append text layers shipped -> profile -> chat/party overrides; wrapper/header/footer/pacing/final text are profile fields; `{{party}}` expands in party builders; character personality/example are party-generation-only blocks; profile `prompting.party.example` owns party example (`party_example` dropped). `PromptRoster` fills roster order, resolved `Names`, user `IsUser`/`Persona`, member `ConnectionID`, and shallow-cloned `Overrides`. Settings (resolved connection snapshot, scroll settings, prompt pieces, roster overrides) snapshot per call; connection changes affect only later calls.
- Connection precedence (one resolver `party.ResolveConnection`, first trimmed non-empty in table order wins): profile role defaults are the party text pair `party.role.response_connection_id` + `party.role.generation_connection_id` (written together; universe reaction default is optional and uses the generation role); per-chat party overrides are live values -- clear restores the profile default, and a missing default with no configured candidate blocks with typed `not_configured` error/skip (no silent substitute).

| Call kind | Member column | Chat party override | Profile role | Chat connection |
|---|---|---|---|---|
| `party_member` | member `overrides.response_connection_id`, else member `connection_id` | `party.response_connection_id` | `party.role.response_connection_id` | `connection_id` |
| `party_group` | empty | `party.generation_connection_id` | `party.role.generation_connection_id` | `connection_id` |
| `universe_reaction` individual | reacting member `overrides.generation_connection_id`, else member `connection_id` | `party.generation_connection_id` | `party.role.generation_connection_id` | `connection_id` |
| `universe_reaction` grouped/user | empty | `party.generation_connection_id` | `party.role.generation_connection_id` | `connection_id` |
- Cache entries and response chains are keyed by scope id (`party:<memberId>`, `party:group`, `universe:user|party:<memberId>|party:group`) in [prompting-cache.md](prompting-cache.md); prefix reuse is shared where the profile declares it, and no member overwrites the scene or another member's chain.

## Flow

1. After the primary stage commits (or `regenerate` R3 keeps the primary), the party phase selects members and reserves slots.
2. Each member/group runs its profile call and streams into its slot; final text is stripped/parsed and committed at the reserved position. Every started stage emits exactly one terminal event: `done` (row committed/updated), `remove` (nothing committed, placeholder dropped), or `error` (failed with no row; settlement drops the placeholder without a second `remove` event).
3. Grouped parse policy: an empty block is silence (drop that member, no row); non-blank grouped text that parses to zero valid sections commits as one generic party row plus a forward-facing attempt error (never fabricate a speaker, never drop silently); untagged single replies are accepted.
4. Universe reaction runs when configured and after the party (`user` mode only adds the deferred notice; only when members are selected). Party/universe failure never removes the committed main; failures are attempt events on the stage.
5. W5 runner contract: reserve party then universe slots via `ReserveStageSlots` (rollback on failure), run calls, and settle/drop stages through the chat overlay stage helpers (`Stages`/`DropStages`, owned by chat); persist entering sticky presence through `ApplyPresence` and `OFFSTAGE` through `ApplyOffstage` then `SetPresent(false)`. Party and flow writes publish one `ChangeParty` only after releasing the chat session; same-value `RecordLastSpoke`/`SetToggleState`/`SetPresent`/`ApplyPresence` are no-ops (no revision/updated_at bump, no publish). `party.enabled` is sparse: absent defaults enabled (opt-out), only explicit false disables.
6. Target flow details pending implementation: ordered grouped-reaction `parent_ids`, empty/suppressed main suppressing reactions, and stage progress counts (stages with candidate/committed row) -- `unverified` (`server/internal/generation`, `server/internal/party`).

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Roster, triggers, presence, selection | party manager (chat domain) | single writer of party state; selection per turn |
| Stage scheduling, positions, commits, error policy | reply pipeline (chat manager) | same admission/settlement/terminal rules as main |
| Party/universe prompt shape and prefix reuse | prompting (`scroll`) + chat prompt builders | profiles above; no provider or HTTP logic |
| Member connections and options | providers manager | snapshotted per call |
| Party/universe settings | chat settings + party manager | sparse keys; `party.enabled` absent enabled; no separate turn model |

## Invariants

- Party and universe stages never open a turn/boundary, never change turn ordinals, and never create a row without a selected/generated result.
- New chats seed party roster from active card `cast` rows; chat-level party/universe instruction append overrides are additive and clear to profile/shipped text.
- Party stages are part of the owning text operation, not separate jobs; one live text job per chat; no per-member regenerate target (R3 regenerates the block).
- Every start ends in exactly one terminal event (`done|remove|error`); a failed member never loses the committed main; raw-text fallback never invents an owner.
- A member appears at most once per turn; grouped sections map to selected members by display name and merge duplicate sections per member; unmatched sections follow the policy above.
- Sticky presence changes only through triggers, `OFFSTAGE`, or explicit config; state persists in party rows; `PresenceChanges` is true-only and persisted atomically by `ApplyPresence`.
- No publish while a chat session is held; no-op writes publish nothing; `Select` never mutates rows, settings, or boundaries.

## Failure modes

- Missing character/connection -> member skipped or stage error; other members proceed.
- Provider error -> stage `error` terminal (placeholder dropped without a separate `remove`); committed rows stay; job terminal follows the owning operation.
- Group parse failure -> raw single generic party row + forward error; empty output -> remove only.
- 409 guards follow chat rules (edit/delete/move/select refused while generation covers target); duplicate request/live job -> 409 naming the live job.
- PUT validation/conflict -> no mutation, no publish; stale revision returns current `Party` in conflict details.

## Future hooks

- **D-084** party block regeneration is R3; **D-116** same-group continuation extends the tail group; **D-056** expressions via command/action registry; **D-005** TTS per member shares stages; **D-110** image anchors per member/turn; **D-153** image stages; **D-161** surfaces apply to party prompts; **D-134** and other profiles reuse cache rules.

## Dropped legacy

- Inline user-message party mode (withdrawn), in-place per-member rewrite path, per-member regenerate target, silent group parse/drop behavior, `role=user` party prompt paths, party calls sharing the scene response chain; card `party_example` (profile `prompting.party.example` owns party example).
