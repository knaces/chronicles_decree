# Universe actions route and D-110 image row editing (frozen contract)

**Status:** ready (Wave C implementation plan; contracts frozen in Wave B). **Scope:** server + contract + mock + UI; no new dependencies. Part A: expose `POST /universes/{id}/actions` and universe UI image generation. Part B: D-110 chat image row edit/delete/move/anchor/group-delete routes with UI wiring. Regenerate-in-place is deferred (keep variant `image.regenerate`).

## A. Universe entity actions route

Server core is already universe-ready (`generation/actions.go`, `images/validate.go:78-89,225-239`, `images/executor.go:707-742,758-892`, `images/targetlock.go:76-86`, `space/images_hooks.go:364-420`, `space/generation_hooks.go:177-220`, `space/generation_actions.go:43-52`); only HTTP exposure and UI wiring are missing.

- **Route:** `POST /universes/{id}/actions`, registered beside the character route in `httpapi/action_routes.go` using the same `RegisterStream[ActionRequest, ActionResponse]` shape and `AccessSession`; handler `submitUniverseAction(c, req)` calls `h.submitAction(c, req, generation.Owner{Kind: generation.OwnerUniverse, ID: id})` with `chatParam(c, "id", "universe id")`. Path param is `{id}` (never `{name}`). Request/response/errors/stream/format identical to characters: strict `ActionRequest {type, payload}`, required `Idempotency-Key`, allowed types `image.generate` and `cancel`, 202 JSON or SSE job stream, missing universe 404, invalid type 400, idempotency conflict 409, target lock collision 409, queue full 429.
- **Route table:** `{ "id": "universes.actions.submit", "method": "POST", "path": "/universes/{id}/actions", "request": "ActionRequestStrictSchema", "response": "ActionResponseSchema", "stream": true }`.
- **UI sync:** `facade.ts` add/export `universeImage(universeId, payload={}, options={})` calling `submitAction('universes.actions.submit', {id: universeId}, {type:'image.generate', payload}, options)`; `rpc-methods.ts` add `'universes.actions.submit'` to `ACTION_ROUTE_IDS` and `defaultActionGroup` -> `universe:<id>:actions`; `worker.ts` `parseActionPath` accepts `/^\/universes\/([^/]+)\/actions$/` -> owner `{kind:'universe', id}`.
- **UI media/gallery:** `stores/media.ts` drop characters-only guard in entity image generate, route by kind to `sync.characterImage`/`sync.universeImage`; `EntityGallery.vue` allow generate for `characters` and `universes` (same refresh-based gallery update; no `entity_image` artifact merge into gallery).
- **Mock:** `mock-api.mjs` handler for `universes.actions.submit`; `mock-chat.mjs` allow `image.generate`/`cancel` for universe owner with lock `universe:<id>`, universe admission/owner check, prompt `Illustration of <name>: <note>`, universe media bucket, artifact `kind:'entity_image'`, `entity_kind:'universe'`.
- **Tests:** `httpapi/action_test.go` route metadata + missing-universe 404 + valid universe image action; `sync/__tests__/actions.test.ts` universe route accepted (replace negative asserting rejection) + bogus-route negative; `EntityGallery.test.ts` universe generate; `stores-smoke.test.ts` media generate universes; `mock-smoke.mjs` universe SSE/gallery.
- **Docs on implementation:** `streaming.md:9` add `/universes/{id}/actions`; `http-api.md:44` add route and remove `/universes/{name}/actions`; `functional-spec.md:47,90` enable universe generation and remove it from unsupported list.

## B. D-110 chat image row editing

### Route table additions

