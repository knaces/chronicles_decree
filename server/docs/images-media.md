# Images and media

**Purpose.** Generate, store, and serve images attached to chats and entities. Images are first-class history items beside chat rows (anchored to a turn, never chat log rows) and gallery assets on entities. One media store and one shared history position scale serve both.

## Model

- **Image row (`chat_image`):** id, `position` on the shared history scale, `anchor_turn_id` (nullable boundary row id of the anchoring turn; NULL = detached/dangling; absent explicit anchor defaults to the latest boundary row via `chat.Manager.LatestBoundaryRowIDTx` or NULL when no boundary rows exist, never a non-boundary fallback), `variant_of` group root (empty = root), status (`queued | generating | ready | error | cancelled`), origin (manual/raw/scene), prompt/negative/focus/width/height/seed/steps/cfg/provider/model, relative storage path/mime, error, timestamps/revision. `storage_path` is server-internal (`json:"-"`; never in artifact events or API DTOs). Explicit anchors validate through `chat.Manager.ValidateBoundaryRowTx`. Branch copies rows anchored/positioned within the copied prefix and their media files with compensating copy; delete removes owner media via the chat delete hook.
- **Variants:** action `image.regenerate {image_id, overrides?}` creates a new row with `variant_of` = group root id and overrides; the source row is untouched. Action types are chat `image`, `image.regenerate`, entity `image.generate` (cancel is a queue control action).
- **Row editing:** REST mutations (`PUT /chats/{id}/images/{imageID}` prompt/negative/focus metadata, `PUT .../anchor` set or detach boundary anchor, `POST .../move` before/after row or image neighbor, `DELETE .../{imageID}` leaf delete, `POST .../group-delete` variant-group delete) run through `images.Manager` inside one held chat WriteTx with revision CAS (`expected_revision` -> 409 `{current}`), reject `queued|generating` rows and root-with-variants single delete with 409 `{current}`, move on the shared position allocator with row/image collision details, and compensate byte cleanup on rollback. REST mutations emit no scroll invalidation or `artifact` events. `width/height/seed/steps/cfg/provider/model` remain immutable generation provenance (change via `image.regenerate`); regenerate-in-place stays deferred.
- **Target locks and payload validation:** admission canonicalizes chat/entity image target locks via `images.ResolveTargetLock` (`generation.Options.TargetLockResolver`): variants lock to group root, absent/default anchors resolve exactly like execution, so equivalent image targets conflict and distinct anchors do not; shared image payload types/validators live in `generation/image_payload.go` and serve admission, `images.ValidateAction`, and execution.
- **Entity gallery (`entity_media`):** assets stored on the owning entity (character/universe): file, tags, note; caps constants (`media.MaxGalleryFileBytes=8MiB`, `MaxGalleryTags=32`, `MaxGalleryTagRunes=64`, `MaxGalleryNoteRunes=500`) validate file types/sizes and normalize tags (trim/dedupe/cap) and note (trim/cap); add/update/delete/import/export through the media manager's entity-media owner; catalog assets through `catalog.AssetPort` (`ImportAssetsTx` inside catalog/entity delete tx); entity delete cleaner runs with the delete tx and removes gallery rows + owner dir.
- **Media store (`internal/media`):** root `<spaceDataDir>/media/`, relative paths `<kind>/<owner>/<name><ext>`: chat images `images/<chatID>/<imageID><ext>`, entity gallery `gallery/<entityKind>/<entityID>/<assetID><ext>`, future audio `audio/<chatID>/...`; containment guard (reject `..`/absolute/backslash/NUL/symlink escapes), root-handle opens with Lstat-open handle verification, read/write/delete/copy/delete-owner; post-commit cleanup failures are queued, reported, and retried rather than swallowed; closed MIME-to-extension set (png/jpeg/webp/gif; sniffed from bytes, unsupported rejected) is the single owner (`DetectImageMIME`/`MIMEExt`). Delivery byte routes set `Content-Type` from MIME and a private cache header (`Cache-Control: private, max-age=3600`; no-store errors), stream bytes, and reject traversal; future static host reuses the same path contract. Catalog archive gallery format: `media/<assetID><ext>` files + `media/manifest.json` metadata (ids, mime, tags, note).
- **Tx compensation (`internal/media`):** tx-scoped gallery methods use storage commit hooks: import writes/inserts in tx, deletes replaced old files only after commit, and removes new/restores overwritten files on rollback or commit failure; `AssetCleanerTx` deletes rows in tx and owner dir after commit; `ResetTx` removes owners after commit; `Delete` deletes row CAS and bytes atomically (byte failure rolls row back; commit failure restores bytes). Cleanup retries are idempotent.

## Pipeline

