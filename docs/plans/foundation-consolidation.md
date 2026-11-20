# Foundation Consolidation Plan (Phases 18–21)

> **Status:** historical. All phases landed; sequencing was superseded by
> [priority-audit.md](priority-audit.md) and then
> [roadmap.md](roadmap.md). The active sequencing plan is
> [foundation-hardening.md](foundation-hardening.md). Absorb into `docs/history.md`
> stage by stage and delete this file once its remaining references are gone.
> IDs `C-*` are plan-local; promote durable deferrals to `docs/deferred.md` with
> the next free `D-###`.

## Intent

The stack is feature-complete for the current milestone and the layers are
sound (`storage` is the only SQL owner, `scroll` is read-only, contributors are
an ordered list, errors map through `apperr`). What has drifted is **shape**:
the same small mechanisms are implemented several times, the HTTP layer knows
about cache invalidation, and the two largest managers concentrate several
responsibilities in single files (`scroll/manager.go`, `chat/jobs.go`,
`chat/drafts.go`).

This plan consolidates the foundation instead of adding features:

1. **Generalization** — one implementation of naming/import modes, text
   matching, error codes, and provider dispatch.
2. **Core development** — one prompt-assembly pipeline for scene, party, and
   universe-reaction calls, with the injected tail counted against the window.
3. **Compartmentalization** — split oversized managers by responsibility, move
   invalidation out of route handlers into a change bus, and keep the public
   boundaries (`chat.Scroll`, `api.Client`, `storage.Manager`) unchanged.
4. **Reused modules (UI)** — a shared library shell and a split connections
   screen.

**Non-goals:** no schema changes, no new endpoints, no new provider features,
no stub implementations (compressor/tts/native image), no visual redesign. Every
phase is behavior-preserving; existing tests must stay green without edits
except where a golden test is intentionally extended.

## Baseline (measured, 2026-11-15)

| Area | Evidence | Consequence |
|---|---|---|
| `src/chat` | 40 Go files (~11k lines incl. tests), one `*Manager` | Cohesive but hard to navigate; jobs/drafts/party mix scheduling, persistence, and prompt text |
| `src/scroll` | `manager.go` 1,087 lines | Lifecycle, allocation, rebuild, and lore handling in one file |
| `src/httpapi` | 7,533 lines / 42 files, 112 handlers | Consistent handlers, but 17 `Chats.InvalidateAll()` calls in 7 route files |
| Library managers | 5 near-identical `uniqueName` loops (universe, character, promptbook, lorebook, universe-route) and 3 `mode=skip/overwrite/copy` switches | Copying shares is duplicated across managers and the import route |
| Layered settings | `image_settings`, `history_settings`, `party` each carry their own `default → apply → effective` wrapper on top of `chatsettings.MergeJSON` | A fourth settings domain copies the pattern again |
| Text matching | `lorebooks` owns keyword/fuzzy/BM25 scorers inline (`lorebooks.go` ~700 lines) | D-031 (retrieval) cannot reuse the scorer |
| Provider dispatch | `Client.Stream/ListModels/CheckHealth` switch on protocol; `chat/image.go` hard-codes `NativeStub` and `OpenAIImages` | A new protocol/provider is a branch edit, not a registration |
| Prompt assembly | `messagesFromPayload` applies macros/regex/role merge for scene + universe; `partyMessages` hand-builds messages | Party prompts bypass macro/regex/role rules |
| Errors | `errorBody` carries only `Error`; 4 sentinels | UI cannot branch on failure class (D-037 wants this) |
| UI libraries | `settings-promptbook` 267 / `settings-characters` 355 / `settings-universes` 436 lines, identical sidebar shell | Three copies of search/filter/count/list |

## Principles

1. **Two call sites before a shared module.** No abstraction without a second
   consumer (this is why `storage` is untouched: its repos already split by
   domain).
2. **Golden test first.** Pin the current payload/messages/import result, then
   refactor. Prompt order and wire bodies are load-bearing.
