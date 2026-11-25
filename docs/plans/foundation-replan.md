# Foundation Replan (2026-11-21)

> **Status:** closed 2026-11-22. The foundation sequence (A/B/C/D packets,
> FR-00..FR-26, D-105 storage ownership, and R1-R4 refactors) is complete; the
> open deferrals are tracked in [PLAN.md](PLAN.md) (Unverified / old) and the
> remaining feature plans are indexed in [subsystems/README.md](../subsystems/README.md). This file is the
> execution record and stops being edited.
>
> It superseded the **sequencing** of
> [foundation-hardening.md](foundation-hardening.md) (landed) and the
> inventory sequencing of [roadmap.md](roadmap.md). The durable `D-###` records
> and the `FEAT/QUAL/GEN/CMP` inventory IDs still stand.
>
> **Premise:** the program is not deployed. Breaking changes, dev-schema
> rebuilds, and destructive simplification are allowed. The next phase is
> foundation hardening, not feature growth. Every foundation packet below is
> behavior-preserving unless it says otherwise; user-visible features are an
> explicitly optional track at the end.

## Why another replan

The previous wave closed its own definition of done: docs are reconciled, the
gallery and prompt paths are single-implementation, jobs/pools/SSE work,
schema facts agree, and the 1.0 gate was exercised. What this audit found is a
different class of debt:

- **Lifecycle leaks** in in-memory registries and the login limiter.
- **Identity/override semantics** that the code and docs do not agree on
  (template folders, date-coded names, display-name collisions).
- **One mechanism implemented twice** at the *screen* and *handler-shape*
  layers — exactly where the next deferred feature (per-chat regex/scroll/lore
  overrides, replay, TTS) would fork a third path.
- A handful of **claims that are still stale**, so the next agent would redo
  landed work or trust a rule the code does not enforce.

Numbers and file:line evidence were re-measured from the tree on 2026-11-21.

## Baseline (measured 2026-11-21)

| Metric | Value |
|---|---|
| Go packages under `server/src` | 45 (including `cmd/`) |
| Go source / tests | 209 files / 39,315 lines; 167 files / 25,389 lines |
| WebUI source / tests | 182 files / 40,935 lines; 104 files / 9,479 lines |
| HTTP route registrations (generated) | 167 |
| Typed `route[T]` call sites | 29 |
| Hand-written `errorBody{...}` sites | 124 |
| `writeError(...)` call sites | 112 |
| Largest Go files | `storage/chatlog.go` 907, `auth/auth.go` 612, `api/manager.go` 491, `api/types.go` 475, `httpapi/api_routes.go` 458, `scroll/engine.go` 456 |
| Largest TS files | `universe-editor.ts` 1,275, `settings-connections.ts` 841, `party-manager.ts` 782, `app-shell.ts` 762, `menu/app-menu.ts` 752, `state/compressor.ts` 692, `lorebook-entry-editor.ts` 675 |
| `go build` / `go vet` / `go test ./...` | green |
| `golangci-lint run` | 0 issues |
| `npm test -- --run` | green, 104 files / 550 tests |
| `npm run lint:unused` | clean |
| `scripts/docs -Check` | up to date |
| Coverage | 68.7% total; every floor passes |

**Healthy — do not churn:** dependency direction (`storage` is the only
`database/sql` importer), the ordered `scroll` contributor list, the one
`prompt.Messages` + `prompt.Budget` render path, job scheduling/replay, error
codes, gallery file containment, backup staging, sparse chat settings layering,
the `library.Resolve` import decision, and the shared override/connection/
reactor/profile state modules.

---

## A. Obvious issues (correctness, lifecycle, truth)

Each item was reproduced in the tree. Severity is foundation risk, not user
impact.

### A1. The login-limiter map never forgets (memory growth)
`server/src/httpapi/dispatch.go:135-160` keeps `h.attempts` keyed by
`username|IP`. Expired entries are only replaced on the next failure from the
same key; successful login clears one key. Random usernames therefore grow the
map without bound, and each entry is retained for the process lifetime.

**Fix:** one sweep (ticker or opportunistic on `failLogin`) that drops entries
whose `reset` has passed, plus a cap/test. Keep the 5-attempt/10-minute policy
unchanged.

### A2. Chat-scoped job registries outlive the chat
- `jobLogs` (`chat/job_events.go:36-40`) are never removed; one log per chat for
  the process lifetime.
- `jm.byChat` keeps the newest 50 finished views per chat (`jobs_config.go:114`)
  even after `DeleteSession`.
- `jm.pools` (`chat/pools.go:45`) is keyed by provider identity and never
  deleted; editing connections/models accumulates pools.

`chat.Manager.DeleteSession` (`chat/lifecycle.go:79`) cancels jobs and deletes
the DB/media/scroll engine but never calls a job-registry `Forget(chatID)`.

**Fix:** `JobManager.Forget(chatID)` (delete `byChat`, `logs`, subscriptions,
target locks, and any now-unused pool keys), called from `DeleteSession` and
`Close`; add a test that deleting a chat leaves no registry entry.

### A3. Template identity is a folder name, so a rename re-imports duplicates
`character.syncTemplate` (`character/templates.go:176`) looks rows up by
`source_key` (the folder name). `adoptTemplateKey` (`templates.go:231`) only
adopts legacy **relative-path** keys (`User/user.json`), not a plain folder
rename. The in-tree `User` → `7L7_User` rename (and the universe template
renames) therefore creates a second template row in any existing profile and
leaves the old one orphaned.

**Fix:** when the key is missing, look for a template row whose content
fingerprint matches (or whose `source`+display name matches) under the same
template root and re-key it in place. Cover with a rename fixture test. The
same self-healing rule applies to universe templates if they gain a `source_key`
concept.

### A4. Date codes make display names ambiguous and template override unreachable
- Canonical names are `CODE_Display`; `identity.DisplayName` strips the code for
  prompts and UI. A shipped `7L7_User` and a user-created `User` both render as
  `User`, and pickers list two identical labels.
- "Private universes override templates by name" (`docs/auth.md:22`,
  `universe/manager.go:172`) requires the **canonical** name to match, but
  `Save` stamps a fresh code and rejects prefix-like display names
  (`universe/manager.go:203-213`). A user cannot create an override through the
  app; only a hand-written folder shadows a template.
- Character template lookup has the same canonical-name assumption, mitigated by
  the id-based party references.

**Decision needed (small design packet):** either
(a) key overrides and references by display name and keep the code as a
provenance suffix, or (b) drop the override promise for shipped templates and
document copy-on-write only. Either way, pick one display-name disambiguation
for pickers (`User (7L7)`) or refuse duplicate displays. Encode the choice in
tests before touching the identity package.

### A5. The preview and tokenizer bypass the chat connection gate
`chat/preview.go:79` and `chat/prompt_rules.go:120` call
`apis.ResolveConnection` directly, while the real reply path validates the
connection type and secret through `chat/connections.go:25-67`. The preview
deliberately degrades to a warning instead of failing (useful diagnostics), but
it can render a body for a connection the reply would reject with
`ErrNotConfigured`, and the tokenizer silently picks a tokenizer the reply will
not use.

**Fix:** one exported `chat.ResolveFor(ctx, chatID, use)` used by reply, party,
image, preview, and tokenizer. The preview keeps its degraded display, but the
warning is the same error the reply raises; the tokenizer falls back to rune
counting on that error. Add a parity test.

### A6. Two sparse-patch engines with different guarantees
`chatsettings.Merge`/`MergeJSON` (`chatsettings/chatsettings.go:96-149`) reject
unknown keys and honor `clear` through reflection. `user.Manager.Patch`
(`user/user.go:126-150`) shallow-merges `map[string]any` and deletes any `clear`
key without validation. Both are "sparse patch" contracts, so a typo or a
programmatic patch behaves differently depending on the surface.

**Fix:** one `mergeSparse(stored, patch, clear)` policy (unknown-key handling and
clear semantics) with the profile and chat sites as thin adapters. Keep the
different value shapes; do not force typed reflection onto `user.config`.

### A7. Small truth gaps
- `decodeBody` (`httpapi/httpapi.go:310-317`) tolerates a **missing**
  `Content-Type`; `docs/routing.md:17` says write routes require JSON. Decide:
  require it (tighter CSRF posture for undeployed software) or correct the doc.
- `httpapi/api_routes.go:150-165` (`secretFor`) and
  `chat/connections.go:71-83` (`generationFor`) are two secret-resolution paths
  with different messages for the same failure.
