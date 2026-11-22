# Priority Audit and Consolidation Plan (2026-11-17)

> **Status:** archived audit. This file remains the verified 2026-11-17 record
> of findings and landed `P-*` items; **sequencing was superseded by
> [foundation-hardening](../plans/foundation-hardening.md)** (2026-11-19), with
> [roadmap](../plans/roadmap.md) retained as the track inventory. The foundation
> sequence closed 2026-11-22. Keep for historical context only; new work goes in
> [deferred.md](../deferred.md), not here.
>
> Original status: Phases 22–25 landed; Phase 26+ (feature list) was in
> progress at rank 37 (TTS pipeline; ranks 32–36 landed). Priority revision
> 2026-11-17: entity image galleries with tags, quick replies, and macros came
> before generated images; retrieval/websearch and chat sharing bundles were
> last. Supersedes the sequencing (not the intent) of
> [foundation-consolidation.md](foundation-consolidation.md); that plan's
> `C-01`–`C-13` are absorbed below as `P-*` items with corrections from this
> audit. Phase numbering continues at **22**.
>
> **Premise:** the system is **undeployed**. Data compatibility is not a
> requirement: schemas may be rebuilt, legacy read fallbacks may be deleted, and
> APIs may change shape when the generalized form is better. Prefer one
> implementation with several consumers over two implementations kept in sync.

## Baseline (measured, 2026-11-17)

| Metric | Value |
|---|---|
| Go packages under `server/src/` | 29 |
| Go source / tests | 27,615 / 15,994 lines (102 / 93 files) |
| WebUI source / tests | 25,106 / 4,368 lines (158 TS files) |
| `go test ./...` | green (all packages ok) |
| HTTP handlers in `httpapi` | 113 handler methods across 17 route files (21 non-test files) |
| Largest Go files | `chat/jobs.go` 1378, `scroll/manager.go` 1284, `chat/drafts.go` 1011, `chat/party_turns.go` 915, `chat/chat.go` 891, `lorebookmgr/manager.go` 830, `storage/chatlog.go` 771, `character/character.go` 745, `lorebooks/lorebooks.go` 744, `universe/manager.go` 707, `httpapi/chat_routes.go` 681 |
| Largest TS files | `party-manager.ts` 1466, `settings-connections.ts` 1287, `api/types.ts` 845, `app-shell.ts` 811, `chat-lorebook.ts` 711, `universe-editor.ts` 645, `chat-explorer.ts` 618, `ui-select.ts` 617 |

**Healthy — do not churn:** the dependency direction holds (no cycles;
`storage` is the only `database/sql` owner), `scroll` is still read-only with an
ordered contributor list pinned by a golden test, jobs/pools/SSE replay work,
and the media store keeps path containment. The problems are shape and a small
number of concurrency gaps, not architecture.

## Findings

### P0 — integrity (silent wrongness or data loss)

| ID | Finding | Evidence |
|---|---|---|
| N-01 | **Profile settings saves race.** `saveUserConfig` does read → shallow-merge → `PUT /user`. Two settings screens saving in the same tick silently drop one patch. 17 call sites re-fetch `/user`; three separate localStorage config mirrors (compressor, history, debug) plus scattered UI preference keys shadow the same profile. | `webui/app/src/state/config.ts:50-60`; mirrors in `config.ts:10`, `state/history.ts:9`, `state/debug.ts:10` |
| N-02 | **Draft mutations take no chat lock and swallow errors.** `SelectDraftVariant`, `UpdateDraftVariant`, `addDraftVariant`, `RegenerateDraft`, `RegenerateTurn`, `DeleteDraftsForMember`, `EnsureGreetingGroup` guard only the in-memory map (`draftMu`) while `CommitGroup`/`UpdateSettings` take `lockChat`. `RegenerateTurn` discards errors from `CreateTurnGroup` and `DeleteChatTurn`, which can leave a deleted reply live in chatlog *and* reopened as a draft. | `chat/drafts.go:340-417`, `:700`, `:821-959` (esp. `:885`, `:917`) vs `:421`, `:501`, `settings.go:68` |
| N-03 | **Party config is a stale read-modify-write.** `putPartyConfig` rewrites the whole JSON blob from a roster snapshot taken earlier; a UI trigger toggle can clobber `state`/`triggers` written by the generation that is running. Three hand-rolled nested-map surgeries. | `chat/party_turns.go:219-263`, `:477-496`, `:48-105` |
| N-04 | **Non-transactional multi-writes.** `CreateSession` (settings keys → party row 0 → seeded party) has no rollback; `BranchSession` compensates per row after the fact; `DeleteTurnsFrom` deletes turns, then image rows/files, so a failure orphans images pointing at deleted turns; the auto-image counter is a non-atomic read-modify-write. | `chat/chat.go:325-336`, `chat/branch.go:120-216`, `chat/delete.go:50-78`, `chat/image.go:411-416` |
| N-05 | **Party prompts bypass the transform pipeline.** The scene and universe paths funnel every block through `messagesFromPayload` (`{{user}}`, inbound regex, speaker tags, same-role merge). The party path hand-builds `[]api.Message`: pre/definition/directive/main-reply draft never see inbound regex; two consecutive `system` messages are not merged; tags are conditional on the *active* roster while history tagging is unconditional on the universe path. `PreviewPayload` re-implements the draft merge without macros/regex, so the debug preview can differ from the wire. | `chat/party_turns.go:532-601`, `chat/reply.go:181-207`, `chat/universe_prompt.go:74-160,299-301`, `chat/chat.go:631-639` |

