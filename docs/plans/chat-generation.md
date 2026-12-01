# Chat generation, stream integrity, and swipes

Open work for D-084 and D-116, plus two current reports. Owners: `server/src/chat/`, `server/src/chat/streamgate.go`, `webui/app/src/components/chat/`, and `webui/app/src/state/`.

## D-084 - party block regeneration

- Rerun the whole consecutive party tail group with a UI that names which members re-run.
- Per-member regeneration already works (the tail group reopens and the target variant is rebuilt).
- Regenerating every member changes cost/latency; the UI must state the scope.

## D-116 - same-group continuation

- `continue` currently commits open groups and starts a new group anchored after the committed tail.
- A later mode could extend the current group when a reply is cut off.
- The group/position model supports it; the UI/commit semantics need a deliberate design.

## Stream block leak report

- `<pre` still appears in live output; the final cleanup is not enough.
- `server/src/chat/streamgate.go` withholds registered reply-block tags and regex spans, keeps a tail, and emits `ReplyEventRetract`; `generation.go` creates one gate per stream.
- Verify tag registration for `<preplan>`, the `rebaseStart` overlap path, and the `Retract` path; add a test for a split `<pre` / `<preplan>` prefix.
- Fix mid-stream, not only at completion.

## Committed swipe report

- A committed swipe reportedly appends a new group instead of targeting the committed group.
- The UI captures originals in `chat-history.ts` (`captureSwipeOriginal`) and calls `regenerateTurn`; that preserves the old text while the new variant generates.
- Verify `regenerateTurn`, the draft-group reopen path, and the commit path; the committed group must remain the swipe target and keep its position.
