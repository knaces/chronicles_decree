---
id: ddecr_party
kind: design
---
# Party, chat styles and character parts

## Party and universe reactions (secondary support) <!-- id: ddecr_party.1 -->

**Purpose.** Let a narrative chat host a cast of characters (the party) that speak alongside the primary assistant without becoming turn boundaries, and let the universe react to the conversation or to party messages. Party is secondary support: it adds stages to a turn, never a second conversation model.

refs: server/internal/party/

### Model <!-- id: ddecr_party.2 -->

- **Roster:** chat-scoped party members referencing characters; a new chat starts with the characters picked for it: library characters first, then characters of the universe, which are copied into the library first (libraries-sharing.md (ddecr_library.3)). There is no other way into the party. They start enabled, not present, with normal trigger mode and the triggers of a new member (Trigger grammar). Row 0 is the user/persona (the persona picked for the chat, else the profile persona selected via key `party.user_character_id`, feeding `{{user}}`/chat define; when neither is configured the row stays empty until configured via `PUT /chats/{id}/party`, with explicit empty-name fallback); NPC member ids come from a non-recycling roster counter. Each member has enabled, character sheet, connection id, typed overrides (`response_connection_id`, `generation_connection_id`, `instruction_append` strings), triggers, search settings (`match_turns`, `fuzzy`, `word_order`, `cooldown`), flow state (`present`). When a member last spoke is not stored: it is read from the chat's rows.
- **PUT contract:** `User` full replace (empty name resolves from character display name when `character_id` set, else empty; empty `character_id` clears); `Order`/`ResponseMode`/`UniverseReaction`/`Fallback` required valid enums; `Members` omitted/nil clears the NPC roster, existing ids update in place, empty ids allocate the next non-recycling id, an id this chat gave out before brings that member back, any other id is refused, omitted ids remove; member `Name`/`CharacterID`/`ConnectionID` replace (empty clears; empty name resolves from character); empty `TriggerMode` resets to `normal`; nil pointer/slice/map fields (`Enabled`, `Present`, `Triggers`, `MatchTurns`, `Fuzzy`, `WordOrder`, `Cooldown`, `Overrides`) preserve existing state, non-nil replaces (empty non-nil clears). New members default enabled true, present false, normal trigger mode, the triggers of a new member, no overrides, `match_turns` 1 (at least 1), `fuzzy` on, `word_order` `any_word`, `cooldown` 0. `expected_revision` must equal current `party_state.revision` (0 on existing is a conflict with current `Party`). The user row is the first entry of the roster (`UserMemberID`, fixed present); `Roster` ordering and display names resolve through the roster projection/character sheet fallback (`memberDisplayName`), and grouped sections match those resolved display names.
- **In the prompt:** the party block, the active party, and the sheet lore cover every attached member, whatever their switches say; a change of switches never rebuilds the prompt. Only removing a member takes them out, with one rebuild.
- **Switches:** `enabled` belongs to automatic selection. Off is "muted" in the UI: the member stays in the story and is never selected by a trigger. `present` ("On stage") matters only for `sticky` members, who reply every turn until they go off stage; a `normal` member replies when a trigger fires, present or not. `party.enabled`, the switch beside Roster, mutes everyone at once, in both chat types, and changes no member's own switch.
- **Names in a chat:** only `POST /chats/{id}/party/members/{memberID}/rename {expected_revision, name, tell}` gives a member another name; `PUT` keeps the stored one, unless the member gets another character, whose name it takes. Each reply keeps the name it was written under (`Row.Author`), and prompts tag it with that name. With `tell` the newest message holds a line, `meta.renames {member_id, from, to}`, that the chat shows after it and prompts hold there as a system row: "Guard is called Tomas from now on." It is history, not an instruction, so later turns read when the name changed. Without `tell` the name is corrected in every reply and line, and the words of messages stay.
  - Deleting the line (`DELETE /chats/{id}/rows/{rowID}/renames/{memberID}`) undoes the rename, for the replies after it too. So does taking the chat back to before it, and a branch from before it starts with the old name. Deleting one message or regenerating a reply moves the line to the message before.
