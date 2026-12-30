# Prompt scroll: budgets, rebuilds, recall, examples

**Purpose.** Fit the prompt into the context size: decide how much room instructions, the newest message, recent turns, lore, and older history get, and when the prompt is built again instead of extended. Scroll only reads chat data. Plain overview: [prompting.md](prompting.md).

Elsewhere: cache identity and invalidation in [prompting-cache.md](prompting-cache.md), lore triggers in [prompting-lore.md](prompting-lore.md), lore caps in [lore-budgets.md](lore-budgets.md), block order in [prompting-blocks.md](prompting-blocks.md), how turns get compressed in [companion.md](companion.md).

## Terms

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

## Context size

- **One size:** the chat's context setting, else the connection's. The split, the rebuild interval, and every budget come from the resolved `MCW`; no setting, default, or override holds a second size or a threshold beside it.
- It must be a positive number. 8k is the smallest supported size, 24k or more is recommended, 32k to 64k is ideal; the UI says so, and a smaller size gets a note there and is never refused. The server never fills in a hidden value; the connection form puts 32768 into its visible field when a model's maximum is unknown.
- `MCW` is held under the model's window less a reply buffer (4096, or an eighth of a small window), because many models count prompt and reply together. A chat's size may be above its connection's, never above this, whichever connection answers.
- **The reply has no part in the split.** The connection `max_tokens` is only the limit sent with the request; unset sends none. A size too large for what the window has left beside the prompt is lowered for that request only. KoboldCpp's own API is the exception: it is told what its window has left beside the prompt (at least 1024).

## Dividing the room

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

## When space is short

Order of giving way: older history shrinks, then normal lore is trimmed (added lore is rendered again), then up to half of the recent turns (`recent_rounds`, rounded down) count as older ones. The stable prefix and the newest message are protected. `ignore_budget` lore is exempt from lore trimming, never from `MCW`.

| State | When | Result |
|---|---|---|
| Normal | `AT` covers history and several turns of appends | turns are appended between rebuilds |
| Tight | what must fit does fit, but little or no room is left | works; every turn rebuilds, the cache does not help, a hint says why |
| Hard error | `INSTRUCT` + `CT` + `ignore_budget` lore + the kept half of the recent rounds exceed `MCW` | typed error naming `MCW` and each part that is too large |
| No context size | `MCW` unset or not positive | validation error before anything is built |

