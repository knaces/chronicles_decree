# Entity Imagine: admission snapshot + async job

> **Status:** archived 2026-11-27. Landed/superseded record: frozen history,
> not current behavior. Any `Remaining`, `Open questions`, `Gaps`, unchecked
> box, or deferred list below is closed or carried in [PLAN.md](../../plans/PLAN.md);
> never read it as pending work.

**Status:** Landed 2026-11-25. Frozen record; see the banner above.

Outcome: `generateEntityImage` takes the admitted generation (`job.gen`), both
routes return `202 {job}`, `GET /jobs/{jobID}` serves any profile job, and the
editor gallery polls it then re-reads the entity. The old 180 s wait/504 is
gone; the synchronous `GenerateEntityImage` wrapper remains for tests.

## Goal

Make entity **Imagine** behave like every other generation surface:

- The queued `entity_image` job executes with the model, endpoint, secret, and
  pool that were admitted when the request was accepted (`B-201`).
- `POST .../images/generate` returns a job immediately instead of holding one
  HTTP request for up to 180 s on the image queue (`B-202`).
- The gallery tracks that job, refreshes the entity when it finishes, and shows
  execution errors that arrive after the POST.
- A client timeout can no longer produce a 504 followed by a "ghost" asset.

No compatibility layer: the project is unreleased, so the synchronous response
shape is replaced rather than versioned.

## Verified current path

### Server

`server/src/chat/entity_image.go`

- `GenerateEntityImage(ctx, req)` → `generateEntityImage(ctx, req,
  m.ProfileImageSettings(ctx))`.
- `generateEntityImage` calls `m.resolveImageBackend(ctx,
  settings.ImageConnectionID)` at line 86. That re-resolves the connection at
  execution time.
- `StartEntityImage` captures `ImageSettings` and enqueues an `entity_image`
  job with `prepare = m.resolveImageGeneration(...)`, so the admitted
  `grader`/generation already lands on `job.gen`.
- `runEntityImageJob` restores `job.EntitySettings` but calls
  `m.generateEntityImage(ctx, *job.EntityRequest, settings)` without
  `job.gen`, discarding the admission snapshot for backend resolution.

`server/src/chat/image_job.go` is the target pattern: the chat image runner
uses `resolveImageBackendFrom(ctx, settings.ImageConnectionID, job.gen)`.

`server/src/chat/image_pipeline.go`

- `resolveImageBackend` is `resolveImageBackendFrom(..., nil)`.
- `resolveImageBackendFrom` uses the provided `*generation` for
  `target.rc`/secret/options, then still reads the connection row to decide
  `native`. That read stays fresh for parity with chat images; this plan pins
  admission for model/endpoint/secret/pool, not the native/two-step metadata.

`server/src/httpapi/entity_image_routes.go`

- `entityGenerationTimeout = 180 * time.Second`.
- `awaitEntityImage` calls `StartEntityImage`, then `WaitJob`, maps terminal
  errors to 400/429/504, re-reads the entity on success, and returns `201`.
- Both character and universe Imagine handlers use this helper.
- Entity jobs have `ChatID = 0`, so `/chats/{id}/jobs` cannot read them.

`server/src/chat/jobs_views.go`

- `Manager.GetJob(chatID, jobID)` rejects jobs whose `ChatID` differs.
- `WaitJob` blocks on `job.done` or request context.
- `Manager.JobView(job)` already exists and is used by chat image starts.

### WebUI

`webui/app/src/api/client.ts`

- `characters.generateImage` and `universes.generateImage` are typed as the
  updated entity (`request<Character>` / `request<UniverseCard>`).
- Chat image starts already return `{ image, job }` with `202`.

`webui/app/src/components/ui/image-gallery.ts`

- `GalleryOps.generate` returns `Promise<ImageAsset[]>`, so the gallery waits
  for the whole generation before clearing `_busy`.
- `run` replaces `images` and emits `gallery-change`; every operation shares
  one `_busy` flag.
- `character-editor.ts` and `universe-editor.ts` map `generate` to the entity
  POST and return `.images`.

`webui/app/src/api/types-jobs.ts`

- `JobKind = "reply" | "regenerate" | "image"`; entity jobs need
  `entity_image`.

`docs/subsystems/libraries.md` currently documents the 180 s bound and the
request waiting for its own job. `docs/subsystems/generation.md`,
`docs/subsystems/http.md`, `docs/routing.md`, and `docs/systems.md` carry the
same execution-model wording.

## Decisions

1. **Adopt the chat-image job model.** Imagine starts a job and returns it.
   There is no synchronous HTTP wait and no timeout-driven cancel. Dropping the
   client does not cancel generation; the next gallery load sees the asset.
