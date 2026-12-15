# Images and media

**Purpose.** Generate, store, and serve images attached to chats and entities. Images are first-class history items beside chat rows (anchored to a turn, never chat log rows) and gallery assets on entities. One media store and one shared history position scale serve both.

## Model

- **Image row:** id, `position` on the shared history scale, `anchor_turn_id` (nullable), `variant_of` group root, status (`queued | generating | ready | error | cancelled`), origin (manual/raw/scene), prompt/negative/focus/width/height/seed/steps/cfg/provider/model, storage path/mime, error, timestamps.
- **Variants:** regenerate creates a new row in the same variant group with overrides; the source row is untouched.
- **Entity gallery:** assets stored on the owning entity (character/universe): file, tags, note; upload cap and tag/note normalization; add/update/delete/promote/import/export through the entity-media manager.
- **Media store:** relative paths `<kind>/<owner>/<name><ext>` (images, future audio), containment guard, read/write/delete/copy/delete-owner; MIME-to-extension mapping. Delivery is a server route (future static image host).

## Pipeline

1. Admission (chat `image`/`image.regenerate` actions and entity `image.generate` actions on the owner action queue, [streaming.md](streaming.md)) resolves settings (profile defaults -> chat sparse patch -> per-row overrides) and snapshots them into the image job.
2. Execution selects the backend (native chat or OpenAI-style images; no silent fallback); raw/inspector prompts skip text generation; otherwise a short text model writes and persists the image prompt from scene prefix/entity metadata, never sharing chat provider cache.
3. Finish writes bytes to the media store, then conditionally transitions the row to `ready`; cancel records `cancelled` and suppresses `image_error`; publish `image_done`.
4. Reads: paged rows by position/turn; image bytes served with a private cache header.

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
- Per-row status transitions have one writer (conditional update): a cancelled row is never overwritten by a late finish/error; deleting a row cancels its live job.
- Prompt text is persisted before the provider call; a failed generation still records what was attempted.
- Backend selection is a closed set; no silent fallback between native and two-step modes.

## Failure modes

- Missing/invalid provider config -> typed error before job start; provider failure -> `image_error` plus row error unless cancelled.
- Two-step prompt writing fails -> job error; no partial asset.
- Byte write fails -> row error; no dangling path; delete removes row and file.
- Concurrent finish/cancel/delete -> conditional transitions prevent clobbering and resurrection.

## Future hooks

- **D-110 placement editing:** insert/move/group-delete/regenerate-in-place on the shared history scale; detach option (null anchor).
- **D-153 image stage:** explicit native/two-step stage with hooks in the prompt builder.
- **D-088 gallery UX:** bulk import, in-place edit, bulk tags/presets, reorder, history.
- **D-113 delivery/hosting:** static image host/links; each asset keeps a stable URL contract.
- **D-134 textgen piggyback:** derive the prompt-writing call from the chat payload prefix without sharing response ids unless the payload is truly shared.
- **D-005 audio assets** share the media store (`audio/<chat>/...`).

## Dropped legacy

- Full-row read-modify-write update paths from finish/cancel/error; separate position domains without rebalance; blocking WaitJob entity routes; dual writers to image rows.
