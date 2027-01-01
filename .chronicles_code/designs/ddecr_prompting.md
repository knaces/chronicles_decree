---
id: ddecr_prompting
kind: design
---
# Prompt building, budgets, lore and caching

## Prompt building: overview <!-- id: ddecr_prompting.1 -->

**Purpose.** Build one prompt from the card, the lore, the chat and the settings, so that the model follows the instructions and the newest events most, still knows the early and middle story, and the provider can reuse what it already read.

**The idea.** The front of the prompt stays the same from turn to turn, so the provider's cache covers it. The end is rebuilt every turn on purpose: instructions and changing data stand next to the newest message, where models weigh them most. Roleplay quality ranks above cache hits (why (ddecr_principles.6)).

refs: server/internal/scroll/

### Layout, top to bottom <!-- id: ddecr_prompting.2 -->

Order of the main reply (`scene`):

| Part | Holds | Changes |
|---|---|---|
| 1. Instructions | card instructions, promptbook, scenario, who the user is, party cast | when edited |
| 2. Baked lore | lore that triggered at the last rebuild | at a rebuild |
| 3. Older history | summary, then compressed turns, then whole turns | at a rebuild |
| 4. Recent turns | the newest turns, with lore and recalled quotes placed where they triggered | grows every turn |
| 5. Live data | command instructions, transient and probability lore, tracked state | every turn |
| 6. Post instructions | card, scenario, promptbook, then the final instruction | one fresh copy every turn |
| 7. Newest message | what the user just wrote, sent once | every turn |

- Parts 1 to 3 are the cached prefix. Parts 4 to 7 are the tail.
- Party and universe calls answer a reply that is already written, so there the message comes right after the recent turns and the instructions close the prompt.
- The newest message is always last, after the post instructions (why (ddecr_principles.1)).

### What happens when <!-- id: ddecr_prompting.3 -->

**First build and every rebuild.** Everything is worked out again: which lore is baked in, which turns stay whole, which are compressed, and what the summary covers. Compressed text and summaries prepared since the last rebuild come into use only now. Updated copies of edited lore collapse into the newest text.

**A normal turn.** Everything already sent stays where it is. The new turns are added after it, newly triggered lore is added after them, and parts 5 to 7 are made fresh. Older turns are not moved: they stay in place until the next rebuild.

**A rebuild happens** when nothing is built yet, after a set number of turns, when the prompt would outgrow the context, when the cache lifetime ran out, or when something already sent became wrong: an edited or deleted old turn, changed instructions or settings, or lore that was sent and then switched off or deleted. Edited lore does not rebuild; it is added once as `(Updated)`. Idle time alone does not rebuild.

### What must fit, and what gives way <!-- id: ddecr_prompting.4 -->

1. **Must fit:** instructions and post instructions, the newest message, lore marked "ignore budget", and at least half of the recent rounds.
2. **Shares the rest:** other lore up to its cap, then recent rounds, older history, and free room for the next turns.

When space is short, older history shrinks first, then normal lore goes, then recent rounds drop to half. The result is one of three states:

| State | Meaning |
|---|---|
| Normal | room is left, so several turns are only appended |
| Tight | it works, but every turn rebuilds and the cache does not help; the context bar says what takes the room |
| Error | the parts that must fit do not; the error names each part and its size. Instructions are never cut silently |

- There is one context size. Response size has no part in the split.
- The lore cap is a percent of the whole context, not of what is left after the instructions, and is kept low so lore cannot crowd out the chat (why (ddecr_principles.1)).

### Which page has the rules <!-- id: ddecr_prompting.5 -->

| Question | Page |
|---|---|
| How is the room divided; when is it rebuilt; recall; compressed turns | prompting-scroll.md (ddecr_prompting.23) |
| What does the provider reuse; how do party members share a prefix | prompting-cache.md (ddecr_prompting.16) |
| How long do example messages stay; where do they stand | prompting-examples.md (ddecr_prompting.36) |
| When does lore trigger; where does it go | prompting-lore.md (ddecr_prompting.39) |
| What are the caps of lore; which entries win | lore-budgets.md (ddecr_prompting.47) |
| Exact block order, scopes, macros, regex, prompt text settings | prompting-blocks.md (ddecr_prompting.6) |
| Keeping the provider's cache alive between turns | cache-keepalive.md (ddecr_prompting.52) |

This page only explains. When it and a page above differ, that page is right and this one is fixed.

## Prompt blocks: sources, scopes, rendering <!-- id: ddecr_prompting.6 -->

Start with the overview in prompting.md (ddecr_prompting.1); this page holds the exact rules.

**Purpose.** Turn chat state, entities, and settings into one ordered, provider-agnostic prompt payload for every LLM surface (scene, party, universe reaction, image textgen, preview). Prompting is read-only: it never writes chat rows; the reply pipeline owns execution and commit. Ordering is structural: fixed contributors + scoped surfaces replace loose anchor/preset tables; authors control content, scope, placement, and toggles, never arbitrary insertion anchors. The stable prefix is a first-class contract (prompting-cache.md (ddecr_prompting.16)).

Related: cache identity/profiles in prompting-cache.md (ddecr_prompting.16); budgets in prompting-scroll.md (ddecr_prompting.23); lore triggers in prompting-lore.md (ddecr_prompting.39); commands/actions in actions.md (ddecr_chat.34); party shapes in party.md (ddecr_party.1).

refs: server/internal/macros/, server/internal/promptbook/, server/internal/promptscope/, server/internal/regex/

### Pipeline <!-- id: ddecr_prompting.7 -->

1. **Request:** `Window(chat, surface, grouping, profile, main)` identifies one payload shape; the engine key uses chat + provider identity + surface + grouping + profile + scope id (prompting-cache.md (ddecr_prompting.16)).
2. **Contributors:** each contributor emits blocks from one source in fixed order: card instruction sets, promptbook instructions, scenario instruction, chat define, party cast, lorebook (baked/appended/transient), post instructions (card -> scenario -> promptbook), volatile history turns with example messages (ddecr_prompting.36), action writer, extension state (current universe-store records), main slot. Contributors are a fixed slice, never sorted ad hoc; a new source appends one contributor.
3. **Composition order:** the `scene` profile order is static (instructions -> promptbook -> scenario -> chat define -> party cast -> baked lore) -> scroll (summary head, compressed middle, verbatim history) -> volatile history turns with lore appends and recalled old turns (prompting-scroll.md (ddecr_prompting.29)) between them; example messages (ddecr_prompting.36) stand between the turns of both -> action writer -> transient lore -> extension state -> post instructions -> main, so everything that changes per turn follows the history and the newest user message closes the prompt (decision (ddecr_principles.1)); party and universe calls place main right after the turns instead, because their main is a committed reply and a request must end on an instruction, not on an assistant message; `ProfilePlan.Blocks()` in `scroll/profile.go` is authoritative for every profile (scene also places active card info and final instruction; party profiles insert profile pieces, party pre/profile example/member info/post; universe profiles insert reactions/pacing/post/final; `image-textgen` is pre/style/scenario -> history -> extension state -> characters -> focus -> post). The prefix hash covers static + scroll blocks + request-rule revision; lore appends, transient, action writer, volatile turns, extension state, post instructions, party/universe/image tail pieces, and main are tail and never hashed.
4. **Profiles:** named layouts (`scene`, `party-piggyback`, `party-short`, `universe-party`, `universe-short`, `image-textgen`). A profile owns exact block order, trim/hash boundaries (`TrimPrefix`, `HashPrefix`, `BasePrefixHash`), grouping, and cache hints. Piggyback party/universe profiles reuse the surface payload prefix; short formats hash their own leading prefix. One profile registry; no second assembly path.
5. **Message renderer:** the sole block-to-message transform: final-role rewrite (trailing instruction role), macro expansion, request regex, empty/trim drop, speaker tags, role clamp, merge consecutive same-role messages. Provider protocols only frame these messages.

refs: server/internal/scroll/profile.go

### Scope and card composition <!-- id: ddecr_prompting.8 -->