- **Selection:** per turn only enabled, resolvable members are candidates; disabled/unresolvable members are skipped with no presence change. A `sticky` member with `Present=true` is selected every turn regardless of triggers until `OFFSTAGE`, removal, or config; a `sticky` member with `Present=false` enters only when `memberFires` and is recorded in `Selection.PresenceChanges` (true-only newly entering ids) persisted with `Manager.ApplyPresence`; `normal` members ignore persisted `Present` and fire solely via `memberFires`. `OFFSTAGE`/`SetPresent(false)` clears presence so the next turn selects only by trigger. Order is `roster` or `random` (random is seeded/injected Rand; generation seeds from chat ID and committed turn counters); random shuffles output order.
- **Who replies:** each member's own triggers decide, a member without any replies only when asked (Reply now), and nothing at party level limits or overrides them: a second system that picks members (one per turn, a number of replies) would either ignore the triggers or be ignored by them. `Fallback` acts only where the triggers leave a gap. `none` (default): a turn that triggers nobody has no party reply. `longest_waiting`: the candidate whose last reply is the furthest back answers, never having spoken counts as the furthest, ties by roster. Muted members and those without a trigger stay out. It replies once: a `sticky` member picked this way does not come on stage. "Last reply" is read from the rows before the newest primary reply (`TriggerContext.LastSpoke`), so a regenerate picks the same member again and Reply now does not change whose turn it is.
- **Trigger grammar:** `keyword:<non-empty csv>` (see Keywords and cooldown); `turn:(universe|round|any):<every>=1>` (count multiple; `universe` counts story replies, the others turns); `probability:<finite 0..1>`. Any one that fires is enough (`memberFires`). Every turn is a cadence of 1, the only way to say always, and no trigger means never. PUT refuses everything else; a malformed token in stored data never fires.
- **A new member** has `turn:universe:1` (`turn:any:1` in a free-form party) and `keyword:{{self}}`, which stands for its name in this chat, so it follows a rename. Both are ordinary triggers to change or remove (`newMemberTriggers`). `word_order` starts as `any_word`, so one word of the name is enough.
- **Keywords and cooldown:** whether a member speaks is decided anew every turn, like a transient lore entry, and by the same code (`lore.Evaluate`, prompting-lore.md (ddecr_prompting.41)); its character text stays in the prompt all the while. `match_turns`, `fuzzy`, `word_order` and `cooldown` mean what they mean on a lore entry. Keywords read the newest `match_turns` messages of the story and the user: 1, the default, is the newest story reply alone; 2 adds the user's message before it. Party replies and world reactions are never read (`TriggerContext.Story`), there is one party round per story turn, and one selection before its first reply, so no member sets off itself or another.
- After a member replied by itself on a turn, the text up to then is used up and cannot trigger it again. With `cooldown: N` no trigger or chance fires it for the next N turns, and what is written on those turns is used up as well. The clock is read from the rows before this turn's reply (`Story.LastPlaced`), so a regenerate decides alike; Reply now does not start it, a silent answer leaves no row and does not either, and a backup reply does. On stage goes before the cooldown: who is on stage replies every turn. It is the way for a member to stay active; there is no number of turns to stay.
- **Why the story only:** the chat is a narrative the user and the story tell, and members support the scene. If they reacted to each other, one user message could set off a chain of replies, and turns would lose their meaning. A chat of equals is a type of its own (party-chat.md (ddecr_party.9)).
- **Asked replies:** the action `party {member_ids}` lets the named members reply now, whatever their switches, their triggers, and `party.enabled` say, and changes none of these (`Manager.SelectAsked`). They reply in the order given, one call each: in turn when the response mode is `sequential`, otherwise as `parallel`. The universe does not react. The replies are added after everything the latest turn has (`chat.AddPartyReplies`), so a member may speak more than once in a turn; nothing is replaced and no turn opens. The prompt is `prompting.party.single_asked`, which offers no way to stay silent. A member that still answers with nothing (`OFFSTAGE`, blank, or suppressed output) writes no row, keeps its presence, and is listed by id in the job outcome's `silent`. A reply whose length limit came before any visible text is an error, not silence. The rows carry `meta.asked`: a regenerate of their turn, of any part of it, leaves them as they are and writes the new replies before them, since a selection by switches could not bring them back. The prompts of that regenerate show neither these replies nor the values they stored. They go with their turn when an earlier turn is regenerated, and by delete.
- **New version of one reply:** `regenerate {row_id}` writes the reply of one member again, automatic or asked, on the last turn only (`chat.RewritePartyReply`). It runs as an asked reply: one call for that member, whatever the switches say, with `single_asked`. The row keeps its id, its place, and `meta.asked`; the text becomes its new selected version. Every other reply stays, also those after it, and the universe does not react again. The member sees the turn up to its own reply, not the old text, and tracked values as they were before that reply; the call does not continue a provider response that holds the old text. Silence, a failure, or Stop before the first word leaves the reply as it was; silence is listed in `silent`, with the row in the outcome's `row_id`. A grouped reply of no single member has no version of its own and is refused.
- **Whose words:** the row of an individual reaction names the member it answers (`member_id`), but the universe speaks in it: prompts give it no speaker tag, and it is not a turn of that member.
- **Response modes:** party `parallel` and `sequential` (one call per selected member; they differ only in what a member waits for and sees, see Concurrency), `grouped` (one consolidated call for the group, a call of its own after the main reply; output parsed as `<turn character="Name">...</turn>` sections into one row per member). Grouped mapping: case-insensitive trimmed display-name first match; one section per member id max, duplicate sections for the same member merge in original order joined with `"\n\n"`; blank sections are silence/dropped; unmatched sections stay unmatched. Universe reaction: `user` (no call; deferred notice accompanies selection only when members are selected), `grouped` (one reaction call), `individual` (one call per reacting member). Party never owns a boundary/turn opener.
- **Stages and positions:** `party:<memberId>` per member, `party:group` for grouped calls, `universe:<n>` for universe reactions. Primary main at `boundary+1000`; party member `seq` at `main+seq*1000`; grouped party has one `party:group` at `main+1000`; universe slots start at `main+(partyStageCount+1)*1000` where `partyStageCount = len(PartyStageSlots)` (grouped party count 1 -> universe at `main+2000`; individual N -> universe at `main+(N+1)*1000`; grouped universe one `universe:1`, individual M `universe:1..M`; no gaps/collisions). Every slot is reserved before its call starts through the chat manager's shared stage allocator (`StageReserver` `ReserveStage`/`DropStage`); duplicate stage names reject before any reservation; reserve failure rolls back earlier slots in reverse and returns the original error. A dropped/empty stage emits a terminal remove and no row.

