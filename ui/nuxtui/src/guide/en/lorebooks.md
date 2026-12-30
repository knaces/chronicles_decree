<!-- icon: book -->
<!-- words: world info, lore, keyword, trigger, cadence, probability, sticky, cooldown, transient, recursion, relevance, note, author's note, starred, budget -->
# Lorebooks and their triggers

A [lorebook](glossary.md#lorebook) holds facts about the world. Each entry joins the prompt only when one of its [triggers](glossary.md#trigger) fires, so the AI reads about the harbor when the story gets there.

1. Open [Lorebooks of this chat](app:chat/lorebooks) and press **Add entry**, or write one for all chats in the [Library](app:/library/lorebooks).
2. Write the fact in plain sentences.
3. Give it keywords: the words that will come up when it matters.

For something the AI should always remember in this chat, **Add note** in the [Lore panel](app:panel/chat.lore) is quicker.

## Which triggers are there?

Any one that fires is enough.

- **Keywords**: one of them is in the latest messages.
- **Cadence**: every so many turns. **1 is always there.**
- **Probability**: by chance, for surprises.
- **Relevance**: the last messages are about the same thing, even without a keyword.
- **Recursion**: another entry that joined mentions a keyword.

An entry without any trigger never joins.

## My entry does not come up

- Is it switched on, and its lorebook too?
- Is the keyword really in the text? Try **Fuzzy matching** against typing errors.
- Was it mentioned long ago? Raise **Scan depth**.
- Is there room? Lore has a limit. A lower **Priority** number goes first.

The [Context panel](app:panel/chat.context) shows which entries joined.

## What does "Transient" mean?

A normal entry stays in the prompt once it joined. A transient one is sent only on the turns it fires, at the end of the prompt. Use it for things that change or come and go, such as the weather.

**Sticky** keeps such an entry for some more turns. **Cooldown** keeps it away for some.

It suits instructions too, such as "something unexpected happens" by a chance of 10%. The shipped lorebook **Occasional instructions** has examples. An entry can even make the app do something, such as draw a picture: [Let the AI do something in the app](ai-and-app.md).

## Where can lore come from?

From four places, and a chat uses all of them together:

- the lorebook of the chat itself
- the lorebook of the universe
- the lorebooks of the characters in the party
- lorebooks from your library that you attach

What you change in a chat stays in that chat: [This chat, or every chat?](chat-or-library.md)
