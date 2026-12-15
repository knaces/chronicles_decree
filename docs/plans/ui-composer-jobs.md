# Composer, turn actions, jobs, notifications (P3B / D-167)

**Status:** APPROVED (2026-12-11; [ui-integration-lock.md](ui-integration-lock.md) I-05/I-36/I-38). Implementation is authorized phase by phase per [ui-refactor-roadmap.md](ui-refactor-roadmap.md); B2 ships with D-169 server S2/S3. This page does not authorize an ad-hoc code change outside those phases.

**Session:** P3B of [ui-refactor-roadmap.md](ui-refactor-roadmap.md). **Design contract:** [ui-design-spec.md](ui-design-spec.md) 2.1-2.2, 2.5-2.6, 3.7, 4.2, 4.8, 4.10, 4.11. **Turn model:** [chat-turn-flow-position.md](chat-turn-flow-position.md) 6.1 (M-1..M-21), 6.2 (R1-R6), 6.3 (O-7), 6.4 (F3, F10, F19, F24). **Consumes:** [ui-chat-stream.md](ui-chat-stream.md) 1, 3, 5, 8, 9; [ui-foundation.md](ui-foundation.md) 9, 13.2, 13.3, 13.4.

**Produces:** this page only. No code. P3A owns turn projection, cards, and scroll; P2 owns the shell, menu registry, dialogs, and the dock shell. This page owns the composer, the send controller, the draft, `ReplyJobState`, the job store, the job surfaces, and the R1-R6 entry points.

---

## 1. Goal and gate

One composer that never loses input, one job state that every surface reads, and six turn actions where the destructive half is always confirmed and never a primary.

**Exit gate (all four must be demonstrable before this plan is signed off):**

| # | Gate | Proof |
|---|---|---|
| G-1 | No lost draft | draft survives chat switch, reload, dispatch failure, pre-seal stop, and offline; the one accepted exception is a simultaneous dual-window edit, which is last-write-wins by design (C-8) |
| G-2 | One job state | one `job-store`; no `generation`, `activeJobs`, `partyJobs`, `queue`, or component-local status field survives (C-11, C-12) |
| G-3 | T0 actions never overflow at 320/480/640 | width table in 5.13.3 plus `composer-t0-*` / `turn-t0-*` tests |
| G-4 | Stop is always reachable | the composer required slot, the live tail, every covered-row menu, and every job card render a stop (5.13.4) |

## 2. Scope and non-goals

**In scope:** composer anatomy and both rows; textarea autosize; keyboard and IME; slash menu and quick-action chips; token meter; connection picker; mode menu; starred and overflow; per-chat draft on zustand persist; send controller and idempotent dispatch under M-6/F19; Stop & Send and the queued rule; `ReplyJobState`; the single job store; the right-rail feed, dock cards, and terminal toasts; R1-R6 entry points, confirm copy, coverage disablement, and the shared `MenuAction[]`.

**Non-goals:**

- No turn projection, boundary card, tail group, placeholder, variant rendering, scroll pinning, or virtualization (P3A).
- No server schema, no new endpoint, no new job table, no notification storage.
- No editor shell, save model, dirty baseline, or settings IA (P4A); no collection or guided surfaces (P4B).
- No new splitter (the vertical composer splitter is retired), no custom menu, dialog, toast, lightbox, or virtualizer.
- No TTS, no drag-to-dock, no mobile bundle.
- No rewrite of the model: R1-R6 are the only turn mutations this page may call.

**Dependencies and their gate.** Each is a hard prerequisite owned by D-169, not something P3B may stub:

| Dependency | Owner / gate | What P3B needs | Until the S phase lands |
|---|---|---|---|
| Bound user row after payload dispatch (M-6) | D-169 S1 | the send controller's seal signal | seal on the first `start`/`delta` or a terminal state; the fallback is a client guard, not a ship path |
| Destructive `regenerate(after_turn_id, stages)` | D-169 S3 (landed) | R2/R3/R4 delete-then-generate | satisfied: one primitive, entry mask, no in-place path |
| M-21 refusal on edit/delete/move | D-169 S2 | server-side 409 | the UI guard plus single-flight holds; B2 does not exit without S2 |
| Candidate delete endpoint (`DELETE /sync/slots/{slot}/candidates/{id}`) | D-169 S3 (landed) | R6 on an unselected candidate | satisfied: buffer transaction, `{index,total}`, full reset event |
| `pending` derivation from the active generation (M-18) | P3A | nothing; P3B supplies the job | - |

## 3. Verified current state (anchors, 2026-12-11)

| Area | Today | Consequence |
|---|---|---|
| Composer shape | one flex row: drop-up menu + Starred + textarea + Send (`prompt-bar.ts:553-622`); two-row grid only under 560 px text width (`:150-187`) | rebuild as two rows at every width (C-1) |
| Textarea | fixed host height 150 px (`state/layout.ts:17-22`), no autosize, vertical splitter (`chat-workspace.ts:358-367`), `PROMPT_MIN/MAX 70/420` | autosize 1-8 rows, 30dvh cap, splitter deleted (C-2) |
| Send path | `dispatchSend` clears `_text` **before** the network call (`prompt-bar.ts:437-443`) | explicit attempt that restores on a pre-seal failure (C-8, C-9) |
| Optimistic row | `store.addOptimisticTurn(text)` writes `ChatTurn{id:-Date.now()}` before the POST (`reply-runtime.ts:158-160`, `store.ts:249-265`) | removed; F19 requires no composer-authored row (C-9) |
| Draft | `store.promptDraft` one-shot mailbox (`store.ts:86,233-242`); element field `_text`; not per chat; no persistence | new per-chat draft store (C-8) |
| Token meter | none in the composer; budget bar above history (`chat-workspace.ts:349-353`) | `POST /tokens` debounced 300 ms (C-5) |
| Connection | activity rail only (`activity-panel.ts:108`); never disabled during a job | composer row 2, disabled while a text job runs (C-6) |
| Mode | no mode control; `/image`, `/img`, `/party`, `/db`, `/search` are text tokens (`commands.ts:325-337`); no continue/impersonate kind | mode menu bound to real kinds only (C-6, A-1) |
| Keyboard | Enter sends unless coarse pointer (`state/viewport.ts:35-37`); no Ctrl/Cmd+Enter; no IME guard | full matrix + IME guard (C-3) |
| Stop | `CancelKinds = reply/regenerate/continue/party`; confirm via `composerPrefs.confirm_cancel`; streamed text disappears (`generation-control.ts:6-21`, `reply-runtime.ts:376-386`) | keep kind filter, add the queued rule and M-18 copy (C-10) |
| Job state | five copies: `store.generation`, `store.activeJobs`, `ReplyRuntime.attachedJobId`, `store.partyJobs`, `store.queue`; component mirrors in `generation-queue`, `last-reply`, `party-manager`, `status-bar` | collapsed into one store (C-12) |
| Job polling | 5 s timer lives in `generation-queue` (`:80-89`) and stops when the rail unmounts | shell-level poller + focus refresh (C-12) |
| Notifications | activity rail only; no feed, badge, dock, or job toast; completions are silent | one feed + dock + terminal toasts (C-14) |
| Turn actions | tail actions always at `opacity .55`, no copy, no candidate control; "swipe" calls regenerate (`last-reply-views.ts:81-88`) | action model split into R1 vs R2 (C-13, A-2) |
| Regenerate | destructive `regenerate(after_turn_id, stages)` (`chat/regenerate.go:175`); entries R2-R5/F23/F5, no in-place path, new rows at `1/1` | R2-R4 map to the entry table; the confirm names the cascade |
| Delete | a boundary delete is bounded `[position, nextBoundary.position)` and every delete publishes `history_delete` before the close (`chat/turns.go:197`, `storage/chatlog_delete.go:255`) | local turns refetch on `history_delete` (C-16) |
| Coverage | no per-row "active generation" predicate anywhere; tail actions gated by a global `_streaming` | `selectCoverage` in the job store (C-13) |

## 4. Reused primitives, libraries, and endpoints

No new dependency. Everything below exists today or is already contracted by P1/P2.

**Three storage planes, never mixed:**

| Plane | Owner | Contents | Limits |
|---|---|---|---|
| Server per-UI profile state (`ui_state`) | P1 `UIStateClient` + one store per row | `theme/active`, `layout/shell`, `tabs/rails`, `windows/*`, `surfaces/*`, `prefs/*` | [ui-state-store.md](ui-state-store.md) 10: 65,536 rows and 8 MiB per UI, 64 MiB per profile; abuse guards, not budgets |
| Browser-local cache (`zustand/persist`) | P2 F-18a / this page | draft text, session-only UI state | browser origin quota only; no server cap, no `ui_state` row |
| Server domain data (Query) | P3-P5 | chats, turns, jobs, images, quick replies | server schema, no UI-state cap |

- The draft is plane 2. It must not be described with plane-1 numbers, and it must not be written to `ui_state` (a draft is not profile configuration).
- The job store is plane 2 (presentation state) derived from plane 3 (server `JobView`/`ImageView`). No job status is stored on the server for the UI.

| Need | Reuse |
|---|---|
| Buttons, menus, popovers, tooltips, chips, badges, progress, skeletons | Mantine 9.9.1 core (P2 theme) |
| Overflow measurement | `OverflowToolbar` (`ui-foundation.md` F-09); `required` group never overflows |
| Kebab and right-click parity | `MenuAction[]` + `useSurfaceMenu` (`ui-foundation.md` 10) |
| Destructive confirm | `confirm({...})` (`ui-foundation.md` 13.2) |
| Dock shell | `JobDockShell` (`ui-foundation.md` 13.4); P3B supplies items and store |
| Feed empty/error states | `EmptyStateBlock`, `ErrorBlock` (`ui-foundation.md` 13.1) |
| Toasts | `@mantine/notifications` mounted by P2; toast `id = job.id` gives native dedupe |
| Shortcuts | P2 `KeyScope`; `Ctrl+J` toggles the dock, `Esc` stays with the overlay stack |
| Client state | `zustand/vanilla` (P2 F-18) + TanStack Query for server data |
| Draft persistence | `zustand/persist` over `localStorage` (P2 F-18a); browser-local, no server write |
| Token count | `POST /tokens {text, texts[], connection_id}` -> `{tokens, encoding}` (`server/src/httpapi/token_routes.go:30-63`); read-only, no provider call, no prompt build |
| Chat mutation calls | `POST /chats/{id}/reply|regenerate|continue|party/generate|images|db`, `PATCH|DELETE /chats/{id}/turns/{id}`, `POST /chats/{id}/turns/delete`, `POST /chats/{id}/sync/slots/{slot}/select`, `DELETE .../candidates/{id}` (after C-2) |
| Job calls | `GET /chats/{id}/jobs?state=active`, `GET /jobs/{id}`, `POST /chats/{id}/jobs/{jobId}/cancel`, `POST /chats/{id}/jobs/clear`, `POST /chats/{id}/jobs/cancel-active` |
| Job stream | `attachJob` event names: `queued`, `snapshot`, `start`, `reasoning`, `delta`, `retract`, `done`, `party_*`, `throttled`, `cancelled`, `job_done`, `error` (`api/sse.ts:366-442`) |
| Image result data | `ImageView.url` / `status`; the job list carries no thumbnail (`types-jobs.ts:24-47`) |
| Profile preference | `composer.confirm_cancel` via `PATCH /user` (`state/composer.ts:4-25`, `state/profile.ts:170-196`); default `true` |

### 4.1 Job wire contract (verified 2026-12-12)

Read from live `server/src`; P3B binds to these and may not invent a name or a field.

| Fact | Value | Consequence |
|---|---|---|
| Stream | `GET /chats/{id}/jobs/{jobID}/events`, replay via `?after=`/`Last-Event-ID`, handler filters to one job id | `job-stream.ts` subscribes per live job; feed completeness comes from the 5 s snapshot poller, not from one stream |
| Events | `queued, start, delta, reasoning, done, party_start, party_delta, party_reasoning, party_done, party_error, retract, party_retract, error, cancelled, job_done, throttled, snapshot, image_start, image_done, image_error` | one reducer owns these names; `snapshot` is synthetic on subscribe; `writeJobEvent` omits `JobEvent.Chars`, so a retract arrives without a count |
| Field split | `JobView.state` = `queued|running|done|error|cancelled`; `JobView.phase` = nine display strings (`queued, starting, streaming, party, universe, done, error, cancelled, cancelling`) | `JobPhase` maps from `state` only; `phase` becomes `phaseLabel` and is never a stored phase |
| No `request_id` | sent in the submit body and used as the server dedupe key, absent from `JobView` and every event | `attempt:<requestId>` cannot reconcile by id; correlate by chat scope (one live attempt per chat) and keep the id client-side for error copy (C-11) |
| `turn_id` | `JobView.turn_id` numeric and omitted for a plain reply; event `turn_id` is a string | coverage parses both; 0/absent means no target, correct for reply |
| `queue_position` | recomputed only inside `list()`; `viewLocked` copies the last value | advisory only; never derive a position from one `GET /jobs/{id}` |
| Coverage | no server `rangeStart`/`live`; `ChatSyncSnapshot.jobs` carries active `JobView[]`, sync slots carry `target_id`/`job_id` | `selectCoverage` derives `live` from active text-kind jobs and `rangeStart` from the boundary the client already tracks; label it client-derived |
| Cancel | `POST /chats/{id}/jobs/{id}/cancel` -> `204`, else `404 not_found`; `jobs/clear` and `jobs/cancel-active` -> `{cancelled:n}` | no optimistic removal; the record moves on the event or the snapshot |
| Retention / list | `GET /chats/{id}/jobs?state=active` -> `{jobs}` (only the literal `active` filters); active + newest 50 finished retained | the store's 200-record cap is client-side; the server may hand back fewer |

