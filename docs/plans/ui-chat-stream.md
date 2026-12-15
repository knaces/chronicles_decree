# Chat stream: projection, states, scroll, virtualization (P3A / D-167)

**Status:** APPROVED (2026-12-11; [ui-integration-lock.md](ui-integration-lock.md) I-23/I-25). Consumer plan. **This page does not define the turn model.** The model, the refactor, and the per-flow step table live in [chat-turn-flow-position.md](chat-turn-flow-position.md) section 6 (M-1..M-21, TR-1..TR-16, MODEL LOCKED). Nothing here may redefine scope, swipe grouping, or the boundary rule.

**Server gate:** [chat-turn-server.md](chat-turn-server.md) is APPROVED FOR IMPLEMENTATION. B1 ships with server S1 and B2 with S2/S3 ([ui-integration-lock.md](ui-integration-lock.md) I-22). See section 1 for what is *not* gated.

**Session:** P3A of [ui-refactor-roadmap.md](ui-refactor-roadmap.md). **Design contract:** [ui-design-spec.md](ui-design-spec.md) 3.1-3.5, 4.1. **Upstream:** [ui-foundation.md](ui-foundation.md) 6.3, 7, 12, 13.1.

---

## 1. Sequencing: what waits, and what does not

The turn refactor and the stream renderer are not the same work, but three stream states are outputs of the refactor. Delay the dependent half; build the independent half now against fixtures.

| Stream concern | Depends on the refactor? | Why |
|---|---|---|
| One scroll owner, pin threshold, jump-to-latest, scroll-to-turn | **no** | needs "an ordered list of turns", not a turn definition |
| Virtualization boundary (sealed > 60), hot region, anchor preservation | **no** | keyed by boundary id |
| Card anatomy, prose font token, reasoning/media no-scroll rules | **no** | pure presentation |
| Variant control rendering (`n/m`, prev/next, <520px menu) | **no** (rendering) | needs `{current,total}` from the annotation; the annotation is TR-1 |
| Progress contract for `LiveTailBorder` | **no** | consumes the swipe shape, not the DB |
| Boundary card source = the DB user row | **yes** (TR-3, TR-9, TR-10) | the boundary is currently re-rendered as a slot. The row is written after the payload is dispatched, so the card is provisional until it lands (M-6) |
| Whole-turn, block, and from-here regeneration (D-169 F20-F23) | **yes** (TR-6) | none of these operations exists today, so a turn can only be regenerated message by message, leaving a mixed turn |
| Cancel/stop leaving a visible result | **yes** (TR-5) | today the prefix is written only when the next message is sent, and is lost on restart |
| `failed` | **yes** (P3B job store + TR-7) | `slot.error` is unreachable |
| `broken` primary action | **yes** (TR-6) | no endpoint can start generation for an existing boundary |
| Sealed vs live distinction | **yes** (TR-1, TR-10) | currently an id set, not a scope |
| Paging survives history merge | **yes** (TR-14) | a merge wipes older pages |

Rule: a phase marked B below does not start until its D-169/S prerequisite is authorized and landed (I-22). A phase marked A ships against a fixture model and is the only work this page authorizes independently.

---

## 2. Projection of the signed model

`projectStream` is pure and total. It reads DB rows and one annotation; it never decides membership.

```ts
// src/chat/stream/types.ts
export type Stage = 'primary' | 'party' | 'followup';   // main | party:<id> | universe:<n>

export interface StageAnnotation {           // one message's candidates (M-4)
  stage: Stage; member: number | null;
  candidates: string[]; index: number;
  pending: boolean;
  streaming?: boolean;                        // text arrived: set once on the first non-empty delta
}

export interface TailAnnotation {            // the buffer, for one turn
  stages: StageAnnotation[];                 // ordered as rendered
  pending: boolean;                          // derived: an active generation covers a stage (M-18)
  phase?: 'reply' | 'party' | 'universe_reaction';   // drives progress
}

export interface TailRow {
  row: ChatTurn;                             // the DB row - always the render source (M-1)
  stage: Stage;
  provisional: boolean;                       // row.ts === 0
}

export interface TurnItem {
  kind: 'turn' | 'greeting' | 'orphan';
  key: string;                               // `turn:<openerId>` | `orphan`
  ordinal: number;                           // M-11; a greeting takes one too
  opener: ChatTurn | null;                   // role=user, or owner_kind=greeting; null for orphan
  tail: TailRow[];
  annotation: TailAnnotation | null;         // null = sealed
}

export interface Placeholder {               // M-7, positional reservation, no row
  stage: Stage; member: number | null;
  afterRowId: number; reservedPosition: number;
}

export interface StreamModel {
  items: TurnItem[];
  placeholders: Placeholder[];
  orphanTail: ChatTurn[];
  status: StreamStatus;
  sealedCount: number;
  progress: { steps: number; done: number };
}
```

### 2.1 Algorithm

1. Rows come from the Query pages plus the snapshot window. Sort by `position`, tie-break `id`; dedupe by `id`, preferring `ts > 0`. Reject `id < 0` (there should be none after TR-11).
2. A **boundary** is a row with `role === 'user'` or `meta.owner_kind === 'greeting'`. A greeting is a turn opener like any other and takes an ordinal (M-11, M-19); `kind` records which sort of opener it is.
3. Partition at every boundary. Rows after a boundary are its tail; an appended greeting opens a new turn rather than joining the previous one. **No row is ever moved out of its turn** (M-1).
4. `row.stage` from `meta.slot`: `main` -> `primary`, `party:<id>` -> `party`, `universe:<n>` -> `followup`. Missing meta falls back to position order.
5. `annotation` = the overlay annotation for the current turn, else `null`. Sealed and live differ by this field alone.
6. `placeholders` merged into their turn by `afterRowId`, ordered by `reservedPosition`. A cancel or an early error **deletes** the placeholder; nothing is inserted into the list to make room (M-15).
7. `status`: `greeting`, `idle`, `pending` (placeholders without text), `streaming` (annotation pending with text), `completed`, `broken` (last row is a boundary, no placeholders, no active generation). An error notice is layered by section 3; it is not a state.
8. `sealedCount` = turns before the current one, where current = the turn whose boundary id equals the overlay anchor.
9. Dev assertions: no `tail[].row.role === 'user'`; every `opener` is `role=user` or a greeting; no duplicate `row.id`; every annotation belongs to the current turn; every placeholder's `afterRowId` exists.

### 2.2 Two revisions

Text mutates in place and notifies at most once per animation frame (`chat-sync.ts:538-548`, `:701-706`). Projecting per token would re-run the projection, re-measure the virtualizer, and re-render every card.

A stage's first non-empty delta is structural, not text: `stream_delta` sets `StageAnnotation.streaming` once (one `structureRev` bump) and `placeholdersFromStages` drops that stage's reservation, so `pending -> streaming` and `progress.steps` move without the root subscribing to text. Every later token stays text-only, and a retraction that empties the stage clears the mark with one bump.

| Revision | Bumped by | Recomputes |
|---|---|---|
| `structureRev` | commit, patch, delete, move, snapshot, page append, placeholder change, `swipe_index` | `projectStream`, keys, ordinals, `sealedCount` |
| `textRev:<stageKey>` | delta, retract, final | that stage's text only |

`projectStream` is memoized on `structureRev` and reads text through a mutable ref. A tail row subscribes per stage; the stream root never subscribes to text. The Lit build relies on this incidentally (`chat-history.ts:191-193` subscribes only to `layout||history`); here it is the contract, and a render-count spy enforces it.

---

## 3. State sourcing (dependent)

Only what the stream must show, and where each state comes from. `failed` and `broken` are unavailable until D-169 lands; until then they render as a warning on a pending tail, never as a fabricated badge.