2. **Poll a generic job endpoint.** Entity jobs have no chat, and the existing
   SSE route requires a chat ID. Add profile-scoped `GET /jobs/{jobID}` and a
   small client poll (about 1 s) until terminal. This avoids a second SSE
   transport for one surface; the job API stays reusable for other non-chat
   jobs.
3. **Use the admitted generation (`B-201`), not a second job field.**
   `Job.gen` already holds the admitted connection. Thread it into
   `generateEntityImage` as an explicit parameter; the exported synchronous
   `GenerateEntityImage` passes `nil` so direct/test callers keep resolving
   freshly.
4. **The gallery remains usable while the job is queued.** Only the Imagine
   start button and its fields are disabled while a job is pending. Upload,
   tag, remove, and default operations keep their existing `_busy` behavior.
5. **Keep the user's Imagine direction on failure.** Clear the fields only
   after a `done` job refreshes the gallery. On `error`/`cancelled`, keep the
   direction so it can be retried.
6. **No cancellation UI in this slice.** Existing chat job cancellation is
   chat-scoped; entity jobs intentionally run to completion. A cancel action
   can be added later through the same generic job route if needed.

## API contract

### Start

`POST /characters/{id}/images/generate`

`POST /universes/{name}/images/generate`

Request body unchanged:

```json
{ "prompt": "", "negative": "", "style": "", "tags": [], "seed": 0 }
```

Success: `202 Accepted`

```json
{ "job": { "id": "...", "kind": "entity_image", "state": "queued", "...": "..." } }
```

Immediate errors stay immediate and keep their current codes:

- missing/invalid entity → 404/400
- `image_connection` not configured → 400 `not_configured`
- invalid kind/request → 400 `validation`
- queue full → 429

Execution failures now arrive through the job view (`error`, `code`) instead
of a 504/502 from the POST.

### Poll

`GET /jobs/{jobID}` → `200 { "job": JobView }`, or `404` when the in-memory job
is gone/unknown.

- Add `Manager.GetJobByID(jobID string) (JobView, bool)`; it looks up
  `jm.jobs[jobID]` without a chat-ID filter and returns `viewLocked`.
- Mount the route beside the existing job routes in `httpapi.go`.
- Keep the endpoint profile-scoped through the existing handler dependencies;
  no cross-profile lookup exists.
- Do not add a list-all endpoint.

### Client

Add root `api.jobs.get(jobID: string)` → `Promise<{ job: JobView }>`.

Update entity responses:

```ts
characters.generateImage(...): Promise<{ job: JobView }>
universes.generateImage(...): Promise<{ job: JobView }>
```

Add `JobKind` member `entity_image`.

## Gallery seam

Replace the single `generate` callback with a small injected job API so the
gallery stays presentational:

```ts
export interface GalleryGenerateOps {
  start: (req: ImagineRequest) => Promise<JobView>;
  poll: (jobId: string) => Promise<JobView>;
  refresh: () => Promise<ImageAsset[]>;
}

export interface GalleryOps {
  upload: ...;
  update: ...;
  remove: ...;
  primary: ...;
  generate?: GalleryGenerateOps;
}
```

`image-gallery.ts` owns:

- `_generating: JobView | null` (pending job) and a poll timer/handle.
- `generate()`: call `start`, set `_generating`, keep fields disabled, start
  polling. Do not set `_busy` for the whole job.
- Poll loop: stop at `done`/`error`/`cancelled`, on disconnect, or when a new
  start replaces the job. A 404 means the job expired; show an error and stop.
- On `done`: `ops.refresh()`, replace `this.images`, dispatch `gallery-change`,
  clear the Imagine fields, clear `_generating`.
- On `error`/`cancelled`: set `_error` from `job.error` (fallback text), toast,
  keep the fields, clear `_generating`.
- Render a compact status line (`queued`/`running`/queue position) and keep the
  start button disabled while pending.

Editors:

```ts
generate: {
  start: async (req) => (await api.characters.generateImage(c.id, req)).job,
  poll: async (id) => (await api.jobs.get(id)).job,
  refresh: async () => (await api.characters.get(c.id)).images ?? [],
}
```

The universe editor uses the same shape with `api.universes.get(name)`.

## Implementation phases

### P1 — server admission snapshot (`B-201`)

- Add `gen *generation` to the unexported `generateEntityImage` signature.
- `GenerateEntityImage` calls it with `nil`.
- `runEntityImageJob` calls it with `job.gen`.
- Inside, use `resolveImageBackendFrom(ctx, settings.ImageConnectionID, gen)`.
- Keep the fresh connection read inside `resolveImageBackendFrom` for `native`.
- Test: with a gated image pool, queue an entity job on connection A, change
  the profile to connection B while it is still queued, release the pool, and
  assert provider A received the request and B did not. Keep the existing
  `TestEntityImageCapturesAdmissionSettings`.

