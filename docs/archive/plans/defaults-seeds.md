# Defaults, seeds, and config materialization

> **Status:** archived 2026-12-02. Landed record: frozen history, not current behavior.
> All phases are complete; the out-of-scope list is closed, not pending work.

Completed work for D-138. Owners: `server/src/seed/`, `server/src/defaults/`, `server/src/user/`, `server/src/api/`, `server/src/chat/`, `server/src/space/`, `server/src/httpapi/seed_routes.go`, `server/src/httpapi/promptbook_routes.go`, `webui/app/src/state/seeds.ts`, and the settings/library editors under `webui/app/src/components/`.

## D-138 - defines materialization

### Goal

Shipped `defaults/defines` prompt text and `defaults/configs` values become visible default values in the owning config at creation: image connections/profiles, party/universe prompts, promptbook presets, grouping delimiters, and similar.
Users see and edit actual text and can reset to the shipped default.
Current behavior is read-time fallback/placeholder: a connection form shows an empty field with the default as a placeholder, and a stored snapshot stops following later default edits.
The pass replaces that split with one materialization contract: stored full values, server-owned provenance, explicit per-field reset, and explicit reimport when the shipped origin changes.

### Locked decisions

- **Profile prompt text is a full value, not an append.** A materialized profile field is the value used at runtime. Empty disables that instruction at the profile layer. Chat overrides still append or replace according to their existing sparse-patch rule.
- **Connection image fields snapshot the profile image layer at creation.** Create and one-time backfill copy the current profile-effective image values (textgen pre/post, focus map, prompt/negative, width/height/steps/CFG). Reset writes the current profile image value. A connection never resolves `defaults/defines` itself.
- **Provenance and reset are server-owned.** The browser may send a unit id plus leaf paths to reset; it never maps a seed id to a config path or resolves a shipped baseline.
- **Shipped updates stay explicit.** A shipped version bump never overwrites an edited stored leaf. `GET /profile/seeds` surfaces the shipped-vs-current leaves; `POST /profile/seeds/reimport` applies the selected unit or leaves.
- **Deletion stays deletion.** A deleted promptbook preset or regex rule is not resurrected by a reset or by the next space open. Only an entry that still exists can be reset.
- **Keep the pre-seed read fallback as a safety net only.** After backfill, a missing stored value is a legacy/pre-seed state, not the normal editor path. No editor presents a shipped file value as a placeholder for a materialized field.

### Baseline before Phase 1 (verified)

- `seed.Service` materializes profile config units (`generation`, `history`, `image` numbers, `party` structure, `scroll`, `compressor`, and the prompt units from `defaults.User`) into `user.config` and records `profile_seed` provenance. `ApplyMissing` runs at space open and on profile reset.
- The profile party/universe prompt units are full shipped text, but `chat.partySettingsLayer` starts from `m.defaults` (also the profile text) and then appends the same profile block again in `customize`. A fresh profile therefore emits `BASE\n\nBASE` for every `party_generation` field and for the append-only `universe_generation.party` fields. Confirmed with a temporary test before writing this plan.
- `chat.imageSettingsLayer` applies the profile image block twice (baseline `m.defaults.Image` plus the generic profile patch). It is idempotent because image patches replace rather than append, but it is a second resolution path.
- Connection image fields (`api.ConnectionConfig.ImageTextgenPre/Post`, `ImageFocusInstructions`, `ImagePrompt`, `ImageNegative`, numeric image vars) fall back at request time to the profile/shipped image layer. The connection form shows `defaults.user.image` as a placeholder, not the profile value.
- `settings-images.ts` loads `effective.image` as a field fallback and writes every field back densely on save, so a connection-specific resolved value can be copied into the profile image config.
- `settings-profile.ts` still reads `defaults.user.instruct_grouping`, `defaults.user.scroll`, `defaults.user.party_generation`, and `defaults.user.universe_generation` for grouping, scroll summaries, pacing, and "show base prompts".
- `settings-guided.ts` marks a scope `custom` whenever the profile override is present. Because the seed materializes the full guide, a fresh profile is always labeled `profile copy`; `DELETE /guided/{kind}` clears the profile block instead of updating seed provenance.
- Promptbook presets are seeded into the promptbook table with one-time markers (`defaults_seeded`, `defaults_promptbook_refs_seeded`). Entries are visible and editable, but there is no shipped badge and no reset.
- `state/config.ts` builds the browser compressor config from `defaults.app.compression` and overlays `user.config.compressor`; the profile seed is already the owner of that value.