### Prompt and cache <!-- id: ddecr_party.3 -->

- Party prompts use the `party` surface: profile `party-piggyback` when the call shares the chat's provider identity (`ProviderIdentityKey`) and specialization is off (connection `party.specialize` false default; reuses the party-surface payload prefix; party instructions, profile example, member info, wrapper blocks, main are volatile), else `party-short` (grouping `party_rows`, own leading prefix, universe instructions excluded, sized by its connection's context size).
- Same-turn visibility: each main (stripped from history) is the primary row followed by the party rows committed before the prompt was built. For asked replies it is every row of the turn from the primary on, or from the boundary while the turn has no reply yet; for a new version of one reply, only the rows before it. members that run concurrently see none of each other's replies; members that run in turn each see the earlier ones; universe reactions see every party reply.
- Concurrency: `sequential` member calls always run in turn. `parallel` member calls, and universe reactions in every response mode, run concurrently per kind when the limits in generation.md (ddecr_chat.27) allow at least two of them at once, otherwise in turn. The decision uses the limits, including the adaptive pool limit, not the momentary load; a member beyond the free capacity waits for a slot and still sees no other reply. All concurrent prompts are built before any reply commits or runs a command.
- **Lines of the members:** cards tell the narrator to play everyone, so in a narrative chat the main call also gets `prompting.party.narrator`: whose words, thoughts and decisions to leave to them. `{{party}}` there is the members who reply by themselves; muted members, members without a trigger or a character, and everyone while `party.enabled` is off stay with the narrator, and without a name nothing is sent. A card that makes the AI one of them (Direct Chat) goes first. It stands after the history, before the COT instruction, so a change of switches keeps the prefix.
- **COT of a member:** `party.cot` asks each member for a `<preplan>` block inside their own `<turn>` section, about that character only, because the main reply's COT already covers the scene. It is kept with that member's row, for single and consolidated calls alike. A reply that is `OFFSTAGE` once the block is taken out is still offstage.
- Universe reactions use the `universe` surface: `universe-party` (piggyback prefix) or `universe-short`; main as for party calls, and reacting members/results are appended as profile blocks.
- **Scene limit:** `party.world_advance` says how far one universe reaction may move the scene, at most: `none` (default), `micro_beat`, `half_beat`, `beat`, `full_turn`. Models push the story on unless told otherwise, and a reaction is not the user's turn. The chat copies it from the profile when it is made and the Party panel changes it. The text of each level is the profile's `prompting.advance.<level>`, sent right before the reaction instruction of a grouped or individual reaction; `off` and `user` make no such call. The levels and texts belong to no surface (`advanceInstruction` in `space/advance_hooks.go`), so another kind of reply gets a limit by adding its own setting key.
- Party/universe instruction layering: shipped text -> profile `prompting.party.instruction_append` -> chat/party instruction append overrides (additive; clear restores profile/shipped) -> member `overrides.instruction_append`; universe instruction append text layers shipped -> profile -> chat/party overrides; wrapper/header/footer/final text are profile fields; `{{party}}` expands in party builders; character appearance/personality/example go into the blocks of the member being written, the first two on purpose also when its lore entry already holds them (prompting-lore.md (ddecr_prompting.39, "variant-defaults")); the description joins them only while the call does not have it as lore, and never when it is switched off or its surfaces leave such a call out, so it is sent at most once (`MemberFacts`; same for the member a universe reaction answers); profile `prompting.party.example` owns party example (`party_example` dropped). `PromptRoster` fills roster order, resolved `Names`, user `IsUser`/`Persona`, member `ConnectionID`, and shallow-cloned `Overrides`. Settings (resolved connection snapshot, scroll settings, prompt pieces, roster overrides) snapshot per call; connection changes affect only later calls.
- Connection precedence (one resolver `party.ResolveConnection`, first trimmed non-empty in table order wins): profile role defaults are the party text pair `party.role.response_connection_id` + `party.role.generation_connection_id` (written together; universe reaction default is optional and uses the generation role); a chat copies both into its own keys when it is made (creation defaults (ddecr_storage.10)), so the profile column counts only for a chat that holds none; no configured candidate blocks with typed `not_configured` error/skip (no silent substitute). The fallback chat connection is the effective scene connection (chat `connection_id`, else profile `chat.connection_id`).

