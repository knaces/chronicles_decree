# Automatic scene images and shared image prompts (D-153/D-134)

**Purpose.** Pictures that arrive with the story, and cheaper prompt writing for them. Image jobs, rows, and positions stay as described in [images and media](../../server/docs/images-media.md).

## Decisions

- **Prefix reuse first.** The prompt-writing call reads the same history as the reply. When its connection is the chat connection, it can start from the reply's cached prefix and add its instructions at the end, as party calls already do (`sharePrefix` in the scroll engine). It keeps its own response chain. With another connection it keeps its own shorter history.
- **The caps stay honest:** `image.max_turns` and `image.max_tokens` limit the separate history only. A shared prefix is longer but read from the cache; the economics gate of the [cache keeper](../../server/docs/cache-keepalive.md) decides from known prices, and unknown prices keep the separate prompt.
- **A stage is a queued action, not part of the turn.** After the reply commits, a profile or chat rule queues an ordinary `image` action anchored to that turn. The reply is finished at once, a failed picture never marks the reply as failed, and Stop on a reply does not touch pictures.
- **Rules:** `image.auto` is `off`, or every N main replies. Pictures asked for by the model already work through the shipped `<image>` response rule, so no second tag mechanism is added.
- **Regenerate** deletes the turn's automatic pictures with the turn only when they were made by the rule; pictures the user made stay.

## Phases

1. Shared prefix for prompt writing, with a cache-read assertion in the end-to-end tests.
2. `image.auto` rule, origin `auto` on the row, settings, and UI switch.
