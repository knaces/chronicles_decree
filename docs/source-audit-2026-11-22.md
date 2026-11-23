# Source audit - 2026-11-22

Read-only, whole-repository review. **No code was changed.** This document is
the tracking record for the findings; promote an item into `D-###` (or a plan)
only after it is accepted.

Status labels:

- **reproduced** - exercised against a running server (fresh single-mode
  profile, NanoGPT OpenAI-compatible provider, chat + image models).
- **code-read** - confirmed from the implementation and call path, not run.
- **needs-confirmation** - intent is unclear; ask before changing behavior.

**2026-11-23 follow-up:** the chat state-note system this audit reviewed was
removed (D-125). State-note routes, tables, prompt sources, and UI rows below
are historical findings; the current shape is the per-chat starred lorebook
shortlist. Reverify the remaining queue against current `main`.

Baseline at audit time:

| Check | Result |
|---|---|
| `go vet ./...` | clean |
| `go test ./...` | all packages pass (no skips reported) |
| `gofmt -l` | clean |
| `scripts/docs.ps1 -Check` | up to date |
| `npm test` | 113 files / 612 tests pass |
| `npm run lint:unused` | clean |
| Runtime smoke | auth setup, provider catalog, secret, chat + image connections, model list, greeting, streamed reply, party reaction, raw image generation, branch-free history all worked |

Smoke-only observations that are **not** defects: NanoGPT streaming returns
correct UTF-8; PowerShell 5.1 mis-decodes JSON because the server sends
`application/json` without a charset (RFC 8259 default is UTF-8, so the client
is at fault, but adding `charset=utf-8` would remove the trap).

---

## Priority summary

| Rank | Finding | Status |
|---|---|---|
| 1 | Boot wipes the whole data directory when `App_Core.db` lacks a `users` table (B-01) | fixed 2026-11-22 (debug-gated) |
| 2 | An invalid `PATCH /chats/{id}` still commits drafts and clears queued work (B-02) | fixed 2026-11-22 (validate first) |
| 3 | `POST /chats/{id}/continue` with an open group writes duplicate positions and interleaves the new reply inside the old group (B-03) | fixed 2026-11-22 (re-anchor) |
| 4 | Refresh-token rotation is two transactions; a failure burns the refresh token (B-04) | fixed 2026-11-22 (atomic rotation) |
| 5 | Background compressor can overwrite an edited turn with compression of the old text (B-05) | fixed 2026-11-22 (lease + guarded write) |
| 6 | `PATCH /user` is an unlocked read-modify-write; concurrent screens still drop config domains (B-06) | fixed 2026-11-22 (single write transaction) |
| 7 | Single-turn delete leaves image rows/files anchored to a deleted turn (B-11) | fixed 2026-11-22 (re-anchor) |
| 8 | Party calls store `previous_response_id` on the main cache identity (B-10) | fixed 2026-11-22 (party identity) |
| 9 | `PUT /chats/{id}/state` returns `enabled:false` / `db_action:false` regardless of state (B-13) | fixed 2026-11-22 (PUT returns GET shape) |
| 10 | `/apis/{id}/models?type=` throws away the preset-refined model path (B-14) | fixed 2026-11-22 (preset path kept) |
| 11 | Universe reaction streams through member-0 buffers, corrupting reattach snapshots (B-15) | fixed 2026-11-22 (reserved stream keys) |
| 12 | A group committed mid-generation leaves drafts with no group row (B-16) | fixed 2026-11-22 (group must exist) |

---

## Triage decisions (P0)

Recorded 2026-11-22. P0 is the active focus; the other priorities stay in this
document for later review.

| ID | Decision / remark | Follow-up |
|---|---|---|
| B-01 | **Implemented (2026-11-22).** The pre-auth reset is a new-install cleanup, so it moved behind the development-only `app.debug.reset_pre_auth` switch (shipped default `true`). With it `false`, startup names the offending directory and exits instead of deleting anything. A `TODO(release)` on the setting says to flip it before a non-dev release. | Done; see `bootstrap.Options.ResetPreAuth`, `defaults/configs/app.json`. |
| B-02 | **Implemented (2026-11-22).** The complete patch is resolved and validated against the current settings/card/connections before any destructive step. Only after validation does the path delete the greeting draft (scenario switch), commit transient groups, clear queued work, and write the settings keys together. A rejected patch now leaves drafts, greeting, and queued jobs untouched. A storage failure after validation remains a rare residual (the prep and write are separate steps). | Done; see `chat/settings.go`, `TestInvalidSettingsPatchKeepsGreetingDraft`. |
| B-03 | **Implemented (2026-11-22).** `continue` now commits open groups, re-reads the tail, and anchors after what was actually committed. The UI keeps the current "new message" behavior; same-group extension (for cut-off replies) is recorded as D-116. | Done; see `chat/continue.go`, `TestContinueReanchorsAfterCommittedGroup`. |
| B-04 | **Implemented (2026-11-22).** Refresh use is one transaction: consume the old hash, increment the family generation, and insert the new access + refresh pair together. A replay inside the 30s overlap gets a fresh access token at the current generation without rotating again; reuse after the window revokes the family; an expired family is deleted in the same commit. A failed replacement insert rolls back the consume, so the old token is never burned. Tests cover atomic rollback, concurrent grace, and expired-family cleanup. | Done; see `storage/system_session.go`, `auth/session_tokens.go`, `auth/rotation_test.go`. |
| B-05 | **Implemented (2026-11-22).** `POST /chats/{id}/turns/{turnID}/editing` starts/ends an in-memory lease (`editLeaseTTL` 10 min, documented). Starting a lease cancels that turn's in-flight compression; the scan skips leased turns; ending a lease re-enqueues the chat. The storage write is also guarded by source text (`SetCompressedTextIfUnchanged`), and an identical save preserves compression while a changed save clears it. The UI emits the lease on inline-edit start/cancel/save/disconnect. | Done; see `chat/edit_lease.go`, `compressor/service.go`, `storage/chatlog_compressed.go`, `turn-view.ts`. |
| B-06 | **Fixed (2026-11-22).** `storage.UpdateUserTx` runs the read/merge/write in one `BEGIN IMMEDIATE`; `user.Patch` and `promptbook.renameProfileRefs` use it. `PUT /user` stays a deliberate full replacement. | Done; tests cover rollback and parallel domain patches. The per-domain table remains an optional long-term shape. |
| B-07 | **Implemented (2026-11-22).** One `BEGIN IMMEDIATE` transaction does the refcount precheck and a conditional `DELETE ... WHERE NOT EXISTS (connection)`, then verifies `RowsAffected`; a racing connection yields `ErrInUse` instead of a silent cascade. A bounded retry (`deleteAPIAttempts = 3`, `deleteAPIRetryDelay = 5ms`, documented next to the constants) covers busy writers; `ErrInUse`/`ErrNotFound` return immediately. | Done; see `storage/api_repo.go`. |
| B-08 | **Implemented (2026-11-22).** Delete the account first; only then close the space and remove profile data. A failed account delete leaves both intact; a failed profile cleanup reports an explicit "account deleted, cleanup failed" error and leaves orphaned data rather than deleting data for a live account. | Done; see `httpapi/admin_routes.go`. |
| B-09 | **Implemented (2026-11-22, safe fix).** The swap journal (`restore.state.json`) is written before and after every verified rename; an interrupted swap is rolled back from the journal on the next start. If rollback cannot be completed, `restore.failed.json` is written and startup refuses with the old/stage paths. Cleanup only runs after `App_Core.db` is verified. Performance cost is a state write per moved entry; accepted for safety. | Done; see `backup/restore.go`, tests in `backup/backup_test.go`. |
| B-11 | **Implemented (2026-11-22).** Keep the image rows/files; on a single-turn delete, re-anchor its images to the nearest remaining turn at a lower position, or `NULL` when none exists. The turn read, re-anchor, and delete are one transaction. | Done; see `storage/chatlog_delete.go`, `storage/delete_test.go`. |
| B-21 | **Implemented (2026-11-22; Q-01 answered).** Probability 0 is an explicit disabled method: it never rolls and never falls through to always-on. An omitted probability keeps the no-method always-on default. `Entry.ProbabilitySet` preserves the distinction and `Spec()` omits unset probability, so re-saving an always-on entry cannot turn it into 0. UI: the score-match enable flag moved to the group head (left, above BM25/RRF/vector), and the probability help now says 0 = off / blank = not configured. | Done; see `lorebooks/spec.go`, `lorebooks/evaluate.go`, `components/library/lorebook-entry-editor.ts`. |
| B-15 | **Implemented (2026-11-22).** Universe reactions stream on reserved `StreamUniverseReaction` (-1), grouped party responses on `StreamPartyGroup` (-2), and the main reply stays on `StreamMain` (0). `TurnMeta` owner/target fields are untouched. | Done; see `chat/reply.go`, `party_universe.go`, `TestStreamSlotsKeepUniverseAndGroupOffMain`. |
| L-11 | **Resolved 2026-11-23 by D-115.** `party.settings.trigger_mode` adds normal/sticky. Sticky couples turn-counter/probability to `state.present` and lets keyword/toggle matches bring a member onstage; normal ignores presence and the UI hides the onstage control. Lore insertion stays trigger-based, so the `# Party` cast and G5 include enabled members in both modes (the user-row persona sheet is intentionally kept). Single and grouped calls share one `<turn>` parser; the top instruction is `single`/`group` (or `single_sticky`/`group_sticky` in sticky mode), `post_instruct` follows, and piggyback uses `post_instruct_piggyback`. Empty blocks never commit, and chat defines now name the user-row persona. | Done; see `chat/partyconfig.go`, `party_turns.go`, `party_prompt.go`, `defaults/defines/instructions.json`, `scroll/contributors.go`. |
| U-14 / L-21 | **Implemented (2026-11-22; Q-03 answered).** Chat scene images were already queued/async. Entity Imagine now also goes through the shared job manager: `JobKindEntityImage` at `PriorityImage`, submitted with the image connection's pool/key, and the editor request waits only for its own job result. Generation no longer bypasses the queue, caps, or pools. Pool identity is `api URL + secret account + forced upstream provider selector + model`; connection type no longer splits a pool. | Done; see `chat/entity_image.go`, `chat/jobs*.go`, `chat/pools.go`. |

