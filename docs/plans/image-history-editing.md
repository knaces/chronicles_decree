# Image placement and editing in history

Status: deferred feature note (2026-11-22). No code landed. D-110.

## Goal

Make chat images first-class history objects rather than append-only display
rows: insert at a point, move/reorder, delete one or a variant group, regenerate
in place, and browse them as single cards or a gallery. Placement uses the same
real-number `position` scale as `chatlog` — the midpoint/rebalance machinery
already exists for turns; images should use it instead of always appending.

## Current state

- `image` rows carry `position REAL`, `anchor_turn_id`, `variant_of`, `status`,
  `origin`, prompt/generation metadata, and the media path. Display is ordered by
  `position, id`; images are never chatlog rows and never enter the Scroll.
- `storage.CreateImage` assigns a zero `Position` inside the INSERT: it appends
  after `max(chatlog.position, image.position) + 1000`, so concurrent jobs
  cannot share a position. A positive `Position` is honored.
- `chat.StartImage` appends through `CreateImage`; it anchors to the latest
  assistant turn unless `turn_id` is supplied.
- `chat.RegenerateImage` copies the source prompt/anchor/negative/focus and
  `variant_of` root, and appends through `CreateImage`; the UI collapses the
  variant group into one card, so group order can drift from the original card.
- Routes: `GET/POST /chats/{id}/images`, `GET /chats/{id}/images/{imageID}`,
  `POST .../regenerate`, `DELETE .../{imageID}`. There is no move, insert-at, or
  group-delete route.
- UI: inline position-based cards with variant arrows and thumbnail collapse,
  `image-inspector` (metadata/override/regenerate/delete), and `media-rail`
  (latest turn images; global collapse preference).

## Proposed interactions

### 1. Single vs gallery view

- Keep the inline card (single view) and the profile-level image density
  preference.
- Add a full-size `image-viewer` overlay opened from a card, the inspector, or
  the media rail: the image, prev/next through the chat's ordered image cards,
  metadata, and actions (regenerate, delete current/group, move, copy prompt).
- The media rail stays the quick strip; a "browse all" action opens the same
  viewer at the selected image.

### 2. Generate at a point

- `/image` and the Image lab keep the tail-insert default.
- Add "generate here" to a turn/card/inspector and an explicit insert target:
  `before_turn_id`, `after_image_id`, or a raw `position` (validated against
  existing rows). The new row gets an explicit midpoint position instead of the
  append default.
- Default anchor: the nearest turn before the insertion point; an explicit
  `turn_id` still wins.
- Raw prompts and scene/textgen prompts use the same insertion contract.

### 3. Move / reorder

- `POST /chats/{id}/images/{imageID}/move` with `before_image_id` or
  `before_turn_id` (`0` = end). Compute a midpoint between the two neighbouring
  **turn or image** positions; top = `MIN - 1000`, bottom = `MAX + 1000`;
  rebalance image positions with `ROW_NUMBER()*1000` when the gap drops below the
  turn threshold. The chat lock covers the read/compute/write.
- The move is within the shared position scale, so an image can sit between two
  turns or between two images.
- Shared-scale caveat: image and turn positions are one ordered sequence. A
  rebalance must not renumber only `image` rows into 1000/2000/... and collide
  with turns. Renumber the combined turn+image sequence (or reserve a disjoint
  band) while preserving each row's relative order; moving between a turn and an
  image uses both tables as neighbours.
- Re-anchor decision (recommended): moving across a turn boundary updates
  `anchor_turn_id` to the nearest preceding turn. That keeps turn-delete
  cascades intuitive. If the image is intentionally detached, use `anchor_turn_id
  = NULL`.
- Variant groups move as one card: move every row with the same group root (or
  move the visible root and let the renderer group by root position). The
  position algorithm must reserve one slot per **card**, not per variant row.

### 4. Delete

- Deleting one variant keeps the group; deleting the last visible variant removes
  the group root. Offer "delete this image" and "delete the whole generation".
- `DELETE /chats/{id}/images/{imageID}` keeps single-row semantics; add
  `?group=true` (or a group route) for the whole variant family.
- Turn/range deletion keeps deleting images anchored in the deleted range (and
  their media files). Detached images (`anchor_turn_id = NULL`) should survive
  unless the user selected them.
- Bulk selection on the media rail can be a later slice.

### 5. Regenerate / swipe in place

- Regeneration should inherit the source card's position (or the group root's
  position) instead of appending at the tail. New variants join the same group
  and the arrows switch the selected variant in place.
- Moving the card moves the group; deleting/reordering cannot interleave a
  variant between unrelated history rows.
- Existing retry/seed overrides and prompt metadata stay per variant.

## Server shape

- Storage: `MoveImage`/`MoveImageGroup`, `InsertImageAt` (position/anchor
  resolution), `DeleteImageGroup`, `RebalanceImagePositions`. The midpoint and
  rebalance math should be extracted into a small shared position helper used by
  both `chatlog_position.go` and the image table (two consumers justify the
  extraction), rather than a second copy of the SQL. A combined rebalance walks
  `chatlog` + `image` in one ordered statement, not each table separately.
- Chat: validate insert/move targets under the per-chat lock; resolve the
  anchor; publish no extra change kind (images are display rows), but touch
  `chat.last_activity` on mutations like other chat edits.
- API: move/insert/group-delete routes under `/chats/{id}/images`; responses
  return the updated ordered window or the affected view.
- Branch/delete: branch cloning already copies image rows; ensure group roots and
  positions are preserved. Chat delete removes the image folder as today.

## UI shape

- `chat-image-row`: move earlier/later / move before-this-turn actions; a
  selection mode for bulk delete can wait.
- `image-inspector`: group delete, move target, "generate here", copy prompt.
- `image-viewer`: gallery navigation and the same action set.
- Drag reorder uses the same `move` endpoint when it lands; keyboard actions
  (move up/down) are the accessible equivalent.

## Tests

- Storage: midpoint/top/bottom moves, rebalance under narrow gaps, group moves,
  insert targets, group delete, turn-delete cascade including detached images.
- Chat/API: move/insert/regenerate-in-place validation, locking, and response
  windows.
- WebUI: card actions, variant group move/delete, viewer navigation, and
  position-based rendering after a move.
- Packaged smoke: insert between turns, move across a turn, regenerate in place,
  open gallery, delete one/all variants.

## Open decisions

- Re-anchor on cross-turn move vs allow fully detached images (recommended:
  re-anchor to the nearest preceding turn, with an explicit detach option).
- Group delete default: single variant first, group only when the user chooses
  it (recommended) or always group from the card menu.
- Whether gallery navigation is chat-wide or scoped to one turn.
- Whether image rows should ever move relative to the newest tail automatically
  when a new turn is appended (recommended: no; new turns append above the
  current max, images keep their positions).

## Non-goals

- Image prompt editing beyond the existing regenerate overrides.
- Cropping/rotation/resize (D-088 is entity-gallery editing).
- Decoding images in the Scroll; images stay display-only.
