# Cache keepalive

**Purpose.** Spend provider cache warm-up calls only when the user is actually active on that chat now, the reference data says a warm-up can work, cache pricing says it is cheaper than a miss, and the connection billing mode is pay-as-you-go. Otherwise nothing happens: the next real turn uses whatever cache survives, or the scroll entry is marked cold so the next pull rebuilds it normally.

## Core concepts

- **Reference profile catalog** (`configs/cache.jsonc`, scope `reference`): ordered provider cache behavior profiles (mechanism, idle bands, capabilities, economics) plus the fallback profile. Data only; provider names never appear in Go.
- **Explicit breakpoints:** when the connection sends `cache_control` markers (see [prompting-cache.md](prompting-cache.md)), the keeper sets the descriptor `breakpoint_ttl` and the catalog profile for that TTL matches first (`match.breakpoint_ttls`). Its bands refresh shortly before the TTL ends and compact after it.
- **Policy engine** (`cachekeep`): strict catalog parse/validate, profile resolve precedence (connection override -> profile fallback override -> first match -> catalog fallback), and the economics gate (discount, write multiplier, cost ratios). Pure and deterministic; unknown pricing or capabilities fail closed. The same prices decide whether an image prompt reuses the reply's prefix ([images-media.md](images-media.md)).
- **Connection policy fields** (`scroll.connection.cache`): `billing_mode` (`payg`|`subscription`), `keepalive` (`auto`|`off`), `override` (reference profile id plus partial bands/capabilities/pricing/economics). The scroll layer carries them unchanged; `cachekeep` interprets them.
- **Presence** (per space, in memory): one record per window per chat, expired lazily. Any visible, recently interacting window qualifies the chat; there is no leader election and no durable state.
- **Actions** (`none`|`probe`|`refresh`|`compact`): `probe` warms the static prefix, `refresh` re-warms the exact full prefix, `compact` marks the scroll entry cold so the next pull rebuilds it. No provider call, no compressor call.
- **Lifecycle** (`scroll`): `WarmSnapshot` reports the entry state and the prefix the next pull would emit; `TouchCacheWarm` refreshes only the cache activity/death clocks; `MarkCacheCold` clears the response chain and marks the entry for the next pull's normal rebuild.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Provider cache behavior data | defaults catalog `cache` | data only; served, never seeded into profile units |
| Policy, economics, presence | `cachekeep` | pure; no provider, no DB, no chat state |
| Entry state and prefix boundary | `scroll` | sole owner of prompt order, prefix hash, entry lifecycle |
| Warm call execution | `generation` auxiliary lane | shares the job admission limits; no action/job/row/event/live action |
| Per-call output cap and usage | `provider` | per-call override wins over stored options; no retries |
| Presence reports and dispatch | `space` keeper | one coordinator and one keeper per space; stopped first on space close |

## Flow

1. A window reports `POST /chats/{id}/cache/intent` (visible + interaction kind); the route records presence and never writes a row.
2. An accepted intent with an active peer starts one coalesced evaluation for the chat.
3. The keeper resolves the scene connection and the scroll entry's warm snapshot, resolves the reference policy (profile match + modelinfo pricing + connection policy fields), and asks the policy engine for one action.
4. `probe`/`refresh` run one non-stream auxiliary provider call (`max_tokens=1`, prompt cache key from the snapshot, no previous response id); `compact` marks the entry cold; `none` does nothing. The call carries the same breakpoints and block roles as the real request. With breakpoints active, a prefix that does not end in a user message gets a one-character user message after the last marker, because Claude models need one; it is outside the cached prefix.
5. The result decides the lifecycle: a cache hit touches the warm clocks, a miss marks the entry cold and starts a miss cooldown, an unusable usage signal changes nothing, and an error never retries.

## Invariants

- Warm calls happen only on accepted active intent events; no timer or background sweep calls a provider.
- A subscription billing mode never spends on a warm call: warm bands resolve to `compact`.
- `keepalive: off` never spends and never compacts.
- Unknown pricing, unknown capabilities, or a missing cache-usage signal fail closed: no warm call, no guess.
- Warm calls and chat calls use one breakpoint decision (`provider.cacheControlFor`), so a refresh addresses the cache entry the next turn reads.
- A warm call creates no action, job, row, event, or live action, and its response id is never recorded into scroll.
- Compaction is only the normal scroll rebuild trigger; the compression subsystem stays independent.