### Clarifications requested 2026-11-22

**B-03 / Q-04 - what `/continue` is.** `POST /chats/{id}/continue
{"turn_id"}` is the **new assistant message without a user turn** path. It is
used by the tail **new message** button (continue the story after the current
reply), by **generate reply** when the tail is a user prompt (for example
after deleting the assistant reply), and by anything that needs the next
assistant turn while keeping the existing replies in context. It does not
append a user turn and does not swipe an existing reply.

Current flow (`chat/continue.go:18-38`, `chat/reply.go:109-183`):

1. Read the newest committed turn as `tail` (before any commit).
2. Validate `turn_id` matches that tail.
3. In `generateMainReply.setup`, commit every open draft group.
4. Build the prompt (the committed group is now in history).
5. Create the new main draft at `tail.Position + 1000`.
6. Party/universe phases place their drafts after that.

The problem is step 3 versus step 5: `CommitAllDraftGroups` writes the open
group's drafts at their pre-assigned positions (anchor+1000, +2000, ...), and
step 5 reuses the **pre-commit** `tail.Position + 1000`, so the new main draft
lands on top of the just-committed main reply. On commit, the history is
ordered by position and then id, so the continuation interleaves with the
previous group (reproduced: turns 6/8 at 6000 and 7/9 at 7000).

Interleaving is normal **inside one group** (main → party → universe is
strictly increasing by design). `continue` is a **new message after the
group**, so it should anchor after the group's last reply, not reuse the
group's anchor. If the intent were "add a reply inside the same group", it
should be a draft in that group rather than a new group at colliding
positions.

Options: (a) after committing open groups, re-read the tail and anchor after
it; (b) reject `continue` while any transient group is open; (c) redefine
continue as same-group addition (larger model/UI change). The UI normally
hides "new message" while drafts are open, so this is mostly an API/race
case, but it is reachable.

**B-15 / Q-05 - owner, target, and stream keys.** `storage.TurnMeta` already
has both sides:

| Field | Main reply | Party reply | Universe reaction |
|---|---|---|---|
| `owner_kind` | `universe` | `party` | `universe` |
| `owner_member` | 0 | party row id | 0 |
| `target_kind` | `user` | `universe` | `party` or `party_group` |
| `target_member` | 0 | 0 | reacting member (individual) |
| `target_members` | - | - | reacting members (grouped) |
| `group_mode` | - | - | `grouped` / `individual` |

Regex/action context is built from exactly those fields
(`replyContextFromMeta`), so owner/target semantics are already correct.

`ReplyEvent.Member` is a different thing: it is the **stream/slot key** for
progress events and job snapshots, documented as "party attribution (0 =
main/universe)". Main replies use 0; party replies use the party row id;
universe reactions also use 0. `JobManager.emitReply` accumulates
`job.buffers[Member]`, so a universe reaction overwrites the main buffer in a
reattached snapshot, and the live UI writes it to `partyJobs[0]` which is not
rendered (the UI deliberately ignores member 0 for party boxes and shows the
pending universe placeholder until the finished draft replaces it).

The fix is not to change owner/target. It is to give the universe reaction a
dedicated stream key (for example a reserved `-1`) or a separate `StreamKey`
field on `ReplyEvent`/job buffers. Draft/turn metadata stays exactly as it is;
only progress/snapshot routing changes. The UI can then render a real
"Universe" live box or keep ignoring it without corrupting the main stream.

**L-11 / Q-02 - G5 and the user/offstage rows.** Character sheets become G5
lorebook entries through `scroll.characterNoteEntries`
(`scroll/characters.go:108-194`):

- It skips a row with no persona (`row.Persona < 1`) and duplicate personas.
- It skips `enabled: false` members.
- It does **not** skip party row 0, so the user's selected persona sheet
  contributes `description`, `notes`, and extra entries as G5.
- It does **not** check `state.present`, so an offstage NPC still contributes
  the same G5 entries. `partyParticipants` (the `# Party` names block) also
  ignores `state.present` (it checks only `enabled` and skips row 0), so an
  offstage member is still listed in the cast block too.

`state.present` only affects party generation selection
(`party_turns.go:55-57`). So today "offstage" means "does not speak", not
"absent from the prompt".

Questions to settle: (1) should offstage members be removed from `# Party`
and G5, or remain as background knowledge? (2) should the user's persona
sheet be G5 at all, or is `chat defines` ("The user is <name>.") plus an
optional self-description enough? If kept, it probably deserves a distinct
label so it is not mistaken for an NPC sheet.

**U-14 / L-21 / Q-03 - "Imagine" is entity-image generation, not chat
images.** Chat scene images (`/image`, `POST /chats/{id}/images`) are already
asynchronous: `StartImage` writes an image row and enqueues a low-priority
`image` job; the card is inserted when the job completes, and normal chat text
never waits for it. That part matches the intended design.

Entity **Imagine** is the gallery button on a character/universe
(`POST /characters/{id}/images/generate`,
`POST /universes/{name}/images/generate`). It is a different action: a
synchronous editor request with a 180 s bound that runs textgen (when
configured) plus the image driver and returns the new gallery asset. It
blocks only that library-editor request, not a chat. It bypasses the job
queue/pools, which is why it appeared in the audit. If that synchronous
editor behavior is intentional, U-14/L-21 should be closed as "intentional
separate path" and documented. If all image generation must be queued, entity
Imagine needs a job kind and gallery placeholder/polling like chat images.

**Provider selector and sticky routing (2026-11-22).** The connection `provider`
field is the optional aggregate-router **upstream provider selector**, not
the API account label (that stays `API.name`). Blank means auto routing.
`config.provider_sticky` hard-pins it:

| Setting | Chat body |
|---|---|
| provider blank | no `provider` object (router decides) |
| provider set, sticky false | `provider: {order:[slug], allow_fallbacks:true}` |
| provider set, sticky true | `provider: {only:[slug], allow_fallbacks:false}` |

This matches NanoGPT's and OpenRouter's provider-routing objects (OpenRouter
documents the same `only`/`order`/`allow_fallbacks` shape; NanoGPT also
accepts `X-Provider`/body `provider` and documents `only`/`order` +
`allow_fallbacks`). Direct OpenAI/Kobold protocols ignore the selector.
`request_json`/`params` still win because they merge last. The connection UI
shows the provider field and the sticky checkbox for OpenRouter/NanoGPT rows
(including a generic OpenAI row pointed at either host).

Profile **v16** clears legacy `connections.provider` values that were
auto-filled with the parent API name, so they cannot be mistaken for a
selector. The adaptive pool key is now `(api URL, secret account label,
forced provider selector, model)`; connection type does not split a pool, but
a forced provider does, because it is a separate upstream quota. Distinct
secret account labels force separate pools for the same URL/provider/model;
blank or identical labels share one. This matches the actual throttling model:
endpoint/provider/model with dynamic load, not per-account static caps.

### Reverify queue (next analysis)

These changes are implemented but need a focused end-to-end pass and
regression tests before they are considered settled:

| Area | Verify |
|---|---|
| Provider selector + sticky | Forced provider sends `only`+`allow_fallbacks:false` when sticky and `order`+`allow_fallbacks:true` when soft; blank sends no `provider`; a generic OpenAI row at NanoGPT/OpenRouter also sends it; direct OpenAI ignores it; `request_json` still wins. |
| Account pools | Same URL/model/provider with the same or blank account label shares one pool; distinct account labels create separate pools; migration v16 clears legacy API-name provider values. |
| Entity Imagine | Runs as `entity_image` at image priority, respects pool/queue caps, stores the asset, and never blocks a chat generation; editor request waits only for its own job. |
| Continue re-anchor | With an open group, commit then re-read the tail; no duplicate positions or interleaving; same-group extension remains D-116. |
| Stream slots | Universe reaction (-1) and grouped party (-2) do not overwrite `buffers[0]`; snapshots and live boxes behave; owner/target metadata unchanged. |
| Edit lease | Inline edit start cancels/skips compression; save/cancel/disconnect releases; changed text clears compression, unchanged text preserves it; stale guarded write is refused. |
| Settings validation | Invalid PATCH leaves greeting, drafts, and queued work untouched; valid PATCH still commits/prepares in the documented order. |
| Restore journal | Interrupted swap rolls back; failed rollback writes `restore.failed.json` and refuses startup; normal restore still works. |
| Image re-anchor | Single-turn delete moves images to the nearest lower turn or NULL; bulk delete still removes in-range images. |

