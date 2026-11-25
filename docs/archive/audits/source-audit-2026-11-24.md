# Source audit - 2026-11-24 (software analysis)

Read-only analysis. **No product code was changed by this pass.** This audit
starts from a green gate and targets three requested classes: defects,
reimplementation/duplicated foundations (including the UI component-library
work), and illogical or parallel designs. It complements
[source-audit-2026-11-23b.md](archive/audits/source-audit-2026-11-23b.md); carried-over items
are marked, not re-litigated.

**IDs:** `B-2xx` bugs, `R-2xx` reimplementation/shared-foundation, `D-2xx`
design, and `CO-xx` configuration-ownership seeds for
[plans/config-ownership.md](plans/config-ownership.md) (D-145). These are audit
IDs; promotion to `D-###` is recorded at the end.

**Re-review state:** every finding is `R2` (re-review required) until its
workstream review confirms the code path and the intended design. Code facts
are high confidence; design intent is medium; ownership choices are open. Do
not implement from this document alone. `R2` is a review marker, not a plan ID.
The workstreams have since executed: fix status and remaining deferrals live in
[plans/correctness-hardening.md](plans/correctness-hardening.md),
[plans/scoped-configuration.md](plans/scoped-configuration.md),
[plans/server-seams.md](plans/server-seams.md), and
[plans/ui-system.md](plans/ui-system.md); the rows below are the original
evidence, not the current status.

## Workstream map

The findings are organized into three product plans plus one enabling docs plan:

| Workstream | Plan | Primary findings | Overlapping / secondary | Re-review focus |
|---|---|---|---|---|
| **1. Scopes and seeded defaults** | [scoped-configuration.md](plans/scoped-configuration.md) | `CO-05..CO-11`, `CO-14..CO-25`, `D-201`, `D-203`, `D-206`, `B-205`, `B-211`, `R-207`, `R-215` | `B-203` (server-owned text), `CO-16`, `R-216` | Confirm the three scopes, profile-data vs seed split, reset/reimport policy, and the application-only surface |
| **2. UI component system** | [ui-system.md](plans/ui-system.md) | `R-201..R-205`, `R-208..R-210`, `D-204`, `D-205`, `D-207`, `B-203`, `B-210` | `R-207`, `R-215`, `R-216`, `B-211`, `D-139`/`D-140` | Confirm real consumers, the text-select/picker API, the IftaLabel meaning, and the native-select exception |
| **3. Correctness and refactors** | [correctness-hardening.md](plans/correctness-hardening.md) | `B-201`, `B-202`, `B-204`, `B-206..B-209`, `B-212`, `R-206`, `R-211..R-214`, `R-216`, `D-202`, `CO-01..CO-04`, `CO-12`, `CO-13`, `CO-26..CO-29` | `B-205`, `CO-16`, `R-213`, `R-215` | Reproduce each path, classify bug/intentional, and decide the fix independently of config/UI cleanup |
| **4. Documentation** | [documentation-refactor.md](plans/documentation-refactor.md) | `D-208` + the doc-drift table | every current page/plan | Inventory what is current/plan/history; confirm the canonical page for each concept |

Every ID above appears in at least one plan; overlapping IDs are deliberate
because the fix, the owner, and the component may cross plans. No finding is
approved by this mapping.

## Method and baseline

| Step | Result |
|---|---|
| `go build ./...` / `go vet ./...` | green |
| `go test ./...` | green (all packages; cached) |
| `golangci-lint run` | 0 issues |
| `npm test` (WebUI) | 121 files / 643 tests green |
| `npm run lint:unused` | green |
| `scripts/docs.ps1 -Check` | `docs: up to date` |
| Static sweep | `server/src` (chat, scroll, jobs, storage, image, guided, defaults, httpapi) and `webui/app/src` |
| Live provider | not exercised; findings are code- and contract-level |

The tree was clean at `22a4941`. No browser/live run was needed to establish the
findings below; the guided path is the newest surface and is verified against
the shipped route tests and the current components.

## Executive summary (highest-value work)

| Rank | Finding | Why |
|---|---|---|
| 1 | **R-201** guided step bodies are three ~140-line copies | The copies have already diverged in user-visible text; every guided change is triple-maintained |
| 2 | **D-201 + CO-05** prompt defaults have three owners and a Go fallback that has drifted | A profile can silently run different prompt text than the shipped files; adding a prompt field touches four places |
| 3 | **B-201 + D-202** entity Imagine re-resolves its connection and blocks on the lowest-priority queue | **Fixed 2026-11-25:** the job carries its admitted generation, the routes return `202 {job}`, and the gallery polls `GET /jobs/{jobID}` |
| 4 | **R-202/R-203/R-204 + R-205** UI foundation bypasses | Five hand-rolled modals, two hand-rolled tab strips, three hand-rolled splitters, and ~40 copies of `.spacer` defeat the documented design system |
| 5 | **B-204** the browser compressor's PUT has no stale-write guard | An edit during compression can resurrect compressed text for the old content |
| 6 | **B-205** the `/defaults` contract is ambiguous | **Reclassified by decision:** `/defaults` is the original/seed-values endpoint for reset/diff; normal reads must use the profile. The UI keeps two caches and the docs disagree, so the contract still needs one test and one documented path. |
| 7 | **CO-26/CO-27/R-209/R-210** predicates and aliases live in 3-4 places | Capability, focus, cache-identity, and local-host rules can diverge silently |
| 8 | **B-203** guided fit labels hardcode 4,096/1,024 output reserves | The guard now uses the server cap; the text lies for every other cap and contradicts the 2026-11-24 history entry (removed 2026-11-25; git history keeps it) |

