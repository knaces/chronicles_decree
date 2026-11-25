# Correctness and system refactors

**Status:** Active 2026-11-24; H3 seam design recorded 2026-11-25 in
[server-seams.md](server-seams.md) (slices P1-P8, R-211 optional). Absorbs the bug/refactor portions of
[source-audit-2026-11-24.md](../source-audit-2026-11-24.md), D-150, D-152,
D-153, and the remaining actionable items from the earlier audits that are
still open.
**Related:** [scoped-configuration.md](scoped-configuration.md) (ownership and
seeds), [ui-system.md](ui-system.md) (UI foundation),
[documentation-refactor.md](documentation-refactor.md).
**Re-review:** every finding is provisional. Several are likely intentional
layering or design choices; do not code until the workstream's review gate
confirms the behavior and the chosen fix.

## Why

The gate is green, but the audit found behavior-correctness issues at the
edges: a queued entity image can execute against a different connection than it
was admitted with, a browser compression write can resurrect stale text, the
image POST response reports a pre-allocation position, and two regex scope
classifications do not match the instruction contract. Separately, several
mechanisms are duplicated (stream loops, party connection resolution, image
driver branches) and several stored values are dead.

This plan is the execution bucket for those fixes and refactors. It is
deliberately separate from the scope/default migration (Plan 1) and the UI
library (Plan 2), so behavior changes do not get mixed with configuration or
component work.

## Principles

- **Verify intent before fixing.** A finding can be a real bug, a deliberate
  override, or a stale comment. Mark the finding's status in the workstream
  review before editing.
- **One fix, one test.** Each item gets a regression test that fails before and
  passes after; no drive-by refactors in the same slice.
- **Owner first.** If the fix depends on a value owner, land the Plan 1
  slice first or name the temporary override at the call site.
- **No compatibility shims for unreleased shapes.**
- **Keep behavior and structure separate.** A refactor slice changes one seam
  and keeps tests green; a behavior slice changes one outcome and adds a test.

## Low-churn first (recommendation)

Given the recent token/change budget, start with slices that touch few files
and do not require a schema, ownership, or component migration. “Low churn”
here means roughly **≤3 production files plus one test**, no schema/migration,
no cross-window state rewrite, and no new owner.

| Slice | Items | Why first | Rough files |
|---|---|---|---|
| **1** | `B-204` compression stale-write guard — **landed 2026-11-24** | Silent data correctness; isolated server/client/test path | `turn_routes.go`, `chatlog_compressed.go`, `api/client.ts`, `compressor.ts` + test |
| **2** | Micro-batch `B-206` (**landed 2026-11-24**), `B-208`, `B-209`, `B-210`, `B-211` | One-line/one-file fixes with clear tests; reduces contract/cosmetic debt cheaply | image response, prompt group, guided code, two label/alias spots |
| **3** | `B-203` guided fit labels, `B-207` greeting option | Small UI text/filter fixes; no component refactor | 3 guided steps + history filter |
| **4** | `CO-16` party-specialized defaults; `CO-07`/`CO-08` compression preview — **landed 2026-11-25** (CO-16 in C5, CO-08 in C4, CO-07 preview derives from `KeepForLevel`) | Small config-drift fixes | connection form, lorebook preview/defaults |
| **5** | `R-215` shared `lastChatConnection` helper; `CO-22`/`CO-24` dead-key removal | Mechanical, one at a time | state helper + few call sites |

**Park until later:** Plan 1 seed migration, Plan 2 picker/component build,
`R-201` guided consolidation, `R-202..R-205` UI sweep, Plan 4 full docs rewrite,
and the `R-212`/`R-213` refactors. These are high-churn or need a design pass.

If only one thing is done: **B-204**. If two: **B-204 + B-206**. Both landed
2026-11-24; the remaining low-churn items are the dead-code/refactor slices.

## Implemented in this pass (2026-11-24)

- `B-204` compression guard (H1), `B-206` image response position (H1).
- `B-207` greeting filter option (H2; continue-origin remains open),
  `B-208` action-writer group, `B-209` provider code (H2).
- `B-203` guided fit labels, `B-210` source label, `B-211` canonical focus
  (H5).
- `B-201`/`B-202` entity Imagine uses the admitted generation and returns
  `202 {job}`; the gallery polls `GET /jobs/{jobID}` and refreshes the entity
  (plan: [entity-imagine-async.md](entity-imagine-async.md)).