### Target contract

| Surface | Materialized value | Reset target | Provenance |
|---|---|---|---|
| Profile prompt/behaviour units | `user.config.<domain>` full object at creation | Shipped unit leaf(s) via `POST /profile/seeds/reimport` | `profile_seed` row + `edited_fields` |
| Profile image text/numbers | `user.config.image` full values | Shipped unit leaf(s) via seed reimport | `profile_seed` rows (`image`, `image_text`) |
| Profile grouping delimiters | `user.config.instruct_grouping` full map | Shipped unit leaf(s) via seed reimport | `profile_seed` row |
| Guided templates | `user.config.guided` full map | Shipped scope leaf(s) via seed reimport | `profile_seed` row + value comparison |
| Image connection fields | `connections.config` image keys at create/backfill | Current profile image value (client sends the full connection config) | Computed override: stored value differs from the profile image layer |
| Promptbook presets | promptbook table at space open | Shipped preset text/placement/scope via `POST /promptbook/{name}/reset` | Canonical name recorded in `user.config.defaults_promptbook_names`; computed `edited` in the list view |

Rules:

- A profile editor reads the stored value. `ApplyMissing` fills a leaf only when the unit has no current provenance row; a missing leaf under a current row is a deliberate clear (empty disables) and must not be refilled on the next open.
- A per-field reset writes the shipped value into the profile store and updates that leaf's provenance hash. It does not clear the key.
- A field reset advances the unit's `SourceVersion` only when every leaf now matches the current shipped unit. A partial reset of an outdated unit leaves the unit outdated so the update prompt still covers untouched leaves.
- A connection editor reads the stored connection value. Reset writes the current profile image value for that field; it never writes an empty value to re-enable a read-time fallback.
- Promptbook reset updates an existing entry in place and preserves its canonical name. A missing entry (deleted) returns `404`; deletion remains permanent.
- Chat overrides keep their current sparse semantics (`clear` returns to the inherited profile value). This pass does not materialize per-chat defaults.

### Design

#### 1. Seed field reset (profile)

`server/src/seed/seed.go`:

- Add field selection to the request path:
  ```go
  type ReimportRequest struct {
      IDs    []string
      Fields map[string][]string // unit id -> dotted leaf paths
  }
  ```
  The HTTP shape is `{"ids":["party_generation"],"fields":{"party_generation":["single","group"]},"mode":"accept"}`.
  Empty `fields` for a unit means every leaf. A scalar unit uses its domain name or `self` as the single field path.
- Add `mergeUnitFields(current, has, seed, fields)` that copies only the selected leaves over the current value, preserving unselected keys and arrays/scalars at the selected leaf. A selected field may name an object subtree (`scroll.budget`); that subtree is replaced, including leaves the shipment omits. `fields` empty falls back to `mergeUnit`.
- Validate every requested field against `unitLeaves(unit.Value)`; a field naming an object subtree is valid when shipped leaves exist below it. An unknown field is `apperr.ErrValidation`.
- Update provenance in `recordForFields`:
  - start from the existing row's `Fields` when present, otherwise from the unit leaf hashes;
  - replace hashes for reset leaves;
  - set `UpdatedAt` and status `seeded`/`migrated` using the existing rules;
  - advance `SourceVersion` only when every current leaf matches the current unit.
- Keep `Reimport(ids, accept)` as the all-leaf wrapper so existing callers and tests do not change shape unnecessarily.

`server/src/seed/seed.go` `ListUpdate`:

- Populate `Diff` when `len(EditedFields) > 0` as well as when `Outdated`, so the UI can show the shipped baseline for an edited leaf and offer a per-field reset.
- Keep `Current` absent for a missing leaf. `FieldDiff.Field` remains the UI key (`self` maps to the unit domain for scalar units).
- Add `catalog`/`unit_source` field only if the UI needs it; do not expose raw config paths.

