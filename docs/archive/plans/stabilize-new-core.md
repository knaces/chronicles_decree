# Stabilize the New Core - Implementation Plan

> **Status:** archived 2026-11-30. Landed record: frozen history, not current
> behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked box, or
> deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

Scope: the follow-up work after D-060/D-061/D-062 (party generation + ScrollCache identity).

## Context

The new party/universe generation and per-identity ScrollCache path is working and was verified live through NanoGPT:

- single party: party reply reported a cache read;
- multiple party: grouped party and universe reaction reported cache reads;
- short format: separate cache entry, provider did not report hits at the small test size;
- `target_window` / `working_tokens` / `prompt_cache_key` / `previous_response_id` are exposed.

What remains is the "make it predictable and debuggable" layer: bounded lore, exact request capture, stable draft/tail behavior, and branch integrity.

## Scope

### In scope

- D-063 - baked-reference size cap.
- D-064 - manual compression of lore entries.
- Exact provider request payload capture (opt-in) and the Turn details Payload tab.
- Placeholder drafts for reserved party/universe slots.
- Optimistic user post and terminal cancel behavior.
- D-059 - Thinking tab in turn/draft details.
- D-058 - keep the committed original visible during swipe/regeneration.
- D-049 - branch clone atomicity for lorebook rows and image assets.

### Out of scope

- D-052 generic instruction/parse framework, D-053 guided generation, D-056 expressions, D-054 dice.
- D-031 retrieval/websearch, D-038 chat sharing, D-020 backup UI, D-005 TTS.
- UI foundation items (D-002, D-025, D-026, D-047, D-048) and tooling items.

## Workstream 1 - Lore budget and manual compression (D-063/D-064)

### 1.1 Data model

- Add to `lorebooks.Spec`:
  - `Compressed string` (`json:"compressed,omitempty"`) - optional pre-compressed text.
  - `CompressedAt int64` (`json:"compressed_at,omitempty"`) - metadata only.
  - `CompressedModel string` (`json:"compressed_model,omitempty"`) - optional provenance.
- Add the same fields to `lorebooks.Entry`; keep `Description` for trigger matching and add:
  - `EffectiveText()` returns `Compressed` when non-empty, else `Description`.
- `Spec()` emits the new fields so all homes (user, universe, chat, character entries) round-trip them without a DB migration (the `lorebook` table stores JSON `config`).
- Character `description`/`notes` are `character.Entry`; add `Compressed` there too if the UI work is small, otherwise document as a follow-up. The `lorebook-entry-editor` already renders `CharacterEntry` as `content`; the same compressed textarea can be reused.

### 1.2 Settings

Add `scroll.lore`:

```jsonc
"lore": {
  "max_tokens": 12000,   // hard ceiling; 0 = only percentage
  "max_percent": 25,     // % of target_window; 0 = only tokens
  "compress_rate": 0.65  // default rate for the preview action
}
```

- Effective cap = the smallest non-zero of `max_tokens` and `max_percent% of target_window`.
- Safeguards: percent 0-80, tokens 0-64000, rate 0.1-0.9.
- Add to `defaults.Scroll`, `MergeScroll`, `applyFallbacks`, `templates/defaults.json`.
- Profile-level settings in Settings -> Profile -> Scroll cache, matching the other scroll knobs. `PUT /user` already invalidates open engines; profile changes rebuild.

### 1.3 Baked cap rendering

- Add `lorebooks.RenderBakedLimit(entries []Entry, count func(string) int, maxTokens int) (text string, used int, dropped []string)`.
  - Keep the existing group/priority/id sort and `[G#,R#]` tags.
  - **Priority is the inclusion order.** Lower numeric priority is kept first; equal-priority entries may appear in any stable order.
  - Prefer `EffectiveText()`.
  - Honor `IgnoreBudget`: always include those entries; if they alone exceed the cap, return a warning and the over-cap text.
  - Otherwise include entries in priority order until the next one would exceed the cap; collect dropped names (lowest priority dropped first).
- Trigger evaluation stays OR-based (any matching method fires); priority controls rendering/inclusion and drop order, not whether an entry can trigger.
- `scroll/contributors.go` (`contributeLorebook`):
  - Use `RenderBakedLimit` with the connection counter and `scroll.lore` cap.
  - Store `e.loreBakedTokens`, `e.loreDropped`, `e.loreCapWarning`.
- `scroll.Payload` metadata:
  - `lore_baked_tokens`, `lore_budget`, `lore_dropped`, `lore_warning`.
- Context inspector:
  - Show baked tokens / cap and a warning when entries were dropped or `ignore_budget` overflowed.