**Reverified 2026-11-23 against current `main` (D-123/D-125):** every queue
area has a focused test. Gaps closed in this pass:

- `api/transport_test.go` now also pins an `openai` row at an aggregate preset
  URL (inherited `EffectiveProvider`) and `request_json` winning over the
  injected provider object.
- `chat/pools_internal_test.go` pins pool identity: same URL/account/model
  shares the summed ceiling across API rows and connection types, distinct
  labels/models split, unknown keys floor at one slot, and `pool_max` clamps.
- `storage/provider_migration_test.go` pins profile v16 clearing only the
  legacy API-name provider value and keeping a genuine router selector.
- `compressor/service_test.go` pins the edit lease: a leased turn is never
  compressed or written, and a released turn is picked up by the next scan
  (the stale guarded write is already covered by `storage/chatlog_test.go`).
- `chat/settings_test.go` pins that a rejected PATCH also leaves running and
  queued jobs untouched (the greeting-draft case was already covered).
- Existing tests cover entity Imagine priority/job behavior, continue
  re-anchor, stream slots, the restore journal, and image re-anchor.

### B-06 expansion

`PATCH /user` is a read-modify-write over one JSON column:

1. `user.Manager.Patch` calls `Get` and reads the full `user.config`.
2. `sparse.Merge` merges the patch domains and `clear` list in memory.
3. `Update` marshals the whole map and `storage.UpdateUser` overwrites
   `user.config` in one `INSERT ... ON CONFLICT DO UPDATE`.

`SetMaxOpenConns(1)` serializes individual SQL statements, not the
read-modify-write. Two windows (or two settings screens in different tabs)
can both read `{ui}`, then write `{ui, history}` and `{ui, layout}`; the last
writer silently drops the other domain. The same applies to `name`/`note` if
two patches carry them, and `PUT /user` (full update) can overwrite a
concurrent patch. The UI's per-window profile write queue does not help
across windows. This contradicts the `ProfilePatch` comment and AGENTS claim
that concurrent screens cannot drop each other's domains.

Possible fixes, in increasing scope:

| Method | Shape | Pros | Cons |
|---|---|---|---|
| **Per-profile mutex** | `user.Manager` holds a mutex around `Patch` and `Update`; internal `getLocked`/`updateLocked` helpers avoid deadlock | Tiny change, fixes the current single-server deployment | Only protects one process; direct DB writers and future multi-process deployments bypass it |
| **One write transaction** | Storage exposes `UpdateUserTx(func(*UserRecord) error)`; the user package reads/merges/writes inside one `BEGIN IMMEDIATE` | Correct across processes; no schema; logic stays in `user` | New storage callback seam; holds the write lock briefly |
| **Compare-and-swap retry** | Add `user.version` (or compare the config blob); `Patch` writes with `WHERE version = ?`, retries on conflict | Robust across processes; no long lock; explicit conflict handling | Retry loop and a version column/migration; same-domain writes still last-writer-wins |
| **Per-domain table** | `user_config(domain PRIMARY KEY, value JSON, updated_at)`; patch upserts only supplied domains and clears rows | Different domains never conflict; smaller writes; per-domain timestamps; clear is a delete | Schema migration and a new assembly path; nested same-domain merges still need a read or JSON patch |

Recommended order: add the mutex now as a low-risk stopgap, then fold the
transaction/CAS or per-domain table into the user-system plan. The per-domain
table is the cleanest long-term model for a profile config that is really a
set of independent domains.

**Resolved 2026-11-22 with the single write transaction.** `storage.Manager`
gained `UpdateUserTx(ctx, func(UserRecord) (UserRecord, error))`: it reads the
row, runs the callback, and writes the result inside one `BEGIN IMMEDIATE`
transaction. `user.Manager.Patch` now does its decode → name/note patch →
`sparse.Merge` → encode work in that callback, and
`promptbook.renameProfileRefs` (the other read-modify-write of
`user.config`) uses the same seam. `Get`/`Update` share the row helpers but
keep their single-statement paths; `PUT /user` remains a deliberate full
replacement, so last-writer-wins there is the intended semantic. The
per-domain table is still the cleaner long-term model if `user.config` keeps
growing, but there is no correctness gap left for concurrent patches.
Tests: `storage.TestUpdateUserTxAtomic` (rollback + read/write) and
`user.TestConcurrentPatchKeepsAllDomains` (eight parallel domain patches all
survive).

### B-30 expansion

B-30 is about the **append path**, not rebuild allocation. Rebuild and append
enforce the lore ceiling at different moments, and only the rebuild path has
the complete picture.

**Final contract (implemented 2026-11-23):**

- `LORE_BUDGET = min(lore_tokens, lore_percent × MCW)`; a zero side is
  ignored, both zero = uncapped.
- `ignore_budget` entries are **hard inserts**: pulled first on both
  placements, always kept, and counted as actual usage. If they alone exceed
  the allocation, regular entries get nothing and the total may exceed
  LORE_BUDGET.
- Regular entries share the remainder with a **soft split**: static gets its
  share first, transient may use the whole remainder (so it can exceed its
  sub-cap), and any leftover goes back to static. The split is a guide; unused
  capacity stays free for history/appends.
- **MCW is the real ceiling.** After regular lore is trimmed, if instructions +
  CT + MRT + ignore-budget lore exceed MCW, the pull fails loudly.
- `LB` is actual usage. Appends are paid from the reserved append headroom R;
  they raise the live lore total (`LoreLive`) but are not subtracted from AT a
  second time.
- Rebuild is the only full re-plan. Between rebuilds, an append that does not
  fit, or transient growth past LORE_BUDGET, triggers an early rebuild. Only
  `ignore_budget` appends may exceed the append cap; regular appends use the
  append budget as fluctuation headroom until the cap. With
  `allow_lore_overage`, only the configured append cap applies.
- State notes are the built-in `ignore_budget` entries (always kept, counted
  inside INSTRUCT for the formula).

**What was wrong (fixed):**

1. Transient re-roll ignored appends: `refreshTransient` capped against baked
   only, so baked 6k + transient re-roll 4.8k + appends 2k could reach 12.8k of
   a 12k ceiling. `loreTransientCap` now takes `appendUsed`.
2. Overage did not reach appends: `loreAppendCap` clamped to the remaining
   global room even with `allow_lore_overage`. It now returns only the
   configured append cap in overage mode.
3. The report understated live lore: `compose` reported `LB = baked +
   transient`. `LoreLive` / `LoreLiveOverage` now include appends without
   double-charging AT.
4. Over-cap appends only deferred: they now force an early rebuild, which
   re-plans (bakes or drops) the reference.
5. The hard error covered only `INSTRUCT + CT > MCW`: it now covers the full
   protected minimum including ignore-budget lore.

Tests: `TestIgnoreBudgetLoreIsAlwaysKept`, `TestTransientStealsUnusedStaticShare`,
`TestHardErrorWhenIgnoreBudgetLoreExceedsWindow`,
`TestOverageAppendIgnoresGlobalRoom`, `TestLorebookAppendCapForcesRebuild`,
plus the updated renderer/budget fixtures.

### B-02 expansion

`UpdateSettings` holds the chat lock and calls `applySettingsLocked`
(`chat/settings.go:80`). The order is:

1. If `patch.Scenario != nil`, delete the greeting draft.
2. Commit **every** transient draft group (`main`, party, universe) into
   history.
3. `ClearQueued(chatID)` - drop every queued generation, including jobs that
   have nothing to do with the field being changed.
4. Read the stored settings and validate the universe/scenario/connection/
   toggles/party/image/history/compressor values.
5. Write the settings.

Consequences of an invalid patch (bad scenario name, connection that does not
exist/is not chat-capable, greeting index out of range, invalid compressor
value, empty name, etc.):

- the greeting draft can already be deleted;
- the open reply group is already committed (the user's swipes/drafts are now
  history);
- queued generations are already cancelled;
- only then does the request return 400.

`TestSettingsPatchAtomic` only checks that no settings keys leaked, not these
side effects. A running generation is not cancelled, but its group may have
been committed underneath it, which is the separate orphan-draft bug (B-16).

Implemented shape (2026-11-22): resolve the target card and the effective
stored settings read-only, validate the complete patch (including cross-field
rules and the resolved connection capability), and only then perform the
destructive preparation and write. The greeting reseed still happens after
validation so a scenario switch starts from a clean draft. A storage failure
after the destructive step remains a (rare) residual; a full rollback would
need the settings write, group commit, and greeting delete in one chat-DB
transaction.

### B-09 expansion

`ApplyPending` has to swap a data directory whose entries include `backups/`
(excluded from the move) and live data. It renames every live entry into
`.restore-old-<nanos>`, then moves staged entries into the data directory.
Rollback reverses both lists with `os.Rename`, but discards every error
(`backup/backup.go:314-321`), and the move lists only exist in memory.