3. **No boundary churn.** `chat.Scroll`, `api.Client`, `storage.Manager`,
   contributors, and route shapes stay as they are unless a phase says so.
4. **Green after every stage.** `scripts/check.ps1` (or `check.sh`) plus
   `scripts/docs.ps1` at each stage boundary; each stage is independently
   shippable.

## Phase 18 — Shared primitives (low risk)

**Goal:** delete the copy-paste mechanisms that every new feature currently
re-implements.

### C-01 Naming + import modes
New `server/src/library/` (name pending; must not import manager packages):

```go
type Mode string // "skip" | "overwrite" | "copy"
func ParseMode(raw string) (Mode, error)
func (m Mode) Action() string            // added | overwritten | renamed | skipped
func Unique(base string, exists func(string) bool) string // "Name (2)", "Name (3)"...
func Resolve(exists bool, mode Mode) (name string, skip bool, err error)
```

Replace `universe.uniqueName`, `character.uniqueName`,
`handlers.uniquePromptbookName`, `handlers.uniqueLorebookName`,
`handlers.uniqueUniverseName`, `actionFor`, and the per-kind `mode` switches in
`httpapi/share_routes.go`, `universe.Import`, `character.ImportSheet`, and
bundle import. Tests: table test for suffix/exhaustion and mode semantics;
existing import tests must pass unchanged.

**Interaction with identity prefixes** (`docs/plans/identity-and-sharing.md`):
once that lands, universes and characters do not use `Unique`'s `(n)` suffix.
Their copy candidate comes from the `identity` allocator (`7L7_` → `7L70_` …),
an exhausted set is a conflict error, and an identical re-import short-circuits
to `duplicate` before allocation. Keep `Resolve` generic by taking the copy
candidate as a parameter, so the numeric suffix remains only for promptbooks
and lorebooks.

### C-02 Error codes
- Add `apperr.Code(err) string` returning stable machine codes
  (`validation`, `not_found`, `in_use`, `busy`, `queue_full`, `job_not_found`,
  `not_configured`, `conflict`, `internal`, `timeout`).
- Add `apperr.ErrNotConfigured` for precondition failures that the UI should
  route to `connection-guide` (D-037): missing connection, unresolvable secret,
  missing image target.
- `errorBody` becomes `{error, code}`; `writeError` fills `code`; SSE `error`
  events carry the same code. Unknown errors keep `internal`.
- Tests: sentinel→code table, route error body assertions, one SSE error event.

### C-03 `textmatch`
Extract keyword/fuzzy/BM25 scoring out of `lorebooks`:

```go
type Score struct{ K, B float64; TopK int }
func Keywords(text string, keywords []string, fuzzy bool) bool
func BM25(text string, keywords []string, s Score) bool
```

`lorebooks` keeps `ScoreMatch` (spec shape), `Normalize`, policy, and
`Evaluate`; it calls `textmatch`. `keywordMatch` in `chat/party_turns.go`
becomes a `textmatch` call. Tests move with the code; generator/BM25 tests are
new fixtures. Unblocks D-031.

**Done when:** five name loops and three mode switches are gone, every error
response has a code, and `lorebooks` no longer contains a scorer.

## Phase 19 — Extension registries (low risk, unblocks stubs)

**Goal:** make "add a provider" a new file plus a registration.

### C-04 `api` protocol registry
```go
// api/protocol.go
type protocol interface {
    Stream(ctx, rc, secret, msgs, opts, onDelta) (string, error)
    ListModels(ctx, rc, secret) ([]Model, error)
    Health(ctx, rc, secret) HealthResult
    Body(rc, msgs, opts) map[string]any
    Path(rc) string
}
func registerProtocol(name string, p protocol)
```
`Client` looks up `rc.Protocol`; unknown protocol returns the existing
validation error. OpenAI and KoboldCpp move behind the interface with no wire
change; golden tests pin both request bodies and both stream parsers.

### C-05 Image driver registry
`image.Register(name, driver)` with today's `OpenAIImages` and `NativeStub`
registered explicitly; `chat/image.go` selects by connection type/capability
(and an optional explicit provider name in `params.image`), preserving current
behavior. Native multimodal (D-004) then lands as a driver, not a branch.