| Route id | Method + path | Request schema | Response schema |
|---|---|---|---|
| `chats.images.update` | `PUT /chats/{id}/images/{imageID}` | `ChatImageUpdateRequestStrictSchema` | `ChatImageResponseSchema` |
| `chats.images.delete` | `DELETE /chats/{id}/images/{imageID}` | `LibraryDeleteRequestStrictSchema` | `EmptyResponseSchema` |
| `chats.images.move` | `POST /chats/{id}/images/{imageID}/move` | `ChatImageMoveRequestStrictSchema` | `ChatImageResponseSchema` |
| `chats.images.anchor` | `PUT /chats/{id}/images/{imageID}/anchor` | `ChatImageAnchorRequestStrictSchema` | `ChatImageResponseSchema` |
| `chats.images.groupDelete` | `POST /chats/{id}/images/{imageID}/group-delete` | `LibraryDeleteRequestStrictSchema` | `ChatImageGroupDeleteResponseSchema` |

Register in `httpapi/image_routes.go` with `AccessSession`, `chatParam(c, "imageID", "image id")`, `imageManagerOf(c)`, `chatIDParam(c)`; reuse `ChatImageResponse` projection (`image_dto.go:16-45`). Param name `imageID` matches the existing bytes route.

### DTOs (`httpapi/image_dto.go`)

- `ChatImageUpdateRequest { ExpectedRevision int64 "expected_revision"; Prompt string "prompt"; Negative string "negative"; Focus string "focus" }` -- full replacement of editable metadata; all required; strict decode rejects other fields (`width/height/seed/steps/cfg/provider/model/status/anchor_turn_id/variant_of/origin` are immutable generation provenance; change via `image.regenerate` overrides).
- `ChatImageAnchorRequest { ExpectedRevision int64 "expected_revision"; AnchorTurnID *string "anchor_turn_id" }` -- null/omitted detaches (SQL NULL, never re-resolves latest boundary); non-empty trimmed id validates through `ValidateBoundaryRowTx` (missing 404, non-boundary 400); empty string 400.
- `ChatImageMoveNeighbor { Kind string "kind"; ID string "id" }` (`kind` `row|image`).
- `ChatImageMoveRequest { ExpectedRevision int64 "expected_revision"; Before *ChatImageMoveNeighbor "before,omitempty"; After *ChatImageMoveNeighbor "after,omitempty" }` -- at least one neighbor, strict unknown fields.
- `ChatImageGroupDeleteResponse { DeletedIDs []string "deleted_ids" }` -- non-nil, deterministic `(position,id)` ascending.
- Delete routes reuse `LibraryDeleteRequest {expected_revision}`.

### Manager methods (`server/internal/images`) and chat helpers

```go
type ImageUpdate struct { Prompt, Negative, Focus string }
type Neighbor struct { Kind, ID string }

func (m *Manager) Update(ctx, chatID, imageID string, expectedRevision int64, in ImageUpdate) (Image, error)
func (m *Manager) SetAnchor(ctx, chatID, imageID string, expectedRevision int64, anchorTurnID *string) (Image, error)
func (m *Manager) Move(ctx, chatID, imageID string, expectedRevision int64, before, after *Neighbor) (Image, error)
func (m *Manager) Delete(ctx, chatID, imageID string, expectedRevision int64) error
func (m *Manager) DeleteGroup(ctx, chatID, imageID string, expectedRevision int64) ([]string, error)
```