1. Admission (chat `image`/`image.regenerate` actions and entity `image.generate` actions on the owner action queue, [streaming.md](streaming.md)) resolves settings (profile defaults -> chat sparse patch -> per-row/action overrides) and snapshots them once into the image job; `generation.Options.ValidateAction` rejects bad targets/config before an action record exists (target not found 404; validation/not_configured 400). Backend is a closed set selected from connection snapshot `Type`: `image` -> OpenAI-style `/images/generations` two-step; `chat` -> native chat-completions image modality (`modalities:["image","text"]`); `koboldcpp`/unsupported protocols fail typed; no silent fallback. Profile `image.connection_id` stays image-type; chat sparse/action `connection_id` override may select a chat-type native connection.
2. Execution selects the backend; the image call and the prompt writer retry refusals and obey the pool like text calls ([generation.md](generation.md)), but a failed download of a finished image is never retried as a new generation; `mode` defaults `scene`, `raw` requires a prompt and skips text generation (origin `raw`), and any non-empty explicit prompt skips text generation. Empty-prompt chat images resolve the image-text capability role connection (profile `image.text_connection_id`, live chat override `image.text_connection_id` clears to profile default; missing default blocks typed error) through the scroll `image-textgen` profile (`ScopeID:"image"`, own cache entry/response chain; `image.max_tokens` caps snapshot token window and `image.max_turns` caps history turns); entity `image.generate` builds a deterministic prompt from entity metadata + profile image prompt pieces with no chat scroll entry/response chain. Style bias layers override in fixed order (built-in empty -> profile `prompting.image.style` -> active scenario `image_style` -> target connection stored image options `style` -> chat sparse `image.style`), empty layers inherit, resolves once per job into the admission snapshot, and is injected into the prompt-writing style block and the provider request `style` field; scenario `image_style` (`universe.Scenario.ImageStyle`) stays. Entity `image.generate` is generic over character and universe owners and stores the result in the owning entity's gallery. The prompt text and resolved fields persist on the row before the provider call so failed generation records what was attempted.
3. Every committed row transition (`queued`, `generating`, `ready`, `error`, `cancelled`) emits an `artifact` event and is included in the job snapshot without `storage_path`; finish writes bytes to the media store then conditionally transitions the row to `ready`; cancel records `cancelled` and suppresses `image_error`; a late finish/error never overwrites `cancelled`; provider image bytes are sniffed by the provider without a parallel allowlist and validated against media's closed MIME set at the executor (unsupported formats map to a typed upstream error with no bytes/asset persisted); entity `image.generate` creates the gallery asset on success and leaves no asset on failure; canceled entity asset cleanup failures are logged and joined onto the cancel error.
4. Reads: paged rows by position/turn (chat state snapshot carries newest page; older pages via REST); image bytes served with a private cache header.

## History positions

- Image rows share the chat's REAL position scale with chat rows; the chat manager owns one position allocator for both tables, defaulting to a gap after the current maximum.
- Insert/move/rebalance is one operation across the merged chat+image sequence (never renumber image positions into a collision with turns).

## Ownership

| Concern | Owner | Rule |
|---|---|---|
| Image rows, status transitions, history positions | chat/image manager | single writer; conditional status updates |
| Generation execution | generation + image pipeline | job-owned; settings snapshotted at admission |
| Bytes and paths | media store | relative paths, containment guard, owner cleanup |
| Entity gallery assets | entity-media manager | asset normalization and entity-owned collection |

## Invariants

- Image rows never enter the chat log, prompt, or scroll; they anchor to a turn by id and interleave by position only.
- Settings are snapshotted at admission; execution never re-reads later edits.
- Per-row status transitions have one writer (conditional update): a cancelled row is never overwritten by a late finish/error; deleting a row is refused while `queued|generating` (409 `{current}`); a queued `image.regenerate` targeting a deletable source row is not cancelled; it then fails `not_found` with "the image to regenerate was deleted".
- Prompt text is persisted before the provider call; a failed generation still records what was attempted.
- Backend selection is a closed set; no silent fallback between native and two-step modes.

## Failure modes

- Missing/invalid provider config -> typed error before job start; provider failure -> `image_error` plus row error unless cancelled.
- Unsupported provider image MIME (e.g. bmp/svg) -> typed upstream error; no bytes or entity asset persisted.
- Two-step prompt writing fails -> job error; no partial asset.
- Byte write fails -> row error; no dangling path; delete removes row and file; store failure keeps row and bytes consistent.
- Import/cleaner rollback or commit failure -> post-rollback hooks restore/remove files so rows and files stay in sync; commit removes replaced files only after commit.
- Entity image cancel cleanup failure -> logged and joined onto the cancel error, never silently dropped.
- Concurrent finish/cancel/delete -> conditional transitions prevent clobbering and resurrection.

## Future hooks

- **D-110 remaining part:** regenerate-in-place when product requires true in-place overwrite (row update/delete/group-delete/move/anchor editing is implemented; `image.regenerate` creates variant rows).
- **D-153 image stage:** explicit native/two-step stage with hooks in the prompt builder.
- **D-088 gallery UX:** bulk import, in-place edit, bulk tags/presets, reorder, history.
- **D-113 static host/links:** public/static image hosting and shareable links; byte delivery routes already keep stable URL contracts (private cache).
- **D-134 textgen piggyback:** derive the prompt-writing call from the chat payload prefix without sharing response ids unless the payload is truly shared.
- **D-005 audio assets** share the media store (`audio/<chat>/...`).
