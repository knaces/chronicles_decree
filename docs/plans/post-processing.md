# Post-processing of replies with a model

**Status:** proposed; waits on the user's choices below. Nothing is built.

**Purpose:** let a second, usually small or local, model work on a finished reply: shorten it for the prompt, reword it, or replace a bad one. Optional, off until a connection is picked, and built from the parts that exist: commands, response regex rules, swipes, the action queue, connections per job.

## 1. Summaries

**Exists:** the [LLM method](../../server/docs/companion.md#llm-method) (Settings > Compression > Add LLM method). Mode Summary lets a connection of its own rewrite each older turn in the background; the result is `compressed_text`, which prompts send instead of the turn. It takes only turns that left or will next leave the verbatim part of the prompt. The original stays in the chat.

**Missing:**

- A command that sets the compressed text. `/db chat turn <selector> summary` and its aliases write the COT, and no command may write `compressed_text`.
- A way to read or correct the stored short text; the chat API does not send it.

**Design:**

- `/db chat turn <selector> compressed <text>`, with the parser, selectors and text cap of `summary`. A rule can then keep a summary that the main model wrote after its reply, without a second call: `<summary>` block -> rule -> command.
- `compress` stays the only writer: same compare-and-swap on the source text, `compressed_model` = `command`. A text that is not shorter than its message is refused. The scan already skips rows that have a compressed text, so no engine overwrites it; an edit of the message clears it as today.
- Message info shows the short text and what wrote it, with edit and clear.
- Prompt cache: a new text waits for the next rebuild, as today.

## 2. Rewording

- **`/reword [direction]`** submits a chat action of its own, like `/image`: one call with the reword instruction, the direction, and the reply. It does not resend the story.
- **The original is kept.** The new text becomes a selected swipe of the same message; the arrow goes back. Expression, choices, pictures, background and stored values of the reply are carried to it.
- **Started by:** Reword in the message menu (with an optional direction), the typed command, or a response rule. A shipped rule "Reword every reply", off, covers the automatic case, so it needs no mode of its own; a rule that finds a cliche rewords only those replies.
- **Settings:** a connection and an editable instruction, in Connections > Defaults.
- **Limits:** last turn only, as for all swipes. The new text runs no commands and starts no rule, so there is no loop. An empty or cut off answer is dropped and the original stays. A stopped reply is not reworded. A new message from the user drops a rewording that a rule started.
- **Party:** members and reactions answer the original, since the rewording runs after the turn. It changes wording, not events.
- **Waiting:** the reply streams as today, then the reworded one replaces it.
- **Cost:** one extra call that reads one reply and writes one. Shown in usage as `reword`.
- **Prompt cache:** everything before the reply stays cached; the reworded reply is read once as new text. The response-id chain is not continued. A local program that keeps only one prompt loses the story's when it also does the rewording, and reads it again with the next message.

## 3. Bad replies

- **Rules, yes.** A response rule finds what can be described: a phrase, a very short reply, a line spoken for the user. Its command is `/reword <what to fix>`. Finding costs nothing and only replies that match wait longer. Rules see one reply, so repetition of earlier replies is not found.
- **Automatic regenerate, not at first.** `/redo <direction>` could submit the existing regenerate with a direction, at most once per user message, with the bad reply kept as a swipe. It pays for a whole second reply, party replies included. Add it only if rewording proves too weak.
- **A model as judge, no.** It adds a call and a wait to every reply, also the good ones, and a small model often judges wrongly. The user sees a bad reply at once and has the swipe arrow.

## Permission

One chat setting, off by default, with a profile default for new chats: rules and replies may use `/reword` and `compressed`. Without it an imported card could spend money or change what the model remembers. What the user types or clicks is always allowed.

## Choices for the user

1. Automatic rewording: show the original while it streams and then replace it (proposed), or hide it until the reworded text is there. Hiding needs a wait of a whole reply before the first word, and a step inside the reply pipeline.
2. Bad replies: rules that reword (proposed), or also `/redo` from the start.

## Build order

1. `compressed` field, permission, short text in Message info.
2. `/reword`: action, command, menu entry, two settings.
3. Shipped rules, off: reword every reply, reword cliches.

Not checked: how well small models reword prose; that needs a trial with real ones after step 2.