- Tests: compressed route/stale write, compressor payload, image start
  position, action-writer group, guided provider code, guided fit helper,
  character source label; entity admission-generation and async-route/job-poll
  tests.

- `B-205`, `B-212`, `CO-07`: `/defaults` contract pinned (one `loadDefaults`
  cache; shipped values never follow profile edits), entity Imagine dead
  width/height/steps/CFG removed (profile settings own them), and the lorebook
  preview derives an omitted rate from the effective Scroll level.
- `CO-16` and `CO-08` had already landed in scoped-configuration C5/C4.

Still open: the refactor/dead-code slices.

## Re-review gate (H0)

Before H1, for each workstream:

1. Reproduce or trace the exact current path end to end.
2. Classify: `bug`, `intentional override`, `stale comment`, `design debt`, or
   `not a defect`.
3. Record the intended behavior and the owner (Plan 1 matrix where relevant).
4. Decide whether the fix is independent or needs another plan.
5. Update the audit/plan status; only then code.

Confidence today: **code facts are high**; **design intent is medium**. The
audit's B/R/D/CO tables are the source; this plan does not promote any finding
to approved.

## Workstreams and assigned findings

### H1. Silent data/asset defects (highest priority)

| ID | Finding | Verify | Fix/test |
|---|---|---|---|
| `B-204` | Browser compression PUT can overwrite an edited turn with stale compression. | ~~Confirm the browser worker's read/write window and the server clear-on-edit rule.~~ **Fixed 2026-11-24:** the request carries a source guard and the server writes with `SetCompressedTextIfUnchanged`. | Add a source/version guard to the request, use `SetCompressedTextIfUnchanged`, add edit-during-compression test. **Done:** compressed route/stale-write test. |
| `B-201` | Entity Imagine re-resolves its connection at execution instead of using the admitted generation. | ~~Confirm the job admission snapshot and chat-image comparison.~~ **Fixed 2026-11-25:** `generateEntityImage` takes the job generation and `resolveImageBackendFrom` uses it. | Carry the job generation into `generateEntityImage`; assert a mid-queue connection change does not retarget. **Done:** `TestEntityImageUsesAdmittedGeneration`. |
| `B-202` | Entity Imagine blocks 180 s on the lowest-priority queue; timeout leaves the job running. | ~~Confirm scheduler priority and wait semantics.~~ **Fixed 2026-11-25:** both routes return `202 {job}`; `GET /jobs/{jobID}` serves any profile job. | Return a job and stream/poll, or cancel on request timeout; test 504 + delayed asset behavior. **Done:** async route + poll test; the 504 path is gone. |
| `B-206` | Image POST returns `position: 0` before allocation. | ~~Confirm the WebUI ignores the view today; other clients may not.~~ **Fixed 2026-11-24:** the insert reads the row back so the response carries the allocated position. | Re-read the row or return the allocated position; test the POST response. **Done:** image start-position test. |

### H2. Contract/semantics defects

| ID | Finding | Verify | Fix/test |
|---|---|---|---|
| `B-205` | `/defaults` contract is ambiguous; production serves originals while docs imply profile copy. | ~~Ambiguity confirmed.~~ **Decided 2026-11-24:** `/defaults` = original/seed values for reset/diff; normal reads use the profile; chats store overrides only. | **Fixed 2026-11-25:** contract documented on the handler and in `configuration.md`; the second client cache collapsed onto `loadDefaults`; `TestDefaultsStaysShippedAfterProfileEdit` pins that a profile patch shows in `/profile/effective` but not `/defaults`. |
| `B-207` | History origin filter promises `greeting` but omits it; `/continue` is unmarked. | Decide whether continue needs a persistent origin. | Add the greeting option; persist/undistinguish continue deliberately. |
| `B-208` | `SourceActionWriter` is classified as `lore` for regex scope. | Confirm the action-writer instruction is an instruction surface. | Move to `GroupInstruction` or document/test the exception. |
| `B-209` | Guided provider failure uses `code: provider_error` instead of `upstream`. | Confirm WebUI branching on codes. | Use `apperr.ErrUpstream`; keep `guided_invalid` documented. |
| `B-212` | Entity Imagine request fields exist but the route cannot accept them. | ~~Confirmed dead.~~ **Fixed 2026-11-25:** per-request `width`/`height`/`steps`/`cfg` removed from `chat.EntityImageRequest`; profile image settings own them, and only `seed` stays per-request. | Removed the dead fields; the gallery/inspector parity decision is deferred until an entity-side control exists. |

