# ScrollCache Identity and Lifecycle Plan

Status: implemented (D-062). The phases below are kept as the design record.

> **Superseded in part:** [scroll-budget.md](scroll-budget.md) replaces the
> `min_window` / fixed min–max block allocation described here with the
> hard-requirements + AT bucket model (Simple/Traditional/Advanced). Identity,
> TTL/death, cache hints, and `party_rows` grouping are unchanged. Where this
> document says "min/max window", read "MCW + budget buckets" after that plan
> lands.

## Goals

- One scroll cache per **chat + connection identity**, where identity is
  `base URL + secret account + model`.
- Reuse the existing ScrollCache allocator instead of rebuilding prompts by
  hand for party/universe-party calls.
- Allow specialized party payloads to become the normal party-generation
  format, with real scrolling inside a min/max window.
- Keep one active chat session hot; closed chats become stale and rebuild on
  re-entry.
- Track cache activity/death and refresh provider prompt caches with
  `prompt_cache_key` / `previous_response_id`.
- Remove the old party-scoped scroll knobs and old final-instruction keys.

## Cache identity and scope

The provider cache is per connection identity, but the payload content is per
chat. The local cache key is therefore:

```
chatID + {baseURL, secretAccount, model}
```

A global identity-only map would mix chats. The chat ID is part of the key.

`secretAccount` is the normalized secret account label, not the secret value.
The identity is resolved through the normal connection resolver.

## Cache object

Each entry is in-memory, owned by the chat's scroll manager:

```
ScrollCache {
  chatID
  identity {baseURL, secretAccount, model}
  blocks             // static + scroll + transient + volatile
  prefixHash         // static + scroll fingerprint
  lastTurnID         // append boundary
  lastActivity       // unix ms; touched by pull/append/keepalive
  deathAt            // unix ms; lastActivity + death TTL
  createdAt
  promptCacheKey     // stable for this chat+identity+prefix
  previousResponseID // last provider response id, when supported
  contextWindow      // resolved max tokens
  turnGrouping       // full_round | party_rows
  rebuildTurns
  turnsSinceRebuild
  dirty              // explicit invalidation reason
}
```

## TTL and provider cache refresh

- `scroll.cache.ttl_secs` (idle TTL): after this idle time the entry is stale
  and is rebuilt on the next pull. This is deliberately larger than the
  provider's short cache window.
- `scroll.cache.death_secs` (hard TTL): after this the entry is evicted.
- Every pull, append, and session keepalive updates `lastActivity` and
  `deathAt`.
- `promptCacheKey` is stable for a cached prefix and is sent with each request
  so the provider can keep routing to the same cache.
- `previousResponseID` is stored when the provider returns a usable response
  ID and sent on the next request to refresh/continue the provider cache.
  Providers that do not support it ignore the field; the local cache still
  works.
- A cache entry is rebuilt, not refreshed, when the prefix changes, the chat
  is edited/deleted/reordered, settings/lore/promptbook/profile/character
  inputs change, the connection identity changes, or the entry is past
  `ttl_secs`/`death_secs`.

## Append and staleness rules

- New turns only → append to the cached entry, update `lastTurnID` and
  activity.
- Edit/delete/reorder or any input change → mark dirty and rebuild on next
  pull.
- Chat close → mark every entry for that chat stale/dead.
- Re-enter a chat → rebuild the active identity entry.
- Keepalive → touch `lastActivity`/`deathAt`; no rebuild.
- `prefixHash` mismatch or `lastTurnID` gap → rebuild.
- The chat has one active session; other chats' entries are allowed to go
  stale and die naturally.

## Settings scope

Move scroll-related values under `scroll`; keep generation text under
`party_generation` / `universe_generation`.

```jsonc
"scroll": {
  "min_history_turns": 4,                // hard safety floor
  "turn_grouping": "full_round",
  "party_turn_grouping": "party_rows",   // party generation and universe->party
  "cache": {
    "ttl_secs": 86400,                   // idle TTL (large)
    "death_secs": 604800,                // hard TTL
    "previous_response_id": "auto",      // auto | on | off
    "prompt_cache_key": "auto"           // auto | on | off
  },
  "blocks": {
    "verbatim": { "min_tokens": 4000, "max_tokens": 12000, "min_turns": 4, "max_turns": 8 },
    "middle":   { "min_tokens": 2000, "max_tokens": 12000, "min_turns": 8, "max_turns": 16 }
  },
  "lore": {
    "max_tokens": 12000,   // baked-reference ceiling; 0 = only percentage
    "max_percent": 25,     // % of target_window; 0 = only tokens
    "compress_rate": 0.65  // default preview rate
  }
}
```