- All run inside one `m.deps.Chat.WriteTx` held chat session; read target, compare revision (409 `{current: ChatImageResponse}`), CAS with revision+1 and `updated_at`, return fresh row. `Update/Move/SetAnchor` never touch bytes/provenance. No scroll invalidation and no `artifact` events (artifact events remain job-transition only).
- `chat` helpers to add: exported `MaxHistoryPosition`; `RowPositionTx(ctx, tx, rowID) (int64, error)`; `EnsureHistoryPositionFreeTx(ctx, tx, position, ignoreRowID)` (row collision 409 `{position, existing_row}`; other source 409 `{position, existing_source}`). Image own collision check returns 409 `{position, existing_source:"chat_image"}`.
- **Move:** neighbors resolve inside tx against chat rows or image rows in the same chat; self/both-same 400; both must be ordered `(position,id)` 400; one neighbor -> `neighbor.position +/- chat.PositionGap`; both -> integer midpoint with gap<=1/midpoint-collapse 400; bounds `<0` or `>MaxHistoryPosition` 400; computed position equal to current 400 validation; collision rules above; anchor unchanged.
- **Delete single:** target `queued|generating` -> 409 `{current}`; root with existing variants (`variant_of==""` with children) -> 409 `{current}` (use group-delete); otherwise delete row with bytes compensation mirroring media manager delete (read backup, CAS delete, `AfterRollback` restore, `Store.Delete` inside tx; rollback restores row on failure). Missing 404.
- **Delete group:** target any member; root = `variant_of || id`; delete rows `id=root OR variant_of=root`; require target `expected_revision` CAS and target status not active; if any member `queued|generating` -> 409 `{current: that row}`; bytes cleanup compensated per member; return deleted ids. Missing target 404; stale 409 `{current: target}`.
- **Active-row guard:** Update/SetAnchor/Move/Delete/DeleteGroup reject `queued|generating` rows with 409 `{current}` (`image row is still generating`) -- cancel first. Source rows targeted by queued `image.regenerate` are not additionally guarded (deletion makes that job fail typed `not_found`; future active-target guard remains open).

### UI wiring

- **Sync:** `rpc-methods.ts` cases `images.update/move/anchor` -> request then `mirrorSingleImage(res, chatId)`; `images.delete` -> request then delete Dexie image row; `images.deleteGroup` -> request then bulkDelete returned ids. `facade.ts` `chatsApi` wrappers: `updateImage`, `deleteImage`, `deleteImageGroup`, `moveImage`, `reanchorImage`; re-export new wire types used by stores.
- **`stores/media.ts` actions:** `updateImage(imageId, patch, chatId?)` (body `{expected_revision: row.revision, prompt, negative, focus}`), `reanchorImage(imageId, anchorTurnId|null, chatId?)`, `moveImage(imageId, {before?, after?}, chatId?)`, `deleteImage(imageId, expectedRevision, chatId?)`, `deleteImageGroup(imageId, expectedRevision, chatId?)`; use row revision (never local increment); set `inspector.error` on failure; on 409 call `chat.resyncChat()` then surface message; close/prune inspector/lightbox entries for deleted ids; refresh inspector draft on update.
- **Components:** `MediaInspector.vue` -- prompt/negative/focus feed Save metadata (`media.updateImage`) and regenerate overrides; anchor apply/detach; move earlier/later using sorted `chat.images` neighbors (`{kind:'image', id}`); delete single + delete group with confirm (variant count via `variantGroupFor`); disable delete/mutations while status queued/generating with hint; stale revision/error + reload; remove "cannot edit/delete in place" comment. `ImageCard.vue` optional quick delete confirm; existing reorder/disappear reactive through `chat.images`. `MediaPanel.vue`/`TurnImages.vue`/`MediaLightbox.vue`/`TurnDetail.vue` keep field names; lightbox snapshot prunes deleted ids.
- **Mock:** `mock-api.mjs` + `mock-chat.mjs` handlers for all five routes with strict CAS/conflict shapes, active-row guard, root-with-variants delete 409, boundary validation, position math `+/-1000`/midpoint + row/image collision details, `touchChat`, bytes removal; `mock-smoke.mjs` covers happy paths + stale/missing/non-boundary/collision/group-delete and route coverage.

### Contract regen + verification

1. Server routes/DTOs -> `server/` docsgen (`go run ./cmd/docsgen -root ..`; `pwsh ../scripts/docs.ps1 -Check` gate).
2. `ui/default/src/contracts/route-table.json` add sorted entries -> `npm run contracts:gen`; mock handlers; then server `go build ./...`, `go vet ./...`, targeted `go test ./internal/{images,chat,generation,space,httpapi}`, UI `npm run verify`.

### Docs to update on implementation

`server/docs/{streaming,http-api,images-media,chat,generation}.md` (register routes/UI, implemented row ops, remove/narrow D-110 future hooks to deferred regenerate-in-place), `ui/default/docs/functional-spec.md` (image row actions in Media inspector/panel, universe generation).
