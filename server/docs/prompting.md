# Prompt building: overview

**Purpose.** Build one prompt from the card, the lore, the chat and the settings, so that the model follows the instructions and the newest events most, still knows the early and middle story, and the provider can reuse what it already read.

**The idea.** The front of the prompt stays the same from turn to turn, so the provider's cache covers it. The end is rebuilt every turn on purpose: instructions and changing data stand next to the newest message, where models weigh them most. Roleplay quality ranks above cache hits ([why](../../docs/DESIGN.md#product-decisions)).

## Layout, top to bottom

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
- The newest message is always last, after the post instructions ([why](../../docs/DESIGN.md)).

## What happens when

**First build and every rebuild.** Everything is worked out again: which lore is baked in, which turns stay whole, which are compressed, and what the summary covers. Compressed text and summaries prepared since the last rebuild come into use only now. Updated copies of edited lore collapse into the newest text.

**A normal turn.** Everything already sent stays where it is. The new turns are added after it, newly triggered lore is added after them, and parts 5 to 7 are made fresh. Older turns are not moved: they stay in place until the next rebuild.

**A rebuild happens** when nothing is built yet, after a set number of turns, when the prompt would outgrow the context, when the cache lifetime ran out, or when something already sent became wrong: an edited or deleted old turn, changed instructions or settings, or lore that was sent and then switched off or deleted. Edited lore does not rebuild; it is added once as `(Updated)`. Idle time alone does not rebuild.

## What must fit, and what gives way

1. **Must fit:** instructions and post instructions, the newest message, lore marked "ignore budget", and at least half of the recent rounds.
2. **Shares the rest:** other lore up to its cap, then recent rounds, older history, and free room for the next turns.

When space is short, older history shrinks first, then normal lore goes, then recent rounds drop to half. The result is one of three states:

| State | Meaning |
|---|---|
| Normal | room is left, so several turns are only appended |
| Tight | it works, but every turn rebuilds and the cache does not help; the context bar says what takes the room |
| Error | the parts that must fit do not; the error names each part and its size. Instructions are never cut silently |

- There is one context size. Response size has no part in the split.
- The lore cap is a percent of the whole context, not of what is left after the instructions, and is kept low so lore cannot crowd out the chat ([why](../../docs/DESIGN.md)).

## Which page has the rules

| Question | Page |
|---|---|
| How is the room divided; when is it rebuilt; recall; compressed turns | [prompting-scroll.md](prompting-scroll.md) |
| What does the provider reuse; how do party members share a prefix | [prompting-cache.md](prompting-cache.md) |
| How long do example messages stay; where do they stand | [prompting-examples.md](prompting-examples.md) |
| When does lore trigger; where does it go | [prompting-lore.md](prompting-lore.md) |
| What are the caps of lore; which entries win | [lore-budgets.md](lore-budgets.md) |
| Exact block order, scopes, macros, regex, prompt text settings | [prompting-blocks.md](prompting-blocks.md) |
| Keeping the provider's cache alive between turns | [cache-keepalive.md](cache-keepalive.md) |

This page only explains. When it and a page above differ, that page is right and this one is fixed.