### P1 — duplicated mechanisms that every new feature re-implements

| ID | Finding | Evidence |
|---|---|---|
| N-06 | **Three HTTP clients.** Request/auth/status/timeout scaffolding is written three times; `applyAuth` and `pathOr` are byte-identical copies, and `retryAfter` diverges (HTTP-date supported in one copy only). | `api/transport.go:99-170,352-357`, `api/kobold.go:90-147,320-345`, `image/image.go:60-207` |
| N-07 | **Three connection+secret resolvers.** `prepareGenerationFor`, `resolveImageGeneration`, `resolveImageTextGeneration` repeat validate-type → secret fetch, and the image variants skip the shared type predicate. | `chat/generation.go:28-59`, `chat/image_prompt.go:15-58` |
| N-08 | **Two reply pipelines.** `Reply` and `Continue` are the same sequence with a different anchor; the main-draft literal is duplicated verbatim. | `chat/reply.go:74-152`, `chat/continue.go:16-92` |
| N-09 | **Layered settings written three times.** `image_settings`, `history_settings`, and `party` each hand-roll defaults → apply → layers → effective → patch build on top of `chatsettings.MergeJSON`, each with its own `Clear` field and parser pair. | `chat/image_settings.go:78-323`, `chat/history_settings.go:47-177`, `chat/party.go:244-466` |
| N-10 | **Import/naming machinery duplicated.** Two `mode` switches, two identity-allocation branches, two `canUpgrade`/fingerprint pairs, two `"name (n)"` loops, two mode validators, two action tallies, three sanitizers, two file-tree copiers. | `universe/manager.go:351-535`, `character/character.go:322-450`, `httpapi/share_routes.go:119-270`, `httpapi/bundle_routes.go:207-279,410-432` |
| N-11 | **Errors are not machine-readable.** `errorBody` carries only a string; four sentinels; `universe.ErrExists → 409` is mapped at call sites. The UI cannot route a missing-connection failure to the connection guide (D-037). | `httpapi/httpapi.go:312-345`, `apperr/apperr.go:14-29`, `httpapi/universe_routes.go:52-97` |
| N-12 | **Party prompt defaults exist three times** (`templates/defaults.json`, `defaults.fallbackUser`, `chat.basePartyPrompts`); `defaults.Load` already applies fallbacks, so the third layer is dead weight. | `chat/party.go:392-424`, `defaults/defaults.go:85-106` |
| N-13 | **Scoring lives inside the trigger engine**, so retrieval (D-031) cannot reuse it; party keyword matching re-implements a slice of it. | `lorebooks/lorebooks.go:426-593`, `chat/party_turns.go:275` |
| N-14 | **Job submission duplicated.** Queue-cap scans, job construction, registry insert, pool lock, and `queued` publish exist twice (text vs image); a dead branch still reports image generation "not wired". | `chat/jobs.go:381-467`, `chat/image.go:309-359` |
| N-15 | **Lorebook home dispatch repeated five times** (put book, delete book, delete entry, put entry, entries-for). | `lorebookmgr/manager.go:547-830` |
| N-16 | **Small duplicated loops:** six ref dedupe/trim copies, six "search N text fields" matchers in the UI, three party-config surgeries, six `field(form,name)` helpers. | `chat/chat.go:866`, `state.go:94`, `promptbook/promptbook.go:104`, `scroll/manager.go:1007`, `character/character.go:211`, `lorebookmgr/manager.go:412`; `chat-explorer.ts:318,347`, `party-manager.ts:1299` |

