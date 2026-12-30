# Scroll engine and cache identity

**Purpose.** Keep provider prompt/KV caches reusable across turns and LLM shapes (main reply, party members, universe reactions, image textgen) without mixing cache state between different payloads. One engine entry per payload shape; prefix reuse is shared only when the cached prefix text is identical, and response-id chains stay per entry and per party scope.

## Shapes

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

## Cache entry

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
- **Breakpoint settings:** `breakpoints` (`auto`|`on`|`off`) and `breakpoint_ttl` (`5m`|`1h`) in `scroll.connection.cache`. The TTL is its own setting, not derived from `ttl_secs`: that clock ships at one day and would silently select the 1h TTL and its doubled write price. Which models get markers is a provider decision; see [providers.md](providers.md).
- **Main key** = hash(main kind, text, ordered turn ids). It gates response-id reuse only and never feeds the prefix hash.
- **Response-id chain** = `(stored response id, prefix hash at creation, main key at creation)` per entry. Reused only when the entry's stored prefix hash equals its current prefix hash, the stored main key equals the current main key, and caching is enabled. A provider call stores its response id via `scroll.Engine.RecordResponse(key, responseID)` on the entry that produced it (`key` from `ResolveEntryKey`; empty response id records nothing): scene, party members, groups, universe reactions, and image textgen never overwrite each other. Entity image textgen and guided calls (not chat shapes) record nothing in chat entries. Cache hints are computed for `Pull` and diagnostic `Preview` payloads from the same prefix/main gates; only `Pull` records chains or passes hints to provider requests, and `Preview` never mutates entry state.

## Reuse, rebuild, invalidation

- A rebuild recomputes blocks, lore, and prefix hash for one entry; a rolling append keeps the static+scroll prefix and only adds to the volatile tail. Volatile post, party, or main differences never split the prefix or cache key.
- Lore surfaces, and in chats whose members do not reply also instruction scopes, can split the prefix per surface; post-only scope differences and volatile profile tails do not; scenario scope is removed (no per-scenario surface filter).
- Notify after commit: chat append is a no-op for open entries; extension state changes emit change kind `extension` (`scroll.ChangeExtension`) and are an explicit no-op -- the volatile tail re-renders from the live snapshot each pull, leaving the cached entry, prefix hash, and response chain intact; lorebook and card changes are judged at the next pull (below); compressed lore text publishes nothing and waits for the next rebuild; a settings change dirties every entry of the chat unless it touched only keys that keep the prompt (below); edited, deleted, moved, and restored rows (a failed regenerate) dirty only entries whose scroll section covers the row (others drop just the response id), and a row that lands inside the section is seen at the next pull; `summary`/`compression` writes dirty only entries that placed the row's derived text, and `party_flow` is a no-op, so the work that follows every reply keeps the prefix. Lore is compared, not notified: each entry keeps the text it last sent per lore entry (`Entry.Ref`, stable across reads, holding its tag number). A changed entry appends once as `(Updated)` with the text of that moment; a deleted or switched-off (or surface-excluded, transient) entry that was sent forces one rebuild; entries never sent cause nothing. Any rebuild keeps only the latest text. The static section and the request rules are compared on every pull too, so a card edit saved while a send was being prepared reaches the next one; a card change that leaves them alone rebuilds nothing.
- Space maps library manager notifications (`library.changed` kind/id, separate from `chat.changed`) to profile-wide changes (empty `ChatID`/`RefID`, rebuild all entries, never forget a chat): universe -> `card`, character -> `character`, promptbook -> `promptbook`, lorebook -> `lorebook`; `quick_reply` is ignored.
- Profile config `Patch`/regex PUT and seed ApplyMissing/Reimport/ResetProfile publish `profile` after commit; connection/API writes and secret account-label changes publish `connection` (connection id or empty for all). Profile edits invalidate every available entry as a rebuild; the live snapshot supplies new values.
- Switching identity (base URL, secret account, model, cache-affecting variant) selects a new cache entry and response chain; changing connection row id, sampling/limits, or connection scroll without an identity change keeps the entry and prompt cache key, and a pull rebuilds within it when the context size, the split, or the tokenizer is no longer the one it was built with.
- **Settings that keep the prompt** (`chat.SettingKey.KeepsPrompt`): keys no story, party, or reaction prompt reads, and keys that only pick a connection. They clear the response id and leave the entry, so another model and back finds the old prompt. These are the main, party, and reaction connections; image connection, automatic pictures, scene backgrounds, picture size, steps, and guidance; all speech keys; how much history loads on screen (`history.*`); `chat.internet_pictures`; the turn order keys `party.chat.*`; and what the chat changes or switches in lorebooks (`lorebook.changes`, `toggles.lore_entries`), since every pull compares the lore with what was sent. Every other key rebuilds, and so does a new key until it is marked: a stale prompt is worse than a lost cache. Saving, adding, or deleting a connection still dirties every entry.
- TTL expiry drops the response id and rebuilds; death TTL evicts the entry; a prefix change drops the response id; `PromptCacheKey=off` or `PreviousResponseID=off` disables hints and fails closed. `PreviousResponseID=auto` sends nothing: only a responses-style API accepts it and every provider protocol is completions-style; `on` forces it for an endpoint that supports it.
- **Warm/cold seam (cache keepalive):** `scroll.Engine.WarmSnapshot(ctx, source, req)` reports one entry's cache state (exists/built/dirty/expired/prefix-matched) plus the prefix the next pull would emit: `BaseBlocks` (static section inside the prefix boundary), `PrefixBlocks` (exact boundary), token counts, prefix hash, prompt cache key, and render rules. It is read-only: the entry, its clocks, its response chain, and its rebuild state are untouched, and the predicted prefix is computed on a clone through the `Preview` path. `TouchCacheWarm(key, expectedPrefixHash, now)` refreshes only the cache activity/death clocks of a matching non-dead entry; `MarkCacheCold(key, expectedPrefixHash, now)` clears the response chain and marks the entry dirty/unbuilt so the next pull rebuilds normally. Neither records a response id nor calls a provider.