## B - bugs and issues (all R2)

| ID | Finding | Evidence | Impact / fix |
|---|---|---|---|
| **B-201** | **Entity Imagine re-resolves the image connection at execution instead of using the generation admitted with the job.** Chat images pass `job.gen`; entity images call `resolveImageBackend` with a fresh resolution. | `server/src/chat/entity_image.go:86,149-167,172-180`; contrast `server/src/chat/image_job.go:53` | **Fixed 2026-11-25.** `generateEntityImage` takes the job generation; the runner passes `job.gen` and `resolveImageBackendFrom` uses it, so a mid-queue profile/connection change does not retarget (`TestEntityImageUsesAdmittedGeneration`). |
| **B-202** | **Entity Imagine blocks one HTTP request for 180 s on the lowest-priority queue.** Images sort behind text; on timeout the job keeps running and can still store an asset. | `server/src/httpapi/entity_image_routes.go:268,277-287`; `server/src/chat/jobs_views.go:64-68`; `server/src/chat/jobs_schedule.go:27-30` | **Fixed 2026-11-25.** Both routes return `202 {job}` immediately; the gallery polls profile-scoped `GET /jobs/{jobID}` and re-reads the entity on completion. Removed the 180 s wait/504. |
| **B-203** | **Guided UI prints fixed output reserves that no longer exist.** Universe/scenario say `payload + 4,096`, greetings say `+ 1,024`, while the guard uses the preview's `output_cap`. | `webui/.../guided-universe-step.ts:349`; `guided-scenario-step.ts:570`; `guided-greeting-step.ts:434`; `state/guided-scenario.ts:150-157`; contradiction: the 2026-11-24 history entry (removed 2026-11-25; git history keeps it) ("old reserves are gone") | Misleading for any cap other than 4096/1024 and for cap 0. Render the server cap (or "provider-owned cap") from `output_cap`. |
| **B-204** | **Browser-worker compression writes are unguarded.** The PUT stores `text` only; an edit that clears `compressed=0` during processing can be overwritten by a stale result. The server compressor already uses the source-text guard. | `server/src/httpapi/turn_routes.go:25-27,257-267`; `server/src/storage/chatlog_compressed.go:15-32` vs `:34-53`; `webui/app/src/api/client.ts:413-414`; `state/compressor.ts:419,513` | Scroll can rebuild from a compression of the pre-edit text. Send the source text (or a version/hash) and use `SetCompressedTextIfUnchanged`; reject when the row changed. |
| **B-205** | **`GET /defaults` is the original/seed-values endpoint, not the runtime config source.** Production serves the app file, which is intended for reset/diff; the defect is that normal rendering/resolution did not have a single profile contract and two docs disagreed. | `server/src/httpapi/dispatch.go:78,177-179`; `server/src/httpapi/httpapi.go:97-106` (`Mount` only); `DepsFromSpace:294`; `docs/routing.md:28` vs `plans/profile-definitions.md:14` | **Reclassified 2026-11-24:** keep `/defaults` as originals for reset/diff; document and test that normal reads use the profile, chats store overrides only, and the WebUI uses one cache. See Plan 1. |
| **B-206** | **`POST /chats/{id}/images` returns `position: 0` before allocation**, and the stored value is later (e.g. 3000). Carried over from 11-23b L-05; still present. | `server/src/chat/image.go:114-131`; `server/src/storage/image.go:50-85`; `imageView` at `chat/image.go:42` | Any client that renders the POST response verbatim inserts the card at the top; the WebUI currently ignores the view, so the bug is latent. Re-read the row after insert or return the position from `CreateImage`. |
| **B-207** | **The history origin filter promises `greeting` but has no option, and continued replies are unmarked.** | `webui/.../history-browser.ts:567-576`; `server/src/chat/draft_variants.go:218-228` (main origin stays empty); `server/src/chat/continue.go:30` (`plan.origin` is not persisted) | Filtering by `normal` cannot distinguish a continued reply, and the help text is wrong. Add the greeting option; decide whether `/continue` should persist an origin (and update `filterCommandTurns`/search). |
| **B-208** | **`SourceActionWriter` is classified as `lore` for regex scope**, though it is a trailing instruction block; it is treated as an instruction by the final-role pass. | `server/src/chat/prompt/prompt.go:57-71` vs `:178-186`; `server/src/scroll/contributors.go:428` | An instruction-scoped rule cannot patch the action writer while a lore-scoped rule can. Move it to `GroupInstruction` (or document the exception and test it). |
| **B-209** | **Guided provider failures use `code: "provider_error"`**, outside the stable `apperr` code catalog (`upstream` is the provider code); `guided_invalid` is another feature-local code. | `server/src/httpapi/guided_routes.go:222,235-238`; `server/src/apperr/apperr.go:52-67` | Clients branching on codes cannot treat it like every other provider failure. Return `apperr.ErrUpstream` (502/`upstream`) and keep `guided_invalid` documented as the one 422 code. |
| **B-210** | **The same character source is labelled differently in two lists.** The party picker shows `universe`; the library shows the universe display name. | `webui/.../chat/character-picker.ts:216-219`; `library/settings-characters.ts:158-167` | Cosmetic inconsistency in row metadata; share one `sourceLabel`/`sourceKey`. |
| **B-211** | **Clearing the image focus saves the legacy alias `freefocus`**; the server canonicalizes it, but the stored value is not the documented term (`free`). | `webui/.../settings/settings-images.ts:102`; alias table `server/src/chat/image_prompt.go:185-191` | Harmless today, but it keeps a compatibility spelling in config. Save `free`. |
| **B-212** | **Entity Imagine's request type carries width/height/steps/CFG but the route cannot accept them.** | `server/src/chat/entity_image.go:20-33`; `server/src/httpapi/entity_image_routes.go:259-265` | Dead request fields; either expose them (gallery/inspector parity with chat images) or remove them. |