### P2 — compartments

| ID | Finding |
|---|---|
| N-17 | `scroll/manager.go` mixes registry/lifecycle, change handling, allocation math, snapshot, config readers, party cast, and character-note lore synthesis (1284 lines). |
| N-18 | `chat/jobs.go` mixes lifecycle, submission/dedupe, scheduling, event fanout, retries/classification, views, cancel/clear, and config (1378 lines). `drafts.go` (1011) mixes cache, variants, commit, timers, greeting seeding, and two regeneration paths. `party_turns.go` (915) mixes triggers, phases, prompt build, connections, streaming, XML parsing. |
| N-19 | `httpapi` invalidation leaks into 7 route files (17 `Chats.InvalidateAll` + `NotifyLorebook`); the declared per-resource split stopped at turns/party/drafts (`chat_routes.go` is still 681 lines and `addPartyMember` lives in `character_routes.go`). |
| N-20 | **UI library triad duplicates the master–detail shell.** CSS is shared (`libraryStyles`), behavior is not: 22/33 and 27/42 lines byte-identical between sidebars; `_ok` status state is dead in two of three. |
| N-21 | **Sparse-override panels implemented twice** (`chat-history-panel`, `chat-images-panel`) with ~170 duplicated lines, and the nesting rule re-encoded a third time in the images panel. |
| N-22 | **Party settings form implemented twice** (`settings-profile`, `party-manager`), already drifted (profile cannot express `individual-turn`). |
| N-23 | **Three independent `/connections` pollers** (30s + focus + visibility + broadcast) plus inline re-implementations of `isChatCapable`/`isImageCapable` and a fourth ad-hoc capability predicate. |
| N-24 | **SSE/API scaffolding duplicated:** 8 copies of the error-unwrap block, 3 near-identical job-start functions, and `state/regenerate.ts` is a divergent copy of the reply handler set (drops `onSnapshot`/`onThrottled`/`onJobDone`, never pokes the compressor, posts the wrong broadcast). |
| N-25 | `settings-connections.ts` (1287) hosts five jobs: selection model, secrets, API/endpoint form, connection profile form, model cache. `party-manager.ts` (1466) hosts two custom elements and the legacy trigger migration. |

### P3 — dead / legacy surface (deleted 2026-11-17, rank 27)

Removed: connection-level endpoint fallback (`api/types.go`), legacy party
trigger shape (`chat/party.go`, `party_turns.go`, `partyconfig.go`, client
types), legacy greeting drafts without group rows (`draft_groups.go`), unused
client methods (11: `connections.get`, `apis.connections`, `chats.job`,
`chats.generationLimits`, `chats.drafts`, `chats.startRegenerateDraft`,
`chats.appendTurn`, `lorebooks.entry`, `lorebooks.putBook`, `characters.get`,
`promptbook.get`), unused sync messages (`GENERATION_DONE`, `STATUS`, `eventId`,
`SEND_PROMPT`), unreachable router windows (`last-reply`, `prompt-bar`,
`users`), duplicate `display` in `generation-queue.ts`, and the mangled
branch-name separator in `chat-history.ts`.

**Audit correction:** `image.Provider` is *not* unused — `image.Driver.TwoStep`
consumes it, so it stays. `prepareResource`'s image branch was already removed
in P-12.

### P4 — behavior gaps in shipped code

| ID | Gap |
|---|---|
| N-26 | Per-job cancel is implemented server-side (`POST /jobs/{jobID}/cancel`, client method exists) but the queue UI only offers clear/cancel-active. |
| N-27 | Dialogs lack semantics: one `role="dialog"` in the app, zero `aria-modal`/`aria-live`, `prompt-dialog` focuses nothing in confirm/info modes so its Escape/Enter handler is unreachable until a click; overlays ignore Escape; menu arrow navigation stops on disabled items; `ui-tabs` has no arrow keys. |
| N-28 | Narrow viewports hide the activity rail below 900px but keep its toggle, making the connection selector and queue unreachable; `settings-connections` never collapses to one column. |
| N-29 | `chat-history.ts` default branch name, `navigation.ts` uses `console.error` (invisible in the debug terminal), `party-manager` member card is a focused div without a button role. |

