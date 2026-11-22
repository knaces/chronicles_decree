# Wave 1 Execution Plan (2026-11-18)

**Status:** archived (landed 2026-11-18). Kept for historical context only.

> **Parent:** [roadmap.md](../plans/roadmap.md) Wave 1.
> **Scope:** `QUAL-02` (D-070 tag filter multiselect), `GEN-04` (one request
> body entry point), `GEN-01`/`GEN-03` (one image generation pipeline, one
> MIME→extension helper).
> **Non-goals:** no schema, route, provider, or visual redesign; no `CMP-*`
> split in this wave; no behavior change outside the two listed improvements.
>
> Each packet is independently shippable. Run the full gate after each one;
> do not batch them into a single commit.
>
> **Status:** W1-1, W1-2, and W1-3 landed 2026-11-18; Wave 1 is complete.

## Baseline

- `go test ./...` green.
- `npm test` green (76 files / 369 tests).
- Existing image tests that pin behavior: `TestImageJobTwoStep`,
  `TestNativeImageGeneration`, `TestImageHistoryMinimums`,
  `TestGenerateEntityImageFallback`.
- Existing filter tests: `pickVisible` grouping/sorting in
  `pick-panel.test.ts`.

## W1-1 — Multiselect filter mode (`QUAL-02` / D-070) — landed 2026-11-18

### Goal

Small tag sets keep the current chip row. Above ~20 options, `pick-panel`
renders a searchable multiselect instead of a wrapping chip wall. Filter keys,
grouping (OR inside a group, AND across groups), and the `filter-change` event
stay identical.

### Design

1. Extend `ui-multiselect` so a caller can supply labels and counts without a
   second component:
   ```ts
   export interface MultiSelectOption {
     value: string;
     label?: string;
     meta?: string; // e.g. "12"
   }
   declare options: (string | MultiSelectOption)[];
   ```
   - `value` is what `change` emits; `label` is what the chip/option renders
     (fallback `value`); `meta` renders muted after the label (fallback none).
   - Keep string options working unchanged (tags, keywords).
   - Search matches both label and value; free-text `allowCreate` still emits
     the typed value.
2. Add two properties to `pick-panel`:
   ```ts
   filterDisplay: "auto" | "chips" | "multiselect"; // default "auto"
   filterThreshold: number;                         // default 20
   ```
   - `usesMultiselectFilters()` = `filterDisplay === "multiselect"` or
     (`"auto"` and `filters.length > filterThreshold`).
   - Chips path unchanged for `<= threshold`.
   - Multiselect path passes `.options=${filters.map(f => ({value: f.key,
     label: f.label, meta: count}))}`, `.values=${[...this._active]}`,
     `.allowCreate=${false}`, and a `change` handler that sets `_active` and
     dispatches the same `filter-change` payload.
   - Import `./ui-multiselect`; no new CSS beyond a small host margin if the
     current chip spacing needs it.
3. Keep `_active` as the single source of truth. No localStorage preference;
   the threshold is per use site if a screen overrides it later.

### Files

- `webui/app/src/components/ui/ui-multiselect.ts`
- `webui/app/src/components/ui-multiselect.test.ts`
- `webui/app/src/components/ui/pick-panel.ts`
- `webui/app/src/components/pick-panel.test.ts`

### Tests

- `ui-multiselect`: object options render label/meta; emitted detail stays the
  `value`; string options still work; search matches label; free text still
  creates a value.
- `pick-panel`: 20 filters render chips, 21 render `ui-multiselect`; choosing
  an option emits `filter-change` with filter keys; `activeFilters` updates the
  control; `resetKey` clears both paths; `pickVisible` group tests remain
  unchanged.

### Done when

- No chip row is rendered for a >20 filter panel.
- Multiselect selection/filtering matches the old chip behavior exactly.
- `npm test` + `npm run build` pass.

## W1-2 — Delete the request-body alias (`GEN-04`) — landed 2026-11-18

### Goal

One provider body entry point: `api.BuildBody`. `BuildRequestBody` is a
one-caller alias.

### Files

- `server/src/api/transport.go` — delete `BuildRequestBody`.
- `server/src/api/protocol_test.go` — call `api.BuildBody`; rename the three
  `TestBuildRequestBody*` functions to `TestBuildBody*` (test-only names).
- `server/src/chat/chat.go` — `preview.Body = api.BuildBody(...)`.

### Tests

- Existing OpenAI/Kobold/unknown-protocol body tests still pin the exact body.
- `rg BuildRequestBody` returns no hits.
- `go test ./...` green.

### Done when

- The alias is gone and no wire body changes.

## W1-3 — Image pipeline stages (`GEN-01` / `GEN-03`) — landed 2026-11-18

### Goal

Scene image jobs (`runImageJob`) and entity Imagine
(`GenerateEntityImage`) stop repeating backend resolution, native detection,
driver selection, text generation, and MIME fallback. The two entry points stay
separate because their prompt sources differ.

### Design

Add shared stages in `server/src/chat/image_pipeline.go` (or keep in
`image.go` if smaller; one file, not a new package):