- `lorebookmgr` hardcodes `"universe.name"` and declares its own
  `"lorebook.refs"` (`lorebookmgr/books.go:280`, `target.go:72`) instead of
  importing the `chatsettings` constants that exist to prevent this.
- `chat/settings.go:60` `ParseToggles` and `scroll/refs.go:203` `parseToggles`
  are byte-identical; three stored ref-list readers differ only by whether they
  normalize (`chat/refs.go:12`, `scroll/refs.go:222/245`).

---

## B. Refactors (one mechanism, or a deliberate boundary)

These are ranked by how likely the **next** feature is to copy them.

### B1. The profile-form / chat-override pair is implemented three times
| Domain | Profile form | Chat override form |
|---|---|---|
| Images | `components/settings/settings-images.ts:172` | `components/chat/chat-images-panel.ts:403` |
| History | `components/settings/settings-history.ts:86` | `components/chat/chat-history-panel.ts:198` |
| Compression | `components/settings/settings-compression.ts:255` | `components/chat/context-views.ts:118` |

Both sides already share `SparseOverrides`; the *shell* is duplicated: field
markup, inherited badge, reset button, `applyInfo`/load/save/refresh/toast
sequence, and the same CSS. Per-chat regex/scroll/lore overrides are explicitly
deferred, so the fourth copy is already scheduled by the backlog.

**Target:** one `<override-field>` row and `<override-panel>` shell rendered
from a per-domain field descriptor
(`{key, label, help, control, normalize, fallback}`) and stamped with a **scope**
(`profile → definition → chat`), reusing the existing `settingsLayer[T,P]`
resolution. Profile mode binds to the effective config; definition mode to the
card/scenario layer; chat mode to `SparseOverrides`. No behavior change.

### B2. `chat-history-panel` and `chat-images-panel` are the same screen twice
`chat-history-panel.ts` (≈250 lines) and `chat-images-panel.ts` (≈520 lines)
repeat `.field-head`, `.badge.over`, `.reset`, and the whole
connect/load/apply/save/reset lifecycle. This is B1's concrete case and should
land with it.

### B3. Error text is open-coded 158 times
`err instanceof Error ? err.message : String(err)` appears 158 times in 53
non-test files; the helper is defined privately twice
(`state/auth-gate.ts:8`, `state/model-catalog.ts:103`).

**Target:** one `errorMessage(err)` next to `unwrapError` in `api/client.ts`,
used everywhere. Mechanical, zero behavior change.

### B4. `WindowKind` is maintained in three places, one dead
`router.ts:6` (live union), `router.ts:30` (switch), and
`state/windowing.ts:13` (`ShellWindow`, zero importers). Adding a window means
editing three lists.

**Target:** one `WINDOW_KINDS` const array; derive the union and
`kindOf` from it; delete `ShellWindow`. Keep the child-window element table as
the single mapping to elements.

### B5. Four connection-option builders
`chat-connection.ts:201`, `chat-settings-views.ts:39`,
`chat-images-panel.ts:279`, and `settings-images.ts:127` each build the same
`Name (type)` options with their own `connectionName`/inherit handling, while
capability filtering is already centralized in `state/connections.ts:21-45`.

**Target:** `connectionOptions(connections, need, {includeInherit})` plus one
`<connection-select>`; capability predicates stay the only filter.

### B6. `/defaults` has three independent caches
`state/defaults.ts:33` (the intended one), `state/scroll.ts:292`, and
`state/config.ts:20` each fetch and cache `GET /defaults`; one component calls
the API directly. A deployment override or a settings change can leave the three
views disagreeing.

**Target:** every consumer goes through `loadDefaults(force)`; delete the
private caches. Keep the per-domain normalizers.

### B7. HTTP handler shape: 33 write handlers bypass `route[T]`
29 sites use `route[T]`; ≈33 write handlers hand-roll decode+write+error. The
largest identical cluster is **seven job-start handlers**
(`reply_routes.go:28/61/88/111`, `image_routes.go:59/80`,
`draft_routes.go:89`) that all do pathID → decode → start → stream-or-202.
The auth/admin files repeat three guards ("invites require multiuser",
`ErrUsernameTaken`→409, `ErrLastAdmin`→409) and a profile-space bootstrap.
`state_routes.go` has FOUR handlers that could be `route[T]` today.

**Target:** `jobRoute(start)` for the job cluster, `requireMulti`/
`mapAuthErr`/`ensureSpace` for auth, and finish the simple CRUD conversions
(quickreply, secret, turn compressed, state). Explicitly exempt streaming,
upload, provider-diagnostic, and cookie-writing auth handlers; write the
boundary down so the next feature does not add a fourth style.

### B8. Parsing/toggle/containment helpers duplicated
- `ParseToggles` ×2 (exact).
- Positive-integer path parsers ×4: `pathID` (`httpapi.go:338`),
  `pathMemberIDValue` (`image_routes.go:143`), `pathMemberID`
  (`party_routes.go:13`, allows 0), `parseQueryID` (`secret_routes.go:56`).
- Root-containment ×3: `fsutil.within`, `imageasset.Resolve`,
  `media.path` (same Abs+Rel+`..` check). Export `fsutil.Within` and reuse.
- Transport re-declarations: `turnResource` (`turn_routes.go:34`) is
  `storage.ChatTurn` field-for-field with a manual copy; `chatResource`
  (`chat_routes.go:184`) is `chat.ChatSummary` 7-for-7. Put JSON tags on the
  domain structs (or embed them) instead of copying on every read.
- The API name is stored twice (`API.Name` and `APIConfig.Name`) and
  reconciled on every write (`api/manager.go:96,177`). Drop the config copy and
  migrate in one dev-schema change.
- `character.validateSheetEntry` and `character.validateTrigger` are identical;
  `universe.prepareCharacterCard` re-implements the sheet's entry loop
  (`character/sheet.go:250-281` vs `universe/characters.go:250-279`) while
  correctly using `NormalizeEntry` for prose.

**Target:** one helper each; no new package for one function.

### B9. Owner splits by mixed context (size is a signal, not the rule)
A file is a split candidate when it mixes responsibilities with different
change rates/owners or hides more than one state machine. Line count only
prompts the question. The proposed boundaries:

| Owner | Lines | Contexts / boundary |
|---|---|---|
| `storage/chatlog.go` | 907 | query / mutation / position / compressed+range-delete (CMP-06) |
| `components/library/universe-editor.ts` | 1,275 | `universe-form-views` (instruction/scenario/collapse), `universe-characters-tab`, `state/universe-card-mappers`; element keeps tabs/save |
| `components/settings/settings-connections.ts` | 841 | `state/connection-editing.ts` (persist/test/copy/endpoint); forms already delegated |
| `components/chat/party-manager.ts` | 782 | `party-roster-views`, `party-committed-views`; settings already delegated |
| `components/menu/app-menu.ts` | 752 | `menu-keyboard.ts` (roving/typeahead), `menu-position.ts`; element keeps state/render |
| `components/chat/chat-history.ts` | 632 | pure `chat-history-rows.ts` (`buildRows`, `imageGroups`, `tailTurns`) |
| `components/chat/last-reply.ts` | 598 | pure `last-reply-boxes.ts` (draft/pending/original boxes) |
| `auth/auth.go` | 612 | only when auth is next touched (CMP-07) |

Rule stays: **moves only**, no behavior edits in a split commit.

**Review before committing the compact-menu work in the tree:** `landing-menu`
renders a wide AND a compact `<app-menu>` with the same item tree/selector, so
the hidden instance duplicates `data-menu-id` hooks and handlers; `app-menu`
also keeps a second accordion item renderer. Prefer one instance toggled by a
responsive property/CSS and one item renderer with a compact flag, so the menu
has one ID set and one keyboard path.

### B10. Design-token bypass (visible theming bug)
Only six components outside the design-system layer import `uiStyles`
(104 top-level components); 28 redefine `.hint` locally and 59 files hardcode
11px (123 declarations). Settings → Appearance writes `--ui-font-*`, so those
surfaces ignore the user's type settings. `libraryStyles` already demonstrates
the target (`.row`/`.row-name`/`.badge`).

**Target:** promote `.hint`/`.badge`/`.row`/`.actions`/control text sizes to
`uiStyles`/tokens and delete local copies, one screen family per commit.