## Plan

### Phase 22 — Hardening (T0, independent, ~1–2 days)

**Status:** landed 2026-11-17 (P-01…P-04; branch lorebook rows + asset files
remain compensating copies — see `D-049`). Merged list ranks 1–4 are done.

| ID | Work |
|---|---|
| P-01 | `state/profile.ts` (webui): one cached profile + a serialized write queue; `saveUserConfig` patches the cache and sends the merged object; fold the three localStorage config mirrors (and the scattered preference keys) behind the same cache, keeping one optional offline snapshot. Fixes N-01. |
| P-02 | Take `lockChat` in every draft entry point, make `persistDraft` + group mutation one critical section, propagate `RegenerateTurn` errors (restore the reply or fail cleanly), and route all draft writes through `commitGroupLocked`-style helpers. Fixes N-02. |
| P-03 | `mutatePartyConfig(ctx, chatID, memberID, fn)` that re-reads the row, applies a typed mutation, re-encodes, and takes the chat lock; use it for toggle/offstage/last-spoke. Fixes N-03; prerequisite for P-12. |
| P-04 | One transaction per logical session write: `CreateSession` (settings + row 0 + seed), `BranchSession` (turns + meta + party + lorebook + image rows), and turn-range delete with image rows. Make the auto-image counter `UPDATE ... RETURNING`-style or lock-scoped. Fixes N-04. |

**Gate:** drafts/party tests plus new concurrency tests (`-race` where Linux CI runs); no schema change.

### Phase 23 — Shared primitives (T1)

**Status:** landed — P-05…P-14 complete 2026-11-17. Phase 24
(compartmentalization) is next.

| ID | Work | Absorbs |
|---|---|---|
| P-05 | `chat/prompt`: `Messages(blocks []scroll.Block, Rules) []api.Message` is the only place macros/inbound regex/speaker tags/same-role merge happen; scene, party (single/grouped), universe reaction, image textgen, and `PreviewPayload` all call it. Party builders emit blocks. Add tail budgeting against `max_window` (`tail_tokens` on payload + debug) and the `final_message_role` parameter while the builder is open. | C-07, C-08, C-09; D-039, D-042; fixes N-05 |
| P-06 | `generateMainReply(ctx, chatID, anchor)` shared by `Reply` and `Continue`, including the main-draft constructor. | N-08 |
| P-07 | `api.DoJSON(ctx, rc, secret, req)` shared by chat, Kobold, models, health, and images; one auth/path/retry helper (keep HTTP-date `Retry-After`). Collapse the three connection+secret resolvers into one predicate-driven resolver and read the profile once per request. | N-06, N-07 |
| P-08 | Generic sparse-settings layer `Layers[T, P]` (defaults → profile → chat → effective → patch, `Clear` handled once) used by image, history, and party; delete `basePartyPrompts` in favor of the `defaults` fallbacks; one ref normalize/dedupe helper for the six copies. | N-09, N-12, N-16 |
| P-09 | `library.Import` engine: one outcome enum (`added/updated/overwritten/renamed/skipped/duplicate`), one mode validator, one allocator hook (identity allocator for universes/characters, `(n)` for promptbook/lorebook), one sanitizer/copy helper. | C-01; N-10 |
| P-10 | `apperr.Code(err)` + `errorBody{error, code}` + SSE error code; add `ErrNotConfigured` for missing connection/secret/image target. | C-02; D-037; N-11 |
| P-11 | `textmatch` package (keyword/fuzzy/BM25) called by `lorebooks` and party keyword matching. | C-03; N-13; unblocks D-031 |
| P-12 | `enqueue(...)` shared by text and image jobs; `image.Register(name, driver)` with OpenAI + explicit NativeStub registered, selected by connection/capability; delete the stale `prepareResource` branch and the unused `Provider` interface. | C-05; N-14 |
| P-13 | `lorebookmgr` home interface (entries/put/delete/replace/exists) replacing five type switches. | N-15 |
| P-14 | Extension seams only (no implementations): `compressor.Provider` (D-003/D-032), `tts.Provider` (D-005), `user.Store` for quick replies (D-006), each documented with its removal condition. | C-06 |