```go
type imageBackend struct {
    target *generation
    conn   api.Connection
    native bool
    driver image.Driver
    opts   api.ImageOptions
}

func (m *Manager) resolveImageBackend(ctx context.Context, connID int64) (*imageBackend, error)
func (m *Manager) imageTextgen(ctx context.Context, gen *generation, msgs []api.Message) (string, error)
```

- `resolveImageBackend`: resolve the image generation, read the connection,
  compute `native` from type + multimodal capability, read `imageOptionsFrom`,
  and `image.Select`. Every error is returned unchanged; no fallback driver.
- `imageTextgen`: transport guard + `m.jobs.call` with a no-op delta, trimmed
  result, empty-result error left to the caller (scene requires non-empty,
  entity may fall back to metadata). Keep `resolveImageTextGeneration` as the
  connection resolver; `imageTextgen` only performs the call.
- `runImageJob`: use `resolveImageBackend`; native path uses
  `driver.Native.GenerateNative`; two-step path uses `imageTextgen` then
  `driver.TwoStep.Generate`. Keep the existing prompt/message builders
  (`imageTextMessages`, `focusDirective`, `settings.Prompt/Negative`).
- `GenerateEntityImage`: use the same backend; entity overrides
  (style/width/height/steps/cfg) stay before backend resolution; native path
  uses `entityFallbackPrompt`; two-step path calls `imageTextgen` only when
  `settings.ImageTextConnection > 0`, then applies the same fallback/template
  rules. Keep `entityImageMessages` as the entity-specific message builder.
- Do **not** unify `imageTextMessages` and `entityImageMessages` yet: their
  ordering (scenario/style vs subject metadata) is different and golden-tested.
- `GEN-03`: add `media.ExtensionForMIMEOr(mime, fallback string) string` next to
  `ExtensionForMIME`; use it with `".png"` in `finishImage` and in the entity
  image route. Delete `chat.extensionForMIME` and
  `httpapi.generatedAssetExt`. Move the extension test to `media`.

### Files

- `server/src/chat/image_pipeline.go` (new) or the same stages in
  `server/src/chat/image.go`
- `server/src/chat/image.go`
- `server/src/chat/entity_image.go`
- `server/src/chat/image_prompt.go` (remove `extensionForMIME`; keep prompt
  helpers)
- `server/src/httpapi/entity_image_routes.go` (use `media.ExtensionForMIMEOr`)
- `server/src/media/media.go` + `media_test.go`
- `server/src/chat/image_internal_test.go` (remove/retarget the old extension
  test)

### Tests (add before refactor)

- `TestGenerateEntityImageTextgen` (new): image target plus `image_textgen`
  connection; assert the textgen request is called once, the returned prompt is
  used, templates/`{{prompt}}`/macros apply, and the image driver receives the
  expected request.
- `TestGenerateEntityImageNative` (new): multimodal image connection; assert
  `/chat/completions`, `modalities:["image","text"]`, metadata/native directive
  in messages, and the same returned bytes/prompt.
- Existing `TestImageJobTwoStep`, `TestNativeImageGeneration`,
  `TestImageHistoryMinimums`, `TestGenerateEntityImageFallback` must pass
  without edits (except a helper rename if the test-only surface moves).
- `media` fallback test: unknown/empty MIME -> `.png`, known MIME unchanged.

### Risks and mitigations

| Risk | Mitigation |
|---|---|
| Native/two-step prompt text drifts | Add the two entity golden tests first; keep the existing scene tests untouched. |
| Entity textgen macro expansion changes | Keep `expandEntityMessages`/`expandEntityText` and assert `{{user}}`/`{{universe}}`/`{{self}}` in the new test. |
| Pool reporting diverges | Both paths keep `m.reportImageProvider(target, err)` after the driver call. |
| MIME fallback changes an extension | `media.ExtensionForMIMEOr` only adds the fallback; the known-type mapping is unchanged. |

### Done when

- Both entry points call one backend resolver and one textgen helper.
- `extensionForMIME` and `generatedAssetExt` are gone.
- No route, schema, provider body, or prompt text changes.
- `go test ./...` green; `scripts/check.ps1` at the wave boundary.

## Verification

After each packet:

```powershell
cd server
$env:Path = "C:\Program Files\Go\bin;" + $env:Path
go fmt ./...
go vet ./...
go test ./...
```

```powershell
cd webui
& "C:\Program Files\nodejs\npm.cmd" test -- --run
& "C:\Program Files\nodejs\npm.cmd" run build
```

At the wave boundary: `scripts/check.ps1` (or `check.sh`). No generated docs
change is expected (no routes/schema/packages), but run `scripts/docs.ps1`
if that changes.

## Order

1. W1-1 filter multiselect (UI only, no server coupling).
2. W1-2 alias deletion (one-line change plus tests).
3. W1-3 image stages (last: it touches two call paths and needs the new
   golden tests first).

Mark the corresponding rows in [roadmap.md](../plans/roadmap.md) as landed and add one
`history.md` entry when the wave closes.
