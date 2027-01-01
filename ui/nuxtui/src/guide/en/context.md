<!-- icon: gauge -->
<!-- words: context bar, tokens, memory, forgets, forgetting, full, tight, too long, compression, cot, verbatim, split, mcw -->
# Context size and what the bar means

The [context](glossary.md#context) is everything the AI gets to see for one reply: the instructions, the card, the lore and as much of the story as fits. The bar shows how full it is and what fills it. What does not fit, the AI does not know.

- **Best is 32k to 64k [tokens](glossary.md#token).** 24k works well, 8k is the least.
- Open the [Context panel](app:panel/chat.context) to see each part in numbers. A click on the bar does the same.
- Change the size in the [connection](app:/connections/connections), under **Context size**.

## What do the colors mean?

- **Instructions and cards**: the rules for the AI and the cards. Always sent.
- **Lore**: the [lore entries](glossary.md#lore-entry) that joined this time.
- **COT**: the oldest turns, each as the [short plan](glossary.md#cot) the AI wrote before its reply.
- **Compressed**: older turns in a [shortened form](glossary.md#compression).
- **Verbatim**: the newest turns, word for word.
- **Free**: room for the next turns.

So the story gets shorter toward its beginning instead of being cut off.

## It says "Context tight" or "Context full"

**Tight** still works, but there is little room for the story. **Full** means the fixed parts alone are too large, and nothing can be sent.

What helps, in this order:

1. A larger context size, when the model can take it.
2. Shorter instructions, or fewer entries in the [Prompts panel](app:panel/chat.prompts).
3. Less lore that is always sent. [Look at the lorebooks](app:chat/lorebooks) of this chat.

## I changed the compression settings

They count for the turns shortened from then on. To redo older ones, press **Compress again** in [Settings > Compression](app:/settings/compression).

## Is more always better?

No. You pay for all that is sent, with every reply, and many models lose track of details in a very long context. Above 64k the gain is small for most stories.

## The AI forgot something

It was probably too far back, so only a short form of it is sent. Write what matters as a note in the [Lore panel](app:panel/chat.lore) with **Add note**. The AI reads such a note on every turn.

## Set the split by hand

The app divides the room by itself. To do it yourself, open [Settings > Context split](app:/settings/scroll?section=Context%20split) and choose **Advanced**: free room, verbatim, compressed and COT as shares in percent. This is the start for new connections; a connection has the same setting of its own.
