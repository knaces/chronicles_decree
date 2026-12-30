# Example messages

**Purpose.** The `example` of a universe and of a party member shows how the narration reads or how the member speaks. It sets the style until there are replies to follow; after that the story itself carries it, so by default it may leave the prompt. `scroll.examples.mode` belongs to the chat, for the universe and its members together.

Elsewhere: room, rebuild or append in [prompting-scroll.md](prompting-scroll.md), block order in [prompting-blocks.md](prompting-blocks.md), the cache shared by all calls in [prompting-cache.md](prompting-cache.md).

## Modes

| Mode | Rule |
|---|---|
| `once` (shipped) | The example stands before the first reply it is for and leaves with the turns around it |
| `always` | As `once`, and a rebuild that no longer sends that place whole puts it before the first turn sent whole: one copy is always there |
| `periodic` | As `once`, and it comes again before the newest message after `scroll.examples.turns` turns. 0 (shipped) is automatic: after one context size of story |

What each mode sends (`[..]` is an example):

```
new chat, every mode   [world] greeting, user 1, reply 1, [Mira] Mira 1, user 2
long chat, once        older turns shortened, turn 31 .. turn 40, user 41
long chat, always      older turns shortened, [world] [Mira] turn 31 .. turn 40, user 41
long chat, periodic    older turns shortened, turn 31 .. turn 40, [world] user 41
```

## Rules

- **First place:** the universe's stands at the very start of the chat, before the greeting; a greeting is not yet a reply of the AI. A member's stands directly before its own first reply. While that reply is being written, the example comes right after the message it answers.
- **Coming back:** a speaker silent for one whole context size of story has nothing of its own left in the prompt, so its example is sent again before it speaks. With `always` the copy never left.
- **Why one context size:** turns sent whole fill about half of the context. The first half of the distance pushes the example out and the second is written without it, so the text can drift before it is reminded, and two copies never stand together. It scales with the chat, so no number of turns is assumed. A shorter `turns` can meet a copy that is still there; the next rebuild keeps only the newest.
- **The place follows from the chat's rows and settings**, and for `always` from the last rebuild. Nothing is stored, so a swipe, a regeneration, a preview, and the first prompt after a restart put it in the same place. A repeat is an append and never forces a rebuild; a change of the example text, mode, or turns rebuilds (`settings`).
- **One prompt for all calls:** calls that share the story's prefix show the same examples, those of other members included, so the provider cache holds. A call with a prompt of its own (`party-short`, `universe-short`) has only those of the speakers it writes for. Image prompts have none.
- **Marked as style:** one system block (`card-example`) opens with a line that says it is a style example, not part of the story, and whose it is, and ends with a closing line. So one that joins late is not read as an event.
- **Budget:** counted with the instructions; a rebuild takes the room out of history. An example is never shortened or compressed; stored extension state gives way to it.
- The profile text `prompting.party.example` (ships empty) is an instruction at the end of every party call and has no part in this.