| Call kind | Member column | Chat party override | Profile role | Chat connection |
|---|---|---|---|---|
| `party_member` | member `overrides.response_connection_id`, else member `connection_id` | `party.response_connection_id` | `party.role.response_connection_id` | `connection_id` |
| `party_group` | empty | `party.generation_connection_id` | `party.role.generation_connection_id` | `connection_id` |
| `universe_reaction` individual | reacting member `overrides.generation_connection_id`, else member `connection_id` | `party.generation_connection_id` | `party.role.generation_connection_id` | `connection_id` |
| `universe_reaction` grouped/user | empty | `party.generation_connection_id` | `party.role.generation_connection_id` | `connection_id` |
- Cache entries and response chains are keyed by scope id (`party:<memberId>`, `party:group`, `universe:user|party:<memberId>|party:group`) in prompting-cache.md (ddecr_prompting.16); prefix reuse is shared where the profile declares it, and no member overwrites the scene or another member's chain.

refs: server/internal/space/advance_hooks.go

### Flow <!-- id: ddecr_party.4 -->

1. After the primary stage commits (or `regenerate` R3 keeps the primary), the party phase selects members and reserves slots.
2. Each member/group runs its profile call and streams into its slot; final text is stripped/parsed and committed at the reserved position. Settlement (commit, presence, commands, stage terminal) follows slot order, so a member that finishes early stays provisional until the ones before it settle; Stop settles every started member and keeps its text, and a member still waiting for a slot emits no stage event. Output or a section whose visible text is suppressed still runs its commands with no row id, and writes no row or presence; `OFFSTAGE`, blank, and unparsable output run none. Every started stage emits exactly one terminal event: `done` (row committed/updated), `remove` (nothing committed, placeholder dropped), or `error` (failed with no row; settlement drops the placeholder without a second `remove` event).
3. Grouped parse policy: an empty block is silence (drop that member, no row); non-blank grouped text that parses to zero valid sections commits as one generic party row plus a forward-facing attempt error (never fabricate a speaker, never drop silently); untagged single replies are accepted.
4. Universe reaction runs when configured and after the party (`user` mode only adds the deferred notice; only when members are selected). Party/universe failure never removes the committed main; failures are attempt events on the stage.
5. Runner contract: reserve party then universe slots via `ReserveStageSlots` (rollback on failure), run calls, and settle/drop stages through the chat stage helpers (`Stages`/`DropStages`); persist entering sticky presence through `ApplyPresence` and `OFFSTAGE` through `ApplyOffstage` then `SetPresent(false)`. Roster writes publish one `ChangeParty` and flow writes one `ChangePartyFlow` only after releasing the chat session; same-value `SetPresent`/`ApplyPresence` are no-ops (no revision/updated_at bump, no publish). `party.enabled` is sparse: absent defaults enabled (opt-out), only explicit false disables.
6. A universe reaction prompt refers to the primary row first, then to the party rows this run committed, in slot order. A main reply that commits no row (empty or fully suppressed) starts no party or universe stage. Job views count progress as `stages_committed` (stages with a committed row) of `stages_total` (stages known so far; party and universe stages join once they are reserved). Silent, failed, and suppressed stages never count as committed.
7. When the run called party members and none of them committed a row (`OFFSTAGE`, blank, suppressed, or failed), the grouped or individual universe reaction is not called and its stages end with `remove`. This holds in every response mode. The `user` mode is unaffected: its notice travels with the user message, before the party speaks. A reaction regenerated on its own runs as asked.

### Ownership <!-- id: ddecr_party.5 -->

| Concern | Owner | Rule |
|---|---|---|
| Roster, triggers, presence, selection | party manager (chat domain) | single writer of party state; selection per turn |
| Stage scheduling, positions, commits, error policy | reply pipeline (chat manager) | same admission/settlement/terminal rules as main |
| Party/universe prompt shape and prefix reuse | prompting (`scroll`) + chat prompt builders | profiles above; no provider or HTTP logic |
| Member connections and options | providers manager | snapshotted per call |
| Party/universe settings | chat settings + party manager | sparse keys; `party.enabled` absent enabled; no separate turn model |

### Invariants <!-- id: ddecr_party.6 -->

- Party and universe stages never open a turn/boundary, never change turn ordinals, and never create a row without a selected/generated result. Stages only run beside an existing/committed primary; R3 targets a primary reply row (party/universe/greeting rows reject), a regenerate from a boundary includes the primary stage, `/party` requires a primary reply in the current tail (empty tail -> `generate_required`), asked replies need any row in the chat, and R5 empty-tail generation requires the primary stage. Sticky presence persists only for selected calls (filtered/failed slots never persist presence); presence changes from a canceled phase follow committed-row settlement.
- A new chat adds only the characters picked for it (or, for a client that names none, those the card turns on by default); an unknown character fails the creation and leaves nothing behind. Chat-level party/universe instruction append overrides are additive and clear to profile/shipped text.
- Party stages are part of the owning text operation, not separate jobs; one live text job per chat; a single member's reply is only written again in place (`regenerate {row_id}`), and R3 regenerates the block without the asked replies.
- Every start ends in exactly one terminal event (`done|remove|error`); a failed member never loses the committed main; raw-text fallback never invents an owner.
- A member appears at most once per run; grouped sections map to selected members by display name and merge duplicate sections per member; unmatched sections follow the policy above.
- Sticky presence changes only through triggers, `OFFSTAGE`, or explicit config; state persists in party rows; `PresenceChanges` is true-only and persisted atomically by `ApplyPresence`.
- No publish while a chat session is held; no-op writes publish nothing; `Select` never mutates rows, settings, or boundaries.