- `min_history_turns` is a global ScrollCache floor: keep at least this many
  recent turns even when the instruction block exceeds the target window.
- `party_turn_grouping` defaults to `party_rows` and overrides the global
  `turn_grouping` for party generation and universe responses to party.
- The connection window supplies the token range; generation-specific prompt
  text, wrappers, pacing, and final instructions remain under
  `party_generation` / `universe_generation`.
- `blocks.verbatim` / `blocks.middle` are the allocation targets. Min values
  are floors (keep pulling history until met); max values are hard caps (stop
  at whichever token/turn cap is hit first). The allocator clamps them to
  sane ranges and enforces `min <= max`.

## Target window and working budget

`min_window` is the **target window minimum**, not a hard lower bound. The
allocator targets `min(target_window, context_size)` and never exceeds the
model context. Instructions, lore, state, and post-instruction blocks are
counted first; the remainder is the working budget:

```
working = target_window - (instructions + lore + state + post)
```

The context payload reports `target_window`, `working_tokens`, and a
`budget_warning` when the working budget is over or nearly exhausted. The
context inspector shows the warning. A very large baked-lore block should be
capped (D-063) or manually compressed (D-064).

## Lore budget and compression

- `scroll.lore.max_tokens` and `scroll.lore.max_percent` bound the consolidated
  baked-reference block. The effective cap is the smallest non-zero value.
- Entries are included in priority order (lower numeric first); equal-priority
  order is stable but not semantically meaningful.
- `ignore_budget` entries are always included; if they alone exceed the cap,
  the payload reports the overflow.
- Dropped entries are reported as names in `lore_dropped`; the context payload
  carries `lore_baked_tokens`, `lore_budget`, and `lore_warning`.
- Lore entries carry an optional `compressed` text (plus `compressed_at` and
  `compressed_model`). The editor previews a candidate and writes it only after
  the user accepts. Trigger matching still uses the original description;
  prompt rendering uses the compressed text when present.

## Connection window and party specialization

Each connection profile carries:

```jsonc
"context": {
  "min_window": 24000,       // target fill after instructions
  "context_size": 48000      // max / rebuild limit (existing field)
},
"party_specialized": {
  "enabled": false,
  "min_window": 24000,
  "max_window": 48000
}
```

- `min_window` is the target window minimum; `context_size` is the max/rebuild
  limit. Instructions/lore/state/post are subtracted first, and the remainder
  is the working budget for history.
- `min_history_turns` is global, not per connection.
- `party_specialized` lives on the connection. When enabled, party calls on
  that connection use the short format and its window, with a cache warning.
- On the universe connection, enabling it is the deliberate cache-breaking
  choice. On a different connection, the short format is required anyway
  (there are no universe instructions); the window comes from
  `party_specialized` when enabled, otherwise the connection's normal
  `min_window`/`context_size`.
- No `force_specialized` object exists under the generation blocks.


## Party generation

- **Universe connection + `party_specialized.enabled == false`** → piggyback
  on the universe payload.
- **Different connection** → short format automatically, because that
  connection has no universe instructions. It uses its own scroll/cache
  structure for that identity.
- **Universe connection + `party_specialized.enabled == true`** → short
  format, with the cache warning.

Piggyback order:

1. Original static blocks through baked lore.
2. Scroll/COT through the cached append, minus the last four continuous turns.
3. Newly triggered references, including character data.
4. Transient reference block, including transient character data.
5. `[party_personality]` + `[party_example]` for the selected/triggered
   member(s); for grouped calls, each member's entries.
6. Last four continuous turns using `party_rows` grouping.
7. `party_generation.single` or `party_generation.group`.
8. `party_generation.post_instruct`.

Short order:

1. `party_generation.single` or `party_generation.group`.
2. Triggered lore.
3. ScrollCache history bounded by the connection's `party_specialized`
   window when enabled, otherwise its normal `min_window`/`context_size`.
4. `party_generation.post_instruct`.

`party_personality`/`party_example` are generation-specific fields, not a
second copy of the G5 `description`/`notes`/`entries` data.