`webui/app-react/src/chat/data/wire.ts` already mirrors `JobView` 1:1 (`:125-147`) and `JobState` exactly (`:123`); it has no job-event typings, so the event union is added by P3B next to the existing sync union.

## 5. Decisions owned by this page

### 5.0 Design logic: the UI is a command interface

| Principle | Consequence |
|---|---|
| The server is the controller. It owns the turn lifecycle, the user row, provider retries, and every persisted fact. | The composer sends one command and renders what comes back. It never authors a row, a position, a retry, or a status outside the job store. |
| The browser-server link is transport, not a user action. | SSE reconnects automatically with backoff and resumes by `after`/`epoch`; a failed command is re-sent with the same `request_id`, which the server already dedupes. No transport "Retry" button exists. |
| A draft is short-term intent, not data. | Persisted only as a convenience through `zustand/persist` to `localStorage`, never sent to the server, never versioned by hand, and expired on its own. |
| Serial operations forbid concurrent commits. | The reply composer is serial: while a job is queued or running, Send is disabled and Stop is the only commit-adjacent action. Multi-request surfaces (guided, image batch) use the same job store with their own N-up controls. |
| Frequency decides placement. | Send/Stop sit in a required group; everything else may overflow but never disappears. |

Purpose check. Each major decision is judged by whether it serves the job and matches ordinary chat/job UX, not by what is easiest to draw:

| Decision | Standard practice | Why it is logical here |
|---|---|---|
| Two rows, commit pinned right | Slack, Teams, ChatGPT, Claude | long-form writing needs a large input and an always-reachable commit |
| Autosize with a cap, no splitter | chat composers | the splitter turned the composer into a layout problem; content height is the correct model |
| Enter sends on fine pointers only | Slack, Teams | desktop sends fast; touch Enter must be a newline because the on-screen keyboard has no Shift |
| Per-chat draft, cleared on 2xx | every chat app | sending is a commitment; a draft is what existed before the commitment |
| No optimistic row | server-authoritative UIs | the optimistic row is the F19 defect: it cannot be sealed, moved, or deleted correctly |
| Disabled Send during a serial job | ChatGPT, Claude streaming | a second send cannot be serialized without inventing a queue the server does not have |
| Feed + dock + focused toast | IDEs, job runners | background work must stay visible without stealing focus |
| Retry is a new command, not a button | server/controller model | a destructive regenerate must be deliberate; transport retries are automatic and invisible |

### C-1 Composer anatomy: two rows, one required group

```text
+--------------------------------------------------------------------------+
| COMPOSER (raised surface, 1px top border, --ui-chrome-z, no wrap)          |
| row 1  [TokenMeter] [Textarea flex:1 min-width:0] [Send|Stop]  required   |
| row 2  [Mode] [Connection flex:1 max 20rem] [QuickActions flex:2]         |
|        [Starred] [Overflow]                                               |
+--------------------------------------------------------------------------+
   above:    inline send Alert | draft-recovery Alert | slash Popover
   measured: --ui-dock-offset  <- this composer's height (closes foundation Q-1)
```