If a rename fails (Windows file lock, permissions, cross-device path) or the
process is killed between the two loops:

- `dataDir` holds a mix of restored and old entries;
- the remainder sits in `.restore-old-*` and `.restore-staging`;
- the pending marker is still present, so the next start retries a restore
  without knowing which entries already moved;
- a failed rollback can therefore be reported as a clean failure while the
  data directory is actually split.

The fix should verify each rename, persist the move plan in the pending
marker, and leave a `restore.failed` marker (refusing to start) when rollback
cannot be completed, naming the directories that hold the data. A whole-tree
swap is the alternative, but `backups/` must stay outside it.

### B-11 impact

No database corruption: the image row keeps its own `position` and still
renders in history/media, and deleting the chat still removes the folder.

Actual consequences today:

- `anchor_turn_id` points at a nonexistent turn. Turn-window queries for that
  turn will never return the image, so the anchor is dead metadata.
- Range deletion (`POST /chats/{id}/turns/delete`) finds images through
  `anchor_turn_id`; once the anchor is gone it can no longer target the image,
  so the row and file survive every later range delete.
- Branching copies images only for turns inside the branch; an orphan anchor
  is outside that set, so the image does not follow the branch.
- The file remains under `<data>/images/<chatID>/` until the image is deleted
  individually or the chat is deleted.

If retained media is intended, the consistent behavior is to keep the row and
file but clear the dead anchor (`anchor_turn_id = NULL`) when its turn is
deleted. Otherwise a future placement UI has to treat "anchor gone" as a
special case forever.

---

## 1. Unimplemented and deferred behavior

| ID | Item | Evidence | Notes |
|---|---|---|---|
| U-01 | TTS is still a placeholder | `server/src/tts/tts.go:1-37` | D-005; provider seam only. |
| U-02 | `bridge` endpoint mode is unreachable | `server/src/api/endpoint.go:41-42,145-146` | Catalog never advertises it; returns validation errors. |
| U-03 | Vector/RRF retrieval is persisted but never queried | `server/src/lorebooks/spec.go:76-83,193,355-370` | `VectorSpec` round-trips; `PlacementScroll` is unused. D-031. |
| U-04 | `recent_max_percent` is parsed, merged, and never read | `server/src/defaults/types.go:183`, `defaults/merge.go:282-284` | No planner/allocator reference. |
| U-05 | `instruct_cap_percent` warns but never trims | `server/src/scroll/budget.go:220-226` | Plan says excess instructions are trimmed with a warning (`docs/plans/scroll-budget.md:69-71,491-492`). |
| U-06 | Server compressor ignores `chunk_size` / `chunk_overlap` | `server/src/compressor/config.go:133-174`, `compressor/llmlingua.go:84-91` | Whole turn goes to a model documented as 512-token limited (`compressor/compressor.go:9-11`). |
| U-07 | `/db` `images=include` is parsed and ignored; `scope=chathistory` is accepted and ignored | `server/src/chat/commands.go:196-203,225-228` | `images` is documented as reserved; `scope` has no consumer at all. |
| U-08 | `commitGroupLocked(..., final bool)` ignores `final` | `server/src/chat/draft_variants.go:244` | Timer and user-prompt commits are identical. |
| U-09 | Dead exported chat helpers | `chat/image_settings.go:212`, `chat/draft_greeting.go:100,117`, `chat/draft_groups.go:263`, `chat/state.go:105`, `chat/history_settings.go:110` | Unused outside tests. |
| U-10 | UI dead surfaces | `state/changes.ts:117-119` (`changeVersion`), `state/sync.ts:8-10` (`GENERATION_*`) | `GENERATION_DELTA` is posted per token with no subscriber. |
| U-11 | Pre-send preview has a dead "sending" state | `components/app-shell.ts:908-914` | Overlay is nulled in the same tick. |
| U-12 | Character-picker rows are inert | `components/chat/character-picker.ts:311-327` | Only the per-row add button works. |
| U-13 | Media rail header disappears when there are no images | `components/chat/media-rail.ts:237` | Expand/collapse/pop-out unreachable on an empty chat. |
| U-14 | Entity "Imagine" bypasses the job queue and caps | `server/src/chat/entity_image.go:55-135`, `chat/image_pipeline.go:57-66` | fixed 2026-11-22 (entity image job at image priority) |
| U-15 | `PUT /universes/{name}` accepts `characters` and silently ignores it | `server/src/universe/manager.go:282-311,480-489` | Character rows persist (verified), but edits to the field are lost without an error. |
| U-16 | `POST /universes/{name}/copy` requires a body | `server/src/httpapi/universe_routes.go:83` | Empty body -> 400 even though the name is optional. Reproduced. |
| U-17 | A chat cannot clear an inherited party connection | `server/src/chat/party_settings.go:205-210` | `0` is rejected, unlike `image_connection: 0`. |
| U-18 | `PartySettings.Validate` mutates a value receiver | `server/src/chat/party_settings.go:143-145` | The `display` default is dead. |
| U-19 | `character` template reload accepts `force` and ignores it | `server/src/character/templates.go:394-398` | Comment says it is intentional; remove the parameter or implement it. |
| U-20 | Regex rule ids are assigned on edit, not on load/save | `webui/.../regex-rules-editor.ts:47-57,299-303` | An untouched save can persist rules without ids, so per-chat disable stays unavailable. |

---

## 2. Bugs

### Data safety and auth

| ID | Finding | Evidence | Status |
|---|---|---|---|
| B-01 | Bootstrap calls `os.RemoveAll(dataDir)` when `App_Core.db` exists but has no `users` table. That deletes `backups/`, `users/`, `shared/`, and `<data>/defaults` (the restore source). A zero-length/valid-empty DB is enough. | `server/src/bootstrap/bootstrap.go:28-42`; `storage/system.go:15-30` | fixed 2026-11-22 (`app.debug.reset_pre_auth`) |
| B-04 | Refresh rotation consumes the old token in one committed transaction and issues the replacement in a second. A rotate failure/cancel loses the refresh token; after the 30 s grace the next use revokes the family. | `storage/system_session.go:175-195`, `auth/session_tokens.go:190-234` | fixed 2026-11-22 (atomic rotation) |
| B-06 | `PATCH /user` is `Get -> sparse.Merge -> Update` with no mutex; the whole config column is overwritten. Two windows patching different domains still lose one. | `server/src/user/user.go:156-178`; `storage/user.go:40-55` | fixed 2026-11-22 (single write transaction) |
| B-08 | Account deletion deletes profile data before the account; if `Auth.Delete` fails, the account survives with no data. No in-flight guard. | `httpapi/admin_routes.go:226-246`; `space/space.go:490-512` | fixed 2026-11-22 (account first) |
| B-09 | Staged restore renames live data aside and ignores every rollback `os.Rename` error. A failure/crash mid-swap leaves a partial data directory. | `server/src/backup/backup.go:313-361` | fixed 2026-11-22 (journaled swap) |
| B-19 | A UTF-8 BOM in `<data>/defaults/configs/*.json` stops startup with `invalid character '\ufeff'`. Reproduced with PowerShell `Set-Content -Encoding utf8`. | `defaults/load.go:186-196`; `jsonc` has no BOM strip | fixed 2026-11-22 (BOM stripped in jsonc) |
| B-20 | Expired-session cleanup inside `ConsumeRefreshToken` deletes the family and returns **before** `Commit`, so the deferred rollback undoes it. | `storage/system_session.go:171-174` | fixed 2026-11-22 (rotation commits the delete; `TestExpiredFamilyCleanupPersists`) |
| B-43 | Logout is the only unsafe auth route without `sameOrigin`, so a cross-site POST can force a logout. | `httpapi/auth_routes.go:172-176`; compare `:137,181,203` | fixed 2026-11-22 (sameOrigin on logout) |

### Chat correctness