## Failure modes

- No active peer, hidden window, composer focus without interaction, or expired presence -> zero provider calls and zero compaction.
- Provider error -> no retry, short cooldown, sanitized diagnostics only.
- Cache usage reported without a cache-read field -> inconclusive: no lifecycle change, long cooldown.
- Connection or profile change -> the resolved policy changes with it; the reference catalog is data, so corrections need no code change.

## Updating the reference

`defaults/configs/cache.jsonc` is the only place for cache values of providers. Look into it now and then: when a common model family changes, or a provider announces new cache prices.

1. Read the source named above the row and compare lifetime, minimum length, and write price. Prices of reading and writing come from the loaded model details; `write_multiplier` only fills in a write price they lack.
2. Change the values (the table below) and the "checked" date in the comment. A new row goes before `generic-memory`; the first match wins.
3. Raise the file's `version`, adapt `TestShippedCacheCatalogDecisions`, and run `go test ./internal/defaults ./internal/cachekeep`.

| Value | Meaning |
|---|---|
| `match` | endpoint, model, pinned upstream, or the breakpoint lifetime the connection sends |
| `bands` | seconds since the last use: `none` while the prompt counts as kept, `refresh` where a renewal is worth its price, an open-ended `compact` from when it is gone |
| `min_cache_tokens` | shorter prompts are never cached: no refresh, and no picture prompt built on one |
| `write_multiplier` | price of a cache write relative to input |

- **Which models get a row:** those roleplay users commonly have (OpenRouter and NanoGPT first, then DeepSeek, Anthropic, xAI, OpenAI directly) whose provider documents something other than the fallback. Good enough is the aim, not completeness.
- **Fallback:** under 4 minutes a prompt counts as kept (the owner's number); up to 8 minutes it may be, and a prompt still appends; after that it is built anew. Appending in between costs no more than a rebuild if the cache turns out to be gone, apart from the longer history.
- **Routers:** the upstream behind a router decides how long a prompt is kept, and it can change between calls. A row therefore matches a model on a router only when every upstream keeps it alike (OpenAI, Kimi, Gemini); DeepSeek models there use the fallback.
- **Models on the user's own machine or network** have no row and no policy: they keep a prompt until another one replaces it. A connection's own `override` still applies, and a model with a known price at such an address counts as a proxy to a provider.

### Why no row probes

A probe sends the first 2,000 tokens and takes a hit as a sign that the rest is still cached. Measured through NanoGPT on 2026-12-27, about 3,000 of 5,500 tokens sent as the probe:

| Model | probe 5 seconds after the full prompt | full prompt right after the probe |
|---|---|---|
| `deepseek-v4-flash` | 0 of 4 hit | 4 of 4 cached |
| `deepseek-v4.1-flash` | 3 of 4 hit | 4 of 4 cached |
| `glm-5.3-flash` | 0 of 4 hit | 4 of 4 cached |
| `mimo-v2.6-flash` | 0 of 3 hit | 2 of 2 cached |
| `kimi-k3.2-flash` | 4 of 4 hit | 4 of 4 cached |

- **A miss proves nothing.** Some caches only find a prompt from its end or at fixed steps ([DeepSeek](https://api-docs.deepseek.com/guides/kv_cache) documents this), so a miss could throw away a prompt that is still cached.
- **A hit proves little.** Another chat with the same universe keeps the top cached, and after 330 seconds `deepseek-v4.1-flash` had the top but not the rest, and after 630 seconds the rest but not the top.
- **The answer changes little.** Where the cache is gone, appending and rebuilding both pay for the whole prompt once; each reply's own cached count tells the same for free.

`probe` stays available to a connection's `override`.

## Future hooks

- Paid refreshes for party members and reactions on separate connections. Their prompts already use the reference to decide when to build anew ([prompting-cache.md](prompting-cache.md#the-storys-prefix-in-other-calls)).
- Per-turn usage/cost accounting and observed hit-rate calibration of the seeded caps.