Prompt units use explicit maps so an empty shipped string is a real leaf: the profile editor badges and resets an empty shipped header/footer or delimiter instead of treating the field as untracked. Empty leaves materialize on seed, so the stored value is the full local value.

`server/src/httpapi/seed_routes.go`:

- Decode `Fields` in `seedReimportRequest` and pass it to `seed.ReimportRequest`.
- Keep `mode:"skip"` as the preview path. A preview must not write provenance.
- Add a focused test for field reset and for an unknown field.

`webui/app/src/state/seeds.ts`:

- Add `resetSeedFields(unit, fields)` and `seedFieldStatus(seeds, unit, field)` helpers.
- `seedFieldStatus` returns the shipped baseline from `diff` plus whether `edited_fields` contains the field. The browser never builds a config path.

#### 2. Profile prompt layer semantics

`server/src/chat/sparse_settings.go`:

- Add an optional `profileApply func(T, *P) T` hook to `settingsLayer`, defaulting to `apply`.
- Split `layers` into `profileValue` (defaults + profile apply) and the chat patch step, so `ProfileImageDefaults`, `ProfileHistorySettings`, and `ProfilePartySettings` share one profile resolution.
- `profileApply` handles the `user.config.<domain>` object. `customize` still handles separate top-level blocks (`party_generation`, `universe_generation`) and narrower domain layers (scenario style, connection defaults, universe override). Neither path may append the same profile value a second time.

`server/src/chat/party_settings.go`:

- Refactor `PartySettings.Apply` into structural application plus generation application.
- Add `applyProfile` that uses replacement for `PartyGeneration` and `UniverseGeneration`:
  - a present pointer replaces the field, including an explicit empty string;
  - an absent field inherits the shipped/base value;
  - pacing select/index and connection id replace.
- Use `applyProfile` for the `user.config.party` domain and keep the existing append/replace rules for the chat patch.
- In `customize`, keep reading the separate top-level `profile.Config["party_generation"]` / `universe_generation` blocks but replace instead of append. The top-level blocks are the current owner; a legacy nested `party.party_generation` is replaced by the profile domain and then overridden by the top-level block when both exist.
- Tests: profile text appears exactly once, chat text appends once, an empty profile field disables the instruction, and the profile editor's saved full text round-trips.

`server/src/chat/image_settings.go`:

- Add `ImageSettings.applyProfile` that replaces text and numbers even when the incoming value is empty/zero, while the chat patch keeps `apply` (blank/zero = inherit).
- Add `ProfileImageDefaults(ctx)` that resolves `defaults -> profile` with no connection/scenario customize. Use it for connection seeding and `GET /profile/effective`'s default block.
- Keep `ProfileImageSettings` as the resolved profile editor/entity-image value including connection defaults.

`server/src/chat/guided` / `server/src/httpapi/guided_routes.go`:

- `effectiveGuide.custom` becomes "the profile value differs from the shipped guide", not "a profile override exists". A fresh seeded profile reads as `seeded`.
- Change the guided reset route to reimport the scope's `template` and `schema` leaves through `seed.Service` when wired. Fall back to `ClearGuided` only for a test stack without seeds.
- Keep the per-run wizard override behavior unchanged.

#### 3. Image connection materialization

`server/src/api/manager.go`:

- Add a provider seam:
  ```go
  type ImageDefaults struct {
      TextgenPre, TextgenPost string
      FocusInstructions       map[string]string
      Prompt, Negative        string
      Width, Height, Steps    int
      CFG                     float64
  }
  func (m *Manager) SetImageDefaults(fn func(context.Context) ImageDefaults)
  ```
- On `CreateConnection`, after type/provider validation, seed empty image fields for `image` and `multimodal` connections. Do not touch `image_textgen`; it writes descriptions and the form does not expose image driver fields.
- Add `MaterializeImageDefaults(ctx)` that fills only empty/zero image fields and missing focus-map keys on existing `image`/`multimodal` connections and returns the count changed. Existing non-zero values and present focus keys are user overrides and must survive.
- Validate that a seeded config still passes `validateConfig`; seeding happens before the store write.