**Gate:** golden tests added before each refactor (message arrays per kind; both provider request bodies; import modes; budget trimming). Prompt block order stays pinned.

### Phase 24 — Compartmentalization (T2)

**Status:** landed 2026-11-17 — P-15…P-23 complete (T2 compartmentalization
done). Phase 25 (deletion pass, rank 27) landed too — see below.

| ID | Work | Absorbs |
|---|---|---|
| P-15 | `notify.Bus` published by managers after commit; scroll subscribes. Delete route-level `InvalidateAll`/`NotifyLorebook`. **Landed 2026-11-17.** | C-10; N-19 |
| P-16 | Split `scroll/manager.go` → `engine.go` (manager/lifecycle/state), `rebuild.go` (pull cycle + compose), `allocate.go` (window math + grouping), `lore.go` (living lorebook), `characters.go` (party cast + G5 synthesis), `refs.go` (connection/settings/ref readers); ≤275 lines each. **Landed 2026-11-17.** | C-11; N-17 |
| P-17 | Split `chat/jobs*.go` (types/runners, submission+dedupe, scheduler/run/finish, call resources/retry, views/cancel, config/prune), `chat/draft*.go` (types+persistence, group state machine+timers, variants/commit, greeting, regeneration, turn helpers), and `chat/party*.go` (config/settings, trigger/state surgery + `partyconfig.go`, roster/engine, universe reactions, prompts+parse); ≤325 lines each. **Landed 2026-11-17.** | C-11; N-18 |
| P-18 | Finish the `httpapi` per-resource split (sessions/turns/party/drafts out of `chat_routes.go`; `addPartyMember` out of `character_routes.go`) and add the typed `route[TReq]`/`handleErr` helper for touched handlers. **Landed 2026-11-17.** | C-12; N-19 |
| P-19 | `<library-shell>` (head actions, search, filters, count, list, detail slots) consumed by promptbook/characters/universes; delete the dead `_ok` branches. **Landed 2026-11-17.** | C-13; N-20 |
| P-20 | `state/overrides.ts` controller (draft/inherited/patch/clear/save/resetAll) used by history/images panels; derive override types from `Partial<X>` in `api/types.ts`; one `matchesSearch(fields, query)` helper for the six UI matchers and one `field(form, name)` renderer. **Landed 2026-11-17.** | N-16, N-21 |
| P-21 | `state/connections.ts`: one cache + one subscriber-driven poller (30 s visible tabs, focus/visibility/`CONNECTIONS_CHANGED`) and shared `isChatCapable`/`isImageCapable`/`isImageTextCapable` predicates; every picker/panel subscribes instead of polling. `state/regenerate.ts` uses the shared `createReplyHandlers` (+ `beginGeneration`) instead of its divergent copy; `startJob()` is the one job-start path and `unwrapError()` the one `{error,code}` reader. **Landed 2026-11-17 (ranks 23–24).** | C-13; N-23, N-24 |
| P-22 | Split `settings-connections` (nav + secret form → `connection-editor-views.ts`, endpoint/connection forms → `connection-form-views.ts`; 1283→819 lines) and `party-manager` (roster/triggers/settings → 1445→854; `character-picker.ts` extracted); one shared `<party-settings-form>` for profile and chat (removes the `individual-turn` drift); pure trigger parsing/migration + settings payloads in `state/party.ts` with tests. **Landed 2026-11-17.** | D-002, D-012; N-22, N-25 |
| P-23 | Accessibility pass: dialog semantics + focus trap + Escape for `prompt-dialog` and overlays, skip disabled menu items, `aria-controls`/arrow keys for tabs, narrow-viewport rail toggle instead of hiding, one-column forms ≤780px. **Landed 2026-11-17.** | N-27, N-28 |

### Phase 25 — Deletion pass (P3)

**Status:** landed 2026-11-17 (rank 27). Removed: the connection-level endpoint
fallback, the legacy party trigger shape and its client types, the greeting
drafts-without-group fallback, the retired child-window kinds
(`last-reply`/`prompt-bar`/`users`) with their `SEND_PROMPT` broadcast path, 11
unused client methods, the unused `GENERATION_DONE`/`STATUS`/`eventId` sync
surface plus `store.lastEventId`, the duplicate `display` in
`generation-queue`, and the mangled branch-name separator. `image.Provider`
stays: the audit was stale — `image.Driver.TwoStep` uses it.