### B11. Dead code and duplicate utilities (verified)
- Whole module: `state/generations.ts` (only its own test imports it).
- Duplicate: `state/diagnostics.ts:69 downloadJSON` vs `state/download.ts:2`.
- Dead exports: `ShellWindow`, `refreshDebugMirror`, `cachedDefaults`,
  `disarmAll`, `hasStoredScroll`, `currentScroll`, `countText`,
  `UNIVERSE_KINDS`/`UniverseKind`, `DEFAULT_GENERATION_PANE`,
  `PartySettingsPatch`, `localChangeSource`.
- Stale test name: `state/party-config.test.ts` imports `./party`.
- Duplicate clamps: `layout.clampNumber`, `ui.clampNumber`,
  `history.clampInt`, `scroll.clampInt`, plus inline `Math.min(Math.max(...))`.
- Stale Go doc comments say `defaults.json` (6 files) after the
  `defaults/defines` + `defaults/configs` split.

### B12. UI state/channel boilerplate
Ten state modules re-implement `listeners`/`emit`/`subscribe` (with
inconsistent "fire on subscribe"), and three modules each open their own
`BroadcastChannel` (`sync`, `capture`, `log`). This is working code; extract a
tiny `createSignal<T>()` / `createChannel<T>(name)` **only when a module is
touched**, not as a project. The immediate inconsistency worth fixing is the
immediate-fire behavior, which pop-out windows rely on.

---

## C. Documentation reconciliation

> Measured 2026-11-21. The stale rows below were fixed during the packet and the
> docs cleanup of 2026-11-22; treat this table as the audit record, not a live
> to-do list.

Verified drift to fix in FR-00 (no behavior change):

| Doc | Claim | Reality |
|---|---|---|
| Former docs index | `foundation-hardening.md` is the active plan | Landed; this plan is active |
| `AGENTS.md:78` | "new sequencing lives in `docs/plans/roadmap.md`" | Sequencing lives in the active plan (now `foundation-replan.md`) |
| `AGENTS.md` party paragraph | `chat/party.go` = types/settings/validation | Split into `party_triggers.go` / `party_settings.go` / `party_roster.go` |
| `AGENTS.md:73` | "below 560px the workspace drops the prompt splitter" | The splitter/height rule is 720px; 560px is the composer tools row |
| `readme.md` future list | "Dice Roll System" is future | `/roll` shipped (D-054) |
| `readme.md:377` | state editor is "Chat Settings → State" | The prompt-bar **Notes** overlay / `?window=chat-state` |
| `readme.md:292` | "Party attached to universe" | Party membership is per chat; universe cards supply importable character cards |
| `readme.md:145` | tokenizer supports SentencePiece/Llama3 | Only real BPE for cl100k/o200k; other names fall back to rune counting |
| `docs/plans/entity-images.md:105` | native multimodal "stub still reports not-implemented until rank 36" | Native `NativeChat` landed (D-004 resolved) |
| `docs/plans/entity-images.md:68` | universe gallery on the General tab | The gallery is the **Images** tab |
| `docs/plans/party-generation.md:3,64,161,203` | target design; `min_window`; "Planned" v6 table; D-058/D-059 gaps | Implemented; `context_size` only; table landed (current v8); gaps resolved |
| `docs/plans/debugging-improvements.md:58,77` | party generation "no longer piggybacks"; D-058/59/60 open | It piggybacks on the same identity with specialization off; all three landed |
| `docs/plans/quick-replies.md:17,20` | stub "becomes" a table; `GET/POST` routes | Landed (v5); no `POST /quickreplies` — PUT-by-name + reorder |
| `docs/plans/scrollcache-identity.md:96-135` | `min_history_turns`, `scroll.blocks`, `min_window` settings | Removed by the budget plan; live shape is `defaults/configs/scroll.json` |
| `docs/plans/context-screen.md:71` | "Compression is client-side" | Browser worker plus an optional server worker |
| `docs/plans/macros.md:9` | outbound expansion uses the same resolution | **Response-side regex never sees macros** |
| `docs/plans/foundation-hardening.md:3,154` | status active; Image lab "landing + Global menu" | Landed; entry is Debug-only (Global → Debug) |
| `docs/plans/data-structure.md:3` | Phases 3-4 "remain proposed" | Phase 3 holds; only phase 4's legacy loader is open |
| `docs/plans/roadmap.md:45` | two `cmd/` tools | Three (`covercheck`, `dbtool`, `docsgen`) |
| `docs/routing.md:17,34` | write routes "require `application/json`"; `GET/PUT /user` | Missing header is tolerated; `PATCH /user` exists |
| `docs/versioning.md:82` | tag after the foundation-hardening wave lands | Wave landed; the tag decision is a tree-cleanliness step (FR-26) |
| `server/src/{chat/party_settings,companion/supervisor,compressor/config,defaults/*}.go` | `defaults.json` | `defaults/defines` + `defaults/configs` |

Known-but-deliberately-left: the `foundation-hardening` baseline snapshot
(161 routes / 18 `route[T]`) is the measurement taken when that plan opened;
`roadmap.md` carries the current numbers. Do not re-measure historical plans.

The generated docs are current (`scripts/docs -Check` passes); do not hand-edit
them.

---

## D. Unimplemented or deferred aspects (verified status)

Measured 2026-11-21. Since then D-012 (component directories), D-053 (guided
cards), QUAL-09 (WebUI coverage), the frontend error boundary, and the
`v0.1.0` tag landed, and D-096/D-097 were resolved. The live open set is
[PLAN.md](PLAN.md) (Unverified / old); this table is the snapshot that drove the
replan.

These are the real remaining gaps. "Feature" ones are the optional track.

| ID | Item | Status / blocker |
|---|---|---|
| D-083 | Stored-request replay | Needs a raw-body passthrough in the `api` protocol layer; payload capture is opt-in |
| D-005 | TTS | `server/src/tts/tts.go` placeholder + seam; transport undecided |
| D-031 | Retrieval / volatile history + websearch | `textmatch` + vector fields exist; embeddings, vector search, RRF missing |
| D-038 | Chat sharing bundles | Branching exists; bundle kind is reserved |
| D-053 | Guided card generation | landed 2026-11-21: brief + shipped design/schema -> validated draft in the editor |
| D-056 | Character expressions | Tagged gallery exists; parser/instruction missing |
| D-096 | Regex over past turns + tracking extraction | Needs turn-range choice, compression invalidation, Scroll notify |
| D-097 | Universe-card regex rules | Needs per-card scope, ordering, storage/import round-trip, editor |
| D-088 | Universe Images tab bulk/edit | Single upload + Imagine only |
| D-087 | Windows companion installer | Binary setup exists; bundling Python/wheels is a distribution decision |
| D-012 | Physical component directories | Deferred until ownership settles (B9) |
| QUAL-09 | WebUI coverage report + floor | Landed 2026-11-21 (FR-25): v8 report + thresholds |
| — | Frontend error boundary | Landed 2026-11-21 (FR-24, D-098) |
| — | `v0.1.0` tag | No tags exist; FR-26 once the tree is clean |

---

## Owner notes (2026-11-21)

The owner's steering comments are recorded against each finding, with a
proposal and the open questions for the deep dive. These notes are **input to**
the packets below, not implemented behavior. "Recommendation" means a proposed
direction to settle in the packet, not a decision already made.

| Note | Finding | Packet | State |
|---|---|---|---|
| N-01 | A1 login limiter / session attestation | FR-03, FR-03B | limiter + rotating tokens + step-up landed (D-100) |
| N-02 | A2 chat-scoped registries / close-delete | FR-04 | landed |
| N-03 | A3 template identity + duplicate names | FR-06A, FR-06B, FR-06C | closed |
| N-04 | A4 labels, references, creation dates | FR-08A, FR-08B, FR-08C | landed |
| N-05 | A5 preview/tokenizer connection gate | FR-05 | landed |
| N-06 | A6 two sparse-patch engines | FR-07 | landed |
| N-07 | B1/B2 override forms and scopes | FR-11A, FR-11B | landed: shell + history, images (both scopes), chat compression |
| N-08 | B7 job-start handlers | FR-14 | landed: `startJob`/`finishJob` + five simple CRUD conversions |
| N-09 | B3 error text | FR-10 | landed |
| N-10 | B4/B5/B6/B10/B12 UI consolidation | FR-12, 13, 16, 17 | landed: option builder, `/defaults` cache, window kinds/clamps/immediate-fire, design tokens |
| N-11 | B9 split by mixed context | FR-18..23 | FR-18/19/20/21 landed; FR-22/23 landed |
| N-12 | B9 compact menu review | FR-21 | closed: one menu instance + shared item fields |
| N-13 | general reuse instruction | AGENTS rule + plan rule 0 | recorded |