| State | Source | Requires |
|---|---|---|
| pending | an **active generation** covers that response (M-18). No stored flag, no marker | TR-5 (derive from the generation registry) |
| complete | no active generation: full, short, or absent text are all the same state | - |
| error notice | the attempt ended in error. Surfaced forward, cleared when the next attempt starts, never persisted | P3B store |
| broken pipeline | last row is a boundary, no placeholders, no active generation | F22 for the action |
| stale (row) | `meta.prompt.stale` | - |
| out of sync | sync health selector | one read-only getter |
| sealed | `annotation === null` | TR-10 |

`ReplyJobState = { phase: 'idle'|'queued'|'running'|'error'|'cancelled'; error?: string; requestId?: string }` is P3B's; this page consumes it and nothing else.

Trap: `ChatSyncStore.active` reports capability, not health, and stays `true` through a dead stream. A UI that trusts it freezes silently.

---

## 4. Streaming text mechanics

### 4.1 Retraction

The server retracts streamed text (boundary spans); the client throws `StreamMismatchError` on a mismatch (`chat-sync.ts:550-567`). Text is replaceable, not append-only: markdown parses the whole stage text per `textRev`; an incomplete trailing delimiter renders literally; the caret is a separate node after the last text node; a mismatch remounts the card by `key={rowId}`.

### 4.2 Grouped party

`grouped` streams one text carrying `<turn character="Name">` sections and commits one row per member. The live view needs a parser the design spec does not mention:

- `PartyStreamParser(text) -> Block[]` splits complete spans;
- an unterminated trailing `<turn ...>` renders as a plain block and re-parses on the next delta;
- empty sections are silence; wrappers and `OFFSTAGE` are stripped;
- on commit the provisional grouped line is replaced by per-member rows; the anchor is the group start so the swap does not scroll.

Grouped mode is supported server-side and never fabricates a speaker (D-169 C-1); if grouped is retired, delete the parser.

### 4.3 Rows that are not messages

`meta.system` rows other than the greeting render in turn details (role, origin, position, preview). Never a message, never counted in progress, never a scroll target. Replaces the silent drop in `chat-history-rows.ts:38`.

---

## 5. Progress for `LiveTailBorder` (closes foundation U-6)

`completedSlots / totalSlots` is the wrong denominator: `grouped` reserves a `party:group` placeholder that produces N rows and never commits, and the client cannot know whether 2b/2c will run. A slot-count ring stalls below 100% and can move backwards.

P3A owns one progress contract: `StreamModel.progress` is `{steps, done}`. `LiveTailBorder` consumes exactly that pair and never a slot or row count (P2 F-12/F-18, foundation 6.8/12).

| Field | Value |
|---|---|
| `steps` | stages present in the annotation (`primary`, `party`, `followup`) |
| `done` | stages whose selected candidate is committed to a row |
| `progress` | `steps === 0 ? 0 : min(done/steps, streaming ? 0.99 : done/steps)` |
| `state` | `pending` (no text), `streaming` (any text), `completed` |
| excluded | greeting, sealed turns, an empty party list, a `party:group` placeholder with no text |

The border unmounts on completion, so a full ring is never visible. `LiveTailBorder` is imported by `live-tail.tsx` only; reduced motion falls back to P2's static ring.

---

## 6. One scroll owner

### 6.1 Structure

```text
ChatStream                              the only overflow-y:auto in the center
  stream-status (out-of-sync banner)    chrome, sticky, outside content flow
  [virtualized sealed turns]            only when sealedCount > 60
  hot region                            last sealed turn + boundary + tail + placeholders
  JumpToLatest                          fixed above the composer, outside the flow
```

No card, reasoning block, or media block sets `overflow-y` or a scroll `max-height` (spec 1.3 rule 5, 2.11; enforced by a CSS assertion test over `src/chat/stream/**/*.css`).

### 6.2 Rules

| Rule | Value |
|---|---|
| Pin test | `scrollHeight - scrollTop - clientHeight <= 48` |
| Initial / chat switch / branch | pinned |
| Auto-scroll | only while pinned, `rAF`-coalesced; `auto` for text growth, `smooth` for send; none under reduced motion |
| Unpin | leaving the threshold; upward wheel/touch; `PageUp`/`ArrowUp`/`Home`; pressing an older row |
| Send | always pin + `scrollToLatest` |
| Selection / regenerate | preserve pin; anchor by row id; never `scrollIntoView` |
| Shrink (retraction) | re-pin only if already pinned |
| Jump pill | `!isPinned && pendingTurns > 0`; click pins |
| Scroll-to-turn | unpin, center, 1.5s highlight; virtualized target -> `scrollToIndex` then measure; unloaded target -> load pages, else `Turn not loaded` |
| Page prepend | capture first visible row id + offset; restore by measured delta; if the id vanished -> `History refreshed` + pill |
| Placeholder -> row swap | heights reserved; assert delta <= 2px while pinned |
| `overflow-anchor` | `none` |

### 6.3 Virtualization

| Rule | Value |
|---|---|
| Threshold | `SEALED_VIRTUALIZE_THRESHOLD = 60` **loaded** sealed turns |
| Below | no virtualizer mounted |
| Above | `@tanstack/react-virtual`, one item per turn, `overscan: 6`, dynamic `measureElement`, key `turn:<boundaryId>` |
| Never virtualized | the tail, the current boundary, and the last sealed turn (hot region), so streaming and jump-to-latest never target an unmounted node |
| Item array identity | memoized on `structureRev`; a fresh array per render re-captures the anchor and nulls measurement (the Lit scroller pays this today: `chat-history.ts:190/240`) |

### 6.4 Paging

Pages live in the Query cache (`['chat', id, 'turns']`, infinite, newest first). The history merge writes the **newest page only**, by id, and never replaces the array (TR-14). Invariant: `oldestLoadedPosition` survives any number of structural events.

---

## 7. Data layer

| Layer | Owner | Rule |
|---|---|---|
| Snapshot | Query `['chat', id, 'sync']` | one fetch on open and on resync; seeds the annotation store |
| Turn pages | Query `['chat', id, 'turns']` infinite | appended, never replaced |
| Annotation | `zustand/vanilla` `chat-overlay.ts` | swipes, selected, placeholders, anchor, epoch, seq, health; written only by SSE and the load triggers |
| Projection | `project-stream.ts` | memoized on `structureRev` |
| UI-only | `stream-ui.ts` (memory) | reasoning expanded, media collapsed, focus, pending scroll target |

`SyncGapError`/`StreamGapError`/`StreamMismatchError` -> clear swipes and placeholders, invalidate sync + turns, keep the anchor id. Query never writes UI state; the annotation store never fetches. Buffer-to-row writes are debounced (D-169 M-16, O-7) and flush on finalize, stop, new generation, and page hide. `chat_sync:1` is required (D-169 6.3 O-2); without it the stream renders `ErrorBlock` with the server version.

---

## 8. Card binding deltas

Only what the design spec does not already specify.

| Piece | Binding |
|---|---|
| Boundary card | renders the DB `role=user` row (M-1); `data-role="boundary"`; no slot-derived source |
| Greeting card | a greeting is a turn opener with prefilled content (M-19): same card anatomy, ordinal included, `R1` swipe over `chat_info.greetings` and `R6` delete only - `R2`-`R5` are absent because there is nothing to generate |
| Mid-turn cut | a short tail (early send, branch cut) is `complete`, not broken and not a missing response (M-18) |
| Tail group header | composition from stages: `Universe`, `Universe + Party (3)`, `+ Follow-up`; collapsed `Party: 3 replies`; label numbered per M-11 |
| Message card | `provisional` rows hide `#id`, `Edited`, `Compressed`, timestamp; `stage` supplies the badge and start-border colour |
| Follow-up | `universe:<n>` with n>1 renders n cards, each badged `Follow-up`; no merge |
| Variants | `n/m` from `{index+1, candidates.length}` **per message** (M-4); control appears only when `annotation !== null` and that message has more than one candidate |
| Primary swipe | non-destructive and unmarked (M-14). Repair is explicit: R1 swipe again, R2/R3/R4 regenerate (destructive, stated in the confirm), or R6 delete. Never auto-regenerate; never badge the party rows because their spine was swiped |
| Party nesting | party messages are second-class (M-13): nested under the universe spine with a connector, never a turn opener, never part of the turn label's leading noun |
| Reasoning | collapsed preview or full height; **no inner scroll**; expansion stored per row id |
| Media | anchored by `anchor_turn_id`; reserved ratio; no inner scroll; cancelled images absent |
| Actions | sealed rows: copy/edit/branch/delete - no per-row regenerate (M-17); live rows never hover-gated; rows covered by an active generation hide or disable edit/delete/move, with a stop action in their place (M-21); regenerate entries are R1-R6 of D-169 6.2; kebab and context menu share one `MenuAction[]` |
| Prose | `data-ui-prose` = `font-size: var(--ui-font-chat); line-height: var(--ui-line-height)`; chrome uses `--ui-font-body` (closes foundation U-9) |