| ID | Finding | Evidence | Status |
|---|---|---|---|
| B-02 | `applySettingsLocked` deletes the greeting draft, commits **all** transient groups, and clears queued jobs *before* validating the patch. A rejected PATCH still finalizes history and cancels work. Reproduced: invalid scenario -> 400, open group committed. | `chat/settings.go:80-105` | fixed 2026-11-22 (validate first) |
| B-03 | `Continue` reads the tail, then commits the open group (which appends replies after the same anchor), then places the new draft at `anchor.Position+1000`. Duplicate positions; commit interleaves the continuation with the prior group. Reproduced (turns 6/8 at 6000, 7/9 at 7000). | `chat/continue.go:18-38`; `chat/reply.go:160-183` | reproduced |
| B-05 | The compressor reads a turn, waits for the provider (up to 60 s), then writes with no text/version guard. An edit in between clears the columns, and the stale write re-marks the turn compressed; the scan then skips it forever. | `compressor/service.go:145-190`; `storage/chatlog_compressed.go:15-32` | fixed 2026-11-22 (lease + guarded write) |
| B-10 | Party calls read party cache hints but `rememberResponseID` resolves the non-party identity, so the main payload inherits a party `previous_response_id` and the party entry never learns its own. | `chat/prompt_identity.go:114-138`; `scroll/engine.go:149-158,421-429`; callers `chat/party_turns.go:231-245,283-297` | fixed 2026-11-22 (party cache identity) |
| B-11 | `DeleteTurn` removes only the chatlog row. Images anchored to the turn stay in the DB and on disk. Reproduced: image id 1 still `anchor_turn_id: 3` after deleting turn 3. Bulk delete does remove them. | `chat/turns.go:174-195`; `storage/chatlog_delete.go:15-29` vs `:42-53` | fixed 2026-11-22 (re-anchor) |
| B-12 | Branch image cloning omits `steps`, `cfg`, and `variant_of`; a branched variant becomes a new original and loses overrides. | `storage/branch.go:172-190`; compare `storage/image.go:51-58` | fixed 2026-11-22 (branch copies steps/cfg/variant_of) |
| B-13 | `PUT /chats/{id}/state` returns `stateResource{Entries: entries}` with zero-value toggles. Reproduced: PUT body says `enabled:false, db_action:false` while GET says true/true. | `httpapi/state_routes.go:111-125` | fixed 2026-11-22 (PUT returns GET shape) |
| B-16 | A running generation writes drafts after its group row was committed/deleted (PATCH, edit, delete, reorder); `CreateDraft` does not verify the group exists, and group listing never sees the orphan. | `chat/draft_groups.go:24-42`; `chat/settings.go:88-93`; `storage/drafts.go` | fixed 2026-11-22 (draft group must exist) |
| B-17 | Variant selection sets `d.index = index`, then tests `d.index != index`; the stale-sibling branch is unreachable. Swiping a variant leaves sibling prompt metadata "fresh". | `chat/draft_variants.go:34-39` | fixed 2026-11-22 (previous index captured) |
| B-18 | Request-id dedupe checks under the lock, unlocks for `prepare()`, then inserts under a second lock. Two identical `request_id`s both enqueue; the second overwrites the dedupe entry. | `chat/jobs_submit.go:137-147,191-199` | fixed 2026-11-22 (in-flight request reservation) |
| B-27 | `DeleteTurnGroup` / `DeleteAllTurnDrafts` are two independent DELETEs, unlike `ReopenGroup`; a failure leaves a group with no drafts. | `storage/drafts.go:110-122,313-325` | fixed 2026-11-22 (one transaction) |
| B-28 | `RenameLorebookBook` never checks `RowsAffected` and cannot migrate chat `lorebook.refs`; a missing book reports success. | `storage/lorebook.go:102-119` | partially fixed 2026-11-22 (RowsAffected checked; chat refs open) |
| B-40 | Provider-returned image URLs are fetched server-side with only an `http(s)` prefix check (SSRF / non-image content). Uploads do sniff. | `image/image.go:139-154`; `image/native.go:216-240` | fixed 2026-11-22 (URL guard + MIME sniff) |

### Lore, scroll, text matching

| ID | Finding | Evidence | Status |
|---|---|---|---|
| B-21 | `probability: 0` becomes "always on": the explicit zero is lost in `Entry`, the roll path requires `> 0`, and the no-condition fallback fires. | `lorebooks/spec.go:139,194,323,392`; `lorebooks/evaluate.go:79-84` | fixed 2026-11-22 (explicit 0 disables) |
| B-22 | `wordsOf` keeps only `a-z0-9'-`, so Cyrillic/CJK/accented terms tokenize to nothing (keyword substring still works, BM25/fuzzy do not). | `textmatch/textmatch.go:181-185` | fixed 2026-11-22 (Unicode tokens; Han/Kana per rune) |
| B-23 | In `BM25`, `avg := float64(len(doc))` makes the length-normalization term identically 1, so `b` is inert and any term hit scores `> 0`. The doc comment claims length normalization. | `textmatch/textmatch.go:105,117-120` | deferred to D-119 (retrieval scoring: corpus/IDF + config, RRF/vector) |
| B-29 | `ignore_budget` living appends are stored with `Tokens: 0`, so `recount`, the rebuild predicate, and `used.appends` undercount them; baked `ignore_budget` entries do count. | `scroll/lore.go:272-281`; `scroll/rebuild.go:74-76,363` | fixed 2026-11-22 (tokens counted; IgnoreBudget only skips the cap) |
| B-30 | Transient/append lore can exceed the shared ceiling: append headroom subtracts baked+transient, transient roll subtracts only baked, and `compose` excludes appends from LB. The plan says appends "raise the live LB". | `scroll/lore.go:35,148`; `scroll/refs.go:140-187`; `scroll/rebuild.go:315` | fixed 2026-11-23 (ignore-first hard inserts, soft split, MCW hard error, append overage rebuild) |

### HTTP, routes, sharing

| ID | Finding | Evidence | Status |
|---|---|---|---|
| B-14 | `?type=` recomputes the model path from the **stored** protocol (`openai` -> `/models`), discarding the preset refinement already on `rc`. A generic OpenAI row pointed at NanoGPT succeeds without `?type=` and fails 502 with it. | `httpapi/api_models.go:47-51,91-95`; `api/providers.go:170-176,227-238`; `api/manager.go:380-396` | fixed 2026-11-22 (ModelsPathFor honors EffectiveProvider) |
| B-15 | The universe reaction emits `party_delta`/`party_done` with member 0, the same buffer as the main reply. A reattached snapshot shows the reaction as the main text; live UI writes it to `partyJobs[0]`, which is not rendered. | `chat/party_universe.go:119,129,179`; `chat/jobs_schedule.go:137-156`; `webui/.../reply-runtime.ts:308-332` | fixed 2026-11-22 (reserved stream keys) |
| B-24 | JSON share routes return bare errors for client mistakes, so `lorebook name is required` and `unsupported export kind` are 500s. Import aborts halfway on a bad item, leaving earlier items applied. | `httpapi/share_routes.go:88-108,126-133` | partially fixed 2026-11-22 (client errors are 400; atomic import open) |
| B-26 | `NextImagePosition` is a separate read from the INSERT, so concurrent image jobs can share a position (unlike chatlog, which computes MAX inside the INSERT). | `storage/image.go:265-284` vs `storage/chatlog.go:288-291` | fixed 2026-11-22 (MAX computed in the INSERT) |
| B-44 | A `GET` on a write-only app path falls through to the static FileServer (404 text) instead of a JSON 405; auth/origin checks are skipped. Reproduced `GET /import` -> static 404. | `httpapi/dispatch.go:87-92`; verified against the running server | fixed 2026-11-22 (JSON 405 with Allow) |
| B-41 | Bundle gallery import indexes every file whose name passes `imageasset.ValidFile`, with no MIME sniff, and the file is served back. | `entitymedia/entitymedia.go:246-268`; `imageasset` validation | fixed 2026-11-22 (non-image files skipped) |
| B-42 | `POST /characters` only clears `ID`; a client can set `source`, `source_key`, timestamps, which are then used as the import idempotency key. | `httpapi/character_routes.go:21-25`; `character/sheet.go:374-385`; `character/import.go:129-154` | fixed 2026-11-22 (server-owned fields cleared) |
| B-07 | `DeleteAPI` checks `COUNT(connections)` then deletes in separate statements; a concurrent create is silently cascaded away instead of returning `ErrInUse`. | `storage/api_repo.go:104-123`; `storage/schema.go:46` | fixed 2026-11-22 (conditional delete) |
| B-45 | `DELETE /chats/{id}/turns/{turnID}` also leaves image files, not just rows (same as B-11). | see B-11 | resolved 2026-11-22 (B-11 decision keeps rows/files and re-anchors) |

### WebUI

| ID | Finding | Evidence | Status |
|---|---|---|---|
| B-31 | The chat-state overlay survives a chat switch and keeps saving to the old `chatId`; `closeChatOverlays` omits `state` and the panel never reloads on prop change. | `components/app-shell.ts:720-728`; `components/overlays/app-overlays.ts:195`; `components/chat/chat-state-panel.ts:161-206` | fixed 2026-11-22 (chat-state overlay closes) |
| B-32 | The history browser switches turns/search hits in one scroller without `itemKey`; hits key by array index, turn rows by `id`, sharing one measured-height map and differing item sizes. Scroll offsets can inherit the wrong heights. | `components/chat/history-browser.ts:593-602`; `components/ui/virtual-scroller.ts:252-258,269` | fixed 2026-11-22 (mode-prefixed item keys) |
| B-33 | `connections.reload()` returns an in-flight poll and marks the pre-write list `loaded`; a create/delete during a poll can leave stale connections until the next poll. | `state/connections.ts:158-184` | fixed 2026-11-22 (reload supersedes in-flight) |
| B-34 | A failed tail commit throws before `runReply`'s try block; the queue marks the item error and never sends the text. | `state/reply-runtime.ts:148-166`; `state/queue.ts:47-53`; `state/drafts.ts:61-73` | fixed 2026-11-22 (prompt restored on commit failure) |
| B-35 | Rail/prompt drag handlers and `body.userSelect = "none"` survive `disconnectedCallback`; closing the chat mid-drag leaks listeners and leaves selection disabled. | `components/chat/chat-workspace.ts:299-304,323-342,375-393` | fixed 2026-11-22 (drag cleanup on disconnect) |
| B-36 | Imagine clears prompt/style/negative/tags even when `run()` swallowed an error, losing the user's direction. | `components/ui/image-gallery.ts:189-230` | fixed 2026-11-22 (fields kept on failure) |
| B-37 | History delete/move/image-delete have no error handling and do not broadcast; edit does both. | `components/chat/chat-history.ts:427-438` vs `:459-486` | fixed 2026-11-22 (toast + broadcast) |
| B-38 | Image (3 s) and draft (5 s) timers start in every window, including child windows; only the health monitor is master-gated. | `components/app-shell.ts:365-383,196-198` | fixed 2026-11-22 (master-only timers) |
| B-39 | `onDelta` writes `store.generation` without checking the handler's `chatId`; switching chats mid-stream paints old tokens into the new chat. `onDone` is async and unawaited by the SSE dispatcher, so refresh failures become unhandled rejections. | `state/reply-runtime.ts:210,267-283`; `api/sse.ts:382-402` | fixed 2026-11-22 (handlers check the active chat) |
| B-46 | `/image` (and `/party`, `/db`) via `ReplyRuntime.enqueue` use `void this.submit(...)`; `startImage` failures become unhandled rejections and skip the connection guide. | `state/reply-runtime.ts:31-55,67-79` | fixed 2026-11-22 (caught + connection guide) |
| B-47 | `GET /chats/{id}/state` save publishes only `state`; the shell subscribes to `chat-settings`, so the context/budget meter stays stale after editing note text. | `components/chat/chat-state-panel.ts:324`; `components/app-shell.ts:289-307` | fixed 2026-11-22 (state change refreshes context) |

