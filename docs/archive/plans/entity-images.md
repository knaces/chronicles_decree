# Plan — Universe & character images/icons

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed 2026-11-17. Frozen record; see the banner above.

## Why first

Universe cards and character sheets are visually anonymous today: the library,
chat cast, party roster, and pickers are text-only. Visual identity is a
foundational RP surface (recognising the cast/scene at a glance), and the asset
plumbing unlocks expression states and generated art later.

## Phase 1 — stored image galleries (rank 32)

Each entity owns a small image gallery. One asset is the **default**
(avatar/cover); the rest carry tags such as `expression:happy`,
`state:wounded`, `scene`, `alt`, or free-form notes. The first asset in the
array is the default; a `primary` API can reorder. No cropping UI; CSS
`object-fit` handles square/portrait use.

### Data (framework for future expressions)

Shared asset shape (same JSON on characters and universes):

```go
type ImageAsset struct {
    File string   `json:"file"`            // stored file name, stable id
    Tags []string `json:"tags,omitempty"`  // expression/state/kind tags
    Note string   `json:"note,omitempty"`  // meta only; never prompt text
}
```

- `character.Character.Images []ImageAsset` — JSON column `images` in the
  character table (profile schema **v4**).
- `universe.Universe.Images []ImageAsset` — round-trips through
  the card file (`<Name>.json` or legacy `universe.json`); private universes are writable, template universes are
  read-only (uploads rejected).
- First asset = default avatar/cover. Tags are free-form; the UI offers
  `default`, `expression:*`, `state:*`, `scene`, `alt` suggestions.
- No legacy `image` field: cards without images simply have an empty list.

### Storage layout & rules

- Character: `<data>/characters/<slug-of-name>/<file>` (reuse
  `character.AssetDir`, which bundles already export/import; rename migrates
  the directory and keeps the file names).
- Universe: `<data>/universes/<folder>/images/<file>` inside the universe
  folder, so `Copy` and bundle export/import carry it.
- Uploads: raw body or multipart part, capped at 8 MiB, MIME sniffed and
  restricted to png/jpeg/webp/gif. Files are named
  `img-<unixnano>.<ext>`; replace/delete removes the file; path containment is
  enforced against the owning root.
- Serving: `GET /characters/{id}/images/{file}` and
  `GET /universes/{name}/images/{file}` stream bytes with the stored MIME +
  cache headers.
- Per-row routes: `POST .../images` (upload + optional `tags`),
  `PATCH .../images/{file}` (tags/note), `DELETE .../images/{file}`,
  `PUT .../images/primary` (reorder to first). Responses return the updated
  entity (or the asset list).
- Deleting a character removes its asset dir; deleting a universe removes the
  folder (already true).

### UI

- Character editor General tab: thumbnail grid + upload, tag editing, remove,
  set-default. List rows, `character-picker`, party roster, and the chat cast
  use the default avatar (fallback: initials).
- Universe editor **Images** tab + universe library rows show the default
  cover (fallback: initials/icon). New-chat universe/scenario pickers use it
  where space allows.
- `ui-picker` already supports a per-option icon; it receives the default
  image URL. An image with no `default`/first entry falls back to initials.

### Bundles

- Character JSON carries `images`; the asset folder already travels in
  `.tar.zst` bundles and is written back on import.
- Universe folders already travel whole (images included); JSON-only export
  documents that assets need the bundle.

## Expressions extension (future, framework-ready)

Low-priority extra feature: an expressions system where the LLM emits a
trigger (for example `<expression name="angry"/>` in its reply) and the UI
selects the character image whose tags contain that state. The Phase 1 model
already supports it: multiple tagged images, a default, stable file ids, and a
selection hook in the message renderer. The parser/instruction side should use
the generic LLM instruction/parse framework (below), not a one-off expression
path, so inventory/scene trackers and expressions share one mechanism.

## Phase 2 — generated entity images (rank 35, landed 2026-11-17)

Most users upload specific art manually, so generation came after quick
replies and macros.

- `POST /characters/{id}/images/generate` and
  `POST /universes/{name}/images/generate` accept `{prompt, negative, style,
  tags, seed}` and run synchronously with a 180s bound.
- Settings come from the profile image layer only (`user.config.image`, plus
  image-target connection defaults); no chat/scenario layer is required.
- With an `image_textgen` connection the textgen model writes the prompt from
  the entity name/note/description/tags plus the request direction. Without
  one, a deterministic metadata prompt is used, so "Imagine" works with an
  image-only connection. Native multimodal targets use the same messages and
  route through the native image driver.
- The result is written only after a successful provider response, as a
  gallery asset tagged `generated` (plus request tags) with the final prompt
  as its note; the first asset becomes the default. Nothing is saved on
  failure.
- UI: the shared `image-gallery` has an **Imagine** section (prompt/style/
  negative/tags) in the character and universe editors. The existing
  `image-gallery`/`entity-avatar` display applies to the result.

## Tests

- Storage: profile v4 `images` column, character round-trip, rename asset-dir
  migration.
- HTTP: upload (size/MIME rejection), tag patch, serve bytes, delete, primary
  reorder, universe template upload rejected, containment.
- Universe: `images` round-trips and folder copy/bundle carries it.
- Bundles: character images + `images` field survive export/import.
- UI: gallery upload/preview/tag/remove handlers; default/fallback selection.