### Failure modes <!-- id: ddecr_party.7 -->

- Missing character/connection -> member skipped or stage error; other members proceed.
- Provider error -> stage `error` terminal (placeholder dropped without a separate `remove`); committed rows stay; job terminal follows the owning operation.
- Group parse failure -> raw single generic party row + forward error; a provider reply without any text is a stage error with no row; text that is empty after transforms -> remove only.
- 409 guards follow chat rules (edit/delete/move/select refused while generation covers target); duplicate request/live job -> 409 naming the live job.
- PUT validation/conflict -> no mutation, no publish; stale revision returns current `Party` in conflict details.

### Future hooks <!-- id: ddecr_party.8 -->

- Image anchors per member, not only per turn.

## Free-form party (chat type `party`) <!-- id: ddecr_party.9 -->

**Purpose.** A chat where the user and the party members are equals: nobody narrates, members answer the user and each other, and they go on by themselves until the user pauses or joins in. It is a type of chat of its own. A narrative chat (`story`, the default) keeps its turns, triggers and scroll as party.md (ddecr_party.1) and chat.md (ddecr_chat.1) describe them.

### Type <!-- id: ddecr_party.10 -->

- `chat_type` is chosen when the chat is made and never changes. Rows, variants, branches, search, images and the party roster are the same as in a narrative chat. The UI calls the types Narrative and Free-form party.
- The profile setting `chat.new_type` says what the New chat window starts with: `story`, `party`, or `auto` (default), which takes the type a universe is tagged for, the first of its style tags when it has both, and `story` when it has none. Only the window reads it; `POST /chats` without a type makes a story.
- `send` only writes the user's message (`chat.PostMessage`); no model is called. Replies come from `party {member_ids, after_row_id}`, one member at a time. An `after_row_id` that is no longer the newest message is a conflict and writes nothing, so a user's message that arrives first wins. As no model has a part in it, the user's message is written also while the connection is full or its provider rests after errors.
- A greeting opens the chat as a message of the universe that every member reads. Another greeting can be swiped to until somebody has answered; after that, from a branch.
- Without a narrator, `continue`, `regenerate` of a whole turn and `party` without names are refused. A new version of one reply (`regenerate {row_id}`) works on the newest message.
- History is grouped by message (`scroll.GroupingMessages`), since one user message may be followed by any number of replies.

### Turn order <!-- id: ddecr_party.11 -->

The server names the next speaker (`party.Manager.Next`, `POST /chats/{id}/party/next`) and writes nothing. It also returns the whole line with what speaks most for each one, which the Party panel shows. Nothing forces who is next: each part below adds to a member's weight, and the heaviest speaks. All are read from the messages since the member's own last turn, so speaking sets them back to nothing.

| Part | Weight | Setting |
|---|---|---|
| Waiting | rounds since its last turn, to the power of 0.75: 1, 2.8 and 8 after 1, 4 and 16 rounds; no limit | `party.chat.waiting` (1; at least 0.25) |
| Cadence | 1 once the member is due: `turn:<any basis>:<n>` counts messages here; on stage is always due | |
| Named by others | 1, each repeat half of the one before, below 2 in all | `party.chat.mentions` (1; 0 ignores names) |
| Named by the user | 3, repeats as above, below 6 in all | the same |
| Keywords | 1 for a message with any of them, repeats as above | |
| Chance | 0 up to the setting for everyone, and 1 for each roll the member's own `probability` won, repeats as above | `party.chat.variety` (0.5; 0 is none) |

- **Waiting is the guardrail.** A round is the time in which all others in line have a turn, so the rule fits a party of any size. Everyone in line collects it, whatever their triggers. It slows down, so a lively exchange can go on, but only it has no limit, so nobody is forgotten. A stronger setting makes the shares more even.
- **Triggers** are those of a member in any chat (party.md (ddecr_party.1)). Two members with the same triggers, no chance and no weight on names simply take turns in the order of the roster. A new member has Cadence 1 and its own name, and Cadence 1 for all changes nothing.
- The keyword `{{self}}`, or the name written out, adds nothing to being named: it would count twice. A cooldown of n keeps cadence, keywords and probability quiet for n messages after its turn; waiting and names go on. Scan depth has no part. The newest 200 messages are searched.
- **In line** is who is not muted, has a character, and has a trigger or is on stage to stay. A member with all triggers off speaks only with **Reply now**. One who stays (`sticky`) and is off stage joins once a trigger fired, a name only where it is a keyword, and is on stage from its reply on. It leaves with `OFFSTAGE`, which `prompting.party.chat_leave` offers where silence is allowed. **Reply now** changes no stage.
- Whoever wrote last has nothing to add up, so only the user naming them gives them two turns in a row.
- `TestLineUpLongRuns` and `TestLineUpByTriggers` hold these for a thousand turns, with quiet, talkative and keyword members in parties of 3, 5 and 10.
- Chance is rolled from the id of the message and the member, so a reload or a second window sees the same order and nothing is stored.
- The same weights order the members' rules for everyone's messages (character-parts.md (ddecr_party.26)).
- Somebody answers the user: until a member has replied to the user's newest message, or to the greeting, the prompt offers no silence (`prompting.party.chat_answer`; afterwards `chat_pass`). **Reply now** never offers it. A provider answer without any text is an error, not silence.
- Nobody there or everyone muted is said as such, with a button to the Party panel; **World reacts** needs a member.
- A member may have nothing to add. It then writes no row, the message counts as its turn (`passed`, sent by the client), and the next in line is asked. When everyone passed, the chat pauses. A failed reply pauses with its error. A reply cut off by a server stop pauses too: the chat shows a note, and Go on clears it and asks anew.
- `party.enabled` off leaves out everyone, the universe too.