### 8.1 Test hooks (`data-ui-*`)

P3A owns the hook values for the surfaces it renders; P2 owns the contract (foundation F-21 / 6.8). E2E and visual tests select only these attributes, never Mantine classes (I-38).

- `ChatStream` root: `data-ui-surface="chat-stream"`; `data-ui-state` = `StreamModel.status` (`greeting|idle|pending|streaming|completed|broken`), with the layered error notice reported as `error`; `data-ui-ready="surface"` once the snapshot is applied and the first projection is painted.
- Boundary card `data-ui-surface="chat-boundary"` (`data-role="boundary"`); greeting card `data-ui-surface="chat-greeting"`; tail group `data-ui-surface="chat-tail"`; live tail `data-ui-surface="live-tail"` with `data-ui-state` = the progress state (`pending|streaming|completed`).
- State-kit blocks (`EmptyStateBlock`, `ErrorBlock`, `SkeletonBlock`) keep P2's `data-ui-state="<empty|loading|error|content>"`; the out-of-sync banner is the `error` block.
- A `data-ui-state` value exists only if `StreamModel.status` or an annotation field produces it; no hook is read from a Mantine class, a CSS selector, or a local component flag.

---

## 9. Phases

### Phase A1 - Scroll owner and virtualization (independent)

**Status:** landed 2026-12-12. Verification: 80 tests across `src/chat/{stream,state}` (full suite 523/523 over 40 files), `npm run build:react` and `tsc -p app-react` clean; no `webui/app/**` or `server/**` change.

**Files.** `src/chat/stream/{types.ts, project-stream.ts, chat-stream.tsx, use-stream-scroll.ts, virtualizer.ts, jump-to-latest.tsx}`, `src/chat/state/stream-ui.ts`, tests. Model supplied by a fixture adapter that implements the section 2 types; the adapter is replaced by the real overlay in A2/B1.

**Landed beyond the file list.** test-only `src/test/stream-fixtures.ts` (`createFixtureModel` memoized through `createProjectionCache`); `@tanstack/react-virtual@3.14.34` added to `webui/package.json`.

**Invariants.** one `overflow-y` in the subtree; tail never virtualized; hot region always mounted; item array memoized; pin semantics from 6.2.

**Exit.** 60/61/500-turn matrices; unpinned streaming; retraction; prepend survives three fixture commits.

**A1 decisions (binding on A2).**

| Decision | Value |
|---|---|
| Row wire shape | `ChatTurn` mirrors `server/src/storage/chatlog.go`; owner kind is `meta.owner_kind`, never a top-level field |
| Status precedence | no rows `idle`; greeting-only `greeting`; placeholders or pending-without-text `pending`; pending with text `streaming`; annotation not pending `completed`; else last row a boundary `broken`; else `completed` |
| `progress` | `steps` = annotated stages with a non-empty candidate or a committed row; `done` = stages with a non-empty selected candidate committed to a `ts > 0` tail row of the current turn; `steps: 0 -> done: 0` |
| Reserved height | `PLACEHOLDER_RESERVED_HEIGHT = 72`, shared by the A1 row shell and the placeholder; A2 keeps the swap height-neutral at that seam |
| Mount points | sub-threshold sealed turns mount under `data-stream-sealed`; the hot region is the last sealed turn plus the current turn; `data-stream-boundary` is emitted only for the current turn |
| Scroll-to-turn miss | `onRequestTurn` runs before `Turn not loaded`; real paging is B1 and still returns the notice until then (superseded by B1: real paging landed and the notice is now the genuine-miss case, single-owned by the host) |
| Reduced motion | suppresses automatic growth scrolling only; an explicit send or jump scrolls instantly |
| Mount scope | A1 mounts no shell surface; the kitchen-sink mount is A2's exit |

### Phase A2 - Cards, live tail, progress (independent of the refactor, dependent on `{current,total}`)

**Status:** landed 2026-12-12. Verification: 161 stream tests over 21 files (full suite 633/633 over 58 files), `npm run build:react` exit 0 with the entry unchanged at 394.11 kB / 124.00 kB gzip and no kitchen-sink/dev chunk emitted, `tsc -p app-react/tsconfig.json` clean, and a `git status --porcelain` baseline diff with zero new entries (no `webui/app/**`, no server file).

**Files.** Core `src/chat/stream/{chat-stream.tsx (additive seam only), stage-text.ts, markdown-stream.tsx, party-stream-parser.ts, variant-control.tsx, reasoning-block.tsx, media-block.tsx}`; cards `src/chat/stream/{boundary-card.tsx, greeting-card.tsx, message-card.tsx, live-slot.tsx, live-tail.tsx, tail-group.tsx, stream-turn.tsx}`; host `src/dev/{stream-demo.ts, kitchen-sink-path.ts, kitchen-sink.tsx}` plus a DEV-only mount in `src/main.ts`; one test per module. Dependencies: `react-markdown`, `remark-gfm`, `rehype-sanitize` (design spec 0.1 markdown row); the `@mantine/code-highlight` code-block bridge was deferred here and landed 2026-12-13 as `src/chat/stream/code-block.tsx` (lazy import + `plainTextAdapter`, CSS inside `mantine`; see [ui-dependency-audit.md](ui-dependency-audit.md) row 4). **No CSS modules and no new CSS pipeline:** inline styles with `var(--ui-*)` in the existing layers, which is the repo convention this page's earlier "CSS modules" wording predates.

#### A2.1 Additive `ChatStream` seam (A1 contract unchanged)

A1's `renderRow` sees tail rows only, so it cannot express a turn-opener card, a tail-group header, or one border around the live group; `onNotice` exists on `StreamScrollOptions` but is not forwarded. A2 adds exactly three things and changes no default:

| Addition | Contract |
|---|---|
| `onNotice?: (message: "Turn not loaded" \| "History refreshed") => void` | forwarded to `useStreamScroll({onNotice})`; absent = A1 behavior |
| `renderTurn?: (item: TurnItem, ctx: StreamTurnContext) => ReactNode` | when supplied it replaces the whole inner turn body (opener + tail + that turn's placeholders); the A1 wrapper stays - `data-stream-turn`, `data-stream-boundary`, `data-stream-greeting`, virtualized positioning, hot-region membership |
| `StreamTurnContext` | `{ isLive: boolean; highlight: boolean; placeholders: Placeholder[]; onGrowth(): void }`; `placeholders` = model placeholders whose `afterRowId` belongs to this turn; `onGrowth` = `scroll.handleGrowth`, because a text-only delta does not re-render the root and the live slot must still drive pinned growth |

Defaults unchanged: `renderRow`/`renderPlaceholder`/`RowShell` emit the same DOM, so every A1 test passes untouched. A2 adds no second viewport, second virtualizer, or `overflow-y`.

#### A2.2 Card components

Render order = projection order; Mantine `Paper`/`Group`/`Stack`/`Text`/`Badge`; inline `CSSProperties` with `var(--ui-*)`; prose carries `data-ui-prose` (closes foundation U-9); every card root carries `data-stream-row` so prepend anchoring and scroll-to-turn keep working.

| Module | Export | Contract |
|---|---|---|
| `boundary-card.tsx` | `BoundaryCardProps { row; ordinal; actions?: MenuAction[] }`, `BoundaryCard` | `data-ui-surface="chat-boundary"`, `data-role="boundary"`; full width of the stream, `minWidth:0`, no measure cap; header You / `#id` / ordinal; source is the DB `role=user` row (M-1) |
| `greeting-card.tsx` | `GreetingCardProps { row; ordinal; variants?; actions? }`, `GreetingCard` | `data-ui-surface="chat-greeting"`; violet start border, Turn 0 label, R1 swipe / R6 delete only (M-19) |
| `message-card.tsx` | `MessageCardProps { row; stage; provisional; variants?; reasoning?; media?; actions?; live? }`, `MessageCard` | `data-ui-surface="chat-message"`, `data-role="message"`, `data-stream-stage`; stage badge plus start-border colour; `provisional` hides `#id`, Edited, Compressed, timestamp (section 8) |
| `variant-control.tsx` | `VariantControlProps { index; total; onPrev?; onNext?; disabled? }` | `n/m` from `{index+1, total}` (M-4); measured width below 520 -> `Menu` "Variants (n)" via `useElementSize` |
| `reasoning-block.tsx` | `ReasoningBlockProps { text; expanded; onToggle }` | collapsed preview or full height; NEVER `overflow-y`, scroll `max-height`, or an inner scroller (spec 1.3 rule 5, 2.11) |
| `media-block.tsx` | `MediaItem`, `MediaBlockProps { items; expanded; onToggle; onOpen? }` | reserved `aspectRatio`, `maxHeight` in `dvh`, no inner scroll, cancelled items absent (host filters); `onOpen` hook only - the official lightbox is P5 |
| `markdown-stream.tsx` | `MarkdownStreamProps { text; streaming?; caret? }` | `react-markdown` + `remark-gfm` + `rehype-sanitize`; whole stage text re-parsed per `textRev`; an incomplete trailing delimiter renders literally; caret is a separate `[data-stream-caret]` node after the rendered block; no `dangerouslySetInnerHTML` |
| `party-stream-parser.ts` | `PartyBlock { character; text }`, `PartyParse { blocks; trailingOpen }`, `parsePartyStream(text)` | complete `<turn character="..">` spans split; an unterminated trailing span renders as a plain block with `trailingOpen: true`; empty sections dropped; wrapper and `OFFSTAGE` markers stripped; pure |
| `stage-text.ts` | `StageTextStore`, `createStageTextStore()`, `useStageText(store, stageKey)` | per-stage text plus revision via `useSyncExternalStore`; the root never subscribes to text (section 2.2). `stageKey` = `meta.slot` (`main`, `party:<id>`, `universe:<n>`) with `primary`/`party`/`followup` accepted as aliases |
| `live-slot.tsx` | `LiveSlotProps { stage; text; placeholder; onGrowth; variants?; actions? }`, `LiveSlot` | no text -> reserved box at `PLACEHOLDER_RESERVED_HEIGHT`; text -> `MarkdownStream`, or `parsePartyStream` when `stage === "party" && member === null` (grouped); caret; calls `onGrowth` on text growth; text source = the stage's committed row when `ts > 0`, else `StageTextStore` |
| `tail-group.tsx` | `TailGroupProps { item; rows; placeholders; systemRows?; ... }`, `TailGroup` | `data-ui-surface="chat-tail"`; header composition `Universe` / `Universe + Party (3)` / `+ Follow-up`, collapsed `Party: 3 replies`; party nested under the spine with a connector, never a turn opener (M-13); connector accent only while live; `meta.system` rows surface in a details `Popover`, never a message (section 4.3) |
| `live-tail.tsx` | `LiveTailProps { state; progress; children }`, `LiveTail` | the only product importer of `LiveTailBorder`; mounts only while the current turn has an annotation and the status is `pending` or `streaming`; `progress` is `StreamModel.progress` verbatim |
| `stream-turn.tsx` | `StreamTurn(props)` | the `renderTurn` implementation: opener card by `item.kind` + `TailGroup`; ordinals from `item.ordinal` |

#### A2.3 Live tail and progress (section 5, foundation 12)

| Piece | Value |
|---|---|
| Mount | only when the current turn has `annotation !== null` and `status` is `pending` or `streaming`; `completed`, `idle`, `greeting`, `broken` mount no border (the border unmounts on completion, so a full ring is never visible) |
| `state` | `pending` = no stage text yet; `streaming` = any stage text; `final` = unmounted |
| `progress` | `model.progress` verbatim, never a row or slot count; a `party:group` placeholder changes no step |
| Import guard | `windows/live-tail-border` is imported by `src/chat/stream/live-tail.tsx` and the dev kitchen sink only |
| Data hook | `data-ui-surface="live-tail"`, `data-ui-state` = the progress state (`pending`/`streaming`) |

#### A2.4 Kitchen sink mount (closes the A1 deferred exit)

- `src/dev/stream-demo.ts` builds a `StreamModel` per scenario from local rows through `createProjectionCache` plus a `StageTextStore`; `src/test/stream-fixtures.ts` stays test-only.
- Scenarios cover every status and shape: `idle`, `greeting`, `pending`, `streaming` (primary, party, grouped party, follow-up), `completed`, `broken`, orphan tail, 61 sealed turns, retraction, placeholders, variant `n/m`, system rows, media.
- `src/dev/kitchen-sink-path.ts` exports `isKitchenSinkPath(pathname)` (pure). `src/main.ts` awaits `import("./dev/kitchen-sink")` only inside `if (import.meta.env.DEV && isKitchenSinkPath(location.pathname))`, so the dev chunk is folded out of the production build; the production entry never imports the kitchen sink statically.
- A new `<Section title="Chat stream">` sits between "Live tail border" and "Overlay stack", uses a fixed-height stage whose wrapper sets no `overflow-y` (`ChatStream` stays the only scroller), and leaves every existing section intact.

#### A2.5 Tests

| Test | Asserts |
|---|---|
| `party-grouped-stream-split` | complete spans split, an unterminated tail renders as text and re-parses, commit substitutes rows |
| `swipe-select-no-jump` | a variant select writes no scroll position while pinned; anchor within 2px |
| `system-row-in-details` | a `meta.system` row never renders as a message, appears in the tail-group details popover |
| `image-row-not-a-turn` | media renders inside the anchored message card and opens no turn |
| `guided-draft-not-stream` | an empty chat renders `idle`/`greeting` with no live tail mounted |
| `autopilot-orphan-tail` | the orphan item renders `Ungrouped` with no boundary card |
| `lore-not-a-row` | lore/system counts never render a message and do appear in details |
| `first-open-with-greeting` | a greeting precedes sealed turns at ordinal 0, surviving system-row precedence |
| `greeting-appended-at-tail` | an appended greeting opens its own turn and ordinal with an empty tail |
| `stream-single-scroll-owner` | extended to `src/chat/stream/**/*.{ts,tsx,css}` - no file sets `overflow-y` |
| `stream-no-nested-scroll` | card, reasoning, and media styles declare no `overflow-y` and no scroll `max-height` |
| `stream-data-ui-hooks` | every new surface root carries the section 8.1 hook; `data-ui-state` comes only from `StreamModel.status` or an annotation field |
| `live-tail-progress-steps` | `progress` equals `model.progress`; a `party:group` placeholder changes no step count |
| `live-tail-progress-never-full` | the ring never renders 1.0 while streaming |
| `live-tail-border-import-guard` | product importers are exactly `live-tail.tsx` plus the dev kitchen sink |
| `stream-token-flood-no-list-rerender` | 50 stage deltas re-render one slot; sibling cards and the tail group keep their render counts |

`system-row-in-details` and `lore-not-a-row` consume host-supplied rows (`systemRows`), because `TurnItem` has no system-row slot and projection drops them (section 4.3). B1 wires the real overlay; A2 asserts the presentational contract only.

#### A2.6 Verification

```powershell
cd webui
cmd /c npm run build:react
cmd /c npm run test:react -- src/chat/stream src/dev
cmd /c npm run test:react
cmd /c npx tsc -p app-react/tsconfig.json --noEmit
git status --porcelain   # no webui/app/**, no server file
```

**Exit.** The kitchen-sink route renders every scenario; the token flood does not re-render the turn list; `build:react` keeps the entry chunk inside the P2 5.3 budget and emits no kitchen-sink chunk into `webui/react/`.

**A2 decisions (binding on B1/B2).**

| Decision | Value |
|---|---|
| Seam | `StreamTurnContext` = `{isLive, highlight, placeholders, onGrowth, onPreserveSelection}`; `renderTurn(item, ctx)` replaces only the inner turn body, so the A1 wrapper, hooks, hot-region membership, and virtualizer positioning stay A1's |
| Stage text | `stage-text.ts` canonical keys `main`/`party:<n>`/`universe:<n>`; `primary`/`party`/`followup` are aliases rebound when the canonical key appears; store text wins over the annotation candidate snapshot |
| Grouped party | the grouped stage is `stage: "party"` with `member: null`; `parsePartyStream` splits live spans, and committed rows still render the `Party` badge only until B1 supplies cast names |
| Markdown | `react-markdown` + `remark-gfm` + `rehype-sanitize` (10.1.0/4.0.1/6.0.0); unclosed inline delimiters stay literal, fenced blocks follow CommonMark; caret is a separate `[data-stream-caret]` node after the rendered block; fenced code renders through `code-block.tsx` (lazy `@mantine/code-highlight`, `plainTextAdapter`) and inline code through Mantine `Code` |
| Colour mapping | spec "teal" -> `--ui-success`, "violet" -> `--ui-dialogue`; no new colour literal, no new token |
| Host-supplied data | `systemRows`, `reasoningFor`, `mediaFor`, party names, variants and actions arrive as props; `ChatTurn` has no reasoning/media field, so B1 supplies the real row sources |
| Placeholders | reserved at `PLACEHOLDER_RESERVED_HEIGHT`; a `renderTurn` turn owns its placeholders and the hot region drops them (no double render) |
| Dev mount | `main.ts` awaits `import("./dev/kitchen-sink")` only under `import.meta.env.DEV && isKitchenSinkPath(...)`; the DEV branch folds out of the production build (entry hash and gzip unchanged) |
| Notice | `onNotice` is forwarded to `useStreamScroll`; the scroll notices are host-rendered, and an error notice still surfaces as `data-ui-state="error"` |

### Phase B1 - Boundary and sealed/live (needs TR-1, TR-3, TR-9, TR-10, TR-11, TR-15; server S1)

Swap the fixture adapter for the real overlay; delete the two-render-path code; assert the boundary renders once. TR-15 is not separable: B1 does not land without the payload main/strip (M-20, I-22).

**Status:** COMPLETE (2026-12-12). Verification: webui 689 tests over 65 files (`npm run test:react`), `tsc -p app-react/tsconfig.json --noEmit` clean, `npm run build:react` entry unchanged at 394.11 kB / 124.00 kB gzip with no dev chunk; server S1-A/S1-B green (`go build ./...`, `go vet ./...`, `go test ./src/... -count=1` = 48 packages ok, `go run ./cmd/docsgen -check`).

**Files.** New `src/chat/data/*` (wire, keys, paging, query client, Query hooks, sync subscription), `src/chat/state/chat-overlay.ts`, `src/chat/stream-model.ts`, `src/chat/host/*` (host, binding hook, actions), `src/api/http.ts`; additive seams in the frozen `src/chat/stream` modules (`chat-stream.tsx`, `stage-text.ts`, `use-stream-scroll.ts`), plus the continuation seam in `project-stream.ts`, `tail-group.tsx`, `message-card.tsx`, and `types.ts`; one test per module over the `src/test/chat-server.ts` fake surface.

**B1 decisions (binding on B2).**

| Decision | Value |
|---|---|
| `onRequestTurn` | prop widened to `boolean \| void`; synchronous `true` = "load accepted"; the pager's resolved boolean drives the single "Turn not loaded" notice. |
| `memberNameFor` | additive optional prop on `StreamTurn`/`TailGroup`/`OrphanTail`; undefined reproduces the prior DOM. |
| Boundary slots | `user`/`greeting` slots are never annotation stages; the boundary card reads the DB row. |
| Optimistic boundary | overlay-only; never enters `ProjectionInput`; no negative id in the model or any tail. |
| Continuation | `main:continue`/`main:<n>` render as primary; `meta.phase="continue"` supplies the badge. |
| Host sources | cast names from `/chats/{id}` + `/chats/{id}/party` + `GET /characters`; media from `/chats/{id}/images` by anchor turn id (cancelled absent); reasoning from `meta.extra.reasoning`. |
| B1 action subset | copy, edit, delete (non-boundary), R1 variant select; R2-R5, boundary delete, cascade, branch are B2/P5. |
| Anchor gating | annotation and placeholders are withheld until the anchor row is present in the pages. |
| Annotation ownership | the annotation attaches to the turn whose opener **or** tail row is the anchor (a continuation anchors on the tail reply); boundary identity slots never annotate. |
| Pending scroll target | an accepted `onRequestTurn` records the target; the scroll hook centers it once the page commits, so the single scroll owner and the virtualizer stay A1's. |
| Gap | epoch/seq gap clears stages/placeholders, keeps the anchor, invalidates sync+turns; the banner is B2. |

**Exit.** `single-send-one-reply`, `single-send-user-never-in-tail`, `multi-send-seals-previous`, `multi-send-queued-does-not-seal`, `optimistic-boundary-not-in-tail`, `party-individual`, `swipe-keeps-row-id`, `primary-swipe-no-cascade`, `edit-user-message`.

### Phase B2 - Lifecycle states (needs TR-5, TR-6, TR-7, TR-14, P3B job store; server S2/S3)

Derived pending, error notices, broken, stale, out-of-sync banner, paging merge, R6 delete.

**Status:** COMPLETE (2026-12-12). Verification: `npx tsc -p app-react/tsconfig.json --noEmit` clean; `npm run test:react -- src/chat/stream src/chat/state src/chat/host` = 249 tests over 29 files green (B2 adds `host/lifecycle-flows.test.tsx` 16 flows plus the unit suites); `npm run build:react` exit 0 with the entry unchanged at 394.11 kB / 124.00 kB gzip and no dev chunk; `git status --porcelain` shows no `webui/app/**` and no B2 `server/**` edit.

Gate re-verified against the working tree (not phase claims): `regenerate(ctx, chatID, afterTurnID, stages, emit)` is the single destructive primitive (`chat/regenerate.go:175`, `ParseStages:30`, request `after_turn_id` `reply_routes.go:77`, no `RegenerateTurn`/`updateRegeneratedTurn`); `storage.DeleteChatTurnRange`/`DeleteChatTurnsAfter` (`chatlog_delete.go:255,269`) back the bounded turn delete (`chat/turns.go:251`, `nextBoundaryEdge:180`); `Manager.DeleteCandidate` plus `DELETE /chats/{id}/sync/slots/{slot}/candidates/{candidateID}` (`chat/candidate.go:20`, `httpapi.go:225`) back the buffer delete; `publishDeletedRowsLocked` (`chat/turns.go:197`) is shared by `DeleteTurn:255` and `DeleteTurnsFrom` (`delete.go:65`) and publishes `history_delete` before the close.

| Gate | Verdict | Evidence |
|---|---|---|
| S2 settlement | present | `turnoverlay.go:204` `Settle(chatID, seal)` -> `settleLocked:156-191` commits every uncommitted slot at its reserved position (`AppendChatTurnAtMeta` + `settleCommit`), `seal` drops the turn; `settleStop:196` settles without sealing (M-9) |
| S2 terminals | present | `turnmanager.go:429-440` `publishDropLocked` emits `slot_error` (only when the slot recorded one) then `slot_remove`; `DropSlot:286` is the single terminal point for a slot without a row; `s2_turnflow_test.go:117-141` pins the error-before-remove order and one terminal per `slot_start` |
| S2 `slot_error` reachability | present | `reply.go:229` (stream failure) and `reply.go:251` (commit failure) deliver `ReplyEventError`; `jobs_schedule.go:157` routes the kind |
| S2 debounce | present | `turn_commit.go:60` `candidateSelectDebounce = 300ms`; `SelectCurrentCandidate:66-105` publishes the annotation immediately (`:100-101`) and arms `scheduleSelection:114`; `FlushSelections:133` on seal/stop/continue/close and on a settings patch that seals the turn |
| S2 M-21 guards | present | `guards.go:17-37` `ensureMutable` returns `apperr.ErrBusy` naming the live job for any target at/after `rangeStart:42`; wired at `turn_commit.go:93` (select), `turns.go:135` (edit), `:181` (delete), `:211`/`:215` (move) |
| S2 `phase=continue` | present | `continue.go:44` (`slot: main:continue`, `phase: continue`) |
| S3 regenerate primitive | present | `chat/regenerate.go:175` deletes `(position,id) > after` through `DeleteChatTurnsAfter` and runs the stage mask; `StageMask`/`ParseStages` at `:14`/`:30`; entry resolution covers R2/R3/R4/R5/F23/F5-followup; no `UpdateChatTurnContent`/`AppendCommittedCandidate` path remains in `regenerate.go`/`reply_stage.go` |
| S3 bounded delete | present | `storage/chatlog_delete.go:255` `DeleteChatTurnRange([lo,hi))` (+`:269` strict-after) with image re-anchor by `(position,id)`; `chat/turns.go:251` deletes `[rowEdge, nextBoundaryEdge)`; `LiveTouchesIDs` keeps an older delete from closing a live turn |
| S3 candidate delete | present | `chat/candidate.go:20` `DeleteCandidate` (busy guard, flush, reindex, one reset, committed-candidate row delete); `TurnManager.DeleteCandidate` publishes `current_turn_reset` or `slot_remove`; route `httpapi.go:225`, response `{index,total}` |
| S3 `history_delete` on range | present | `chat/turns.go:197` `publishDeletedRowsLocked` (stale -> leases -> touch -> notify -> `history_delete`) used by `DeleteTurn:255` and `DeleteTurnsFrom` (`delete.go:65`), then a conditional `DropTurn`: `history_delete` precedes `current_turn_closed` |
| P3B job store | present | `src/jobs/{job-types,job-store,job-reducer,job-stream,job-polling,job-selectors}.ts` plus `src/chat/state/reply-job.ts` (`selectReplyJob:48`, `selectPendingBoundary:93`, `useReplyJob:148`, `usePendingBoundary:152`); `selectCoverage` is `job-selectors.ts:134` (`Coverage` at `:123`) |
| B2 client prerequisite | fixed | `data/paging.ts mergeTurnHistory` merges the snapshot window by id into the infinite pages (no synthetic newest page, older pages survive); `data/use-job-feed.ts` is the single job-store producer; `host/use-chat-stream.ts` projects `turnPages` only |

**Unblock order.** S3 landed before this phase; server S2 and P3B Phase 1 did not need to gate it. B2 landed 2026-12-12.

**Server facts B2 consumes (do not re-derive).**

| Fact | Value |
|---|---|
| Regenerate | `POST /chats/{id}/regenerate {after_turn_id, stages?: ["primary","party","followup"], request_id?}`; the entry comes from the target row, explicit stages narrow only, greeting -> `400`, older primary -> `400` (use its boundary, F23), live text job -> `409` |
| Party block | `POST /chats/{id}/party/generate {request_id?}` is R3 on the current turn's primary; no per-member target |
| Boundary delete | `DELETE /chats/{id}/turns/{turnID}` -> `204`, deleting `[edge, nextBoundary)` for a boundary and one row for a response |
| Candidate delete | `DELETE /chats/{id}/sync/slots/{slot}/candidates/{candidateID}` -> `{index,total}`, `409` while a text job is live, followed by one full `current_turn_reset` |
| Event order | `history_delete` precedes `current_turn_closed`/`current_turn_reset`; a regenerate job `done` carries no `swipe` field |
| Variants | a regenerated row starts at `1/1`; R1 is reachable from kept predecessor candidates (R3/F5) or a seeded buffer only (see [chat-turn-server.md](chat-turn-server.md) S3 `R1 reachability note`) |

**B2 decisions (binding on P3B Phase 2 / Phase C).**

| Decision | Value |
|---|---|
| Job feed | `src/chat/data/use-job-feed.ts` is the one producer: the sync snapshot's active `JobView[]` merges into the job store and absent live records close as `done/unconfirmed`; one refcounted `startJobStreams()` per document owns the per-job SSE. P3B Phase 2 replaces the refcount mount point, never the seam. |
| Derived pending | `reply-job.ts` is the only job input: `pendingTurns` = 1 while `ReplyJobState.phase` is queued/running; `ProjectionInput.generationPending` makes a boundary-with-no-tail `pending` while a job is live, so `broken` always means no live generation. |
| Gate | `selectCoverage` (through `readCoverage`/`useJobCoverage`) is the only R1-R6/Edit frontier; a blocked entry keeps its label + `disabledReason` and the menu appends one `Stop generation` entry; no retry entry exists. |
| `slot_remove` | The overlay drops the stage, its candidate ids, and its placeholders; the anchor is untouched (`chat/data/wire.ts` event union extended). |
| Paging | `mergeTurnHistory` writes the snapshot window by id into the infinite pages (page 0 appends only unseen ids, every page re-sorts newest-first); no synthetic newest page, older pages survive a commit. |
| Notices | Error/cancelled render above the last turn's opener from `ReplyJobState`; error carries the request id and the R1/R2/R3/R4/R6 repair `MenuAction[]`; cancelled is neutral and marks no row; the stream root reports `error` while the error is layered. |
| Stop | The live-tail header and a gated menu cancel the earliest queued/running text job by id (`cancelReply`), then refetch turns+sync; no optimistic removal, no marker, no stored state. Stop & Send stays the composer's control (P3B Phase 2). |
| Bounded R6 | Boundary delete = `DELETE /turns/{id}` (whole turn) with a computed reply count; response delete = the same route for one row; unselected candidate = the candidate route, `{index,total}` compared against the pre-delete stage, mismatch -> `markGap()` + full refetch; no local candidate edit. |
| Greeting R1 | `chat_info.greetings` + `greeting_index` through `PATCH /chats/{id}`, then session+turns+sync refetch; R2-R5 absent on a greeting. |
| Mutation refresh | Every R2-R6 success awaits the response, then awaits `refetchChatQueries` (turns+sync); a `409` refetches only; never an optimistic list edit. |

**Why the phase was not split.** The S2-only subset is `stop-completes`, `failure-before-commit`, `delete-all-tail-broken`, `stream-page-survives-commit`, `stream-disconnect-resync`, plus derived `pending`, the error notice without repair, stale, and the out-of-sync banner. Every destructive exit (`regenerate-last-reply`, `regenerate-whole-turn-cascade`, `regenerate-party-block`, `generate-responses-broken`, `delete-boundary-truncate`, `delete-one-response`) is an S3 call, and the test table is per phase, so the phase landed whole. A B2a (states, paging, banner) / B2b (R2-R6, bounded delete) split was available, but it needed an explicit authorization; no session re-scopes the phase on its own judgement.

**Exit.** `stop-completes`, `failure-before-commit`, `delete-one-response`, `delete-all-tail-broken`, `delete-boundary-truncate`, `stream-page-survives-commit`, `stream-disconnect-resync`, `regenerate-last-reply`, `regenerate-whole-turn-cascade`, `regenerate-party-block`, `generate-responses-broken`.

### Phase C - Verification and docs

**Status:** COMPLETE (2026-12-13). Verification: `npx tsc -p app-react/tsconfig.json --noEmit` exit 0; `npm run test:react -- src/chat/host src/chat/stream src/chat/state` = 269 tests over 31 files; full `npm run test:react` = 1053 tests over 107 files; `npm run build:react` exit 0 with the entry unchanged at 394.11 kB / 124.00 kB gzip and a single chunk; `pwsh scripts/check-turnflow-ids.ps1 -RequireTs` prints `turnflow ids: model=25 go=25 ts=25` and exits 0; no `webui/app/**` or `server/**` change.

```powershell
cd webui
cmd /c npx tsc -p app-react/tsconfig.json --noEmit
cmd /c npm run test:react -- src/chat/host src/chat/stream src/chat/state
cmd /c npm run test:react
cmd /c npm run build:react
cd ..
pwsh -NoProfile -File scripts/check-turnflow-ids.ps1 -RequireTs
```

Docs: `docs/subsystems/ui.md` records the `chat/stream` ownership inside the React design + shell row (one scroll owner, the sealed virtualizer, `{steps,done}` progress, `reply-job.ts` as the only job input, the `selectCoverage` gate, the paging merge). `docs/subsystems/chat.md` is owned by the D-169 change (TR-1), not by this page.

**Remaining flow cases (added by D-169 S5).** B2 landed against its own exit list, which does not name these rows. Phase C owns them before the P6 cutover: `F7` assistant edit (same invariants as `F6`, candidate annotation updated, no reorder), `F9` continue (row after the tail, `meta.phase=continue`, no strip), `F12` branch (mid-turn cut renders a shorter tail, source untouched), `F23` regenerate-from-here (older target deletes later turns, ordinal kept, row ids new), `F25` move-reposition (membership re-derives, anchor survives by id). Phase C is green only when `scripts/check-turnflow-ids.ps1 -RequireTs` exits 0; until then the checker prints `ts=20`.

**Landed 2026-12-13:** all five cases carry their `F<id>_` title and the checker prints `ts=25`. `F7`/`F23` drive the landed seams (`editTurn`, `regenerateTurnEntry` older scope); `F9`/`F12`/`F25` assert the read contract (section 9 wording), because the Continue/Branch/Move *affordances* are not built - see the findings below and `PLAN.md` `## Deferred`.

**Phase C brief (locked 2026-12-13; scope is verification, not new affordances).**

Verified before locking: `scripts/check-turnflow-ids.ps1` = `model=25 go=25 ts=20`, missing exactly F7/F9/F12/F23/F25. `docs/subsystems/ui.md` row "React design + shell" already carries every ownership item this phase names, so the doc half is a verification, not new prose.

| Decision | Value |
|---|---|
| Scope | tests plus the plan/PLAN/changelog lifecycle; no new `ChatHostClient` method, no new menu entry, no server edit |
| F7 seam | the landed `editTurn` (`host/actions.ts:405`) on a sealed assistant row (`sealedAssistant`, `:722`); the test asserts the PATCH body, kept candidates, unchanged id/position/ordinal, no reorder, and the blocked entry under a live job |
| F9 seam | read contract only: the continuation commit chain (`current_turn_reset`/`slot_start`/`stream_delta`/`turn_committed`/`slot_complete`) through the landed `main:continue` stage alias (`state/chat-overlay.ts:93`); the client does not post `/continue` (P3B 5.13 owns that entry, absent today) |
| F12 seam | read contract only: the test calls `POST /chats/1/branch` directly; the destination scope renders the cut tail as `completed`; the client sends no source-chat mutation and invents no delete/reset event (the server publishes none) |
| F23 seam | the landed `regenerateTurnEntry` older scope (`host/actions.ts:486-507`) on the sealed tail-group kebab; body is `{after_turn_id}` with the boundary id and no `stages`; `history_delete` ids drop, ordinal kept, replacement rows carry new ids |
| F25 seam | read contract only: `history_patch {turn}` invalidates turns; the new positions re-derive membership; the anchor survives by row id; a move emits no `history_delete` and no `current_turn_reset` (`turns.go:284-287`) |
| Wire shapes | `history_delete {ids}`, `history_patch {turn}`, `current_turn_reset\|closed {anchor_id, position?, slots[]}`, `turn_committed {turn_id, committed_id, position, text}` (`wire.ts:198-215`) |
| Test placement | F7 beside `F6_edit_user_message` in `host/stream-flows.test.tsx`; F9/F12/F23/F25 in `host/lifecycle-flows.test.tsx`; titles carry the `F<id>_` prefix per D-169 O-10 |
| Non-goals | no Branch/Continue/Move affordance (P3B 5.13 and P5 own those; recorded as a P6 parity gap), no `webui/app/**` or `server/**` change; the only contract change is the finding below (one `streaming` mark per stage), which section 2.2 now carries |

Verification adds the phase's own three commands plus `npm run test:react -- src/chat/host src/chat/stream src/chat/state`, the full `npm run test:react`, and `pwsh scripts/check-turnflow-ids.ps1 -RequireTs` (must print `ts=25` and exit 0).

**Phase C findings (2026-12-13).**

| Finding | Resolution |
|---|---|
| A fresh scope painted `pending` for the whole token stream: `computeStatus` (d) read candidate text only, `stream_delta` wrote `StageTextStore` only, and `placeholdersFromStages` reserved every stage without candidate text | Fixed at the owner layer: the one-time `streaming` mark (section 2.2), the reservation dropped for a stage that has text, and `computeStatus`/`computeProgress` reading the mark. `overlay.test.ts`, `project-stream.test.ts`, and `F9` pin it; disabling the reservation line fails F9 with `expected 'pending' to be 'streaming'`. |
| F7 cannot observe "candidates kept" on the edited row: `rowActions` offers Edit only on a sealed row, and sealed rows paint no stepper | Asserted on the annotated turn's primary instead, plus unchanged id/position/ordinal/turn membership for the edited row. |
| Continue, Branch, and Move affordances are unbuilt: no `POST /continue` or `/branch` client method and no move entry (only `ICON_BY_ID.branch`) | Out of Phase C scope (this section is a read contract; P3B 5.13 owns the Branch/Continue entries and `ui-composer-jobs.md:430` defers Move). Recorded in `PLAN.md` `## Deferred` as a P6 parity gap: the design spec and section 8 name Branch on sealed rows, so parity cannot sign without it. |
| A move publishes only `history_patch` (no `history_delete`/`current_turn_reset`), and a branch publishes nothing on the source chat | Encoded in `F25`/`F12`: both fail if the client ever needs a delete/reset to reorder or invents a source-chat mutation. |

---

## 10. Tests

Flow ids resolve in [chat-turn-flow-position.md](chat-turn-flow-position.md) section 6.4.

Naming (D-169 O-10, applied in S5): every flow case that has landed in the React tree carries the `F<id>_` prefix on its `it(...)`/`describe(...)` title; this table lists the descriptive suffix. `scripts/check-turnflow-ids.ps1` scans `chat/host/stream-flows.test.tsx`, `chat/host/lifecycle-flows.test.tsx`, `chat/stream/stream-scenarios.test.tsx`, and `chat/stream/project-stream.test.ts`, and reports the landed count (Phase C: 25 of 25, `-RequireTs` green).

| Test | Phase | Asserts |
|---|---|---|
| `single-send-one-reply` | B1 | boundary is a DB row rendered once; placeholder resolves to it |
| `single-send-user-never-in-tail` | B1 | no tail row is `role=user`; one instance per id |
| `multi-send-seals-previous` | B1 | sealing caused by the boundary write |
| `multi-send-queued-does-not-seal` | B1 | a queued send changes nothing |
| `optimistic-boundary-not-in-tail` | B1 | the provisional boundary is the only negative-id item; nothing negative appears inside a tail |
| `party-individual` | B1 | one row per member, order preserved |
| `party-grouped-stream-split` | A2 | live split, unterminated tail re-parsed, commit substitutes rows |
| `regenerate-last-reply` | B2 | R2 is destructive: the rows after the boundary are deleted, the reply regenerates at the same reserved position with a **new id**, variants reset to `1/1`, no reflow |
| `regenerate-whole-turn-cascade` | B2 | tail deleted, chain re-run, ordinal unchanged, each message back at `1/1` |
| `regenerate-from-here` | B2 | older target: everything after is deleted, the turn keeps its ordinal, later turns are gone |
| `bounded-turn-delete` | B2 | deleting a boundary removes exactly that turn, never the later ones, and never orphans responses |
| `move-reposition` | B2 | a moved row changes turn membership, order re-derives, the reader's anchor survives by id |
| `regenerate-party-block` | B2 | members regenerate at the same reserved positions with new ids; the primary is kept; follow-up re-runs when present (D-169 6.3.1 SR-2) |
| `generate-responses-broken` | B2 | empty tail starts the chain with no delete step, cards appear in position order |
| `swipe-select-no-jump` | A2 | anchor within 2px |
| `swipe-keeps-row-id` | B1 | R1 selection swaps text only: same row id and position, `n/m` moves, no reflow (selection is the non-destructive path, M-14) |
| `primary-swipe-no-cascade` | B1 | party and follow-up rows unchanged after a primary select; no stale badge; group kebab offers the bulk repair |
| `edit-user-message` | B1 | grouping unchanged, stale badges downstream |
| `assistant-edit` | C | F7: one `PATCH /turns/{id}` with `{text}`, candidate list kept, id/position/ordinal unchanged, no reorder; entry blocked under a live job |
| `continue-row-after-tail` | C | F9: the committed continuation row renders after the tail in the same turn, `meta.phase=continue` supplies the badge, the earlier tail text is not stripped |
| `branch-mid-turn-cut` | C | F12: a destination scope cut mid-turn renders a shorter tail as `completed`, never `broken`; the source chat receives no client mutation and no invented delete/reset |
| `regenerate-from-here` | C | F23: older target posts `{after_turn_id}` (boundary id, no `stages`), `history_delete` ids drop, the turn keeps its ordinal, replacement rows carry new ids |
| `move-reposition` | C | F25: a `history_patch` reorder re-derives membership, the anchor survives by row id, and no `history_delete`/`current_turn_reset` is expected |
| `delete-boundary-truncate` | B2 | scope reload, ordinals recomputed; the confirm names the removed replies |
| `delete-all-tail-broken` | B2 | `broken`, R5 `Generate reply` enabled through the regenerate path (no delete step), empty tail + `EmptyState` |
| `stop-completes` | B2 | prefix written at its reserved position, generation ends, nothing marked, no state that can wedge; Stop cancels the job by id |
| `failure-before-commit` | B2 | no row, error notice above the turn with the request id, boundary intact, R5 available |
| `error-repair-menu` | B2 | the error notice carries R1/R2/R3/R4/R6, each gated by `selectCoverage`; no retry that creates a second row or job |
| `delete-one-response` | B2 | committed response removed via `DELETE /turns/{id}`, ordinals unchanged; an unselected candidate uses the candidate route and drops to `n-1`; deleting a boundary removes the turn |
| `delete-candidate-mismatch-resync` | B2 | a `{index,total}` mismatch forces `markGap()` plus the turns/sync resync |
| `stale-row-badge` | B2 | `meta.prompt.stale` badge renders and clears on refetch |
| `greeting-swipe` | B2 | R1 over `chat_info.greetings` through `greeting_index`, refetching session+turns+sync |
| `stream-retract` | A1 | shrink renders correctly, caret at end |
| `stream-disconnect-resync` | B2 | swipes and placeholders dropped, anchor kept or `History refreshed` |
| `stream-page-survives-commit` | B2 | pages survive a history merge |
| `system-row-in-details` | A2 | not a message, present in details |
| `image-row-not-a-turn` | A2 | media attaches to the anchor |
| `guided-draft-not-stream` | A2 | no stream before `POST /chats` |
| `autopilot-orphan-tail` | A2 | `Ungrouped`, no boundary card |
| `lore-not-a-row` | A2 | no message, count in details |
| `first-open-with-greeting` | A2 | Turn 0 survives system-row precedence |
| `greeting-appended-at-tail` | A2 | a scenario greeting opens its own turn with its own ordinal and an empty tail, rather than joining the previous turn |

Structural: `stream-single-scroll-owner`, `stream-no-nested-scroll`, `stream-virtualize-threshold`, `stream-tail-never-virtualized`, `stream-hot-region-mounted`, `stream-data-ui-hooks`, `placeholder-height-neutral`, `live-tail-progress-steps`, `live-tail-progress-never-full`, `live-tail-border-import-guard`, `stream-token-flood-no-list-rerender`.

---

## 11. Risks

| Risk | Mitigation |
|---|---|
| Building a state whose producer does not exist (`slot.error`) | section 3 sources error/cancelled from the job store (`reply-job.ts`); `slot_error`/`slot_remove` only drop the stage, never create a badge |
| Inventing a persisted pending flag | M-18: `pending` is derived from the active generation; a stored flag is exactly the desync class that produced the previous attempts |
| Re-introducing two render paths through an annotation | an annotation may not create or suppress a row; dev assertion |
| Virtualizer and pin controller fight over `scrollTop` | controller scrolls, virtualizer measures, `overflow-anchor:none` |
| Per-token whole-stream render | `structureRev`/`textRev` split + render-count spy |
| Paging wipe on merge | section 6.4 invariant + test |
| `progress` stalls because of `party:group` | stages, not slots; clamp while streaming |
| Phase B starts before the flow is signed | phase gate; the table is the traceability artifact |
| The stream plan drifts back into defining the model | this page references M-1..M-21 and restates none of them |

---

## 12. Decisions owned here

| ID | Decision | Recommendation |
|---|---|---|
| S-1 | Scroll controller: `use-stick-to-bottom` vs a ~60-line controller | controller; the virtualizer must own `scrollTop` |
| S-2 | Item granularity in the virtualizer: per turn vs per message | per turn; messages are inside a measured group |
| S-3 | Progress denominator: stages vs slots | stages (section 5) |
| S-4 | Grouped-party live split | keep; server supports it (O-3) and never fabricates speakers |
| S-5 | State derivation | `pending` from the active-generation registry; nothing stored (M-18) |

Everything else (scope, swipe grouping, boundary source, broken action, regenerate targets) is owned by D-169 section 6.

---

## 13. Next session

P3B reads 3 (`ReplyJobState`), 5 (progress), and D-169 section 6.4 F19 (no optimistic row: the composer's send path changes shape) and owns the job store. P5 reads 6.3-6.4 for the history-browser and details windows and must not add a nested scroll. No session re-plans the projection, the scroll owner, or the progress contract; the turn model is not this page's to change.

P3A is complete (A1/A2/B1/B2/C). The next session is P6 cutover ([ui-cutover.md](ui-cutover.md)): its gate consumes this page's `ts=25` checker line and every B1/B2/C flow case. No session re-plans the projection, the scroll owner, the progress contract, or the turn model. Two items are pre-cutover findings, not open design: the Continue/Branch/Move affordances (`PLAN.md` `## Deferred`, P6 parity) and the F7 candidate observation (section 9 findings).