### Decisions recorded (2026-11-21)

- **D1 (N-04):** the canonical name (`CODE[slot]_Display`) is the unique
  identifier; the display name is only a label. No opaque UUID for now.
- **D2 (N-03):** universe folder == canonical name. Character/prompt entities
  keep a stable folder/key; within it the card file defaults to the entity name
  for shareability, with the generic `universe.json` / `character.json` as the
  fallback. All entity types follow the same method.
- **D3 (N-03):** a template content change with the same source updates the
  existing row; versioning governs *imports*, and normal save writes the
  original file unless copied.
- **D4 (N-03):** a copy advances the date code and appends ` COPY`; further
  copies become ` COPY 2`, ` COPY 3`.
- **D5 (N-04):** existing promptbook entries get today's code on migration
  (old name becomes the display label); refs migrate to canonical names.
- **D6 (N-04):** lorebook books are deferred until the promptbook model lands.
- **D7 (N-01):** attestation is split from the limiter fix.
- **D8 (N-03):** a rename migrates references atomically (folder/name plus
  chat `universe.name`, `universe_override`, config name lists, and character
  `source` strings).
- **D9 (N-03):** inside a stable folder the default card JSON is named after the
  canonical entity name (e.g. `7L7_User.json`), with `character.json` /
  `universe.json` as the generic fallback.
- **D10 (N-03):** the duplicate slot stays `0-9@A-Z` (fourth character).

**Rename consequence (D8):** because the canonical name is the identifier, an
in-place rename changes the identifier. The rename therefore migrates
references (`universe.name` in chat settings, `universe_override`,
`user.config` name lists, character `source` strings, promptbook refs) as part
of the operation; the UI says the entity was renamed, not recreated. Cross-DB
writes are validated first and then applied; compensation is best-effort.

### N-01 — Login limiter and session attestation (A1)

**Owner comment:** "Add a timestamp and fingerprint system (login generated
browser user agent, IP, and various gatherable data into a verifiable handshake
encrypted token). Sessions can restart based on verification of login and
re-verifying the encrypted handshake using a refresh token and rolling auth
token."
**Owner follow-up:** "yes, this should be split since it is a larger workload."

**Recorded:** split confirmed — FR-03 (bounded limiter, immediate) and FR-03B
(attestation design, later). The two are never coupled in one commit.

**Recommendation (proposal):**
- Keep two packets: **FR-03** bounds the existing limiter map now (no design
  dependency); **FR-03B** designs attestation later.
- Prefer a **device token** (random, `HttpOnly`, `Secure`, `SameSite=Lax`,
  long-lived) over raw UA/IP binding. Bind the refresh token to that device id
  and use UA class + IP/subnet only as a **risk signal**, not a hard gate — IP
  changes on mobile/VPN/Tailscale would otherwise force re-login.
- Standard rotating-session design: short-lived access token, rotating refresh
  token with **reuse detection** (revoke the token family on reuse), store only
  hashes. The "encrypted handshake" can be an authenticated envelope
  (`user id + device id + issued-at + version`, AES-GCM or HMAC with a
  server-side key, like `secrets`).
- Session restart = a valid refresh token mints a new access token; an
  attestation mismatch triggers **step-up** (password) or read-only, not silent
  logout.
- Keep the existing per-username+IP login limiter as the abuse gate; it is
  orthogonal to session attestation.

**Open questions:** which "gatherable data" is acceptable under the
local-first/no-telemetry stance; whether attestation is mandatory or opt-in;
how multiple devices per account map to token families; what a failed handshake
does on a local-only install; whether refresh tokens survive a password change
(they should be revoked).

**Packet:** FR-03 (bounded limiter, now), FR-03B (attestation design, later).

### N-02 — Chat-scoped registries and close/delete lifecycle (A2)

**Owner comment:** "Agreed, this needs to be standardized alongside the code.
Closing sessions/deleting sessions should handle this in its structure. All
aspects mentioned need to be addressed."

**Recommendation:** one `Manager.releaseChat(ctx, chatID, mode)` owns the
per-chat lifecycle; `CloseSession` and `DeleteSession` call it with different
modes instead of duplicating cleanup. It should own:
- draft state + auto-commit timers (`clearDraftState`)
- job manager: cancel/await, `byChat`, replay logs, subscribers, target locks,
  request dedupe, and provider-pool refcounts
- Scroll engine `Forget`
- generated-media folder (delete mode only) and image rows (delete mode only)
- per-chat caches (image list/status, capture keys if any)
- `chat.last_activity`/on-close staleness behavior

Close keeps the DB/assets; delete removes them. Add an invariant test: after
delete, no manager map references the chat id; after close, no transient job or
draft survives.

**Open questions:** whether a closed chat should keep the newest finished job
views for the resume experience (recommend: no, jobs are per-session), and
whether pool entries are GC'd when their provider identity disappears
(recommend: refcount by active jobs + a prune pass).

**Packet:** FR-04.

### N-03 — Template identity and duplicate names (A3) — closed 2026-11-21

**Status:** closed by FR-06A (content-first adoption), FR-06B (folder/name
invariant, copy, rename + reference migration), and FR-06C (canonical card-file
discovery). The decisions and remaining follow-ups are below.

**Owner comment:** "There should have been code to handle imports duplicate
names unless later updates removed it. A system where duplicate names that don't
match content-wise makes the prefix 4 digits instead of 3 digits. Only exception
is versioning where content user is the same and version number is higher which
replaces the original."

**Findings to confirm in the deep dive:**
- Content-aware collision handling **does exist on the import path**:
  `library.Resolve` (`server/src/library/library.go:69`) returns
  `duplicate` for identical content, `updated` for the same creator + strictly
  higher version, otherwise skip/overwrite/copy; `identity.Allocate`
  (`identity/identity.go:96`) already appends a **fourth character slot**
  (`0-9@A-Z`) when the plain 3-char code + display is taken (e.g. `7L70_Mira`).
  So the proposed 4-character prefix effectively exists; whether entries should
  be numeric-only is an open formatting choice.
- What is **missing**: template sync keys rows by folder name
  (`character/templates.go:176`), so a folder rename re-imports a duplicate
  instead of ignoring the already-imported content.
- Creation (`universe.Manager.Save`, `character.Manager.Create`) does **not**
  allocate a slot; a same-day duplicate returns a conflict, while a
  different-day duplicate silently creates a second row with the same label.

**Owner follow-up (folder/rename/copy rules):**
- **Folder name must always match the universe name.** The universe folder is
  the canonical name; saving a new name creates a new folder, and rename changes
  the folder (with a conflict check) instead of leaving the old folder behind.
  "Saving obviously should be created as a NEW folder unless replacing."
- **New files are imported using the increment; exact files are ignored** (they
  are already imported). This is the key fix: template sync must recognize
  identical content even when the source key/name changed, and skip it.