## R - reimplementation and duplicated foundations (all R2)

### R-201 - Guided step bodies are three copies (highest-value UI finding)

`guided-universe-step.ts`, `guided-scenario-step.ts`, and
`guided-greeting-step.ts` each implement the same lifecycle independently:

- guide fetch (`api.guided.get()` + `baseTemplate/baseSchema`),
- per-run override diff (`promptOverrides`),
- 350 ms debounced preview with `previewSeq`,
- `_tokens/_encoding/_contextSize/_outputCap` + `overContext`,
- brief/review step machine, request sequencing, error aggregation,
- the advanced template/schema editor and revert action.

Evidence: `webui/app/src/components/library/guided-universe-step.ts:151-315`,
`guided-scenario-step.ts:231-440`, `guided-greeting-step.ts:166-300`. The
copies have already diverged (B-203: 4,096 vs 1,024; greeting preview runs
before the guide loads). The wizard/dialogs also duplicate the connection row
and the host/step wiring (`guided-wizard.ts:465-491`,
`guided-scenario-form.ts:156`, `guided-greeting-form.ts:114`).

**Change:** one `guided-step` controller (or Lit base class) owning
guide/preview/fit/override state plus one `guided-connection-row`; step bodies
keep only their brief and review markup. This is the same "one step body"
promise already made in `docs/ui-components.md`; it is currently true only at
the component boundary, not the behavior.

### R-202 - Five hand-rolled modal shells; four miss Escape/focus

| Component | Evidence | Missing |
|---|---|---|
| `defaults-picker` | `library/defaults-picker.ts:266` | Escape, focus trap/restore (outside `app-overlays`) |
| `party-trigger-modal` | `chat/party-trigger-modal.ts:199` | `aria-modal`, Escape, trap |
| `image-inspector` | `chat/image-inspector.ts:201` | focus trap/restore (Escape is local) |
| `payload-preview` | `settings/payload-preview.ts:16-48,58-72` | no `role="dialog"`, `aria-modal`, label, trap |
| `command-help` | `overlays/command-help.ts:93-124` | reimplements `ui-dialog` (own trap/restore/backdrop) |

`ui-dialog` already owns the backdrop, labelled dialog, focus trap/restore,
Escape, busy handling, and optional backdrop close
(`components/ui/ui-dialog.ts`). `docs/ui-components.md:57-60` explicitly says
"Modal with arbitrary content → `ui-dialog`; do not hand-roll". The
full-screen `guided-wizard` is a documented exception; these five are not.

### R-203 - Tab strips bypass `ui-tabs`

`settings.ts` hand-rolls the generation `role="tablist"` (no roving tabindex,
no `aria-controls`, no arrow/Home/End handling) and the section nav has no tab
roles at all: `components/settings/settings.ts:198-230`. `payload-viewer.ts:161-166`
renders `.tabs` buttons with no `tablist`/`tab`/`aria-selected`.
`ui-tabs` (`components/ui/ui-tabs.ts:55-90`) is the documented owner and is
already used by Chat Settings, the universe editor, character editor, context
inspector, debug, party panel, and turn detail.

### R-204 - Chat workspace hand-rolls three splitters

`components/chat/chat-workspace.ts:127-190` defines `.rail-splitter` chrome;
`:333-400` implements pointer drag, a body `userSelect` freeze, and key
handling; `:446-485` uses them for both rails plus the prompt splitter.
`ui-splitter` (`components/ui/ui-splitter.ts`, used by `library-shell`,
`chat-lorebook`, `universe-lorebook-tab`, `pick-panel`) already owns
axis/value/min/max, pointer capture, Arrow/Home/End, double-click reset, and a
`storage-key`. This is a direct violation of the decision table
(`docs/ui-components.md:71`). The local copy has a different key set and save
path, so the two splitters already feel different.

### R-205 - Design-system utilities are copy-pasted across the UI

Our scan (non-test `.ts` files) found:

| Duplicate | Count | Evidence |
|---|---|---|
| `.spacer { flex: 1 }` | 42 files | `app-shell.ts`, `chat-*`, `settings*`, `ui-dialog.ts`, ... |
| `.error { color: var(--danger) }` | 32 files | chat/settings/overlays |
| `.row`, `.muted`, `.meta` | 20 / 13 / 14 files | screens re-declare `uiStyles` classes |
| `label { display:grid; gap:2px; font-size: var(--font-label) }` | 17 files | settings and chat forms |
| backdrop + `box-shadow` recipes | 24 occurrences / 17 files | three scrim alphas and five shadows |
| `#6fbf73` success color | 14 occurrences / 12 files | `--success` exists in `sharedStyles` |
| `input, select, textarea` base skin copy | ≥15 screens | padding/colors drift (2/3/5 px) |

`docs/theming.md:100-103` forbids a local palette/scale, and
`uiStyles` already exposes `.hint`, `.row`, `.badge`, `.actions`, `.muted`,
`.empty-state`, `.status-*`. `--warning` is *used* in several components but is
**not defined** in the token layer, so those values fall through to local
fallbacks (`#d9a441`, `var(--accent)`).

### R-206 - The context inspector rebuilds its sparse patch by hand

`components/chat/context-inspector.ts:331-359` writes ten blank→`clear` branches
for context/compressor fields; `:384-386` repeats the clear key list. The same
screen renders those fields from
`components/settings/override-domains.ts` (`compressionGroups`), and the shared
`state/overrides.ts` controller is used by chat images/history. Adding a
compressor field currently requires editing the field list, the save builder,
and the reset builder. Move the patch derivation into the existing controller
and derive the clear list from the same descriptors.