- Row 1 is a `required` group per P2 F-09: the token meter and the send control never enter an overflow menu at any width. The textarea takes the remaining space with `min-width: 0`.
- Row 2 is the `OverflowList` group, in priority order: mode, connection, quick actions, starred, overflow. Mode, connection, starred, and the overflow trigger render as icon targets down to 320 px (5.13.3's "4 icons + 1 chip + overflow"); the quick-action chips are the group that collapses, and the trigger always renders.
- The composer is a sibling of the stream, not a sticky overlay inside it. It owns no scrolling except the textarea's own overflow past 8 rows.
- One filled primary per region: the send control is the only filled button in the composer. Mode, connection, starred, and overflow are `ActionIcon` tiers.
- The composer measures itself with a `ResizeObserver` and is the **only writer** of `--ui-dock-offset`'s value on the shell root (P2 declares the variable and its fallback; nothing else sets it). Runtime only, never persisted. The dock adds its own 12 px margin.

### C-2 Textarea: autosize, no splitter

- `rows={1}`; a `useAutosize` hook measures `scrollHeight` after input and on draft restore, then sets the inline height. Clamp: `1..8` rows and `max-height: min(30dvh, 8 rows + padding)`.
- Past the clamp the textarea scrolls internally (`overflow-y: auto`). That is an input, not content; the stream rule (one scroll owner) does not cover it.
- `resize: none`. No vertical splitter, no drag handle, no persisted `prompt_h`. `layout.promptHeight` is ignored; P1's migration already drops it (`ui-foundation.md` 7.2).
- Height recomputes on: input, draft restore, connection badge change, window resize, and shell class change. It never animates under reduced motion.
- Empty chat: one row. A restored multi-line draft: sized to content up to the cap, without scrolling to the caret on mount.

### C-3 Keyboard and IME matrix

| Pointer / state | Enter | Shift+Enter | Ctrl/Cmd+Enter | Esc |
|---|---|---|---|---|
| fine, commit available (`Send` or `Stop & Send`) | commit | newline | commit | close slash; else leave the textarea |
| fine, commit unavailable (empty draft, `queued`, reconnecting) | newline | newline | no-op | same |
| fine, `running` with an empty draft | newline | newline | no-op | same |
| coarse | newline | newline | commit when available | same |
| any, IME composing | newline (native) | newline | newline (native) | native composition cancel |
| any, slash menu open | insert suggestion | newline | commit | close menu, keep focus |

- One `commit()` decision function, used by the key handler and the button. It reads `canSend`, `mode`, `replyJob.phase`, and `draft.text`, and returns `send`, `stop-and-send`, or `none`.
- **Enter never stops.** Stop is click-only (or `Stop & Send` when text exists). A stray Enter must not cancel a generation; only the explicit "Stop & Send" path may do that, and it follows the confirm preference.
- **A disabled commit never swallows Enter.** When Send is unavailable for a transient reason, Enter inserts a newline, so the textarea always behaves like a textarea.
- `Ctrl/Cmd+Enter` runs the same `commit()` decision; it never sends an empty draft and never stops.
- IME guard: `event.nativeEvent.isComposing === true || event.keyCode === 229` -> return before any branch. The composition candidate window must not move.
- `event.repeat` is ignored. `commit()` is guarded by `phase !== 'dispatching'`, so double submit is impossible by construction.
- Slash-menu keys are handled first and never fall through to send (today's bug: Enter both inserts and sends when a suggestion is open).
- `Ctrl/Cmd+Enter` is registered in `KeyScope` as an editable-scope-allowed shortcut (spec 4.8).
- No shortcut fires while a dialog owns focus. Destructive confirms (R2/R4/R6) focus Cancel; the Stop & Send confirm focuses its confirm button, because the user already expressed that intent.

### C-4 Slash menu and quick-action insertion

- Opens on `/` at the start of the draft or after whitespace, with a single token; closes on space, Esc, blur (100 ms), or a successful insert.
- Sources: `commandSuggestions` (static `PROMPT_COMMANDS`: image, img, search, party, db, roll) then `quickReplySuggestions` (profile quick replies, max 8). Reimplemented in React over the existing API shapes; no new server route.
- Insertion is **at the caret**, replacing the `/token`, plus a trailing space, with the rest of the draft preserved. Today's whole-text replacement (`prompt-bar.ts:500-510`) is the defect this fixes.
- The menu never takes focus: `mousedown` is prevented, the textarea keeps the caret, `aria-activedescendant` + `aria-expanded` + `role="listbox"` are set, and `Enter`/`Tab` insert without sending.
- Quick-action chips are the same data as the menu, rendered as `Chip`-like buttons in row 2 with `insert-at-cursor`. Chips marked in `prefs.composer.sendImmediately` (a name list, UI-only) commit immediately through the same `commit()` path, so they inherit Stop & Send and the confirm.
- No per-quick-reply server flag exists and none is added; the send-immediately set is a UI preference (section 13, A-5).

### C-5 Token meter: draft tokens, debounced, non-blocking

- Source: `POST /tokens` with the draft text and the chat's connection id. One call per 300 ms pause, `AbortController` on the previous call, ignored if the draft changed again. Skip while the connection is unresolved.
- Cache: last 50 `(connectionId, textHash) -> tokens` entries in memory. A restored draft computes once as soon as the connection is known, then debounces.
- Display: `~N` with `4-6ch`; `warning` at 80 percent of `budget.mcw`, `danger` at 100 percent. Tooltip states "draft text only; prompt and history are excluded" plus `charged / mcw` from the last `BudgetReport`. Icon + count below 640 px container width; count only in the tooltip below 400.
- Never blocks send. Failure or timeout renders `-` with "token count unavailable" in the tooltip.
- No connection -> meter disabled with "choose a connection". No client-side tokenizer dependency is added.
- No per-keystroke server call: the 300 ms debounce is the contract, and a test asserts one call for a burst of keystrokes.

### C-6 Mode and connection

**Mode** is a one-shot send intent, not a persisted setting:

| Mode | Payload | Clears draft on | Boundary row? |
|---|---|---|---|
| Chat | `POST /reply {text, request_id}` | 2xx accept | yes, server-written after dispatch (M-6) |
| Image | `POST /images` | 2xx accept | no |

- Modes are exactly the plan kinds that **consume the draft text**: Chat and Image. Party takes no text (`POST /party/generate` has no prompt), so it stays a command/panel action and can never discard what the user typed; `db`, `search`, and `roll` are commands; `continue` is a turn action; `impersonate` has no engine and is not offered (A-1).
- **The draft text is the single source of send intent.** If it starts with a command token (`/img`, `/image`, `/party`, `/db`, `/search`, `/roll`), the command wins: the chip shows the parsed command and is read-only for that send; the text is **not** stripped, because commands carry arguments that a mode enum cannot express. The chip is selectable only for a plain draft, and selecting a mode never rewrites the text.
- A plain draft with a selected mode sends through that mode's endpoint. The mode resets to Chat after a successful accept and on chat switch, and it is retained after a definitive failure so the retry keeps the user's intent.
- **Connection picker:** shows connection name, model, and context size; writes `PATCH /chats/{id} {connection_id}` (the chat `SettingsPatch`; there is no `/chats/{id}/settings` route) and invalidates the session query `['chat',id,'session']`. Disabled while `replyJob.phase` is `queued` or `running` with the tooltip "Stop generation to change connection"; image jobs do not disable it. Missing/invalid connection shows a warning icon plus a "Choose connection" link to Settings -> Connections; send is blocked inline, never silently swapped.

### C-7 Starred, overflow, and what they may not contain

- **Starred** is an `ActionIcon` that opens the existing `chat-starred` surface (window kind owned by P5). P3B owns only the trigger and the focus return.
- **Overflow** is a `Menu` with exactly: Manage quick replies (route to Settings -> Quick Replies), Commands and macros (the command reference), and Confirm before stopping (a checkbox bound to `composer.confirm_cancel`). Order, icons, labels, and shortcut hints match the visible items; nothing in the overflow is a duplicate of a T0 action.
- Neither Starred nor Overflow may hold Send, Stop, the mode, or the connection. Those are visible at every width (G-3).
- The old drop-up menu (`prompt-bar.ts:265-320`) is deleted, not relocated. Every item it held reappears in the slash menu, the quick-action chips, the overflow, or a turn action.

### C-8 Draft: per chat, ephemeral, zustand-persisted

```ts
// src/chat/composer/draft-store.ts
interface DraftStore {
  activeChat: number | null;
  byChat: Record<string, { text: string; updatedAt: number }>;
  setText(chatId: number, text: string): void;
  clear(chatId: number): void;
  setActive(chatId: number | null): void;
}
export const useDraftStore = create<DraftStore>()(
  persist(
    (set) => ({ activeChat: null, byChat: {}, setText, clear, setActive }),
    {
      name: `chronicles.draft.${profileId}`,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({ byChat: s.byChat }),
      onRehydrateStorage: () => (state) => pruneDrafts(state),
    },
  ),
);
```

- One zustand store with the built-in `persist` adapter. No hand-written mirror, no subscribe/notify loop, no second cache (P2 F-18/R-1). `localStorage` is the storage because a popout window needs the same value; memory-only would break cross-window, which is the only reason to persist at all.
- **Storage plane:** browser-local only. No server copy, no `ui_state` entry, no server size cap, no server namespace. Server-stored UI state has its own abuse guards (rows per UI, bytes per UI, bytes per profile; [ui-state-store.md](ui-state-store.md) 10) and none of them constrains a draft; the only limit here is the browser's own origin quota, and a draft is a few KB.
- Lifetime is a convenience, not data: no per-entry revision, no schema beyond `persist`'s `version`. `pruneDrafts` drops entries older than 24 h and keeps the 50 most recent chats on hydrate; that is one function, not a schema. A `setItem` quota error is caught and the previous snapshot stays.
- Restore on mount, chat switch, reload, and popout open. Never autofocus on restore; place the caret at the end.
- Clear only in `settleSend` on a 2xx accept. A pre-seal failure or cancel restores the attempt text (C-9). A post-seal failure keeps the message in history and does not resurrect the draft.
- Cross-window: `persist` writes are last-write-wins; a `storage` listener calls `useDraftStore.persist.rehydrate()` for the other window (zustand does not do this by itself). A simultaneous edit of the same draft in two windows is an accepted draft-level loss, not a conflict dialog: the value is ephemeral by definition, and the tab/window single-instance rule (P1) already makes one composer per chat the normal case.
- Offline: Send is disabled with a one-line reason and the text is untouched. Drafts are not queued for later sending; the composer is a live command interface.
- Per-chat isolation is a hard invariant: switching chats swaps entries; no text ever leaks between chats.

### C-9 Send controller: the composer writes nothing

The composer is a reader/writer of the draft and a caller of one POST. It never creates a row, never assigns a position, and never writes stream state.

```ts
// src/chat/composer/send-controller.ts
type DispatchPhase = 'idle' | 'dispatching' | 'accepted' | 'sealed' | 'failed';
interface SendAttempt {
  requestId: string;              // crypto.randomUUID(), also sent in the body
  chatId: number; mode: 'chat' | 'image' | 'command';
  text: string; connectionId: number;
  dispatch: DispatchPhase; jobId?: string; boundaryTurnId?: number;
  transportTries: number;
  error?: { message: string; code?: string };
}
```

Flow:

1. `commit()` validates: non-empty (trimmed), mode allowed, connection present, transport up, no `dispatching`. Failure -> inline reason, text stays, no request.
2. Create `SendAttempt{dispatch:'dispatching'}` and one job record `attempt:<requestId>` with `phase:'queued'`. That record is what makes the dock and the composer show a pending job before the server answers.
3. `POST` the mode-specific endpoint with `request_id`. Transport failures (network, timeout, any 5xx) are re-sent automatically with the **same** `request_id`, up to 3 tries with backoff, within the server's dedupe window (verify its bound in Phase 1). The server dedupes by that id, so a retry cannot create a second job or a second user row. A 4xx is definitive and is not retried.
4. Definitive failure:
   - 4xx -> `dispatch:'failed'`, delete the provisional record (the server started nothing), keep the draft (it was never cleared), inline `Alert` with the server message and a copyable request id, focus the textarea. The user may send again.
   - 5xx exhausted -> **keep** the record as `error` with `phaseLabel='unconfirmed'`, because the server may have accepted one of the attempts even though every response was lost. Deleting it would let a resend create a duplicate generation. The card resolves on the next poll or is dismissed; the draft is still intact.
5. 2xx -> `dispatch:'accepted'`; the returned `JobView.id` replaces the provisional key in the same record (no second record). The draft clears here, once.
6. Seal (`dispatch:'sealed'`), first of:
   - a `role=user` row with `position > lastPositionAtSend` appears; or
   - the first `start`/`delta` arrives for this job. M-6 writes the row before any text can commit, so observed text implies the row exists; or
   - the job reaches any terminal state. A job that ran to completion must have written the boundary.
   - Image and command modes seal immediately on 2xx (no boundary row). A command attempt carries the typed command text so a failure can restore it.
   If none arrives within 10 s of accept, force seal and log a dev warning; the attempt is deleted either way so a stale attempt can never overwrite a later draft.
7. Pre-seal terminal failure or cancel -> the draft was cleared at accept, so restore `attempt.text` into the draft and delete the job record. If the user has typed again in the meantime, do not replace it: offer an inline `Insert` / `Replace` recovery chip.
8. Post-seal terminal failure -> the user row exists; nothing is restored; the turn shows the P3A error notice; repair is R2/R4/R5 on the turn, not a resend.

- `mode: 'command'` is the dispatch path for a leading command token, not a composer mode (C-6). The attempt records the command text so a failure can restore it.
- `SendAttempt` is **dispatch bookkeeping**, not job state: text snapshot, request id, transport tries, seal marker. It is never rendered, and no component subscribes to it. Every card and `ReplyJobState` reads `job-store` only; the attempt exists solely to restore text and to feed `usePendingBoundary`.

**F19 compliance:**

- `store.addOptimisticTurn` is deleted. No negative-id `ChatTurn` is created by the composer.
- The provisional boundary is a projection artifact: P3B exposes `usePendingBoundary(chatId) -> { requestId, text } | null` from the attempt; P3A renders it in the boundary slot only (its `optimistic-boundary-not-in-tail` test already assumes this). It returns null for Image and command dispatches, which have no boundary row. P3B assigns no position, id, or role.
- "Composer writes nothing" is asserted by a test: no `POST/PATCH` other than the send endpoints leaves the composer, and no `ChatTurn` is constructed in `chat/composer/**`.

#### 5.9.1 Transport: reconnect is baseline, not an action

The UI cannot function without the server, so the link is designed to heal itself and to say so quietly.

| Failure | Behaviour | UI |
|---|---|---|
| Job SSE drop | reconnect with exponential backoff (0.5, 1, 2, 4 s, cap 15 s), resume with `after` + `epoch`; if the ring cannot resume, the server sends `sync_snapshot` and the client rebuilds | one line in the job panel header ("Reconnecting..."), no toast, no modal |
| Chat-sync drop | P3A's sync client reconnects and emits `sync_snapshot` | the context-bar status dot, not a banner |
| Command POST transport failure | automatic re-send with the same `request_id` (server dedupe), 3 tries | the composer stays in `dispatching` with a subtle spinner; no error until the last try |
| Command POST definitive failure | 4xx, or 3 exhausted 5xx attempts | inline `Alert` with the server message and the request id; the draft is intact; Send is the retry |
| `409 busy` | another mutation holds the chat | inline "Generation in progress"; refetch; no retry loop |
| Long disconnect (> 30 s) | keep the draft, disable Send with "Reconnecting to the server..." | the composer, not a dialog |

- No retry button, no "offline queue", no background replay of user intent. The server is the controller; the UI re-establishes the channel and re-sends only a command that never received an answer.
- Reconnection must never clear the draft, drop a job card, or reset a scroll anchor.

### C-10 Serial commit, Stop & Send, and M-18 copy

| `replyJob.phase` | Draft | Primary control | Enter does | Rationale |
|---|---|---|---|---|
| `idle`, `error`, `cancelled` | empty | Send (disabled) | newline | nothing to send |
| `idle`, `error`, `cancelled` | text | Send | send | normal path |
| `queued` | any | Send disabled + Stop | newline | the message is not persisted yet; a second commit has nothing to serialize against |
| `running` | empty | Stop | newline (Stop is click-only) | spec 2.6; Enter must not stop |
| `running` | text | Stop & Send | stop then send, or confirm | F3 |

- **Send is disabled, not repurposed, while `queued`.** One commit control stays in place with a reason ("waiting for the server to start"), and Stop remains reachable in the required group. This is the standard serial-operation pattern; the earlier "Cancel queued" primary was a reinvention.
- **Stop & Send is never plain Send** while `phase === 'running'`. It uses a distinct treatment (danger-tinted outline, square stop icon plus the label), so the destructive half is visible.
- **Confirm vs Enter:** `composer.confirm_cancel` (profile setting, default `true`) decides. `true` -> Enter and the button both open `confirm({ title: "Stop and send?", body: "The current reply stops where it is and is kept as written. Your new message starts a new turn." })`. `false` -> both act immediately.
- **Ordering is explicit, not racy.** On confirm, the sequence is: cancel the live text job -> wait for its terminal job event (`cancelled`/`job_done`) or 5 s -> dispatch the new send. Without that wait the new POST can hit `409 busy` right after the user confirmed. If the wait times out, dispatch anyway and surface `409` as "still stopping", keeping the draft.
- Stop cancels text kinds only (`reply`, `regenerate`, `continue`, `party`), matching `generation-control.ts:6-11`. Image and entity-image jobs are untouched, and the tooltip says so.
- After a stop the interrupted turn is **complete, not broken** (M-18): the server writes the prefix at its reserved position, the placeholder is deleted, and nothing is marked. The composer adds no "stopped" or "partial" label; P3A renders the short text as an ordinary message.
- Cancelling while `queued` leaves no row (M-6 writes after dispatch), so the text can only live in the draft. The attempt restores it with a one-line notice ("Stopped before the message was saved; text restored").
- Multi-request work is not this composer's job. Guided generation and image batches create several jobs at once and use the job store's N-job support with their own controls (C-12); the reply composer never multiplexes.
- Stop is never hidden: the composer required slot, the live tail action row, each covered-row menu, and each live job card expose it (G-4).

### C-11 `ReplyJobState`: the single seam P3A consumes

```ts
// src/chat/state/reply-job.ts
export type ReplyPhase = 'idle' | 'queued' | 'running' | 'error' | 'cancelled';
export interface ReplyJobState { phase: ReplyPhase; error?: string; requestId?: string; }
export function useReplyJob(chatId: number): ReplyJobState;
```

| `phase` | Derivation from `job-store` | Extras |
|---|---|---|
| `idle` | no live text-kind job and the latest terminal is `done`, or none exists | - |
| `queued` | at least one live job with `phase === 'queued'` and none running | `requestId` of the earliest |
| `running` | any live job with `phase === 'running'` | `requestId` of the running job |
| `error` | no live job; latest terminal is `error`, regardless of dismissal | `error` string, `requestId` |
| `cancelled` | no live job; latest terminal is `cancelled` | `requestId` |

- `done` is a job-card state, never a `ReplyJobState` phase; P3A's `pending` is derived from `queued|running`, which keeps M-18 intact.
- `error`/`cancelled` are in-memory and are cleared by the next attempt or by reload (F10: "reload after either: the notice is gone"). **Dismissing the card does not clear them:** the card is a notification, the turn state is not. A user who dismisses the job card still sees the failed turn and can repair it.
- `requestId` is the client UUID from the POST body, retained after the server job id is known. It is the support handle shown in the composer error, the turn error, and the job card. No server change: the id already travels in every send body; the server does not need to echo it.
- **Single source:** `reply-job.ts` is a pure selector over `job-store`. It holds no state, no cache, and no subscription of its own. No component may read `job-store` for reply state directly, and no module may store a job phase outside `job-store`; the only other phase-shaped values are the derived `ReplyJobState.phase` and the non-rendered `SendAttempt.dispatch`. `ReplyJobState` is the only type P3A imports.

### C-12 Job store: one record, one reducer, one poller

```ts
// src/jobs/job-types.ts
type JobKind = 'reply' | 'regenerate' | 'continue' | 'party' | 'image' | 'entity_image';
type JobPhase = 'queued' | 'running' | 'done' | 'error' | 'cancelled';
interface JobRecord {
  id: string;                 // server job id, or attempt:<requestId> before the server answers
  requestId?: string;
  kind: JobKind; chatId: number | null; member?: number;
  phase: JobPhase; phaseLabel?: string;
  title: string; subtitle: string; thumbnailUrl?: string;
  queuePosition?: number; attempt?: number; maxAttempts?: number; retryAfter?: number;
  targetTurnId?: number;      // M-21 coverage input
  error?: string; networkIssue?: boolean;
  liveText?: string;          // last line, for the card subtitle only
  createdAt: number; startedAt?: number; finishedAt?: number;
  dismissed: boolean;
}
```

Store shape: `{ byId: Record<string, JobRecord>; order: string[] }`, newest first. One `apply(event)` reducer; components dispatch intents, never write records.

Sources, and the rule that keeps them one record:

| Source | Write | Rule |
|---|---|---|
| Send controller | `openAttempt(requestId, ...)` on dispatch | key `attempt:<requestId>`; replaced in place by the server id on `queued` |
| Job SSE (per-job route, `GET /chats/{id}/jobs/{jobID}/events`) | `applyJobEvent(frame)` | one reducer for all event names; the wire carries no `request_id` (section 4.1), so `queued`/`job_done` reconcile the chat's single live attempt by chat scope, not by id |
| `GET /chats/{id}/jobs?state=active` | `mergeSnapshot(views)` | upsert by id; a live record absent from the snapshot is fetched once with `GET /jobs/{id}` to learn the terminal state; a 404 closes it as `done` with `phaseLabel='unconfirmed'` and suppresses the success toast |
| `GET /jobs/{id}` | `mergeSnapshot([view])` | entity images and missed terminals |
| `image_start|image_done|image_error` | `applyJobEvent` | the frame carries `ImageView`; `thumbnailUrl` comes from `ImageView.url` |
| Chat images Query | read only | `thumbnailUrl` join by `job_id`; no second state |

- **N jobs by construction:** the store never assumes one job per chat. Guided generation and image batches create several records at once and read `selectFeed`/`selectCounts` with a scope filter. The reply composer is the only serial caller; it reads `useReplyJob` (one chat-scoped projection), not the whole feed.
- **Retention:** terminal records stay until dismissed, capped at 200 (oldest dismissed terminal dropped first). The feed renders at most 50. No expiry timer, no second store, no notification history on the server.
- **Polling:** one shell-level `useJobPolling(chatId)` (not a rail panel), 5 s while the document is visible and either a live record exists or the Notifications panel is open; plus refresh on `focus`/`visibilitychange`. This fixes "rail closed -> poll stops -> completion is invisible".
- **Cancellation intents:** `cancel(id)` calls `POST /chats/{id}/jobs/{id}/cancel`; `cancelQueued()` / `cancelRunning()` map to the existing clear/cancel-active routes. No optimistic removal; the record moves on the SSE event or the snapshot.
- **No duplicate state:** `store.generation`, `store.activeJobs`, `store.partyJobs`, `store.queue`, `ReplyRuntime.attachedJobId`, and the four component mirrors are deleted. `ui-image-gallery` and the library editors read the same store instead of their own 1 s pollers.
- **Coverage is a frontier, not an id list.** `selectCoverage(chatId) -> { live: boolean; rangeStart: number | null }`, where `rangeStart` is the position of the last boundary (or the live tail start). This is the only input to C-13's disabled state.
  - `live` is true while any text-kind job for the chat is `queued` or `running`.
  - A target is *inside the range* when `target.position >= rangeStart`.
  - Any destructive action that deletes forward from a position (R2/R3/R4/R5) is blocked whenever `live`, because at an older target it would also delete the live turn (M-17's cascade). R6/Edit/R1 block only when their target is inside the range.

### C-13 Turn actions: exactly R1-R6

#### 5.13.1 Action inventory

| Target | Always visible (T0) | Hover/kebab (T1) | Overflow (T2) |
|---|---|---|---|
| Boundary card (sealed) | Copy, Edit, Kebab | Branch, R6 delete turn, Details | Raw |
| Primary message (sealed turn) | Copy, Variants, Kebab | Edit, R2, R3 (when party exists), Branch, R6, Details | Raw |
| Primary message (current turn) | Edit, R2, Copy, Variants, Delete, Kebab | R3, Continue, Details | R4, Raw |
| Party message | Copy, Kebab | Edit, R6, Details | Raw |
| Follow-up message | Copy, Variants, Kebab | Edit, R2 (follow-up mask), R6, Details | Raw |
| Tail group header | R4, Copy turn, Kebab | Delete tail, Details | Branch from here, Export |
| Greeting card | Variants, Edit, Kebab | R6 delete, Details | - |
| Live tail (streaming) | Stop, Copy, Kebab | Details | Raw |

- R1 is the variant control on a message (prev, `n/m`, next, regenerate icon), not a kebab item. Below 520 px container width it collapses to one `Variants (n)` menu; selection is non-destructive.
- Tier follows spec 2.5: R2 is a T0 icon on the current-turn message and a T1 kebab item on sealed turns; R3 is always T1 on the primary card; R4 is always in the group kebab. No regenerate action is ever a filled primary button.
- Move is **not** exposed by this page. Reordering is F25, owned by D-169, and no P3B menu may contain it. When F25 is authorized, the M-21 coverage rule in 5.13.4 applies to it unchanged.
- R5 replaces the action set of an empty tail: `EmptyStateBlock` "This chat ends with your message" + `Generate reply`. It is not a kebab item.
- Edit is inline in P3A's card; P3B supplies the action and the disabled state only. Copy uses the existing clipboard helper and a toast-free inline confirmation.
- Greeting: R1 over `chat_info.greetings` and R6 delete; R2-R5 are absent because there is nothing to generate (M-19).

#### 5.13.2 Destructive copy (confirm body is computed, never hardcoded)

| Action | Confirm body template |
|---|---|
| R2 | "Regenerate the universe reply? Deletes 1 universe reply, {p} party replies and {f} follow-up. {n} messages, not recoverable." |
| R2 follow-up mask | "Regenerate the follow-up? Deletes 1 follow-up. The universe and party replies stay." |
| R3 | "Regenerate the party block? Deletes {p} party replies and {f} follow-up. Members: {names}." |
| R4 current (F20) | "Regenerate this turn? Deletes 1 universe reply, {p} party replies and {f} follow-up ({n} messages)." |
| R4 older (F23) | "Regenerate from Turn {k}? Deletes {n} messages across {t} turns, including everything after Turn {k}. Not recoverable." |
| R6 message | "Delete this reply? Removes 1 message. The turn keeps its ordinal." |
| R6 boundary | "Delete this turn? Removes the message and its {n} replies." |

- Counts come from P3A's `TurnItem.tail` and the boundary index. When the projection has not loaded the far side of an older-turn delete, the body says "and everything after it" and still names the known count.
- No cascade is silent and no menu item says "regenerate" without naming what disappears (M-17, spec 2.5).
- R1 is never confirmed: it is a selection, not a deletion (M-14).

#### 5.13.3 Width table (G-3)

| Container | Composer row 1 | Composer row 2 | Current-turn action row |
|---|---|---|---|
| >= 640 | meter text, textarea, Send + label | all five controls with labels | full set with labels, `n/m` inline |
| 480-639 | meter text, textarea, Send + label | icons for mode/connection/starred/overflow, 2 chips + overflow | icons, `n/m` inline, kebab |
| 320-479 | meter icon, textarea (min 8ch), Send icon-only + tooltip | 4 icons + 1 chip + overflow | icons only: Stop-or-Delete, Edit, R2, variants, Copy, Kebab; max 1 badge |

- "Icon-only" means a 28-44 px target with an `aria-label` and a `Tooltip`; it is still visible, so nothing entered an overflow menu.
- Delete is icon-only with danger styling on the current turn; it moves to the kebab on sealed turns.
- At 320 the speaker name truncates before any action does. Badges are capped at one; the rest live in Details.
- Nothing wraps and nothing scrolls horizontally: `Flex` with `min-width: 0`, `OverflowList` for chips, `Menu` for the rest.

#### 5.13.4 Coverage: disabled plus stop in place (M-21)

`selectCoverage(chatId)` drives one rule, applied to every target:

| Action | Blocked when | Why |
|---|---|---|
| R2, R3, R4, R5 | **any** text job is live in the chat | each deletes forward from a position; at an older target that range includes the live turn |
| R6 | `live` and the target is at or after `rangeStart` | deleting a row inside the live range corrupts the stream |
| Edit | `live` and the row is at or after `rangeStart` | the row is being written |
| R1 | `live` and the message is in the range | candidate selection writes the row |
| Copy, Details, Open, Stop | never | read-only or the escape hatch |

- Every blocked row action renders greyed with a reason plus a `Stop generation` item directly below it in the same menu. The stop item names the job ("Stop universe reply").
- Stop is a separate item, not a replacement that hides what was there: the user must see that the action exists and why it is unavailable.
- **R6 on an older committed row stays enabled**, because `DeleteChatTurn` removes exactly that row and never truncates forward. This is the one destructive action that is safe during a generation.
- The UI guard is **advisory**: the server has no M-21 check today (`turns.go:EditTurn|DeleteTurn|MoveTurn` never consult jobs). Until D-169 SR-6 lands, the action handlers also enforce single-flight: no forward-deleting mutation while a live text job exists, and any `409 busy` is surfaced as "generation in progress" with a refresh.
- Copy, Details, Open, and Stop are never disabled.

#### 5.13.5 One `MenuAction[]`

- `src/chat/actions/turn-actions.ts` exports `buildBoundaryActions`, `buildMessageActions`, `buildGroupActions`, `buildPartyActions`, `buildGreetingActions`. Each returns `MenuAction[]` registered with P2's `registerMenuSource('turn', ...)`.
- The kebab button and `Menu.ContextMenu` (right-click, Shift+F10) render the same array through P2's renderer. There is no second right-click vocabulary and no per-target menu component.
- IDs are stable and map 1:1 to R1-R6 plus non-model actions: `r1.prev`, `r1.next`, `r1.select`, `r2`, `r3`, `r4`, `r5`, `r6`, `edit`, `copy`, `branch`, `details`, `delete-turn`, `stop`, `raw`.
- Disabled reasons are functions of `selectCoverage` and row state, so the menu cannot drift from the visible control.

### C-14 Job surfaces: one record, three presentations

| Surface | Contents | Rules |
|---|---|---|
| Right-rail Notifications tab | header count badge; groups Active then Completed; filter chips All / Chat / Images; Clear completed; max 50 cards | chat scope: jobs for the open chat plus entity-image jobs; one `JobCard` per record; empty state from spec 3.10; no virtualization at 50 |
| Job dock | 3 cards + "+N"; collapsed pill with count and worst status | live records first, then the most recent terminal not yet dismissed; `Ctrl+J`; survives rail collapse; offset by `--ui-dock-offset` |
| Toasts | terminal events and failures only | `notifications.show({ id: job.id })`; `shouldToast` below |

**Presentation labels.** `failed` and `paused` are derived for display; neither is a stored phase (D-169 I-05, design spec A-08):

| Label | Derived from | Used on |
|---|---|---|
| `failed` | `phase === 'error'` | card badge, dock `worstStatus`, persistent toast |
| `paused` | a live record with `retryAfter > 0` (provider throttle) or `networkIssue` (transport offline) | card badge and subtitle only; clears when the retry fires or the stream reconnects |
| `queued`, `running`, `done`, `cancelled` | the stored `JobPhase` | all surfaces |

`JobPhase` stays five values: no `paused` member, no `paused` record field, no server value for either label. A stale/absent retry window means the record is `running` again, so a `paused` badge can never wedge.

```ts
shouldToast(job) =
  job.phase !== 'queued' && job.phase !== 'running'
  && !job.dismissed
  && !(dockExpanded && isInDock(job.id))
  && document.visibilityState === 'visible'
  && document.hasFocus();
```

- Toast duration: 5 s for `done`, persistent (`autoClose: false`) for `error`; `cancelled` shows no toast unless the dock is collapsed.
- **Unfocused windows do not toast** (A-8). The spec's "toast if the window is unfocused" would either duplicate across windows or fire in a window nobody is looking at; the dock pill and the rail badge carry the count until the user returns. A failure toast is persistent, so it survives the return.
- One toast per job id per window; Mantine's id dedupe enforces it.
- **No duplicate card:** the dock and the toast both read the same record, and `shouldToast` suppresses the toast whenever the same card is visible in an expanded dock. Test: `job-no-duplicate-card`.
- Card anatomy follows spec 3.7: 40 px leading thumbnail (images) or status icon; title ("Universe reply", "Party reply", "Image generation"); one-line subtitle (model/connection or prompt excerpt); status badge; indeterminate `Progress` for running, `queue_position` for queued, token/char count for streaming text; elapsed from `started_at`; attempt count when `attempt > 1`; actions Stop / Open / Regenerate / Dismiss plus a copy-id overflow.
- `throttled` renders a countdown (`Retry in Ns`) from `retry_after`; it is a label, not a button, because the server owns the retry.
- `Dismiss` exists only on terminal records; a live card has Stop, never Dismiss.
- No fake determinate percentage: the server exposes no percentage. Determinate bars appear only for image jobs when the image row reports one; otherwise indeterminate.
- **No job-level Retry** (A-3). Provider retries belong to the server and already emit `throttled` with `attempt` / `max_attempts`; transport retries are automatic (C-9). A failed text job is repaired by a new command (`Open` scrolls to the turn, then R2/R4/R5 through the confirm); an image card offers `Regenerate`, which is the existing image endpoint, not a blind resend. A pre-seal failure never reaches the card: it restores the draft (C-9).
- Filters and Clear completed act on `dismissed` only; they never cancel a job and never clear the turn's error notice (C-11).
- Accessibility: terminal transitions announce one polite sentence; each Stop names its job; progress bars have labels; the dock pill has a count in its accessible name.

### C-15 Cross-window behaviour

- Each document has its own store instance; there is no shared memory. The feed count badge is per window.
- Draft: `persist` writes are last-write-wins; a `storage` listener rehydrates the store. No conflict dialog: a draft is ephemeral, and the single-instance rule keeps one composer per chat in the normal case (C-8).
- Toasts: focused window only (`document.hasFocus()`); a popout that completes a job while unfocused shows it in its own dock when focused. No duplicate completion toast in two windows (spec 4.11).
- `Ctrl+J` toggles the dock in the focused window only; the dock is not a shared surface.
- Job cancellation is server-authoritative: one window cancels, the other learns from its SSE stream or the next snapshot.

### C-16 Mutation refresh contract

The server publishes `history_patch` for edits and `history_delete` (ids only) for a single-row delete, but a range delete publishes only `current_turn_closed` and a server-internal scroll change (`delete.go:72-73`); `MoveTurn` publishes no history event at all, and a same-epoch reconnect replays recorded events only, so a missed range delete is invisible until a snapshot.

Therefore every R2-R6 success performs, in this order:

1. `await` the mutation response (authoritative).
2. `invalidateQueries(['chat', id, 'turns'])` and `['chat', id, 'sync']`.
3. Await the refetch, then let P3A re-project. No optimistic list edit, no synthetic delete event.
4. On error: keep the stream as-is, show the server message, and refetch only on `409 busy`.

This is the only rule that keeps two windows and a reconnect consistent without a new server event, and it is required for R2/R3/R4 (which delete by position and emit nothing) as much as for R6.

### C-17 `data-ui-*` hooks

P3B owns the hook values for the composer, the action bar, and the job surfaces; P2 owns the contract (foundation F-21 / 6.8). E2E and visual tests select only these attributes, never Mantine classes (I-38).

- Composer root: `data-ui-surface="composer"`; `data-ui-state` = `ReplyJobState.phase` (`idle|queued|running|error|cancelled`), reported as `dispatching` while `SendAttempt.dispatch === 'dispatching'`; `data-ui-ready="surface"` once the draft hydrates and the connection resolves.
- Turn action bar: `data-ui-surface="turn-actions"`; `data-ui-state` = `idle|blocked` from `selectCoverage`, never a per-button flag.
- Job card `data-ui-surface="job-card"` with `data-ui-state` = the presentation label (`queued|running|paused|done|failed|cancelled`); feed `data-ui-surface="job-feed"`; dock `data-ui-surface="job-dock"` with `data-ui-ready="surface"` on the dock root.
- State-kit blocks keep P2's `data-ui-state="<empty|loading|error|content>"`. No hook is read from a Mantine class, a CSS selector, or a component-local mirror: values come from `job-store` selectors and `ReplyJobState` only.

## 6. Phase 1 - base layer (no UI)

**Files**

- `webui/app-react/src/jobs/job-types.ts` - `JobKind`, `JobPhase`, `JobRecord`, `toJobRecord(JobView)`, `mergeAttempt`.
- `webui/app-react/src/jobs/job-store.ts` - the `zustand/vanilla` store, `order`/`byId`, intents (`openAttempt`, `apply`, `mergeSnapshot`, `dismiss`, `clearCompleted`, `cancel`).
- `webui/app-react/src/jobs/job-reducer.ts` - pure, total reducer over job SSE frames and snapshots.
- `webui/app-react/src/jobs/job-stream.ts` - one `connectJobStream` per live job (backoff 0.5/1/2 s cap 15 s, `after` resume, 404 stop) plus the store-driven `startJobStreams` manager; no `epoch`, the ring-loss `snapshot` frame rebuilds (5.9.1, P1-2, P1-11).
- `webui/app-react/src/jobs/job-polling.ts` - shell-level poller + focus/visibility refresh.
- `webui/app-react/src/jobs/job-selectors.ts` - `selectFeed`, `selectDock`, `selectWorstStatus`, `selectCounts`, `selectCoverage`, `isInDock`.
- `webui/app-react/src/chat/state/reply-job.ts` - `ReplyPhase`, `ReplyJobState`, `useReplyJob`, `usePendingBoundary`.
- `webui/app-react/src/chat/composer/draft-store.ts` - `zustand/persist` store, TTL prune.
- `webui/app-react/src/chat/composer/send-controller.ts` - attempt, idempotent transport retry, seal detection, restore rules, mode dispatch.
- `webui/app-react/src/chat/data/wire.ts` - `JobEventData`, `JobStreamEvent`, `JobStreamEventName`, `JobStreamSnapshot`, `JobSwipeInfo` next to `ChatSyncEvent` (P1-1).
- Tests: one per module (`job-types`, `job-reducer`, `job-store`, `job-stream`, `job-polling`, `job-selectors`, `reply-job`, `draft-store`, `send-controller`).

**Invariants**

- `JobRecord` is the only place a **job** phase is stored. `SendAttempt.dispatch` is dispatch bookkeeping and is never rendered; `ReplyJobState.phase` is a derived selector. A type-level test asserts the store state has no `generation`, `activeJobs`, `partyJobs`, `queue`, or `attachedJobId`.
- One record per attempt: `openAttempt` then the first `queued`/`snapshot` view for the same chat and kind replaces it in the same slot; the record count never grows for one send.
- `reply-job.ts` imports only `job-store`/`job-types`; no React component imports `job-store` for reply state.
- Draft is one `zustand/persist` store, hydrated from `localStorage` before first paint; no second cache, no rev field, and it never clears except on a 2xx accept.
- `send-controller.ts` imports no stream/projection module; it cannot create a `ChatTurn`.
- Transport retry reuses the attempt's `request_id`; the controller never issues a second logical send.
- Reducer is total: an unknown event name is ignored, never thrown.

**Exit:** reducer and store unit tests green; a fixture snapshot + event sequence produces exactly one card; a simulated pre-seal failure restores the draft; `ReplyJobState` maps all five phases correctly against fixtures.

**Status:** landed 2026-12-12. Verification: `npx tsc -p app-react/tsconfig.json --noEmit` clean; `npm run test:react -- src/jobs src/chat/state src/chat/composer` = 145 tests over 11 files green (includes the pre-existing overlay/stream-ui suites); `npm run build:react` exit 0 with the entry unchanged at 394.11 kB / 124.00 kB gzip; no `webui/app/**`, `server/**`, or subsystem-doc change from this phase.

**Landed beyond the file list:** test-only `src/test/job-fixtures.ts` (`fakeJobView`); the job stream wire types sit in `chat/data/wire.ts` next to `ChatSyncEvent` and are re-exported by `jobs/job-types.ts` (P1-1); `jobs/job-stream.ts` also exports the store-driven `startJobStreams` manager (P1-11).

#### 6.1 Phase 1 decisions (binding on later phases)

| # | Decision | Why |
|---|---|---|
| P1-1 | Job wire shapes live in `chat/data/wire.ts` next to `ChatSyncEvent` (`JobEventData`, `JobStreamEvent`, `JobStreamEventName`, `JobStreamSnapshot`, `JobSwipeInfo`), re-exported by `jobs/job-types.ts`; `isJobView` and every projection stay in job-types | one wire mirror; the job layer imports it read-only and keeps a single import surface |
| P1-2 | Job stream resume is `?after=<event id>` only; this route has **no `epoch`** and no `sync_snapshot`. Ring loss arrives as the synthetic `snapshot` frame (`job_events.go:9-46`, `reply_routes.go:146-156`), which rebuilds `liveText` from `snapshot.buffers` | 5.9.1's `after` + `epoch` + `sync_snapshot` is the chat-sync contract; the job route exposes only `after`/`Last-Event-ID` |
| P1-3 | Text-job dedupe window verified at 10 min (`jobs.go:238`). Image POSTs are **not** deduped (`image_job.go:224-243` sets no `dedupe`), so image transport failures are never re-sent and settle as `unconfirmed` | a retried image POST would create a second image row and job |
| P1-4 | `JobRecord` gains two client-only attempt fields, `text` and `sealed` (SendAttempt projection, never a card field) | `reply-job.ts` may import only `jobs/*`, so the provisional boundary and the draft restore hint must ride on the record |
| P1-5 | Draft persist key is `chronicles.draft.default`; `createDraftStore({profileId})` accepts the real scope when boot has one | the React layer has no profile id; P1 stamps `profileName` into its mirror envelope instead of keying by profile. Documented client derivation, not a server contract |
| P1-6 | Draft clears at accept only while the entry still holds the sent text; typing during `dispatching` is kept | "clear at accept" without destroying a newer draft (G-1) |
| P1-7 | `selectCoverage` is client-derived: `live` from text-kind `queued|running` jobs; `targetIds` from their `turn_id`; `rangeStart` = smallest non-null of the caller's boundary position and `positionOf(targetTurnId)`, `null` when unresolvable (callers then treat every target as in range while `live`) | the server has no `rangeStart`/`live`; positions are not ids |
| P1-8 | Post-seal vs pre-seal restore keys on `sawRun` (a record observed `running`, or live text, or `done`), not on the 10 s forced seal | the forced seal only hides the provisional boundary; a job that never ran wrote no user row (M-6), so its text must be restored (G-1) |
| P1-9 | `selectWorstStatus` maps `paused -> running` and `cancelled -> done`; `paused`/`failed` remain labels (`jobStatusLabel`), never phases | the existing `JobDockShell` prop is `queued|running|failed|done`; `JobPhase` stays five values |
| P1-10 | `commit()` resolves at accept or definitive failure; `onSettle` reports `accepted`, then `sealed`/terminal outcomes | seal and restore are background observations, not part of the POST's promise |
| P1-11 | `startJobStreams(store)` is the single producer of job frames: one connection per live server-id record, frames forwarded to `applyFrame`, closed on terminal; chat-less entity images are not streamed | the send controller seals on job events, so the base layer owns the subscription wiring, not Phase 2 |
| P1-12 | A single `GET /jobs/{id}` never writes `queue_position`; any non-`queued` phase clears it | the position is recomputed only inside `list()`; `viewLocked` copies the last value |
| P1-13 | A frame for an already-known job id leaves a live `attempt:` record untouched; only a new id adopts a provisional | an old job's event must never consume a newer send's draft snapshot |
| P1-14 | `job-stream.ts` stops reconnecting on `404`; the poller owns closing the record | a vanished job would otherwise reconnect forever against `job not found` |
| P1-15 | `retract` trims `liveText` only when `chars` is present, which this route never serializes; the preview persists until the next delta or a `snapshot` | `writeJobEvent` omits the count, so a charless retract must not blank the card subtitle |

**Deferred to their owning phases:** cross-window `bindDraftStorageListener` behaviour and the forced-seal expiry row (Phase 3 table); cards, toasts, dock/feed wiring, and the `useJobPolling`/`startJobStreams` shell mounts (Phase 2); `docs/subsystems/ui.md` owner rows (Phase 4).

## 7. Phase 2 - thin specializations (composer, actions, cards)

**Files**

- `src/chat/composer/{composer.tsx, composer-row-1.tsx, composer-row-2.tsx, token-meter.tsx, connection-picker.tsx, mode-menu.tsx, quick-actions.tsx, slash-menu.tsx, use-autosize.ts, composer.css}`.
- `src/chat/actions/{turn-actions.ts, action-groups.ts, regenerate-confirm.ts, variant-control.tsx, turn-action-bar.tsx, register.ts}`.
- `src/jobs/{job-card.tsx, job-feed.tsx, job-dock-items.tsx, job-toasts.ts, job-card.css}`.
- Delete from the Lit-port parity list: the drop-up menu, the vertical composer splitter, the four component mirrors.

**Invariants**

- One required group in row 1; Send/Stop never inside `OverflowList`.
- `MenuAction[]` is the only action vocabulary; the kebab and the context menu render the same array.
- Every card reads one `JobRecord`; no card keeps local status.
- Surface roots and job cards carry the C-17 hooks; `data-ui-state` comes from the store, never a local component flag.
- No hardcoded color or px width; tokens only (P2 F-01/F-02).
- No turn projection code lives here; the action bar receives its target model from P3A.

**Exit:** kitchen-sink renders the composer at 320/480/640/960/1280/1600 with all four send states, the action bar in all eight target variants, and the job card in all five phases; `tsc` green.

### 7.1 Phase 2 execution contract (verified 2026-12-12)

Read from the working tree (P3B Phase 1, P3A A1/A2/B1/B2, P2 shell all landed). Phase 2 binds to these facts and may not re-derive them.

| Fact | Evidence | Consequence |
|---|---|---|
| `ChatStreamHost` has no production mount | `chat/host/chat-stream-host.tsx` imported only by its tests; `AppShell` is imported only by its test; `main.ts` renders `AppProviders` with no children | Phase 2 ships components + a kitchen-sink mount; **page assembly stays P5's**. Same exit shape as A2. |
| R1-R6 already exist as `MenuAction[]` | `chat/host/actions.ts` (`createChatActions`, `buildMenu`, `repairActions`, `stop`) | Phase 2 renders that array; it does **not** author a second action model. |
| `ChatActions`/`notify` are unreachable outside the host | `ChatStreamView` is internal to `use-chat-stream.ts` | The action bar takes a resolved `MenuAction[]` + a `live` flag as props. No context-object rebuild. |
| Both kebab and context menu already resolve one array | `shell/menu.tsx` `useSurfaceMenu`/`SurfaceMenu`/`renderMenuItems`; `message-card.tsx` `CardMenu`; `MenuKind` already reserves `"turn"` | `register.ts` registers `"turn"`; the bar reuses `renderMenuItems`. |
| `sendController` module singleton takes no settle sink | `composer/send-controller.ts:444` (`createSendController()`); `onSettle` only via options | Additive `onSettle(listener)` on the instance keeps one controller. |
| `SendMode = "command"` is unreachable | `commit()` POSTs `/reply` or `/images` only | `dispatchCommand()` added (P2-5). |
| No budget reaches the client | `wire.ts` has no budget field; `POST /tokens` -> `{tokens, counts, encoding}`; `GET /chats/{id}/context` builds the stitched payload | Meter is count-only (P2-2). |
| `useJobPolling` is unmounted; job feed is inside the host | `jobs/job-polling.ts:144` has no call site; `useJobFeed` called at `host/use-chat-stream.ts:134` | Job surfaces mount the poller and a second refcount holder (P2-8). |
| Component/behaviour tests use `test/chat-server.ts`, a generic route/SSE fake | `createFakeChatServer()` + `fakeSessionRow`/`fakeSnapshot`; no job routes pre-wired | New endpoints are registered per test; no fake-server fork. |
| No composer/actions/jobs UI file exists yet | `src/chat/composer` holds `draft-store.ts` + `send-controller.ts` only | Phase 2 is greenfield UI over landed seams. |

#### 7.1.1 Phase 2 decisions (binding)

| # | Decision | Why |
|---|---|---|
| P2-1 | Connection writes go to `PATCH /chats/{id}` with `{connection_id}` (`chat.SettingsPatch`), then invalidate `chatKeys.session(id)`. | Verified route table (`httpapi.go:220`); no `/settings` route exists. Clarifies C-6 (A-9). |
| P2-2 | Token meter is count-only: `POST /tokens {text, connection_id}` debounced 300 ms, abortable, 50-entry `(connectionId, textHash)` memory cache, `~N` + "draft text only" tooltip. The 80/100 % tiers and `charged / mcw` bind to no state because no `BudgetReport` reaches the client. | `GET /chats/{id}/context` builds the whole payload; the preview surface owns the budget read. A fabricated denominator is worse than an honest absence. |
| P2-3 | Quick replies come from `GET /quickreplies` -> `{quick_replies: QuickReply[]}` (`name, text, shortcut, category, position`) through one read-only query; P3B writes nothing. | The endpoint exists and is profile-scoped; P4B owns the editor. |
| P2-4 | Connections come from `GET /connections` -> `{connections: api.Connection[]}`; the picker projects `{id, name, type, model: config.model, contextSize: config.params.chat.context_size}` behind runtime guards and offers only chat-capable types (`chat`, `multimodal`). A missing `context_size` renders no size segment. | `context_size` rides inside `ConnectionConfig.Params`, not a typed field; a guard is the only honest read. |
| P2-5 | `dispatchCommand()` routes the three command families that have endpoints: `/img` + `/image` -> `POST /chats/{id}/images` with the remainder as `prompt`, `/party` -> `POST /chats/{id}/party/generate`, `/db` -> `POST /chats/{id}/db {command}`. `/search` and `/roll` are not dispatched: Send is refused inline with "not available yet" and the text is kept. The attempt records the full typed text so any failure restores it. | A leading command token wins the send (C-6) and cannot be expressed as a mode enum; the remaining two have no verified endpoint or engine in this phase. |
| P2-6 | `SendController` gains `onSettle(listener: (r: SettleResult) => void): () => void`; `options.onSettle` and every registered listener fire. The module singleton stays the one instance. | The composer needs `recovery.text`; a second controller would double-subscribe the store. |
| P2-7 | Mount scope is the kitchen sink only. `main.ts`, `AppShell`, and `ChatStreamHost` are untouched. | Neither the shell nor the host is mounted in production; the page is P5's. |
| P2-8 | `src/shell/job-surfaces.tsx` (`JobSurfaces`) owns `useJobPolling(chatId)`, a second `startJobStreams` refcount via `useJobFeed`'s exported refcount hook, the collapsed state, and mounts `JobDockShell` + `JobFeed` + `useJobToasts`. `useJobFeed` stays in the chat host for the snapshot merge. | The refcount makes the double mount a no-op; surfacing without the host mounted is the point of the phase. Shell composes, `src/jobs` stays presentation. |
| P2-9 | `chat/actions/action-groups.ts` holds the pure tier map (`t0Actions(actions, variant)`); `turn-action-bar.tsx` renders it; `register.ts` registers `MenuKind "turn"`. `regenerate-confirm.ts` and `variant-control.tsx` are **not created**: B2 owns the confirm copy and A2 owns `chat/stream/variant-control.tsx`. | One owner per fact; the plan's file list predates B2. |
| P2-10 | The four stream cards (`message-card`, `boundary-card`, `greeting-card`, `tail-group`) gain one additive optional prop `actionBar?: ReactNode`, rendered in place of their internal kebab; absent -> today's DOM byte-for-byte. | A2's tests must pass untouched; the bar is opt-in. |
| P2-11 | Width tests assert structure, not pixel collapse: the required group holds meter + textarea + send, no Send/Stop appears inside `data-toolbar-group="overflow"`, and all five row-2 controls are declared. | happy-dom has no layout, so `OverflowList` measurement cannot collapse. Real collapse is the P6 visual matrix. |
| P2-12 | `--ui-dock-offset` is written only by the composer root (`ResizeObserver`) and reset to `0px` on unmount. | C-1's single writer; runtime only. |
| P2-13 | Starred renders a trigger only and calls `onOpenStarred?()`; absent -> disabled with the tooltip "Starred prompts open in the window layer". | The `chat-starred` kind is P5's. |
| P2-14 | `composer/composer-bindings.ts` exports the factory `composerBindings(commit)` and `jobs/job-bindings.ts` exports `jobBindings(onToggleDock)`, both returning `KeyBinding[]`; the kitchen sink composes them with `shellBindings` into one registry. No second `KeyScope`. | One document listener; a static request/response table cannot reach `commit()`, so the composer's array must be built from it. P5 composes the three at cutover. |
| P2-15 | Stop & Send ordering lands here (`composer/stop-and-send.ts`): cancel -> await the terminal job event or 5 s -> dispatch; `409` after the wait surfaces "still stopping" and keeps the draft. | C-10's sequence needs a home; the section 11 integration row stays Phase 3. |
| P2-16 | No `composer.css` and no `job-card.css`. Styles are inline `CSSProperties` with `var(--ui-*)`, matching A2's decision that this page's earlier "CSS modules" wording predates the repo convention. The only `overflow-y` in the whole feature is the textarea past 8 rows. | A CSS file here would collide with the `stream-no-nested-scroll` assertion and split one convention across two mechanisms. |
| P2-17 | `register.ts` exposes `registerTurnMenuSource` and is the declared `MenuKind "turn"` seam, but nothing resolves it in Phase 2: the four cards' pointer menu stays `CardMenu`'s `actions` prop, which resolves the identical `restActions` output. | C-13 5.13.5 assumed P3B authored the builders; B2 did, and passes them as props. The registry entry costs nothing, cannot drift, and is what the window layer will mount. |
| P2-18 | The T0 sets are id-selected from whatever array the caller supplies, and never synthesize an action: `live` shows `stop` only when the caller's array carries it (B2's `buildMenu` appends it). | One action vocabulary; a bar that fabricates a `stop` would be a second owner of the coverage rule. |
| P2-19 | `composer.confirm_cancel` is read and written by `ChatComposer`, not by row 2: the row takes `confirmCancel` + `onConfirmCancelChange` as props. `sendImmediately` stays browser-local (`chronicles.composer.send-immediately`). | A presentational row must render without a Query provider; the container is already inside the app's. `ConnectionPicker`'s write-only `useChatConnectionWriter` still needs a client, so the kitchen-sink gallery keeps one throwaway provider (inert: no query fires). |

#### 7.1.2 File map

| Slice | Files |
|---|---|
| Composer | `src/chat/composer/{composer.tsx, composer-row-1.tsx, composer-row-2.tsx, token-meter.tsx, connection-picker.tsx, mode-menu.tsx, quick-actions.tsx, slash-menu.tsx, use-autosize.ts, use-dock-offset.ts, use-composer-data.ts, command-dispatch.ts, stop-and-send.ts, composer-bindings.ts, composer.css}`; additive `send-controller.ts` (`onSettle` listener). |
| Actions | `src/chat/actions/{turn-action-bar.tsx, action-groups.ts, register.ts}`; additive `actionBar?` on `src/chat/stream/{message-card,boundary-card,greeting-card,tail-group}.tsx`. |
| Jobs | `src/jobs/{job-card.tsx, job-feed.tsx, job-dock-items.tsx, job-toasts.ts, job-card.css}`; `src/shell/job-surfaces.tsx`; `src/jobs/job-bindings.ts`. |
| Integration | `src/dev/kitchen-sink.tsx` (two new sections), `docs/subsystems/ui.md`, `docs/plans/PLAN.md`, changelog. |

#### 7.1.3 Test matrix (Phase 2 rows of section 11, plus the two clarifications)

| Test file | Asserts |
|---|---|
| `composer/composer-t0.test.tsx` | `composer-t0-320/480/640`: required group = meter + textarea + send, never overflowed (P2-11); all five row-2 controls declared; no `Splitter` import (`composer-no-vertical-splitter`). |
| `composer/composer-keys.test.tsx` | `enter-matrix-fine`, `enter-matrix-coarse`, `ime-never-sends`, `enter-never-stops`. |
| `composer/composer-draft.test.tsx` | `draft-survives-chat-switch`, `draft-cleared-on-accept`, `composer-data-ui-hooks` (`data-ui-state` from `ReplyJobState` + `dispatching`). |
| `composer/slash-menu.test.tsx` | `slash-focus-retained`, `slash-insert-at-cursor`. |
| `composer/token-meter.test.tsx` | `token-meter-debounced` (one call per 300 ms burst), failure renders `-` and never blocks. |
| `composer/command-dispatch.test.ts` | `/img`, `/image`, `/party`, `/db` route to their endpoints with the text preserved; `/search`, `/roll` refuse without a request. |
| `composer/stop-and-send.test.ts` | dispatch waits for the terminal event, 5 s cap, `409` keeps the draft. |
| `composer/connection-picker.test.tsx` | `PATCH /chats/{id} {connection_id}`, disabled while `queued`/`running`, missing connection blocks send inline. |
| `actions/turn-action-bar.test.tsx` | `turn-t0-320` (icons present with `aria-label`), `data-ui-state` from `live`, kebab and context menu resolve one array (`menu-kebab-context-identical`). |
| `actions/action-groups.test.ts` | eight target variants produce the C-13 5.13.1 T0 sets; nothing destructive is T0 on a sealed row. |
| `jobs/job-card.test.tsx` | `job-card-presentation-state` (`paused`/`failed` derived), `job-no-retry-action`, `job-thumbnail-from-image-view`. |
| `jobs/job-feed.test.tsx` | `job-feed-max-50`, filters, clear completed, empty state. |
| `jobs/job-dock-items.test.tsx` | `job-dock-3-plus-n`, `job-dock-collapsed-pill`. |
| `jobs/job-toasts.test.ts` | `job-no-toast-when-dock-visible`, `job-toast-once-per-id`. |
| `shell/job-surfaces.test.tsx` | polling mounts and stops; dock reads one store; `data-ui-surface="job-dock"`. |

Rows that stay Phase 3 (not pulled forward): `send-stop-and-send-waits-terminal` (integration), `draft-offline-kept`, `draft-last-write-wins-cross-window`, `job-toast-focused-window-only`, `job-missed-terminal-404`, `regenerate-older-is-r4`, `actions-disabled-under-generation`, `coverage-*`, `stop-replaces-disabled-action`, `delete-boundary-deletes-turn`, `mutation-refetch-after-range-delete`. All of these are landed in Phase 3 (8.1).

#### 7.1.4 Verification

```powershell
cd webui
cmd /c npx tsc -p app-react/tsconfig.json --noEmit
cmd /c npm run test:react -- src/chat/composer src/chat/actions src/jobs src/shell
cmd /c npm run test:react
cmd /c npm run build:react
git status --porcelain   # no webui/app/**, no server file, no main.ts/AppShell change
```

#### 7.2 Phase 2 status

**Status:** COMPLETE (2026-12-12). Verification: `npx tsc -p app-react/tsconfig.json --noEmit` exit 0; `npm run test:react` 100 files / 1009 tests green (scoped runs: `src/chat/composer` 140, `src/chat/actions` + `src/chat/stream` 208 with zero edits to the A2/B2 suites, `src/jobs` + `src/shell` 316); `npm run build:react` exit 0 with the entry unchanged at 394.11 kB / 124.00 kB gzip and no dev chunk emitted; `git status --porcelain` shows no `webui/app/**` and no server file from this phase.

**Landed beyond the file list.** `composer/use-dock-offset.ts` (the `--ui-dock-offset` single writer), `composer/use-composer-data.ts` (`useConnections`, `useQuickReplies`, token count, `useConfirmCancel`/`useConfirmCancelWriter`), `composer/command-dispatch.ts`, `composer/stop-and-send.ts`, `composer/composer-bindings.ts`, `chat/actions/action-groups.ts` + `register.ts`, `jobs/job-bindings.ts`, and `shell/job-surfaces.tsx` (the poller, the stream lease, the dock, the feed, the toast bridge). Additive seam in `chat/composer/send-controller.ts`: `onSettle(listener)` plus the `mode === "command"` branch. Additive `useJobStreamLease()` in `chat/data/use-job-feed.ts`, with `useJobFeed` reusing it at unchanged behaviour. One attribute added to `shell/job-dock.tsx` (`data-ui-ready="surface"`, C-17).

**Not created.** `chat/actions/regenerate-confirm.ts` and `chat/actions/variant-control.tsx` (B2 owns the confirm copy, A2 owns the control), `composer.css`, `job-card.css` (P2-16). The section 7.1.3 test names are module placeholders; the landed suites are one file per module.

**Interview-level facts worth carrying forward.** `AppProviders` carries no `QueryClientProvider`, so no production surface is mounted yet: the composer and the job surfaces exist as components plus a gallery (P2-7), and P5 assembles them. `AppShell` remains unrendered by `main.ts`, so `Ctrl/Cmd+J` and the dock's `data-ui-ready` only become reachable when P5 composes `shellBindings` + `composerBindings(commit)` + `jobBindings(toggleDock)` into the one `KeyScope`.

## 8. Phase 3 - states and edges

**Status:** COMPLETE (2026-12-13; record in 8.1).

| Area | States to make reachable |
|---|---|
| Composer | empty, typing, 1 row, 8 rows, 30dvh cap, slash open, IME composing, coarse pointer, no connection, offline, rate-limited, dispatching, queued, running, stop-and-send confirm, cancelled |
| Draft | fresh chat, switch away/back, reload, popout open, success, pre-seal failure, post-seal failure, cancel queued, two windows (last write wins), TTL prune, quota failure, localStorage disabled |
| Turn actions | sealed, current, live, short text after a stop, failed, broken, greeting, variants 1, variants n, covered by a job, no candidates, older turn, unknown far side |
| Jobs | none, 1, 3, 50, cap 200, queued with position, running with no token count, throttled, network issue, done image with thumbnail, failed persistent, cancelled, dismissed, clear completed, filter empty, rail closed, popout, unfocused, missed terminal (404) |

Edges: a send completes while the user is typing a new draft; a chat switch during `accepted`; a draft restore of 40 lines; a token-meter failure; a stop arriving after the boundary write; a regenerate confirm whose projection changed while open (recompute, never submit a stale count); a dock card dismissed while its toast is visible; a job id reused after reload (server terminal, in-memory gone).

### 8.1 Phase 3 execution record (2026-12-13)

**Status:** COMPLETE. Verification: `npx tsc -p app-react/tsconfig.json --noEmit` exit 0; `npm run test:react` 106 files / 1036 tests green (after Phase 2: 100 files / 1009); `npm run build:react` exit 0 with the entry unchanged at 394.11 kB / 124.00 kB gzip; `git status --porcelain` shows no `webui/app/**` and no server file from this phase.

**Phase 3 rows now landed by name** (the Phase column in section 11 is unchanged; every name exists verbatim in a suite):

- Composer and draft: `draft-offline-kept`, `draft-last-write-wins-cross-window`, `draft-restore-40-lines`, `send-force-seal-expiry`, `send-stop-and-send-waits-terminal`, `stop-and-send-seals-at-boundary`, `failure-before-seal-restores-draft`, `failure-after-seal-keeps-history`, `send-transport-exhausted-keeps-draft`, `send-completes-while-typing`, `chat-switch-during-accepted`.
- Actions and jobs: `actions-disabled-under-generation`, `coverage-older-target-blocked`, `coverage-r6-older-row-allowed`, `stop-replaces-disabled-action`, `regenerate-older-is-r4`, `regenerate-confirm-recomputes`, `delete-boundary-deletes-turn`, `delete-one-response`, `mutation-refetch-after-range-delete`, `job-toast-dismissed-hidden`, `job-toast-focused-window-only`, `job-missed-terminal-404` (extended with end-to-end toast silence), `job-reload-terminal-id-reuse`.
- Gallery: the section 8 job, action-bar, feed-cap, and dock states render in `dev/kitchen-sink.tsx` behind `data-kitchen-*` / existing `data-ui-surface` hooks.

#### 8.1.1 Phase 3 decisions (binding)

| # | Decision | Why |
|---|---|---|
| P3-1 | The offline gate is one hook, `chat/composer/use-transport-health.ts#useTransportUp(chatId)`: `navigator.onLine !== false` AND this chat's overlay `health !== "offline"`, with one per-document subscription to `online`/`offline`/`visibilitychange`. It feeds `commit({transportUp})` and a new `offline` branch in `commitDecision`. | `transportUp` existed on `CommitInput` with no producer; reusing the landed `useChatHealth` keeps one health model. Chat scoping is load-bearing: chat A's drop must not disable chat B. |
| P3-2 | `data-ui-state` gains no `offline` value: the composer reports its reply phase (plus `dispatching`) and surfaces the reason through the send control's disabled reason and `data-composer-send-reason`. | C-17 fixes the enum; encoding transport in the state attribute would give E2E a fifth source of truth. |
| P3-3 | `offline` precedes `queued`/`running` in `commitDecision`, so Stop & Send is blocked while offline but plain Stop stays clickable. | A commit cannot leave the browser offline; cancelling still reaches the server once the link returns. |
| P3-4 | The forced seal drops only the attempt's boundary claim and RETAINS the `SendAttempt` record; the 10 s timer is per chat, keyed by request id, and cleared by seal, terminal, or `dispose`. | Pre-seal terminal restore reads `attempt.text`; deleting the record would silently lose the draft (G-1), and `stop-before-seal-restores-text` asserts the same record. |
| P3-5 | One deletion accounting: exported `countTurnDeletion(turns, target)` feeds both the confirm copy and the confirm-time recheck. `deletionSignature` fingerprints only the counts one copy names (`replies` / `turn` / `older`), and `onConfirm` recomputes from `liveTurns(ctx)` (cached pages plus live overlay through the one projection). A mismatch notifies and submits nothing. | `confirm()` returns a modal id, not a promise, so `onConfirm` is the only recompute point. Scoping the fingerprint per copy is what stops a streaming later turn from blocking an allowed older-row delete. |
| P3-6 | Toast hide is a second pass in the one bridge: `planJobToastHides` + `syncJobToasts` call `notifications.hide(id)` for a toasted record that became dismissed, removed, or cleared, and dismissed records are skipped BEFORE entering the dedupe memory. | Otherwise the hide pass re-fires on every store change, and a cleared card leaves a live toast. |
| P3-7 | The `dismissed` card state is not renderable: `JobCard` never reads `record.dismissed`, and the selectors filter dismissed records out of the feed and dock. | A dismissed record has no surface by definition; a card rendering itself as dismissed would imply a second feed state. |
| P3-8 | The `rate-limited` composer state maps to the job surface's `throttled` presentation (Phase 2) plus the inline send-rejection message; no 429 branch was added. | No send endpoint returns a rate-limit status, and `throttled` is the provider-retry state the server owns. A fabricated branch would be unreachable code. |
| P3-9 | `coverage` was already wired: `use-chat-stream.ts` passes `{boundaryPosition: overlay.anchorPosition, positionOf}` into `useJobCoverage`, so the 7.1.3 "Phase 3" action rows were test-only. | Verified in the working tree; no code change was needed and none was made. |
| P3-10 | `usePendingBoundary` and the cards' `actionBar` prop still have no production consumer (`chat-stream-host.tsx` passes A2's kebab props only, and no page is mounted). Both are composition obligations of P5, not P3B defects. | P2-7/P2-8 keep page assembly in P5; recording it prevents a later "the bar never rendered" surprise. |

#### 8.1.2 Amendments applied to section 11

| Row | Was | Now |
|---|---|---|
| `job-thumbnail-from-image-view` | "40 px leading image, 48 px preview opens lightbox" | 40 px leading image from `ImageView.url`; no preview or lightbox in P3B (verified ABSENT: `shell/overlay-stack.ts` reserves only the `lightbox` overlay kind, and `chat/stream/media-block.tsx#onOpen` is the P5 hook) |
| `rate-limited` (section 8, composer row) | listed as a composer state | satisfied by the `throttled` job card (`data-job-retry-in`) plus the inline send-rejection notice (P3-8) |

#### 8.1.3 Carried forward

- `dev/kitchen-sink.tsx` re-derives `useJobDock`'s four-line memo body because that hook subscribes to the singleton store; a pure `jobDockView(state, handlers)` export in `jobs/**` would remove the duplication. Deferred (gallery-only).
- `docs/subsystems/ui.md` owner rows for `chat/composer`, `chat/actions`, and `jobs` remain Phase 4 (section 9), as does `docs/generated/tests.md` (`docsgen` runs with the server commands this phase does not run).
- A `localStorage`-less run logs `ExperimentalWarning: localStorage is not available` from the draft store's probe; the memory fallback is the designed behaviour (section 12).

## 9. Phase 4 - verification and docs

```powershell
cd webui
cmd /c npx tsc -p app-react --noEmit
cmd /c npm run test -- chat/composer chat/actions jobs chat/state
cmd /c npm run build:react
```

- Manual matrix: composer and action bar at 320/480/640/960/1280/1600; 200 percent zoom; reduced motion; contrast scheme; coarse pointer emulation; two windows for the draft last-write-wins and the toast rule; a forced SSE disconnect to prove reconnect without a banner or a lost draft.
- Docs (same change): `docs/subsystems/ui.md` gains owner rows for `app-react/src/chat/composer`, `chat/actions`, and `jobs`, scoped to the React folder, with the draft persist key and the "one job store" invariant. `docs/subsystems/chat.md` is owned by D-169 and is not touched. No `ARCHITECTURE.md` change: the send attempt is UI-local.
- No server command runs in this phase. A server change here is a P1/D-169 defect, not a P3B task.

### 9.1 Phase 4 execution record (2026-12-13)

**Status:** COMPLETE. Every gate below is green and no Lit, server, or page-assembly file changed.

| Gate | Command (from `webui/`) | Result |
|---|---|---|
| Types | `cmd /c npx tsc -p app-react/tsconfig.json --noEmit` | exit 0 |
| Scoped suites | `cmd /c npm run test:react -- src/chat/composer src/chat/actions src/jobs src/chat/state` | exit 0, 39 files / 330 tests |
| Full suite | `cmd /c npm run test:react` | exit 0, 107 files / 1042 tests (Phase 3: 106 / 1036; Phase 2: 100 / 1009) |
| Bundle | `cmd /c npm run build:react` | exit 0, entry `index-DDMFMKze.js` 394.11 kB / 124.00 kB gzip (unchanged from Phase 3), CSS 295.29 kB / 44.30 kB |
| Docs | `powershell -File scripts/docs.ps1 -Check` | `docs: up to date` -- no generated file changed. The new guard is a TS test and `docs/generated/tests.md` indexes Go tests only. The check still exits 1 on a pre-existing `R4 docs/changelog/2026-12-13.md: non-ASCII byte 0xef at line 1`, written by another session; P3B does not own that file. |
| Tree | `git status --porcelain` | Phase 4 entries: `?? webui/app-react/src/jobs/job-phase-guard.test.ts`, `M webui/app-react/src/shell/job-dock.tsx`, `M docs/plans/ui-composer-jobs.md`. No `webui/app/**` (Lit) entry and no `server/**` edit; the `M server/**` entries predate this phase (the D-169 working set). |

**Command corrections (the original lines in section 9 stand unchanged).** `npx tsc -p app-react --noEmit` does not resolve (`app-react` is a folder, not a tsconfig), and `npm run test -- <paths>` runs the bare `vitest` script without `app-react/vitest.config.ts`, so its path filters match nothing. Working forms: `cmd /c npx tsc -p app-react/tsconfig.json --noEmit` and `cmd /c npm run test:react -- src/chat/composer src/chat/actions src/jobs src/chat/state`. `cmd /c npm run build:react` is correct as written (tsc, then `vite build --config vite.config.react.ts`).

**Guard landed: `app-react/src/jobs/job-phase-guard.test.ts`, `describe("grep-no-stored-job-phase-outside-store")` (6 tests).** It walks every non-test `.ts`/`.tsx` under `app-react/src` (comment-stripped, `test/` skipped as fixtures), resolving the tree from `process.cwd()` candidates exactly like `chat/stream/stream-guards.test.tsx`. A phase counts as declared or stored outside the allowlist when a file (1) declares a named phase type (`JobPhase`/`ReplyPhase`/`DispatchPhase`/`ReplyJobState`/`JobState`), (2) writes a literal union of three or more machine phase words, or a two-word union on a `phase` field or `*Phase*` alias, (3) holds one in a `useState`/`useRef`/`useReducer` typed by that vocabulary (or seeded with a machine word) or in a second `create`/`createStore` cell with a `phase:` field, or (4) declares a G-2 ghost field (`generation`, `activeJobs`, `partyJobs`, `queue`, `attachedJobId`) outside `jobs/`. Allowlist, each grounded in the file: `jobs/**` (`job-types.ts` owns `JobKind`/`JobPhase`/`JobRecord.phase`; `job-reducer.ts` is the only writer; `job-store.ts` owns `JobStoreState`; `job-selectors.ts` derives `JobPresentationStatus`/`JobDockStatus` as labels), `chat/state/reply-job.ts` (`ReplyPhase`/`ReplyJobState` is the derived selector), `chat/composer/send-controller.ts` (`DispatchPhase`/`SendAttempt.dispatch`, never rendered), `chat/data/wire.ts` (`JobState`/`JobView.phase`/`WireTurnMeta.phase` is a string-typed read-only server mirror). Reads stay legal by construction: `.phase`/`.phaseLabel` reads, props annotated with the allowlisted type (`CommitInputs.phase`, `SendControlProps.phase` in `composer.tsx`), `turn-notice.tsx`'s two-word notice `kind` union, and the stream's own `phase: "reply" | "party" | "universe_reaction"`. Fail-on-regression was proved twice: a ten-snippet matrix (prop union, `useState<ReplyPhase>`, `useRef<JobPhase[]>`, `useState("queued")`, a second store cell, a new alias, four ghost fields) plus a temporary `tmp-phase-probe.ts` carrying `useState<ReplyPhase>` and `generation: string`, which failed two guard rules and was deleted. A paired legal matrix (six snippets) asserts the rules do not fire on reads, typed props, the wire mirror, or the stream phase.

**Defect found and fixed:** `shell/job-dock.tsx` declared its own `export type JobStatus = "queued" | "running" | "failed" | "done"` -- a byte-identical second declaration of `jobs/job-selectors.ts`'s `JobDockStatus`, which `selectWorstStatus` already returns and `job-surfaces.tsx` already passes into that prop. The guard flagged it; the fix imports `JobDockStatus` and deletes the local union (type-only, zero runtime change, `shell/job-dock.test.tsx` 8 tests still green). No allowlist entry was widened for it.

**Manual matrix (section 9) resolved into a coverage map.** The behavioural half of each item is asserted; nothing below was visually verified.

| Matrix item | Behavioural half, landed test | Visual half |
|---|---|---|
| 320 / 480 / 640 | `composer-t0.test.tsx` "renders the required group with the meter, textarea, and send control", "declares all five row-2 controls and never overflows Send or Stop"; `turn-action-bar.test.tsx` "turn-t0-320: the current row keeps four named icons and one kebab" | P6 matrix |
| 960 / 1280 / 1600 | none: no suite asserts a wide layout | P6 matrix |
| 200 percent zoom | none: happy-dom has no layout engine (P2-11) | P6 matrix |
| reduced motion | `use-stream-scroll.test.ts` "suppresses growth autoscroll under reduced motion", "uses an instant write on send under reduced motion" | P6 matrix |
| contrast scheme | `theme-adapter.test.ts` "writes one :root token block and flips the contrast flag"; `theme-matrix.test.ts` asserts `data-ui-contrast` per scheme | P6 matrix |
| coarse pointer | `composer-keys.test.tsx` "never sends on Enter for a coarse pointer, but does on Ctrl+Enter" | P6 matrix |
| two windows, draft last write wins | `draft-store-cross-window.test.ts` `draft-last-write-wins-cross-window` | P6 matrix |
| two windows, toast rule | `job-toasts.test.ts` `job-toast-focused-window-only`, "is focused-window only", "marks an unfocused arrival as handled" | P6 matrix |
| forced SSE disconnect | `job-stream.test.ts` "resumes by after, backs off 500/1000/2000, resets on a frame, and stops at job_done", "stops reconnecting on a 404 without backoff", "close() aborts the connection and never reconnects"; `use-transport-health.test.tsx` "follows navigator.onLine across the offline and online events", "reads the chat sync overlay's offline health"; `composer-draft.test.tsx` `draft-offline-kept` (Send disabled with the reconnect reason, text intact) | P6 matrix |

The visual, zoom, and contrast halves are P6's visual matrix, with `dev/kitchen-sink.tsx` and `dev/kitchen-sink.test.tsx` as their structural stand-in. No visual verification is claimed here.

**Docs verification outcome (no edit made).** `docs/subsystems/ui.md` already owns every Phase 4 fact: line 45's React row names `src/chat/composer` (draft key `chronicles.draft.<profile>`, browser-local `zustand/persist`, never a `ui_state` row), `src/chat/actions`, `src/jobs` (only job surface layer, one `JobRecord`), and `shell/job-surfaces.tsx`; line 56 holds "One job phase lives in `jobs/job-store.ts`" with `reply-job.ts` as the only reply selector and `SendAttempt.dispatch` as the only dispatch bookkeeping. Each was re-read against the tree and is accurate (`draft-store.ts:44` builds `chronicles.draft.${profileId}` through `persist` + `createJSONStorage`; `job-surfaces.tsx` mounts `useJobPolling` and `useJobStreamLease`). Adding anything would have duplicated a row in an 80-line file, so the file is unchanged.

**Residual, unchanged by this phase:** P3-10 still stands (no page composes `usePendingBoundary` or the card `actionBar`; that is P5), and the kitchen-sink's `useJobDock` memo duplication stays deferred. Section 11's last row is now landed by name; no other Phase 4 row exists.

## 10. State coverage summary

Covered by the Phase 3 table. The four gate states are explicit: `draft-*` (G-1), `reply-job-single-source` + `job-store-supports-n-jobs` (G-2), `composer-t0-*`/`turn-t0-*` (G-3), `stop-always-reachable` (G-4).

## 11. Tests

| Test | Phase | Asserts |
|---|---|---|
| `draft-survives-chat-switch` | 1 | type in A, switch to B, type, switch back: A intact |
| `draft-survives-reload` | 1 | `persist` hydrate before first paint, caret at end, no autofocus |
| `draft-cleared-on-accept` | 1 | cleared on 2xx only; a 4xx leaves the text in place |
| `draft-restored-pre-seal-failure` | 1 | attempt text restored; if the user typed again, Insert/Replace instead of overwrite |
| `draft-restored-on-precondition-failure` | 1 | no request, text never cleared (F19 precondition row) |
| `draft-offline-kept` | 3 | Send disabled with reason, text intact |
| `draft-last-write-wins-cross-window` | 3 | second window sees the persisted value; no conflict dialog, no crash |
| `send-no-optimistic-row` | 1 | no negative-id `ChatTurn`, no row before 2xx (F19) |
| `send-provisional-boundary-from-attempt` | 1 | `usePendingBoundary` text + requestId only; P3A owns placement |
| `send-request-id-retained` | 1 | same UUID in body, job record, error surface |
| `send-transport-retry-same-request-id` | 1 | network failure re-sends the same id and yields one job |
| `send-transport-exhausted-keeps-draft` | 3 | 3 failed tries -> inline error, text intact, `unconfirmed` card retained |
| `send-seal-on-first-delta` | 1 | seal when the row is unseen but text arrives |
| `send-stop-and-send-waits-terminal` | 3 | dispatch only after the cancelled job's terminal event, or after the 5 s cap |
| `send-queued-no-seal` | 1 | queued attempt writes nothing and does not seal (F3 queued case) |
| `send-disabled-while-queued` | 1 | Send disabled with reason; Stop reachable |
| `stop-and-send-seals-at-boundary` | 3 | prior turn short, new boundary, old text restored only if unsealed (F3) |
| `stop-before-seal-restores-text` | 3 | cancel queued -> draft restored, notice shown |
| `stop-completes` | 3 | after stop the turn is complete, no marker, composer idle (F10, M-18) |
| `failure-before-seal-restores-draft` | 3 | no row, error notice, draft restored (F10) |
| `failure-after-seal-keeps-history` | 3 | user row stays, no draft, repair via R2/R5 |
| `reply-job-single-source` | 1 | store state has no second status field; selectors only |
| `reply-job-done-is-idle` | 1 | done never maps to a phase |
| `reply-job-error-cleared-next-attempt` | 1 | superseded by a new attempt |
| `reply-job-error-survives-dismiss` | 1 | dismissing the card leaves the turn error notice |
| `job-id-reconcile-no-duplicate` | 1 | `attempt:<uuid>` -> server id is one record |
| `job-store-supports-n-jobs` | 1 | 5 concurrent records from different kinds; `useReplyJob` ignores image jobs |
| `job-feed-max-50` | 2 | 60 records render 50 cards |
| `job-dock-3-plus-n` | 2 | 3 cards and `+N` |
| `job-dock-collapsed-pill` | 2 | count + worst status |
| `job-no-toast-when-dock-visible` | 2 | `shouldToast` false when the card is in the dock |
| `job-toast-once-per-id` | 2 | 1 toast across 3 terminal events |
| `job-toast-focused-window-only` | 3 | popout unfocused does not toast |
| `job-thumbnail-from-image-view` | 2 | 40 px leading image from `ImageView.url`; no preview or lightbox in P3B (8.1.2) |
| `job-no-retry-action` | 2 | cards expose Stop/Open/Regenerate/Dismiss only |
| `job-card-presentation-state` | 2 | card `data-ui-state` is queued/running/paused/done/failed/cancelled; `paused` derives from retry/offline, `failed` from `error`, neither is stored |
| `composer-data-ui-hooks` | 2 | composer root surface/state/ready; state comes from `ReplyJobState` only |
| `job-missed-terminal-404` | 3 | closes as done + unconfirmed, no success toast |
| `composer-t0-320` | 2 | meter icon + textarea + send visible; no overflow entry |
| `composer-t0-480` | 2 | send labelled, 1-2 chips, 4 icons |
| `composer-t0-640` | 2 | all five row-2 controls |
| `composer-no-vertical-splitter` | 2 | no `Splitter` import in `chat/composer/**` |
| `composer-autosize-1-8-30dvh` | 2 | clamp and internal scroll past 8 rows |
| `enter-matrix-fine` | 2 | Enter sends, Shift newline, Ctrl sends |
| `enter-matrix-coarse` | 2 | Enter newline, Ctrl sends, button sends |
| `ime-never-sends` | 2 | `isComposing`/229 returns before commit |
| `slash-focus-retained` | 2 | activeElement stays the textarea; Enter inserts only |
| `slash-insert-at-cursor` | 2 | middle-of-text insert preserves the tail |
| `token-meter-debounced` | 2 | 1 request per 300 ms burst; failure non-blocking |
| `turn-t0-320` | 2 | Stop-or-Delete/Edit/R2/variants/Copy/Kebab visible |
| `swipe-no-cascade-no-badge` | 2 | party and follow-up text unchanged; no stale badge (F13, M-14) |
| `regenerate-confirm-names-deletion` | 2 | body carries computed counts (M-17) |
| `regenerate-older-is-r4` | 3 | later turns named and deleted (F23) |
| `actions-disabled-under-generation` | 3 | R2/R3/R4/R5 blocked whenever live; R6/Edit/R1 blocked only in range; Stop present (M-21) |
| `coverage-older-target-blocked` | 3 | R2 on an older boundary is blocked while a newer turn is live |
| `coverage-r6-older-row-allowed` | 3 | deleting an older committed row is still allowed during a generation |
| `enter-never-stops` | 2 | Enter with an empty draft during `running` inserts a newline |
| `stop-replaces-disabled-action` | 3 | Stop item present in the same menu |
| `menu-kebab-context-identical` | 2 | same `MenuAction[]` from both entries |
| `broken-generate-reply` | 2 | R5 on an empty tail, no delete step (F22) |
| `delete-one-response` | 2 | committed row removed, ordinals unchanged (F24) |
| `delete-boundary-deletes-turn` | 3 | bounded turn delete, never later turns (F24, TR-16) |
| `mutation-refetch-after-range-delete` | 3 | turns + sync invalidated and refetched (C-16) |
| `grep-no-stored-job-phase-outside-store` | 4 | no stored job phase outside `job-store`; `SendAttempt.dispatch` and `ReplyJobState.phase` are the only allowed shapes |

## 12. Risks

| Risk | Mitigation |
|---|---|
| M-6 not landed: no boundary-row signal | seal on the first `start`/`delta` or the terminal state; the attempt restores the text on a pre-seal failure |
| R2-R4 server primitive absent | actions render disabled with "Server refactor pending"; no client-side delete simulation |
| No server M-21 check | UI guard plus single-flight; `409 busy` handled; risk stays until SR-6 |
| Range delete emits no event | C-16 refetch on every mutation success |
| Stop & Send races the cancel | wait for the cancelled job's terminal event (5 s cap) before dispatch; `409` keeps the draft |
| Seal signal never observed | seal on first `start`/`delta`, on terminal, or after a 10 s forced seal; the attempt is always deleted |
| `request_id` not echoed by the server | seal by position with one attempt per chat; no server change |
| Automatic retry duplicates a send | same `request_id` for 5xx/timeout; the server dedupes by it; a 4xx starts a new attempt; exhausted 5xx keeps an `unconfirmed` card instead of silently deleting it |
| Token meter adds a request per pause | 300 ms debounce, abort, 50-entry cache, non-blocking failure |
| `localStorage` unavailable or full | `persist` falls back to memory for the session; one log line; send never blocked |
| Two job records for one attempt | `requestId` reconciliation test in Phase 1 |
| Toast duplication across popouts | focus rule + Mantine id dedupe |
| Mode menu drifts into unsupported modes | A-1 fixes the set at two (Chat, Image) |
| Party card suggests a per-member regenerate | A-2 removes it |
| Greeting edit is silently overwritten by scenario settings | `syncGreetingTurnLocked` rewrites the newest greeting on scenario change (`turns.go:65-115`); show "edited greeting may be replaced by scenario changes" in the greeting kebab |
| Composer height feeds the dock offset | measured `ResizeObserver` -> `--ui-dock-offset`; if it fails, the dock falls back to its own bottom margin |
| Two windows edit the same draft | accepted last-write-wins at draft level; no dialog, because a draft is ephemeral (C-8) |
| `composer` is missing from the server `ConfigDomains` allowlist, so `composerPrefs.reset()` 400s today | P3B only reads `confirm_cancel`; the reset fix belongs to P4A/settings, not here |

## 13. Amendments and specification corrections

| ID | Spec claim | Reality | Proposed text |
|---|---|---|---|
| A-1 | Composer mode menu "e.g. Chat/Continue/Impersonate" (2.6) | only `chat` and `image` consume draft text; party takes no text; continue is a turn action; impersonate has no engine | Amend to **Chat / Image**; Party, `db`, and `search` stay commands; Continue stays a turn action; Impersonate is deferred with no UI |
| A-2 | Party member row offers "Regenerate member" (2.5) | SR-1 forbids a single-member regenerate; R3 is the block regenerate and lives on the primary card | Amend the party row to Copy / Kebab [Edit, R6, Details]; R3 moves to the primary message |
| A-3 | Job cards and error tables offer "Retry" (3.7, 4.10) | there is no job-retry endpoint; provider retries are server-owned and transport retries are automatic; a text retry would be an unconfirmed destructive regenerate (M-17) | Remove Retry from job cards and from send-error copy. Repair is a new command (Open + R2/R4/R5, or image regenerate). Transport reconnect is silent and automatic |
| A-4 | Send button has three states (2.6) | M-6/F19 add a queued window in which nothing is persisted | Add a fourth composer state, but keep one control: Send disabled with a reason plus a separate Stop. Not a "Cancel queued" primary |
| A-5 | "a configurable chip can send immediately" (2.6) | no per-quick-reply flag exists | Bind it to `prefs.composer.sendImmediately` (a name list, UI-only); no server field |
| A-6 | Token meter "draft tokens" (2.6, 4.2) | the only cheap counter is `POST /tokens`, which excludes prompt and history | Label the meter "draft only" and state the exclusion in the tooltip |
| A-7 | "Send failure ... Retry" (2.6, 4.2, 4.10) | a send failure is a transport or validation event, not a job retry | Amend to: automatic idempotent re-send; on definitive failure, inline error + request id; the text stays; the user may send again |
| A-8 | "Image completion ... toast if the dock is collapsed or the window is unfocused" (3.7) | a toast in an unfocused window is never seen (5 s), and toasting in every window duplicates | Amend to: toast when the card is not visible in the expanded dock, the document is visible, and this window has focus. Otherwise the rail badge and dock pill carry the count; failure toasts persist until dismissed |
| A-9 | Connection picker "writes `PATCH /chats/{id}/settings {connection_id}`" (C-6) | no `/chats/{id}/settings` route exists; the chat settings patch is `PATCH /chats/{id}` taking `chat.SettingsPatch` (`httpapi.go:220`, `chat/settings.go:25`) | Amend to `PATCH /chats/{id} {connection_id}`, then invalidate `['chat',id,'session']` (the query that carries `connection_id`) |
| A-10 | "Only the overflow trigger is pinned; the rest may collapse" (C-1) | it contradicts the phase's own width table: at 320 the row is "4 icons + 1 chip + overflow" (5.13.3), which means mode/connection/starred/overflow stay visible and the chips are what collapses | Amend C-1 to: mode, connection, starred, and the overflow trigger render as icon targets down to 320; the quick-action chips are the collapsible group |
| A-11 | `/image` and `/img` "both consume the draft text" (C-6) | they are different server paths: `Mode:"raw"` skips history and the prompt-writing model (`/image`), an empty `Mode` runs the two-step path (`/img`), and any other value is a 400 (`chat/image.go:59-84`) | Amend to: `/image` posts `{mode:"raw", prompt, request_id}`; `/img` and the composer's Image mode post `{prompt, request_id}` |

## 14. Review resolutions

The reviewer answered the open questions. They are recorded here as decisions, not questions.

| Was | Resolution | Effect on this page |
|---|---|---|
| Q-1 draft storage | Use zustand `persist` over `localStorage`; do not hand-roll a mirror. A draft is short-term, not data, but a popout needs the same value. | C-8 rewritten: one `persist` store, no rev field, no conflict dialog, 24 h TTL, 50-chat cap |
| Q-2 clear timing | Cleared after the server accepts (2xx). | C-9: clear at accept; attempt restores only on a pre-seal failure |
| Q-3 serial sends | Serial operations disable Send and keep Stop; multi-request surfaces (guided, image batch) are the concurrency case. | C-10 and C-12: Send disabled while queued; store is N-job; the reply composer never multiplexes |
| Q-4 retries | Retries are not a UI feature. Provider retries are server-owned; browser-server failures use standard automatic reconnection. The UI is a command interface. | 5.9.1 added; job cards lost Retry (A-3); send uses idempotent re-send with one `request_id` |
| Q-5 retention | Whatever is logical: dismiss-only, cap 200, feed 50. | C-12 unchanged |
| Q-6 composer height | Resolved here: P3B measures and publishes `--ui-dock-offset`. | C-1 |

**Approved defaults (2026-12-11):** draft TTL 24 h; transport retry 3 tries with 0.5/1/2 s backoff; job cap 200, feed 50; token meter 300 ms.

**No blocking questions remain.** A-1..A-8 are approved as written; the defaults above are the implementation values.

## 15. Next session

P3A consumes `ReplyJobState` and `usePendingBoundary` from `src/chat/state/reply-job.ts` and must not read `job-store` directly. P4B consumes the N-job selectors for guided generation and must not add its own job state. P5 consumes the job `open` intents for its window kinds and must not add a second toast path. P6 reads section 11 for the parity tests. No later session re-plans the composer, the draft, the job store, or the R1-R6 entry points.

**Approved.** No later session re-plans the composer, the draft, the job store, or the R1-R6 entry points; a defect found during implementation returns here as an amendment.