- **Copy advances the date and appends ` COPY`** to the display name so the user
  can rename it or it stays naturally unique. The copy is a new canonical name
  (today's code + `Display COPY`), not a silent slot.
- **Save/rename always checks conflicts** (target canonical name/folder).

**Revised recommendation:** make canonical name ↔ folder a strict invariant for
universes, and make template sync content-first:
1. identical content under any template source → ignore/duplicate (never
   re-import);
2. same source/display (including a renamed folder) → update in place; template
   files are authoritative, and versioning governs shared imports, not the
   shipped files;
3. genuinely new content → allocate (increment) per the normal import rules;
4. interactive create/rename → conflict with an explicit "copy as new" action;
   copy → new date code + ` COPY`.

For characters, the same rules apply to the card `name`; the decision (D2) is
that the **folder/key stays stable** and the card file defaults to the entity
name inside it for shareability, with `character.json` as the generic fallback.
Promptbook follows the same naming convention without a folder.

**Decisions recorded:** D2 (folder/key + file naming), D3 (same-source content
changes update in place; versioning governs imports), D4 (`COPY`, `COPY 2`),
D9 (canonical card file), D10 (`0-9@A-Z`).
**Follow-ups:** universe character cards keep `characters/<key>.json` because
the key is the stable `(source, source_key)` identity; the UI copy/rename
surfaces landed with FR-06B.

**Packet:** FR-06A/FR-06B.

### N-04 — Labels, stable references, and creation dates (A4)

**Owner comment:** "'User' should only be used as labels for the end-user;
reference would be by the unique identifier. This needs to be fixed if the
system is using the stripped name as references. Saving new user / universe
creation should automatically append the datecode to the name and error warn the
user if they made the same one (same name created on the same day). The UI
should also include creation date probably now that I think about it from the
hash code."

**Owner follow-up:** "promptbook.refs should include the same import and date
prefix name system now that I think about it including metadata of creator and
version. It would be nice to be able to easily import and export them which is
currently neglected."

**Current reality (verified):**
- Creation already appends the date code (`universe.Manager.Save`,
  `character.Manager.Create`).
- Same-day same-name creation conflicts (canonical name already exists);
  different-day same-name creation succeeds and produces the same UI label.
- References are partly names: `chatsettings.Universe = "universe.name"` in
  `universe_settings`; `promptbook.refs`, `lorebook.refs`, and
  `user.config.characters` are name lists; party membership uses numeric ids;
  lorebook books are name-keyed.
- Prompts correctly use `identity.DisplayName`; references use the canonical
  name, not the stripped label.
- Promptbook rows have only `name`/`note`/`text`/`position`; no creator,
  version, source, or import/export.

**Revised recommendation:**
- **Identifier = canonical name.** Treat `CODE[slot]_Display` as the unique
  identifier and `Display` strictly as the label. That is likely enough to
  satisfy "reference by the unique identifier" without adding an opaque
  UUID/ULID; confirm before designing a migration. Audit every ref writer so no
  code stores `identity.DisplayName` as a reference.
- **FR-08A — identity rules + creation UX:** same-day duplicate conflict with
  the display name/date, `identity.CreatedAt` decoding, and "created
  YYYY-MM-DD" in library rows/editors/pickers.
- **FR-08B — promptbook identity and sharing:** apply the same canonical-name
  system to promptbook entries, add `created_by`/`version`/`source` metadata
  (profile schema migration), migrate existing names and `promptbook.refs`,
  reuse `identity.Allocate`/`library.Resolve` for imports, show display names +
  creation dates, and add JSON export/import (then decide whether bundles carry
  promptbooks). This is the item that makes promptbook sharing real.
- **FR-08C (decision) — lorebook books:** likely the same identity/metadata
  model; decide whether to fold it into FR-08B or defer. Chat/universe lorebook
  entries stay keyed by their owning entity.

**Decisions recorded:** D1 (canonical name is the identifier), D5 (prepend
today's code to existing promptbook entries, migrate refs), D6 (lorebook books
deferred). **FR-08A and FR-08B landed**; FR-08C remains a decision. The
promptbook metadata shape reuses `created_by`/`version` like characters, and
imports use `identity.Allocate`/`library.Resolve` instead of a new mechanism.

**Open questions:** exact promptbook export shape (standalone JSON first, bundle
kind later), and whether legacy plain-name promptbook refs stay readable
indefinitely or fail with a clear migration message. The rename/reference
migration consequence (above) must be settled with FR-06B.

**Packet:** FR-08A/FR-08B (FR-08C deferred decision).

### N-05 — Preview/tokenizer connection gate (A5)

**Owner comment:** "New system, I haven't even looked at it but should be
fixed."

**Recommendation:** one `chat.ResolveFor(ctx, chatID, use)` around the existing
`validateConnection` → `ResolveConnection` → `generationFor` chain
(`chat/connections.go:25-67`). The preview keeps its degraded display but the
warning is the same `ErrNotConfigured`/resolution error the reply raises; the
tokenizer uses the validated resolver and falls back to rune counting on error.
Add a parity test (preview warning == reply error for the same chat).

**Packet:** FR-05.

### N-06 — Two sparse-patch engines (A6)

**Owner comment:** "Not sure what you mean but any issues should be fixed. The
patch system I didn't go much into since it's not deployed yet but should be
fixed."

**Plain-language explanation:** the chat layer merges a typed sparse patch
(`chatsettings.Merge`: reflection over JSON tags, unknown keys rejected, `clear`
supported). The profile layer merges an untyped map (`user.Manager.Patch`:
shallow key overwrite, any `clear` key silently deleted, no validation). They
promise the same "two screens cannot clobber each other" behavior but enforce
different rules, so a typo or a bad clear key is handled differently depending
on the surface.

**Recommendation:** one `mergeSparse(stored, patch, clear)` policy used by both:
reject unknown keys in typed patches, tolerate unknown domains in
`user.config` (it is an escape hatch), validate `clear` names against the known
keys, and keep the "shallow top-level domain merge" rule. Tests for
clear/unknown/partial patches on both paths.

**Packet:** FR-07.

### N-07 — Override forms and scope layering (B1/B2)

**Owner comment:** "Agreed, this should be fully cleaned up. There should never
be duplicates unless they exist in different scopes (different order of
overrides at global user level, definition level of universe/character/
lorebook/prompts, and finally individual chat level)."

**Recommendation:** one `<override-field>` + `<override-panel>` shell driven by
a per-domain field descriptor, parameterized by **scope**, not by screen:
`profile → definition (universe card / scenario / character / lorebook /
prompt) → chat`. The existing `settingsLayer[T,P]` and `SparseOverrides` are the
model; do not create a fourth copy for per-chat regex/scroll/lore overrides.
The panel should show inherited value, effective value, which layer supplied it,
and a per-field reset. Image/history/compression are the first three domains;
regex/scroll/lore reuse the shell when they gain chat overrides.

**Open questions:** which domains actually need a definition-level layer
(today images get a scenario layer and party gets connection/chat layers), and
whether the definition layer belongs to the card or to the profile override
table.

**Packet:** FR-11 (scope-aware).

### N-08 — Job-start handlers (B7)

**Owner comment:** "I thought this was already unified, definitely needs to be
if they are not."

**Clarification:** the **client** path is unified (`state/reply-runtime` +
`api/client.startJob`/`api/sse`); the **server** handlers are not — seven
handlers repeat pathID → decode → start → stream-or-202. The typed `route[T]`
helper covers 29 sites; the job cluster predates it.

**Recommendation:** `jobRoute(start func(...) (*Job, error))` with an
optional-body variant for draft regeneration, preserving the legacy `?stream=1`
SSE branch. Then finish the simple CRUD conversions. Keep streaming/upload/
provider-diagnostic/auth handlers hand-written and write the boundary down.

**Packet:** FR-14.

### N-09 — Error text helper (B3)

**Owner comment:** "Agreed since a function can be used for changes in the
future like diverting messages into debugging, this should be fully cleaned
up."

**Recommendation:** one `errorMessage(err)` beside `unwrapError` in
`api/client.ts`; it can also emit a structured line into `state/log.ts`
(level/source) when the caller opts in, so debugging benefits without changing
every catch block. Keep `unwrapError` for `{error,code}` API bodies.

**Packet:** FR-10.

### N-10 — Shared UI mechanisms (B4/B5/B6/B10/B12)

**Owner comment:** "Agreed, too many separate implementations."

**Recommendation:** consolidate in this order: `WindowKind` (one list),
`errorMessage`, one `/defaults` cache, one connection-option builder, one
signal/channel helper when a module is touched, then design-token adoption.
Token adoption is the only one with a visible user-facing effect (Appearance
type settings currently do not reach 59 files).

**Packet:** FR-12, FR-13, FR-16, FR-17.

### N-11 — Splitting by context, not size (B9)

**Owner comment:** "Focus on whether it makes sense to combine or separate
contexts within them, not merely 'size'."

**Recommendation:** the split rule becomes **mixed contexts**:
- `universe-editor`: card draft/validation, instruction/scenario list machinery,
  character-card CRUD/import, JSON mode — genuinely different contexts; split.
- `settings-connections`: persistence/editing vs nav/render; extract the
  persistence layer, keep the view.
- `party-manager`: roster rows, committed-turn reader, trigger modal (already
  extracted), swipe carousels — split the reader/roster views.
- `app-menu`: keyboard/focus engine vs top-layer positioning vs render — split
  the state machines only.
- `chat-history`/`last-reply`: pure row/box builders vs element state.
- `storage/chatlog.go`: query vs mutation vs position vs compressed/range
  delete; split only with the next chatlog change.
- Do **not** split cohesive owners (`scroll/*`, `chat/prompt`, `imageasset`,
  `media`, `macros`, `textmatch`) even if long.

Replace the DoD's "no file over ~600 lines" with "no file mixes unrelated
contexts; every split names the boundary and lands as moves-only."

**Packet:** FR-18..FR-22.

### N-12 — Compact menu review (B9 note)

**Owner comment:** "Related to the mobile UI version? In any case, should be
reviewed."

**Recommendation:** yes — it is the ≤900px landing header collapsing into one
accordion trigger. Review before commit: render **one** `<app-menu>` instance
(not wide + compact with duplicate `data-menu-id`s), and one item renderer with
a compact flag. Keep the WAI-ARIA menubar semantics (one roving tab stop,
Arrow keys, typeahead, Escape focus restore) and the E2E `data-menu-id` hooks.

**Packet:** FR-21 (review together with the menu split).

### N-13 — General instruction: reuse before adding

**Owner comment:** "The LLM keeps designing/adding new code rather than
reusing/adapting existing code. Please note this as a general instruction to NOT
do this and instead leverage/adapt existing systems if it makes sense to do so."

**Recorded:** added as **"Working principle: reuse before adding"** in
`AGENTS.md`, and as rule 0 in this plan's packet rules. Every packet must name
the existing owner it extends. "It was easier to add a new one" is not a reason.

---

## E. Replanned sequence

### Wave R0 — Truth, dead code, release hygiene

**FR-00 — Docs reconciliation (S) — landed 2026-11-21.** Every row in §C was
applied; `foundation-hardening.md` is marked landed with a successor pointer;
the docs index, `roadmap.md`, `versioning.md`, and the `AGENTS.md` sequencing
pointer are re-indexed; stale Go comments report the shipped defaults tree. No
code behavior changed.

**FR-01 — Verified dead code and duplicate utilities (S) — landed 2026-11-21.**
Deleted `state/generations.ts` + its test, `ShellWindow`, `refreshDebugMirror`,
`cachedDefaults`, `disarmAll`, `hasStoredScroll`, `currentScroll`, `countText`,
`UNIVERSE_KINDS`/`UniverseKind`, `DEFAULT_GENERATION_PANE`,
`PartySettingsPatch`, and `localChangeSource`; `settings-about`/`settings-debug`
now use the shared `downloadJson`; `party-config.test.ts` is
`party-helpers.test.ts`. `lint:unused`, Vitest (103 files / 547 tests), and the
build are green.

**FR-02 — Release hygiene (S).** After R0/R1 is committed: clean tree, annotated
`v0.1.0`, verify `-version`, and record the decision in the archive checkpoint
log. Do not
declare 1.0.

### Wave R1 — Integrity and lifecycle (do before any new consumer)

**FR-03 — Login-limiter eviction (S) — landed 2026-11-21.** A1; the map now
drops expired entries on read and evicts the oldest-reset entries down to 75%
of a 4,096 cap when a flood exceeds it. Tests cover the 5-attempt block, expiry,
clear-on-success, and the cap. This ships independently of the attestation
design.

**FR-03B — Session attestation (M) — landed 2026-11-21.** N-01: sessions now
carry a hashed device-token binding (`chronicles_device` HttpOnly cookie,
created at login, `Secure` on TLS, `SameSite=Lax`, one year) plus hashed UA
and a coarse IP prefix (`/24` v4, `/64` v6) as risk signals (system schema v2).
`auth.SessionWithDevice` compares them and marks the session `device-changed`,
`ua-changed`, or `ip-changed`; a mismatch **never** invalidates the session
(the sessions list shows the risk) so mobile/VPN/Tailscale changes do not force
a logout. **D-100 then finished the rotation/enforcement half:** system schema
v3 replaces the single-token table with login families (`auth_session`) and
hashed token rows (`auth_token`); a 15-minute access cookie plus a 30-day
signed refresh envelope rotate on use (30s grace for parallel requests, reuse
revokes the family), requests refresh transparently, and a risk verdict turns
unsafe requests into 403 `step_up_required` until the password is verified.

**FR-04 — Chat lifecycle release (S–M) — landed 2026-11-21.** A2/N-02: one
`JobManager.forgetChat(chatID)` drops the chat's jobs, queue entries, target
locks, request dedupe, event logs, subscriber channels, and now-unused provider
pools. `CloseSession` calls it (refusing while a job is queued/running, so a
close cannot discard live work); `DeleteSession` cancels/awaits first. Unit
tests cover the drop and the active-work refusal; pools used by another chat
survive.

**FR-05 — Canonical connection resolution (M) — landed 2026-11-21.** A5/N-05:
the debug preview and the tokenizer now go through `prepareGeneration` —
`validateConnection` → `ResolveConnection` → secret — like a reply. The preview
keeps its degraded display but reports the same error a reply would raise; the
tokenizer falls back to rune counting. The full chat suite is green.

**FR-06A — Content-first template adoption (M) — landed 2026-11-21.** A3/N-03:
a renamed template folder is adopted by display name (or a name-free content
fingerprint) and re-keyed in place, so a shipped rename never imports a
duplicate; template files are authoritative, so a content change updates the
same row without a version bump. Tests cover rename adoption and in-place
content updates. `force` remains for the reload API.

**FR-06B — Universe folder/name invariant, copy, rename (M) — landed
2026-11-21.** A3/N-03 + D8: `universe.Manager.Rename` keeps the creation code,
moves the folder to the new canonical name, rewrites `<name>.json`, and rejects
conflicts/read-only templates; `POST /universes/{name}/rename` then migrates
`universe.name` in every chat, the profile `universe_override` row, and imported
character `source` strings through `storage.RenameUniverseReferences`
(validated first, chat rollback on failure, best-effort folder revert). Copy
with an empty name advances the date and appends `COPY`/`COPY 2`; explicit
duplicates still 409. The universes library has rename and auto-copy actions.
Tests cover folder/card/character moves, conflicts, default copy names, chat/
override/character migration, and the HTTP route.

**FR-06C — Canonical card file naming/discovery (S–M) — landed 2026-11-21.**
D9: character template discovery now prefers the file named after the card's
canonical identity, then the stable `<folder>.json`, then `character.json`,
then a lone JSON; a canonical file wins over a legacy display-named sibling. A
folder with more than one remaining candidate is reported as ambiguous.
Universe cards already write `<name>.json`; universe character cards keep
`characters/<key>.json` because the key is the stable `(source, source_key)`
identity (a name-named file would churn imports on rename).

**FR-07 — Sparse-patch parity (S–M) — landed 2026-11-21.** A6/N-06: one
`sparse.Merge(stored, values, clear, knownValues, knownClear)` owns the merge:
copy stored, validate clear/value keys when a set is supplied, apply values,
then delete cleared keys (clear wins). `chatsettings.Merge` passes its typed
schema for both; `user.Manager.Patch` leaves values open (config is an escape
hatch) but validates clear names against the known `user.config` domains, so a
typo fails instead of silently doing nothing. Unit tests cover typed/untyped
patches, clear-wins, and the profile domain typo.

**FR-08A — Identity rules and creation UX (M) — landed 2026-11-21.** A4/N-04:
`identity.CreatedAt` decodes the date code (including the duplicate slot and
the leap day-366 rollover), universe summaries and character sheets expose a
derived `created` (YYYY-MM-DD), and library rows, pickers, and both editors show
it. Same-day duplicate create/import errors now name the conflicting entity and
its creation date. Tests cover the decode vectors, the derived fields, and the
conflict text. The canonical name remains the reference (D1). The date code
cycles every 100 years by design; the display assumes 2000+YY and does not try
to disambiguate centuries.

**FR-08B — Promptbook identity, metadata, and sharing (M) — landed
2026-11-21.** A4/N-04 + D5: profile schema v9 adds `created_by`/`version`; new
entries get today's date code, the UI shows display names and creation dates,
and a space-open migration prepends today's code to legacy names while moving
profile `config.promptbook` and chat `promptbook.refs` refs. `Resolve` accepts
canonical or unique display refs and dedupes after canonicalization. Bundled
import/export (`kind=promptbook`) uses `library.Resolve` (duplicate/version
update/skip/overwrite/copy) and identity slots; the promptbook library has
creator/version fields, an import action, and per-entry export. Tests cover
canonical upserts, display updates, import modes, and the name/ref migration.

**FR-08C — Lorebook book identity (M) — landed 2026-11-21.** A4/N-04: user
lorebook books join the same identity model as promptbook: canonical
`CODE_Display` names (plain names allocate today's code, same-display creates
get the next slot), `created_by`/`version` metadata on `lorebook_book`
(profile v11), display stripping in the library/pickers, and a space-open
migration that renames legacy books, moves their entries, and rewrites every
chat `lorebook.refs` attachment. Targets resolve canonical or unique display
names. Chat and universe books stay entity-owned and unversioned. Book
import/export is deferred (D-099) because no bundle format exists yet; the
metadata shape is already in place so it can reuse the promptbook import
rules instead of forking a third shape; that import/export landed as D-099
(`kind=lorebook` bundles reuse `library.Resolve` and the identity allocator). Chat/universe entries stay owned by their
entity.

**FR-09 — Shared parsing/containment helpers and transport shape cleanup
(S–M) — landed 2026-11-21.** A7 + B8: `chatsettings.ParseToggles` is the one
toggle decoder (chat + scroll), the numeric path/query parsers share
`pathInt`/`queryInt`, and root containment is `fsutil.Within` (CopyTree,
imageasset, media). `lorebookmgr` uses the `chatsettings` key constants. The
transport stops re-declaring shapes: `storage.ChatTurn` carries its JSON tags
and `chat.ChatSummary` is returned directly. Profile v10 moves the API label
into an `api.name` column and removes `APIConfig.Name`; the migration copies
the old config value and drops the key. Character-entry normalization landed
in FR-15.

### Wave R2 — One mechanism at the screen and handler layers

**FR-10 — Error-text helper (S) — landed 2026-11-21.** B3/N-09: one
`errorMessage(err)` in `api/errors.ts` replaced 158 open-coded
`err instanceof Error ? err.message : String(err)` sites across 53 files; the
private `errorText` helpers in the auth gate and model catalog were removed.
Keeping the formatter out of `api/client` preserves the existing client mocks.
Vitest/typecheck/build are green.

**FR-11A — Shared override shell + history domain (M) — landed 2026-11-21.**
B1/B2/N-07: `components/settings/override-views.ts` owns one field row (label/help/hint,
inherited badge, reset, inherited value, number/select/text/textarea/toggle/
custom controls) and the panel shell (title/description/error/save/reset).
Domain descriptors live in `override-domains.ts`; history is described once and
used by both the profile History tab and the chat History override panel. Chat
tests still find the same `label.field` rows and save/clear payloads unchanged.

**FR-11B — Images and compression domains (M) — landed 2026-11-21.**
`override-domains.ts` now also owns `imageGroups(lists, scope)` and
`compressionGroups(profile)`. Both `chat-images-panel` (chat scope: inherit
option, override badges, sparse save/clear) and Settings → Images (profile
scope: no state column) render the same image description, including the
connection selects through the new custom-control hook. The context inspector's
chat-compression section renders `compressionGroups` through the shell with
blank-means-inherit number fields, so labels/help/bounds no longer live in
`context-views.ts`. Per-field layer attribution ("which layer supplied it")
still needs backend provenance; the panels name their layers in the description
until then. Regex/scroll/lore overrides reuse the shell when they gain per-chat
layers.

**FR-12 — Connection option builder/select (M) — landed 2026-11-21.**
B5/N-10: `state/connections.ts` owns `connectionOptions(list, {head, meta,
modelKeywords})` for `ui-select` pickers and `connectionSelectOptions(list,
current, zeroLabel)` for native `<option>` lists (zero sentinel + the "not
loaded — reload" fallback). The explorer, chat settings, activity rail, party
settings, the trigger modal, and the image descriptors all use them; the local
builders in `chat-explorer-views`, `chat-settings-views`, `chat-connection`,
`party-settings-form`, `party-trigger-modal`, and `override-domains` are gone.

**FR-13 — One `/defaults` cache (S) — landed 2026-11-21.** B6/N-10: the two
remaining direct `api.defaults.get()` calls (Settings → Profile and the Scroll
preview) now go through `state/defaults.loadDefaults`; the second cache
(`loadScrollDefaults`) was deleted. One request feeds every prefill/placeholder.

**FR-14 — Job-start route helper + simple `route[T]` completion (M) — landed
2026-11-21.** B7/N-08: `startJob[TReq]` owns pathID-adjacent decode+start
(required or optional body) and `handlers.finishJob` owns the legacy
`?stream=1` SSE branch or the 202 job descriptor; reply, continue, party,
regenerate (after its turn-id check), and draft regeneration use them (image
starts keep their hand-written two-output response). `route[T]` now also covers quick-reply put/reorder, secret put, state
put, and entity-gallery patch/primary; the route doc names the deliberate
hand-written exceptions (streaming/job attach, non-JSON bodies, provider
diagnostics, auth/account). HTTP tests are unchanged.

**FR-15 — Character entry normalization (S–M) — landed 2026-11-21.** B8's
character half: `character.NormalizeEntries` is the one extra-lore loop
(trimmed/re-keyed names, keyword block, required description, trigger
contract) for library sheets and universe cards, replacing the copied loops in
`normalizeCharacter`/`prepareCharacterCard`; `validateTrigger` is gone.
`identity.EnsureCanonical(now, name)` stamps a plain name and keeps an existing
code (sheet + universe import), and `identity.KeepCode` is the shared
existing-code fallback (character update/import, universe rename). The card and
sheet types stay separate.

**FR-16 — Window kinds + UI utilities (S) — landed 2026-11-21.** B4/B12:
`router.ts` exports one `WINDOW_KINDS` list (type + `isWindowKind` +
`windowTakesTab`), so the parse switch, the tab-carrying set, and the shell
renderer cannot drift. The settings normalizers share `state/numbers.ts`
(`clampTo`/`clampNumber`), deleting three private clamp helpers; the payload
viewer uses `state/download.downloadJson` instead of its own blob/link code.
Value subscriptions (`queue`, `quick replies`) now fire once on subscribe like
the other stores; `store.subscribe` is documented as a value-less revision
signal that callers sync explicitly. Signal/channel extraction itself stays
per-module (B12) until a module is touched.

**FR-17 — Design-token adoption (M) — landed 2026-11-21.** B10: every screen
now takes type from `--font-body/-label/-hint/-title` (off-scale sizes scale
off the nearest token; brand/hero and relative `em` sizes stay literal) and
exact-scale spacing/radii from `--space-*`/`--radius*`, so Appearance
type/density/radius settings reach the whole UI, including `sharedStyles`
itself. Off-scale pixel values (2/3/5/6/10/14px) remain where the scale has no
step; converting those would change the default look and needs a design
decision, not a sweep.

### Wave R3 — Compartmentalization (by mixed context, moves only)

**FR-18 — `universe-editor` split (M) — landed 2026-11-21.** B9/N-11: the
character-card context moved to `components/library/universe-characters-tab.ts` (cast
list, embedded sheet, create/update/copy/delete/import) and the instruction/
scenario rules context to `components/library/universe-rules-views.ts` (rule/scenario
cards + collapse state, with the element's patch/add/move/remove methods now
public host callbacks). Pure draft/card helpers live in
`state/universe-form.ts` (the element re-exports them for tests). The element
keeps draft/validation/save, tab composition, and JSON mode (the save seam),
so each file now owns one context; no behavior or test changed.

**FR-19 — `settings-connections` persistence + `party-manager` views (M) —
landed 2026-11-21.** B9/N-11: `components/chat/party-manager-views.ts` owns the
roster rows, inline swipe carousels, and the committed-turn reader
(`ui-popover`), leaving the element with state, persistence, tabs, and the
settings form. `settings-connections` was already split that way: the nav and
secret form live in `connection-editor-views.ts`, the provider/connection
forms in `connection-form-views.ts`, and the element is now the persistence +
selection layer (load/prune/select, save/delete/copy/test, model catalog) with
a 30-line composition `render()`.

**FR-20 — `chat-history`/`last-reply` pure view modules (M) — landed
2026-11-21.** `components/chat/last-reply-boxes.ts` owns the tail box builders
(draft ordering/names, reserved pending slots borrowing live job text, swipe
originals, swipe/greeting predicates, draft identity/role) and
`components/chat/chat-history-rows.ts` owns the history row builders (tail group
selection, image variant grouping/pick, turn/image merge, row keys). The
elements keep subscriptions, actions, and markup; new unit tests pin the pure
builders.

**FR-21 — `app-menu` keyboard/position modules + compact review (S–M) —
landed 2026-11-21.** B9/N-11/N-12: top-layer panel opening/placement moved to
`menu/position.ts` (`openPanels`/`adjustPanels`) and the buffered typeahead
state to `menu/typeahead.ts`; the element keeps the stateless roving-focus DOM
movement and item markup. Compact review: the landing header now renders one
`<app-menu>` and flips its `compact` property from a `matchMedia` listener, so
item ids are never duplicated; `renderPanelItem`/`renderAccordionItem` stay
separate because one renders a nested popover submenu and the other an inline
accordion body, while both share the same keyboard handler and item fields.

**FR-22 — `storage/chatlog` split (M, optional) — landed 2026-11-21.**
CMP-06: `chatlog.go` keeps the row type, position constants, and the
append/copy paths; reads (`chatlog_read.go`: list/window/count/by-id + scan),
metadata/stale marking/text edits (`chatlog_edit.go`), compression state
(`chatlog_compressed.go`), ordering (`chatlog_position.go`: midpoint move +
rebalance), and deletion (`chatlog_delete.go`: one row, range through the tail,
anchored images, orphan prompt) each own a file. Storage remains the only SQL
importer; the split is by mutation context, not line count.

**FR-23 — `api_routes` split (M, optional) — landed 2026-11-21.** B9/N-11:
API rows (`api_routes.go`), connection rows (`connection_routes.go`), provider
catalog + client info + secret resolution (`api_discovery.go`), the model
catalog (`api_models.go`), and connection test/health (`connection_probe.go`)
are separate contexts; the route table stays in `httpapi.go` for docsgen.

### Wave R4 — Shipped gaps and optional features

**FR-24 — Frontend error boundary (M, shipped gap) — landed 2026-11-21.**
D-098: `state/error-boundary.ts` installs one shell listener for uncaught
errors and rejected promises, logs them to the client terminal, dedupes the
same fault for 4s, ignores cross-origin/extension noise, and hands the last
fault to a dismissible `app-shell` banner (message + source + **terminal**
shortcut). The app stays mounted, so the rest of the view remains usable.
Unit tests cover error/rejection reporting, dedupe, and origin filtering.

**FR-25 — WebUI coverage report + floor (M) — landed 2026-11-21.** QUAL-09:
`webui/vitest.config.ts` enables v8 coverage (text summary + HTML in
`webui/coverage/`, gitignored) with floors statements/lines 58, functions 65,
branches 70 (baseline ~61/61/69/74); `npm run test:coverage` runs it, and
`scripts/check` uses that form unless coverage is skipped. Excluded inputs:
tests, type-only modules, the raw API client, the compressor worker, and the
UI-kit showcase. `docs/testing.md` documents commands and floors.

**FR-26 — Release gate rerun and tag (S) — landed 2026-11-21.** QUAL-10:
full `scripts/check.ps1` (Go tests + coverage floors, lint, docs check, WebUI
tests + coverage floors, unused symbols, build) passed on a clean tree, and
the annotated `v0.1.0` tag marks the first pre-compatibility release. Builds
stamp `git describe --tags`, so `-version` reports `v0.1.0` at this commit;
`docs/versioning.md` records the first-tag boundary.

**Optional feature track — not sequenced, pick by user value only.**
After the social cards, Direct Chat, and regex work, **refactors come first**:
physical component directories (D-012) and an app-wide command bus/shortcuts
(D-026) before new feature surfaces; the menu `MenuController` extraction
(D-028) is done. Then TTS
(D-005), retrieval/websearch (D-031), chat bundles (D-038), expressions
(D-056), replay (D-083), gallery bulk (D-088), Windows installer (D-087), and
the guided universe chain (D-103), per-profile defaults ownership (D-105;
[profile-definitions.md](profile-definitions.md)), SillyTavern card import
(D-106), and the server sharing repository naming (D-107). Each packet must
name the one existing mechanism it extends (job runner, action registry,
gallery helper, contributor, driver) and
must not add a new prompt/route/settings path.

Also carried by `PLAN.md` without new sequencing: D-026/D-028 (command
bus / `MenuController`, trigger-based), D-073 (Connections IA redesign), D-084
(block party regeneration), and D-008/D-010/D-015 (local race run, blocking
E2E job, response-shape docs).

---

## Evaluated and deliberately not shared

These were audited and judged *not* worth a shared abstraction; record them so
the next audit does not reopen them:

- **Promptbook vs quick replies full stack.** The storage upserts and route
  shapes are twins, but the domain types differ (note/position vs
  shortcut/category) and the project convention is one storage repo per table
  family. Share the *route/decode shape* (FR-14), not the types.
- **`CharacterCard` vs `character.Character` type merge.** The transport copy is
  a real smell, but the card is a file contract and the sheet is a DB row.
  Share the validators/identity stamping (FR-15); keep the types.
- **Cache-hint wrappers (GEN-07).** Two identity modes only; keep the explicit
  wrappers.
- **`scroll` package splits.** Cohesive; line count is not a reason.
- **`storage` file-per-table repos.** Correct boundary.
- **A single `createSignal` project for the UI.** Twelve small working stores
  are not worth a migration; fix the immediate-fire inconsistency only when a
  module is touched.
- **Clipboard call sites.** Five 4-line sites with distinct toast wording; below
  the extraction threshold.

---

## Packet rules and gates

0. **Reuse before adding (standing instruction).** Do not design a new
   mechanism when an existing one can be adapted. Every packet names the
   existing owner/seam it extends; if there is no seam, record the gap in
   `PLAN.md` before writing new code. See `AGENTS.md` → "Working principle".
1. **Golden test first.** Prompt arrays, wire bodies, gallery mutations, budget
   trimming, import actions, and the job/SSE event sequence are load-bearing.
2. **One mechanism, one implementation.** Two consumers before a shared module;
   delete dead helpers in the same change.
3. **No boundary churn.** `chat.Scroll`, `api.Client`, `storage.Manager`, the
   contributor list, and route shapes stay stable unless a packet says so.
4. **Moves only in split commits.** Never move a file and change behavior
   together; never mix a route conversion with a feature. A split names the
   mixed contexts it separates, not a line-count target.
5. **Green after every packet:** `gofmt -w`, `go vet ./...`, `go test ./...`,
   `golangci-lint run`; `npm test -- --run`, `npm run lint:unused`,
   `npm run build`; `scripts/docs` after route/schema/package changes;
   `scripts/check` at each wave boundary.
6. **Schema:** dev rebuilds are allowed while undeployed, but a released shape
   follows `versioning.md` (append a migration, bump the version, regenerate).
7. **Wave close:** one `docs/archive/logs/YYYY-MM-DD.md` entry, update
   `PLAN.md` for slips, prune `scratchpad.md`.

## Dependencies

- FR-01 before FR-10..FR-17 (dead-module deletions shrink the diffs).
- FR-03 (limiter) is independent of FR-03B (attestation design); never couple
  them in one commit.
- FR-05 before FR-08A (connection/identity reads must be honest first).
- FR-06B before FR-08A (folder/identity assumptions).
- FR-08A (identity rules/UI) is the gate for FR-08B (promptbook identity) and
  FR-08C (lorebook decision); do not start B/C before the canonical-name
  reference question is settled.
- FR-08B touches profile schema; it needs the normal migration/docs checklist.
- FR-11 (scope-aware override shell) before any per-chat regex/scroll/lore
  override feature.
- FR-14 (job helper) before TTS/replay job work.
- FR-18..R3 after FR-11/FR-17 settle ownership; D-012 last.

## Risk register

| Risk | Mitigation |
|---|---|
| Extracting an override shell changes field behavior | Land one domain first; keep `SparseOverrides` as the controller; existing component tests pin save/reset |
| Route conversion changes status/body | One resource file per commit; HTTP tests unedited |
| Identity/reference change breaks chats/bundles | FR-08A/B writes the decision + migration plan first; keep canonical names as folder/bundle keys; dev data may be rebuilt |
| Session attestation locks out mobile/VPN users | Device token + risk score, not raw IP/UA binding; step-up instead of silent logout |
| Template self-healing re-keys the wrong row | Fingerprint **and** source match; never touch non-template rows; rename fixture test |
| Registry cleanup races a finishing job | Release under the job manager lock after `CancelChat` waits; test delete-under-load |
| File split hides a behavior change | Moves only; no logic edits; tests unchanged |
| Reuse rule ignored under delivery pressure | Packet template requires the "existing owner extended" line; review rejects new mechanisms with one caller |

## Definition of done

- No login-limiter, job-registry, or per-chat registry entry survives chat/
  attempt expiry without a bound.
- One display-name/override rule is written down and pinned by tests; references
  no longer depend on a stripped label.
- The debug preview and tokenizer resolve connections exactly like a reply.
- A folder rename of a shipped template never creates a duplicate import.
- The profile/override form pairs are one scope-aware shell; the seven job-start
  handlers are one helper; one `/defaults` cache; one error-text helper.
- No source file mixes unrelated contexts without a named boundary; every split
  is moves-only. Cohesive long files stay whole.
- `go test ./...`, `npm test`, `npm run build`, `golangci-lint`, the unused
  check, and `scripts/docs -Check` are green.
- The backlog is features/UX/tooling only, with no foundation debt a new feature
  would have to copy.