---

## 3. Logic and consistency

| ID | Finding | Evidence | Notes |
|---|---|---|---|
| L-01 | Two chat-capability predicates: `chatConnectionAllowed` returns `ErrValidation`, `validateConnection` returns `ErrNotConfigured` for the same bad type. The latter drives the connection guide. | `chat/chat.go:162-171` vs `chat/connections.go:25-53` | AGENTS says there is one table; there are two. |
| L-02 | Gallery mutations notify unevenly: character add/import emit `KindCharacters`; character update/delete/primary and every universe gallery op emit nothing. | `character/images.go:28,33-78,97`; `universe/images.go:23-121` | Open scroll engines can keep stale images in a prompt? Images are not prompt text, but previews/UI refresh drift. |
| L-03 | Library character edits never bump `version`; universe-card character edits do. A re-exported edited sheet imports as `skipped`, not `updated`. | `character/character.go:175-235` vs `universe/characters.go:103-109` | Sharing upgrade rule mismatch. |
| L-04 | Universe import saves the card/characters, then imports media; a media failure returns an error after the entity is installed (Copy cleans up, import does not). Delete removes the row before clearing the gallery. | `universe/import.go:381-393`; `universe/manager.go:366-371` | Orphan files/partial entities. |
| L-05 | `universe.CardFileIn` accepts any single root-level JSON; the archive walker only accepts `<base>.json`/`universe.json`/`universe_<x>.json`. A folder that `Import` accepts can be rejected by bundle import. | `universe/import.go:458-480`; `httpapi/bundle_routes.go:291-303` | |
| L-06 | Debug party previews resolve member/group connections directly, while real generation falls back through chat/profile and honors `group_connection=chat`. The preview can describe a prompt that never runs. | `chat/preview.go:111,122` vs `chat/party_prompt.go:243-292` | |
| L-07 | A committed universe reaction can be regenerated as a turn, but the reopened draft is marked `CanRegenerate=false` and `RegenerateDraft` rejects it, even though it has a universe-reaction branch. | `chat/variants.go:77-79`; `chat/draft_regenerate.go:31-33,54-63,168-170,202` | |
| L-08 | Party/universe phase setup errors return `nil` (indistinguishable from "no reaction"), while the explicit party route surfaces them. | `chat/party_turns.go:154-161`; `chat/party_universe.go:38-41,73-75` | |
| L-09 | `universe_override` writes Unix milliseconds while every other table writes Unix seconds. | `storage/universe_override.go:52`; `storage/universe_rename.go:78` | Off by ~1000x in any seconds formatter. |
| L-10 | `targets.summary` is the fixed-share remainder, while allocation grants `AT - R - V_used - C_used`; the UI bar under-reports usable summary. | `scroll/budget.go:192-197`; `scroll/allocate_budget.go:136-144` | |
| L-11 | G5 character lore includes the user row (id 0) and offstage/disabled NPCs; `partyParticipants` excludes id 0. | `scroll/characters.go:36,121-133` | Resolved as D-115: the user-row sheet stays; onstage/offstage is sticky-only and does not remove cast/G5 (enabled/disabled does). |
| L-12 | Lorebook `on_turn_count` counts raw chatlog rows, not logical rounds, so multi-party chats advance cadence faster than MRT/RBT accounting. | `scroll/lore.go:317`; `lorebooks/evaluate.go:88-97,208-212` | Recorded as D-123: intended basis is universe main responses (Q-07 answered). |
| L-13 | `scope.lorebooks` entries are evaluated with an empty corpus on the append/update path, so recursion-only references appear only at rebuild. | `scroll/lore.go:45,100`; `lorebooks/evaluate.go:41-44` | |
| L-14 | The tail allows editing a committed turn while transient drafts are dirty; the history copy blocks the same edit. | `components/chat/last-reply-views.ts:46` vs `components/chat/chat-turn-row.ts:93` | |
| L-15 | Settings -> Scroll saves the effective `cache`/`lore`/budget objects, turning every inherited value into an explicit override. | `components/settings/settings-scroll.ts:137-143`; `state/scroll.ts:78-87,295-298` | Future shipped defaults stop applying. |
| L-16 | `refreshTurns`/`refreshDrafts`/`refreshImages`/`refreshParty` check `activeChatId` after the await but have no load-sequence guard; a slower older response can overwrite a newer snapshot. | `state/store.ts:285-303,378-415,454-461` | |
| L-17 | `loadProfile(true)` awaits a write-chain snapshot taken at call time; writes queued during the await are not included, so the server read can clobber them. | `state/profile.ts:86-138` | |
| L-18 | `settingsTab` casts any string to `SettingsTab`, unlike the whitelisted chat/debug tab helpers. | `state/windowing.ts:14-38` | |
| L-19 | File/route error mappings differ: `ResetProfile` unset returns 500 while the analogous backup manager uses 503; `connection_probe` reports `Reachable: true` when the secret cannot be resolved. | `httpapi/user_routes.go:42-45`; `httpapi/backup_routes.go:20-23`; `httpapi/connection_probe.go:95-101` | |
| L-20 | `POST /characters` accepts client `source`/`source_key`; forged values define the import idempotency key. | `httpapi/character_routes.go:21-25` | Related to B-42. |
| L-21 | Entity image generation is synchronous and consumes provider concurrency outside the adaptive pools. | `chat/entity_image.go:55-135` | fixed 2026-11-22 (queued entity image; pool key aligned) |
| L-22 | Image-job admission uses submit-time settings; execution re-resolves them. A change between submit and run can use the wrong pool/caps. | `chat/image_job.go:35-45,152-167,201-212` | |
| L-23 | A party/group regeneration block (`D-084`) remains; `regenerateDraft` supports universe targets but the UI gate does not. | see L-07 | |

---

## 4. Documentation and implementation drift