### R-207 - WebUI mirrors server defaults in several independent places

| Mirrored default | UI owner | Server owner |
|---|---|---|
| image width/height/steps/CFG/max tokens/turns | `override-domains.ts:121-140` | `chat/image_settings.go:70-81` |
| party structure + generation baseline | `state/party.ts:124-154` | `chat/party_settings.go:107-118` |
| compressor rate/keep/min/chunk/model/server | `state/compressor.ts:167-194` | `defaults/configs/app.json app.compression` |
| MCW 48000 / ramp 8192–65536 | `state/scroll.ts:15-17` | `scroll/types.go:6`, `defaults/configs/scroll.json` |
| party-specialized min/max 24000/48000 | `connection-forms.ts:142-143` | `partySpecializedWindow` (`chat/prompt_identity.go:72-80`) |
| SQLite cache reserve 1 GiB / 8000 KiB / 30 min / 5000 ms | `settings-system.ts:98-114` | `app.sqlite` effective payload |

Some are display placeholders, but several are written back (`party_specialized`
min/max and the party baseline), which turns the mirror into a second owner. See
CO-14/CO-15/CO-16/CO-17/CO-18/CO-29.

### R-208 - Three token formatters, two timestamp formats

- `state/context.ts:82-90` (`1.5k`), `connection-form-views.ts:32-37` (`2k`),
  `chat-options-editor.ts:40-43` (only exact thousands shorten) render the same
  model limits differently.
- `state/turn-format.ts:15-23` is the canonical short turn time; nine surfaces
  use `new Date(ts*1000).toLocaleString()` instead
  (`chat-explorer-views`, `chat-search-panel`, `history-browser`,
  `image-inspector`, `turn-detail`, `settings-backup`, `settings-account`,
  `settings-users`, `settings-debug`).

### R-209 - Connection-capability semantics live in four places

`chat.isChatConnectionType`/`isImageConnectionType`
(`server/src/chat/chat.go:164-169`), the guided route's inline type test
(`httpapi/guided_routes.go:176`), model filtering
(`api/models.go:128-139`), and the WebUI predicates
(`state/connections.ts:18-35`) all encode "chat-capable", "image-capable", and
"text-capable". `connection-form-views.ts`/`connection-editor-views.ts`/
`settings-connections.ts` also repeat the type list. A new type or capability
flag needs four edits. One exported capability contract (type + multimodal
flags) should feed all of them, with the WebUI consuming the server catalog.

### R-210 - Focus aliases live in three tables

`server/src/chat/image_prompt.go:185-191` (`imageFocusAliases`),
`server/src/chat/regex_commands.go:16-23` (`imageFocusTerms`), and
`webui/app/src/state/commands.ts:21-27` (`IMAGE_FOCUS_ALIASES`). The `/img`
parser and the scene prompt resolver each have their own map; adding `closeup`
or renaming a term reaches only some surfaces.

### R-211 - Chat and entity image pipelines duplicate the driver branch

`runImageJob` (`chat/image_job.go:41-170`) and `generateEntityImage`
(`chat/entity_image.go:63-144`) independently decide native vs two-step, build
`image.Request`, call the driver, report the pool, and return bytes/MIME. The
shared `image_pipeline.go` only owns backend resolution and textgen. The
negative-prompt rules already differ intentionally (`renderNegativePrompt` vs
`applyNegativeTemplate`), which is exactly why the shared part should be one
function with explicit hooks, not two copies.

### R-212 - Server has three copies of "stream a generation call"

`chat/generation.go:218-243`, `chat/party_universe.go:141-166`, and
`chat/party_universe.go:213-235` each repeat `gen.reasoning=""` /
`beginStream` / `jobs.call` vs `transport.Stream` / `gate.Close` / `endStream`
/ empty-final fallback. New stream bookkeeping must be added three times; the
copies already handle goals/retries slightly differently.

### R-213 - Party connection resolution is implemented four times

`partyMemberConnectionID` and `partyGroupConnectionID` (id-only, used by the
preview) vs `preparePartyMemberGeneration` and `partyGroupGeneration` (full
resolve + stale-id fallback) all encode member > chat > profile > chat. The
"stale inherited id falls back to the chat connection" rule is duplicated at
`chat/party_prompt.go:249-255` and `:282-287`. One resolver with an optional
secret fetch would keep the debug preview honest.

### R-214 - `imageOptionsFrom` lives in `chat`, and `ImageOptions` carries dead fields

`chat/image_prompt.go:262-274` is the only `params.image` parser; unlike
`api.ChatOptionsFromParams`, it lives in `chat` and silently ignores decode
errors. `api.ImageOptions` also declares prompt/prefix/scene/focus fields that
no production code reads (`api/types.go:383-419`; only `Path`, `Provider`,
`TimeoutSecs`, `RequestJSON` are consumed). See CO-01/CO-26.

### R-215 - Repeated WebUI plumbing: `lastChatConnection`, `/defaults`, preference config

- `chronicles.lastChatConnection` is read/written inline at four sites:
  `state/tokens.ts:16`, `chat/chat-connection.ts:134`,
  `chat/chat-explorer.ts:306,451`. A key/format change breaks the editor
  tokenizer and the new-chat default independently.
- `/defaults` is fetched and cached twice: `state/defaults.ts:27-43` and
  `state/config.ts:16-30`; a `force` refresh in one never reaches the other.
- `state/config.ts:32-67` reimplements the mirror/load/save shape that
  `state/preference-store.ts` already provides for `ui`/`layout`/`history`/`debug`.

