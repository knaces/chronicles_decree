# Prompt scroll: budgets, rebuild, compression

**Purpose.** Fit the prompt into the connection's context window by allocating tokens across instructions, current turn, recent rounds, lore, and older history (verbatim, compressed, summary), while keeping a stable prefix for rebuilds and provider caching. Scroll is read-only context assembly.

Cache identity, profiles, prefix hash, prompt cache key, and response-id chains are owned by [prompting-cache.md](prompting-cache.md); this page owns the windowing that feeds them.

## Context window and budget

- `MCW` = chat context setting or connection context size; it must resolve to a positive number. Blank/zero is rejected at the API or filled by explicit user action, never by a hidden constant.
- Budget order is fixed: `INSTRUCT -> CT -> MRT -> LB`. Available `AT = MCW - INSTRUCT - CT - MRT - LB`. `LB` is actual lore usage (trimmed regular entries plus `ignore_budget` entries); the lore ceiling `LORE_BUDGET` is a soft allocation only (see [prompting-lore.md](prompting-lore.md)). Instructions are never silently truncated; `AT` size is handled by the regimes below.
- The prompt gets MCW less the output reserve, because the reply shares the window with it. The reserve is the connection `max_tokens` (at most half the window), or automatic when unset: about twice the longest of the chat's newest 20 replies in the [usage ledger](usage.md), thinking included, in steps of 4,096 tokens (one step for a new chat), at most a quarter of the context size and what the model catalog says the model can answer with. Growing it does not rebuild a prompt that still fits. It is a packing reserve, never a limit sent to the provider; a chat limit that already leaves the reserve free is used as is.
- **Budget regimes (documented behavior, not just arithmetic):** (1) *Configuration error:* unresolved/non-positive MCW (validation error at admission). (2) *Hard-minimum error:* mandatory content cannot fit MCW -- instructions (never truncated) + current turn (`CT`) + `ignore_budget` lore + the recent-round retention floor (`floor(recent_rounds/2)` groups, after regular lore and history above the floor are trimmed); the error names MCW and each overrunning component. (3) *Tight context -> warning, usable:* mandatory content fits, but `AT = 0` or tiny history room leaves no room for recent/verbatim/compressed/summary or append reserve; every turn rebuilds (caching ineffective) and a warning is surfaced, but chat still works. (4) *Normal operation:* `AT` covers recent/verbatim/compressed/summary plus append allocation so several turns of living lore appends fit between rebuilds; RBT bounds rebuild cadence, appends consume unused V/C/S and defer within MCW, and MCW overage forces a rebuild.
- **Budget modes:** Simple (default, automatic calculation) uses ramp shares `s = clamp((MCW - ramp_min)/(ramp_max - ramp_min), 0, 1)` (default `ramp_min=8192`, `ramp_max=65536`), `R = (0.15 + 0.05s) * AT`, `V = (0.55 - 0.10s) * AT`, `C = (0.20 + 0.05s) * AT`, `S = AT - R - V - C` (residual; unused V/C capacity stays usable; max scroll block `MSB = AT - R = V + C + S`). Traditional (legacy-like preset) disables the compressed and summary buckets (`C=0`, `S=0`, `V=AT-R`) for a plain verbatim payload. Advanced manually configures all allocation variables (reserved/verbatim/compression shares and bucket parameters): shares are AT fractions when all three values are <= 1 (sum must be <= 1), else AT percentages 0..100 summing <= 100; incomplete, over-range, or over-100 fraction inputs fall back to Simple with a warning.
- **A connection's budget compression is on or off:** `scroll.connection.budget.compression` `off` empties the compressed bucket; every other accepted value (`balanced`, the settings screen's On; `light`, `strong`, `custom` in saved files) means on. How much a turn is shortened is the compression settings' profile and rate, since one stored shortened text serves every connection.
- **Compression settings are separate from scroll buckets:** scroll never reads compression enablement, worker, or server-policy settings; bucket selection comes only from scroll budget settings. A zero bucket is authoritative: stored `compressed_text`/`summary` is never sent when its bucket is 0. An enabled bucket with no compressed_text/summary falls back to original text.
- Allocation fills V with the newest groups older than MRT (newest-first), then C with the next older groups preferring `compressed_text`, then S from the oldest remaining groups up to `AT - R - V_used - C_used`; triggered lore appended between rebuilds draws on the append budget, not history capacity. Overflow collapses the oldest V/C into summary. Hard safety trims non-`ignore_budget` lore first (re-render living lore), then recent rounds down to the retention floor `floor(recent_rounds/2)`; if the remaining mandatory content (instructions + `CT` + `ignore_budget` lore + retention floor) still exceeds MCW, hard error naming components. `ignore_budget` lore is exempt from lore trimming, never from MCW.
- Final trim protects the stable prefix and the newest main/user message; over-budget is reported, not hidden. `R` is headroom, not a hard cap: appends may consume unused V/C/S; rebuild fires on dirty/RBT/new session, on `total_tokens + pending_append_tokens > MCW`, and whenever an append or transient/lorebook selection would push the payload over MCW (re-allocate inside MCW instead of silent overage). Rebuild-turn triggers (RBT) and append budget terms are separate: RBT is a cadence trigger, append allocation defers within MCW, MCW overage forces rebuild.
- `CT` is the explicit main (passed text, turn refs, or the continue tail) measured after that row and everything after it are stripped from history; a configured buffer is only a cache-build reserve when no main exists. `MRT` is `recent_rounds` groups; under pressure history trims down to the retention floor `floor(recent_rounds/2)` groups, which is part of the hard-minimum error check.