Dev schemas are rebuilt rather than migrated when a shape changes (policy in
`history.md`).

### Phase 26+ — Deferred features

**Status:** historical. Ranks 28–36 and 38–41 landed (per-job cancel through
streaming debug capture, plus rail splitters and appearance/theming). Rank 37
(TTS) is **deferred as a low-priority feature**; the plan is saved in
[tts.md](../plans/tts.md) until spoken replies are requested. Ranks 42+ continue in
[roadmap.md](../plans/roadmap.md) (backup/restore UI, per-profile sharing folder, and the
lower-priority feature set).

The merged list below orders the remaining items by value per unit of work;
everything not scheduled above stays a `D-###`.

## Merged priority list (highest → lowest)

Tiers: **T0** integrity (do first), **T1** generalization, **T2**
compartmentalization, **T3** deletion, **T4** features, **T5** tooling/docs.

| # | Item | ID | Tier | Effort |
|---|---|---|---|---|
| 1 | Serialize profile config writes (data loss) — **done** | N-01 / P-01 | T0 | S |
| 2 | Draft-path locking + error propagation — **done** | N-02 / P-02 | T0 | S |
| 3 | Atomic party-config mutation — **done** | N-03 / P-03 | T0 | S |
| 4 | Transactional session create/branch/turn+image delete — **done** (branch lorebook/assets: D-049) | N-04 / P-04 | T0 | M |
| 5 | One block→message pipeline; party honors macros/regex/tags — **done** | N-05 / P-05 | T1 | M |
| 6 | Tail budgeting against `max_window` — **done** | D-042 | T1 | S–M |
| 7 | Configurable final-message role — **done** (`user.config.chat.final_message_role`) | D-039 | T1 | S |
| 8 | Shared protocol/image/job/provider registries — **done** | C-04, C-05, N-14 | T1 | S–M |
| 9 | `apperr.Code` + machine-readable errors — **done** | D-037 / C-02 | T1 | S |
| 10 | Shared HTTP client + connection resolver — **done** | N-06, N-07 | T1 | S–M |
| 11 | `Reply`/`Continue` one pipeline — **done** | N-08 / P-06 | T1 | S |
| 12 | Generic sparse-settings layer; drop party-prompt duplicate — **done** | N-09, N-12 | T1 | M |
| 13 | Import/naming/identity engine — **done** | C-01 / N-10 | T1 | M |
| 14 | `textmatch` extraction (retrieval prerequisite) — **done** | C-03 / N-13 | T1 | S |
| 15 | Lorebook home interface — **done** | N-15 | T1 | S |
| 16 | Extension seams for compressor/TTS/quick replies — **done** | C-06 | T1 | S |
| 17 | Change bus; remove route-level invalidation — **done** | C-10 / P-15 / N-19 | T2 | M |
| 18 | Split `scroll/manager.go` — **done** | N-17 / P-16 | T2 | M |
| 19 | Split `chat/jobs.go`, `drafts.go`, `party_turns.go` — **done** | N-18 / P-17 | T2 | M–L |
| 20 | Finish `httpapi` route split + typed helper — **done** | N-19 / P-18 | T2 | M |
| 21 | `<library-shell>` for the three libraries — **done** | N-20 / P-19 | T2 | S–M |
| 22 | Shared sparse-override controller + derived patch types — **done** | N-21, N-16 / P-20 | T2 | S–M |
| 23 | One `/connections` cache/poller + capability predicates — **done** | N-23 / P-21 | T2 | S |
| 24 | Reuse reply handlers for regenerate; `startJob`/`unwrapError` — **done** | N-24 / P-21 | T2 | S |
| 25 | Split `settings-connections` + `party-manager`; `state/party.ts` — **done** | D-002 / D-012 | T2 | M |
| 26 | Accessibility pass (dialogs, menus, tabs, narrow layout) — **done** | D-025 / N-27, N-28 | T2 | M |
| 27 | Delete legacy fallbacks and dead surface — **done** | P3 | T3 | S |
| 28 | Surface per-job cancel in the generation queue — **done** | N-26 | T4 | S |
| 29 | LLM-written chat state notes (scene tracker) — **done** | D-029 | T4 | M |
| 30 | State notes → chat table (per-row updates, queries, >64) — **done** | D-030 | T4 | S–M |
| 31 | Toggle volatile state notes in universe reactions — **done** | D-041 | T4 | S |
| 32 | Universe & character images/icons (multi-image galleries with tags, upload/serve, library + chat display) — **done** | D-050 | T4 | M |
| 33 | Quick replies — **done** (dedicated Settings tab + slash autocomplete 2026-11-18) | D-006 | T4 | S–M |
| 34 | Macro expansion: `{{user}}`, `{{party}}`, `{{allparty}}`, `{{allnotuser}}`, `{{universe}}`, `{{self}}` — **done** | D-055 | T4 | S |
| 35 | Generated entity images ("Imagine" portrait/cover; lower than manual uploads) — **done** | D-051 | T4 | M |
| 36 | Native multimodal image provider — **done** (`NativeChat` chat-completions image modality) | D-004 | T4 | M |
| 37 | TTS pipeline ([plan](../plans/tts.md)) — **deferred (low priority)** | D-005 | T4 | M–L |
| 38 | Server-side compressor (CGO/sidecar/pure-Go decision) — **done** (heuristic + LLMLingua-2 HTTP sidecar) | D-003, D-032 | T4 | L |
| 39 | UI config + CSS-variable theming — **done** | D-048 | T4 | M |
| 40 | Draggable rail splitters — **done** | D-047 | T4 | S |
| 41 | Streaming debug capture / last-payload history — **done** | D-021 | T4 | S–M |
| 42 | Backup/restore UI | D-020 | T4 | M |
| 43 | Per-profile public sharing folder | D-016 | T4 | S |
| 44 | WebUI test coverage for component/state gaps; coverage gate | D-011 | T5 | M |
| 45 | E2E harness in CI + menu helper library | D-010, D-027 | T5 | M |
| 46 | App-wide command bus / shortcut registry | D-026 | T5 | M |
| 47 | `MenuController` extraction | D-028 | T5 | S |
| 48 | Generate request/response schema docs from Go types | D-015 | T5 | M |
| 49 | Deeper frontend route extraction in `docsgen` | D-009 | T5 | S |
| 50 | `go test -race` on Windows | D-008 | T5 | S |
| 51 | Absorb/retire archived architectural spec | D-007 | T5 | S |
| 52 | Retrieval/volatile history pull + websearch — **low priority** | D-031 | T4 | L |
| 53 | Chat sharing bundles (`chat_<Name>.tar.zst`) — **lowest priority** | D-038 | T4 | M |