### H3. Shared server seams and job refactors

| ID | Finding | Verify | Fix/test |
|---|---|---|---|
| `R-212` | Three copies of the stream-generation loop. | ~~Compare retry/reasoning/gate behavior.~~ **Fixed 2026-11-25 (P7):** `streamOnce` owns stitching, gates, reasoning, and the raw fallback; surfaces keep their own events/error policy. | One `streamGeneration` helper with per-surface hooks; tests for main/party/reaction. **Done:** `TestStreamOnceReasoningAndRawFinal`. |
| `R-213` | Four party connection resolvers. | ~~Compare preview and generation paths.~~ **Fixed 2026-11-25 (P6):** `partyConnectionChoice` owns precedence and `resolvePartyGeneration` owns the stale-id fallback; preview and the universe phase share them. | One resolver with optional secret fetch; keep preview behavior. **Done:** `TestPartyConnectionChoice`, `TestResolvePartyGenerationFallsBackToChat`. |
| `R-211` | Chat/entity image pipelines duplicate the native/two-step branch. | Deferred with P9: confirm negative-prompt and snapshot differences before extracting. | One image stage with explicit request hooks; keep both prompt builders. |
| `CO-12`, `CO-03` | Party chain and output-cap derivations. | Plan 1 C0 matrix. | Move to shared helpers as part of Plan 1 slices. **CO-03 fixed 2026-11-25 (P4):** `ChatOptions.OutputCap()`. **CO-12 fixed (P6):** `partyConnectionChoice` + `resolvePartyGeneration`. |
| `R-214`, `CO-01` | `imageOptionsFrom` lives in `chat`, not `api`. | **Fixed 2026-11-25 (P3):** `api.ImageOptionsFromParams`/`rc.ImageOptions()` own the decode; the chat parser is deleted. | One parser feeds driver selection.

### H4. Chat, scroll, and settings correctness

| ID | Finding | Verify | Fix/test |
|---|---|---|---|
| `R-206` | Context inspector hand-builds the sparse patch/clear list. | Confirm fields and save semantics. | Derive patch/clear from the shared override descriptors. |
| `CO-06` | Budget constants re-declared in `scroll` and defaults. | Plan 1 C0. | One budget-default source; preview/engine share it. |
| `CO-07`, `CO-08` | Compression keep `0.65` hardcoded; `compress_rate` dead. | ~~Effective Scroll level confirmed as owner.~~ **Fixed 2026-11-25:** the lorebook preview derives an omitted rate via `KeepForLevel` and rejects `off`; `compress_rate` was removed in C4. | `TestPreviewCompressionUsesEffectiveLevel` covers shipped/high/off. |
| `CO-09` | History pull defaults duplicated between chat and storage. | Confirm the client sends effective limits. | One default owner; test omitted `limit` behavior. |
| `CO-10`, `CO-11` | Default concurrency and timeouts are unnamed literals. | List each layer's intended default. | Name the owner and document intentional overrides. |
| `CO-26`, `CO-28` | Cache identity string and lore headers duplicated. | Compare formulas. | One identity helper; export lore headers. |

### H5. Local UI correctness

| ID | Finding | Verify | Fix/test |
|---|---|---|---|
| `B-203` | Guided reserve labels hardcoded 4,096/1,024. | Confirm `output_cap` is always the intended guard. | Render the server cap (or provider-owned state); test non-4096 and 0. |
| `B-210` | Character source label differs between picker and library. | Confirm the desired label. | One shared `sourceLabel`/`sourceKey`. |
| `B-211` | Cleared image focus saves legacy `freefocus`. | Confirm aliases are accepted indefinitely. | Save canonical `free`. |
| `R-208` | Three token formatters and nine ad-hoc timestamp formats. | Confirm desired rounding per surface. | One token formatter and one turn time helper. |
| `R-215`, `R-216` | `lastChatConnection` four owners; two `/defaults` caches; panel-local `SessionInfo`/list caches. | Confirm store/bus coverage. | Shared key helper, one defaults cache, store-backed panels (coordinate Plan 2). |