| Source | Scope | Notes |
|---|---|---|
| Card instruction sets / post sets | scope set + toggles | Structural instructions, not insertion entries; `default_toggle` and `required` (required cannot be chat-disabled); surfaces user/party/universe, and the chat style `narrative`/`free-form` ([words](../../server/docs/card-format.md#narrator-and-party)); empty scope = every surface and style; unknown value rejects the write; the resolver drops sets of the other style, the engine filters surfaces after toggles. One vocabulary and one check in `promptscope`; lore `surfaces` and extension surfaces name no style |
| Scenario instructions / post / greetings | active scenario (no scope) | Scenario overlays a universe; scenario scope removed (always applies to the selected chat; surfaces remain on lore/promptbook/instruction sets/card scopes); image textgen reads scenario instruction as user surface; greetings belong to the scenario overlay; image_style layered bias injected with image generation (images-media.md (ddecr_media.1)) |
| Example messages | every surface but image prompts | Universe and member `example`, placed in the history (prompting-examples.md (ddecr_prompting.36)) |
| Chat define, party cast | every surface | Chat define is "The user is <name>." (persona or profile name); party cast lists every attached member except the user, muted or not |
| Promptbook entries | placement instruction/post + scope set | Referenced from profile config/chat settings, never from cards; merged profile-first then chat, deduped; per-chat toggles/mutes |
| Lore entries | every surface + per-entry `surfaces` | Trigger scope (where to look) is separate from surfaces (where it applies); see prompting-lore.md (ddecr_prompting.39) |
| Action writer | profile-controlled, every surface | Optional db-writer instruction, off unless `prompting.scene.action_writer_enabled` is true, and the expression instruction while a speaker of the call has expression pictures (expressions.md (ddecr_media.21)); never in the cached prefix |
| Extension state (extension store) | every surface or per-definition scope | Current tracked records regenerated each pull; volatile tail; never in prefix hash ([extensions.md](../../server/docs/extensions.md)) |
| History and main | every surface | Grouping full_round/party_rows; main excluded from prefix hash |

- Structural order, no anchor table: ordering comes from the fixed pipeline and profile layout; users configure content, scope, placement, and toggles. Instruction sets are structural instructions, not insertion entries; lorebook entries, character sheet blocks, and author/starred entries share one insertion spec with per-variant defaults (prompting-lore.md (ddecr_prompting.39)). Author-note-style injections are notes: entries of the chat's lorebook that are transient, ignore the budget and are always active, starred for quick access; promptbook/scenario/card post instructions remain authored text, not a separate anchor mechanism.
- Macros (one pass, never recursive): `{{user}}`, `{{universe}}`, `{{self}}`, `{{party}}`, `{{allparty}}`, `{{allnotuser}}`, `{{firstnotuser}}`, `{{image_model}}`, command macros. Expansion stages are explicit: contributor build expands entity-bound values (`{{self}}`/card/scenario/universe references), message render expands runtime values (`{{user}}`, party rosters, `{{image_model}}`) once, the action/regex layer expands command macros, saved text expands `{{user}}` after response rules, and greeting rows expand every available name when written (chat.md (ddecr_chat.1)). `{{user}}` is `User` until a persona is set. While nobody else is in the party, `{{allnotuser}}` reads "a companion" and `{{firstnotuser}}` stays literal, so a card can say what a missing character means. Other missing context stays literal. Text after the history can also read stored state with `{{= expression }}` (command-expressions.md (ddecr_chat.46)).
- Regex: one request, one response and one display section, target sets per side; a rule mixes no sections/target families; flags are allowlisted `i|m|s|U`; card rules merge before profile rules (`{{self}}` expands only for card rules, profile rules keep it literal); chat disables by rule id; invalid rules are skipped/reported. Request rules run per block after macros and before trimming/token counting (flags, capture-once, block groups instruction/lore/scenario/history with age windows; the main message is history at age 0, a continue directive is instruction); block token counts and trimming measure the expanded/rule-transformed text while the renderer still applies macros/rules once to authored block text. Response rules rewrite raw generated text before storage, collect commands, and are mirrored by the stream gate; boundaries only mark the span that is buffered while streaming (flag `i` applies to them too) and `find` matches inside it, so shipped rules use loose markers (`<preplan`, `/preplan>`) and a `find` that forgives capitals, attributes and a missing bracket; a finished reply whose end marker never came is kept whole; boundary-bearing rules restrict rewrite and command collection to complete captured spans in both stream and final passes; final provider text is authoritative. A request rule has no boundaries or command: a prompt is built many times, and each build would run it again. Display rules (`shown_user_message`, `shown_reply`, `shown_party_reply`) have no boundaries, commands or block groups and change only what a client shows: `POST /chats/{id}/display` applies the chat's effective rules to the texts it is given, reads no chat rows and stores nothing. RE2 matching is linear, and a rule whose result would exceed 1 MiB is skipped.

### Main slot and history <!-- id: ddecr_prompting.9 -->

- Exactly one `main`: `MainText` (new user text), `MainTurnRefs` (referenced rows become main; those rows and later are stripped from history), `MainContinue` (keeps the tail and sends `scene.continue_instruction` as the newest user message; also used when the referenced row is a reply or greeting). The main carries the referenced row's role (user boundary -> user final; primary/party -> assistant). Profiles place it once; prefix reuse gates on main key only.
- History buckets (newest to oldest): current turn (`CT`), recent rounds (`MRT`), verbatim older (`V`), compressed older (`C`), summary residual (`S`). A greeting is a singleton boundary and never joins CT. Budgets live in prompting-scroll.md (ddecr_prompting.23).

### Profile prompt pieces <!-- id: ddecr_prompting.10 -->

- Profile config `prompting.*` supplies prompt copy; the resolver maps effective values into `scroll.Snapshot` (`PromptProfileData`): `scene.action_writer` (only when `action_writer_enabled`)/`image_model`/`cot_instruction`/`final_instruction`/`final_role`/`continue_instruction`/`draft_instruction`; a `system` final role applies when a main follows (an instruction that closes the request is sent as the user; a COT instruction right before the final one takes its role); `party.single`/`single_sticky`/`single_asked`/`single_chat` with `chat_answer` or `chat_pass`/`group`/`group_sticky`/`cot`/`post`/`post_piggyback`/`example`/`member_info`/`instruction_append` (`PartyPrompts.Pre` mirrors `single`, `Post` mirrors `post`; `example` owns party example, card `party_example` dropped); `universe.reactions`/`party_header`/`party_footer`/`party_post`/`party_post_name`/`party_cot`/`party_final`/`party_final_name`; `advance.<level>` for the scene limit in `party.world_advance` (party.md (ddecr_party.1)); `image.textgen_pre`/`style`/`textgen_post`/`focus` + `focus_instructions[focus]` and active scenario instruction as `ImagePrompts.Scenario`.
- **COT instructions** are blocks of source `cot-instruction` before the final one, one text per kind of reply: `scene.cot_instruction`, `universe.party_cot` and `party.cot`. The engine drops them while COT is off (ddecr_prompting.26).
- an unknown scene limit reads as `none`; missing/unknown focus instruction resolves empty; schema-validated config is still type-guarded at read.
- `image-textgen` `image-characters` (images-media.md (ddecr_media.1)), `image-focus` and `image-post` are volatile user blocks after extension state; prefix hash stays pre+style+scenario.

### Diagnostics <!-- id: ddecr_prompting.11 -->

- Read-only previews expose effective blocks, budget report, lore activation, prefix hash, cache hints, per-profile party prompts, and token estimate; they never call providers or mutate state. Stored-request replay is a future raw-body path outside prompt building.

### Ownership <!-- id: ddecr_prompting.12 -->

| Concern | Owner | Rule |
|---|---|---|
| Block order, contributors, scope filters, message renderer | prompting (`scroll` + `chat/prompt`) | read-only assembly |
| Profiles, prefix hash, cache entries, response chains | prompting (`scroll`) | per prompting-cache.md (ddecr_prompting.16) |
| History buckets, budgets, trimming | scroll | never mutates chat rows |
| Macro/regex evaluation | prompting helpers | one implementation shared by replies, previews, view transform |
| Provider wire format | provider layer | never knows prompt structure |
| Prompt inputs (cards, lore, promptbook, settings) | their managers | resolved through config; prompting never writes |

### Invariants <!-- id: ddecr_prompting.13 -->

- One pipeline: preview, reply, party rounds, universe reactions, image textgen, and view transform share the window/profile/renderer and macro/regex definitions.
- Order is never sorted; post instructions, transient lore, action writer, volatile turns, extension state, and main never enter the cached prefix; while members may reply, an instruction that is not for everyone stands in the tail of the calls that get it (prompting-cache.md (ddecr_prompting.16, "the-storys-prefix-in-other-calls")).
- Assembly is deterministic for identical state and inputs and performs no provider I/O or storage writes.
- Invalidation after commit through notify: source edits dirty affected entries; chat appends are no-ops; lore edits append or go pending.

### Failure modes <!-- id: ddecr_prompting.14 -->

- Instructions + main exceed context -> hard error naming tokens/context; never silent instruction truncation.
- Unresolved template tag -> error; invalid regex rule -> skipped/reported; invalid scope -> write rejected; malformed lore entry -> skipped.
- Stale cache -> rebuild on dirty/TTL/turns-since-rebuild/budget overflow; transient lore rerolls per pull.
- Missing contributor source -> omit the block; never substitute a hidden copy.

### Future hooks <!-- id: ddecr_prompting.15 -->

- **Display rules** reuse renderer/macro/regex definitions on a read-only history view; no second prompt pipeline or storage; display never fires commands.
- Retrieval and web search join through contributor contracts; command hooks use the command/action registry; stored-request replay bypasses prompt building.

## Scroll engine and cache identity <!-- id: ddecr_prompting.16 -->

**Purpose.** Keep provider prompt/KV caches reusable across turns and LLM shapes (main reply, party members, universe reactions, image textgen) without mixing cache state between different payloads. One engine entry per payload shape; prefix reuse is shared only when the cached prefix text is identical, and response-id chains stay per entry and per party scope.

### Shapes <!-- id: ddecr_prompting.17 -->

- **Surface** = audience slice of scoped blocks: `user`, `party`, `universe` (`promptscope`). Static blocks (card instruction sets, promptbook instructions and post instructions, scoped lore) are filtered by surface scope; chat define, party cast, action writer, and unscoped lore stay on every surface. Image textgen reads the user surface (scenario instruction as user); scenario scope is removed.
- **Grouping** = history allocator mode: `full_round` (user + following replies) or `party_rows` (party rows grouped). A greeting is a singleton boundary and never joins the current turn.
- **Profile** = payload shape owning exact block order, trim/hash boundaries, and cache hints:

| Profile | Surface | Grouping | Prefix rule | Used by |
|---|---|---|---|---|
| `scene` | user | full_round | hashes the payload's static + scroll prefix | main reply, preview |
| `party-piggyback` | party | chat default | reuses the party-surface payload prefix as `BasePrefixHash`; party instructions, profile example, member info, wrappers, main are volatile | party call sharing the chat's provider identity with specialization off |
| `party-short` | party | party_rows | hashes its own leading prefix blocks (`HashPrefix`); universe instructions excluded | specialized party format/connection/window cap |
| `universe-party` | universe | chat default | reuses the universe-surface payload prefix; the reacting members' facts and results are volatile | universe reaction sharing the chat's identity |
| `universe-short` | universe | party_rows | own leading prefix hash (lore prefix) | specialized universe reaction |
| `draft` | user | full_round | takes over the scene's prefix; then history, transient lore, extension state, and `scene.draft_instruction` as main. No post instructions, action writer, or final instruction | draft of the user's next message |
| `image-textgen` | user | chat default | own prefix; user surface with scenario instruction | image prompt-writing call |

- **Scope ID (party id system):** the stable caller id inside a profile: `main` for scene; `party:<memberId>` per party member; `party:group` for grouped party; `universe:user`, `universe:party:<memberId>`, `universe:party:group` for reactions; `image` for the chat image prompt-writing call; `draft` for a draft of the user's message. It is not part of the prefix hash or prompt cache key; it separates cache entries and response-id chains for different parties in the same profile.

### Cache entry <!-- id: ddecr_prompting.18 -->

- **Entry key** = `(chat, provider identity, surface, grouping, profile, scope ID)`.
  - Provider identity = base URL + secret account + model + cache-affecting option variant; connection row id, sampling/limits, and connection scroll never split an entry (switching identity selects a new cache entry).
  - One entry owns the rebuilt blocks for that shape, lore state, prefix hash, prompt cache key, response-id chain, and TTLs.
  - Multiple scroll contexts coexist in one chat (scene, each party member/group, universe reactions, image textgen) and never share mutable entry state.
- **Prefix** = static blocks + scroll blocks (summary head, compressed middle, verbatim) + request-rule revision. It never includes lore appends (they sit between the volatile turns they followed when they triggered), transient lore, action writer, volatile history turns, extension state, post instructions, or the main slot.
- **Prefix hash** hashes that exact block sequence (section, source, text). Profiles with `BasePrefixHash` reuse the surface payload's hash instead of hashing volatile additions; short profiles hash their own leading blocks. Token counts and trimming measure block text after macro expansion and request regex, while the structured block text stays the authored text rendered once by the message renderer.
- **Prompt cache key** = `cd-`(chat, provider identity), sent when the payload has a prefix. The provider matches the prefix itself and uses the key to route related requests to one cache, so it stays the same while the prefix grows, across rebuilds, and across the profiles/surfaces that share a prefix.
- **Cache breakpoints** = explicit `cache_control` markers for models that cache only marked prefixes (Claude). `scroll` places up to four, the provider limit, and they never enter the prefix hash or any stored block text:
  1. end of the instructions, before the baked lore, so they stay reusable when a rebuild changes the lore;
  2. end of the static section, so it stays reusable when a rebuild changes the scroll section;
  3. end of the stable prefix, the same boundary the prefix hash uses (short and image profiles: end of their own leading blocks);
  4. end of the volatile history, so the next turn reads everything up to it. Omitted when window trimming dropped old turns, since the text before it then changes every turn.
- **Breakpoint settings:** `breakpoints` (`auto`|`on`|`off`) and `breakpoint_ttl` (`5m`|`1h`) in `scroll.connection.cache`. The TTL is its own setting, not derived from `ttl_secs`: that clock ships at one day and would silently select the 1h TTL and its doubled write price. Which models get markers is a provider decision; see providers.md (ddecr_providers.1).
- **Main key** = hash(main kind, text, ordered turn ids). It gates response-id reuse only and never feeds the prefix hash.
- **Response-id chain** = `(stored response id, prefix hash at creation, main key at creation)` per entry. Reused only when the entry's stored prefix hash equals its current prefix hash, the stored main key equals the current main key, and caching is enabled. A provider call stores its response id via `scroll.Engine.RecordResponse(key, responseID)` on the entry that produced it (`key` from `ResolveEntryKey`; empty response id records nothing): scene, party members, groups, universe reactions, and image textgen never overwrite each other. Entity image textgen and guided calls (not chat shapes) record nothing in chat entries. Cache hints are computed for `Pull` and diagnostic `Preview` payloads from the same prefix/main gates; only `Pull` records chains or passes hints to provider requests, and `Preview` never mutates entry state.

### Reuse, rebuild, invalidation <!-- id: ddecr_prompting.19 -->

- A rebuild recomputes blocks, lore, and prefix hash for one entry; a rolling append keeps the static+scroll prefix and only adds to the volatile tail. Volatile post, party, or main differences never split the prefix or cache key.
- Lore surfaces, and in chats whose members do not reply also instruction scopes, can split the prefix per surface; post-only scope differences and volatile profile tails do not; scenario scope is removed (no per-scenario surface filter).
- Notify after commit: chat append is a no-op for open entries; extension state changes emit change kind `extension` (`scroll.ChangeExtension`) and are an explicit no-op -- the volatile tail re-renders from the live snapshot each pull, leaving the cached entry, prefix hash, and response chain intact; lorebook and card changes are judged at the next pull (below); compressed lore text publishes nothing and waits for the next rebuild; a settings change dirties every entry of the chat unless it touched only keys that keep the prompt (below); edited, deleted, moved, and restored rows (a failed regenerate) dirty only entries whose scroll section covers the row (others drop just the response id), and a row that lands inside the section is seen at the next pull; `summary`/`compression` writes dirty only entries that placed the row's derived text (a text an engine wrote again waits for the next rebuild, `Change.AtRebuild`), and `party_flow` is a no-op, so the work that follows every reply keeps the prefix. Lore is compared, not notified: each entry keeps the text it last sent per lore entry (`Entry.Ref`, stable across reads, holding its tag number). A changed entry appends once as `(Updated)` with the text of that moment; a deleted or switched-off (or surface-excluded, transient) entry that was sent forces one rebuild; entries never sent cause nothing. Any rebuild keeps only the latest text. The static section and the request rules are compared on every pull too, so a card edit saved while a send was being prepared reaches the next one; a card change that leaves them alone rebuilds nothing.
- Space maps library manager notifications (`library.changed` kind/id, separate from `chat.changed`) to profile-wide changes (empty `ChatID`/`RefID`, rebuild all entries, never forget a chat): universe -> `card`, character -> `character`, promptbook -> `promptbook`, lorebook -> `lorebook`; `quick_reply` is ignored.
- Profile config `Patch`/regex PUT and seed ApplyMissing/Reimport/ResetProfile publish `profile` after commit; connection/API writes and secret account-label changes publish `connection` (connection id or empty for all). Profile edits invalidate every available entry as a rebuild; the live snapshot supplies new values.
- Switching identity (base URL, secret account, model, cache-affecting variant) selects a new cache entry and response chain; changing connection row id, sampling/limits, or connection scroll without an identity change keeps the entry and prompt cache key, and a pull rebuilds within it when the context size, the split, or the tokenizer is no longer the one it was built with.
- **Settings that keep the prompt** (`chat.SettingKey.KeepsPrompt`): keys no story, party, or reaction prompt reads, and keys that only pick a connection. They clear the response id and leave the entry, so another model and back finds the old prompt. These are the main, party, and reaction connections; image connection, automatic pictures, scene backgrounds, picture size, steps, and guidance; all speech keys; how much history loads on screen (`history.*`); `chat.internet_pictures`; the turn order keys `party.chat.*`; and what the chat changes or switches in lorebooks (`lorebook.changes`, `toggles.lore_entries`), since every pull compares the lore with what was sent. Every other key rebuilds, and so does a new key until it is marked: a stale prompt is worse than a lost cache. Saving, adding, or deleting a connection still dirties every entry.
- TTL expiry drops the response id and rebuilds; death TTL evicts the entry; a prefix change drops the response id; `PromptCacheKey=off` or `PreviousResponseID=off` disables hints and fails closed. `PreviousResponseID=auto` sends nothing: only a responses-style API accepts it and every provider protocol is completions-style; `on` forces it for an endpoint that supports it.
- **Warm/cold seam (cache keepalive):** `scroll.Engine.WarmSnapshot(ctx, source, req)` reports one entry's cache state (exists/built/dirty/expired/prefix-matched) plus the prefix the next pull would emit: `BaseBlocks` (static section inside the prefix boundary), `PrefixBlocks` (exact boundary), token counts, prefix hash, prompt cache key, and render rules. It is read-only: the entry, its clocks, its response chain, and its rebuild state are untouched, and the predicted prefix is computed on a clone through the `Preview` path. `TouchCacheWarm(key, expectedPrefixHash, now)` refreshes only the cache activity/death clocks of a matching non-dead entry; `MarkCacheCold(key, expectedPrefixHash, now)` clears the response chain and marks the entry dirty/unbuilt so the next pull rebuilds normally. Neither records a response id nor calls a provider.

- **Idle time** never rebuilds the story by itself. Only `ttl_secs` or the cache keeper, which knows the provider's cache lifetime, marks an entry cold; `MarkCacheCold` marks every entry the chat has at that provider.

#### The story's prefix in other calls

`[prefix as the story sent it] [history, message answered] [state, transient lore] [instructions only this call gets] [the character's instructions] [the call's instruction] [post instructions]`

- **Same static section:** while a member may reply on their own (one is attached and not muted), the static section holds only the instructions that are for everyone, so the story, the members and the reactions all start with the same text. What is for one of them stands in the tail of its calls (`tailInstructions`), the story's included. The characters' `instructions` in the prefix never count as a difference.
- **Without such members** the narrator's instructions stay in the cached prefix, since nobody else reads it; muting the last member or letting the first one in rebuilds once. A reply the user asks a muted member for starts with the story's section when nothing there is scoped away from it (`startsWithStory`), else with one of its own.
- **Price:** the tail is sent anew with every call, so the narrator's part of a card with members should be short. A draft of the user's message goes without it.
- **Same built prefix:** an entry that is about to rebuild first takes over the current prefix of another entry of the chat. Conditions: same provider identity, grouping, window, budget, and tokenizer; equal static section; every placed lore entry allowed on the pulled surface; the other entry is neither dirty, expired, nor due for a rebuild. The two entries then live on separately; lore already in the prefix is not sent again.
- **A provider of its own** (or `party.specialize`): a normal build (`party-short`, `universe-short`). Such a member does not speak every turn; its next call appends every turn since, once and in order.
- **When its cache is gone:** idle for longer than the provider keeps a prompt (`CacheGoneSecs`, the open-ended `compact` band of the cache reference (ddecr_prompting.52)), a party or reaction entry is built anew, which then costs nothing extra. Any call of the chat with the same prefix counts as use. `keepalive: off` turns this off, as for the story.

### Invariants <!-- id: ddecr_prompting.20 -->

- The prefix hash never covers lore appends, transient lore, action writer, volatile turns, extension state, post instructions, or the main slot; main and extension-value changes never invalidate prefix reuse.
- Cache identity splits only on base URL, secret account, model, or cache-affecting variant; it never splits on connection row id, sampling/limits, or connection scroll; switching identity selects a new cache entry.
- The prompt cache key depends only on chat and provider identity, never on prefix content; response-id reuse additionally requires the same entry, main key, and caching enabled.
- Every party member/group/reaction has its own scope ID inside its profile; no response id or entry state leaks between scope IDs or into the scene chain.
- Engine entries are read-only over chat rows/config; rebuild/append are deterministic for identical inputs.

### Failure modes <!-- id: ddecr_prompting.21 -->

- Prefix mismatch or TTL expiry -> response id dropped; prompt cache key unchanged.
- Identity change (base URL/secret/model/variant) -> new cache entry and response chain; same identity with different connection row/sampling keeps the entry, and different limits or split rebuild it; unresolved identity disables hints.
- Party member profile switch (piggyback/short) -> different entry; a connection change with the same provider identity and sizes keeps the entry; no stale chain reused across identities.
- A router moves the chat to another upstream provider -> the prompt cache stays behind and the next reply pays for the whole prompt; the app does not see it beforehand. What holds a chat on one is in providers.md (ddecr_providers.1) (upstream provider).
- Provider ignores hints -> harmless (hints only); no chain is ever reconstructed from a mismatched id.
- Missing scope ID or collision -> party calls would share an entry; forbidden by key construction and covered by tests.

### Future hooks <!-- id: ddecr_prompting.22 -->

- **Display rules** never touch cache entries.
- **Stored-request replay** bypasses scroll and cache hints.
- New profiles/scope IDs extend the two tables above; new providers add identity fields to provider identity.

## Prompt scroll: budgets, rebuilds, recall <!-- id: ddecr_prompting.23 -->

**Purpose.** Fit the prompt into the context size: decide how much room instructions, the newest message, recent turns, lore, and older history get, and when the prompt is built again instead of extended. Scroll only reads chat data. Plain overview: prompting.md (ddecr_prompting.1).

Elsewhere: cache identity and invalidation in prompting-cache.md (ddecr_prompting.16), example messages in prompting-examples.md (ddecr_prompting.36), lore triggers in prompting-lore.md (ddecr_prompting.39), lore caps in lore-budgets.md (ddecr_prompting.47), block order in prompting-blocks.md (ddecr_prompting.6), how turns get compressed in companion.md (ddecr_companion.1).

refs: server/internal/compress/, server/internal/compressor/

### Terms <!-- id: ddecr_prompting.24 -->

| Term | Meaning |
|---|---|
| `MCW` | The context size: how much is sent |
| `INSTRUCT` | All instructions, post instructions included |
| `CT` | The newest message (main): new text, referenced turns, or the tail being continued. Measured after that row and everything after it are taken out of history. A chat without a message to measure reserves 5% of `MCW` (512 to 4000) |
| `MRT` | Recent verbatim turns: the newest `recent_rounds` groups, a group being what `scroll.turn_grouping` counts as one turn |
| `LB` | Lore tokens really used: normal entries after trimming plus every `ignore_budget` entry. The lore cap itself is never subtracted |
| `AT` | What is left: `MCW - INSTRUCT - CT - MRT - LB` |
| `R`, `V`, `C`, `S` | Shares of `AT`: free room for appends, whole older turns, compressed turns, COT |
| `RBT` | Turns between rebuilds |

### Context size <!-- id: ddecr_prompting.25 -->

- **One size:** the chat's context setting, else the connection's. The split, the rebuild interval, and every budget come from the resolved `MCW`; no setting, default, or override holds a second size or a threshold beside it.
- It must be a positive number. 8k is the smallest supported size, 24k or more is recommended, 32k to 64k is ideal; the UI says so, and a smaller size gets a note there and is never refused. The server never fills in a hidden value; the connection form puts 32768 into its visible field when a model's maximum is unknown.
- `MCW` is held under the model's window less a reply buffer (4096, or an eighth of a small window), because many models count prompt and reply together. A chat's size may be above its connection's, never above this, whichever connection answers.
- **The reply has no part in the split.** The connection `max_tokens` is only the limit sent with the request; unset sends none. A size too large for what the window has left beside the prompt is lowered for that request only. KoboldCpp's own API is the exception: it is told what its window has left beside the prompt (at least 1024).

### Dividing the room <!-- id: ddecr_prompting.26 -->

Fixed order: `INSTRUCT -> CT -> MRT -> LB`, then `AT` is split.

| Mode | Split of `AT` |
|---|---|
| Simple (default) | `R = 0.15 + 0.05s`, `V = 0.55 - 0.10s`, `C = 0.20 + 0.05s`, `S` = the rest; `s = clamp((MCW - 8192)/(65536 - 8192), 0, 1)`, constants of the formula, not settings |
| Traditional preset | No compressed turns, no COT: `C = 0`, `S = 0`, `V = AT - R` |
| Advanced | The three shares `R`, `V`, `C` by hand: fractions when all are <= 1 (sum <= 1), else percents (sum <= 100). Missing or too large values fall back to Simple with a warning |

- **COT on or off:** a COT is the short plan the AI writes in a `<preplan>` block before its reply, kept as the row's `summary`. It is on with Auto and off with Traditional; `budget.cot` switches it in Advanced and follows the preset until set. It counts as on only while the shares leave `S` room (`cotInForce`). Off means all of it: the instruction is not sent, `S = 0`, and its room goes to `V`. So no COT is paid for and then not used, and no room is kept for nothing. The regex rule that takes the block out runs either way, so a COT the model writes unasked never shows.
- **A COT has to be clearly shorter** (`cotSaves`): it stands in for its message only when it has at most three quarters of the message's tokens. A longer one, as with a short party reply, says less than the message for about the same cost, so the message goes as it would without a COT: compressed where that exists, else verbatim. Compressed text has no such limit; its rate is the user's setting. The choice is made at a rebuild, so no turn changes its form in between.
- **Only the mode in use counts** (`ScrollBudgetConfig.InForce`): in Simple, saved Advanced values (shares, COT, compression, recent rounds, rebuild turns) are kept but take no part. A new connection copies those of Settings only while Settings is on Advanced.
- **Filling:** `V` takes the newest turns older than `MRT`; `C` the next older ones, as `compressed_text` where it exists; `S` the oldest rest as COT, else compressed, else whole, up to `AT - R - V_used - C_used`. Room one share does not use stays usable. When turns do not fit, the oldest of `V` and `C` move to `S`. **What was sent is reported** (`BudgetReport.history`): turns and tokens per form (`cot`, `compressed`, `verbatim`), counted from the finished prompt, with the first and last turn and the turns without a COT. A turn sent in several forms counts once, as COT before compressed before verbatim. A COT passed over for its length is not a missing one.
- **Sizes are those of the text as sent**, with macros and `{{= }}` filled in. When request rules lengthen the history or lore beyond the plan, the build repeats with that much less room, so older turns or regular lore give way instead of turns out of the middle.
- **A share of 0 is final:** stored `compressed_text` or `summary` is then never sent. A share above 0 without stored text uses the original text. **Compressed share of a connection:** `scroll.connection.budget.compression` `off` empties `C` and gives its room to `V`; every other accepted value (`balanced`, the settings screen's On; `light`, `strong`, `custom` in saved files) means on. How much a turn is shortened belongs to the compression settings, since one stored text serves every connection. Scroll reads no other compression setting, and compression never sets shares.
- `R` is headroom, not a cap: appends may also use what `V`, `C`, `S` left over. Lore added between rebuilds has its own append cap, separate from history.

### When space is short <!-- id: ddecr_prompting.27 -->

Order of giving way: older history shrinks, then normal lore is trimmed (added lore is rendered again), then up to half of the recent turns (`recent_rounds`, rounded down) count as older ones. Extension state is optional: it is dropped, least important first and with a warning, when what must fit would otherwise not. The stable prefix and the newest message are protected. `ignore_budget` lore is exempt from lore trimming, never from `MCW`.

| State | When | Result |
|---|---|---|
| Normal | `AT` covers history and several turns of appends | turns are appended between rebuilds |
| Tight | what must fit does fit, but little or no room is left | works; every turn rebuilds, the cache does not help, a hint says why |
| Hard error | `INSTRUCT` + `CT` + `ignore_budget` lore + the kept half of the recent rounds exceed `MCW` | typed error naming `MCW` and each part that is too large |
| No context size | `MCW` unset or not positive | validation error before anything is built |

- **Hints** (`budget.hints`: `kind`, `cause`, message with what helps): `append` means the finished prompt has less free room than one recent round takes. `rebuilds` (`RebuildHint`) looks back instead: nearly every recent turn rebuilt for lack of room (usage.md (ddecr_providers.27)). The cause is `lore` or `instructions` when they take half of `MCW`, else `context`. A larger context is advised only while the model takes one. The chat context bar shows `append`; nothing is stopped.
- **Warnings** in the payload, never fatal: tight context, hard blocks exceed `MCW`, lore trimmed by N tokens with the dropped entries, added lore deferred.

### Rebuild or append <!-- id: ddecr_prompting.28 -->

- **Rebuild when:** never built; marked dirty (what does that (ddecr_prompting.19)); the cache TTL ran out; `RBT` turns have passed; `total + pending > MCW`; or added, transient, or other lore would push the prompt over `MCW`. Idle time alone never rebuilds the story; a member's or reaction call is built anew once its provider has dropped the prompt (when (ddecr_prompting.16, "the-storys-prefix-in-other-calls")).
- **A rebuild** works out all shares, the baked lore, and the prefix hash again. Compressed text and summaries that arrived since the last one come into use only now.
- **An append** keeps static and scroll blocks as sent, runs the same lore evaluation, and places newly triggered lore after the last history turn, where it stays until the next rebuild. Lore over its append cap but within `MCW` is deferred, not a reason to rebuild.
- An append never drops history: a prompt that only fits by trimming turns is rebuilt, so no hole opens between older and recent turns.
- `RBT` = connection setting -> `clamp((MCW + 2000)/4000, 4, 32)`; `rebuild_turns: 0` means automatic.
- `pending` counts committed turns newer than the last one the entry saw; the new user row does not exist yet.
- A main that refers to rows (`MainTurnRefs`) cuts the recent turns on every pull; it rebuilds only when the row lies inside the built history.
- Clocks: `ttl_secs` rebuilds and drops the response id (0 = off); `death_secs` drops the entry (0 = keep until forgotten); chat reset and forget drop entries.
- The cache keeper reads and marks entries through `WarmSnapshot`, `TouchCacheWarm`, and `MarkCacheCold` (prompting-cache.md (ddecr_prompting.19)); only `MarkCacheCold` leads to a rebuild.

**Reasons.** Each sent prompt reports whether it was rebuilt and the first reason that held (`PromptBuild`, recorded in usage.md (ddecr_providers.27)). A rebuild that was due anyway is never put down to room. Reporting never changes the decision.

| Reason | Meaning |
|---|---|
| `new` | no earlier prompt in memory: first turn, app restart, other model |
| `expired` | the cache lifetime ran out |
| `history` | older turns were edited, deleted, or moved |
| `summary` | a summary or shortened text in use was replaced |
| `lore` | lore already sent was switched off or deleted |
| `settings` | settings, instructions, party members, or connection changed |
| `interval` | `RBT` turns have passed |
| `room` | the next turn did not fit; the normal end of a run of appends |

### Recall <!-- id: ddecr_prompting.29 -->

Recall quotes old turns that left the prompt when the new message touches on them. `scroll.recall.max_tokens` caps it; 0 (shipped) is off.

- **Source:** history rows older than the first turn still in the prompt; a row in the prompt is never quoted, nor is text the summary head already holds word for word. Rows are cut into passages of whole paragraphs (about 600 characters).
- **Query:** the user message being answered (for a continue, party, or reaction call: the newest user row). Replies are not searched for: their many words match old narration everywhere.
- **Relevance:** BM25 over the chat's own passages. The words a passage shares with the message must together be as rare as one word found in three passages, so names and habits of the narration never trigger alone; passages under half the best score are dropped, and a tie goes to the newer one. Matching is by word, not meaning.
- **Placement:** a living append (`chat-recall`), like triggered lore: it stands right before the message it was found for and stays there, so later turns only append behind it and history keeps its cache. The next rebuild lets it go and searches again for the newest message. A quote found for a message that was edited since is dropped; a passage quoted already is not quoted twice. Never in the prefix hash; image prompts have none.
- **Marked as past:** passages stand oldest first, each with its turn number, how many turns ago it was, and the speaker, between an opening line that says everything quoted is over and a closing line that names the present turn. Turn numbers match the chat's; distances count from the message the quote stands before, so they stay true. The app has no clock of story time.
- **Budget:** at most half of the room the finished prompt leaves free, so the next turns still fit; it counts in `LB` outside the lore append cap, and it never trims a turn.

### Edits after sending <!-- id: ddecr_prompting.30 -->

General rules are in prompting-cache.md (ddecr_prompting.19). For history:

- A row edit or delete (regenerate, swipe) rebuilds only entries whose built older history covers that row. Otherwise it only drops the response id, since newer rows are read fresh on every pull. The entry remembers the rows its prefix was built from and compares them with the chat's on every pull, so an edit rebuilds too when its notification was late or a pull already under way had used it up.
- A delete that takes the end of the chat away also rebuilds when lore or a recall quote joined for one of the removed messages: that text stood for a story that no longer happened. Without such an append it costs no rebuild.
- A new summary dirties only entries that placed that row as summary or compressed text (`derivedRowIDs`); new compressed text only those that placed its compressed text (`compressedRowIDs`). Text that arrives late waits for the next rebuild instead of costing a sent prefix.
- A connection holds its own context split, copied from the profile when it is made; its cache settings lie over the profile's `scroll.connection.cache` key by key. The lore cap and recall size belong to the chat (creation defaults (ddecr_storage.10)). They are not part of the provider identity.

### Token counts <!-- id: ddecr_prompting.31 -->

Connection tokenizer -> encoding inferred from the model name -> default BPE -> rune count. BPE is exact for supported encodings; rune counts are a careful stand-in. Counts belong to one connection. The summary head is not counted again for each row it takes in: a count can be divided at a line break between two ordinary characters (`tokenizer.SplitsAtLineBreak`) and comes out the same.

### Ownership <!-- id: ddecr_prompting.32 -->

| Concern | Owner | Rule |
|---|---|---|
| Room, rebuild or append, trimming | scroll | reads rows, never writes them |
| Cache entries, prefix hash, keys, response chains | scroll | prompting-cache.md (ddecr_prompting.16) |
| Token counts | tokenizer | one counter per connection |
| `compressed_text` | `compress` | companion.md (ddecr_companion.7) |

### Invariants <!-- id: ddecr_prompting.33 -->

- The order of the budget is fixed. Instructions are never cut silently, and going over `MCW` is always an explicit error.
- Same state and inputs -> same payload, prefix hash, and decision.
- The prefix hash covers static and scroll blocks plus the request-rule revision, and nothing of the tail.

### Failure modes <!-- id: ddecr_prompting.34 -->

- Rebuilding every turn -> the tight state above; the hint names the cause.
- Cache miss or response id mismatch -> a new provider request; nothing is reused across a changed prefix.

### Future hooks <!-- id: ddecr_prompting.35 -->

- Vectors join recall and score lore by meaning ([retrieval](../../docs/plans/retrieval.md)).

## Example messages <!-- id: ddecr_prompting.36 -->

**Purpose.** The `example` of a universe and of a party member shows how the narration reads or how the member speaks. It sets the style until there are replies to follow; after that the story itself carries it, so by default it may leave the prompt. `scroll.examples.mode` belongs to the chat, for the universe and its members together.

Elsewhere: room, rebuild or append in prompting-scroll.md (ddecr_prompting.23), block order in prompting-blocks.md (ddecr_prompting.6), the cache shared by all calls in prompting-cache.md (ddecr_prompting.16).

### Modes <!-- id: ddecr_prompting.37 -->

| Mode | Rule |
|---|---|
| `once` (shipped) | The example stands before the first reply it is for and leaves with the turns around it |
| `always` | As `once`, and a rebuild that no longer sends that place whole puts it before the first turn sent whole: one copy is always there |
| `periodic` | As `once`, and it comes again before the newest message after `scroll.examples.turns` turns. 0 (shipped) is automatic: after one context size of story |

What each mode sends (`[..]` is an example):

```
new chat, every mode   [world] greeting, user 1, reply 1, [Mira] Mira 1, user 2
long chat, once        older turns shortened, turn 31 .. turn 40, user 41
long chat, always      older turns shortened, [world] [Mira] turn 31 .. turn 40, user 41
long chat, periodic    older turns shortened, turn 31 .. turn 40, [world] user 41
```

### Rules <!-- id: ddecr_prompting.38 -->

- **First place:** the universe's stands at the very start of the chat, before the greeting; a greeting is not yet a reply of the AI. A member's stands directly before its own first reply. While that reply is being written, the example comes right after the message it answers.
- **Coming back:** a speaker silent for one whole context size of story has nothing of its own left in the prompt, so its example is sent again before it speaks. With `always` the copy never left.
- **Why one context size:** turns sent whole fill about half of the context. The first half of the distance pushes the example out and the second is written without it, so the text can drift before it is reminded, and two copies never stand together. It scales with the chat, so no number of turns is assumed. A shorter `turns` can meet a copy that is still there; the next rebuild keeps only the newest.
- **The place follows from the chat's rows and settings**, and for `always` from the last rebuild. Nothing is stored, so a swipe, a regeneration, a preview, and the first prompt after a restart put it in the same place. A repeat is an append and never forces a rebuild; a change of the example text, mode, or turns rebuilds (`settings`).
- **One prompt for all calls:** calls that share the story's prefix show the same examples, those of other members included, so the provider cache holds. A call with a prompt of its own (`party-short`, `universe-short`) has only those of the speakers it writes for. Image prompts have none.
- **Marked as style:** one system block (`card-example`) opens with a line that says it is a style example, not part of the story, and whose it is, and ends with a closing line. So one that joins late is not read as an event.
- **Budget:** counted with the instructions; a rebuild takes the room out of history. An example is never shortened or compressed; stored extension state gives way to it.
- The profile text `prompting.party.example` (ships empty) is an instruction at the end of every party call and has no part in this.

## Lore: entries, triggers, budgets, placement <!-- id: ddecr_prompting.39 -->

**Purpose.** Inject relevant insertion entries into a prompt by trigger evaluation, placement, and budgets, without breaking on imperfect stored data. One insertion spec serves lorebook entries, character sheet blocks, and author/starred entries; evaluation is deterministic per pull and surface-aware from the start.

Elsewhere: the lorebook of a chat, starred entries and changes to shared entries in chat-lorebook.md (ddecr_prompting.49); the lore budget, selection and living appends in lore-budgets.md (ddecr_prompting.47).

refs: server/internal/lore/, server/internal/vectors/

### Insertion foundation <!-- id: ddecr_prompting.40 -->

- One insertion spec shared by lorebook entries, character sheet blocks, and author/starred entries: description, keywords/triggers, priority/order, surfaces/scope, transient/budget, recursion; per-variant defaults with hidden advanced overrides. Instruction sets are structural instructions, never insertion entries (prompting-blocks.md (ddecr_prompting.6)).
- Lore entries live in books owned by a home: `G1` chat, `G2` universe, `G4` user, `G5` character sheet (`G3` reserved). Chat resolution order: G1 the chat's own lorebook -> G2 active card embedded lore -> G4 user books, then G5 character sheet entries.
- Profile lore resolution (`space/prompt_resolve.go`): G2 comes from active card `data.lorebook` ordered position then key with sequential card ids and `Self` = card display name; G4 comes from the user books attached to the chat (`lorebook.refs` creation snapshot, in attachment order, sequential ordinal view ids) with literal `{{self}}`; missing attached books are skipped and malformed stored entries are skipped.
- Entry fields: description, keywords, trigger methods/scope, turn type (user|universe|any), probability, probability gate, sticky, cooldown, cadence, match depth/token window, recursion settings, transient flag, ignore-budget flag, priority, enabled, surfaces, relevance, and `note`: the creator's notes, for people and never in a prompt.
- Field defaults: `description` required; `priority=1000`, `match_turns=4`, `match_token_window=2000`, `turn_type=any` (the AI's messages count too), `transient=false`, `ignore_budget=false`, `probability_gate=false`, `word_order=any_order`, `relevance=false`, `sticky=0`, `cooldown=0`; probability `0..100`; invalid values rejected at write.
- Trigger `scope` selects where to scan/look (chat rows, active instructions, rendered party, joined lore), limited to the last `match_turns` messages, or further back until `match_token_window` tokens are read; `surfaces` selects which prompt surfaces the entry may be placed in: none named is all of them, and `self` alone, for an entry of a character or about one, is only the requests that write that character's own reply. They are independent; per-surface evaluation and budgets never share pending state.
- An entry of an attached book that repeats an entry of the card's lorebook (same key and content) is left out, so a copy of that lorebook is not sent twice. A character that came with the universe has lore only through its library sheet, once per sheet.
- `toggles.lorebook` leaves out the chat's own (`chat`) and the G2 lorebook (`universe`) when the chat switched them off, `toggles.lore_entries` single G2, G4 and G5 entries (chat.md (ddecr_chat.1)). G5 covers every attached party member, muted or not (party.md (ddecr_party.1)).
- Malformed stored entries are skipped, never break prompt assembly. Universe/character-authored text expands `{{self}}`; chat/user books leave it literal.

#### Variant defaults

| Variant | Defaults | Notes |
|---|---|---|
| Character `description` | enabled, every turn, chat + active party | G5 block synthesized into the same lore pipeline; its entry also carries `appearance` and `personality` |
| Character lorebook (`entries`) | those of any lorebook entry | G5; same list and form as the lorebook of a universe |
| Character `appearance`/`personality` | part of the `description` entry (`CharacterSheet.LoreText`), under its triggers, switch and edits, also when the description itself is empty | Sent again when the AI writes the character (party call, universe reaction to it), and `appearance` in picture prompts, also while the description is off. The repeat is on purpose: close to the end it reinforces who the character is, in short and long contexts alike, always with the current text. The longer description is never repeated (decision (ddecr_principles.1)). `CharacterSheet.ScopedTexts` holds the scopes, without a user setting |
| Character `example` | before the member's first reply | Never lore; how long it stays is `scroll.examples.mode` (prompting-examples.md (ddecr_prompting.36)). Profile `prompting.party.example` is a separate text for every party call |
| Starred entries | entries of any lorebook the chat uses (no fixed cap; no second content store) | Add note makes a transient, ignore-budget, every-turn G1 entry placed in the tail, with the next free priority from 2000 up in steps of 100 (edits never affect the prefix cache); it becomes normal lore by changing those settings; a star whose entry is gone resolves `missing` (remove-only) |

refs: server/internal/space/prompt_resolve.go

### Trigger evaluation <!-- id: ddecr_prompting.41 -->

- `enabled:false` never evaluates (absolute).
- Methods combine with OR, evaluated in order: cadence -> keyword -> probability; first satisfied wins. Relevance comes after all of them (below). Entries with neither keywords nor relevance never read the chat.
- **Keywords** are a list, and any one item is enough. An item found as written (any case) always matches. `word_order` says how else an item of several words may: `any_order` (default) needs all its words anywhere in the searched text, `in_order` needs them in that order with others allowed between, `phrase` nothing else, and `any_word` makes every word a keyword of its own, for names such as "Mira Voss". The first two leave out stop words such as "the"; `any_word` counts them. `fuzzy` accepts close spellings of each word (of 5 letters or more) and never changes the order. A recursion pass takes only the phrase, because it reads all entries that joined at once and loose words are found in that much text by accident.
- **Cadence 1 is the only "always".** The user's words: "Always injected already has a method, cadence 1 aka every turn", and "if all triggers are missing, it is effectively disabled". An entry with no method on never joins; the editor says so in one quiet line and still saves it. A new entry has `on_turn_count: 1`. One written without `on_turn_count` and without any other method (a card file, an import, an older database) gets 1 when it is read, so it goes on as before; an explicit 0 stays off.
- Cadence fires on the configured interval using the zero-based main-response index (greeting = 0).
- Probability rolls at most once per pull, never during recursion, and a pull that turns from an append into a rebuild keeps its rolls; a hit makes the entry transient. Transient entries always stay transient and roll probability first (a failed roll falls through to keywords).
- `probability_gate: true` (needs `probability`) turns probability into a filter: the entry rolls once at the start of the pull, a failed roll keeps it out of the whole pull, and a passed roll leaves cadence/keywords (recursion included) to decide. With no other method the gate alone decides: a passed roll is what brings the entry in.
- **Stay and cooldown** are for entries that come and go: `transient` ones and those with a chance above 0. `sticky: N` keeps an entry for the N turns after the one it fired on, triggered or not; triggering meanwhile does not extend it. `cooldown: N` is a blocker: for the N turns after that, nothing fires the entry. Then only text written after those turns can; what it fired on and what was written meanwhile is used up, also inside `match_turns`. No chance is rolled on either kind of turn. Text that does not belong to a turn (instructions, the rendered party) is never used up.
- On ordinary lore both are kept in the spec and ignored: it stays in the prompt once sent, so there is nothing to keep or to hold back, and a cooldown could only drop it at a rebuild. No cooldown exists for ordinary lore, and setting one never makes an entry transient: both would surprise.
- A turn is one universe main response, the greeting included; its reactions to the party belong to that turn. In a free-form party, where it writes no main responses, every turn of the world counts. Firing counts from the turn it happened on, so a regenerate starts from the same state; chances are rolled again then. Only the last prompt made for a reply counts: an entry the first try had and the regenerate missed has not fired. Speakers of one turn share this state, and one that missed the entry leaves what another had. An entry dropped by the budget has not fired, and previews never count. An entry in cooldown has not triggered, so `ignore_budget` does not force it in.
- Gated entries, and entries with a chance that stay or cool down, are always transient, whatever `transient` says, so none can change the cached prefix. The editor says so.
- This state is transient: the scroll engine keeps the turns an entry fired on per entry, chat, and surface in memory. Each belongs to the main response of its turn: deleting or moving other turns changes nothing about how many remaining turns it stays or rests, and it is forgotten with that response. It survives rebuilds and connection changes, and starts empty in a branch or copied chat and after a restart. It follows the stored entry, so adding or moving other entries keeps it.
- Recursion: keyword-only passes scan text activated by prior passes; `recursion_only` entries read only that text, whatever their scan scope says (a keyword in the chat is not another entry), require keywords, and cannot combine probability/cadence; later passes never re-test chosen entries; max recursion is bounded by config.
- Scan scope is explicit: chat rows plus the message being sent (`MainText`, scanned as the newest user turn on rebuild and append, so a send and a later regenerate trigger the same lore; never added to history) (bounded by match turns and token window, filtered by turn type/role), active instructions, rendered party, joined lore. Joined lore (`lorebooks`, "Other lore entries" in the editor) is the text of the entries that joined earlier in the same pull, so it is read by recursion passes only; an entry that is off or stayed out, and the entry's own text, never count.

#### Matching by meaning

For entries with relevance on, a model can add a second ranking. It is off until the administrator allows it (app `vectors.allowed`).

- The model is the profile's embedding connection (`vectors.connection_id`), else the companion's (app `vectors.model`: `small-english` or `small-multilingual`).
- The last two messages the entry scans and the entry's passages (name, then text) are compared by cosine. An entry qualifies when its closest pair reaches the model's threshold and is at least 0.8 of the closest entry's: the connection's `min_similarity` (default 0.4), or the companion model's fixed one.
- BM25 and meaning are joined by reciprocal rank, `1/(60+rank)` summed over both; an entry either ranking has can join.
- Vectors are made before the engine locks a pull and kept per model in `<data>/vectors`, keyed by a hash of the text. Up to 16 new passages are embedded in the pull; more are embedded in the background and count from a later pull.
- A model that fails or takes more than 4 seconds is left alone for 30 seconds, and matching goes on with keywords and BM25. `GET /profile/vectors` says whether it works and what is missing.

The companion thresholds were measured with the real models on 11 short and long English entries, 18 messages that name their subject in other words, and 12 messages about nothing in the lore:

| Model | Threshold | Right entry found | Entries brought by an unrelated message, on average |
|---|---|---|---|
| `small-english` | 0.22 | 15 of 18 | 0.33 |
| `small-multilingual` | 0.80 | 9 of 18 | 0.08 |

For English lore the English model is clearly better. The set is small and made for the test, not taken from real chats; the connection default of 0.4 is not measured.

### Placement and rendering <!-- id: ddecr_prompting.42 -->

- An entry renders as its tag line (`[G1,R4]`) then its text, so an update can name the entry it replaces. Character entries carry no tag line: the `Character / Name:` heading identifies them, and their tag is a storage id.
- Static/baked entries render once at rebuild (grouped references section, order group -> priority -> read order, so entry 10 follows entry 9; the transient block orders priority -> group -> read order; the order of the stars settles equal priorities of starred entries); living entries append or update on later turns, each placed after the last history turn at the pull that triggered it and kept there until the next rebuild (if that turn is deleted, the append moves to the end of the history once); transient entries render in the transient section every pull (order priority -> tag) and re-evaluate/reroll on regeneration.
- Tags (`[G#,R#]`) identify entries; baked/appended entries never repeat in transient. Rendering and trigger matching both use the description.
- **Compression:** lore is instructions and reference text, so nothing compresses it on its own and an entry holds one text. To shorten an entry, `POST /compression/preview` returns the server engine's compression of a text and stores nothing; the editor shows it for correction and saves it through the ordinary entry update. There is no version history to restore the longer text from.
- Surfaces: each entry declares which prompt surfaces it participates in; evaluation and budget state are per surface.

### Ownership <!-- id: ddecr_prompting.43 -->

| Concern | Owner | Rule |
|---|---|---|
| Entry storage, homes, resolution | lorebook manager + character/chat managers | books/entries and the lorebook of each chat; sheet/starred rows resolved through one lore pipeline |
| Trigger evaluation, selection, placement, budgets | prompting | read-only per pull |
| Token accounting | scroll | ceiling derived from scroll budget |
| Import/export/copy | lorebook manager + library | bundle/shared formats; chat-to-user copy |

### Invariants <!-- id: ddecr_prompting.44 -->

- One insertion spec and per-variant defaults; the description and lorebook of a character and starred entries never fork insertion logic.
- Explicit `enabled:false` never fires; OR semantics never become AND; only cadence 1 is always, and an entry with every method off stays out.
- Probability (trigger or gate) rolls at most once per pull and never in recursion; transient rerolls per pull.
- An entry stands in one place at a time (baked, appended or transient), by stored identity; trigger matching uses original text; rendering uses effective text.
- Malformed entries skipped; lore never writes chat rows. Baked deletes, book replacement, and MCW-forcing append/transient/lorebook overage force a rebuild.
- Rebuild and append run the same evaluation over the same text, recursion included, and agree.

### Failure modes <!-- id: ddecr_prompting.45 -->

- Over budget within MCW -> deferred living append or skip; MCW overage -> rebuild; ignore-budget still bounded by MCW.
- Corpus mismatch -> one corpus both paths; empty corpus is legal.
- Stale baked text after edit -> update event appends or rebuilds per rule.
- Invalid recursion config -> rejected at validation or skipped at runtime.

### Future hooks <!-- id: ddecr_prompting.46 -->

- **Retrieval** ([plan](../../docs/plans/retrieval.md)): corpus source, top-N/threshold score semantics, vector index owner, websearch tool seam; display rules never change lore evaluation.

## Lore budgets and selection <!-- id: ddecr_prompting.47 -->

**Purpose.** How much lore goes into a prompt, which entries win when there is not enough room, and what happens to lore that triggers between two builds. Which entries trigger and where they stand: prompting-lore.md (ddecr_prompting.39); the budgets of the whole prompt: prompting-scroll.md (ddecr_prompting.23).

### Budgets and selection <!-- id: ddecr_prompting.48 -->

- **Lore ceiling (soft pool):** `LORE_BUDGET = min(lore_tokens, lore_percent * MCW / 100)`; a `0` side is ignored, both `0` = uncapped. The default is 15% of MCW, on purpose not of what the instructions leave free (decision (ddecr_principles.1)). It is a trimming allocation, never subtracted directly from MCW.
- **Actual usage:** `LB` = actual tokens (macros and `{{= }}` filled in) of regular entries after trimming plus every `ignore_budget` entry. Scroll uses actual `LB` for `AT = MCW - INSTRUCT - CT - MRT - LB`; underuse is not charged.
- `ignore_budget` ("force into context") entries are hard inserts in baked, transient, and append selection (never trimmed); they are exempt from `LORE_BUDGET`, the append cap, and lore trimming, may push usage over the lore ceiling, and count in actual `LB`; they are never silently dropped and remain bounded by MCW (tight-context/rebuild/hard-error regimes).
- **Choice, then order:** `ignore_budget` entries that trigger always go in, on top of `LORE_BUDGET`. Regular entries then fill the budget by priority (lower number first, then read order; entries found by relevance after all others, by rank), across all books and with always-on and triggered entries competing equally; an entry that does not fit is skipped and a smaller one after it may still go in. Checking for space stops when the budget is used up. Triggers are still evaluated for every entry, because an entry that ends up without space can trigger others and because probability rolls once per pull. The chosen entries are placed in the order of their block (ddecr_prompting.42). No part of the budget is held back for lore that triggers later: when the build filled it, such lore waits, and the next rebuild chooses by priority again among the lore that triggers then.
- **Passed over at a build:** a regular entry the build had no room for waits for the next build, so the append room stays free for lore that newly triggers. An entry that is new, edited or switched on since the build may still append (starring one is no edit), and so may one that stopped triggering and triggers again.
- **Forced lore mid-chat:** an `ignore_budget` entry that triggers between builds always joins that same message. The append cap does not apply to it and it takes none of the append room of regular lore. When the free room in the context is too small, the prompt is rebuilt once with the entry in it; while it keeps triggering it stays there without further rebuilds.
- **Regular soft split:** baked soft share = `LORE_BUDGET * (100 - lore_transient_percent) / 100`; baked fills up to its share first; transient then takes what remains (`LORE_BUDGET - baked - appends`, may exceed its soft share); any leftover goes back to baked. Soft split is trim order, not hard per-placement caps.
- **Shared pool (trim mode):** regular baked + regular transient + living appends <= `LORE_BUDGET`; each side caps against what the others already hold, transient yields to appends when tight.
- **Living appends:** separate always-finite append budget; default cap is 15% of `LORE_BUDGET` (2.25% of MCW at the default 15% ceiling); with an uncapped ceiling the append percent applies to MCW. Append cap = `min(configured append sides, LORE_BUDGET - regular baked - regular appends)`: transient lore is chosen after the appends and takes what they leave; `ignore_budget` entries are excluded from cap accounting and always included. Triggered lore between rebuilds heads to appends, not history capacity; normal operation leaves enough append reserve for several turns of living appends between rebuilds (tight-context regime warns and rebuilds each turn per prompting-scroll.md (ddecr_prompting.23)).
- **Sent once:** an entry whose text is in the baked block or was appended is not sent again, whatever triggers it, until the next build. Entries are matched by their stored identity, not by their text: two separate entries with the same text are both sent. Only a changed text adds something: one `(Updated)` copy with the next message, however many edits came before it. Copies already sent stay where they are, because taking one out changes everything after it and loses the cache from there; a later edit, or going back to an older text, adds a copy marked `(Updated 2, replaces all earlier versions)` and so on. Only a copy that no turn has followed yet (an edit before a swipe) is replaced. A build keeps only the newest text. Changing settings such as priority or keywords adds nothing.
- Over-cap appends within MCW are deferred per pull (skipped that turn, may trigger later); `(Updated)` entries always append so edits are immediately visible. An append that would push the prompt over MCW triggers a rebuild instead of overage.
- Transient references are lore (`LB`), re-rendered every pull bounded by remaining global lore budget; transient growth and deferred appends shrink history at the next compose/rebuild. Transient or lorebook entries that cannot be trimmed and would force MCW overage trigger a rebuild; never silently exceed MCW.
- `allow_lore_overage` keeps regular entries above the allocation: excess is actual `LB` and shrinks `AT`; it relaxes the lore pool, never MCW, and with overage only configured append sides limit appends.
- MCW trim order: non-`ignore_budget` regular lore trimmed first, then recent rounds down to half of `recent_rounds` (rounded down); if mandatory content (instructions + `CT` + `ignore_budget` lore + that half of the recent rounds) still exceeds MCW, hard error naming the components. `AT = 0` is a warning, not an error.
- Deleting baked entries or replacing a book forces rebuild; a baked edit to transient or surface-excluded text forces rebuild; ordinary lore edits append/update without a full rebuild.

## The lorebook of a chat, and what it takes from others <!-- id: ddecr_prompting.49 -->

**Purpose.** What lore a chat has of its own, what it takes from the universe and the library, and what a change made in a chat does. Triggers and placement: prompting-lore.md (ddecr_prompting.39).

refs: server/internal/lorebook/

### Rules <!-- id: ddecr_prompting.50 -->

The user's words: "Chat existing as it's own lorebook make it easier to add/change entries with purposeful temporary scope. Notes exist on top of this as a simple system using starred entries." "Universe lore locked means they can't adjust it to the chat if they wanted to when user choice should always be king." "Starring itself is just a quick access." On the name: the panel is 'Starred', and the button stays 'Add note' "since it is just a lore entry with defaults that make sense for a note system."

- **Every chat has exactly one lorebook of its own**, from its creation on, also while it is empty. What is added in a chat goes there.
- **Starred is a view, not a system.** It lists the lorebook entries with a star. The star is quick access and nothing else: it copies nothing and changes no setting, and an entry stays where it is when its star goes. "Add note" makes an entry of the chat's lorebook that is transient, ignores the budget and joins every turn (cadence 1), and stars it. All its settings can be changed like those of any entry, so it can join by a chance or a keyword.
- **A normal entry is not meant for constant edits,** since each edit adds another updated copy to the prompt. The interface says so the first time a profile stars one, offers to switch it to transient, and never says it again.
- **Notes keep the order they were made in.** Each new one takes the next priority from 2000 up in steps of 100 (lower goes first), so notes stand after other lore and there is room between two of them. Dragging one gives it a priority in the gap; the list always shows the order of the prompt.
- **The lorebooks of the universe and of the characters, and attached library lorebooks, are referenced, not copied.** The chat lays its own changes over them (`lorebook.changes`, by `card:<entry id>`, `book:<entry id>` or `character:<character id>:<entry id>`), by four rules:
  1. A change is a patch: only the fields changed in the chat, laid over the entry as its lorebook has it now. The rest follows the lorebook.
  2. An entry removed in the chat stays removed, whatever happens to its lorebook: an edit, an update, a reset or a new import. Only the user brings it back.
  3. A change lives in the chat and never reaches the card or the library.
  4. The interface says which of the two is edited. The panels of a chat change only that chat; the Library and Settings change the definition for every chat. A panel links there and has no second editor for it.
- **A changed entry never disappears without a word.** The change keeps the entry as it was when it was changed (`base`):

| What happens to the source | Unchanged in the chat | Changed in the chat |
|---|---|---|
| An entry is edited, or the card or lorebook updated, reset or imported again | follows it | the changed fields stay, the others follow it |
| An entry is deleted | gone | stays as the chat last had it, marked as only in this chat, until the user resets it |
| An entry is renamed | follows it | stays with it, and a removed one stays removed: chats know an entry by its id, not its name |
| The whole card or lorebook | cannot be deleted while a chat uses it | the same |
| The chat stops using the lorebook | not sent | not sent; the change is kept for when it is attached again |

**Which entry is which** (`lore.SameEntries`): the id of a card's entry is its first name, stored as `id` once the entry is renamed, so cards and files without ids need nothing. Library entries have generated ids, which an export carries. When a card or lorebook is saved or replaced, an entry keeps the id of the stored one with the same `id`, else the same name, else, when the text is there once on both sides, the same text. A new entry never takes the id of one the lorebook has or just lost. One case remains: a file without ids whose entry has both a new name and a new text is a new entry; a changed old one then stays as only in this chat.

### Notes about a party member <!-- id: ddecr_prompting.51 -->

The user's words: "make sure they exist on the chat level and not attached to the card when new notes are created ... Technically a chat level but with party association." "Any removed party members should disable all associated notes."

- A note about a member is an ordinary entry of the chat's lorebook with `character_id`, starred like any note. The character in the library never gets it: another chat with the same character has no such note, an export of the character has none, and a copy, branch or archive of the chat takes the note and its link along.
- A character has no `notes` field of its own. What it always has to remember is an entry of its lorebook, which a chat can change like one of its universe.
- **When the member leaves**, the notes about it and its own entries stay in the chat but no longer go to the AI, from the next prompt on, also where their text was already part of the sent history. The interface marks them "Not in the party". Each keeps its own switch, so when the member is back, the ones that were on work again and the ones that were off stay off. A muted member is still in the party.
- **Who gets it:** everyone, unless the entry says "Only this character's own replies" (surface `self`), for a secret. Such an entry is in the request that writes this member's reply and in no other: not the narrator's, another member's, a shared one for several members, a draft, a rewording or a picture. When members are written together in one request, nobody has it. Lists mark it "Own replies only".

## Cache keepalive <!-- id: ddecr_prompting.52 -->

**Purpose.** Spend provider cache warm-up calls only when the user is actually active on that chat now, the reference data says a warm-up can work, cache pricing says it is cheaper than a miss, and the connection billing mode is pay-as-you-go. Otherwise nothing happens: the next real turn uses whatever cache survives, or the scroll entry is marked cold so the next pull rebuilds it normally.

refs: server/internal/cachekeep/

### Core concepts <!-- id: ddecr_prompting.53 -->

- **Reference profile catalog** (`configs/cache.jsonc`, scope `reference`): ordered provider cache behavior profiles (mechanism, idle bands, capabilities, economics) plus the fallback profile. Data only; provider names never appear in Go.
- **Explicit breakpoints:** when the connection sends `cache_control` markers (see prompting-cache.md (ddecr_prompting.16)), the keeper sets the descriptor `breakpoint_ttl` and the catalog profile for that TTL matches first (`match.breakpoint_ttls`). Its bands refresh shortly before the TTL ends and compact after it.
- **Policy engine** (`cachekeep`): strict catalog parse/validate, profile resolve precedence (connection override -> profile fallback override -> first match -> catalog fallback), and the economics gate (discount, write multiplier, cost ratios). Pure and deterministic; unknown pricing or capabilities fail closed. The same prices decide whether an image prompt reuses the reply's prefix (images-media.md (ddecr_media.1)).
- **Connection policy fields** (`scroll.connection.cache`): `billing_mode` (`payg`|`subscription`), `keepalive` (`auto`|`off`), `override` (reference profile id plus partial bands/capabilities/pricing/economics). The scroll layer carries them unchanged; `cachekeep` interprets them.
- **Presence** (per space, in memory): one record per window per chat, expired lazily. Any visible, recently interacting window qualifies the chat; there is no leader election and no durable state.
- **Actions** (`none`|`probe`|`refresh`|`compact`): `probe` sends the static prefix alone to see whether it is still cached, `refresh` re-warms the exact full prefix, `compact` marks the scroll entry cold so the next pull rebuilds it. No provider call, no compressor call.
- **Lifecycle** (`scroll`): `WarmSnapshot` reports the entry state and the prefix the next pull would emit; `TouchCacheWarm` refreshes only the cache activity/death clocks; `MarkCacheCold` clears the response chain and marks the entry for the next pull's normal rebuild.

refs: server/defaults/configs/cache.jsonc

### Ownership <!-- id: ddecr_prompting.54 -->

| Concern | Owner | Rule |
|---|---|---|
| Provider cache behavior data | defaults catalog `cache` | data only; served, never seeded into profile units |
| Policy, economics, presence | `cachekeep` | pure; no provider, no DB, no chat state |
| Entry state and prefix boundary | `scroll` | sole owner of prompt order, prefix hash, entry lifecycle |
| Warm call execution | `generation` auxiliary lane | shares the job admission limits; no action/job/row/event/live action |
| Per-call output cap and usage | `provider` | per-call override wins over stored options; no retries |
| Presence reports and dispatch | `space` keeper | one coordinator and one keeper per space; stopped first on space close |

### Flow <!-- id: ddecr_prompting.55 -->

1. A window reports `POST /chats/{id}/cache/intent` (visible + interaction kind); the route records presence and never writes a row.
2. An accepted intent with an active peer starts one coalesced evaluation for the chat.
3. The keeper resolves the scene connection and the scroll entry's warm snapshot, resolves the reference policy (profile match + modelinfo pricing + connection policy fields), and asks the policy engine for one action.
4. `probe`/`refresh` run one non-stream auxiliary provider call (`max_tokens=1`, prompt cache key from the snapshot, no previous response id); `compact` marks the entry cold; `none` does nothing. The call carries the same breakpoints and block roles as the real request. With breakpoints active, a prefix that does not end in a user message gets a one-character user message after the last marker, because Claude models need one; it is outside the cached prefix.
5. The result decides the lifecycle:
   - A probe that finds every whole block of its text (`block_tokens`; half of the text where the step is unknown) touches the warm clocks.
   - A probe that finds nothing marks the entry cold, but only if the same text was sent on its own before: some caches never find a start that was not. The first probe of a start puts it there.
   - Anything between, and an answer without a cached count, is unknown and changes nothing.
   - A refresh leaves the prefix cached whatever it found, so it touches the warm clocks; one that found nothing starts the miss cooldown.
   - An error never retries. One pause is probed once per start.

### Invariants <!-- id: ddecr_prompting.56 -->

- Warm calls happen only on accepted active intent events; no timer or background sweep calls a provider.
- A subscription billing mode never spends on a warm call: warm bands resolve to `compact`.
- Cached input that costs no less than normal input is never paid for, whatever the caps allow.
- `keepalive: off` never spends and never compacts.
- Unknown pricing, unknown capabilities, or a missing cache-usage signal fail closed: no warm call, no guess.
- Warm calls and chat calls use one breakpoint decision (`provider.cacheControlFor`), so a refresh addresses the cache entry the next turn reads.
- A warm call creates no action, job, row, event, or live action, and its response id is never recorded into scroll.
- Compaction is only the normal scroll rebuild trigger; the compression subsystem stays independent.

### Failure modes <!-- id: ddecr_prompting.57 -->

- No active peer, hidden window, composer focus without interaction, or expired presence -> zero provider calls and zero compaction.
- Provider error -> no retry, short cooldown, sanitized diagnostics only.
- Cache usage reported without a cache-read field -> unknown, never gone: no lifecycle change.
- Connection or profile change -> the resolved policy changes with it; the reference catalog is data, so corrections need no code change.

### Updating the reference <!-- id: ddecr_prompting.58 -->

`defaults/configs/cache.jsonc` is the only place for cache values of providers. Look into it now and then: when a common model family changes, or a provider announces new cache prices.

1. Read the source named above the row and compare lifetime, minimum length, and write price. Prices of reading and writing come from the loaded model details; `write_multiplier` only fills in a write price they lack.
2. Change the values (the table below) and the "checked" date in the comment. A new row goes before `generic-memory`; the first match wins.
3. Raise the file's `version`, adapt `TestShippedCacheCatalogDecisions`, and run `go test ./internal/defaults ./internal/cachekeep`.

| Value | Meaning |
|---|---|
| `match` | endpoint, model, pinned upstream, or the breakpoint lifetime the connection sends |
| `bands` | seconds since the last use: `none` while the prompt counts as kept, `probe` while it may be, `refresh` where a renewal is worth its price, an open-ended `compact` from when it is gone |
| `capabilities.probe` | whether a `probe` band may ask; on only for measured models |
| `block_tokens` | step in which the model caches, where it is the same on every host seen |
| `min_cache_tokens` | shorter prompts are never cached: no refresh, and no picture prompt built on one |
| `write_multiplier` | price of a cache write relative to input |

- **Which models get a row:** those roleplay users commonly have (OpenRouter and NanoGPT first, then DeepSeek, Anthropic, xAI, OpenAI directly) whose provider documents something other than the fallback. Good enough is the aim, not completeness.
- **Fallback:** under 4 minutes a prompt counts as kept (the owner's number); up to 8 minutes it may be, and a prompt still appends; after that it is built anew. Appending in between costs no more than a rebuild if the cache turns out to be gone, apart from the longer history.
- **Routers:** how a prompt is cached follows mostly from the model, so a row stands for a model whatever serves it. The host behind a router decides how long it stays, and can change between calls; that is what the probe asks. A pinned provider (`allow`) makes both steadier, and a row can match it (`match.routing_providers`).
- **Models on the user's own machine or network** have no row and no policy: they keep a prompt until another one replaces it. A connection's own `override` still applies, and a model with a known price at such an address counts as a proxy to a provider.

#### Where a probe tells the truth

The provider is asked with the static prefix and one token of output. Measured through NanoGPT on 2026-12-27 with prompts of 8,500 tokens and a start of 4,000, sent once on its own beforehand; after the pause the start, then the full prompt. A full prompt that found only what the probe had just stored counts as gone.

| Model | 5.5 min | 10 min | 20 min | 40 min | Probe |
|---|---|---|---|---|---|
| `deepseek-v4.1-flash` | kept, kept | kept, kept | kept | gone, **probe said kept** | on, 4 to 30 min |
| `glm-5.3-flash` | kept, kept | gone, gone | gone | gone | on, 4 to 10 min |
| `kimi-k3.2-flash` | gone, gone | gone, gone | gone | gone | on, 4 to 8 min |
| `mimo-v2.6-flash` | kept, kept | kept, kept | gone | gone | off: a refresh at 10 to 15 min keeps it |
| `deepseek-v4-flash` | start kept | start kept | start kept | start gone | on with V4.1; the rest was never found, see below |
| `qwen3.8-flash` | all but the last blocks | same | same | same | off: a start loses its last blocks too, and the model thinks for thousands of tokens |

- The probe was right in 23 of 24 cases for the first four models.
- **A start must have been sent before.** Kimi, MiMo at Xiaomi, and V4.1 at most hosts find any start, in whole blocks. GLM and V4 Flash found only starts that had been sent on their own; [DeepSeek](https://api-docs.deepseek.com/guides/kv_cache) documents that it stores whole units at the end of a request. An earlier measurement without that step called kept prompts gone.
- **What it is worth:** little. The text of a probe is cached afterwards, so the next reply reads it at the cached price; the answer decides between adding to a prompt and building a shorter one. With Kimi K3.2 Flash and a start of 4,000 tokens a probe costs $0.0013 when the prompt is gone.
- **Not for thinking models that ignore `max_tokens: 1`:** Grok 4.3 wrote 500 to 4,000 tokens, Qwen 3.8 Flash up to 103,000. The models with a probe or a refresh wrote 1 to 4 tokens in every call, also where a high effort was tried (GLM, Kimi, V4.1, MiMo).
- **Grok 4.3** through NanoGPT cached nothing in 8 calls, with or without a cache key, and nearly everything from the second call on with the provider pinned to `xai` and a key. [xAI](https://docs.x.ai/developers/advanced-api-usage/prompt-caching/maximizing-cache-hits) caches per server and uses the key to find it; the app sends one.
- **Other models common in roleplay**, one short round with a changing ending: GLM 5.3 was kept 5.5 minutes and gone after 10, like 5.3 Flash. Gemma 4 31B did the same, as the fallback assumes. Kimi K3 was kept 10 minutes, longer than K3.2 Flash, but first found something on the third turn. Gemini: see its row. All of them charge less for cached input on NanoGPT.

#### The reasoning setting is part of the prompt

A warm call changes nothing but the length of the answer. On several models another reasoning level misses the cache and stores a second copy, most likely because the level is written into the start of the prompt. Measured through NanoGPT on 2026-12-27, two requests with the chat's level, then the lowest one:

- **Misses:** GLM 5.3, Kimi K3.2, Qwen 3.8, and DeepSeek V4.1 from `max` to `none` (from the default to `none` it hits). **Hits:** MiMo V2.6 and Grok 4.3.
- Lowering the level would therefore help no model, and no row has a setting for it. Where it stops the thinking (Qwen, one token with `none`) it misses the cache; where it keeps the cache, the thinking goes on (Grok) or stopped at the limit anyway (MiMo).
- **A last message that asks for nothing** ("The story is paused for a technical check. Output only: 1") shortens the thinking: at most 58 tokens for Qwen in 6 calls and 220 for Grok in 3. Not used. With it, GLM 5.3 Flash at DeepInfra left the next reply nothing to read in 4 of 4 tries, without it 4,000 of 4,500 tokens; the one-character message of a probe did no such harm. Three to six calls do not rule out a long run either.
- Claude: Anthropic says to expect a changed thinking type, budget or effort to [drop the whole cache](https://platform.claude.com/docs/en/build-with-claude/thinking/reference/context-and-caching).
- The provider identity contains these settings too, so a chat with another level has its own cache entry.

#### Prompts that end differently each turn

A story prompt ends in state, transient lore and instructions that change every turn. Measured the same day over 5 to 6 turns of a growing chat with such an ending:

| Model | found from the second turn on |
|---|---|
| `deepseek-v4.1-flash`, `glm-5.3-flash` | everything up to the previous turn, in blocks |
| `deepseek-v4-pro` | from the third turn on |
| `deepseek-v4-flash` | **nothing**, at 8,000 and at 25,000 tokens, pinned or not |

Without the changing ending V4 Flash found everything up to the previous turn. Sending the unchanging part once on its own made the next three turns find it (6,912 of 7,545 to 8,556 tokens).

**Left as it is:** V4 Flash caches little with this order. The order serves the story, roleplay prompts are small enough that reuse saves little, and V4.1 Flash costs less per input token and caches normally, so it is the better choice of the two.

All calls, the scripts and the results of a second project are in `C:\_projects\chronicle\cache` on the owner's computer.

refs: server/defaults/configs/cache.jsonc

### Future hooks <!-- id: ddecr_prompting.59 -->

- **Storing the unchanging part** for V4 Flash with one extra call every few turns would cut the input price of a reply to about 40 % (three turns, the extra call included). Decided against; the user can reopen it.
- Paid refreshes for party members and reactions on separate connections. Their prompts already use the reference to decide when to build anew (prompting-cache.md (ddecr_prompting.16, "the-storys-prefix-in-other-calls")).
- Per-turn usage/cost accounting and observed hit-rate calibration of the seeded caps.