| ID | Doc claim | Actual | Evidence |
|---|---|---|---|
| D-01 | `POST /chats/{id}/regenerate {member, request_id?}` (AGENTS reply pipeline) | Decodes `{turn_id, request_id?}` and requires `turn_id`; `member` belongs to `/party/generate` | `httpapi/reply_routes.go:74-98,80-83` |
| D-02 | "wrong method -> 405 (ServeMux)" | App routes are detected by pattern; a method mismatch yields pattern `""` and falls through to static (404 text for GET) | `httpapi/dispatch.go:87-92`; reproduced |
| D-03 | Route list omits `POST /chats/{id}/close` and `DELETE /chats/{id}/payloads`; writes `/jobs/clear` and `/jobs/cancel-active` without the chat prefix | Mounted per chat | `httpapi/httpapi.go:192-193,208-209` |
| D-04 | AGENTS directory layout omits packages now in the tree: `notify`, `library`, `entitymedia`, `textmatch`, `refs`, `guided` | Present under `server/src` | package inventory |
| D-05 | `app.spaces.idle_minutes` "0 disables" | `applyFallbacks` turns 0 back into 30; `NewManager`'s `<=0` branch is a no-op | `defaults/merge.go:115-117`; `space/space.go:140-143` |
| D-06 | "the server merges top-level config keys so concurrent screens/tabs cannot drop a domain" | **Now accurate:** `UpdateUserTx` serializes the read/merge/write (B-06 fixed) | `user/user.go`, `storage/user.go` |
| D-07 | One connection-capability predicate table | Two predicates with different error codes | L-01 |
| D-08 | `scroll_test.go` pins the exact block order | Section test omits `SectionTransient`; static order stops at chat-define, not party cast/lorebook/state | `scroll/scroll_test.go:115-124,359-381` |
| D-09 | `instruct_cap_percent` trims excess instructions with a warning | Only appends a warning | `scroll/budget.go:220-226`; `docs/plans/scroll-budget.md:69-71,491-492` |
| D-10 | Appends "also raise the live LB" | Appends are excluded from LB in `compose` | `scroll/rebuild.go:315`; `docs/plans/scroll-budget.md:228-230` |
| D-11 | Plan says state notes render in the volatile area | Static-placement notes close the cached prefix (AGENTS agrees with code, plan does not) | `scroll/contributors.go:267-274`; `docs/plans/scroll-budget.md:235-239` |
| D-12 | Prompt bar has a narrow chat-connection selector | The selector lives in the activity rail; the prompt bar has only menu/Notes/textarea/Send | `components/chat/prompt-bar.ts:529-561`; `components/chat/activity-panel.ts:108` |
| D-13 | `settings-tabs` provides "tabs + Users for admins" | No users tab; Users is a separate overlay | `components/settings/settings-tabs.ts:7-23`; `components/settings/settings.ts:235-247` |
| D-14 | `app-shell` owns only lifecycle, routing, child windows, overlays | Also owns send/preview gating, compressor controls, and both rail state machines | `components/app-shell.ts:642-696,860-920` |
| D-15 | Runner table is `reply`, `regenerate`, `regenerate_draft`, `image` | `continue` and `party` are also registered | `chat/jobs.go:199-206,263-268` |
| D-16 | Backup inventory lists system/profile/chat DBs, keys, universes, characters, images, media, shared | Also copies `<data>/defaults`, so restore silently changes deployment tuning | `storage/backup.go:186-192` |
| D-17 | "main wires both" secret checker/reference checker | Wiring is per space | `space/space.go:309-310` |
| D-18 | Storage tier comments separate App_Core.db from profile.db | Several profile-table repos are labeled "App_Core.db"; `storage/manager.go:80` says App_Core then opens `profile.db` at `:98` | `promptbook.go:2`, `lorebook.go:2`, `secret.go:1`, `user.go:1` |
| D-19 | Debug capture "deltas coalesce into per-member streams" | Every delta deep-copies the event array; only render/relay are throttled | `state/capture.ts:240-295,132-175` |
| D-20 | Client terminal logs "every HTTP call + status/latency" | Uploads, export/import archives, and SSE POST/attach bypass `request()` logging | `api/client.ts:296-360`; `api/sse.ts:144-149,334-337` |
| D-21 | "Auto-commit resets on generation/select/edit" (client) | Client timer arms only on select/edit; generation relies on the server timer | `state/drafts.ts:15-26,38,51` |
| D-22 | Job kind union is reply / regenerate / image | Server also emits `continue`, `party`, `regenerate_draft` | `api/types-jobs.ts:16`; `chat/jobs.go:199-206` |
| D-23 | "no 64-entry cap" for state notes | True, but the actual cap is 512, unmentioned in AGENTS (D-030 documents it) | `chat/state.go:19`; `docs/deferred.md:37` |
| D-24 | README: "LLMLingua-2 (Ported Javascript Version)" | Browser uses `@huggingface/transformers` ONNX checkpoints | `webui/package.json`; `workers/compressor.ts` |
| D-25 | Repository docs are clean UTF-8 | `readme.md`, `docs/systems.md`, `AGENTS.md` contain mojibake (`â€"`, `â†'`) from an earlier encoding round-trip | grep artifacts; cosmetic |

---

## 5. Refactoring opportunities

Existing shared seams that are working well (keep them): `library-shell`,
`pick-panel`/`combobox`, `override-views` + descriptors, `chat/prompt`,
`action` registry, `lorebookmgr.home`, the protocol and image-driver
registries, `textmatch`, `sparse`, and the `notify` bus.

| ID | Opportunity | Evidence | Why |
|---|---|---|---|
| R-01 | Add `addColumnIfMissing` (and a scan/update helper) to the migration runner | Seven copies of `pragma_table_info` + `ALTER TABLE` at `storage/migrations.go:171-196,200-222,266-289,311-333,440-462,619-642,680-692` | ~120 duplicated lines; a single place for column DDL. |
| R-02 | Generalize storage upsert + read-back | `storage/promptbook.go:75-113`, `quickreply.go:73-110`, `lorebook.go:82-98,190-206`, `chatlore.go:69-82`, `media_repo.go:111-153` | Same shape; read-back outside the write transaction causes inconsistent returns. |
| R-03 | Delete the duplicate lorebook renderers and the three hand-built "deferred/dropped" messages | `lorebooks/render.go:11-45` vs `:52-103`; `scroll/lore.go:174-182,228-236,262-268`; `scroll/contributors.go:225-235` | Warning text/pluralization must be kept in sync by hand today. |
| R-04 | Pass the already-loaded turns into `appendTriggers`/`refreshTransient` and cache the prepared lore context | `scroll/rebuild.go:218`; `scroll/lore.go:27-31,122-127,301-309` | Every pull re-lists turns and BPE-counts them, even when no entry has a matcher. |
| R-05 | Resolve each party member's connection once per turn and pass it down | `chat/party_turns.go:218`; `chat/party_prompt.go:68,75`; `chat/prompt_identity.go:102-112`; `chat/prompt_rules.go:116-125`; `chat/party_universe.go:33` vs `universe_prompt.go:62-63` | 3-4 `ResolveConnection` + secret reads and a second Scroll pull per call. |
| R-06 | Unify job reservation/hold accounting (`startLocked` vs `acquireCall`) | `chat/jobs_schedule.go:88-102`; `chat/jobs_calls.go:91-145` | Two mirrored shapes; F6/F7 live in the difference. |
| R-07 | Add one optional-body helper and one 4xx error-wrap policy in `httpapi` | `reply_routes.go:37`, `draft_routes.go:80`, `universe_routes.go:83`; `share_routes.go:88-108` | Three optional-body rules and two error shapes. |
| R-08 | Move `parseQueryID` next to the other path helpers | `secret_routes.go:49-52` used by `connection_routes.go:17`, `api_discovery.go:60,92` | Discoverability, one home for URL parsing. |
| R-09 | One shared chat-scope panel base (load by `chatId`, remote-only change subscription, debounced save) | `chat/images-panel.ts:73-127`, `chat/history-panel.ts:61-102`, `chat/regex-panel.ts:100-113`, `chat/state-panel.ts:161-206` | Four hand-rolled lifecycles; two share `SparseOverrides`, none reload on prop change (B-31). |
| R-10 | One keyed value-store factory for UI preferences | `state/ui.ts:98-170`, `layout.ts:33-122`, `history.ts:15-59`, `debug.ts:19-64` | Same `current`/`listeners`/`emit`/normalize/mirror pattern four times. |
| R-11 | Stop recomputing the Scroll budget in TypeScript | `state/scroll.ts:26-193,210-267` vs `scroll/budget.go`/`allocate_budget.go` | Silent drift risk; the payload already carries the computed numbers. |
| R-12 | Consolidate prompt-command dispatch (`/search`, `/image`, `/db`, `/party`, `/roll`) | `components/app-shell.ts:860-920` vs `state/reply-runtime.ts:31-99` | Two dispatch paths already disagree (`/search` preview, image errors). |
| R-13 | Reduce `app-shell` to composition; move send/preview/rail state to workspace/state modules | `components/app-shell.ts` (~1000 lines) | It is the largest remaining element and owns behavior its doc comment excludes. |
| R-14 | Continue splitting `settings-connections` state from its views | `components/settings/settings-connections.ts` (838 lines) | The view modules exist; the element still owns selection/persistence/validation. |
| R-15 | One storage/repo transaction helper for "write then read back" | see R-02 | Removes the last non-atomic read-backs. |
| R-16 | Make `ChatOptions.Validate`/`ImageOptions.Validate` the save-path validator | `api/types.go:263,386`; only tests call them; `api/manager.go:243-252,327-333` | Invalid temperature/effort/path currently save and fail at send time. |
| R-17 | Give the history browser an explicit `itemKey` (and clear heights on key-space change) | `history-browser.ts:593-602`; `virtual-scroller.ts:252-269` | Fixes B-32 and makes the two modes independent. |
| R-18 | Await/queue SSE handlers (or make the dispatcher sync-safe) | `api/sse.ts:382-402` | Removes unhandled rejections (B-39). |

---

## 6. Questions that need a decision before fixes