## Rebuild and rolling append

- Rebuild triggers: never built, dirty, TTL expiry, turns-since-rebuild reached (RBT), `total + pending > MCW`, or an append/transient/lorebook selection that would exceed MCW after trimming. Otherwise rolling append reuses the entry's static+scroll prefix. The append path never drops history: a payload that only fits by trimming turns rebuilds instead, so no hole opens between the scroll section and the recent turns.
- RBT = chat rebuild setting -> connection scroll setting -> auto function of MCW (`clamp((MCW+2000)/4000, 4, 32)`; `rebuild_turns: 0` means auto).
- Rebuild recomputes all buckets, lore baking, and the entry's prefix hash; append runs the same lore evaluation and places newly triggered living lore after the last history turn, where it stays until the next rebuild, so turns already sent keep their cache. Pending counts committed turns newer than the entry's last seen row; the new user row does not exist yet.
- A referenced main (`MainTurnRefs`) cuts the volatile turns on every pull; it rebuilds only when the reference lies inside the built history.
- Cache TTL expiry rebuilds and drops the response id; death TTL resets the entry; chat reset/forget drops entries. `ttl_secs:0` disables idle chain reset; `death_secs:0` keeps entries until forgotten.
- Warm/cold seam: `WarmSnapshot` reports an entry's cache state and the prefix the next pull would emit without touching the entry; `TouchCacheWarm` refreshes only the cache activity/death clocks of a matching entry; `MarkCacheCold` clears the response chains and marks the chat's entries at that provider for the next pull's normal rebuild (the only rebuild trigger this seam causes).

## Recall

Recall quotes old turns that left the prompt when the new message touches on them. `scroll.recall.max_tokens` caps it; 0 (shipped) is off.

- **Source:** history rows older than the first turn still in the prompt; a row in the prompt is never quoted, nor is text the summary head already holds word for word. Rows are cut into passages of whole paragraphs (about 600 characters).
- **Query:** the user message being answered (for a continue, party, or reaction call: the newest user row). Replies are not searched for: their many words match old narration everywhere.
- **Relevance:** BM25 over the chat's own passages. The words a passage shares with the message must together be as rare as one word found in three passages, so names and habits of the narration never trigger alone; passages under half the best score are dropped, and a tie goes to the newer one. Matching is by word, not meaning.
- **Placement:** a living append (`chat-recall`), like triggered lore: it stands right before the message it was found for and stays there, so later turns only append behind it and history keeps its cache. The next rebuild lets it go and searches again for the newest message. A quote found for a message that was edited since is dropped; a passage quoted already is not quoted twice. Never in the prefix hash; image prompts have none.
- **Marked as past:** passages stand oldest first, each with its turn number, how many turns ago it was, and the speaker, between an opening line that says everything quoted is over and a closing line that names the present turn. Turn numbers match the chat's; distances count from the message the quote stands before, so they stay true. The app has no clock of story time.
- **Budget:** at most half of the room the finished prompt leaves free, so the next turns still fit; it counts in `LB` outside the lore append cap, and it never trims a turn.

## Cache invalidation

- Invalidation: chat append is a no-op; a row edit or delete (regenerate, swipe) rebuilds only entries whose built scroll section covers that row, and otherwise only clears the response id, because later rows are read live on every pull; edits of sent chat, card, and shared lore append an update, and deleting or switching off sent lore forces rebuild (`prompting-cache.md`); card edits rebuild only when the instructions or rules changed, while compressed lore text waits for the next rebuild; summary writes dirty only entries that placed that row as summary or compressed text (`derivedRowIDs`), and compressed-text writes only entries that placed its compressed text (`compressedRowIDs`), so text that arrives late waits for the next rebuild instead of costing a sent prefix; party flow state (`party_flow`: presence, last spoke, toggles) is a no-op; broader edits (settings/profile/promptbook/characters/connections) mark affected entries dirty after commit through the notify bus.
- Connection scroll config is not part of provider identity and uses the effective profile `scroll.connection.*` fallback (shipped defaults + profile overrides); a connection scroll block is laid over it key by key, so a key it leaves out follows the profile. Provider cache modes `PromptCacheKey=off` / `PreviousResponseID=off` disable hints; hints fail closed.
- Warnings are non-fatal and surfaced in the payload: `tight context` (see hints below), `hard blocks exceed MCW`, lore trimmed by N tokens with dropped entries, deferred living appends. A rebuilt prompt that still cannot fit mandatory minimums returns a typed hard error naming MCW and each overrunning component (never silent overage).
- **Hints:** `budget.hints` name a prompt that works but is tight, each with its `kind`, `cause`, and a message that says what helps. `append`: the finished prompt has less free room than one recent round takes, so every turn rebuilds and the cache does not help. `reply`: less room is left than the set reply size or the recent replies need, so the reply can end early. The cause is `lore` or `instructions` when they take half of MCW, else `context` (the window is small). The chat context bar shows them; nothing is stopped.