### P2 — async route + generic job read (`B-202`)

- Replace `awaitEntityImage` with a queue-and-return helper:
  `job, err := StartEntityImage(...)`; on success
  `writeJSON(w, http.StatusAccepted, map[string]any{"job": h.deps.Chats.JobView(job)})`.
- Delete `entityGenerationTimeout`, `WaitJob` usage, terminal error mapping,
  and the post-job entity fetch from this path.
- Add `GetJobByID` and `GET /jobs/{jobID}`.
- Keep the current immediate validation/not-configured behavior.
- Tests:
  - character Imagine: POST returns 202 with `kind: entity_image`; poll
    `GET /jobs/{id}` to `done`; GET the character and assert the generated
    asset, note, and `generated` + request tags.
  - universe Imagine: analogous, confirming the stored entity.
  - missing connection: still immediate 400 `not_configured`.
  - unknown job: 404.
  - provider failure: POST 202, poll reaches `error`, no asset is stored; no
    504 is returned.

### P3 — WebUI job tracking

- Add `api.jobs.get`, update `JobKind`, and change entity generate responses to
  `{ job }`.
- Refactor `image-gallery` to `GalleryGenerateOps`.
- Map both editors to `start/poll/refresh`.
- Add `image-gallery.test.ts`:
  - start returns a queued job, poll returns queued → done, refresh returns an
    asset; assert `gallery-change` fires, the asset appears, and fields clear.
  - poll returns `error`; assert the error is shown/toasted, fields remain, and
    the gallery is not busy.
  - `disconnectedCallback` stops polling.
- Update any editor or gallery tests that construct `GalleryOps`.

### P4 — docs and closeout

- `docs/subsystems/libraries.md`: imagine queues `entity_image`, executes from
  the admission generation, returns `202 {job}`, and the editor polls/refreshes.
  Remove the 180 s bound and request-waits wording.
- `docs/subsystems/generation.md`: note entity jobs use the same admission
  generation; non-chat jobs are read through `GET /jobs/{id}`.
- `docs/subsystems/http.md` / `docs/routing.md` / `docs/systems.md`: document
  the async response and generic job route.
- `docs/ui-components.md`: correct the `image-gallery` row (`images`,
  `imageUrl`, `ops`, `disabledHint`; `gallery-change`; async Imagine ops).
- D-150 in `docs/plans/PLAN.md` (Unverified / old): mark resolved;
  `docs/plans/correctness-hardening.md` H1/status: `B-201`/`B-202` fixed; the
  archived source audit keeps the original findings as evidence.
- `docs/plans/PLAN.md`: link this plan from the active item.
- Regenerate `docs/generated` with `scripts/docs.ps1`.

## Acceptance

- A queued entity Imagine cannot retarget model/endpoint/secret/pool after the
  profile or connection changes; a gated-provider test proves it.
- Both Imagine routes return `202 {job}` immediately and never wait 180 s.
- `GET /jobs/{id}` reads an entity job without a chat ID and returns 404 for an
  unknown/expired job.
- The gallery starts a job without blocking uploads, polls to completion,
  refreshes the entity, dispatches `gallery-change`, and surfaces late errors.
- No 504 path remains for entity Imagine; no asset can be produced invisibly
  after a successful POST that the client never observed. (The job itself
  continues by design and is visible through the gallery on the next load.)
- Docs no longer claim a synchronous 180 s request.

## Verification

From `server/`:

```powershell
go build ./...
go vet ./...
go test ./...
```

From `webui/`:

```powershell
cmd /c npm test
cmd /c npm run lint:unused
cmd /c npm run build
```

From the repo root:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\docs.ps1 -Check
```

## Risks / non-goals

- **Native/two-step drift:** `resolveImageBackendFrom` still reads the
  connection row for the `native` flag. This matches chat images today; this
  slice does not snapshot capability metadata. Note it if the connection type
  can change mid-queue.
- **In-memory jobs:** a server restart loses a queued entity job; the poll sees
  404 and reports an expired job. The gallery refreshes on the next entity
  load, so any asset stored before the restart remains visible.
- **Polling cost:** one request per second per pending entity generation is
  acceptable for an editor surface; switch to SSE only if more non-chat jobs
  appear.
- **No cancel UI:** entity jobs run to completion by design; cancellation can
  reuse the generic job route later.
- **Not in scope:** exposing Imagine width/height/steps/CFG in the route
  (`B-212`), generated-image history/regenerate (`D-088`), and image textgen
  cache reuse (`D-134`).