| ID | Question | Why it matters |
|---|---|---|
| Q-01 | **Resolved 2026-11-22:** probability 0 is an explicit disabled method; omitted probability is "not configured" and leaves the no-method always-on default. | B-21 implemented; UI flag moved and help text updated. |
| Q-02 | **Resolved 2026-11-23 (D-115):** normal mode keeps triggers independent with no onstage state; sticky mode couples turn-counter/probability to onstage/offstage and lets keyword/toggle matches bring a member back onstage. Lore insertion stays trigger-based, the `# Party`/G5 include enabled members, and single/group share one `<turn>` parser. Sticky mode swaps in `single_sticky`/`group_sticky`; piggyback calls use `post_instruct_piggyback`. | Done; see `partyconfig.go`, `party_turns.go`, `party_prompt.go`, `defaults/defines/instructions.json`. |
| Q-03 | **Resolved 2026-11-22:** chat images stay queued/async; entity Imagine now also uses the shared job queue at image priority and the image connection's pool. The editor request waits only for its own job; chat generation is unaffected. Pool identity is `api URL + secret account + forced upstream provider selector + model`. | Done; see `chat/entity_image.go`, `jobs*.go`, `pools.go`. |
| Q-04 | **Resolved 2026-11-22:** commit open groups, re-read the tail, anchor after it. Same-group extension for cut-off replies is D-116. | Done; see `chat/continue.go`. |
| Q-05 | **Resolved 2026-11-22:** reserved stream keys (`StreamMain` 0, `StreamUniverseReaction` -1, `StreamPartyGroup` -2); owner/target metadata unchanged. | Done; see `chat/reply.go`, `party_universe.go`. |
| Q-06 | Should a chat be able to clear a party connection back to "chat" explicitly? | U-17; image settings already support `0`. |
| Q-07 | **Answered 2026-11-23:** cadence should count **universe main responses** (assistant replies to the user, excluding party), not raw rows. `0` = off, `1` = every turn, `N` = rare; future `turn_grouping`/start-at-X extensions. Recorded as D-123 (low priority); L-12 stays until that pass. | L-12; MRT/RBT use rounds. |
| Q-08 | Are provider-returned image URLs trusted enough to fetch without an allowlist? | B-40 (SSRF hardening). |
| Q-09 | Should an admin password reset revoke every session family? | B/security: stolen refresh tokens survive 30 days today. |
| Q-10 | Is `idle_minutes: 0` supposed to disable the reaper? | D-05; AGENTS says yes, code says no. |

---

## 7. Suggested intake (not applied)

If accepted, the highest-value code work is:

1. B-01, B-02, B-03, B-11, B-13, B-14 (data integrity and reproducible API
   defects).
2. B-04, B-06, B-08, B-09, B-43 (auth/session and destructive-operation
   safety).
3. B-05, B-10, B-15, B-16, B-17 (long-running chat/caching correctness).
4. B-19, B-29, B-30, B-21, B-22, B-23 (compression/lore/matching).
5. UI B-31 to B-39, then R-09/R-12/R-17.
6. Documentation D-01 to D-23 as one reconciliation pass after the behavior
   decisions above.

Proposed stable IDs are deliberately `SA-*` (this document) rather than
`D-*`; promote only the accepted items into `docs/deferred.md`.

**Progress 2026-11-22:** intake items 1-3 are mostly landed (B-01..B-09,
B-11, B-15, B-21; B-20 and B-45 fell out of those fixes). A second dedicated
pass landed B-10, B-12..B-14, B-16..B-19, B-22, B-24 (client errors), B-26..
B-29, B-31..B-33, B-35..B-44, B-46, B-47. Remaining: B-23 (BM25 needs a
corpus/IDF decision), B-24's atomic import, B-28's chat-ref migration, and
B-30 (budget ceiling, needs confirmation). The provider/pool/entity-image/
continue/stream/lease/restore work still needs the end-to-end pass listed in
the reverify queue above.

### Third pass (2026-11-23)

Decisions applied: instruction caps are **removed** (no `instruct_cap_percent`;
only the protected-minimum hard error remains), `recent_max_percent` is
**removed**, `idle_minutes: 0` **disables** the reaper, a chat party connection
of `0` means **use the chat connection**, bundle import **validates every item
before writing**, a `characters` field on `PUT /universes/{name}` is
**rejected**, party/universe phase setup errors **fail the job**, and an admin
password reset **revokes every session family**.

| Item | Resolution |
|---|---|
| B-24 | Two-phase import: `prepareImport` decodes/validates all items, then applies; a runtime failure reports how many landed (`failed_item` + tallies). Test `TestJSONImportValidatesBeforeApplying`. |
| B-28 | `RowsAffected` checked; the only rename caller migrates chat refs; `RenameLorebookBook` now documents the caller obligation. |
| U-02 | `bridge` remains a reserved endpoint mode; catalog never advertises it. |
| U-04 | `recent_max_percent` removed from defaults, types, merge, UI, and docs. |
| U-05 | `instruct_cap_percent` removed; the protected-minimum error names instructions/state, CT, and MCW. |
| U-06 | `chunk_size`/`chunk_overlap` are browser-worker settings; the sidecar's `compress_prompt` handles long input. Documented, no server chunker added. |
| U-07 | `images=include` stays reserved; `scope=chathistory` is the only accepted scope and matches current behavior. |
| U-08 | `final` removed from the internal commit methods; the HTTP field stays accepted for older clients with a comment. |
| U-09 | Removed unused `UpdateImageSettings` and `DeleteGreetingDraft`; other listed helpers are live. |
| U-10 | Removed the unsubscribed `GENERATION_START/DELTA/ERROR` broadcasts; `changeVersion` stays (tested public helper). |
| U-11 | Removed the dead preview `sending` state and its prop. |
| U-12 | Character-picker rows activate add on double-click. |
| U-13 | Media-rail header stays reachable on an empty chat. |
| U-15 | `PUT /universes/{name}` rejects a non-empty `characters` array; the editor strips it on save. |
| U-16 | `decodeOptionalBody` makes the universe copy body optional. |
| U-17 | Chat party connection `0` clears the override to the chat connection; `-1` (UI) inherits the profile default. |
| U-18 | Removed the dead value-receiver display default; empty display is accepted as inherit. |
| U-19 | Dropped the unused `force` parameter from `SyncTemplates`/`syncTemplate`. |
| U-20 | Already covered by `withRuleIds` on incoming props; the emitted set carries ids. |
| L-01 | `chatConnectionAllowed` delegates to the one `validateConnection` table. |
| L-02 | Character and universe gallery mutations all publish their change kind. |
| L-03 | Library character updates bump a dotted version under the same rule as universe cards. |
| L-04 | Universe import deletes a new card when gallery import fails; delete clears the gallery before the row. |
| L-05 | Archive detection uses `universe.CardFileIn`, matching folder import. |
| L-06 | Debug party preview resolves the same connection ids as generation (without fetching secrets). |
| L-07/L-23 | Universe reactions to the party are marked regenerable and use the existing branch. |
| L-09 | `universe_override` writes Unix seconds; profile v17 converts legacy millisecond rows. |
| L-10 | `Targets.Summary` reports the actual residual after V/C fill. |
| L-13 | Append-path recursion uses a growing corpus of baked entries + appends. |
| L-14 | History rows allow editing while drafts are dirty (the server commits first). |
| L-15 | Settings → Scroll saves a sparse diff against shipped defaults. |
| L-16 | Per-domain request counters order `refreshTurns/Images/Drafts/Party` and turn jumps. |
| L-17 | `loadProfile` runs through the write queue, so a stale GET cannot clobber a newer write. |
| L-18 | `settingsTab` whitelists known ids. |
| L-19 | Reset-profile returns 503 when unwired; a missing secret reports `Reachable:false`. |
| L-22 | Image jobs snapshot effective settings and the resolved generation at submit. |
| D-08 | Section-order test includes transient; static order test remains the short card fixture. |
| D-18 | Storage tier comments corrected (space managers open `profile.db`). |
| D-24 | README names `@huggingface/transformers` ONNX, not the old JS port. |
| D-25 | Confirmed a display artifact: the files are UTF-8 with no mojibake. |

Still open after this pass: the reverify queue still needs its focused
end-to-end pass; **Q-07/L-12** is recorded as D-123 (universe-main-response
cadence, low priority); R-09..R-14 (large UI/state splits) landed under
**D-122** (only optional residual extraction remains).

---

## 8. Verification appendix

Runtime reproduction used a fresh data directory (single mode, no password),
one NanoGPT OpenAI-compatible API row, a chat connection
(`deepseek/deepseek-v4.1-flash-1017`), an image connection
(`z-image-turbo`), the shipped `7L7_Tavern` universe (imported through
`/profile/defaults/import`), one imported character sheet, and the shipped
`image_tag`/`preplan_summary` rules.

Reproduced:

- BOM override -> startup exit 1 with `invalid character '\ufeff'`.
- Invalid `PATCH /chats/2 {"scenario":"does_not_exist"}` -> 400, but the open
  group was committed and its drafts disappeared.
- `POST /chats/2/continue {"turn_id":5}` with an open group -> drafts at
  6000/7000 alongside committed turns 6/7; after commit the continuation
  interleaved at the same positions.
- `PUT /chats/1/state` -> `{"entries":[],"enabled":false,"db_action":false}`
  while `GET` returned `true/true`.
- `GET /apis/2/models` (generic OpenAI row at the NanoGPT URL) -> 274 models
  at `/api/v1/models?detailed=true`; `?type=chat` -> 502 because it used
  `/models`.
- `DELETE /chats/1/turns/3` -> 204 while image 1 still had
  `anchor_turn_id: 3`.
- `GET /import` -> static `404 page not found` (not JSON 405).
- Streamed chat, party reaction, and raw image generation all completed
  successfully, including usage/cache metadata and the image row.

Not reproduced (code-read only): B-04, B-05, B-06, B-07, B-08, B-09, B-10,
B-12, B-15 to B-18, B-20 to B-30, and the UI findings.