## Universe response to party

- Default: use the universe connection's scroll cache (normal universe
  payload), then insert the party block in the volatile tail.
- If the optional universe party-response connection resolves to a different
  identity, or the connection's `party_specialized.enabled` is true, use the
  short format with that connection's party-specialized window.
- Separate reactions (`grouped`/`individual`) wrap the party message(s) in
  `universe_generation.party.header/footer`, then pacing, then
  `party.post_instruct`.
- `universe_response=user` has no separate call: party turns are committed
  before the user turn; `party.post_instruct` is prepended to the user post
  instructions; pacing is not inserted.
- `final_universe_instruct` is always inserted:
  - `universe_generation.user.final_instruct` for user replies;
  - `universe_generation.party.final_instruct` for party reactions, summarizing
    the party member's present-tense actions/dialogue.
  Pacing no longer gates the final instruction.

## Transport and provider cache keys

- Add `prompt_cache_key` and `previous_response_id` to the chat request body
  when the active cache entry has them. They can be typed `ChatOptions`
  fields or params; typed fields are preferred once load-bearing.
- Store the provider response ID when it is usable; otherwise leave it empty.
- Do not put these fields in connection params or user config; they are
  derived per cache entry.
- Provider usage already reports cache read/creation tokens; keep using it for
  the cache-hit diagnostics.

## Universe party-response connection

Unchanged from the earlier design: profile default
`user.config.universe_generation.party.connection_id`, with a per-universe
row in `profile.db` (`universe_override`). Never in a card or the shipped
defaults.

## Removed / moved keys

- `party_generation.max_history_context` → connection `min_window`/
  `context_size` and `party_specialized`.
- `universe_generation.party.max_history_context` → connection
  `party_specialized` (or the connection's normal window).
- `party_generation.universe_specialized` / `force_specialized` → removed;
  specialization is the connection's `party_specialized.enabled`.
- `final_universe_instruct` → `universe_generation.user.final_instruct`.
- Add `universe_generation.party.final_instruct`.
- Old party single/group pre/post and universe-response keys remain removed
  as previously documented.

## Implementation phases

1. **Connection and scroll settings**
   - Connection `min_window` (target) + existing `context_size` (max/rebuild).
   - Connection `party_specialized {enabled,min_window,max_window}` with
     prefill-only defaults on creation.
   - `scroll.min_history_turns` global hard floor, TTL/death, grouping, and
     `previous_response_id`/`prompt_cache_key` modes.
   - Per-chat `context.settings` exposes both `min_tokens` and `max_tokens`.
   - Profile `universe_override` table (v6) and connection resolution.
2. **Scroll manager refactor**
   - Per-chat `map[identity]*ScrollCache`; identity resolver.
   - `ContextWindow(chatID, identity)` and `BuildEphemeral(...)`.
   - TTL/death/activity, append/staleness, chat-close invalidation, keepalive
     touch.
3. **Prompt builders**
   - Party piggyback on the universe connection; short format on a different
     connection or `party_specialized.enabled`.
   - Universe party default piggyback + short per identity.
   - Final instruction rename and party final.
4. **Transport**
   - `prompt_cache_key` / `previous_response_id`, response-ID capture, and
     cache metrics.
5. **Entity fields**
   - Character `personality`/`example`, universe `example`/`party_example`,
     editors, import/export, template defaults.
6. **Tests and docs**
   - Identity isolation, append vs rebuild, TTL/death, chat close/reopen,
     party grouping, specialized window clamping, final-instruction presence,
     cache key/response ID plumbing, golden prompts.

## Resolved decisions

1. Party generation defaults to piggyback on the universe connection. A
   different connection uses the short format automatically, and
   `party_specialized.enabled` forces it on the shared connection. There is no
   `payload_mode` and no `universe_specialized`.
2. One shared `scroll.min_history_turns` floor; token ranges come from each
   connection (`min_window`/`context_size`, plus `party_specialized`).
3. `universe_generation.party.final_instruct` uses a party-specific summary:
   `ACTORS`/`ACTION`/`DIALOGUE`/`CHANGES`, with `NO CHANGE` when the scene did
   not advance.
4. `previous_response_id` and `prompt_cache_key` are per-entry derived fields
   with `auto|on|off` modes. The adapter sends them when set; providers that do
   not support them ignore the fields.