### R-216 - Four local `SessionInfo` caches and two character/universe fetchers

`chat-connection`, `chat-history-panel`, `chat-images-panel`, and
`chat-settings` each `GET /chats/{id}` and keep their own copy (three push
`store.setChatInfo`, but the fetch is still per-panel). `settings-characters`
keeps `_characters` from its own `api.characters.list()` while
`store.characters` is refreshed separately; `settings-characters` and
`character-picker` also fetch universes independently. The shared store and
`changes` bus already exist; these are stale-copy risks, not deliberate
sources of truth.

## D - illogical / parallel designs (all R2; design intent medium)

| ID | Design issue | Why it matters | Direction |
|---|---|---|---|
| **D-201** | **Prompt defaults have three owners**: shipped `defaults/defines`, the profile `profile_defaults` snapshot, and `user.config` appends — plus a Go fallback copy. `space.seedProfileDefaults` backfills only a hand-listed set (`space/space.go:565-602`), so a newly added prompt field is filled from `defaults/fallback.go`, not from the shipped file. | A profile can silently run shorter/different prompts; adding a field requires touching the shipped file, fallback, backfill list, and every resolver. `defaults/merge.go:199` even documents "blank = shipped text" while the fallback supplies different text. | Make the shipped file the only base, materialize/seed it explicitly (D-138), and replace the manual backfill with a provenance-aware seed/update (D-143). Delete the prompt strings from Go. |
| **D-202** | **Entity Imagine is the only synchronous generation surface.** Every other generation is a job with SSE; Imagine queues a job and blocks the HTTP request. | Request lifetime, queue priority, and result delivery disagree; a timeout leaves invisible background work (B-202). | **Resolved 2026-11-25.** Imagine returns the job like chat images and the gallery polls `GET /jobs/{jobID}`; the synchronous `GenerateEntityImage` wrapper remains for tests. |
| **D-203** | **`ImageOptions` is a "reference shape" with reserved fields** while the real image config lives on connection + layered image settings + `params.image.request_json`. | Two types with overlapping names (`prompt`, `negative`, focus selectors) invite a second owner and dead code. | Trim `ImageOptions` to the consumed fields (`path`, `provider`, `timeout_secs`, `request_json`) or rename it to request options; move prompt/size to the settings layer explicitly. |
| **D-204** | **Capability is split between connection `type` and `multimodal` flags**, with no exported contract. | `isChatConnectionType`, model filtering, guided inline checks, and WebUI predicates already disagree in shape; a new flag needs four edits. | One server capability struct/predicate set returned to the UI; delete the inline checks. |
| **D-205** | **Two write paths for chat image settings.** The prompt-bar/rail selector patches `image_connection`/`image_text_connection` directly (`chat/chat-connection.ts:174-190`), while Chat Settings uses the sparse override controller. | Field lists, `clear` semantics, and inherited hints can drift; a quick switch can bypass validation added to the panel. | Make the quick selector a thin view over the same `SparseOverrides`/image-settings helpers. |
| **D-206** | **`/defaults` is the original-values source; profile is the runtime source.** `profile_defaults` is stored, but the normal profile read path and the UI cache/contract were not explicit. | The UI cannot tell whether “base” means the app file or the profile; two docs disagree. | Keep `/defaults` for reset/diff; make profile the only normal read path; use one UI cache; test both. |
| **D-207** | **The design system is documented as the default, but the settings shell still hand-rolls its controls** (tabs, toggles as pills/chips, five modals, native selects for long lists, three splitters). | The component library work is only half adopted; theme changes and accessibility fixes do not reach the holdouts. | Run the conformance sweep (R-202..R-205, R-209) family by family, with the UI kit as the acceptance surface. |
| **D-208** | **The docs index lagged the audits**: `docs/README.md` listed 11-22 and 11-23 but not 11-23b or this file; the 2026-11-24 history entry (removed 2026-11-25; git history keeps it) claimed guided reserves were removed while labels remain. | Readers could not find the newest findings, and a pinned claim was false. | Fixed in this pass: the README now lists both audits; the guided-reserve labels are recorded as B-203 and remain to be fixed. |

## CO - configuration-ownership seeds (D-145) (all R2; ownership open)

These are the first `CO-###` candidates for
[plans/config-ownership.md](plans/config-ownership.md). Status is provisional:
`DRIFT` = can become wrong behavior, `DEAD` = stored/validated but unread,
`COSMETIC` = placement/duplication with no current behavior difference.