- **Idle time** never rebuilds the story by itself. Only `ttl_secs` or the cache keeper, which knows the provider's cache lifetime, marks an entry cold; `MarkCacheCold` marks every entry the chat has at that provider.

### The story's prefix in other calls

`[prefix as the story sent it] [history, message answered] [state, transient lore] [instructions only this call gets] [the character's instructions] [the call's instruction] [post instructions]`

- **Same static section:** while a member may reply on their own (one is attached and not muted), the static section holds only the instructions that are for everyone, so the story, the members and the reactions all start with the same text. What is for one of them stands in the tail of its calls (`tailInstructions`), the story's included. The characters' `instructions` in the prefix never count as a difference.
- **Without such members** the narrator's instructions stay in the cached prefix, since nobody else reads it; muting the last member or letting the first one in rebuilds once. A reply the user asks a muted member for starts with the story's section when nothing there is scoped away from it (`startsWithStory`), else with one of its own.
- **Price:** the tail is sent anew with every call, so the narrator's part of a card with members should be short. A draft of the user's message goes without it.
- **Same built prefix:** an entry that is about to rebuild first takes over the current prefix of another entry of the chat. Conditions: same provider identity, grouping, window, budget, and tokenizer; equal static section; every placed lore entry allowed on the pulled surface; the other entry is neither dirty, expired, nor due for a rebuild. The two entries then live on separately; lore already in the prefix is not sent again.
- **A provider of its own** (or `party.specialize`): a normal build (`party-short`, `universe-short`). Such a member does not speak every turn; its next call appends every turn since, once and in order.
- **When its cache is gone:** idle for longer than the provider keeps a prompt (`CacheGoneSecs`, the open-ended `compact` band of the [cache reference](cache-keepalive.md)), a party or reaction entry is built anew, which then costs nothing extra. Any call of the chat with the same prefix counts as use. `keepalive: off` turns this off, as for the story.

## Invariants

- The prefix hash never covers lore appends, transient lore, action writer, volatile turns, extension state, post instructions, or the main slot; main and extension-value changes never invalidate prefix reuse.
- Cache identity splits only on base URL, secret account, model, or cache-affecting variant; it never splits on connection row id, sampling/limits, or connection scroll; switching identity selects a new cache entry.
- The prompt cache key depends only on chat and provider identity, never on prefix content; response-id reuse additionally requires the same entry, main key, and caching enabled.
- Every party member/group/reaction has its own scope ID inside its profile; no response id or entry state leaks between scope IDs or into the scene chain.
- Engine entries are read-only over chat rows/config; rebuild/append are deterministic for identical inputs.

## Failure modes

- Prefix mismatch or TTL expiry -> response id dropped; prompt cache key unchanged.
- Identity change (base URL/secret/model/variant) -> new cache entry and response chain; same identity with different connection row/sampling keeps the entry, and different limits or split rebuild it; unresolved identity disables hints.
- Party member profile switch (piggyback/short) -> different entry; a connection change with the same provider identity and sizes keeps the entry; no stale chain reused across identities.
- A router moves the chat to another upstream provider -> the prompt cache stays behind and the next reply pays for the whole prompt; the app does not see it beforehand. What holds a chat on one is in [providers.md](providers.md) (upstream provider).
- Provider ignores hints -> harmless (hints only); no chain is ever reconstructed from a mismatched id.
- Missing scope ID or collision -> party calls would share an entry; forbidden by key construction and covered by tests.

## Future hooks

- **Display rules** never touch cache entries.
- **Stored-request replay** bypasses scroll and cache hints.
- New profiles/scope IDs extend the two tables above; new providers add identity fields to provider identity.
