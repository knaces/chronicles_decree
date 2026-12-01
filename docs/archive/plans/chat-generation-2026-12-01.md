# Chat generation, stream integrity, and swipes

Open work for D-084 and D-116, plus two current reports. Owners: `server/src/chat/`, `server/src/chat/streamgate.go`, `webui/app/src/components/chat/`, and `webui/app/src/state/`.

Phase 1A of [chat-sync-refactor.md](chat-sync-refactor.md) is implemented: `parent_id`/`parent_ids` schema plus backfill, the stream-gate retraction fixes, and grouped-party `<turn>` gating.
Phase 1B is implemented: `TurnManager`, `/chats/{id}/sync` plus the chat-wide SSE stream, immediate commit at reserved positions, turn-token rejection, greeting/blank-turn derivation, event metadata, and `GET /capabilities`.
Phase 2B is implemented: history patch/delete, greeting panel slots, in-panel select/edit/swipe, prompt-bar Stop states, and the draft poll/strip/refresh cleanup.
Phase 3 is implemented: committed swipes rewrite the same row, selection updates that row, and the old group reopen path is retired.
Phase 4 is implemented: draft tables/routes/job kind, `GroupID`/draft metadata, and image `draft_key` are removed; the greeting is a committed row seeded with the session.
Phase 5 (guided universe UX) is a parallel, separate track in [guided-generation.md](../../plans/guided-generation.md), not a chat-sync dependency.

## D-084 - party block regeneration

- Rerun the whole consecutive party tail group with a UI that names which members re-run.
- Per-member regeneration already works by streaming a candidate and rewriting that member's row in place; the rest of the current turn is untouched.
- Regenerating every member changes cost/latency; the UI must state the scope.

## D-116 - same-group continuation

- `continue` currently commits open groups and starts a new group anchored after the committed tail.
- A later mode could extend the current group when a reply is cut off.
- The group/position model supports it; the UI/commit semantics need a deliberate design.

## Stream block leak report

- Fixed in Phase 1A: a flushed `<preplan>`/boundary opener is now retracted when its body arrives, a timed-out outer block no longer hides a nested opener, capture holds 30 seconds by default with a rune cap and per-rule overrides, and grouped party `<turn>` wrappers are stripped while their bodies stream.
- Remaining follow-up: multiple/nested regex rules still share one active capture; independent per-rule capture state is a later slice.

## Committed swipe report

- Fixed in Phase 3: `RegenerateTurn` streams a candidate and rewrites the target row with `UpdateChatTurnContent`; id and position stay fixed.
- Candidate selection uses `POST /chats/{id}/sync/slots/{slot}/select`; `slot_candidate_add`/`slot_select` update only that panel slot.
- `reopenGroupLocked`/`storage.ReopenGroup` and the draft tables are removed; no production swipe deletes and reinserts a committed row.

## Chat sync Phase 0 acceptance pins

Phase 0 of [chat-sync-refactor.md](chat-sync-refactor.md) adds opt-in failing fixtures; it does not change production code.
Phase 1A converted the gate and grouped-party pins into default-suite tests. Phase 1B converted the completion, late-completion, and snapshot pins into default tests and added sync-stream coverage. The Phase 3 pin runs explicitly:
```powershell
go test -tags chatsync_pins ./src/chat -run TestChatSyncPin -count=1 -v
```
| Pin | Target | Exact acceptance assertion | Current result |
|---|---|---|---|
| `TestGateRetractsFlushedBoundary` (default) | Phase 1A | After the prefix hold flushed `<preplan>`, the next body delta retracts the 9-rune opener immediately; final visible text has no `<preplan` and no `hidden`, and keeps `tail`. | Landed in `streamgate_test.go`. |
| `TestGateRetractsFlushedRegexBoundary` (default) | Phase 1A | Same for a boundary rule (`<image src>`): retract 11 runes, hide `secret`, keep `tail`. | Landed in `streamgate_test.go`. |
| `TestGateRetractsReleasedNestedOpener` (default) | Phase 1A | When a timed-out outer `<state>` block releases a complete inner `<preplan>` opener, the next body delta retracts the 9-rune inner opener and hides its body. | Landed in `streamgate_test.go`. |
| `TestGroupedPartyHidesTurnTags` (default) | Phase 1A | Every `party_delta` for `StreamPartyGroup` is free of `<turn` and `</turn>`; parsing happens on completion. | Landed in `chatsync_gate_test.go`. |
| `TestChatSyncPinCommittedSwipeKeepsRowID` | Phase 3 | Regenerating a committed current reply keeps the same `chatlog.id` and `position`, with one assistant row. | Landed; pin passes with `-tags chatsync_pins`. |
| `TestCompletionCommitsImmediately` (default) | Phase 1B | After `Reply` returns, the assistant row exists at `user.position + 1000` and no draft groups remain. | Landed in `chatsync_test.go`. |
| `TestLateCompletionStaysBeforeNewPrompt` (default) | Phase 1B | Streamed text is committed before the new prompt; the late result appears once and never after the new prompt. | Landed in `chatsync_test.go`. |
| `TestSyncSnapshotMidStream` (default) | Phase 1B | `GET /chats/{id}/sync` is `200` during generation; `current_turn.anchor_id` is the prompt, and the `main` slot is pending with candidate text starting `Hel`. | Landed in `httpapi/chatsync_test.go`. |
| `TestSyncSnapshotSeparatesCurrentTurn` (default) | Phase 1B | After commit, `current_turn.anchor_id` is the newest prompt, `main.committed` equals the reply row id, and no committed id repeats across slots. | Landed in `httpapi/chatsync_test.go`. |
| `TestSyncEventsSSE` (default) | Phase 1B | SSE ids are monotonic; `stream_delta` carries a TMP `turn_id`; `turn_committed` maps it to the numeric row id. | Landed in `httpapi/chatsync_test.go`. |
| `TestSyncSnapshotOnReconnect` (default) | Phase 1B | A current cursor attaches live; an old cursor or epoch mismatch forces a snapshot; `sync/check` reports health. | Landed in `chatsync_test.go`; the HTTP fallback is `TestSyncSSESnapshotOnReconnect` in `httpapi/chatsync_test.go`. |
| Phase 2 Lit placement (landed) | Phase 2 | `historyOrder` omits ids present in current slots' `committed`; a delta re-renders only its slot; `repeat()` keys preserve the row DOM; history DOM has no `<pre` text. | Covered in `chat-sync.test.ts`, `current-turn-panel.test.ts`, and `chat-history.test.ts`; reload/switch/two-window/greeting flows are store/panel fixtures because no browser E2E runner is checked in. |

- The gate pins cover both a seeded post-flush tail and a timed-out outer block that releases a complete inner opener; Phase 1B added the provider-split integration and TMP-to-DB SSE coverage.
- Phase 1A added the storage-level parent/backfill fixtures in `storage/chatlog_parents_test.go`; Phase 2A/2B own the client placement fixtures in `webui/app/src/state/chat-sync.test.ts`, `current-turn-panel.test.ts`, and `chat-history.test.ts`.
- The default suite passes: `go test ./src/chat` and `go test ./src/httpapi` (the guided prompt fixture was refreshed in Phase 5).
- Phase 3 added `TestSelectCurrentCandidateUpdatesSameRow`, `TestBlankPromptRegenerationNoDuplicate`, `TestHistoryEventsOnEditAndDelete`, and `TestSyncSnapshotGreetingDraft`; the webui suite covers the prompt bar Stop states and the in-panel greeting/slot DOM.