| ID | Status | Value | Owner today | Problem |
|---|---|---|---|---|
| **CO-01** | DRIFT | `params.image` decode | `chat/imageOptionsFrom` (`image_prompt.go:262-274`) | No `api.ImageOptionsFromParams`; parser lives in `chat` and differs in default/error handling from the chat parser. |
| **CO-02** | DRIFT | tokenizer selection | `tokenizer.ForConnection` | Guided preview and `/tokens` hand-build `api.ResolvedConnection{Model,Tokenizer}` (`guided_routes.go:256-274`, `token_routes.go:32-41`) instead of resolving; works only because the counter reads two fields. |
| **CO-03** | DRIFT | effective output cap | none | `MaxTokens`/`MaxCompletionTokens` precedence is written twice in `guided_routes.go:194-197,269-272` and a third time in `api/kobold.go:148-149`. Add `ChatOptions.OutputCap()`. |
| **CO-04** | COSMETIC | default request path | preset defaults + drivers | `pathOr(opts.Path, pathOr(rc.ChatPath, "/chat/completions"))` and image/native literals repeat the chain (`api/openai.go:47`, `image/image.go:64-71`, `image/native.go:28,36-42`). |
| **CO-05** | DRIFT | every shipped prompt/default | `defaults/` + `fallback.go` | `applyFallbacks` runs on every `Parse` (`defaults/load.go:298-308`), so a blank/missing prompt is filled from the Go fallback, not the shipped file. The fallback text has already drifted (party, DB, guided schemas). `space.seedProfileDefaults` backfills only three party fields and three guided templates. |
| **CO-06** | DRIFT | Scroll budget constants | `defaults/configs/scroll.json` + `scroll` | `DefaultRampMin/Max`, `lore` clamps (64000/80), and the transient 40% fallback are re-declared (`scroll/budget.go:71-74,200-201`; `scroll/contributors.go:277-280`); `PreviewBudget` and `allocate_budget.go` implement the same current-turn formula independently. |
| **CO-07** | DRIFT | compression keep rate | `scroll.budget.compression` → `compressor.KeepForLevel` | `0.65` is also hardcoded in `compressor/config.go:111,189`, `compressor/service.go:143`, and the lorebook preview route (`lorebook_routes.go:285-289`, plus a 0.1..0.9 range owned nowhere else); the editor defaults to 0.65 (`lorebook-entry-editor.ts:200,432`). |
| **CO-08** | DEAD | `scroll.lore.compress_rate` | defaults only | Parsed/merged (`defaults/merge.go:58,247`) but no reader; the preview route uses a literal instead. |
| **CO-09** | DRIFT | history pull windows | two owners | `chat/history_settings.go:47-52` (200/100/50/50) vs `storage/chatlog_read.go:62-66` (200/500) and `storage/image.go:128-132` (100/200). Routes fall back to the storage constants; the profile resolver is only used in `SessionInfo`/tests. |
| **CO-10** | DRIFT | default concurrency | `api`/connection + jobs config | `jobs_config.go:40-56` returns 2 for an API and 1 per connection; `pools.go:143` assumes 1. No single documented default. |
| **CO-11** | DRIFT | image/stream timeouts | `params.*.timeout_secs` + literals | Two-step 120 s (`image/image.go:105`), native 180 s (`image/native.go:75`), route wait 180 s, transport idle/header 180/120 s, non-stream chat 120 s (`api/openai.go:33-38`). Same concept, five unnamed defaults. |
| **CO-12** | DRIFT | party connection chain | `chat/party_prompt.go` | Four functions encode member > chat > profile > chat; the stale-id fallback appears twice. |
| **CO-13** | COSMETIC | effective image settings | `imageSettingsLayer` | `EffectiveImageSettings` and `ProfileImageSettings` are two public entry points for one layer; the latter intentionally omits chat overrides. Document the mode or take `chatID`. |
| **CO-14** | COSMETIC | image baseline (1024/28/6.5/4000/8) | `chat/image_settings.go:70-81` | No shipped default; the WebUI mirrors it (`override-domains.ts:121-140`). Name it in the owner matrix or move to `defaults/defines`. |
| **CO-15** | COSMETIC | party structural defaults | `chat/party_settings.go:107-118` | Mirrored by `state/party.ts:124-154` and used to fill the Profile editor. Move to a server-returned effective view. |
| **CO-16** | DRIFT | party-specialized window | `api.PartySpecializedConfig` | The form writes `min 24000 / max 48000` when blank (`connection-forms.ts:142-143`), overriding the server rule "max 0 inherits the connection context size" (`chat/prompt_identity.go:72-80`). |
| **CO-17** | DRIFT | compression level → keep | `compressor.KeepForLevel` | `state/scroll.ts:22-34` mirrors it without `ToLower/TrimSpace`, so stored `"High"` keeps 0.65 in the UI and 0.5 on the server. |
| **CO-18** | DRIFT | SQLite cache summary | `app.sqlite` effective payload | `settings-system.ts:98-114` invents a 1 GiB reserve and repeats 8000/30/5000/16 fallbacks; it also computes a DB count the server does not own. |
| **CO-19** | DRIFT | `/defaults` payload | original seed values + profile runtime | Two caches (`state/defaults.ts`, `state/config.ts`) still exist. **Contract decided 2026-11-24:** `/defaults` is for reset/diff; normal reads use the profile; one cache. |
| **CO-20** | DRIFT | debug switches | `user.config.debug` | Server accepts `store_payload` and `storePayload` (`chat/generation.go:142-150`); UI writes camelCase (`state/debug.ts:17-25`). Pick one spelling. |
| **CO-21** | DRIFT | guided output reserve | none | UI labels hardcode 4096/1024 (B-203) after the constants were removed. |
| **CO-22** | DEAD | `api.ChatOptions.IgnoreTypedKeys` | `api/types.go:263-266` | Declared/documented, never read. Remove or implement in `requestBody`. |
| **CO-23** | DEAD | `api.ImageOptions` reserved fields | `api/types.go:383-419` | Prompt/negative/prefix/scene/focus fields have no reader; prompt text lives on the connection + image settings. |
| **CO-24** | DEAD | `user.config` domains `tokens`, `state`, `lorebook` | `user/user.go:143-167` | Allowed by clear-name validation; no reader/writer in Go or the WebUI. |
| **CO-25** | DEAD | deprecated flat lorebook matcher fields | `lorebooks/spec.go:141-167` | `match_turns`/`match_token_window`/`keyword`/`score_match` at the top level are still parsed and re-emitted nested; every writer emits `match`. No migration clears old rows. |
| **CO-26** | COSMETIC | cache identity string | two implementations | `scroll/engine.go:128-131` and `chat/prompt_identity.go:43-54` build `URL \0 account \0 model` separately; pools add provider/API id. |
| **CO-27** | COSMETIC | "is this endpoint local" | four implementations | `api.IsLocalAddress`, `image.isLocalIP` (adds unspecified), `chat.isLocalProviderBase` (adds `.local`, treats empty host as local), and the loopback-only dispatcher. |
| **CO-28** | COSMETIC | lore section headers | two packages | `lorebooks/render.go` literals vs `scroll/contributors.go:285,301`; a header edit silently changes budget accounting. |
| **CO-29** | COSMETIC | number/JSON coercion | per package | `compressor`, `party_settings`, `partyconfig`, `party_roster`, `lorebooks` each accept different types (`json.Number` etc.); `clampInt` and `normalizeAPIURL` are duplicated. |

