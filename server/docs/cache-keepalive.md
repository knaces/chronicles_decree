# Cache keepalive

**Purpose.** Spend provider cache warm-up calls only when the user is actually active on that chat now, the reference data says a warm-up can work, cache pricing says it is cheaper than a miss, and the connection billing mode is pay-as-you-go. Otherwise nothing happens: the next real turn uses whatever cache survives, or the scroll entry is marked cold so the next pull rebuilds it normally.

## Core concepts

- **Reference profile catalog** (`configs/cache.jsonc`, scope `reference`): ordered provider cache behavior profiles (mechanism, idle bands, capabilities, economics) plus the fallback profile. Data only; provider names never appear in Go.
- **Explicit breakpoints:** when the connection sends `cache_control` markers (see [prompting-cache.md](prompting-cache.md)), the keeper sets the descriptor `breakpoint_ttl` and the catalog profile for that TTL matches first (`match.breakpoint_ttls`). Its bands refresh shortly before the TTL ends and compact after it.
- **Policy engine** (`cachekeep`): strict catalog parse/validate, profile resolve precedence (connection override -> profile fallback override -> first match -> catalog fallback), and the economics gate (discount, write multiplier, cost ratios). Pure and deterministic; unknown pricing or capabilities fail closed. The same prices decide whether an image prompt reuses the reply's prefix ([images-media.md](images-media.md)).
- **Connection policy fields** (`scroll.connection.cache`): `billing_mode` (`payg`|`subscription`), `keepalive` (`auto`|`off`), `override` (reference profile id plus partial bands/capabilities/pricing/economics). The scroll layer carries them unchanged; `cachekeep` interprets them.
- **Presence** (per space, in memory): one record per window per chat, expired lazily. Any visible, recently interacting window qualifies the chat; there is no leader election and no durable state.
- **Actions** (`none`|`probe`|`refresh`|`compact`): `probe` sends the static prefix alone to see whether it is still cached, `refresh` re-warms the exact full prefix, `compact` marks the scroll entry cold so the next pull rebuilds it. No provider call, no compressor call.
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
5. The result decides the lifecycle:
   - A probe that finds every whole block of its text (`block_tokens`; half of the text where the step is unknown) touches the warm clocks.
   - A probe that finds nothing marks the entry cold, but only if the same text was sent on its own before: some caches never find a start that was not. The first probe of a start puts it there.
   - Anything between, and an answer without a cached count, is unknown and changes nothing.
   - A refresh leaves the prefix cached whatever it found, so it touches the warm clocks; one that found nothing starts the miss cooldown.
   - An error never retries. One pause is probed once per start.

## Invariants

- Warm calls happen only on accepted active intent events; no timer or background sweep calls a provider.
- A subscription billing mode never spends on a warm call: warm bands resolve to `compact`.
- Cached input that costs no less than normal input is never paid for, whatever the caps allow.
- `keepalive: off` never spends and never compacts.
- Unknown pricing, unknown capabilities, or a missing cache-usage signal fail closed: no warm call, no guess.
- Warm calls and chat calls use one breakpoint decision (`provider.cacheControlFor`), so a refresh addresses the cache entry the next turn reads.
- A warm call creates no action, job, row, event, or live action, and its response id is never recorded into scroll.
- Compaction is only the normal scroll rebuild trigger; the compression subsystem stays independent.

## Failure modes

- No active peer, hidden window, composer focus without interaction, or expired presence -> zero provider calls and zero compaction.
- Provider error -> no retry, short cooldown, sanitized diagnostics only.
- Cache usage reported without a cache-read field -> unknown, never gone: no lifecycle change.
- Connection or profile change -> the resolved policy changes with it; the reference catalog is data, so corrections need no code change.

## Updating the reference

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

### Where a probe tells the truth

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

### The reasoning setting is part of the prompt

A warm call changes nothing but the length of the answer. On several models another reasoning level misses the cache and stores a second copy, most likely because the level is written into the start of the prompt. Measured through NanoGPT on 2026-12-27, two requests with the chat's level, then the lowest one:

- **Misses:** GLM 5.3, Kimi K3.2, Qwen 3.8, and DeepSeek V4.1 from `max` to `none` (from the default to `none` it hits). **Hits:** MiMo V2.6 and Grok 4.3.
- Lowering the level would therefore help no model, and no row has a setting for it. Where it stops the thinking (Qwen, one token with `none`) it misses the cache; where it keeps the cache, the thinking goes on (Grok) or stopped at the limit anyway (MiMo).
- **A last message that asks for nothing** ("The story is paused for a technical check. Output only: 1") shortens the thinking: at most 58 tokens for Qwen in 6 calls and 220 for Grok in 3. Not used. With it, GLM 5.3 Flash at DeepInfra left the next reply nothing to read in 4 of 4 tries, without it 4,000 of 4,500 tokens; the one-character message of a probe did no such harm. Three to six calls do not rule out a long run either.
- Claude: Anthropic says to expect a changed thinking type, budget or effort to [drop the whole cache](https://platform.claude.com/docs/en/build-with-claude/thinking/reference/context-and-caching).
- The provider identity contains these settings too, so a chat with another level has its own cache entry.

### Prompts that end differently each turn

A story prompt ends in state, transient lore and instructions that change every turn. Measured the same day over 5 to 6 turns of a growing chat with such an ending:

| Model | found from the second turn on |
|---|---|
| `deepseek-v4.1-flash`, `glm-5.3-flash` | everything up to the previous turn, in blocks |
| `deepseek-v4-pro` | from the third turn on |
| `deepseek-v4-flash` | **nothing**, at 8,000 and at 25,000 tokens, pinned or not |

Without the changing ending V4 Flash found everything up to the previous turn. Sending the unchanging part once on its own made the next three turns find it (6,912 of 7,545 to 8,556 tokens).

**Left as it is:** V4 Flash caches little with this order. The order serves the story, roleplay prompts are small enough that reuse saves little, and V4.1 Flash costs less per input token and caches normally, so it is the better choice of the two.

All calls, the scripts and the results of a second project are in `C:\_projects\chronicle\cache` on the owner's computer.

## Future hooks

- **Storing the unchanging part** for V4 Flash with one extra call every few turns would cut the input price of a reply to about 40 % (three turns, the extra call included). Decided against on 2026-12-27; the user can reopen it.
- Paid refreshes for party members and reactions on separate connections. Their prompts already use the reference to decide when to build anew ([prompting-cache.md](prompting-cache.md#the-storys-prefix-in-other-calls)).
- Per-turn usage/cost accounting and observed hit-rate calibration of the seeded caps.