- **Hints** (`budget.hints`: `kind`, `cause`, message with what helps): `append` means the finished prompt has less free room than one recent round takes. `rebuilds` (`RebuildHint`) looks back instead: nearly every recent turn rebuilt for lack of room ([usage.md](usage.md#rebuilds-and-appends)). The cause is `lore` or `instructions` when they take half of `MCW`, else `context`. A larger context is advised only while the model takes one. The chat context bar shows `append`; nothing is stopped.
- **Warnings** in the payload, never fatal: tight context, hard blocks exceed `MCW`, lore trimmed by N tokens with the dropped entries, added lore deferred.

## Rebuild or append

- **Rebuild when:** never built; marked dirty ([what does that](prompting-cache.md#reuse-rebuild-invalidation)); the cache TTL ran out; `RBT` turns have passed; `total + pending > MCW`; or added, transient, or other lore would push the prompt over `MCW`. Idle time alone never rebuilds the story; a member's or reaction call is built anew once its provider has dropped the prompt ([when](prompting-cache.md#the-storys-prefix-in-other-calls)).
- **A rebuild** works out all shares, the baked lore, and the prefix hash again. Compressed text and summaries that arrived since the last one come into use only now.
- **An append** keeps static and scroll blocks as sent, runs the same lore evaluation, and places newly triggered lore after the last history turn, where it stays until the next rebuild. Lore over its append cap but within `MCW` is deferred, not a reason to rebuild.
- An append never drops history: a prompt that only fits by trimming turns is rebuilt, so no hole opens between older and recent turns.
- `RBT` = connection setting -> `clamp((MCW + 2000)/4000, 4, 32)`; `rebuild_turns: 0` means automatic.
- `pending` counts committed turns newer than the last one the entry saw; the new user row does not exist yet.
- A main that refers to rows (`MainTurnRefs`) cuts the recent turns on every pull; it rebuilds only when the row lies inside the built history.
- Clocks: `ttl_secs` rebuilds and drops the response id (0 = off); `death_secs` drops the entry (0 = keep until forgotten); chat reset and forget drop entries.
- The cache keeper reads and marks entries through `WarmSnapshot`, `TouchCacheWarm`, and `MarkCacheCold` ([prompting-cache.md](prompting-cache.md#reuse-rebuild-invalidation)); only `MarkCacheCold` leads to a rebuild.

**Reasons.** Each sent prompt reports whether it was rebuilt and the first reason that held (`PromptBuild`, recorded in [usage.md](usage.md#rebuilds-and-appends)). A rebuild that was due anyway is never put down to room. Reporting never changes the decision.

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

## Recall

Recall quotes old turns that left the prompt when the new message touches on them. `scroll.recall.max_tokens` caps it; 0 (shipped) is off.

- **Source:** history rows older than the first turn still in the prompt; a row in the prompt is never quoted, nor is text the summary head already holds word for word. Rows are cut into passages of whole paragraphs (about 600 characters).
- **Query:** the user message being answered (for a continue, party, or reaction call: the newest user row). Replies are not searched for: their many words match old narration everywhere.
- **Relevance:** BM25 over the chat's own passages. The words a passage shares with the message must together be as rare as one word found in three passages, so names and habits of the narration never trigger alone; passages under half the best score are dropped, and a tie goes to the newer one. Matching is by word, not meaning.
- **Placement:** a living append (`chat-recall`), like triggered lore: it stands right before the message it was found for and stays there, so later turns only append behind it and history keeps its cache. The next rebuild lets it go and searches again for the newest message. A quote found for a message that was edited since is dropped; a passage quoted already is not quoted twice. Never in the prefix hash; image prompts have none.
- **Marked as past:** passages stand oldest first, each with its turn number, how many turns ago it was, and the speaker, between an opening line that says everything quoted is over and a closing line that names the present turn. Turn numbers match the chat's; distances count from the message the quote stands before, so they stay true. The app has no clock of story time.
- **Budget:** at most half of the room the finished prompt leaves free, so the next turns still fit; it counts in `LB` outside the lore append cap, and it never trims a turn.

## Example messages

The `example` of a universe and of a party member shows how the narration reads or how the member speaks. It sets the style until there are replies to follow; after that the story itself carries it, so by default it may leave the prompt. `scroll.examples.mode` belongs to the chat, for the universe and its members together.

| Mode | Rule |
|---|---|
| `once` (shipped) | The example stands before the first reply it is for and leaves with the turns around it |
| `always` | As `once`, and a rebuild that no longer sends that place whole puts it before the first turn sent whole: one copy is always there |
| `periodic` | As `once`, and it comes again before the newest message after `scroll.examples.turns` turns. 0 (shipped) is automatic: after one context size of story |

- **First place:** the universe's stands at the very start of the chat, before the greeting; a greeting is not yet a reply of the AI. A member's stands directly before its own first reply. While that reply is being written, the example comes right after the message it answers.
- **Coming back:** a speaker silent for one whole context size of story has nothing of its own left in the prompt, so its example is sent again before it speaks. With `always` the copy never left.
- **Why one context size:** turns sent whole fill about half of the context. The first half of the distance pushes the example out and the second is written without it, so the text can drift before it is reminded, and two copies never stand together. It scales with the chat, so no number of turns is assumed. A shorter `turns` can meet a copy that is still there; the next rebuild keeps only the newest.
- **The place follows from the chat's rows and settings**, and for `always` from the last rebuild. Nothing is stored, so a swipe, a regeneration, a preview, and the first prompt after a restart put it in the same place. A repeat is an append and never forces a rebuild; a change of the example text, mode, or turns rebuilds (`settings`).
- **One prompt for all calls:** calls that share the story's prefix show the same examples, those of other members included, so the provider cache holds. A call with a prompt of its own (`party-short`, `universe-short`) has only those of the speakers it writes for. Image prompts have none.
- **Marked as style:** one system block (`card-example`) opens with a line that says it is a style example, not part of the story, and whose it is, and ends with a closing line. So one that joins late is not read as an event.
- **Budget:** counted with the instructions; a rebuild takes the room out of history. An example is never shortened or compressed.
- The profile text `prompting.party.example` (ships empty) is an instruction at the end of every party call and has no part in this.

What each mode sends (`[..]` is an example):

```
new chat, every mode   [world] greeting, user 1, reply 1, [Mira] Mira 1, user 2
long chat, once        older turns shortened, turn 31 .. turn 40, user 41
long chat, always      older turns shortened, [world] [Mira] turn 31 .. turn 40, user 41
long chat, periodic    older turns shortened, turn 31 .. turn 40, [world] user 41
```

## Edits after sending

General rules are in [prompting-cache.md](prompting-cache.md#reuse-rebuild-invalidation). For history:

- A row edit or delete (regenerate, swipe) rebuilds only entries whose built older history covers that row. Otherwise it only drops the response id, since newer rows are read fresh on every pull.
- A delete that takes the end of the chat away also rebuilds when lore or a recall quote joined for one of the removed messages: that text stood for a story that no longer happened. Without such an append it costs no rebuild.
- A new summary dirties only entries that placed that row as summary or compressed text (`derivedRowIDs`); new compressed text only those that placed its compressed text (`compressedRowIDs`). Text that arrives late waits for the next rebuild instead of costing a sent prefix.
- A connection holds its own context split, copied from the profile when it is made; its cache settings lie over the profile's `scroll.connection.cache` key by key. The lore cap and recall size belong to the chat ([creation defaults](configuration.md#creation-defaults)). They are not part of the provider identity.

## Token counts

Connection tokenizer -> encoding inferred from the model name -> default BPE -> rune count. BPE is exact for supported encodings; rune counts are a careful stand-in. Counts belong to one connection.

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Room, rebuild or append, trimming | scroll | reads rows, never writes them |
| Cache entries, prefix hash, keys, response chains | scroll | [prompting-cache.md](prompting-cache.md) |
| Token counts | tokenizer | one counter per connection |
| `compressed_text` | `compress` | [companion.md](companion.md#stored-text) |

## Invariants

- The order of the budget is fixed. Instructions are never cut silently, and going over `MCW` is always an explicit error.
- Same state and inputs -> same payload, prefix hash, and decision.
- The prefix hash covers static and scroll blocks plus the request-rule revision, and nothing of the tail.

## Failure modes

- Rebuilding every turn -> the tight state above; the hint names the cause.
- Cache miss or response id mismatch -> a new provider request; nothing is reused across a changed prefix.

## Future hooks

- Vectors join recall and score lore by meaning ([retrieval](../../docs/plans/retrieval.md)).