### Smaller dead/duplicate config inventory

- `scroll.lore.compress_rate` (CO-08), `api.ChatOptions.IgnoreTypedKeys`
  (CO-22), `ImageOptions` reserved fields (CO-23), `user.config.tokens/state/lorebook`
  (CO-24), top-level lorebook matcher fields (CO-25), and vector-retrieval
  fields (D-119/deferred) are stored and partially validated but unread.
- `storage.NextImagePosition` was dead (removed 2026-11-25): `CreateImage`
  allocates inside the INSERT (`storage/image.go:50-85`).
- `chat/actions.go` defined `runReplyActions` and `extractReplyBlocks` with
  identical bodies; `extractReplyBlocks` was removed 2026-11-25 (callers use
  `runReplyActions`).

## Doc / code drift (to fix with the findings)

| Claim | Code |
|---|---|
| `AGENTS.md`/`plans/profile-definitions.md`: `/defaults` returns the profile copy | Production serves the app file; **decided 2026-11-24:** `/defaults` is the original/seed-values endpoint, profile reads are the runtime path (AGENTS corrected; plan doc historical) |
| `docs/routing.md:28`: `/defaults` is public | Keep public originals; profile reads are authenticated and separate |
| 2026-11-24 history entry (removed 2026-11-25; git history keeps it): guided fixed reserves are gone | UI prints 4,096/1,024 (B-203) |
| `docs/ui-components.md:30` describes `ui-tabs` for "settings, chat settings" | only Chat Settings and other editors use it; Settings hand-rolls both strips (R-203) |
| `docs/ui-components.md:57-60`: one modal shell | five hand-rolled modals (R-202) |
| `AGENTS.md`: one connection-use predicate table | four implementations (R-209) |
| `AGENTS.md`: no duplicate prompt fallback text in Go | `defaults/fallback.go` (CO-05) |
| `action/action.go:6` still mentions `<state>` actions | state system removed (D-125) |
| `docs/README.md` audits list | was missing 11-23b and this audit (fixed in this pass; D-208) |

## Decision updates (2026-11-24)

These answers resolve the audit's ownership questions and are reflected in the
plans:

- **Scope authority:** auth/system config is **application** (global,
  admin-only). If an average user should not edit it, it is application; if it
  is useful user configuration, it is profile and seeded from a default.
- **Connections/APIs/secrets:** profile **user data**, not seeds. A hardcoded
  profile value is allowed only for a user-owned concept; if it will never
  change, prefer application level.
- **Universe/character content:** imported at profile creation; keep. Reduce the
  default starter selection to **LIES**, **Tavern**, and **Direct Chat**.
  Guided character generation may be individual or universe-linked; guided
  lorebook generation likewise; both are low-priority later features.
- **Compression:** server-side backup/optional compression is **application**
  (admin-only); client-side optional compression is **profile** (with local chat
  overrides).
- **IftaLabel:** a label wrapper/boxed label around the control, implemented as
  a `ui-field` variant.
- **Native select:** the unified picker is the default; native `<select>` is a
  rare catalogued exception for small immutable enums.
- **`/defaults`:** original/seed values for reset/diff; normal reads use the
  profile; chats store overrides only. The earlier B-205 report is reclassified
  accordingly.
- **Component discovery:** the base component map in `docs/ui-components.md` is
  the index to read before UI work; planned entries are not available until
  built.

## Implemented in this pass (2026-11-24)

- **B-204** — compressed PUT now requires the source text and uses
  `SetCompressedTextIfUnchanged`; stale writes are no-ops. The browser worker
  sends the source text. Tests: route stale-write case + compressor payload.
- **B-206** — image start/regenerate responses re-read the inserted row so
  `position` is the allocated value.
- **B-207** — history origin filter now lists `greeting`; `/continue` origin
  persistence remains a separate decision.
- **B-208** — `SourceActionWriter` is `instruction` for regex scope.
- **B-209** — guided provider failures return `code: upstream`.
- **B-210** — character source label/key shared via `api/naming`.
- **B-211** — cleared image focus saves canonical `free`.
- **B-203** — guided fit text renders the server `output_cap` (including the
  provider-owned case) instead of 4,096/1,024.

Not implemented: party-specialized inheritance (`CO-16`), compression preview
ownership (`CO-07`/`CO-08`), and the larger Plan 1/2/4 work.

## UI adoption observations (2026-11-24)

While migrating U2/U3:

- **Modal duplication is gone:** the only `role="dialog"` shells left are
  `ui-dialog` and the intentional `prompt-dialog`; the five audit holdouts plus
  `connection-guide` now use `ui-dialog`. `defaults-picker`, `image-inspector`,
  `party-trigger-modal`, `payload-preview`, `command-help`, and
  `connection-guide` no longer own overlay/focus/close chrome.
- **Tab duplication is gone:** `role="tablist"` now exists only in `ui-tabs`.
  Settings header/workspace and the payload viewer use it; `scrollable` covers
  the narrow-header case.