### Pace and pause <!-- id: ddecr_party.12 -->

The windows that show the chat run it: the sync worker asks for the next speaker and queues the reply (rules in `ui/nuxtui/src/shared/party-run.ts`, carried out by `sync/party-conductor.ts`). Nobody writes while no visible window shows the chat, so a closed app spends nothing.

- **One brake:** every reply is followed by a break of its reading time at `party.chat.reading_speed` words a minute (240; 0 is no break; a new chat copies it from the profile). It counts from the first words shown (`RowDoc.shownAt`), so a slow model costs no extra time. The composer shows it, and **Now** skips it. While the user is typing, the next one waits. While new replies are read aloud by themselves, the voice sets the pace: the break lasts until the reply was heard and ends with it. A voice that is stopped, muted, fails, or belongs to a closed window leaves the ordinary reading time.
- `party.chat.wait_for_me` lets one member reply, then waits. `party.chat.reply_limit` (10) is how many replies follow the user at most.
- **Pause** lets the reply being written finish, starts no new one and stops the break (`party.chat.cut_on_pause` cuts the reply off instead); **Go on** lets what is left of the break pass first. After any other pause the next one writes at once. **Stop** always cuts it off, keeps the text, and pauses. A tag on the message box shows both states, that a pause is coming and that it is there, since the user may be typing and forget. Ctrl+Space switches: Alt+Space belongs to Windows and Cmd+Space to macOS. An input method that takes Ctrl+Space for itself, such as a Chinese one on Windows, leaves the button.

refs: ui/nuxtui/src/shared/party-run.ts, ui/nuxtui/src/sync/party-conductor.ts

### The universe <!-- id: ddecr_party.13 -->