### 1.4 Manual compression (preview -> accept, non-destructive)

- The editor must never overwrite the entry text automatically.
- `lorebook-entry-editor` gets:
  - A "Compress preview" action.
  - A preview pane showing the compressed candidate (and a clear "accept" / "discard" pair).
  - A collapsible "compressed text" textarea for manual edits after accepting.
  - "Clear compression" to return to the original text.
- Preferred path: **client-side preview** using the browser compressor worker (reuse the existing ONNX adapter; add a `compressText` request/response to the worker). This shows the result immediately and keeps it local until the user accepts.
- Fallback path: **server-side preview** via `POST /lorebook/entry/compress/preview` with `{text, rate}`; it returns the compressed candidate and does **not** write. Used when the browser worker is unavailable.
- Accept writes `Compressed`/`CompressedAt`/`CompressedModel` through the normal entry update. Discard leaves the stored entry untouched.
- `lorebookmgr` gains `PreviewCompress(ctx, text, rate)` and `SetCompressed(ctx, target, name, text)` (or an update with the fields).
- Scroll subscriber:
  - Treat an accepted compression change as a full rebuild, not an append. The old baked text must be replaced, not amended with `(Updated)`.
- Matching remains on the original `Description`; rendering uses `EffectiveText()`. This preserves trigger semantics.
- `compress_rate` in `scroll.lore` is the preview default; the editor may expose a local rate control.

### Tests / acceptance

- `RenderBakedLimit`: cap, dropped names, `ignore_budget`, compressed preference, group/tag order.
- Compression route with a fake compressor; notify action forces rebuild; missing compressor is a clear error.
- Scroll payload metadata and context warning.
- Manual edit round-trip through all three homes.
- Acceptance: baked block never exceeds the cap unless `ignore_budget` forces it; a warning is visible; compressed text is used when present.

## Workstream 2 - Exact provider request capture

### 2.1 Storage

- `storage.PromptMeta`:
  - `Request json.RawMessage` (`json:"request,omitempty"`).
  - `RequestBytes int` and `RequestTruncated bool` for diagnostics.
- The request is the provider body, not auth headers.

### 2.2 Capture

- Export `api.BuildBody(rc, msgs, opts) map[string]any` that dispatches through the protocol registry (`protocolFor(rc).Body`).
- `chat.promptMetaFor`:
  - Read `user.config.debug.store_payload` (bool, default false).
  - When enabled, marshal the body and store it if under 1 MiB; otherwise set `RequestTruncated`.
- Draft prompt metadata carries the request; commit copies it onto the turn.
- Keep the existing prompt metadata behavior when disabled.

### 2.3 UI and cleanup

- Settings -> Debug: "store exact request payload" checkbox (and a note about DB size), plus a **clear stored payloads** action with confirmation.
- `turn-detail` Payload tab:
  - Render `prompt.request` as pretty JSON.
  - Empty state explains the opt-in setting.
- Draft details use the same tab via `&draft=`.
- Cleanup:
  - `DELETE /chats/{id}/payloads` strips `prompt.request` from every turn and draft in the chat and returns the cleared count.
  - Optional retention: `user.config.debug.payload_keep` (0 = keep all, N = keep the newest N generated turns/drafts). If omitted, no automatic pruning.
  - The browser Debug preview remains the default, non-persistent path.

### Tests / acceptance

- Capture enabled/disabled; size cap; commit copies; draft detail.
- Clear route removes requests from turns and drafts without touching text/metadata.
- Acceptance: with the option on, every generated turn/draft exposes the exact body; with it off, the tab shows the opt-in hint; clearing removes stored requests.

## Workstream 3 - Draft/tail correctness

### 3.1 Placeholder drafts for reserved slots

- Add `Pending bool` to `chat.DraftState` and `storage.TurnDraftRecord`.
- Chat schema v5 migration: `ALTER TABLE turn_draft ADD COLUMN pending INTEGER NOT NULL DEFAULT 0`.
- Party engine:
  - Create a pending placeholder before each reserved member/group/universe call.
  - Clear `Pending`/fill text on the first delta or completion; delete on error/cancel.
- Commit path:
  - Skip pending or empty variants when finalizing a group.
- UI:
  - Render pending boxes with owner/name and "generating" (no empty carousel).
  - This removes the current "row appears only after first delta" jump.
- Tests: ordering, commit skip, error cleanup, reload recovery.

### 3.2 Optimistic user post

