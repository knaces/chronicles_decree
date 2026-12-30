# Prompt blocks: sources, scopes, rendering

Start with the overview in [prompting.md](prompting.md); this page holds the exact rules.

**Purpose.** Turn chat state, entities, and settings into one ordered, provider-agnostic prompt payload for every LLM surface (scene, party, universe reaction, image textgen, preview). Prompting is read-only: it never writes chat rows; the reply pipeline owns execution and commit. Ordering is structural: fixed contributors + scoped surfaces replace loose anchor/preset tables; authors control content, scope, placement, and toggles, never arbitrary insertion anchors. The stable prefix is a first-class contract ([prompting-cache.md](prompting-cache.md)).

Related: cache identity/profiles in [prompting-cache.md](prompting-cache.md); budgets in [prompting-scroll.md](prompting-scroll.md); lore triggers in [prompting-lore.md](prompting-lore.md); commands/actions in [actions.md](actions.md); party shapes in [party.md](party.md).

## Pipeline

1. **Request:** `Window(chat, surface, grouping, profile, main)` identifies one payload shape; the engine key uses chat + provider identity + surface + grouping + profile + scope id ([prompting-cache.md](prompting-cache.md)).
2. **Contributors:** each contributor emits blocks from one source in fixed order: card instruction sets, promptbook instructions, scenario instruction, chat define, party cast, lorebook (baked/appended/transient), post instructions (card -> scenario -> promptbook), volatile history turns with [example messages](prompting-examples.md), action writer, extension state (current universe-store records), main slot. Contributors are a fixed slice, never sorted ad hoc; a new source appends one contributor.
3. **Composition order:** the `scene` profile order is static (instructions -> promptbook -> scenario -> chat define -> party cast -> baked lore) -> scroll (summary head, compressed middle, verbatim history) -> volatile history turns with lore appends and recalled old turns ([prompting-scroll.md](prompting-scroll.md#recall)) between them; [example messages](prompting-examples.md) stand between the turns of both -> action writer -> transient lore -> extension state -> post instructions -> main, so everything that changes per turn follows the history and the newest user message closes the prompt ([decision](../../docs/DESIGN.md)); party and universe calls place main right after the turns instead, because their main is a committed reply and a request must end on an instruction, not on an assistant message; `ProfilePlan.Blocks()` in `scroll/profile.go` is authoritative for every profile (scene also places active card info and final instruction; party profiles insert profile pieces, party pre/profile example/member info/post; universe profiles insert reactions/pacing/post/final; `image-textgen` is pre/style/scenario -> history -> extension state -> characters -> focus -> post). The prefix hash covers static + scroll blocks + request-rule revision; lore appends, transient, action writer, volatile turns, extension state, post instructions, party/universe/image tail pieces, and main are tail and never hashed.
4. **Profiles:** named layouts (`scene`, `party-piggyback`, `party-short`, `universe-party`, `universe-short`, `image-textgen`). A profile owns exact block order, trim/hash boundaries (`TrimPrefix`, `HashPrefix`, `BasePrefixHash`), grouping, and cache hints. Piggyback party/universe profiles reuse the surface payload prefix; short formats hash their own leading prefix. One profile registry; no second assembly path.
5. **Message renderer:** the sole block-to-message transform: final-role rewrite (trailing instruction role), macro expansion, request regex, empty/trim drop, speaker tags, role clamp, merge consecutive same-role messages. Provider protocols only frame these messages.

## Scope and card composition

| Source | Scope | Notes |
|---|---|---|
| Card instruction sets / post sets | scope set + toggles | Structural instructions, not insertion entries; `default_toggle` and `required` (required cannot be chat-disabled); surfaces user/party/universe, and the chat style `narrative`/`free-form` ([words](card-format.md#narrator-and-party)); empty scope = every surface and style; unknown value rejects the write; the resolver drops sets of the other style, the engine filters surfaces after toggles. One vocabulary and one check in `promptscope`; lore `surfaces` and extension surfaces name no style |
| Scenario instructions / post / greetings | active scenario (no scope) | Scenario overlays a universe; scenario scope removed (always applies to the selected chat; surfaces remain on lore/promptbook/instruction sets/card scopes); image textgen reads scenario instruction as user surface; greetings belong to the scenario overlay; image_style layered bias injected with image generation ([images-media.md](images-media.md)) |
| Example messages | every surface but image prompts | Universe and member `example`, placed in the history ([prompting-examples.md](prompting-examples.md)) |
| Chat define, party cast | every surface | Chat define is "The user is <name>." (persona or profile name); party cast lists every attached member except the user, muted or not |
| Promptbook entries | placement instruction/post + scope set | Referenced from profile config/chat settings, never from cards; merged profile-first then chat, deduped; per-chat toggles/mutes |
| Lore entries | every surface + per-entry `surfaces` | Trigger scope (where to look) is separate from surfaces (where it applies); see [prompting-lore.md](prompting-lore.md) |
| Action writer | profile-controlled, every surface | Optional db-writer instruction, off unless `prompting.scene.action_writer_enabled` is true, and the expression instruction while a speaker of the call has expression pictures ([expressions.md](expressions.md)); never in the cached prefix |
| Extension state (extension store) | every surface or per-definition scope | Current tracked records regenerated each pull; volatile tail; never in prefix hash ([extensions.md](extensions.md)) |
| History and main | every surface | Grouping full_round/party_rows; main excluded from prefix hash |

- Structural order, no anchor table: ordering comes from the fixed pipeline and profile layout; users configure content, scope, placement, and toggles. Instruction sets are structural instructions, not insertion entries; lorebook entries, character sheet blocks, and author/starred entries share one insertion spec with per-variant defaults ([prompting-lore.md](prompting-lore.md)). Author-note-style injections are notes: entries of the chat's lorebook that are transient, ignore the budget and are always active, starred for quick access; promptbook/scenario/card post instructions remain authored text, not a separate anchor mechanism.
- Macros (one pass, never recursive): `{{user}}`, `{{universe}}`, `{{self}}`, `{{party}}`, `{{allparty}}`, `{{allnotuser}}`, `{{firstnotuser}}`, `{{image_model}}`, command macros. Expansion stages are explicit: contributor build expands entity-bound values (`{{self}}`/card/scenario/universe references), message render expands runtime values (`{{user}}`, party rosters, `{{image_model}}`) once, the action/regex layer expands command macros, saved text expands `{{user}}` after response rules, and greeting rows expand every available name when written ([chat.md](chat.md)). `{{user}}` is `User` until a persona is set. While nobody else is in the party, `{{allnotuser}}` reads "a companion" and `{{firstnotuser}}` stays literal, so a card can say what a missing character means. Other missing context stays literal. Text after the history can also read stored state with `{{= expression }}` ([command-expressions.md](command-expressions.md)).
- Regex: one request, one response and one display section, target sets per side; a rule mixes no sections/target families; flags are allowlisted `i|m|s|U`; card rules merge before profile rules (`{{self}}` expands only for card rules, profile rules keep it literal); chat disables by rule id; invalid rules are skipped/reported. Request rules run per block after macros and before trimming/token counting (flags, capture-once, block groups instruction/lore/scenario/history with age windows; the main message is history at age 0, a continue directive is instruction); block token counts and trimming measure the expanded/rule-transformed text while the renderer still applies macros/rules once to authored block text. Response rules rewrite raw generated text before storage, collect commands, and are mirrored by the stream gate; boundaries only mark the span that is buffered while streaming (flag `i` applies to them too) and `find` matches inside it, so shipped rules use loose markers (`<preplan`, `/preplan>`) and a `find` that forgives capitals, attributes and a missing bracket; a finished reply whose end marker never came is kept whole; boundary-bearing rules restrict rewrite and command collection to complete captured spans in both stream and final passes; final provider text is authoritative. A request rule has no boundaries or command: a prompt is built many times, and each build would run it again. Display rules (`shown_user_message`, `shown_reply`, `shown_party_reply`) have no boundaries, commands or block groups and change only what a client shows: `POST /chats/{id}/display` applies the chat's effective rules to the texts it is given, reads no chat rows and stores nothing. RE2 matching is linear, and a rule whose result would exceed 1 MiB is skipped.

## Main slot and history

- Exactly one `main`: `MainText` (new user text), `MainTurnRefs` (referenced rows become main; those rows and later are stripped from history), `MainContinue` (keeps the tail and sends `scene.continue_instruction` as the newest user message; also used when the referenced row is a reply or greeting). The main carries the referenced row's role (user boundary -> user final; primary/party -> assistant). Profiles place it once; prefix reuse gates on main key only.
- History buckets (newest to oldest): current turn (`CT`), recent rounds (`MRT`), verbatim older (`V`), compressed older (`C`), summary residual (`S`). A greeting is a singleton boundary and never joins CT. Budgets live in [prompting-scroll.md](prompting-scroll.md).

## Profile prompt pieces

- Profile config `prompting.*` supplies prompt copy; the resolver maps effective values into `scroll.Snapshot` (`PromptProfileData`): `scene.action_writer` (only when `action_writer_enabled`)/`image_model`/`cot_instruction`/`final_instruction`/`final_role`/`continue_instruction`/`draft_instruction`; a `system` final role applies when a main follows (an instruction that closes the request is sent as the user; a COT instruction right before the final one takes its role); `party.single`/`single_sticky`/`single_asked`/`single_chat` with `chat_answer` or `chat_pass`/`group`/`group_sticky`/`cot`/`post`/`post_piggyback`/`example`/`member_info`/`instruction_append` (`PartyPrompts.Pre` mirrors `single`, `Post` mirrors `post`; `example` owns party example, card `party_example` dropped); `universe.reactions`/`party_header`/`party_footer`/`party_post`/`party_post_name`/`party_cot`/`party_final`/`party_final_name`; `advance.<level>` for the scene limit in `party.world_advance` ([party.md](party.md)); `image.textgen_pre`/`style`/`textgen_post`/`focus` + `focus_instructions[focus]` and active scenario instruction as `ImagePrompts.Scenario`.
- **COT instructions** are blocks of source `cot-instruction` before the final one, one text per kind of reply: `scene.cot_instruction`, `universe.party_cot` and `party.cot`. The engine drops them while [COT is off](prompting-scroll.md#dividing-the-room).
- an unknown scene limit reads as `none`; missing/unknown focus instruction resolves empty; schema-validated config is still type-guarded at read.
- `image-textgen` `image-characters` ([images-media.md](images-media.md)), `image-focus` and `image-post` are volatile user blocks after extension state; prefix hash stays pre+style+scenario.

## Diagnostics

- Read-only previews expose effective blocks, budget report, lore activation, prefix hash, cache hints, per-profile party prompts, and token estimate; they never call providers or mutate state. Stored-request replay is a future raw-body path outside prompt building.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Block order, contributors, scope filters, message renderer | prompting (`scroll` + `chat/prompt`) | read-only assembly |
| Profiles, prefix hash, cache entries, response chains | prompting (`scroll`) | per [prompting-cache.md](prompting-cache.md) |
| History buckets, budgets, trimming | scroll | never mutates chat rows |
| Macro/regex evaluation | prompting helpers | one implementation shared by replies, previews, view transform |
| Provider wire format | provider layer | never knows prompt structure |
| Prompt inputs (cards, lore, promptbook, settings) | their managers | resolved through config; prompting never writes |

## Invariants

- One pipeline: preview, reply, party rounds, universe reactions, image textgen, and view transform share the window/profile/renderer and macro/regex definitions.
- Order is never sorted; post instructions, transient lore, action writer, volatile turns, extension state, and main never enter the cached prefix; while members may reply, an instruction that is not for everyone stands in the tail of the calls that get it ([prompting-cache.md](prompting-cache.md#the-storys-prefix-in-other-calls)).
- Assembly is deterministic for identical state and inputs and performs no provider I/O or storage writes.
- Invalidation after commit through notify: source edits dirty affected entries; chat appends are no-ops; lore edits append or go pending.

## Failure modes

- Instructions + main exceed context -> hard error naming tokens/context; never silent instruction truncation.
- Unresolved template tag -> error; invalid regex rule -> skipped/reported; invalid scope -> write rejected; malformed lore entry -> skipped.
- Stale cache -> rebuild on dirty/TTL/turns-since-rebuild/budget overflow; transient lore rerolls per pull.
- Missing contributor source -> omit the block; never substitute a hidden copy.

## Future hooks

- **Display rules** reuse renderer/macro/regex definitions on a read-only history view; no second prompt pipeline or storage; display never fires commands.
- Retrieval and web search join through contributor contracts; command hooks use the command/action registry; stored-request replay bypasses prompt building.
