# HTTP

## Status

current

## Scope

Mounting, middleware, strict JSON decode, error mapping, route families, static hosting, and SSE transport.
Authentication policy and session semantics belong to [security.md](security.md).

## Owners

`httpapi` (mux, handlers, middleware, static host, SSE), `themeid` (UI id grammar and reserved segments), `apperr` (cross-cutting sentinels and stable codes).

## Overview

One `http.ServeMux` per surface: global routes plus a per-space mux built from `Deps`.
The global handler authenticates a request, resolves the account's `space.Space`, and forwards to that space's mux.
Route inventory and frontend windows are generated in [../generated/routes.md](../generated/routes.md).

## Precedence

`MountGlobal` route table -> same-origin check for unsafe methods -> auth and step-up guard -> space open and `BeginUse` -> `MountApp` route.
App patterns win over the static catch-all; a method mismatch on an app path returns JSON `405` instead of falling through to static.
`Mount` and `MountStatic` are the simple path for tests and embedded callers; production uses `MountGlobal`.

## Ownership

| Concern | Owner | Notes |
|---|---|---|
| Global routes | `MountGlobal` | health, ui-version, defaults, auth/account/admin, static dispatch |
| App routes | `MountApp` | one registration per resource file; deps from `DepsFromSpace` |
| Edge middleware | `Wrap` | recover, request id, security headers, access log, client info |
| Decode | `decodeBody` / `route` | strict JSON, unknown fields, trailing data, body cap |
| Errors | `writeError`, `apperr` | sentinel to status and stable machine code |
| Static | `newStaticHandler` | `/<ui-id>/` resolution, root 302, cache policy; ids via `themeid` |
| UI discovery | `listUIs` | `GET /uis`; `ui.json` metadata is optional |
| Per-UI state | `uistate.Manager` via `Deps.UIState` | `/ui-state` decode only; grammar/revision/caps live in `uistate` |
| SSE | `sseHeaders` / `writeSSE` | chat sync and job events with `id`, `event`, `data` |

## Invariants

- Nothing imports `httpapi`; handlers call managers and never open SQL or provider clients directly.
- `Wrap` sets `X-Request-ID`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `X-Frame-Options: DENY`.
- JSON write bodies require `application/json` when a type is present, reject unknown fields and trailing data, and cap at 64 MiB (`413`).
- `/ui-state`: reads never write (missing row -> 404 `ui_state_missing`), one conditional row PUT (optional RFC 7396 patch, 409 `ui_state_conflict` with `current`), batch read `POST /ui-state/read`, caps advertised as `limits`.
- Every error body is `{error, code}`; hand-written bodies get a status-derived code and `writeError` supplies explicit codes where ambiguous.
- Error mapping: validation/not-configured -> `400`, unauthorized -> `401`, forbidden/step-up -> `403`, missing -> `404`, in-use/conflict/busy -> `409`, too large -> `413`, unsupported media type -> `415`, queue full -> `429`, canceled -> `408`, deadline -> `504`, upstream -> `502`, unknown -> `500`.
- SSE uses `id`, `event`, and single-line JSON `data`; the chat sync stream opens with `sync_snapshot` or replay, assigns one monotonic `seq` per chat, and goes live without blocking publishers.
- Per-job SSE remains replayable for debug/status only; chat sync is the display authority, and its `after`/`Last-Event-ID` replay behavior is unchanged.
- `POST /chats/{id}/sync/slots/{slot}/select` updates one committed current row; it never appends a new turn.
- `Deps.Validate` guards test wiring only; `MountGlobal` uses a route-only matcher and builds the real deps from the resolved space.
- `GET /defaults` is one global route reading `GlobalDeps.Defaults`; `Mount` registers app routes plus `GET /healthz` only, never a second defaults copy.
- `/` and `/index.html` 302 to `/<ui-default>/` preserving `RawQuery`; a UI folder serves only when `themeid.Valid` and not reserved and it has `index.html`; listings never render.
- Extensionless navigation under a valid UI serves that UI's `index.html`; extension-bearing misses 404.
- Static cache: `/<ui>/index.html`, `/<ui>/ui.json`, `/uis` -> `no-cache`; hashed `assets/<name>-<hash>.<ext>` -> `public, max-age=31536000, immutable`; everything else `no-cache`; no ETag.

## Interface

- `MountGlobal`, `MountApp`, `Mount`, `MountStatic`, `Wrap`, `Deps.Validate`, and `DepsFromSpace`.
- `GET /ui-version` (unauthenticated) returns `{apiVersion, version}`; `APIVersion` bumps only on a breaking HTTP contract change.
- `-ui-default` selects the `/` redirect target (default `default`); an invalid or reserved value falls back with one log line.
- Default listen is `127.0.0.1:8080`; `-listen`/`-port` or `CHRONICLES_*` override it, and HTTPS requires both `-tls-cert` and `-tls-key`.
- Route families: auth/account/admin, profile/defaults/seeds, providers/apis/connections/secrets, characters/universes/lorebooks, chats/turns/jobs/sync/images, sharing/import/export, uis, ui-state.
- Server timeouts: read header 10s, read 30s, idle 120s, max header 1 MiB; no write timeout so SSE can stream; shutdown grace 15s.

## Failure modes

- Cross-origin unsafe request -> `403` before authentication or manager work.
- Malformed JSON, unknown field, trailing data -> `400`; wrong content type -> `415`; oversized body -> `413`.
- A closed space during dispatch is retried once, then `503`.
- An expired access token with a valid refresh token rotates transparently and rewrites cookies before the handler runs.
- A job stream reconnect replays from the last event id; a dropped client does not cancel the job.
- A `415` hand-written body has no dedicated code; `codeForStatus` falls back to `internal` (known trap).
- A missing `StaticRoot` or missing `index.html` -> 404 HTML page naming the build step; never a panic or a listing.