- **Chat splitters now use `ui-splitter`;** the local rail/prompt drag code,
  `userSelect` freeze, and duplicate key handling were removed. The component
  gained controlled `value` sync so profile/other-window layout updates still
  apply.
- **Native selects:** 63 occurrences remain after this pass (down from 66);
  most are small immutable enums (protocol, endpoint mode, auth scheme,
  tokenizer, trigger mode, history filters, system/user role). Data-driven
  pickers migrated: model, guided card/scenario/greeting/wizard connections,
  party settings, party triggers, character import. The remaining long/data
  selects are candidates only if they become searchable/refreshable.
- **Connection option builders:** production has converged on
  `connectionOptions`; `connectionSelectOptions` now has no production caller
  (tests only). Remove it when the native-select exception is formally closed.
- **Label wrappers:** `ui-field` is adopted at login and the model field; many
  older form rows still use local `<label><span>…</span>` wrappers. These are
  the next low-risk adoption target, not a new component.
- **Utility duplication remains:** 73 files still contain local `.spacer`/
  `.error`/`.muted`-style rules. This pass removed modal/splitter/tab copies but
  did not attempt the full utility sweep.
- **Picker scope:** resolved 2026-11-25 — one `ui-picker` (`multiple` +
  `create`) replaced `ui-select`/`ui-multiselect` and their row element across
  all 27 consumers; see [plans/ui-picker.md](plans/ui-picker.md).


## What holds up (do not rewrite)

The foundation is not the problem; the drift is at the edges.

- One prompt transform (`chat/prompt.Messages`), one budget planner
  (`scroll.PlanBudget`/`LoreBudgetFor`), one sparse-merge engine
  (`chatsettings`/`sparse`), one settings-layer resolver, one connection
  resolver, one request-body builder, one job runner table, one notify bus, one
  command bus, one `errorMessage`, one `pick-panel`/`ui-picker`/`library-shell`
  family, and one overrides controller for the adopted screens.
- The guided server contracts (scope templates, schema validation, one artifact
  per request) are sound; the issue is the client-side repetition, not the
  model.
- Build/vet/lint/tests/docs are green, and the existing audits' fixes (stream
  faults, cache identity gates, image anchoring, atomic commit, config
  validation) are present in the code.

## Recommended order (planning only)

1. **Guided cleanup (R-201, B-203):** one step controller, server-owned fit
   text, then delete the three duplicated brief/review shells. Low risk,
   user-visible correctness.
2. **Config seeds with behavior risk (CO-05, CO-16, CO-17, B-204):** fallback
   prompt text, party-specialized inheritance, compression keep normalization,
   and the compression write guard. Each needs an inheritance/absence test.
3. **Entity Imagine (B-201, B-202, D-202):** ~~carry the admission generation
   and return a job; remove the synchronous wait.~~ **Done 2026-11-25.**
4. **`/defaults` ownership (B-205, D-206, CO-19):** choose app file vs profile
   snapshot, delete the dead handler/cache, add a `MountGlobal` test.
5. **UI conformance sweep (R-202..R-205, R-209, D-207):** modals → `ui-dialog`,
   tabs → `ui-tabs`, splitters → `ui-splitter`, then shared utilities/tokens
   family by family.
6. **Shared-state cleanup (R-206..R-208, R-215, R-216):** context patch,
   formatters, `lastChatConnection`, `/defaults` cache, and panel-local
   `SessionInfo` copies.
7. **Server seam cleanup (CO-01/CO-03/CO-12/CO-26/CO-27/CO-28, R-212/R-213):**
   small, test-backed consolidations; do them after the behavior fixes.
8. **Dead config (CO-08/CO-22..CO-25, dead helpers):** mechanical deletion
   once the owners are settled.

## Work records

- **D-146** UI foundation conformance sweep (R-202..R-205, R-209, D-207).
- **D-147** guided step consolidation + server-owned fit labels (R-201, B-203).
- **D-148** shipped-default single source and seed backfill (D-201, CO-05;
  feeds D-138/D-143).
- **D-149** WebUI derived-state/helper consolidation (R-206..R-208, R-215,
  R-216, CO-14/CO-15/CO-18/CO-19).
- **D-150** entity Imagine execution model (B-201, B-202, D-202) — implemented
  2026-11-25 ([plan](plans/entity-imagine-async.md)).
- **D-151** `/defaults` route ownership and profile snapshot delivery (B-205,
  D-206, CO-19).
- **D-152** browser compression stale-write guard (B-204) — implemented
  2026-11-24 (see above).
- **D-153** server shared-seam cleanup (CO-01/CO-03/CO-12/CO-26/CO-27/CO-28,
  R-211..R-214; folds into D-145 where it is config).
- **D-154** documentation restructure (the fourth enabling plan).
- The findings are reorganized into
  [scoped-configuration.md](plans/scoped-configuration.md),
  [ui-system.md](plans/ui-system.md),
  [correctness-hardening.md](plans/correctness-hardening.md), and
  [documentation-refactor.md](plans/documentation-refactor.md).

## Verification notes for the future fixes

- Every consolidation gets an **inheritance** test (the owner value reaches
  the request/UI) and an **absence** test (an unset owner value stays unset; no
  invented default), as D-145 requires.
- Guided changes need one test that renders the fit text from a non-4096
  `output_cap` and one with `output_cap: 0`.
- The `/defaults` fix needs a routing test through `MountGlobal`, not `Mount`.
- The entity Imagine fix test changes the connection between submit and run and
  asserts the admitted generation is used (`TestEntityImageUsesAdmittedGeneration`).
- The compression fix needs an edit-during-compression test that asserts the
  stale PUT is refused.