### C-06 Extension seams for the remaining stubs
Declare interfaces only, no implementations:
- `compressor.Provider` (D-003/D-032 server fallback),
- `tts.Provider` (D-005),
- `quickreplies.Store` (D-006).

Document each in `docs/temporary-code.md` with its removal condition. This
keeps future work additive and keeps the job scheduler free of new branches.

**Done when:** adding a protocol or image driver touches one new file and one
registration; `Client` and `chat/image.go` contain no protocol/provider
conditionals beyond lookup.

## Phase 20 — Prompt pipeline unification (core)

**Goal:** one transform pipeline, three builders, one budget.

### C-07 Block→message transform
`chat/prompt` (or `chat/promptkit`):

```go
type Rules struct {
    User  string            // {{user}}
    Party string            // {{party}} (empty when not applicable)
    Names map[int64]string  // speaker tags
    Regex *regex.Engine
}
func Messages(blocks []scroll.Block, r Rules) ([]api.Message, error)
```

Move `messagesFromPayload` here; it becomes the **only** place that expands
macros, applies inbound regex, tags speakers, and merges same-role runs.
`partyMessages`/`partyMessagesForMember` build synthetic blocks and call the
same function instead of assembling `api.Message` directly. Golden tests pin
the message arrays for scene, single-party, grouped-party, and universe
reaction.

### C-08 Three builders, one shape
```go
type Request struct { Kind Kind; Blocks []scroll.Block; Rules Rules }
func (m *Manager) Build(ctx, chatID int64, req Request) ([]api.Message, error)
```
- **scene** (today `buildMessagesForGeneration` / `universeBlocks` user kind),
- **party** single/grouped (history + cast + pre/post),
- **universe reaction** (specialized or prefix+tail).

Each builder owns *which* blocks exist; the shared layer owns *how* blocks
become messages. Remove the repeated
`macros.ExpandUser(macros.ExpandParty(...))` call sites and the duplicated
prefix/turns/post splitting.

### C-09 Tail budgeting (D-042) and final-role setting (D-039)
- Count the synthetic tail (character info, drafts, pacing, post) plus the
  prefix against `max_window` before sending; trim the oldest non-prefix blocks
  first and record `tail_tokens` on the payload and the debug view.
- Add the deferred `final_message_role` (`user|system`) as a parameter of the
  builder, not a scattered conditional.
- Tests: budget over/under cases; role setting default unchanged.

**Done when:** exactly one function converts blocks to messages, party prompts
honor macros/inbound regex/speaker rules, and the tail is budgeted.

## Phase 21 — Compartmentalization and decoupling (medium risk)

**Goal:** thin handlers, split managers, no cycle surprises.

### C-10 Change bus
New `server/src/notify`:

```go
type Change struct { Kind Kind; ChatID int64; Ref string; Action string }
type Bus struct{ /* subscribers */ }
func (b *Bus) Publish(Change)
func (b *Bus) Subscribe(fn func(Change)) (cancel func())
```

- Wire in `space.open`; scroll subscribes and maps changes to
  `scroll.Change`/`NotifyAll`, so managers publish *after* a successful write
  (character, promptbook, universe, lorebook, user profile, party).
- Delete the 17 handler-level `Chats.InvalidateAll()` calls and
  `NotifyLorebook` from route code; publish from the manager that changed the
  data (that is where scope is known: chat vs universe vs user).
- Keep `chat.Manager.InvalidateAll` only as a short-lived shim if a manager
  cannot be wired in one step; remove it before the phase closes.
- Tests: manager-level assertions (character update → engines dirty; chat
  lorebook edit → append, not rebuild) instead of route-level assertions.

### C-11 Split by responsibility (no API change)
- `scroll`: `manager.go` → `engine.go` (lifecycle/notify/snapshot),
  `rebuild.go` (rebuild/append/roll), `allocate.go` (grouping/allocation),
  `lore.go` (lore evaluation/resolution), `refs.go` (promptbook/toggles).
  Target: no file over ~350 lines.