### H6. Dead code and config cleanup

| ID | Finding | Verify | Fix |
|---|---|---|---|
| `CO-22` | `IgnoreTypedKeys` declared and never read. | Confirm no external caller. | Remove or implement in `requestBody`. |
| `CO-23`, `D-203` | `ImageOptions` reserved prompt/scene fields are dead. | Confirm no consumer. | Trim/rename; Plan 1 records the owner. |
| `CO-24` | `user.config` allows unread `tokens`/`state`/`lorebook`. | Confirm no reader/writer. | Remove from the allowed set. |
| `CO-25` | Flat lorebook matcher fields were parsed/re-emitted. | **Done 2026-11-25**: removed from `Spec`/`ScoreSpec`/WebUI types; `character.Entry` maps its flat authoring object to `match`; no migration (unreleased). | — |
| `CO-08` | `scroll.lore.compress_rate` dead. | ~~Confirmed.~~ **Removed in C4** (scoped-configuration). | — |
| — | `storage.NextImagePosition` dead; `chat.runReplyActions` duplicate body. | Confirm callers. | Delete. |
| `B-203`, `B-210`, `B-211` | UI text/labels. | See H5. | Coordinate with Plan 2. |

### H7. Verification and rollout

- Run the full gate after each slice: `go build/vet/test`, lint, WebUI
  tests/build, docs check.
- Add targeted tests named in each row; prefer table-driven inheritance/absence
  tests for config-adjacent fixes.
- Keep a `docs/plans/` status note per slice; update the audit finding status
  (`confirmed`, `fixed`, `intentional`, `superseded`).
- Do not batch unrelated fixes; a failed slice must be revertible alone.

## Sequencing

1. **H0 re-review** — confirm the B list; correct false positives; classify
   intentional overrides.
2. **H1 data/asset defects** — B-204, B-206 (B-201/B-202 landed 2026-11-25).
3. **H2 contracts** — B-205 (after Plan 1 C1), B-207, B-208, B-209, B-212.
4. **H3 server seams** — R-212, R-213, R-211, R-214/CO-01.
5. **H4 chat/scroll/settings** — R-206, CO-06..11, CO-26/28.
6. **H5 UI correctness** — B-203, B-210, B-211, R-208, R-215/216.
7. **H6 dead code** — CO-22..25, CO-08, dead helpers.
8. **H7 verification** — close each slice with tests and doc updates.

H1 and H2 are independent of Plan 1; H3/H4/H6 should follow the Plan 1 owner
matrix so a fix does not create a new second owner. H5 overlaps Plan 2; the
component work owns the shared helpers, this plan owns the behavior.

## Out of scope / known deferred

- D-117 security hardening (step-up throttling, password-change revocation,
  device binding) remains its own project.
- D-119 retrieval/BM25/RRF/vector remains deferred.
- D-087 Windows companion bundling, D-110 image placement editing, D-111 chat
  extension, D-112 view macros, D-113 image hosting.
- D-116 same-group continuation.
- The full scope/seed migration is Plan 1; component extraction is Plan 2.

## Re-review questions

1. Is the entity Imagine synchronous wait intentional (editor convenience) or a
   bug? If intentional, the timeout/ghost-asset behavior still needs a fix.
2. Is the action-writer instruction deliberately in the lore regex group?
3. Should `/continue` persist an origin, or stay indistinguishable by design?
4. Is the image POST `position: 0` only a client-rendering issue, or does any
   consumer rely on the response?
5. Are the `CO-09` history pull constants intended as storage caps separate from
   UI pull defaults? If so, document the two roles instead of merging.
6. Are the image/compression timeouts deliberately different per driver? If yes,
   name them as intentional overrides.
7. Does the browser compressor need a full version column, or is the source text
   enough for the guard?

## Acceptance criteria

- No finding is fixed without a regression test and a recorded status.
- The four H1 defects are closed: no stale compression write, no entity-target
  drift, no ghost asset after timeout, no zero-position image response.
- Contract codes/routes match the documented catalog (or the docs are updated).
- Duplicated stream/party/image/capability seams are consolidated with tests.
- Dead config/code listed here is removed or explicitly classified.
- The gate remains green and the audit status table reflects every item.
