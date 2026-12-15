# surfaces/ tripwires

- Sizes come from `sizes.ts` only; `sizes.test.ts` rejects numeric `width:`/`height:` literals under `src/surfaces/**`.
- `registry.ts` is data-only (no `render`); `open.ts` `openSurface` is the only opener and the only `TabDef` producer.
- One `SurfaceFrame`; its body is the only scroll owner. The frame never sets `data-ui-ready` and adds no Suspense/error boundary - `open.ts` owns both.
- Bodies resolve chat/turn from `windowKey` via `parseSurfaceInstance`; never read `location.search` (the `/window/$kind` route has no `validateSearch`).
- One virtualizer (`chat/stream/virtualizer.ts`, any `readonly {key: string}[]`); no surface constructs a second `useVirtualizer`.
- Surfaces read the shared `chatKeys.*` caches; no second turns, images, turn-row, or search key.
- `intents.ts` is the only cross-document path: `openTurn`/`sendIntent` in a popout, `requestTurnJump` in the master. A surface never scrolls the stream or pushes a route.