Resolved entries (`D-001`, `D-013`, `D-014`, `D-017`–`D-019`, `D-022`–`D-024`,
`D-033`–`D-036`, `D-040`, `D-043`–`D-046`) stay closed; do not renumber.

## Sequencing and gates

| Phase | Depends on | Risk | Payoff |
|---|---|---|---|
| 22 Hardening | — | Low | Removes four silent-corruption paths |
| 23 Primitives | 22 (P-03 before P-12 party work) | Low–Med | Each mechanism has one implementation |
| 24 Compartmentalization | 23 (message code moved first) | Med | Navigable files, thin handlers, shared UI |
| 25 Deletion | 23–24 | Low | Less code, fewer conditionals |
| 26+ Features | 23 (`textmatch`, registries, error codes) | Varies | Stubs become additive |

Every phase: `gofmt`, `go vet ./...`, `go test ./...`; `scripts/check.ps1` at the
boundary; `scripts/docs.ps1` after route/package changes; `npm test` +
`npm run build` for webui phases. Golden tests precede refactors.

## Risk register

| Risk | Mitigation |
|---|---|
| Over-abstraction from a helper with one caller | Two-consumer rule; delete dead helpers in the same change |
| Prompt-cache regression while unifying the pipeline | Contributors untouched; block-order golden test stays; builders only add/remove tail blocks at documented seams |
| Change bus hiding invalidation bugs | Managers publish after commit; manager-level dirtiness tests; shim removal is a checklist item |
| Party prompt behavior change (regex now applies) | Pin current output in a golden test, then add the regex/macro cases explicitly and document the change in `history.md` |
| Frontend config cache going stale against other tabs | Profile cache subscribes to the `CHAT_SETTINGS_CHANGED`-style broadcast and refreshes on focus; writes are serialized per tab |
| Locking additions deadlocking with generation | Chat lock is never held across provider calls; new draft locks stay inside one storage/in-memory critical section |