## Tokenizer

- Connection tokenizer -> model-name encoding inference -> default BPE encoding -> rune-count fallback. Exact BPE for supported encodings; rune counts are conservative stand-ins. Counts are connection-specific.

## Compression

- Scroll bucket settings and compression settings are separate systems: scroll never reads compression enablement/worker/server settings and compression workers never set scroll buckets. Scroll uses compressed_text/summary only when the owning bucket is enabled and the text exists; an enabled bucket falls back to original text when compressed versions are absent; a zero bucket suppresses stored compressed/summary text entirely (Traditional preset zeroes C/S for a verbatim payload).
- Only chat history is compressed (`compressed_text`), in the background, never while a message is sent; instructions, cards and lore are not ([prompting-lore.md](prompting-lore.md)). Text edits clear compressed state. Compression ownership: `compress` owns the server-internal lease protocol and non-empty `compressed_text` CAS writer; the chat row owner clears compressed columns and revokes leases in the same row-edit/delete/selection transaction; compression uses chat-manager session-held wrappers only (`ScanCompressed`, `StoredCompressionTurns`, `ClearCompressed`, `AcquireCompressionLease`, `ReleaseCompressionLease`, `WriteCompressed(ctx, chatID, turnID, source, text, leaseToken, model)`; model persists to `compressed_model`). Leases require a committed `chat_row`.
- Settings ownership: profile owns server compression opt-in, allowed per-user server options, and scan thresholds; admin/system config owns server compression policy and scope (limits/available options); the companion may take per-job settings where meaningful. A user may opt out of server compression within admin scope; a profile never sets server policy.
- Backend: server compression within admin policy through one per-space compression coordinator/adapter over the chat wrappers: scans registered chats oldest-first, skips missing/locked/leased/source-empty/newest/short turns, acquires lease, calls provider outside any chat session (session released before provider call), writes with model + CAS, releases lease after write attempt, and collects per-chat errors to continue other chats/candidates; the configured model is recorded. The browser engine claims through the same leases ([companion.md](companion.md)). The `llm` engine is an alternative method: a chat model shortens the turn ([companion.md](companion.md#llm-method)).
- Clear path: `ClearChatCompression` lists stored compressed/lease turns via `chat.Manager.StoredCompressionTurns` (`compress.StoredTurns`) and clears each via `ClearCompressionTurn`/`chat.Manager.ClearCompressed` (lease revocation + change notification only when state changed; no provider call); disabling compression stops scanning but never auto-clears stored compressed text (scroll buckets remain authoritative; row edits clear on edit/delete). Rates are light/balanced/strong/custom. While no engine can run, rows stay eligible and prompts use original text.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Window, rebuild/append, trim, budgets, compression scheduling | scroll | read-only over rows; compressed_text/lease writes go through the compress API (chat row edits clear compression state and revoke the lease in the same chat transaction) |
| Cache entries, prefix hash, prompt cache key, response chains | scroll | per [prompting-cache.md](prompting-cache.md) |
| Tokenizer | tokenizer | per-connection counter |
| Compression backend | compressor/companion + per-space adapter | lease + compare-and-swap; compress owns non-empty writes/lease protocol with model arg, chat row owner clears columns and leases in the same row tx; adapter never holds a chat session across provider calls |

## Invariants

- Budget order is fixed; over-budget is explicit; instructions are never silently truncated.
- Append/transient/lorebook growth that would exceed MCW forces a rebuild; if the rebuilt prompt still cannot fit after trim, report the overage explicitly (never silent).
- Same state and inputs -> same payload, prefix hash, and decision.
- The prefix hash covers static + scroll blocks + request-rule revision; lore appends, transient lore, action writer, volatile turns, post instructions, and main are excluded.
- Scroll never writes chat rows or provider state; `compress` is the sole non-empty `compressed_text` writer under lease + CAS and owns the lease protocol; chat row edits/deletes/selection flushes clear compressed columns and revoke leases in the same chat transaction.
- Ignore-budget lore is exempt from the lore ceiling but never from MCW.

## Failure modes

- MCW unresolved -> typed configuration error at admission.
- Budget arithmetic impossible -> hard validation error naming the overrun.
- Rebuild thrash -> TTL/activity/RBT bounds rebuilds; append path otherwise.
- Cache miss or response-id mismatch -> new provider request; never reuse across a stale prefix.
- Compression race -> CAS rejects the stale write; source edit clears compression.

## Future hooks

- **D-119/D-031** vectors join recall and score lore by meaning ([retrieval](../../docs/plans/retrieval.md)).
- **Browser compression worker** (open issue): browser-side LLMLingua-2 compression and server/browser coordination depending on setup; see `../../docs/plans/browser-compression.md`.
