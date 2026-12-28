# Rewording a reply

**Purpose.** Let a second model write a finished reply again in better words: a fast, smart model tells the story, another one embellishes the prose. Optional; nothing is reworded until a connection is picked. It is built from the ordinary parts: a command, a response regex rule, an action of its own, swipes.

## Model

- **Command:** `/reword [turn=<id>] [<what to change>]`, the newest reply by default, in a rule the reply that carried it. The message menu ("Reword this reply") submits the same action.
- **One call** holds the instruction (`reword.instruction`), what to change this once, and the reply. The rewording model sees no story, so the call is cheap and the chat's cached prompt and response chain are left alone.
- **The original is shown while it streams, then replaced** (the user's choice). It stays as another swipe of the same message. Expression, choices, pictures, background, stored values, COT, and a compressed text that is still shorter go to the new text, since it tells the same events.
- **Every reply:** the shipped response rule `reword_replies`, off, runs `/reword` on each reply of the story, members and world reactions included. An older profile gets it from Settings > Account > [Shipped defaults](defaults-seed.md#seeding). A rule that finds a stock phrase instead rewords only the replies that have one.
- **The new text runs nothing:** no commands, tags, or rules, so there is no loop and nothing is applied twice.
- **The story goes first.** A rewording has a [side lane](streaming.md): it waits for the running turn, and a new message, swipe, or continue cancels it. If the story went on or the reply changed meanwhile, the new text is dropped without an error. A free-form party waits for it before the next member speaks.
- **Party:** members and reactions of the same turn answer the original wording.

## Permission

What the user types or clicks, and the rules of the user's own profile, need none. A rule of a card and the model itself need the chat setting `actions.toggles.texts` (off): otherwise an imported card could spend money or change what the model remembers. The same setting covers `/db chat turn <selector> compressed` ([companion.md](companion.md#stored-text)).

## Settings

`reword.connection_id` (chat connection, empty = off) and `reword.instruction` (shipped text; editable), both in the profile and never copied into a chat: a change counts at once. The shipped text keeps speech word for word; a direction is told to outrank it, which small models may ignore. Models tried for it are in the [online file](online-file.md) and show below the connection.

## Ownership

| Concern | Owner |
|---|---|
| Command grammar, whose rule gave it | `internal/commands`, `Rule.Own` in `internal/regex` |
| Action, call, lane, cancel on a new turn | `internal/generation` (`reword.go`, `scheduler.go`) |
| New variant, what goes with it, permission | `internal/chat` (`reword.go`) |
| "Rewording" sign, menu entry, direction | UI `TurnMessage.vue`, `ChatRowUiHost.vue` |

## Failure modes

- No connection -> typed `not_configured`; empty or cut off answer, or a provider failure -> the job fails, a toast says so, the reply stays as it is.
- A model that returns the text unchanged, as small ones sometimes do -> no swipe, no message.
- A stopped or failed reply is not reworded by a rule; by hand it can be.
- An earlier turn is refused, as for every swipe.
- A local program that keeps one prompt in memory loses the story's when it also does the rewording, and reads it again with the next message.