- It is the setting: instructions, lore and post instructions reach every member. What only a narrator should read has a `scope` without `party`, or with `narrative` ([card-format.md](../../server/docs/card-format.md#narrator-and-party)).
- **World reacts** asks for one turn of the universe (`party {world: true}`), at any time.
- With `party.chat.world` on (off by default) it takes turns by itself. It has triggers like a member, `party.chat.world_triggers`, and joins the turn order once any of them fired since its last turn, whether that came by itself or from **World reacts**:

  | Trigger | Fires |
  |---|---|
  | `turn:party:<n>` (default, n = 1; "Auto 1x, 2x, 3x" in the app) | after n rounds of the party |
  | `turn:any:<n>` | after n messages |
  | `keyword:<csv>` | at any of the words |
  | `probability:<0..1>` | by chance, rolled once per message |

- A round here is as many messages as there are members who take turns, at least two; the user's messages count as messages. Muted members and members without a character do not count, since they never speak. The size is read each time, so Auto follows when somebody joins, leaves or is muted.
- After its turn a keyword or chance waits for a round, so the world cannot crowd the members out. A number of messages counts as it was set. It never takes two turns in a row by itself.
- A trigger makes it a candidate, and the turn order decides: the trigger weighs 2 and its waiting at most 1.5, so it usually goes next, but a member the user named goes first.
- Both settings start from the profile (Settings > New chats), can be set in the New chat window, and then belong to the chat (creation defaults (ddecr_storage.10)).
- Its instruction is the card's `world_turn`, else the profile's `prompting.universe.chat_turn`: short, changes the surroundings, never speaks for a member or the user. The scene limit of a narrative chat does not apply.

### Ownership <!-- id: ddecr_party.14 -->

| Concern | Owner |
|---|---|
| Type, the user's message, history grouping | chat manager |
| Who is next | party manager (`next.go`) |
| Break, pause, limit, whom to ask | sync worker, one run per chat in the client database |
| Writing the reply | generation manager, as an asked reply (party.md (ddecr_party.1)) |

refs: server/internal/party/next.go

## Chat styles: Narrative and Free-form party <!-- id: ddecr_party.15 -->

**Purpose.** A chat has one of two styles, `chat_type` `story` or `party`. This page says how they differ and what makes a universe suit one, the other, or both. The mechanics are in chat.md (ddecr_chat.1), party.md (ddecr_party.1) and party-chat.md (ddecr_party.9).

### How they differ <!-- id: ddecr_party.16 -->

| | Narrative | Free-form party |
|---|---|---|
| Who writes | the universe as narrator; party members react beside it | one member at a time; the universe only when the world takes a turn |
| Who leads | the story, and it waits for the user | nobody; the members go on until the user pauses or joins in |
| Place of the user | the center: every turn starts with the user's message | one of the group |
| What moves it | consequences the narrator decides | what the members want from each other |
| Good at | plots, secrets, danger, rules, stats, choices | banter, debate, shared scenes, many strong voices |
| Weak at | equal voices: the narrator speaks for most people | outcomes: nobody settles whether something works |
| Needs | a universe | a universe as setting, and two or more characters |

### What suits which <!-- id: ddecr_party.17 -->

- **Narrative:** the card needs one author. It holds a truth the players must not see (a mystery), rules on what succeeds (a game), a block at the end of each reply (choices, stats), or one voice that answers (an assistant, a one-to-one talk).
- **Free-form party:** the card is a place and a reason to talk. Its interest lies in how the people differ, no outcome needs a referee, and nothing in it speaks to a narrator.
- **Both:** the world, its rules and its tone hold for everybody, and what only a narrator should read is an instruction of its own.

### Writing for both <!-- id: ddecr_party.18 -->

1. Keep "tell the story and play everyone" apart from the world, and give it the scope `narrator`, with `narrative` when it would be wrong for the world's turn in a free-form party ([scopes](../../server/docs/card-format.md#narrator-and-party)).
2. Scenario texts have no scope and reach every member: describe the situation, and give nobody a narrator's task there.
3. Write a `world_turn`: what this world does when it moves. It replaces the text of the profile, so it repeats that nobody in the party is written for.
4. Bring the people of a scenario as characters of the universe. In a narrative chat the narrator plays them; in a free-form party they join. `characters_default_on` is for a card made for free-form.
5. Tag it "Narrative", "Free-form party", or both. With both, put the one it leans to first: the order of the tags is kept, and it is the bias.

The tags recommend and bar nothing. A new chat starts with the style tagged first (setting (ddecr_party.10)), a card without a style tag starts as narrative, and the universe list can be filtered by them.

### Shipped universes <!-- id: ddecr_party.19 -->

| Universe | Style | Why |
|---|---|---|
| Adventure | Narrative | ends each reply with choices and keeps the hero's state |
| Assistant | Narrative | one voice answers |
| Direct Chat | Narrative | one character, one to one |
| Mystery | Narrative | the narrator holds the truth and the case notes |
| TTRPG | Narrative | a game master decides outcomes and keeps stats |
| Drama | both, Narrative first | how people behave holds for everyone; Robin, Lady Maren and Alex can join as characters, but most scenes are the user and one other person, with the rest of the world told around them |
| LIES | both, Narrative first | world, causality, voices and conflict rules are for all; plot, pacing and hidden notes are the narrator's and only in narrative chats. In a free-form party, let the world take turns (below) |
| Tavern | both, Free-form party first | a room full of people, with or without a narrator |
| Open Table | Free-form party | four people of different minds talk something over |
| Long Road | Free-form party | four travelers with their own reasons share a road |

### A stronger world in a free-form party <!-- id: ddecr_party.20 -->

Where the world itself carries the story, as in LIES, switch on **The world takes turns** in the Party panel (`party.chat.world`, off by default) or already in the New chat window. **Auto 1x** (`party.chat.world_triggers`: `turn:party:1`) gives it one turn per round of the party: after four messages with four members. 2x and 3x make it rarer; a number of messages below the size of the party, such as `turn:any:3`, makes it come more often. **World reacts** asks for one turn at any time (party-chat.md (ddecr_party.9)).

### Guided add <!-- id: ddecr_party.21 -->

The universe step writes instructions that suit everyone and gives a part its own scope only where it is for one role or style. Writing for a style (`style` in the request, guided.md (ddecr_library.11)) steers these scopes: Narrative puts the narrator's part into one scoped instruction, Free-form party goes without one.

Not tried with a real model: the two free-form universes, the `world_turn` texts, and the style instructions.

## What a character brings to a chat <!-- id: ddecr_party.22 -->

**Purpose.** A character card can have the same working parts as a universe card: instructions, regex rules, stored values, short commands and displays. They are the same parts with the same code, forms and commands; only whose they are differs. This page owns that difference. The parts themselves: actions.md (ddecr_chat.34), [extensions.md](../../server/docs/extensions.md), [card-format.md](../../server/docs/card-format.md).

refs: server/internal/cardparts/

### When they apply <!-- id: ddecr_party.23 -->

- The parts of every character in the party apply, and those of the character the user plays. A muted member's too, since muting only changes who replies (party.md (ddecr_party.1)).
- A character inside a universe card has its parts for the chat it joins; joining copies it into the library.
- `{{self}}` is the name of the character in all of its parts. In a rule it is plain text, also where the name has signs such as `.` or `(`; `{{user}}` likewise.

### Instructions <!-- id: ddecr_party.24 -->

| Call | Gets the instructions of |
|---|---|
| The story's reply | everyone in the party, in party order |
| A member's reply | that member; one call for several members gets those of each |
| The universe's reaction | the members it reacts to |

- Each text stands under a heading with the character's name. In the story's reply `instructions` stand in the cached prefix.
- A member's or reaction call sends that prefix unchanged, so it reads what the story's reply put into the provider's cache, and adds its own part behind the history: `instructions` of the characters it is about, the call's own instruction, then `post_instructions`. The `instructions` are repeated there on purpose: the prefix lists those of everyone, the tail says whose count now. Order and exceptions: prompting-cache.md (ddecr_prompting.16, "the-storys-prefix-in-other-calls").
- `scope` ([words](../../server/docs/card-format.md#narrator-and-party)), `default_toggle` and `required` work as on a universe card. A chat switches one on or off by the name `<character id>/<name>`. At creation a character still inside the universe card has no id, so its switch is named `universe:<key>/<name>` and renamed when it joins.

### Whose messages a rule reads <!-- id: ddecr_party.25 -->

`scope` of a rule, only on a character card:

| `scope` | Reads |
|---|---|
| `own` (default) | what the character says (`to_party_response`), the universe's direct answer to it (`to_party_generation`), the request for that answer, and its messages on the page |
| `general` | every message its `targets` name, also those of the story, the user and other members |

- The targets narrow it further: `own` with only `to_party_response` is the character's words alone, with only `to_party_generation` the universe's answer alone.
- An `own` rule that names another target is refused with the field at fault; it could never run.
- The id in a chat is `<character id>/<id>`, so the same rule on two cards is two rules, each with its switch in Chat settings > Regex.

### Order <!-- id: ddecr_party.26 -->

1. The rules of whoever wrote the message: the character for its own words, the universe card for the story.
2. The rest: universe card, then profile.
3. The `general` rules of the other characters.

The last group follows the chat type, without a setting:

| Chat | Order of the others |
|---|---|
| Narrative | party order |
| Free-form party | who should speak next, by the weight of the turn order (ddecr_party.11) at that moment: waiting, being named, chance |

- In a free-form party the characters who take no turns come after those who do, in party order: muted members and the user's character.
- The order counts the messages before the reply, and chance comes from the newest one's id. So a new version of a reply gets the same order, and nothing is stored. A pass is known only to the window that runs the chat and has no part.
- A rule sees what the rules before it left, so a member's own rule reads its reply before anyone's can change it.
- Request and display rules keep party order in both: request rules shape the prompt the provider has cached, which would change with every turn.

### Stored values <!-- id: ddecr_party.27 -->

- A chat keeps the values of each character apart, also where two cards use one `ext_uid`: there it is `<ext_uid>@<character id>` (`extensions.OwnedBy`).
- A command or `{{= }}` in a character's text means its own values first, then the universe's, then those of the only other character that has them.
- By hand, or for another one, a name decides: `/store "stats@Mira Vale" hero main get`. A short command that several characters have is refused with the names to choose from.
- Tags of a picture are looked up in the character's own gallery first (command-expressions.md (ddecr_chat.51)).
- A character that joins gets its starting values, those it does not have yet. No other change of the party adds any, so a value the story removed stays away.
- A character that leaves the party takes its values out of the prompt and the State panel; they stay stored and return with it.
- `GET /chats/{id}/extensions` names whose definition is whose in `owners`; the State panel puts the name before the title.

### Several members at once <!-- id: ddecr_party.28 -->

One call can write for several members. Nothing mixes when each asks for a tag with its own name, `[{{self}}: mood angry]`, and its rule looks for that tag: [character-condition.jsonc](../../server/defaults/character-condition.jsonc) has two such characters with the same parts. The answer is split by speaker before the rules run, so a tag for somebody else in a member's words is not read by an `own` rule.

refs: server/defaults/character-condition.jsonc

### Ownership <!-- id: ddecr_party.29 -->

| Concern | Owner |
|---|---|
| Shapes shared by both cards | `internal/cardparts` |
| Scope, rule order | `internal/regex` (`OwnedBy`, `applying`, `InTurnOrder`) |
| Whose values a text means | `internal/extensions/owned.go` |
| Which characters a chat has | `internal/space/extension_hooks.go` |
| Turn order | `internal/party/next.go` (`TurnOrder`, the same `lineUp` as the next speaker) |
| Instructions in the prompt | `internal/scroll/contributors.go` |

refs: server/internal/cardparts/, server/internal/extensions/owned.go, server/internal/party/next.go, server/internal/regex/, server/internal/scroll/contributors.go, server/internal/space/extension_hooks.go

### Invariants <!-- id: ddecr_party.30 -->

- A card that works alone works the same beside a copy of itself: no shared id, value or switch (`TestCharactersKeepTheirOwnValues`).
- The order is the same for a reply, its regeneration and what the page shows of it (`TestCharacterRuleOrder`).

### Failure modes <!-- id: ddecr_party.31 -->

- A definition a character card may not have -> refused when the card is saved, like on a universe card.
- An unclear command -> typed error with the names; nothing written.
