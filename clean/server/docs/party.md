# Party and universe reactions (secondary support)

**Purpose.** Let a chat host a cast of characters (the party) that speak alongside the primary assistant without becoming turn boundaries, and let the universe react to the conversation or to party messages. Party is secondary support: it adds stages to a turn, never a second conversation model.

## Model

- **Roster:** chat-scoped party members referencing characters; row 0 is the user/persona (profile persona or a selected character persona, feeding `{{user}}`/chat define); NPC member ids come from a non-recycling roster counter. Each member has enabled, character sheet, overrides (connection id, trigger/toggle config), flow state (`present`, `last_spoke` turn, toggle state).
- **Selection:** per turn only enabled, resolvable members are candidates. Trigger mode `normal` (per-turn triggers/toggles) or `sticky` (a member enters via trigger/toggle or explicitly and stays present until an `OFFSTAGE` output or removal). Order is roster or random (seeded for tests). `individual-turn` picks one triggered member for the turn.
- **Response modes:** party `individual` (one call per selected member), `individual-turn` (one member this turn), `grouped` (one call for the group; output parsed as `<turn character="Name">...</turn>` sections into one row per member). Universe reaction: `user` (deferred notice in the next main prompt; no call), `grouped` (one reaction call), `individual` (one call per reacting member). Party never owns a boundary/turn opener.
- **Stages and positions:** `party:<memberId>` per member, `party:group` for grouped calls, `universe:<n>` (follow-up stage) for universe reactions. Primary main at boundary+1000; party member `seq` at main+seq*1000; universe reaction after the party at main+(len+1)*1000; every slot is reserved before its call starts. A dropped/empty stage emits a terminal remove and no row.

## Prompt and cache

- Party prompts use the `party` surface: profile `party-piggyback` when the call shares the chat's provider identity and specialization is off (reuses the party-surface payload prefix; party instructions, member info/example, wrapper blocks, main are volatile), else `party-short` (grouping `party_rows`, own leading prefix, universe instructions excluded; optional specialized max window from connection config).
- Universe reactions use the `universe` surface: `universe-party` (piggyback prefix) or `universe-short`; the primary/party row is the main (stripped from history) and reacting members/results are appended as profile blocks.
- Party instruction layering: shipped text -> profile appends -> chat/party overrides; wrapper/header/footer/pacing/final text are profile fields; `{{party}}` expands in party builders; character personality/example are party-only blocks. Per-member connection precedence: member card connection -> chat party-response override -> party/group role connection -> chat connection. Settings are snapshotted per call.
- Cache entries and response chains are keyed by scope id (`party:<memberId>`, `party:group`, `universe:user|party:<memberId>|party:group`) in [prompting-cache.md](prompting-cache.md); prefix reuse is shared where the profile declares it, and no member overwrites the scene or another member's chain.

## Flow

1. After the primary stage commits (or `regenerate` R3 keeps the primary), the party phase selects members and reserves slots.
2. Each member/group runs its profile call and streams into its slot; final text is stripped/parsed and committed at the reserved position. Every started stage ends exactly once: complete with a row, remove for empty/silent, or error then remove.
3. Grouped parse policy: an empty block is silence (drop that member, no row); non-blank grouped text that parses to zero valid sections commits as one generic party row plus a forward-facing attempt error (never fabricate a speaker, never drop silently); untagged single replies are accepted.
4. Universe reaction runs when configured and after the party (`user` mode only adds the deferred notice). Party/universe failure never removes the committed main; failures are attempt events on the stage.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Roster, triggers, presence, selection | party manager (chat domain) | single writer of party state; selection per turn |
| Stage scheduling, positions, commits, error policy | reply pipeline (chat manager) | same admission/settlement/terminal rules as main |
| Party/universe prompt shape and prefix reuse | prompting (`scroll`) + chat prompt builders | profiles above; no provider or HTTP logic |
| Member connections and options | providers manager | snapshotted per call |
| Party/universe settings | chat settings + party manager | no separate turn model |

## Invariants

- Party and universe stages never open a turn/boundary, never change turn ordinals, and never create a row without a selected/generated result.
- Party stages are part of the owning text operation, not separate jobs; one live text job per chat; no per-member regenerate target (R3 regenerates the block).
- Every start ends in exactly one terminal event; a failed member never loses the committed main; raw-text fallback never invents an owner.
- A member appears at most once per turn; grouped sections map to selected members by display name; unmatched sections follow the policy above.
- Sticky presence changes only through triggers, `OFFSTAGE`, or explicit config; state persists in party rows.

## Failure modes

- Missing character/connection -> member skipped or stage error; other members proceed.
- Provider error -> stage error then remove; committed rows stay; job terminal follows the owning operation.
- Group parse failure -> raw single generic party row + forward error; empty output -> remove only.
- 409 guards follow chat rules (edit/delete/move/select refused while generation covers target); duplicate request/live job -> 409 naming the live job.

## Future hooks

- **D-084** party block regeneration is R3; **D-116** same-group continuation extends the tail group; **D-056** expressions via command/action registry; **D-005** TTS per member shares stages; **D-110** image anchors per member/turn; **D-153** image stages; **D-161** surfaces apply to party prompts; **D-134** and other profiles reuse cache rules.

## Dropped legacy

- Inline user-message party mode (withdrawn), in-place per-member rewrite path, per-member regenerate target, silent group parse/drop behavior, `role=user` party prompt paths, party calls sharing the scene response chain.
