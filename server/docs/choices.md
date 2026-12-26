# Choices

**Purpose.** Offer the user a few answers under the newest reply, as buttons, for choose-your-own-adventure play. Typing any other answer stays possible at all times. Choices use the ordinary loop of tag or regex rule -> command -> stored data -> prompt and display; there is no separate mode.

## Model

- **Choices belong to one reply text**, in `meta.choices` of the chat row. Every variant keeps its own, an edit or a continuation keeps them, and branches and exports carry them. They are not extension records: a "current choices" record would be wrong after a swipe or a regenerate.
- **Writing:** `<choices>` with one choice per line at the end of a reply is a registered action tag ([actions.md](actions.md)) that runs `/choices` on that reply after its commit. Any response regex rule or card can emit the command instead.
- **Command:** `/choices [turn=<id>] <a> | <b>` (or one per line), `/choices none` to clear; the newest reply by default. List numbers, bullets, and `**` are removed. At most 12 choices of 500 characters, repeats dropped.
- **Reading back:** `reply.choices` in a prompt expression ([command-expressions.md](command-expressions.md)) is the list offered since the user last wrote, so "the second one" can be understood.
- **Turning on:** the shipped promptbook preset `choices` (post placement) asks the model for the block. Attach it to a chat (Chat settings) or to new chats (Connections > Defaults). The shipped Adventure card asks by itself.

## Display

The newest turn shows the choices of its newest reply while nothing is being written and the user has not answered. A button sends the choice as the user's message and leaves the draft alone; the pencil adds it to the message box. Choices are plain text: no markup, commands, or macros run from them.

## Ownership

| Concern | Owner |
|---|---|
| Parsing, the tag, the command | `internal/commands` (`choices.go`) |
| `meta.choices` and its variants, limits | `internal/chat` (`marks.go`) |
| `reply.choices` in prompts | `internal/scroll` (`state.go`) |
| Preset text | `server/defaults/defines/promptbook.jsonc` |
| Buttons | UI `TurnChoices.vue` |

## Invariants

- The block never reaches the client or the stored text, also when the model leaves it open: the rest of the reply is then its body.
- Choices never change text, summaries, or the cached prefix; without the preset, a rule, or a card that asks, a chat has none and pays nothing.
- A choice sends exactly what its button shows.

## Failure modes

- A reply without the block shows no buttons; the user types.
- An empty block does nothing. A suppressed reply (no row) has nothing to set: the command fails, earlier replies stay as they are.

## Future hooks

- Choices for scenario greetings; a hotkey per choice.