`server/src/space/space.go`:

- After `chats` is constructed and defaults are set, wire `apis.SetImageDefaults` to `chats.ProfileImageDefaults`.
- Run `MaterializeImageDefaults` once, guarded by a `connection_image_materialized` profile marker. The marker is an internal lifecycle key: not clearable, not seeded, and not re-run after the first sweep. Log a per-row failure and continue the sweep; one malformed legacy row must not block space open.
- Keep the marker out of `user.ConfigDomains`.
- Profile reset keeps connections unless `clear_connections` is set. Existing connection snapshots are not rewritten by a profile reset; the per-field reset updates them when the user asks.

`server/src/httpapi/seed_routes.go` / `effectiveConfig`:

- Add `defaults.image` (profile image layer, before connection customize) to `GET /profile/effective`. `defaults.party` stays the built-in baseline used by the party editor.
- Do not expose `defaults/defines` file paths as field values; the image default block is the server-resolved profile layer.

`webui/app/src/components/settings/connection-form-views.ts` and `settings-connections.ts`:

- Replace `loadDefaults` with `loadEffectiveConfig`; hold `_imageDefaults = effective.defaults.image`.
- For a new connection, prefill the image fields from `_imageDefaults` as actual input values (not placeholders). For an existing connection, show the stored value.
- Remove the "Blank inherits the profile / shipped default (placeholder)" hints. Replace with "Profile image default" and a "use profile default" per-group action.
- Mark a field as an override when the stored config value differs from `_imageDefaults`; a reset copies the profile value into the form and saves. No empty value is used to represent inheritance.
- Keep the numeric model vars visible/editable; they seed from the profile image layer too.
- Update `settings-connections.test.ts` to pin the new-connection prefill and the existing-connection stored value.

#### 4. Profile editor per-field reset

`webui/app/src/components/settings/settings-profile.ts`:

- Remove `loadDefaults` usage for grouping, scroll summary, pacing, and the "show base prompts" disclosure.
- Grouping: render the stored `config.instruct_grouping` values and add per-field reset using the `instruct_grouping` seed unit. Empty remains a real delimiter removal.
- Scroll summary: read `effective.scroll` (already loaded) instead of `defaults.user.scroll`.
- Pacing options: read the profile `universe_generation.party.pacing.select` (seeded) or `effective.party.universe_generation.party.pacing.select`.
- Party/universe prompt fields: pass seed field status/reset into `party-settings-form` for profile mode. The chat mode keeps its existing override semantics.
- Update the copy that says prompt fields "append to the shipped base" and grouping "stores only your overrides"; profile fields are full stored values and reset restores the shipped text.

`webui/app/src/components/chat/party-settings-form.ts`:

- Add optional `isFieldEdited(key)` / `onResetField(key)` props (or callbacks) used only in `mode="profile"`.
- Render a `default`/`edited` badge and a reset button per prompt field when those callbacks are present.
- Keep the chat-mode placeholders and append hints.

`webui/app/src/components/settings/settings-images.ts`:

- Stop using `effective.image` as a per-field fallback and stop the dense write of unresolved fields.
- Load the stored profile image config plus seed status. Render fields through `renderOverrideGroups` with `showState=true`; `isOverridden` comes from `edited_fields`, `inheritedValue` from the seed diff.
- Map image keys to their seed units (`image_text` for text/focus/prompt, `image` for numbers) and reset one leaf through `resetSeedFields`.
- Keep the connection pickers and `trust_proxy` as ordinary profile values; they are not shipped seed leaves.
- Add tests for a seeded value, an edited value, and a reset payload.

`webui/app/src/components/settings/settings-guided.ts`:

- Use the server-provided `custom` flag (now value-based) for the `seeded`/`profile copy` badge.
- Reset calls the guided route, which delegates to the seed reimport; after reset, reload the scope and show it as seeded.
- Add a test that a fresh profile is not marked custom and an edited template is.

`webui/app/src/components/settings/settings-scroll.ts` and `webui/app/src/state/scroll.ts`:

- Read the seeded `profile.config.scroll` (already the full runtime value) instead of merging `defaults.user.scroll` in the browser. Keep `GET /profile/effective` for the resolved Scroll used by other screens.
- Save the full edited Scroll object; `sparse.MergeDeep` preserves sibling keys, so `sparseScroll`'s shipped-default diff is no longer the write rule. Use dotted `clear` for keys the editor removes (for example a deleted `budget.shares` entry), because merge keeps absent keys.
- Replace the budget reset's clear path with a `scroll.budget` field reset through the seed service. The current clear path sends `budget: undefined`, which `sparse.MergeDeep` ignores.
- Keep the Source line as provenance text only. Do not use the shipped Scroll file to resolve an editor value.

#### 5. Promptbook preset reset

`server/src/space/space.go`:

- `seedProfilePresets` already knows the canonical name returned by `promptbook.Upsert` for each preset. Record it in an internal `user.config.defaults_promptbook_names` map: shipped preset display name -> canonical entry name.
- Backfill that map once for existing profiles: for each shipped preset, `Find` the entry; record it only when it still exists. A deleted preset gets no mapping, so a later user-created entry with the same display name is not mistaken for the shipped preset.
- The map is an internal lifecycle marker: not clearable and not seeded. Profile reset clears it and re-seeds the presets from scratch.

`server/src/httpapi/promptbook_routes.go`:

- Add a view struct:
  ```go
  type promptbookView struct {
      promptbook.Entry
      Shipped bool `json:"shipped"`
      Edited  bool `json:"edited"`
  }
  ```
- `shipped` is true only when `defaults_promptbook_names[preset] == entry.Name` for a shipped preset. Do not infer provenance from the display name alone; that would make a re-created same-name entry reset to shipped text.
- `edited` compares trimmed text, note, placement (default `instruction`), normalized scope, `created_by`, and `version` against the shipped preset.
- `GET /promptbook` and `GET /promptbook/{name}` return views.
- Add `POST /promptbook/{name}/reset`: find the existing entry and its mapped shipped preset, `Upsert` the preset's text/note/placement/scope/created_by/version using the existing canonical name, return the view. Unknown entry -> `storage.ErrNotFound`; existing entry with no mapped shipped preset -> `apperr.ErrValidation`.
- Do not reset a deleted preset; no route can recreate an entry that no longer exists.

`webui/app/src/api/types*.ts` and `client.ts`:

- Add optional `shipped`/`edited` to `PromptbookEntry` and `api.promptbook.reset(name)`.

`webui/app/src/components/library/promptbook-library.ts`:

- Show a `shipped` badge and an `edited` badge.
- Add a `reset to shipped` button when `entry.shipped && entry.edited`; confirm, call reset, reload, and toast.
- Leave delete permanent; do not offer reset after deletion.

#### 6. Remaining client fallback cleanup

