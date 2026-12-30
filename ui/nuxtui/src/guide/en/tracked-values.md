<!-- icon: activity -->
<!-- words: state, stats, health, hp, inventory, items, relationship, extension, store, game, rpg, table -->
# Tracked values

A card can keep count of things: health, money, items, how much someone likes you. The AI reads the current values with every turn, and its reply can change them.

- See them in the [State panel](app:panel/chat.state).
- **Click a value to correct it.** The AI goes on with your number.
- Not every card has them. Try one of the shipped cards that plays like a game.

## Why not leave it to the AI to remember?

Because it would lose count. The AI only writes what changed, such as `hp -4`, and the app does the sum.

## I swiped or deleted a reply

The values go along. Each reply keeps the values as they were after it, so another version starts from the right ones.

## The values do not change

The AI forgot to write the change, which smaller models do more often. Correct the value yourself, or try another version of the reply.

## Can I add them to my own card?

Yes, in the editor of the universe or character in the [Library](app:/library/universes). How to write them, with examples, is in [Writing cards by hand](https://github.com/knaces/chronicles_decree/blob/main/server/docs/card-format.md).