- `chat`: `jobs.go` → scheduling vs. execution; `drafts.go` → group state
  machine vs. persistence mirror; `party.go`/`party_turns.go` →
  `party_roster.go`, `party_engine.go`, `party_prompt.go`.
- Do **not** create subpackages yet. Introduce explicit host interfaces inside
  the package (`jobsHost`, `draftHost`) and keep the `*Manager` facade. Move to
  `chat/jobs` / `chat/drafts` only when a second consumer or test need appears
  (same gate as D-002).
- Tests: file moves only; no behavior edits in this step.

### C-12 `httpapi` handler helper
Add `route[TReq any]` / `handleErr` helpers that decode strictly, call a typed
closure, and write JSON/error consistently. Convert **new or touched**
handlers only — no 112-handler sweep. Document the pattern in
`docs/agent-reference.md`.

### C-13 Reused UI modules
- `library-shell` component (head actions + search + filters + count + list +
  detail slots, `libraryStyles` + `virtual-list` inside) consumed by
  `settings-promptbook`, `settings-characters`, `settings-universes`.
- Split `settings-connections` (1,198 lines) into `connections/section-nav`,
  `connections/api-form`, `connections/connection-form`,
  `connections/secret-form` (D-002). Pure import churn inside one screen.
- Optional, only if a menu change lands: extract `MenuController` (D-028).
  Skip otherwise.

**Done when:** route files contain no invalidation calls, no source file in
`scroll`/`httpapi`/`chat` exceeds ~400 lines without a stated reason, and the
three library screens render through one shell.

## Sequencing

| Phase | Depends on | Risk | Payoff | Est. |
|---|---|---|---|---|
| 18 Shared primitives | — | Low | Removes 4 duplicated mechanisms; unblocks D-031 | S–M |
| 19 Extension registries | — (parallel with 18) | Low | New protocols/drivers become additive; stubs get seams | S |
| 20 Prompt pipeline | 18 (textmatch optional) | Medium | One prompt path; party honors macros/regex; tail budgeted | M–L |
| 21 Compartmentalization | 20 (message code moved), 18 (C-02) | Medium | Thin handlers, navigable managers, shared UI shell | M |

Visible items this plan closes or advances: **D-002** (connections split),
**D-031** (scorer extraction is its prerequisite), **D-037** (error codes),
**D-039** (final role), **D-042** (tail budget), and **D-026/D-028** only if the
menu change lands.

## Verification per stage

- `gofmt`, `go vet ./...`, `go test ./...` from `server/`.
- `scripts/check.ps1` at the stage boundary; `scripts/docs.ps1` after route or
  package changes (regenerated files are never hand-edited).
- Golden tests added **before** the refactor: provider request bodies (C-04),
  message arrays per kind (C-07/C-08), import modes/suffixes (C-01), budget
  trimming (C-09).
- `webui`: `npm test` + `npm run build` for C-13; no DOM-only behavior changes.

## Risk register

| Risk | Mitigation |
|---|---|
| Over-abstraction (a helper with one caller) | Two-call-site rule; delete dead helpers in the same change |
| Prompt-cache regression from reordering blocks | Contributors stay untouched; golden test pins block order; builders only add/remove blocks at documented seams |
| Change bus hiding invalidation bugs | Managers publish after commit; manager-level tests assert engine dirtiness; shim removal is an explicit checklist item |
| Import cycle if `chat` splits | Phase 21 forbids subpackages first; host interfaces are consumer-defined and internal |
| Silent behavior change in provider bodies | Golden body tests for both protocols and both image drivers |

## Starting point (first three commits)

1. `library.Unique` + mode helpers, replacing `universe.uniqueName` and
   `character.uniqueName` (smallest, fully covered by existing import tests).
2. `apperr.Code` + `errorBody{error,code}`, with a sentinel table test.
3. `textmatch` extraction with `lorebooks` calling it, no policy change.