- `state/config.ts`: stop loading `defaults.app.compression`. Read `user.config.compressor` (seeded) with the existing normalizer's code defaults only as an offline/test fallback; keep `/profile/effective` for the Scroll-derived rate.
- `settings-profile.ts`: remove the `Defaults` import and `_base` state once grouping/scroll/pacing/base-prompt uses are gone.
- `settings-connections.ts`: remove the `Defaults`/`loadDefaults` import.
- `state/defaults.ts`: keep it only for provenance labels that genuinely describe the shipped origin (for example `settings-scroll`'s source line). Do not use it to prefill or resolve an editor value.
- `state/grouping.ts`: keep `effectiveInstructGrouping` for chat/card overrides, but the profile editor calls it with the stored profile map only, not the shipped file.
- `state/party.ts`: keep `effectiveParty` for chat rendering; profile prompt text comes from the stored materialized values. Update comments that describe profile fields as appends.

### Phases

- **Phase 0 - Contract and seed field API (complete).** Add the seed field-reset request/merge/provenance rules, `Diff` for edited leaves, HTTP decoding, TS client helpers, and tests. No editor changes yet.
- **Phase 1 - Profile prompt semantics (complete).** Add `profileApply`, fix party/universe double application, fix guided `custom`/reset, and pin the runtime prompt shape with tests.
- **Phase 2 - Profile editor resets (complete).** Wire `settings-profile`, `party-settings-form`, `settings-images`, `settings-guided`, and `settings-scroll` to the server seed status; remove profile-side `defaults` fallbacks and fix the budget reset.
- **Phase 3 - Image connections (complete).** Add the API image-defaults seam, create-time seeding, one-time backfill, `defaults.image` in `GET /profile/effective`, connection-form prefill/reset, and tests.
- **Phase 4 - Promptbook presets (complete).** Add the promptbook view and reset route, the client type/method, the library badge/reset UI, and tests.
- [x] **Phase 5 - Cleanup and docs.** Remove the compressor `app.compression` base and stale copy, update subsystem docs and generated API/defaults docs, and run the full verification suite.

Each phase is independently shippable. Phases 1 and 3 changed runtime behavior and landed with their tests; do not half-remove a fallback before its stored value and reset path exists.

**Progress (2026-12-02):** Phase 0 landed. `seed.ReimportFields` supports validated dotted leaf paths, preserves unselected leaves, keeps shared-domain units from dropping each other, and only advances `SourceVersion` when every leaf matches the current catalog. `ListUpdate` now carries the shipped baseline for edited leaves. The HTTP route accepts `fields`; `state/seeds.ts` exposes `seedFieldStatus` and `resetSeedFields`. Verified with `go test ./src/seed ./src/httpapi ./src/chat`, `go vet ./...`, `cmd /c npm test -- src/state/seeds.test.ts`, and `cmd /c npm run build`. No editor changes yet.

**Progress (2026-12-02, Phase 1):** Profile prompt semantics landed. `settingsLayer.profileApply` separates the materialized profile domain from the sparse chat patch. Party/universe generation replaces at the profile layer (empty disables, absent inherits) and appends only at chat; image profile text/numbers replace even when empty/zero. `ProfileImageDefaults` resolves defaults -> profile without scenario/connection customization. Guided `custom` compares the resolved value to the shipped seed catalog, and `DELETE /guided/{kind}` reimports the scope's `template`/`schema` leaves through `seed.Service` when wired. Verified with `go test ./...` (974 passed) and `go vet ./...`.

**Progress (2026-12-02, Phase 2):** Profile editors now read stored materialized values and reset through seed provenance. `settings-profile` renders `config.instruct_grouping` with per-field seed badges/resets, reads `effective.scroll`, takes pacing options from `effective.party`, and passes prompt seed status/reset into `party-settings-form` only in profile mode. `settings-images` reads only `user.config.image`, avoids dense writes of unresolved leaves, maps text to `image_text` and numbers to `image`, and resets single leaves. `settings-guided` relies on the value-based `custom` flag and reloads after reset. `settings-scroll` reads the seeded `user.config.scroll`, saves the full object with dotted clears for removed share keys, and resets `scroll.budget` through the seed service; `ReimportFields` now supports object-subtree replacement (nulls drop profile-only keys) and prompt units keep empty shipped leaves explicit. Verified with `go test ./...` (976 passed), `go vet ./...`, `cmd /c npm test` (832 passed), `cmd /c npm run build`, and `cmd /c npm run lint:unused`.

**Progress (2026-12-02, Phase 3):** Image connections snapshot the profile image layer. `api.Manager.SetImageDefaults` feeds create-time seeding and `MaterializeImageDefaults`; `space` wires it to `chats.ProfileImageDefaults` and runs one guarded sweep under the internal `connection_image_materialized` marker, which profile reset preserves. Present text, numbers, and focus keys survive; only empty fields and missing focus keys fill, and malformed rows are logged and skipped. `ImageSettingsPatch` now carries `image_focus_instructions`, so the materialized profile focus map replaces the shipped base instead of being ignored. `GET /profile/effective` now returns `defaults.image` (the resolved profile layer before connection customization). The connection form loads `loadEffectiveConfig`, prefills new image/multimodal values, shows stored values for existing rows, marks overrides, and reset buttons copy the current profile value and save. Verified with `go test ./...` (979 passed), `go vet ./...`, `cmd /c npm test` (835 passed), `cmd /c npm run build`, and `cmd /c npm run lint:unused`.

**Progress (2026-12-02, Phase 4):** Promptbook presets carry server-owned shipped provenance. `space.seedProfilePresets` records each seeded preset's canonical name in the internal `user.config.defaults_promptbook_names` map and backfills it once for pre-map profiles (only for entries that still exist); profile reset clears it with the table and reseeds. `GET /promptbook` and `GET /promptbook/{name}` return `shipped`/`edited` views; `shipped` never infers from the display name. `POST /promptbook/{name}/reset` rewrites only an existing mapped entry in place and preserves its canonical name; delete clears that mapping so a re-created same-display entry is not shipped, and a deleted preset stays `404`. The promptbook library shows shipped/edited badges and a confirmed reset action. Verified with `go test ./...` (981 passed), `go vet ./...`, `cmd /c npm test` (838 passed), `cmd /c npm run build`, and `cmd /c npm run lint:unused`.

**Progress (2026-12-02, Phase 5):** Browser compression reads only the seeded `user.config.compressor`; `state/config.ts` no longer loads `defaults.app.compression`, and `compressorConfigFromDefaults`/`CompressionDefaults` are removed. The seed now writes the compressor unit in the client/server owner shape (`keepTurns`, `minChars`, `chunkSize`, `chunkOverlap`), and the normalizer keeps snake_case aliases for profiles seeded before that alignment, with code defaults only for a pre-seed/offline read. Stale copy in `defaults/configs/app.json`, `defaults/defines/instructions.json`, and `defaults/types.go` now describes materialization/reset instead of read-time appends. `configuration.md` and `configuration-owners.md` record the browser-compression owner, connection image reset, guided seed reset, and promptbook reset. Verified with `go test ./...` (981 passed), `go vet ./...`, `cmd /c npm test` (839 passed), `cmd /c npm run build`, and `cmd /c npm run lint:unused`; `scripts/docs.ps1 -Check` is clean.

### Verification

```powershell
$env:Path = "C:\Program Files\Go\bin;" + $env:Path
cd server
go build ./...
go vet ./...
go test ./...
go test -race ./...
go test ./src/... -coverprofile=C:\abs\path\to\cov.txt
go run ./cmd/covercheck -profile C:\abs\path\to\cov.txt

cd ..\webui
cmd /c npm test
cmd /c npm run build
cmd /c npm run lint:unused
```

Regenerate generated docs after request/response shape changes:

```powershell
powershell -File scripts/docs.ps1
```

Focused checks:

- `go test ./src/seed -run 'Reimport|Field|Diff' -v`
- `go test ./src/chat -run 'Party|Image|Guided' -v`
- `go test ./src/api -run 'Connection' -v`
- `go test ./src/httpapi -run 'Seed|Promptbook' -v`
- `cmd /c npx vitest run src/components/settings src/components/library/promptbook-library.test.ts`

### Docs to update on completion

- `docs/subsystems/configuration.md`: materialized value contract, profile replace vs chat append, field reset, connection image snapshot, promptbook reset, deletion permanence.
- `docs/subsystems/configuration-owners.md`: image connection fields owner/source/reset, promptbook reset, guided reset through seeds.
- `docs/generated/api-requests.md` and `docs/generated/defaults.md` if `cmd/docsgen` output changes.
- `docs/plans/defaults-seeds.md`: mark phases and verification.
- `docs/changelog/YYYY-MM-DD.md`: one `[IMPLEMENTED]` or `[PARTIAL]` line at handoff.

### Out of scope

- Regex preset reset/provenance. The seeded rules have stable ids (`rx_image_tag`, `rx_preplan_summary`) and can follow the promptbook pattern later.
- Application-level settings from flags/env and `defaults/configs/app.json`; this pass covers profile/connection/promptbook surfaces.
- Shipped-update detection for promptbook presets. Reset exists, but a preset edit in `defaults/defines` does not yet raise the seed update prompt.
- Automatic propagation of a shipped change into an existing snapshot. Reimport remains explicit.
- Default profile name/note constants in `settings-profile.ts`; they are not shipped file values.
- A second chat-level per-field reset mechanism. Chat overrides already use `SparseOverrides`.
