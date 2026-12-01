# Chat generation, stream integrity, and swipes

Open work for D-084 and D-116 plus one stream-gate follow-up. Owners: `server/src/chat/`, `server/src/chat/streamgate.go`, `webui/app/src/components/chat/`, and `webui/app/src/state/`.

## D-084 - party block regeneration

- Rerun the whole consecutive party tail group with a UI that names which members re-run.
- Per-member regeneration already streams a candidate and rewrites that member's row in place; the rest of the current turn is untouched.
- Regenerating every member changes cost/latency; the UI must state the scope.

## D-116 - same-group continuation

- `continue` currently appends a new assistant row after the tail.
- A later mode could extend the current reply when it is cut off instead of committing and re-anchoring.
- The reserved-position/current-turn model supports it; the UI and commit semantics need a deliberate design.

## Stream capture follow-up

- Multiple/nested regex rules still share one active capture; independent per-rule capture state is a later slice.
- Keep the boundary retraction and capture-hold contract in [../subsystems/chat-reply.md](../subsystems/chat-reply.md).