- `store` helpers: `addOptimisticTurn`, `reconcileOptimisticTurns`, `dropOptimisticTurn`.
- `reply-runtime.ts` submit path:
  - Insert a negative-ID user turn before `streamReply`.
  - On `onStart`/`onDone`, reconcile with the server's real user turn.
  - On error/cancel, remove it and keep the existing prompt-draft restore.
- History/tail render the optimistic row; no duplicate after refresh.
- Tests: pure store reconciliation, error/cancel cleanup.

### 3.3 Terminal cancel

- Split the live turn card from the active-jobs list in `generation-queue.ts`.
- Hide the cancel affordance once the main stream is complete and only party phases remain; keep per-job cancel for party/universe rows.
- Tests: queue label/visibility helpers.

### 3.4 D-059 Thinking tab

- Add a `thinking` tab to `turn-detail`.
- Committed turns: `turn.meta.extra.reasoning`.
- Drafts: `draft.reasons[draft.index]`.
- Empty state: "No thinking recorded".
- Tests: committed and draft rendering.

### 3.5 D-058 swipe keeps the original visible

- Capture the committed turns for the group before starting a swipe (`last-reply` local map keyed by group ID).
- Render the captured original as a read-only "original" box above/beside the draft carousel while the variant generates.
- Clear the capture when the group commits/cancels or the draft group disappears.
- Keep the current "drafts replace committed turns" behavior for normal regeneration after the new variant lands.
- Tests: pure capture/prune helper; component test for the original box.

## Workstream 4 - Branch clone atomicity (D-049)

### 4.1 Problem

`BranchSession` currently commits settings/roster in one transaction, then copies turns, chat lorebook rows, state rows, and image rows/files through separate paths. A failure or crash can leave a partial branch.

### 4.2 Design

- Add `storage.CloneChatBranch` (or `InitChatBranch`) that inserts, in one transaction:
  - settings, party roster, state notes, remapped turns, chat lorebook rows, and image rows.
- Copy chat lorebook rows from the source chat DB within that transaction instead of `lorebookmgr.PutBook`.
- Media files:
  - Before the transaction, copy the selected assets to their final destination paths and record the copied paths.
  - Run the DB transaction.
  - On failure, roll back and delete the copied files plus the destination chat.
  - On success, commit; media files are already in place.
- Emit lorebook/scroll notifications only after commit.
- Optional follow-up: startup sweep for unreferenced media files (not required for this phase).

### Tests / acceptance

- Force a failure during lorebook copy and image copy; assert no destination chat and no rows.
- Successful branch copies settings, roster, state, turns, lorebook, and images.
- Acceptance: branch DB state is all-or-nothing; media files are compensating.

## Sequencing

1. **Sprint A - Lore controls:** D-064 data model + compression route/UI; D-063 cap + payload metadata + context warning.
2. **Sprint B - Observability:** exact payload capture + Payload tab; Thinking tab; terminal cancel.
3. **Sprint C - Tail stability:** placeholder drafts (schema v5); optimistic user post.
4. **Sprint D - Swipe + branch:** D-058 original visibility; D-049 branch transaction.
5. **Finish:** docs/deferred/temporary-code updates, `scripts/check.ps1`, live NanoGPT smoke test.

## Resolved decisions

1. **Baked cap:** default `max_percent=25` of target window plus `max_tokens=12000` ceiling; effective cap = min(non-zero). Fully configurable in Settings -> Profile -> Scroll cache, like the other scroll settings.
2. **Priority:** baked/transient rendering and cap inclusion follow priority (lower numeric first). Equal priority may use any stable order. Dropped entries are reported; `ignore_budget` entries are always included and warn if they alone exceed the cap.
3. **Manual compression:** preview first, then accept. The editor shows the compressed candidate and a clear accept/discard choice; nothing is written until accept. Client-side browser compression is preferred; a server-side preview route is the fallback. Both are non-destructive.
4. **Exact payload:** opt-in, 1 MiB cap, stored on turns and drafts, with a clear action and optional retention. The browser Debug preview remains the default non-persistent path.
5. **Branch atomicity:** one DB transaction for settings/roster/state/turns/lorebook/images; media files copied before commit with compensating cleanup; no startup orphan sweep in this phase.

No open questions block Sprint A. Implementation can start with the lore data model + preview/accept compression, then the cap and payload warning.

## Risks

- Baked cap changes prompt content and cache prefixes; expect rebuilds and possibly different model behavior.
- Compression must not change keyword/BM25 matching; keep matching on `Description`.
- Placeholder drafts require a schema migration and commit-path changes.
- Exact payload storage can grow the DB; keep it opt-in and capped.
- Media files cannot join the SQLite transaction; crash safety is "no partial DB, possible orphan files".
